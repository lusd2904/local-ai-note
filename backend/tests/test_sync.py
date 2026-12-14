from datetime import datetime, timezone, timedelta
import pytest
from app.models import Note, Notebook, Database, AudioRecord
from app.config import AUDIO_DIR
from app.routers import sync
from app.routers.sync import parse_iso_datetime


def paired_token(client):
    response = client.post('/api/sync/pair', json={'device_id': 'test-device', 'device_name': 'test',
                           'pairing_code': sync._get_or_rotate_pairing_code()})
    assert response.status_code == 200, response.text
    return response.json()['token']


@pytest.mark.parametrize('value', ['2026-12-14T12:00:00Z', '2026-12-14T20:00:00+08:00',
    '2026-12-14T12:00:00', datetime(2026, 12, 14, 20, tzinfo=timezone(timedelta(hours=8)))])
def test_parse_datetime_normalizes_naive_utc(value):
    assert parse_iso_datetime(value) == datetime(2026, 12, 14, 12)
    assert parse_iso_datetime('bad') is None


def test_timezone_merge_and_foreign_keys(client, db):
    token = paired_token(client)
    payload = {'token': token, 'last_sync_time': '2000-01-01T08:00:00+08:00',
        'notebooks': [
            {'id': 'sync-child', 'name': 'child', 'parent_id': 'sync-parent'},
            {'id': 'sync-parent', 'name': 'parent', 'parent_id': 'missing'},
        ],
        'notes': [{'id': 'synced-note', 'title': 'first', 'content': 'original', 'notebook_id': 'sync-child',
                   'updated_at': '2030-01-01T12:00:00+08:00'}]}
    response = client.post('/api/sync/two-way', json=payload)
    assert response.status_code == 200, response.text
    db.expire_all()
    assert db.get(Notebook, 'sync-child').parent_id == 'sync-parent'
    assert db.get(Notebook, 'sync-parent').parent_id is None
    assert db.get(Note, 'synced-note').updated_at == datetime(2030, 1, 1, 4)
    payload['notebooks'] = []
    payload['notes'][0].update(title='newer', notebook_id='missing', updated_at='2030-01-02T03:00:00Z')
    assert client.post('/api/sync/two-way', json=payload).status_code == 200
    db.expire_all()
    assert db.get(Note, 'synced-note').title == 'newer'
    assert db.get(Note, 'synced-note').notebook_id is None
    assert sync._PAIRED_DEVICES[token]['last_synced_at']
    assert client.post('/api/sync/pull', json={'token': token, 'last_sync_time': '2026-01-01T00:00:00Z'}).status_code == 200


def test_sync_does_not_create_notebook_cycles(client, db):
    token = paired_token(client)
    response = client.post('/api/sync/two-way', json={'token': token, 'notebooks': [
        {'id': 'cycle-1', 'name': 'A', 'parent_id': 'cycle-2'},
        {'id': 'cycle-2', 'name': 'B', 'parent_id': 'cycle-1'}]})
    assert response.status_code == 200, response.text
    assert not (db.get(Notebook, 'cycle-1').parent_id == 'cycle-2' and db.get(Notebook, 'cycle-2').parent_id == 'cycle-1')


def test_tombstones_local_deletes_pull_two_way_and_stale_resurrection(client):
    token = paired_token(client)
    nid = client.post('/api/notes', json={'title': 'to delete'}).json()['id']
    nbid = client.post('/api/notebooks', json={'name': 'to delete'}).json()['id']
    mid = client.post('/api/memos', json={'content': 'to delete'}).json()['id']
    assert client.delete(f'/api/notes/{nid}?permanent=true').status_code == 200
    assert client.delete(f'/api/notebooks/{nbid}').status_code == 200
    assert client.delete(f'/api/memos/{mid}').status_code == 200
    response = client.post('/api/sync/pull', json={'token': token, 'last_sync_time': '2000-01-01T08:00:00+08:00'})
    assert response.status_code == 200
    result = response.json()
    assert nid in result['deleted_note_ids'] and nbid in result['deleted_notebook_ids'] and mid in result['deleted_memo_ids']
    payload = {'token': token, 'notes': [{'id': nid, 'title': 'stale'}],
               'notebooks': [{'id': nbid, 'name': 'stale'}], 'memos': [{'id': mid, 'content': 'stale'}]}
    result = client.post('/api/sync/two-way', json=payload).json()
    assert nid in result['server_deleted_note_ids'] and nbid in result['server_deleted_notebook_ids'] and mid in result['server_deleted_memo_ids']
    assert not any(x['id'] == nid for x in result['server_notes'])
    assert not any(x['id'] == nbid for x in result['server_notebooks'])
    assert not any(x['id'] == mid for x in result['server_memos'])
    result = client.post('/api/sync/pull', json={'token': token, 'last_sync_time': '2100-01-01T00:00:00Z'}).json()
    assert result['deleted_note_ids'] == result['deleted_notebook_ids'] == result['deleted_memo_ids'] == []


