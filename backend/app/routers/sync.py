import os
import json
import socket
import secrets
import time
from datetime import datetime, timezone
from typing import Dict, Any, List, Optional
from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session
from ..database import get_db
from ..config import DATA_DIR
from ..models import Note, Notebook, AudioRecord, AISetting, Memo, SyncTombstone, Database
from ..services.deletion_service import add_tombstone
from .notebooks import get_all_descendant_ids
from ..schemas import (
    SyncInfoOut, SyncPairRequest, SyncPairOut,
    SyncPullRequest, SyncPullOut,
    SyncPushRequest, SyncPushOut,
    SyncTwoWayRequest, SyncTwoWayOut
)

router = APIRouter(prefix="/api/sync", tags=["sync"])

# 局域网配对状态管理
SYNC_PORT = int(os.getenv("SYNC_PORT", "8008"))
MAX_SYNC_NOTES = 500       # 单次同步最大笔记数 (M4: DoS 防护)
MAX_SYNC_MEMOS = 500
MAX_SYNC_NOTEBOOKS = 100   # 单次同步最大笔记本数
PAIRING_CODE_TTL = 300     # 配对码有效期 (秒) — 5分钟自动轮换 (C2)
MAX_PAIR_FAILURES = 5      # 最大连续配对失败次数 (C2)
PAIR_LOCKOUT_SECONDS = 60  # 锁定时长 (秒) (C2)

# 运行时状态（持久化到 data/sync_state.json，避免 Docker 重启后要重新扫码）
_STATE_FILE = DATA_DIR / "sync_state.json"
_SERVER_TOKEN = secrets.token_hex(16)
_PAIRED_DEVICES: Dict[str, Dict[str, Any]] = {}

# C2: 配对码自动轮换管理
_pairing_state = {
    "code": str(100000 + secrets.randbelow(900000)),  # 6位纯数字码，更易于手机输入
    "created_at": time.time(),
    "fail_count": 0,
    "locked_until": 0.0
}


def _persist_sync_state():
    try:
        DATA_DIR.mkdir(parents=True, exist_ok=True)
        payload = {
            "server_token": _SERVER_TOKEN,
            "paired_devices": _PAIRED_DEVICES,
            "pairing_state": _pairing_state,
        }
        _STATE_FILE.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
    except Exception:
        pass


def _load_sync_state():
    global _SERVER_TOKEN, _PAIRED_DEVICES, _pairing_state
    try:
        if not _STATE_FILE.exists():
            _persist_sync_state()
            return
        data = json.loads(_STATE_FILE.read_text(encoding="utf-8"))
        if data.get("server_token"):
            _SERVER_TOKEN = data["server_token"]
        if isinstance(data.get("paired_devices"), dict):
            _PAIRED_DEVICES = data["paired_devices"]
        saved = data.get("pairing_state") or {}
        if isinstance(saved, dict):
            _pairing_state.update({k: saved[k] for k in saved if k in _pairing_state})
    except Exception:
        pass


_load_sync_state()


def _get_or_rotate_pairing_code() -> str:
    """获取当前配对码，若已过期则自动轮换 (C2)"""
    now = time.time()
    if now - _pairing_state["created_at"] > PAIRING_CODE_TTL:
        _pairing_state["code"] = str(100000 + secrets.randbelow(900000))
        _pairing_state["created_at"] = now
        _pairing_state["fail_count"] = 0
        _pairing_state["locked_until"] = 0.0
        _persist_sync_state()
    return _pairing_state["code"]


def get_local_ip() -> str:
    """获取本机真实局域网 IP 地址（例如 192.168.1.100）"""
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.connect(("8.8.8.8", 80))
        ip = s.getsockname()[0]
        s.close()
        return ip
    except Exception:
        try:
            return socket.gethostbyname(socket.gethostname())
        except Exception:
            return "127.0.0.1"


def parse_iso_datetime(dt_val: Any) -> Optional[datetime]:
    if not dt_val:
        return None
    try:
        value = dt_val if isinstance(dt_val, datetime) else datetime.fromisoformat(str(dt_val).replace("Z", "+00:00"))
        return value.astimezone(timezone.utc).replace(tzinfo=None) if value.tzinfo else value
    except (ValueError, TypeError):
        return None


