import asyncio
from types import SimpleNamespace
from unittest.mock import AsyncMock
import pytest
from app.config import AUDIO_DIR, DATA_DIR
from app.models import AudioRecord, Note
from app.database import SessionLocal
from app.routers import audio
from app.services import audio_service
from app.services.audio_service import AudioService


def test_transcribe_calls_synchronous_client_factory(db, monkeypatch):
    path = AUDIO_DIR / 'asr.wav'; path.write_bytes(b'audio')
    monkeypatch.setattr(audio_service, 'get_ai_config', lambda db: {'api_key': 'secret', 'whisper_model': 'whisper-1'})
    create = AsyncMock(return_value=SimpleNamespace(text='actual transcription', segments=[SimpleNamespace(id=1, start=0, end=1, text='actual transcription')]))
    fake = SimpleNamespace(audio=SimpleNamespace(transcriptions=SimpleNamespace(create=create)))
    monkeypatch.setattr(audio_service, 'get_openai_client', lambda config: fake)
    result = asyncio.run(AudioService.transcribe_audio_file(str(path), db))
    assert result['text'] == 'actual transcription'
    assert create.await_count == 1


def test_background_job_owns_and_closes_its_session(client, db, monkeypatch):
    response = client.post('/api/audio/upload', data={'auto_process': 'false'}, files={'file': ('a.wav', b'audio', 'audio/wav')})
    assert response.status_code == 200
    rid = response.json()['id']
    statuses = []
    sessions = []
    original_factory = SessionLocal
    def independent_session():
        session = original_factory()
        sessions.append(session)
        return session
    monkeypatch.setattr(audio_service, 'SessionLocal', independent_session)
    async def transcribe(path, session):
        assert session is sessions[0] and session is not db
        statuses.append(session.get(AudioRecord, rid).status)
        return {'text': 'real transcript', 'segments': []}
    async def minutes(transcript, session):
        statuses.append(session.get(AudioRecord, rid).status)
        return {'title': 'meeting', 'overview': 'summary', 'key_decisions': [], 'action_items': [], 'agenda_breakdown': []}
    monkeypatch.setattr(AudioService, 'transcribe_audio_file', transcribe)
    monkeypatch.setattr(audio_service.AIService, 'generate_meeting_minutes', minutes)
    result = asyncio.run(AudioService.process_audio_record(rid))
    assert result.status == 'completed'
    assert statuses == ['transcribing', 'analyzing']
    assert len(sessions) == 1 and not sessions[0].in_transaction()
    db.expire_all()
    assert db.get(AudioRecord, rid).transcription == 'real transcript'


def test_upload_auto_process_passes_record_id_only(client, monkeypatch):
    job = AsyncMock()
    monkeypatch.setattr(AudioService, 'process_audio_record', job)
    response = client.post('/api/audio/upload', files={'file': ('a.opus', b'audio', 'audio/ogg')})
    assert response.status_code == 200
    job.assert_awaited_once_with(response.json()['id'])


def test_background_error_state(db, monkeypatch):
    record = AudioRecord(file_name='bad.wav', file_path=str(AUDIO_DIR / 'bad.wav'))
    db.add(record); db.commit(); rid = record.id
    monkeypatch.setattr(AudioService, 'transcribe_audio_file', AsyncMock(side_effect=RuntimeError('failed ASR')))
    result = asyncio.run(AudioService.process_audio_record(rid))
    assert result.status == 'error' and result.error_msg == 'failed ASR'


def test_audio_size_type_and_path_safety(client, db, monkeypatch):
    assert client.post('/api/audio/upload', files={'file': ('a.exe', b'evil', 'audio/wav')}).status_code == 400
    monkeypatch.setattr(audio, 'MAX_AUDIO_SIZE', 4)
    before = set(AUDIO_DIR.iterdir())
    assert client.post('/api/audio/upload', files={'file': ('a.wav', b'too-long', 'audio/wav')}).status_code == 413
    assert set(AUDIO_DIR.iterdir()) == before
    outside = DATA_DIR / 'must-keep.txt'; outside.write_text('keep')
    record = AudioRecord(file_name='outside', file_path=str(outside)); db.add(record); db.commit()
    assert client.delete(f'/api/audio/{record.id}').status_code == 200
    assert outside.read_text() == 'keep'


def test_locked_note_protects_audio_details_files_and_actions(client, db):
    nid = client.post('/api/notes', json={'title': 'private audio'}).json()['id']
    upload = client.post('/api/audio/upload', data={'note_id': nid, 'auto_process': 'false'},
        files={'file': ('meeting.wav', b'private-audio', 'audio/wav')})
    assert upload.status_code == 200, upload.text
    record = upload.json()
    rid, file_url = record['id'], record['file_url']
    db.get(AudioRecord, rid).transcription = 'private transcript'
    db.commit()
    lock = client.post(f'/api/notes/{nid}/lock', json={'password': 'password'})
    headers = {'X-Note-Unlock-Token': lock.json()['unlock_token']}

    assert client.get('/api/audio').json() == []
    assert client.get('/api/audio', params={'note_id': nid}).json() == []
    assert client.get(f'/api/audio/{rid}').status_code == 403
    assert client.get(file_url).status_code == 403
    assert client.post(f'/api/audio/{rid}/process').status_code == 403
    assert client.post(f'/api/audio/{rid}/convert-to-note').status_code == 403
    assert client.delete(f'/api/audio/{rid}').status_code == 403
    assert client.get(f'/api/audio/{rid}', headers=headers).json()['transcription'] == 'private transcript'
    assert client.get('/api/audio', params={'note_id': nid}, headers=headers).json()[0]['id'] == rid
    assert client.get(file_url, headers=headers).content == b'private-audio'
    multi = {'X-Note-Unlock-Tokens': f"other:bogus,{nid}:{headers['X-Note-Unlock-Token']}"}
    assert [r['id'] for r in client.get('/api/audio', headers=multi).json()] == [rid]
    assert client.get('/api/audio', headers={'X-Note-Unlock-Tokens': f'{nid}:bogus'}).json() == []

    client.post(f'/api/notes/{nid}/relock', headers=headers)
    assert client.get(file_url, headers=headers).status_code == 403
    assert db.get(AudioRecord, rid) is not None


def test_audio_file_route_serves_existing_unlocked_record_and_rejects_escape(client, db):
    path = AUDIO_DIR / 'download.wav'
    path.write_bytes(b'audio-content')
    db.add(AudioRecord(file_name=path.name, file_path=str(path), mime_type='audio/wav'))
    db.commit()
    response = client.get('/api/uploads/audio/download.wav')
    assert response.status_code == 200 and response.content == b'audio-content'
    outside = DATA_DIR / 'outside-audio.wav'
    outside.write_bytes(b'private')
    link = AUDIO_DIR / 'link.wav'
    link.symlink_to(outside)
    db.add(AudioRecord(file_name='link.wav', file_path=str(link)))
    db.commit()
    assert client.get('/api/uploads/audio/link.wav').status_code == 404
