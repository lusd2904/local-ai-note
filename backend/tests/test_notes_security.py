import builtins
import json
import pytest
from app.models import AudioRecord, Database, DatabaseRow, Note, SyncTombstone
from app.config import AUDIO_DIR
from app.routers.notes import extract_content_from_file
from app.services import note_security


def make_note(client, **kwargs):
    response = client.post('/api/notes', json={'title': 'private-title', 'content': 'secret-body [[target]]',
                                              'summary': 'secret-summary', 'tags': ['testing-long'], **kwargs})
    assert response.status_code == 200, response.text
    return response.json()


def lock(client, note_id):
    response = client.post(f'/api/notes/{note_id}/lock', json={'password': 'test-password'})
    assert response.status_code == 200, response.text
    assert response.headers['X-Note-Unlock-Token'] == response.json()['unlock_token']
    assert response.json()['content'] == ''
    return {'X-Note-Unlock-Token': response.json()['unlock_token']}


def test_locked_search_exact_tags_graph_backlinks(client):
    target = make_note(client, title='target', content='public', summary='public')
    note = make_note(client)
    nid = note['id']
    lock(client, nid)
    assert all(x['id'] != nid for x in client.get('/api/notes', params={'keyword': 'secret-body'}).json())
    assert all(x['id'] != nid for x in client.get('/api/notes', params={'keyword': 'secret-summary'}).json())
    assert any(x['id'] == nid for x in client.get('/api/notes', params={'keyword': 'private-title'}).json())
    assert client.get('/api/notes', params={'tag': 'testing'}).json() == []
    assert any(x['id'] == nid for x in client.get('/api/notes', params={'tag': 'testing-long'}).json())
    graph = client.get('/api/notes/graph/data').json()
    assert not any(x['source'] == nid and x['label'] == 'link' for x in graph['links'])
    assert client.get(f"/api/notes/{target['id']}/backlinks").json()['backlinks'] == []
    detail = client.get(f'/api/notes/{nid}').json()
    assert detail['content'] == detail['content_json'] == ''
    assert detail['content_length'] == 0
    assert detail['summary'] == note_security.LOCKED_SUMMARY


@pytest.mark.parametrize('format', ['html', 'txt', 'md', 'docx'])
def test_locked_export_requires_token(client, format):
    note = make_note(client)
    nid = note['id']
    headers = lock(client, nid)
    response = client.get(f'/api/notes/{nid}/export/{format}')
    assert response.status_code == 403
    assert response.json()['detail'] == note_security.LOCKED_DETAIL
    assert client.get(f'/api/notes/{nid}/export/{format}', headers=headers).status_code == 200


@pytest.mark.parametrize('field,value', [('title', 'changed'), ('content', 'changed'), ('content_json', '{}'),
                                         ('summary', 'changed'), ('tags', ['changed'])])
def test_locked_content_put_requires_token(client, field, value):
    nid = make_note(client)['id']
    headers = lock(client, nid)
    assert client.put(f'/api/notes/{nid}', json={field: value}).status_code == 403
    response = client.put(f'/api/notes/{nid}', json={field: value}, headers=headers)
    assert response.status_code == 200, response.text
    assert response.json()[field] == value
    assert response.json()['content']


@pytest.mark.parametrize('updates', [{'is_starred': True}, {'notebook_id': None}, {'is_trashed': True}, {'is_locked': True}])
def test_locked_metadata_put_is_redacted(client, updates):
    nid = make_note(client)['id']
    lock(client, nid)
    response = client.put(f'/api/notes/{nid}', json=updates)
    assert response.status_code == 200
    assert response.json()['content'] == response.json()['content_json'] == ''
    assert response.json()['summary'] == note_security.LOCKED_SUMMARY
    assert response.json()['content_length'] == 0
    assert client.put(f'/api/notes/{nid}', json={'is_locked': False}).status_code == 403