def verify_sync_token(token: Optional[str]):
    if not token:
        raise HTTPException(401, "未授权的同步请求，请先配对设备")
    match = next((key for key in _PAIRED_DEVICES if secrets.compare_digest(token.encode(), key.encode())), None)
    if not secrets.compare_digest(token.encode(), _SERVER_TOKEN.encode()) and not match:
        raise HTTPException(401, "未授权的同步请求，请先配对设备")
    if match:
        _PAIRED_DEVICES[match]["last_synced_at"] = datetime.utcnow().isoformat()
        _persist_sync_state()


def deleted_ids(db, last_sync, prefix=""):
    query = db.query(SyncTombstone)
    if last_sync:
        query = query.filter(SyncTombstone.deleted_at > last_sync)
    result = {f"{prefix}deleted_{kind}_ids": [] for kind in ("note", "notebook", "memo")}
    for tombstone in query.all():
        key = f"{prefix}deleted_{tombstone.entity_type}_ids"
        if key in result and tombstone.entity_id not in result[key]:
            result[key].append(tombstone.entity_id)
    return result


def audio_sync_query(db):
    # Linked transcripts and summaries inherit the note's lock protection.
    return db.query(AudioRecord).filter(~AudioRecord.note_id.in_(
        db.query(Note.id).filter(Note.is_locked == True)
    ) | AudioRecord.note_id.is_(None))


def _serialize_note(n, include_password_hash: bool = False) -> dict:
    """统一笔记序列化工具，C3: 默认过滤 password_hash"""
    try:
        tags = json.loads(n.tags) if n.tags else []
    except Exception:
        tags = []
    result = {
        "id": n.id,
        "notebook_id": n.notebook_id,
        "title": n.title,
        "content": "" if n.is_locked else n.content,
        "content_json": "" if n.is_locked else n.content_json,
        "summary": "🔒 此重要笔记已设置密码锁定保护" if n.is_locked else n.summary,
        "tags": tags,
        "is_starred": bool(n.is_starred),
        "is_trashed": bool(n.is_trashed),
        "is_locked": bool(n.is_locked),
        "password_hash": None,  # C3: 密码哈希不通过同步接口传输
        "created_at": n.created_at.isoformat() if n.created_at else None,
        "updated_at": n.updated_at.isoformat() if n.updated_at else None
    }
    return result


def _serialize_notebook(nb) -> dict:
    return {
        "id": nb.id,
        "name": nb.name,
        "parent_id": nb.parent_id,
        "color": nb.color,
        "icon": nb.icon,
        "sort_order": nb.sort_order,
        "created_at": nb.created_at.isoformat() if nb.created_at else None,
        "updated_at": nb.updated_at.isoformat() if nb.updated_at else None
    }


def _serialize_audio(a) -> dict:
    return {
        "id": a.id,
        "note_id": a.note_id,
        "file_name": a.file_name,
        "file_path": a.file_path,
        "file_size": a.file_size,
        "duration": a.duration,
        "mime_type": a.mime_type,
        "transcription": a.transcription,
        "ai_summary": a.ai_summary,
        "status": a.status,
        "created_at": a.created_at.isoformat() if a.created_at else None,
        "updated_at": a.updated_at.isoformat() if a.updated_at else None
    }


def _serialize_memo(m) -> dict:
    try:
        tags = json.loads(m.tags) if m.tags else []
    except Exception:
        tags = []
    try:
        images = json.loads(m.images) if m.images else []
    except Exception:
        images = []
    return {
        "id": m.id,
        "content": m.content,
        "images": images,
        "tags": tags,
        "is_pinned": bool(m.is_pinned),
        "is_archived": bool(m.is_archived),
        "created_at": m.created_at.isoformat() if m.created_at else None,
        "updated_at": m.updated_at.isoformat() if m.updated_at else None
    }



# ─── C1 修复: /info 不再暴露 Token ───

