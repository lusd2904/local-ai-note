import axios from 'axios';

const api = axios.create({
  baseURL: '/api',
  timeout: 120000,
});

// 笔记本
export const getNotebooks = () => api.get('/notebooks').then(res => res.data);
export const createNotebook = (data) => api.post('/notebooks', data).then(res => res.data);
export const updateNotebook = (id, data) => api.put(`/notebooks/${id}`, data).then(res => res.data);
export const deleteNotebook = (id) => api.delete(`/notebooks/${id}`).then(res => res.data);

// 笔记
export const getNotes = (params = {}) => api.get('/notes', { params }).then(res => res.data);
export const getNoteStats = () => api.get('/notes/stats').then(res => res.data);
export const getNote = (id) => api.get(`/notes/${id}`).then(res => res.data);
export const createNote = (data) => api.post('/notes', data).then(res => res.data);
function noteUnlockHeaders(unlockToken) {
  if (!unlockToken) return {};
  return { 'X-Note-Unlock-Token': unlockToken };
}

function attachUnlockToken(res) {
  const token = res?.data?.unlock_token || res?.headers?.['x-note-unlock-token'] || '';
  if (token && res?.data && typeof res.data === 'object') {
    return { ...res.data, unlock_token: token };
  }
  return res.data;
}

export const updateNote = (id, data, unlockToken) => api.put(`/notes/${id}`, data, {
  headers: noteUnlockHeaders(unlockToken)
}).then(res => res.data);
export const deleteNote = (id, permanent = false) => api.delete(`/notes/${id}`, { params: { permanent } }).then(res => res.data);
export const restoreNote = (id) => api.post(`/notes/${id}/restore`).then(res => res.data);
export const emptyTrash = () => api.delete('/notes/trash/empty').then(res => res.data);

// 录音与音频工坊
// unlockTokens: { [noteId]: token } —— 让已解锁的锁定笔记的录音在列表中可见
function audioListHeaders(unlockTokens) {
  const pairs = Object.entries(unlockTokens || {})
    .filter(([noteId, token]) => noteId && token)
    .map(([noteId, token]) => `${noteId}:${token}`);
  return pairs.length ? { 'X-Note-Unlock-Tokens': pairs.join(',') } : {};
}
export const getAudioRecords = (noteId = null, unlockTokens = {}) => api.get('/audio', {
  params: { note_id: noteId },
  headers: audioListHeaders(unlockTokens)
}).then(res => res.data);
export const getAudioRecord = (id, unlockToken) => api.get(`/audio/${id}`, {
  headers: noteUnlockHeaders(unlockToken)
}).then(res => res.data);
// <audio> 无法携带请求头，锁定录音需带令牌取回后用 blob 地址播放
export const fetchAudioBlobUrl = (fileUrl, unlockToken) => axios.get(fileUrl, {
  responseType: 'blob',
  headers: noteUnlockHeaders(unlockToken)
}).then(res => URL.createObjectURL(res.data));
export const uploadAudio = (formData) => api.post('/audio/upload', formData, {
  headers: { 'Content-Type': 'multipart/form-data' }
}).then(res => res.data);
export const processAudio = (id, unlockToken) => api.post(`/audio/${id}/process`, null, {
  headers: noteUnlockHeaders(unlockToken)
}).then(res => res.data);
export const convertAudioToNote = (id, notebookId = null, unlockToken) => api.post(`/audio/${id}/convert-to-note`, null, {
  params: { notebook_id: notebookId },
  headers: noteUnlockHeaders(unlockToken)
}).then(res => res.data);
export const deleteAudioRecord = (id, unlockToken) => api.delete(`/audio/${id}`, {
  headers: noteUnlockHeaders(unlockToken)
}).then(res => res.data);

// AI 分析与设置
export const analyzeContent = (data) => api.post('/ai/analyze', data).then(res => res.data);
export const chatWithNote = (data) => api.post('/ai/chat', data).then(res => res.data);
export const getAISettings = () => api.get('/ai/settings').then(res => res.data);
export const updateAISettings = (data) => api.post('/ai/settings', data).then(res => res.data);
export const testAIConnection = (payload = {}) => api.post('/ai/test-connection', payload || {}).then(res => res.data);

