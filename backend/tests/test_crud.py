from datetime import datetime
from sqlalchemy import event
from app.database import engine
from app.models import Database, DatabaseRow, Notebook, Note, AudioRecord
from app.routers.notebooks import get_all_descendant_ids
from app.routers import databases


def test_health_and_notebook_cycles_cascade(client, db):
    assert client.get('/api/health').json() == {'status': 'ok', 'database': 'ok'}
    root = client.post('/api/notebooks', json={'name': 'root'}).json()['id']
    child = client.post('/api/notebooks', json={'name': 'child', 'parent_id': root}).json()['id']
    grandchild = client.post('/api/notebooks', json={'name': 'grandchild', 'parent_id': child}).json()['id']
    assert client.put(f'/api/notebooks/{root}', json={'parent_id': grandchild}).status_code == 400
    assert client.put(f'/api/notebooks/{root}', json={'parent_id': 'missing'}).status_code == 404
    assert client.put(f'/api/notebooks/{root}', json={'parent_id': root}).status_code == 400
    note = client.post('/api/notes', json={'title': 'child note', 'notebook_id': child}).json()['id']
    table = client.post('/api/databases', json={'title': 'linked', 'notebook_id': grandchild}).json()['id']
    response = client.delete(f'/api/notebooks/{root}')
    assert response.status_code == 200, response.text
    assert set(response.json()['deleted_ids']) == {root, child, grandchild}
    assert client.get(f'/api/notes/{note}').json()['notebook_id'] is None
    assert client.get(f'/api/databases/{table}').json()['notebook_id'] is None


def test_descendants_cycle_defense_single_query(db):
    a, b = Notebook(id='cycle-a', name='a'), Notebook(id='cycle-b', name='b')
    db.add_all([a, b]); db.commit()
    a.parent_id = b.id; b.parent_id = a.id; db.commit()
    statements = []
    def count(*args):
        statements.append(args[2])
    event.listen(engine, 'before_cursor_execute', count)
    try:
        assert set(get_all_descendant_ids('cycle-a', db)) == {'cycle-a', 'cycle-b'}
        assert len(statements) == 1
    finally:
        event.remove(engine, 'before_cursor_execute', count)


def test_memo_tags_only_and_crud(client):
    memo = client.post('/api/memos', json={'content': 'hello #auto', 'images': []}).json()
    assert 'auto' in memo['tags']
    mid = memo['id']
    assert client.put(f'/api/memos/{mid}', json={'tags': ['manual']}).json()['tags'] == ['manual']
    assert client.put(f'/api/memos/{mid}', json={'is_pinned': True}).json()['is_pinned']
    converted = client.post('/api/memos/convert-to-note', json={'memo_ids': [mid]})
    assert converted.status_code == 200
    assert client.get(f"/api/notes/{converted.json()['note_id']}").json()['content']
    assert client.delete(f'/api/memos/{mid}').status_code == 200


def test_database_rows_corrupt_json_and_crud(client, db):
    response = client.post('/api/databases?create_samples=true', json={'title': 'table'})
    assert response.status_code == 201, response.text
    table = response.json()
    assert table['rows'][0]['properties']['col_date'] == datetime.utcnow().strftime('%Y-%m-%d')
    tid = table['id']
    row = client.post(f'/api/databases/{tid}/rows', json={'properties': {'x': 1}, 'content': 'text'}).json()
    rid = row['id']
    saved = db.get(DatabaseRow, rid)
    saved.properties_json = '{broken'
    item = db.get(Database, tid)
    item.schema_json = '{bad'; item.views_json = 'null'; db.commit()
    response = client.get('/api/databases')
    assert response.status_code == 200, response.text
    assert next(x for x in response.json() if x['id'] == tid)['schema'] == []
    assert client.put(f'/api/databases/{tid}/rows/{rid}', json={'properties': {'y': 2}}).json()['properties'] == {'y': 2}
    assert client.delete(f'/api/databases/{tid}/rows/{rid}').status_code == 204
    assert client.delete(f'/api/databases/{tid}').status_code == 204
    assert client.post(f'/api/databases/{tid}/restore').status_code == 200


def test_dynamic_sample_dates(monkeypatch):
    class Clock:
        @staticmethod
        def utcnow():
            return datetime(2035, 1, 2)
    monkeypatch.setattr(databases, 'datetime', Clock)
    assert all(x['properties']['col_date'] == '2035-01-02' for x in databases.default_sample_rows())


def test_note_list_reads_previews_without_loading_full_editor_documents(client, db):
    note = Note(title='large document', content='正文🙂' * 10000, content_json='large-json' * 10000)
    other = Note(title='other')
    db.add_all([note, other])
    db.flush()
    db.add_all([
        AudioRecord(note_id=note.id, file_name='one.wav', file_path='/unused/one.wav'),
        AudioRecord(note_id=note.id, file_name='two.wav', file_path='/unused/two.wav'),
        AudioRecord(note_id=other.id, file_name='other.wav', file_path='/unused/other.wav'),
    ])
    note.tags = '{"invalid":"tags"}'
    db.commit()
    statements = []
    def count(*args):
        statements.append(args[2])
    event.listen(engine, 'before_cursor_execute', count)
    try:
        response = client.get('/api/notes', params={'keyword': 'large document'})
    finally:
        event.remove(engine, 'before_cursor_execute', count)
    assert response.status_code == 200, response.text
    result = response.json()
    assert len(result) == 1
    assert result[0]['content'] == ('正文🙂' * 10000)[:240]
    assert result[0]['content_length'] == 30000
    assert result[0]['audio_count'] == 2
    assert result[0]['content_json'] == '' and result[0]['tags'] == []
    assert len(statements) == 2
    assert all('notes.content_json' not in statement for statement in statements)


def test_note_stats_use_one_aggregate_query(client, db):
    db.query(Note).delete()
    db.add_all([
        Note(title='active', is_starred=False), Note(title='starred', is_starred=True),
        Note(title='trashed star', is_starred=True, is_trashed=True),
    ])
    db.commit()
    statements = []
    def count(*args):
        statements.append(args[2])
    event.listen(engine, 'before_cursor_execute', count)
    try:
        response = client.get('/api/notes/stats')
    finally:
        event.remove(engine, 'before_cursor_execute', count)
    assert response.json() == {'total': 2, 'trash': 1, 'starred': 1}
    assert len(statements) == 1
