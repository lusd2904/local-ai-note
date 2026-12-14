"""Process-local note sessions and password attempt protection."""
import secrets
import time
from threading import RLock
from fastapi import HTTPException
TOKEN_TTL = 4 * 60 * 60
LOCKOUT_SECONDS = 60
LOCKED_SUMMARY = '🔒 此重要笔记已设置密码锁定保护'
LOCKED_DETAIL = '该笔记已锁定，请先验证密码解锁后再操作'
_tokens = {}
_attempts = {}
_guard = RLock()

def revoke_tokens(note_id, token=None):
    with _guard:
        for key in list(_tokens):
            if key[0] == note_id and (token is None or secrets.compare_digest(key[1], token)):
                _tokens.pop(key, None)

def issue_token(note_id):
    with _guard:
        now = time.monotonic()
        for key, expiry in list(_tokens.items()):
            if expiry <= now:
                _tokens.pop(key, None)
        token = secrets.token_urlsafe(32)
        _tokens[(note_id, token)] = now + TOKEN_TTL
        return token

def valid_token(note_id, token):
    if not token:
        return False
    with _guard:
        key = (note_id, token)
        if _tokens.get(key, 0) <= time.monotonic():
            _tokens.pop(key, None)
            return False
        _tokens[key] = time.monotonic() + TOKEN_TTL
        return True

def require_token(note, token):
    if note.is_locked and not valid_token(note.id, token):
        raise HTTPException(403, LOCKED_DETAIL)

def check_password(note, password, verifier):
    with _guard:
        now = time.monotonic()
        count, until = _attempts.get(note.id, (0, 0))
        if until > now:
            raise HTTPException(429, '密码验证失败次数过多，请在 60 秒后重试')
        if until:
            count = 0
        if not note.password_hash or not verifier(note.password_hash, password):
            count += 1
            _attempts[note.id] = (count, now + LOCKOUT_SECONDS if count >= 5 else 0)
            if count >= 5:
                raise HTTPException(429, '连续 5 次密码错误，已锁定 60 秒，请稍后重试')
            raise HTTPException(400, '密码错误')
        _attempts.pop(note.id, None)