@router.get("/info", response_model=SyncInfoOut)
def get_sync_info():
    """获取 Mac 服务端局域网同步与配对信息（C1: 不再返回 Token）"""
    local_ip = get_local_ip()
    hostname = socket.gethostname()
    device_name = f"Mac ({hostname.split('.')[0]})"
    pairing_code = _get_or_rotate_pairing_code()

    # C1: 二维码仅包含地址与配对码，不包含 Token
    qr_payload = {
        "type": "local_ai_note_sync",
        "server_url": f"http://{local_ip}:{SYNC_PORT}",
        "pairing_code": pairing_code,
        "device_name": device_name,
        "version": "1.0"
    }

    return {
        "server_ip": local_ip,
        "port": SYNC_PORT,
        "device_name": device_name,
        "pairing_code": pairing_code,
        "token": "",  # C1: 不再暴露 Token，Schema 兼容保留空字符串
        "qr_data": json.dumps(qr_payload, ensure_ascii=False)
    }


# ─── C2 修复: 配对接口增加暴力破解防护 ───

@router.post("/pair", response_model=SyncPairOut)
def pair_device(data: SyncPairRequest):
    """iOS / 移动端设备通过配对码请求配对（C2: 含暴力破解防护）"""
    global _PAIRED_DEVICES

    # C2: 检查是否处于锁定状态
    now = time.time()
    if now < _pairing_state["locked_until"]:
        remaining = int(_pairing_state["locked_until"] - now)
        raise HTTPException(
            status_code=429,
            detail=f"配对尝试次数过多，请等待 {remaining} 秒后重试"
        )

    current_code = _get_or_rotate_pairing_code()

    # 验证配对码
    if not secrets.compare_digest(data.pairing_code.strip().encode(), current_code.encode()):
        # C2: 记录失败次数
        _pairing_state["fail_count"] += 1
        _persist_sync_state()
        if _pairing_state["fail_count"] >= MAX_PAIR_FAILURES:
            _pairing_state["locked_until"] = now + PAIR_LOCKOUT_SECONDS
            _pairing_state["fail_count"] = 0
            # 锁定时自动轮换配对码
            _pairing_state["code"] = str(100000 + secrets.randbelow(900000))
            _pairing_state["created_at"] = now
            _persist_sync_state()
            raise HTTPException(
                status_code=429,
                detail=f"连续 {MAX_PAIR_FAILURES} 次配对失败，已锁定 {PAIR_LOCKOUT_SECONDS} 秒并重新生成配对码"
            )
        raise HTTPException(
            status_code=400,
            detail=f"配对码错误，请重新核对 Mac 屏幕上的 6 位配对码（剩余 {MAX_PAIR_FAILURES - _pairing_state['fail_count']} 次机会）"
        )

    # 配对成功，重置失败计数
    _pairing_state["fail_count"] = 0

    # 为配对设备生成独立 Token
    device_token = secrets.token_hex(16)
    _PAIRED_DEVICES[device_token] = {
        "device_id": data.device_id,
        "device_name": data.device_name,
        "paired_at": datetime.utcnow().isoformat(),
        "last_synced_at": None
    }
    _persist_sync_state()

    # C1: Token 仅在配对成功后返回
    return {
        "status": "paired",
        "token": device_token,
        "server_name": f"Mac ({socket.gethostname().split('.')[0]})",
        "server_time": datetime.utcnow()
    }


@router.post("/pull", response_model=SyncPullOut)
def pull_changes(data: SyncPullRequest, db: Session = Depends(get_db)):
    """增量拉取自上次同步以来的服务端数据变动"""
    verify_sync_token(data.token)
    last_sync = parse_iso_datetime(data.last_sync_time)

    nb_query = db.query(Notebook)
    if last_sync:
        nb_query = nb_query.filter(Notebook.updated_at > last_sync)
    notebooks = nb_query.all()

    note_query = db.query(Note)
    if last_sync:
        note_query = note_query.filter(Note.updated_at > last_sync)
    notes = note_query.all()

    audio_query = audio_sync_query(db)
    if last_sync:
        audio_query = audio_query.filter(AudioRecord.updated_at > last_sync)
    audios = audio_query.all()

    memo_query = db.query(Memo)
    if last_sync:
        memo_query = memo_query.filter(Memo.updated_at > last_sync)
    memos = memo_query.all()

    return {
        "notebooks": [_serialize_notebook(nb) for nb in notebooks],
        "notes": [_serialize_note(n) for n in notes],  # C3: password_hash 已过滤
        "memos": [_serialize_memo(m) for m in memos],
        "audio_records": [_serialize_audio(a) for a in audios],
        **deleted_ids(db, last_sync),
        "sync_timestamp": datetime.utcnow()
    }