function isAbortError(err, signal) {
  return signal?.aborted || err?.name === 'AbortError';
}

async function consumeSSE(response, { onChunk, onComplete, onError, signal }) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  let settled = false;

  const onAbort = () => {
    reader.cancel().catch(() => {});
  };
  if (signal) {
    if (signal.aborted) {
      onAbort();
      return;
    }
    signal.addEventListener('abort', onAbort, { once: true });
  }

  const handleFrame = (frame) => {
    const rows = frame.split(/\r?\n/);
    for (const row of rows) {
      const matched = row.match(/^data:\s?(.*)$/);
      if (!matched) continue;
      const payload = matched[1].trim();
      if (!payload || payload === '[DONE]') continue;
      try {
        const data = JSON.parse(payload);
        if (data.error) {
          settled = true;
          if (onError) onError(new Error(data.error));
          return true;
        }
        if (data.chunk && onChunk) onChunk(data.chunk);
        if (data.done) {
          settled = true;
          if (onComplete) onComplete();
          return true;
        }
      } catch (e) {
        // 忽略心跳或半包 JSON
      }
    }
    return false;
  };

  try {
    while (true) {
      if (signal?.aborted) return;
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const frames = buffer.split(/\r?\n\r?\n/);
      buffer = frames.pop() || '';
      for (const frame of frames) {
        if (handleFrame(frame)) return;
      }
    }
    buffer += decoder.decode();
    if (buffer.trim() && handleFrame(buffer)) return;
    if (!settled && onComplete) onComplete();
  } catch (err) {
    if (isAbortError(err, signal)) return;
    if (onError) onError(err);
  } finally {
    if (signal) signal.removeEventListener('abort', onAbort);
  }
}

async function postSSE(url, body, handlers) {
  const { signal } = handlers;
  try {
    if (signal?.aborted) return;
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal
    });
    if (!response.ok) {
      let detail = `HTTP ${response.status}: ${response.statusText}`;
      try {
        const text = await response.text();
        const json = JSON.parse(text);
        if (json?.detail) detail = typeof json.detail === 'string' ? json.detail : JSON.stringify(json.detail);
      } catch (e) {
        // 保留 HTTP 状态文案
      }
      throw new Error(detail);
    }
    await consumeSSE(response, handlers);
  } catch (err) {
    if (isAbortError(err, signal)) return;
    if (handlers.onError) handlers.onError(err);
  }
}

// 🌟 流式 AI 快捷分析算子 (SSE)
export const streamAIAnalyze = async ({ content, action, target_lang, provider, model_name, signal }, onChunk, onComplete, onError) => {
  const body = { content, action, target_lang };
  if (provider) body.provider = provider;
  if (model_name) body.model_name = model_name;
  await postSSE('/api/ai/analyze/stream', body, { onChunk, onComplete, onError, signal });
};

// 🌟 流式 AI Copilot 问答 (SSE)
export const streamAIChat = async ({ messages, note_title, note_content, audio_transcript, provider, model_name, signal }, onChunk, onComplete, onError) => {
  const body = { messages, note_title, note_content, audio_transcript };
  if (provider) body.provider = provider;
  if (model_name) body.model_name = model_name;
  await postSSE('/api/ai/chat/stream', body, { onChunk, onComplete, onError, signal });
};

// 图片上传
export const uploadImage = (file) => {
  const formData = new FormData();
  formData.append('file', file);
  return api.post('/upload/image', formData, {
    headers: { 'Content-Type': 'multipart/form-data' }
  }).then(res => res.data);
};

// 笔记加锁与二次验证
export const lockNote = (id, password) => api.post(`/notes/${id}/lock`, { password }).then(attachUnlockToken);
export const verifyNotePassword = (id, password) => api.post(`/notes/${id}/verify-password`, { password }).then(attachUnlockToken);
export const unlockNote = (id, password) => api.post(`/notes/${id}/unlock`, { password }).then(res => res.data);
export const relockNote = (id, unlockToken) => api.post(`/notes/${id}/relock`, null, {
  headers: noteUnlockHeaders(unlockToken)
}).then(res => res.data);

