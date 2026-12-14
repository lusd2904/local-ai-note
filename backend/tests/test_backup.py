import io
import sqlite3
import tarfile
from pathlib import Path
import pytest
from fastapi import HTTPException
from app.config import DATA_DIR
from app.routers import system


def archive_with(name, kind=tarfile.REGTYPE, content=b'x', linkname=''):
    buffer = io.BytesIO()
    with tarfile.open(fileobj=buffer, mode='w:gz') as archive:
        member = tarfile.TarInfo(name)
        member.type = kind
        member.linkname = linkname
        member.size = len(content) if kind == tarfile.REGTYPE else 0
        archive.addfile(member, io.BytesIO(content) if member.size else None)
    return buffer.getvalue()


@pytest.mark.parametrize('name,kind,target', [
    ('../escape', tarfile.REGTYPE, ''), ('data/../../escape', tarfile.REGTYPE, ''),
    ('/tmp/escape', tarfile.REGTYPE, ''), ('other/file', tarfile.REGTYPE, ''),
    ('data/link', tarfile.SYMTYPE, '/tmp/escape'), ('data/hard', tarfile.LNKTYPE, 'data/notes.db'),
    ('data/device', tarfile.CHRTYPE, ''), ('data/block', tarfile.BLKTYPE, ''),
    ('data/pipe', tarfile.FIFOTYPE, ''), ('data/..\\escape', tarfile.REGTYPE, ''),
])
def test_restore_rejects_tarslip_before_changing_live_database(client, name, kind, target):
    nid = client.post('/api/notes', json={'title': 'keep'}).json()['id']
    archive = archive_with(name, kind, linkname=target)
    response = client.post('/api/system/restore', files={'file': ('malicious.tar.gz', archive, 'application/gzip')})
    assert response.status_code == 400, response.text
    assert client.get(f'/api/notes/{nid}').json()['title'] == 'keep'


def test_extract_limit_and_duplicate_member(tmp_path, monkeypatch):
    monkeypatch.setattr(system, 'MAX_EXTRACT_SIZE', 16)
    with tarfile.open(fileobj=io.BytesIO(archive_with('data/big', content=b'x'*17)), mode='r:gz') as archive:
        with pytest.raises(HTTPException) as exc:
            system._safe_extract(archive, tmp_path)
        assert exc.value.status_code == 400
    buffer = io.BytesIO()
    with tarfile.open(fileobj=buffer, mode='w:gz') as archive:
        for _ in range(2):
            member = tarfile.TarInfo('data/repeated'); member.size = 1
            archive.addfile(member, io.BytesIO(b'x'))
    buffer.seek(0)
    with tarfile.open(fileobj=buffer, mode='r:gz') as archive:
        with pytest.raises(HTTPException):
            system._safe_extract(archive, tmp_path)


def test_backup_wal_consistency_and_restore_roundtrip(client, tmp_path):
    database = DATA_DIR / 'notes.db'
    reader = sqlite3.connect(database)
    reader.execute('BEGIN')
    reader.execute('SELECT count(*) FROM notes').fetchone()
    try:
        nid = client.post('/api/notes', json={'title': 'WAL latest', 'content': 'committed to WAL'}).json()['id']
        assert (DATA_DIR / 'notes.db-wal').stat().st_size > 0
        image = DATA_DIR / 'uploads/images/backup-test.png'; image.write_bytes(b'original-image')
        response = client.post('/api/system/backup')
        assert response.status_code == 200 and response.headers['content-type'] == 'application/gzip'
        backup = response.content
        with tarfile.open(fileobj=io.BytesIO(backup), mode='r:gz') as archive:
            assert 'data/notes.db' in archive.getnames()
            assert not any(x.endswith(('-wal', '-shm')) for x in archive.getnames())
            snapshot = tmp_path / 'snapshot.db'
            snapshot.write_bytes(archive.extractfile('data/notes.db').read())
        with sqlite3.connect(snapshot) as conn:
            assert conn.execute('SELECT content FROM notes WHERE id=?', (nid,)).fetchone()[0] == 'committed to WAL'
            assert conn.execute('PRAGMA integrity_check').fetchone()[0] == 'ok'
    finally:
        reader.close()
    assert client.put(f'/api/notes/{nid}', json={'content': 'modified'}).status_code == 200
    image.write_bytes(b'modified-image')
    response = client.post('/api/system/restore', files={'file': ('backup.tar.gz', backup, 'application/gzip')})
    assert response.status_code == 200, response.text
    assert client.get(f'/api/notes/{nid}').json()['content'] == 'committed to WAL'
    assert image.read_bytes() == b'original-image'
    assert client.get('/api/health').json()['status'] == 'ok'


def test_corrupt_database_restore_is_rejected(client):
    response = client.post('/api/system/restore', files={'file': ('bad.tar.gz', archive_with('data/notes.db', content=b'not sqlite'), 'application/gzip')})
    assert response.status_code == 400
    assert client.get('/api/health').json()['status'] == 'ok'


def test_restore_rolls_back_after_post_install_failure(client, monkeypatch):
    nid = client.post('/api/notes', json={'title': 'saved', 'content': 'old'}).json()['id']
    backup = client.post('/api/system/backup').content
    client.put(f'/api/notes/{nid}', json={'content': 'must-survive-failure'})
    def failure():
        raise RuntimeError('simulated index failure')
    monkeypatch.setattr(system, 'ensure_indexes', failure)
    response = client.post('/api/system/restore', files={'file': ('backup.tar.gz', backup, 'application/gzip')})
    assert response.status_code == 500
    assert client.get(f'/api/notes/{nid}').json()['content'] == 'must-survive-failure'
    assert client.get('/api/health').status_code == 200