# ─── M4 修复: 同步请求大小限制 + C3: 密码哈希过滤 ───

@router.post("/two-way", response_model=SyncTwoWayOut)
def sync_two_way(data: SyncTwoWayRequest, db: Session = Depends(get_db)):
    """
    一键原子双向增量同步：
    1. 接收 iOS 客户端本地新增与修改的数据（笔记、笔记本、闪念速记），根据 updated_at 智能合并写入 Mac SQLite
    2. 查询 Mac 服务端更新的数据，一并返回给 iOS 客户端更新本地 IndexedDB
    """
    verify_sync_token(data.token)

    if len(data.notes) > MAX_SYNC_NOTES or len(data.notebooks) > MAX_SYNC_NOTEBOOKS or len(data.memos) > MAX_SYNC_MEMOS:
        raise HTTPException(400, "单次同步笔记/闪念最多 500 条，笔记本最多 100 个")
    if max(len(data.deleted_note_ids), len(data.deleted_notebook_ids), len(data.deleted_memo_ids), len(data.audio_records)) > 500:
        raise HTTPException(400, "单次同步记录过多")
    sync_now = datetime.utcnow()
    last_sync = parse_iso_datetime(data.last_sync_time)
    tombstones = {(t.entity_type, t.entity_id) for t in db.query(SyncTombstone).all()}
    inserted_notes = updated_notes = inserted_notebooks = updated_notebooks = 0
    notebook_updates = []
    for payload in data.notebooks:
        nid = payload.get("id")
        if not nid or ("notebook", nid) in tombstones:
            continue
        item = db.get(Notebook, nid)
        updated = parse_iso_datetime(payload.get("updated_at")) or sync_now
        if item and item.updated_at and updated <= parse_iso_datetime(item.updated_at):
            continue
        if not item:
            item = Notebook(id=nid, name=payload.get("name") or "新建分类", parent_id=None,
                            created_at=parse_iso_datetime(payload.get("created_at")) or sync_now)
            db.add(item)
            inserted_notebooks += 1
        else:
            updated_notebooks += 1
        for key in ("name", "color", "icon", "sort_order"):
            if key in payload and payload[key] is not None:
                setattr(item, key, payload[key])
        item.updated_at = updated
        notebook_updates.append((item, payload.get("parent_id")))
        db.flush()
    parents = dict(db.query(Notebook.id, Notebook.parent_id).all())
    for item, parent in notebook_updates:
        cursor, visited = parent, {item.id}
        valid = parent is None or parent in parents
        while cursor and valid:
            if cursor in visited:
                valid = False
                break
            visited.add(cursor)
            cursor = parents.get(cursor)
        if valid:
            item.parent_id = parent
            parents[item.id] = parent
    db.flush()

    def json_array(value):
        if isinstance(value, str):
            try:
                value = json.loads(value)
            except ValueError:
                value = []
        return json.dumps(value if isinstance(value, list) else [], ensure_ascii=False)

    for payload in data.notes:
        nid = payload.get("id")
        if not nid or ("note", nid) in tombstones:
            continue
        item = db.get(Note, nid)
        updated = parse_iso_datetime(payload.get("updated_at")) or sync_now
        if item and item.updated_at and updated <= parse_iso_datetime(item.updated_at):
            continue
        if not item:
            # A redacted locked note cannot be safely imported without its local password.
            if payload.get("is_locked"):
                continue
            item = Note(id=nid, is_locked=False, created_at=parse_iso_datetime(payload.get("created_at")) or sync_now)
            db.add(item)
            inserted_notes += 1
        else:
            updated_notes += 1
        # A locked client sends a redacted representation with blank content.
        # Never let that representation erase an unlocked server copy.
        content_applied = not item.is_locked and not payload.get("is_locked")
        if content_applied:
            for key in ("title", "content", "content_json", "summary"):
                if key in payload and payload[key] is not None:
                    setattr(item, key, payload[key])
            if "tags" in payload:
                item.tags = json_array(payload["tags"])
        # Metadata from a redacted payload is equally untrusted: since it does not
        # advance updated_at, applying it would re-overwrite other devices' changes
        # on every sync.
        if content_applied:
            if "notebook_id" in payload:
                parent = payload.get("notebook_id")
                item.notebook_id = parent if parent in parents else None
            for key in ("is_starred", "is_trashed"):
                if key in payload:
                    setattr(item, key, bool(payload[key]))
        # The password and lock state can only change through the password routes.
        # A redacted payload carried no content, so it must not advance the
        # content timestamp and shadow a later real edit.
        if content_applied or not item.updated_at:
            item.updated_at = updated
        db.flush()

    for payload in data.memos:
        mid = payload.get("id")
        if not mid or ("memo", mid) in tombstones:
            continue
        item = db.get(Memo, mid)
        updated = parse_iso_datetime(payload.get("updated_at")) or sync_now
        if item and item.updated_at and updated <= parse_iso_datetime(item.updated_at):
            continue
        if not item:
            item = Memo(id=mid, content=payload.get("content") or "",
                        created_at=parse_iso_datetime(payload.get("created_at")) or sync_now)
            db.add(item)
        if "content" in payload:
            item.content = payload["content"] or ""
        for key in ("tags", "images"):
            if key in payload:
                setattr(item, key, json_array(payload[key]))
        for key in ("is_pinned", "is_archived"):
            if key in payload:
                setattr(item, key, bool(payload[key]))
        item.updated_at = updated
        db.flush()

    # Client note deletion retains the established soft-trash semantics.
    for nid in data.deleted_note_ids:
        note = db.get(Note, nid)
        if note:
            note.is_trashed = True
            note.updated_at = sync_now
    for nid in data.deleted_notebook_ids:
        ids = get_all_descendant_ids(nid, db)
        db.query(Note).filter(Note.notebook_id.in_(ids)).update({"notebook_id": None}, synchronize_session='fetch')
        db.query(Database).filter(Database.notebook_id.in_(ids)).update({"notebook_id": None}, synchronize_session='fetch')
        db.query(Notebook).filter(Notebook.id.in_(ids)).update({"parent_id": None}, synchronize_session='fetch')
        for deleted_id in ids:
            add_tombstone(db, "notebook", deleted_id)
        db.query(Notebook).filter(Notebook.id.in_(ids)).delete(synchronize_session='fetch')
    for mid in data.deleted_memo_ids:
        item = db.get(Memo, mid)
        if item:
            db.delete(item)
        add_tombstone(db, "memo", mid)
    db.commit()

    def changed(model):
        query = audio_sync_query(db) if model is AudioRecord else db.query(model)
        if last_sync:
            query = query.filter(model.updated_at > last_sync)
        return query.all()
    server_notes, server_notebooks = changed(Note), changed(Notebook)
    server_memos, server_audios = changed(Memo), changed(AudioRecord)
    return {
        "status": "success",
        "server_notebooks": [_serialize_notebook(x) for x in server_notebooks],
        "server_notes": [_serialize_note(x) for x in server_notes],
        "server_memos": [_serialize_memo(x) for x in server_memos],
        "server_audio_records": [_serialize_audio(x) for x in server_audios],
        **deleted_ids(db, last_sync, "server_"),
        "sync_timestamp": sync_now,
        "stats": {"pushed_notes_inserted": inserted_notes, "pushed_notes_updated": updated_notes,
                  "pushed_notebooks_inserted": inserted_notebooks, "pushed_notebooks_updated": updated_notebooks,
                  "pulled_notes_count": len(server_notes), "pulled_notebooks_count": len(server_notebooks),
                  "pulled_memos_count": len(server_memos)}
    }


@router.post("/push", response_model=SyncPushOut)
def push_changes(data: SyncPushRequest, db: Session = Depends(get_db)):
    result = sync_two_way(SyncTwoWayRequest(**data.model_dump()), db)
    stats = result["stats"]
    return {"status": result["status"], "inserted_notes": stats["pushed_notes_inserted"],
            "updated_notes": stats["pushed_notes_updated"], "inserted_notebooks": stats["pushed_notebooks_inserted"],
            "updated_notebooks": stats["pushed_notebooks_updated"], "sync_timestamp": result["sync_timestamp"]}