export const exportNoteFile = async (id, format, unlockToken) => {
  try {
    const res = await api.get(`/notes/${id}/export/${format}`, {
      responseType: 'blob',
      headers: noteUnlockHeaders(unlockToken)
    });
    const disp = res.headers['content-disposition'] || '';
    const match = disp.match(/filename\*?=(?:UTF-8''|")?([^\";]+)/i);
    const filename = match ? decodeURIComponent(match[1].replace(/"/g, '')) : `note.${format || 'bin'}`;
    const url = window.URL.createObjectURL(res.data);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.URL.revokeObjectURL(url);
  } catch (err) {
    if (err.response?.data instanceof Blob) {
      try {
        const text = await err.response.data.text();
        err.response.data = JSON.parse(text);
      } catch (e) {
        // 保留原始错误
      }
    }
    throw err;
  }
};

// 笔记克隆与批量导入
export const cloneNote = (id, unlockToken) => api.post(`/notes/${id}/clone`, null, {
  headers: noteUnlockHeaders(unlockToken)
}).then(res => res.data);
export const batchImportNotes = (files, notebookId = null) => {
  const formData = new FormData();
  for (let i = 0; i < files.length; i++) {
    formData.append('files', files[i]);
  }
  if (notebookId) {
    formData.append('notebook_id', notebookId);
  }
  return api.post('/notes/batch-import', formData, {
    headers: { 'Content-Type': 'multipart/form-data' }
  }).then(res => res.data);
};

// 知识图谱与双向链接
export const getKnowledgeGraph = () => api.get('/notes/graph/data').then(res => res.data);
export const getNoteBacklinks = (id) => api.get(`/notes/${id}/backlinks`).then(res => res.data);

// 闪念速记 (Memos)
export const getMemos = (params = {}) => api.get('/memos', { params }).then(res => res.data);
export const createMemo = (data) => api.post('/memos', data).then(res => res.data);
export const updateMemo = (id, data) => api.put(`/memos/${id}`, data).then(res => res.data);
export const deleteMemo = (id) => api.delete(`/memos/${id}`).then(res => res.data);
export const convertMemosToNote = (data) => api.post('/memos/convert-to-note', data).then(res => res.data);

// 多维数据表 (Databases)
export const getDatabases = (params = {}) => api.get('/databases', { params }).then(res => res.data);
export const getDatabase = (id) => api.get(`/databases/${id}`).then(res => res.data);
export const createDatabase = (data = {}, createSamples = false) => api.post('/databases', data, { params: { create_samples: createSamples } }).then(res => res.data);
export const updateDatabase = (id, data) => api.put(`/databases/${id}`, data).then(res => res.data);
export const deleteDatabase = (id, permanent = false) => api.delete(`/databases/${id}`, { params: { permanent } }).then(res => res.data);
export const restoreDatabase = (id) => api.post(`/databases/${id}/restore`).then(res => res.data);


// 数据行记录 (Rows)
export const createDatabaseRow = (databaseId, data = {}) => api.post(`/databases/${databaseId}/rows`, data).then(res => res.data);
export const updateDatabaseRow = (databaseId, rowId, data) => api.put(`/databases/${databaseId}/rows/${rowId}`, data).then(res => res.data);
export const deleteDatabaseRow = (databaseId, rowId) => api.delete(`/databases/${databaseId}/rows/${rowId}`).then(res => res.data);

export const downloadBackup = async () => {
  const res = await api.post('/system/backup', null, { responseType: 'blob' });
  const disp = res.headers['content-disposition'] || '';
  const match = disp.match(/filename="?([^"]+)"?/i);
  const filename = match ? match[1] : `note_backup_${Date.now()}.tar.gz`;
  const url = window.URL.createObjectURL(res.data);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.URL.revokeObjectURL(url);
};

export const restoreBackup = (file) => {
  const form = new FormData();
  form.append('file', file);
  return api.post('/system/restore', form, {
    headers: { 'Content-Type': 'multipart/form-data' }
  }).then(res => res.data);
};

export default api;


