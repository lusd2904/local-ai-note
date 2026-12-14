import shutil
import sqlite3
import tarfile
import tempfile
from datetime import datetime
from pathlib import Path, PurePosixPath
from threading import RLock

from fastapi import APIRouter, File, HTTPException, UploadFile
from fastapi.responses import FileResponse
from starlette.background import BackgroundTask
from ..config import DATA_DIR
from ..database import engine, Base, ensure_indexes

router = APIRouter(prefix='/api/system', tags=['system'])
MAX_EXTRACT_SIZE = 1024 * 1024 * 1024
MAX_BACKUP_SIZE = 500 * 1024 * 1024
_backup_lock = RLock()


def _safe_extract(tar: tarfile.TarFile, dest: Path):
    """Validate each member and copy regular files only; never follow archive links."""
    dest = dest.resolve()
    total, seen = 0, set()
    for index, member in enumerate(tar):
        raw = PurePosixPath(member.name)
        target = (dest / member.name).resolve()
        if (index >= 10000 or raw.is_absolute() or '..' in raw.parts or '\\' in member.name
                or not raw.parts or raw.parts[0] != 'data'
                or not target.is_relative_to(dest) or target in seen
                or member.issym() or member.islnk() or member.isdev() or member.isfifo()
                or not (member.isfile() or member.isdir())):
            raise HTTPException(400, '备份包包含非法路径或特殊文件')
        seen.add(target)
        total += member.size
        if member.size < 0 or total > MAX_EXTRACT_SIZE:
            raise HTTPException(400, '备份解压大小超过 1GB 限制')
        if member.isdir():
            target.mkdir(parents=True, exist_ok=True)
        else:
            target.parent.mkdir(parents=True, exist_ok=True)
            source = tar.extractfile(member)
            if source is None:
                raise HTTPException(400, '备份文件不完整')
            with source, target.open('xb') as out:
                shutil.copyfileobj(source, out, 1024 * 1024)


def _check_database(path):
    if not path.is_file():
        raise HTTPException(400, '备份缺少 notes.db')
    try:
        with sqlite3.connect(f'{path.as_uri()}?mode=ro&immutable=1', uri=True) as conn:
            if conn.execute('PRAGMA quick_check').fetchone()[0] != 'ok':
                raise ValueError('SQLite integrity check failed')
            tables = {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type='table'")}
            if not {'notes', 'notebooks'}.issubset(tables):
                raise ValueError('Missing note tables')
    except (sqlite3.Error, ValueError):
        raise HTTPException(400, '备份数据库损坏或格式不正确')


@router.post('/backup')
def create_backup():
    """SQLite's backup API includes committed WAL data without copying live sidecars."""
    work = Path(tempfile.mkdtemp(prefix='note-backup-'))
    try:
        with _backup_lock:
            snapshot = work / 'data'
            snapshot.mkdir()
            source_path = Path(engine.url.database).resolve()
            with sqlite3.connect(f'{source_path.as_uri()}?mode=ro', uri=True) as source:
                with sqlite3.connect(snapshot / 'notes.db') as target:
                    source.backup(target)
            uploads = DATA_DIR / 'uploads'
            if uploads.exists():
                # Do not include symbolic links to external files.
                def ignore_links(directory, names):
                    return [n for n in names if (Path(directory) / n).is_symlink()]
                shutil.copytree(uploads, snapshot / 'uploads', ignore=ignore_links)
            state = DATA_DIR / 'sync_state.json'
            if state.is_file() and not state.is_symlink():
                shutil.copy2(state, snapshot / state.name)
            archive = work / 'backup.tar.gz'
            with tarfile.open(archive, 'w:gz') as tar:
                tar.add(snapshot, arcname='data')
        filename = f'note_backup_{datetime.now():%Y%m%d_%H%M%S}.tar.gz'
        return FileResponse(archive, media_type='application/gzip', filename=filename,
                            background=BackgroundTask(shutil.rmtree, work, ignore_errors=True))
    except Exception:
        shutil.rmtree(work, ignore_errors=True)
        raise


@router.post('/restore')
async def restore_backup(file: UploadFile = File(...)):
    if not file.filename or not file.filename.endswith('.tar.gz'):
        raise HTTPException(400, '请上传 .tar.gz 备份文件')
    with tempfile.TemporaryDirectory(prefix='note-restore-') as work:
        work = Path(work)
        archive = work / 'backup.tar.gz'
        size = 0
        with archive.open('wb') as out:
            while chunk := await file.read(1024 * 1024):
                size += len(chunk)
                if size > MAX_BACKUP_SIZE:
                    raise HTTPException(400, '备份文件过大')
                out.write(chunk)
        staged = work / 'staged'
        staged.mkdir()
        try:
            with tarfile.open(archive, 'r:gz') as tar:
                _safe_extract(tar, staged)
            incoming = staged / 'data'
            _check_database(incoming / 'notes.db')
            if any((incoming / name).exists() for name in ('notes.db-wal', 'notes.db-shm')):
                raise HTTPException(400, '备份不能包含 SQLite WAL/SHM 文件')
            with _backup_lock:
                # Keep DATA_DIR itself in place: it may be a Docker bind mount.
                engine.dispose()
                # Originals stay on the same filesystem for atomic renames. If rollback
                # itself fails, this directory remains available for manual recovery.
                rollback = Path(tempfile.mkdtemp(prefix='.restore-rollback-', dir=DATA_DIR))
                installed, moved = [], []
                try:
                    DATA_DIR.mkdir(parents=True, exist_ok=True)
                    for old in list(DATA_DIR.iterdir()):
                        if old == rollback:
                            continue
                        old.replace(rollback / old.name)
                        moved.append(old.name)
                    for new in incoming.iterdir():
                        installed.append(new.name)
                        shutil.move(str(new), DATA_DIR / new.name)
                    _check_database(DATA_DIR / 'notes.db')
                    Base.metadata.create_all(bind=engine)
                    ensure_indexes()
                    for sub in ('uploads/audio', 'uploads/images', 'uploads/exports'):
                        (DATA_DIR / sub).mkdir(parents=True, exist_ok=True)
                except Exception:
                    engine.dispose()
                    for name in set(installed) | {'notes.db-wal', 'notes.db-shm'}:
                        path = DATA_DIR / name
                        if path.is_dir():
                            shutil.rmtree(path)
                        else:
                            path.unlink(missing_ok=True)
                    for name in moved:
                        (rollback / name).replace(DATA_DIR / name)
                    rollback.rmdir()
                    raise
                shutil.rmtree(rollback)
                from . import sync
                sync._load_sync_state()
                from ..services.note_security import _tokens, _attempts, _guard
                with _guard:
                    _tokens.clear()
                    _attempts.clear()
        except HTTPException:
            raise
        except (tarfile.TarError, EOFError, OSError) as exc:
            raise HTTPException(400, '无法解析或恢复备份文件') from exc
        except Exception as exc:
            raise HTTPException(500, '恢复失败，请检查服务日志；原始数据已保留用于恢复') from exc
    return {'status': 'ok', 'message': '数据已恢复，建议刷新页面。'}
