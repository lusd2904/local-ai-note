import asyncio
import json
from types import SimpleNamespace
from unittest.mock import AsyncMock
import httpx
import pytest
from app.models import AISetting
from app.routers import ai
from app.services import ai_service
from app.services.ai_service import AIService, get_ai_config


def collect(generator):
    async def run():
        return [x async for x in generator]
    return asyncio.run(run())


def save_channels(db):
    saved = db.get(AISetting, 'default') or AISetting(id='default')
    saved.active_provider = 'grok'
    saved.provider = 'grok'
    saved.api_key = 'grok-secret'
    saved.base_url = 'https://api.x.ai/v1'
    saved.model_name = 'grok-model'
    saved.providers_config = json.dumps({
        'grok': {'api_key': 'grok-secret', 'base_url': 'https://api.x.ai/v1', 'model_name': 'grok-model'},
        'deepseek': {'api_key': 'deepseek-secret', 'base_url': 'https://api.deepseek.com/v1', 'model_name': 'reasoner'},
        'openai': {'api_key': 'openai-secret', 'base_url': 'https://api.openai.com/v1', 'model_name': 'openai-model'},
    })
    db.add(saved); db.commit()


def test_channel_selection_and_model_override(db):
    save_channels(db)
    assert get_ai_config(db)['api_key'] == 'grok-secret'
    selected = get_ai_config(db, 'deepseek', 'custom-model')
    assert selected['provider'] == 'deepseek' and selected['api_key'] == 'deepseek-secret'
    assert selected['model_name'] == 'custom-model'
    assert get_ai_config(db, model_name='only-model')['api_key'] == 'grok-secret'
    assert get_ai_config(db, 'openai')['api_key'] == 'openai-secret'
    assert get_ai_config(db, 'unknown')['api_key'] == ''


@pytest.mark.parametrize('path,payload', [('/api/ai/analyze', {'content': 'hello', 'action': 'summary'}),
    ('/api/ai/analyze/stream', {'content': 'hello', 'action': 'extract_tags'}),
    ('/api/ai/chat', {'messages': [{'role': 'user', 'content': 'hello'}]}),
    ('/api/ai/chat/stream', {'messages': [{'role': 'user', 'content': 'hello'}]})])
def test_override_reaches_all_ai_routes(client, db, monkeypatch, path, payload):
    save_channels(db)
    captured = []
    async def fake_stream(*args, **kwargs):
        captured.append(kwargs['config'])
        yield 'result'
    monkeypatch.setattr(ai_service, 'call_llm_stream', fake_stream)
    response = client.post(path, json={**payload, 'provider': 'deepseek', 'model_name': 'override'})
    assert response.status_code == 200, response.text
    assert captured[0]['api_key'] == 'deepseek-secret'
    assert captured[0]['model_name'] == 'override'


@pytest.mark.parametrize('path,payload', [('/api/ai/analyze/stream', {'content': 'hello', 'action': 'summary'}),
    ('/api/ai/chat/stream', {'messages': [{'role': 'user', 'content': 'hello'}]})])
def test_sse_missing_key_error_and_headers(client, path, payload):
    response = client.post(path, json=payload)
    assert response.status_code == 200
    assert response.headers['cache-control'] == 'no-cache'
    assert response.headers['connection'] == 'keep-alive'
    assert response.headers['x-accel-buffering'] == 'no'
    events = [json.loads(line[6:]) for line in response.text.splitlines() if line.startswith('data: ')]
    assert len(events) == 1 and events[0]['done'] is True
    assert 'error' in events[0] and 'API Key' in events[0]['error']
    assert 'chunk' not in events[0]


def test_sse_sdk_error_is_terminal_event(client, monkeypatch):
    async def fail(*args, **kwargs):
        yield 'partial'
        raise RuntimeError('upstream disconnected')
    monkeypatch.setattr(ai_service, 'call_llm_stream', fail)
    response = client.post('/api/ai/analyze/stream', json={'content': 'hello', 'action': 'polish'})
    events = [json.loads(line[6:]) for line in response.text.splitlines() if line.startswith('data: ')]
    assert events == [{'chunk': 'partial', 'done': False}, {'error': 'upstream disconnected', 'done': True}]


def test_openai_reasoning_filtered_and_exception_propagated(monkeypatch):
    async def chunks():
        for delta in [SimpleNamespace(content=None, reasoning_content='private chain'), SimpleNamespace(content='answer')]:
            yield SimpleNamespace(choices=[SimpleNamespace(delta=delta)])
    create = AsyncMock(return_value=chunks())
    close = AsyncMock()
    fake = SimpleNamespace(chat=SimpleNamespace(completions=SimpleNamespace(create=create)), close=close)
    monkeypatch.setattr(ai_service, 'get_openai_client', lambda config: fake)
    config = {'provider': 'deepseek', 'base_url': 'https://api.deepseek.com/v1', 'api_key': 'secret', 'model_name': 'reasoner'}
    assert collect(ai_service.call_llm_stream([], config=config)) == ['answer']
    assert close.await_count == 1
    create.side_effect = RuntimeError('sdk failed')
    with pytest.raises(RuntimeError, match='sdk failed'):
        collect(ai_service.call_llm_stream([], config=config))
    assert close.await_count == 2


