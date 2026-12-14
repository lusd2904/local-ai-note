"""Deletion helpers shared by CRUD and LAN synchronization."""
from pathlib import Path
from ..config import AUDIO_DIR
from ..models import SyncTombstone
from .note_security import revoke_tokens

def add_tombstone(db, entity_type, entity_id):
    if not db.query(SyncTombstone).filter_by(entity_type=entity_type, entity_id=entity_id).first():
        db.add(SyncTombstone(entity_type=entity_type, entity_id=entity_id))

def delete_audio_file(file_path):
    path = Path(file_path).resolve()
    if path.is_relative_to(AUDIO_DIR.resolve()) and path.is_file():
        path.unlink(missing_ok=True)

def delete_note_permanently(db, note):
    for record in note.audio_records:
        delete_audio_file(record.file_path)
    add_tombstone(db, 'note', note.id)
    revoke_tokens(note.id)
    db.delete(note)