def test_tokens_clone_relock_rotation_unlock(client):
    nid = make_note(client)['id']
    headers = lock(client, nid)
    assert client.post(f'/api/notes/{nid}/clone').status_code == 403
    assert client.post(f'/api/notes/{nid}/clone', headers=headers).json()['content'] == 'secret-body [[target]]'
    verify = client.post(f'/api/notes/{nid}/verify-password', json={'password': 'test-password'})
    token = verify.json()['unlock_token']
    assert verify.headers['X-Note-Unlock-Token'] == token
    assert verify.json()['content_length'] == len('secret-body [[target]]')
    new_headers = {'X-Note-Unlock-Token': token}
    assert client.post(f'/api/notes/{nid}/relock', headers=new_headers).json() == {'status': 'locked'}
    assert client.post(f'/api/notes/{nid}/clone', headers=new_headers).status_code == 403
    assert client.post(f'/api/notes/{nid}/clone', headers=headers).status_code == 200
    assert client.post(f'/api/notes/{nid}/lock', json={'password': 'hijack'}).status_code == 403
    response = client.post(f'/api/notes/{nid}/lock', json={'password': 'new-password'}, headers=headers)
    assert response.status_code == 200
    assert client.post(f'/api/notes/{nid}/clone', headers=headers).status_code == 403
    headers = {'X-Note-Unlock-Token': response.json()['unlock_token']}
    assert client.post(f'/api/notes/{nid}/unlock', json={'password': 'new-password'}).status_code == 200
    assert not note_security.valid_token(nid, headers['X-Note-Unlock-Token'])
    assert client.get(f'/api/notes/{nid}').json()['content']


def test_token_scope_expiration_and_sliding_ttl(client, monkeypatch):
    nid = make_note(client)['id']
    other = make_note(client)['id']
    clock = [100.0]
    monkeypatch.setattr(note_security.time, 'monotonic', lambda: clock[0])
    headers = lock(client, nid)
    token = headers['X-Note-Unlock-Token']
    assert not note_security.valid_token(other, token)
    clock[0] += note_security.TOKEN_TTL - 1
    assert note_security.valid_token(nid, token)
    clock[0] += note_security.TOKEN_TTL - 1
    assert note_security.valid_token(nid, token)
    clock[0] += note_security.TOKEN_TTL + 1
    assert not note_security.valid_token(nid, token)


@pytest.mark.parametrize('route', ['verify-password', 'unlock'])
def test_password_bruteforce_lockout(client, route, monkeypatch):
    nid = make_note(client)['id']
    lock(client, nid)
    now = [100.0]
    monkeypatch.setattr(note_security.time, 'monotonic', lambda: now[0])
    for _ in range(4):
        assert client.post(f'/api/notes/{nid}/{route}', json={'password': 'wrong'}).status_code == 400
    response = client.post(f'/api/notes/{nid}/{route}', json={'password': 'wrong'})
    assert response.status_code == 429 and '60' in response.json()['detail']
    assert client.post(f'/api/notes/{nid}/verify-password', json={'password': 'test-password'}).status_code == 429
    now[0] += 61
    assert client.post(f'/api/notes/{nid}/{route}', json={'password': 'test-password'}).status_code == 200


def test_empty_trash_cascades_audio_rows_files_and_tombstones(client, db):
    nid = make_note(client, is_trashed=True)['id']
    path = AUDIO_DIR / 'trash.wav'
    path.write_bytes(b'test')
    db.add(AudioRecord(note_id=nid, file_name='trash.wav', file_path=str(path)))
    table = Database(title='trash', is_archived=True)
    db.add(table)
    db.flush()
    db.add(DatabaseRow(database_id=table.id))
    db.commit()
    assert client.delete('/api/notes/trash/empty').status_code == 200
    db.expire_all()
    assert db.get(Note, nid) is None
    assert db.query(AudioRecord).count() == db.query(DatabaseRow).count() == 0
    assert not path.exists()
    assert db.query(SyncTombstone).filter_by(entity_type='note', entity_id=nid).one()


def test_html_import_standard_library_fallback(monkeypatch):
    original = builtins.__import__
    def without_bs4(name, *args, **kwargs):
        if name == 'bs4':
            raise ImportError('bs4 absent')
        return original(name, *args, **kwargs)
    monkeypatch.setattr(builtins, '__import__', without_bs4)
    result = extract_content_from_file('test.html', b'<h1>Title</h1><script>evil()</script><style>css</style><p>A &amp; B</p>')
    assert 'Title' in result and 'A & B' in result
    assert '<' not in result and 'evil' not in result and 'css' not in result