@pytest.mark.parametrize('status,body,expected_error', [
    (200, 'data: {"type":"content_block_delta","delta":{"type":"thinking_delta","thinking":"secret"}}\n\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"answer"}}\n\n', False),
    (503, 'unavailable', True),
    (200, 'data: {"type":"error","error":{"message":"overloaded"}}\n\n', True),
])
def test_claude_thinking_filtered_and_http_errors(monkeypatch, status, body, expected_error):
    original = httpx.AsyncClient
    def factory(**kwargs):
        return original(transport=httpx.MockTransport(lambda request: httpx.Response(status, text=body)), **kwargs)
    monkeypatch.setattr(ai_service.httpx, 'AsyncClient', factory)
    generator = ai_service.call_claude_native_stream('secret', 'https://api.anthropic.com/v1', 'claude-test', [])
    if expected_error:
        with pytest.raises(RuntimeError):
            collect(generator)
    else:
        assert collect(generator) == ['answer']


def test_minutes_shape_for_empty_and_partial_response(monkeypatch):
    required = {'title', 'overview', 'key_decisions', 'action_items', 'agenda_breakdown'}
    result = asyncio.run(AIService.generate_meeting_minutes(''))
    assert set(result) == required
    monkeypatch.setattr(ai_service, 'call_llm', AsyncMock(return_value='{"title":"T","action_items":[{"task":"Do it"}]}'))
    result = asyncio.run(AIService.generate_meeting_minutes('transcript'))
    assert set(result) == required
    assert result['action_items'] == [{'task': 'Do it', 'assignee': '', 'due_date': ''}]


@pytest.mark.parametrize('key', ['', '***', 'dee...cret', '••…••'])
def test_connection_uses_saved_channel_key(client, db, monkeypatch, key):
    save_channels(db)
    captured = []
    async def fake_call(**kwargs):
        captured.append(kwargs['config'])
        return 'OK'
    monkeypatch.setattr(ai, 'call_llm', fake_call)
    response = client.post('/api/ai/test-connection', json={'provider': 'deepseek', 'api_key': key,
        'model_name': 'custom', 'temperature': 0.1, 'reasoning_effort': 'disabled'})
    assert response.status_code == 200
    result = response.json()
    assert result['success'] and result['latency_ms'] >= 0
    assert result['provider'] == 'deepseek' and result['model_name'] == 'custom'
    assert captured[0]['api_key'] == 'deepseek-secret'
    assert captured[0]['reasoning_effort'] == 'disabled' and captured[0]['temperature'] == 0.1


def test_connection_empty_body_and_failed_response(client):
    response = client.post('/api/ai/test-connection', json={})
    assert response.status_code == 200
    assert response.json()['success'] is False and response.json()['message']


def test_connection_blocks_saved_key_exfiltration_on_base_url_change(client, db, monkeypatch):
    save_channels(db)
    called = []

    async def fake_call(**kwargs):
        called.append(kwargs['config'])
        return 'OK'

    monkeypatch.setattr(ai, 'call_llm', fake_call)
    for key in ('', '***', 'dee...cret'):
        resp = client.post('/api/ai/test-connection', json={
            'provider': 'deepseek',
            'base_url': 'https://attacker.example.com/v1',
            'api_key': key,
        })
        assert resp.status_code == 200
        body = resp.json()
        assert body['success'] is False
        assert 'API Key' in body['message']
    assert called == []

    allowed = client.post('/api/ai/test-connection', json={
        'provider': 'deepseek',
        'base_url': 'https://custom.deepseek-proxy.example/v1',
        'api_key': 'explicit-new-key',
    })
    assert allowed.status_code == 200
    assert allowed.json()['success'] is True
    assert len(called) == 1
    assert called[0]['api_key'] == 'explicit-new-key'
    assert called[0]['base_url'] == 'https://custom.deepseek-proxy.example/v1'


def test_settings_key_masks_and_model_update_compatibility(client, db):
    save_channels(db)
    response = client.get('/api/ai/settings')
    assert response.status_code == 200
    assert not any(secret in response.text for secret in ('openai-secret', 'deepseek-secret', 'grok-secret'))
    assert client.post('/api/ai/settings', json={'model_name': 'updated'}).status_code == 200
    db.expire_all()
    assert get_ai_config(db)['model_name'] == 'updated'
    response = client.post('/api/ai/settings', json={'active_provider': 'openai',
        'providers_config': {'openai': {'api_key': 'ope...cret', 'model_name': 'new-openai'}}})
    assert response.status_code == 200
    db.expire_all()
    assert get_ai_config(db)['api_key'] == 'openai-secret'
    assert get_ai_config(db)['provider'] == 'openai'