def test_client_sync_delete_notebooks_with_rows_and_soft_note_delete(client, db):
    token = paired_token(client)
    nbid = client.post('/api/notebooks', json={'name': 'folder'}).json()['id']
    nid = client.post('/api/notes', json={'title': 'n', 'notebook_id': nbid}).json()['id']
    tid = client.post('/api/databases', json={'notebook_id': nbid}).json()['id']
    mid = client.post('/api/memos', json={'content': 'memo'}).json()['id']
    response = client.post('/api/sync/two-way', json={'token': token, 'deleted_notebook_ids': [nbid],
        'deleted_note_ids': [nid], 'deleted_memo_ids': [mid]})
    assert response.status_code == 200, response.text
    assert nbid in response.json()['server_deleted_notebook_ids']
    assert mid in response.json()['server_deleted_memo_ids']
    db.expire_all()
    assert db.get(Note, nid).is_trashed and db.get(Note, nid).notebook_id is None
    assert db.get(Database, tid).notebook_id is None


def test_locked_note_sync_redaction_and_write_protection(client, db):
    token = paired_token(client)
    nid = client.post('/api/notes', json={'title': 'private', 'content': 'private-text', 'summary': 'private-summary'}).json()['id']
    assert client.post(f'/api/notes/{nid}/lock', json={'password': 'password'}).status_code == 200
    db.add(AudioRecord(note_id=nid, file_name='private.wav', file_path=str(AUDIO_DIR / 'private.wav'), transcription='private-text'))
    db.commit()
    result = client.post('/api/sync/pull', json={'token': token}).json()
    note = next(x for x in result['notes'] if x['id'] == nid)
    assert note['content'] == note['content_json'] == '' and note['password_hash'] is None
    assert 'private-text' not in str(result) and 'private-summary' not in str(result)
    response = client.post('/api/sync/two-way', json={'token': token, 'notes': [
        {'id': nid, 'title': 'hijack', 'content': 'hijack', 'is_locked': False,
         'password_hash': 'hijack', 'updated_at': '2099-01-01T00:00:00+08:00'}]})
    assert response.status_code == 200
    db.expire_all()
    assert db.get(Note, nid).is_locked and db.get(Note, nid).content == 'private-text'
    assert db.get(Note, nid).title == 'private'


def test_redacted_locked_client_does_not_erase_unlocked_server_note(client, db):
    token = paired_token(client)
    nid = client.post('/api/notes', json={
        'title': 'keep content', 'content': 'server copy', 'content_json': '{"doc":"server copy"}',
        'summary': 'server summary', 'tags': ['keep']
    }).json()['id']
    response = client.post('/api/sync/two-way', json={'token': token, 'notes': [{
        'id': nid, 'is_locked': True, 'title': 'keep content', 'content': '',
        'content_json': '', 'summary': '', 'tags': [], 'is_trashed': True, 'is_starred': True,
        'updated_at': '2099-01-01T00:00:00Z'
    }]})
    assert response.status_code == 200, response.text
    db.expire_all()
    note = db.get(Note, nid)
    assert note.content == 'server copy'
    assert note.content_json == '{"doc":"server copy"}'
    assert note.summary == 'server summary'
    assert note.tags == '["keep"]'
    # Redacted metadata must not be applied either (it would re-apply on every sync).
    assert not note.is_trashed and not note.is_starred

    # The far-future redacted timestamp must not make later real edits look stale.
    from datetime import datetime, timezone
    now = datetime.now(timezone.utc).isoformat()
    response = client.post('/api/sync/two-way', json={'token': token, 'notes': [{
        'id': nid, 'is_locked': False, 'title': 'edited later', 'content': 'newer copy', 'updated_at': now
    }]})
    assert response.status_code == 200, response.text
    db.expire_all()
    assert db.get(Note, nid).content == 'newer copy'



def test_sync_memo_limit_and_authentication(client):
    token = paired_token(client)
    assert client.post('/api/sync/two-way', json={'token': token, 'memos': [{'id': str(i)} for i in range(501)]}).status_code == 400
    assert client.post('/api/sync/pull', json={'token': 'invalid'}).status_code == 401
    assert client.post('/api/sync/pull', json={'token': '中文'}).status_code == 401
