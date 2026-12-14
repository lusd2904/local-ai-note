# Environment isolation MUST precede every app import (config creates directories on import).
import os
import sys
import shutil
import tempfile
from pathlib import Path

_TEST_DATA = Path(tempfile.mkdtemp(prefix='local-ai-note-tests-'))
_PRODUCTION = Path('/Users/lusd/工程/note/data')
assert _TEST_DATA.resolve() != _PRODUCTION
assert not _TEST_DATA.is_relative_to(_PRODUCTION)
os.environ['DATA_DIR'] = str(_TEST_DATA)
os.environ['DATABASE_URL'] = f'sqlite:///{_TEST_DATA / "notes.db"}'
os.environ['AI_API_KEY'] = ''
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import pytest
from fastapi.testclient import TestClient
from app.main import app
from app.database import Base, engine, SessionLocal
from app.config import DATA_DIR
assert DATA_DIR.resolve() == _TEST_DATA.resolve()
assert Path(engine.url.database).resolve().is_relative_to(_TEST_DATA.resolve())
from app.services import note_security

@pytest.fixture(autouse=True)
def isolated_database():
    Base.metadata.drop_all(engine)
    Base.metadata.create_all(engine)
    note_security._tokens.clear()
    note_security._attempts.clear()
    yield
    engine.dispose()

@pytest.fixture
def client():
    with TestClient(app) as client:
        yield client

@pytest.fixture
def db():
    with SessionLocal() as session:
        yield session

def pytest_sessionfinish(session, exitstatus):
    engine.dispose()
    assert _TEST_DATA != _PRODUCTION and not _TEST_DATA.is_relative_to(_PRODUCTION)
    shutil.rmtree(_TEST_DATA)
