import React, { useState, useEffect, useRef } from 'react';
import { useEditor, EditorContent } from '@tiptap/react';
import { BubbleMenu } from '@tiptap/react/menus';
import StarterKit from '@tiptap/starter-kit';
import Image from '@tiptap/extension-image';
import Placeholder from '@tiptap/extension-placeholder';
import { Table } from '@tiptap/extension-table';
import { TableRow } from '@tiptap/extension-table-row';
import { TableCell } from '@tiptap/extension-table-cell';
import { TableHeader } from '@tiptap/extension-table-header';
import { HorizontalRule } from '@tiptap/extension-horizontal-rule';
import { Underline } from '@tiptap/extension-underline';
import { 
  Bold, Italic, Heading1, Heading2, Heading3, List, ListOrdered, 
  Code, Quote, Image as ImageIcon, Sparkles, Wand2, Tag, 
  Folder, Network, Bot, Download, Check, RefreshCw, X, FileText, Lock, Unlock, Eye, EyeOff, BookOpenCheck,
  Table as TableIcon, Minus, Strikethrough, Underline as UnderlineIcon, Copy, Edit3, ChevronDown, CheckCheck,
  Link2, BookOpen, ChevronLeft, MoreHorizontal
} from 'lucide-react';
import { uploadImage, streamAIAnalyze, getNoteBacklinks } from '../api/client';
import LockModal from './LockModal';
import { tiptapJsonToMarkdown, makeSummary } from '../utils/markdown';

// 🌟 将 Markdown 格式转换为 Tiptap 能直接渲染为高清图片与富文本的 HTML
function markdownToRichHTML(md) {
  if (!md) return '';
  let html = md;
  // 1. 将 ![图片说明](url) 转换为 <img src="url" alt="图片说明" />
  html = html.replace(/!\[([^\]]*)\]\(([^)]+)\)/g, '<img src="$2" alt="$1" />');
  // 2. 将粗体 **text** 转换为 <strong>text</strong>
  html = html.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  // 3. 将斜体 *text* 转换为 <em>text</em>
  html = html.replace(/(^|[^*])\*([^*]+)\*/g, '$1<em>$2</em>');
  // 4. 将标题转换为标准 HTML 标题
  html = html.replace(/^### (.*$)/gim, '<h3>$1</h3>');
  html = html.replace(/^## (.*$)/gim, '<h2>$1</h2>');
  html = html.replace(/^# (.*$)/gim, '<h1>$1</h1>');
  // 5. 将引用转换为 <blockquote>
  html = html.replace(/^> (.*$)/gim, '<blockquote>$1</blockquote>');
  // 6. 将 [[双向链接]] 转换为带图标与高亮背景的内链标签
  html = html.replace(/\[\[([^\]]+)\]\]/g, '<span class="inline-flex items-center space-x-1 px-2 py-0.5 mx-0.5 rounded-lg bg-blue-50 dark:bg-blue-950/60 text-blue-600 dark:text-blue-300 font-semibold border border-blue-200/80 dark:border-blue-800 text-xs shadow-xs select-none cursor-pointer hover:underline" data-internal-link="$1">🔗 $1</span>');
  // 7. 换行
  html = html.replace(/\n\n/g, '</p><p>');
  html = html.replace(/\n/g, '<br/>');
  return `<p>${html}</p>`;
}

function parseNoteContent(note) {
  if (!note) return '';
  if (note.content_json) {
    try {
      const parsed = JSON.parse(note.content_json);
      if (parsed && typeof parsed === 'object') {
        return parsed;
      }
    } catch (e) {
      // 忽略 JSON 解析失败，回退到 Markdown 转换
    }
  }
  return markdownToRichHTML(note.content || '');
}

/**
 * 🌟 万能 AI 标签提取解析器：
 * 兼容标准 JSON 数组、Markdown 代码块、#标签、列表格式、顿号逗号分隔等多种输出形式
 */
export function parseTagsFromAIResponse(resText) {
  if (!resText || typeof resText !== 'string') return [];
  const text = resText.trim();
  
  // 1. 尝试直接从文本中提取 JSON 数组 [ ... ]
  const jsonMatch = text.match(/\[[\s\S]*?\]/);
  if (jsonMatch) {
    try {
      const normalizedJson = jsonMatch[0].replace(/'/g, '"');
      const parsed = JSON.parse(normalizedJson);
      if (Array.isArray(parsed) && parsed.length > 0) {
        return parsed.map(t => String(t).replace(/^[#\s]+/, '').trim()).filter(Boolean);
      }
    } catch (e) {}
  }

  // 2. 尝试提取 #标签 格式
  const hashTags = text.match(/#([\w\u4e00-\u9fa5\-]+)/g);
  if (hashTags && hashTags.length > 0) {
    return hashTags.map(t => t.replace(/^#/, '').trim()).filter(Boolean);
  }

  // 3. 尝试提取列表格式 (如 1. 标签 或 - 标签 或 • 标签)
  const listItems = text.split('\n')
    .map(line => line.replace(/^[\s*\-•\d\.\、]+/, '').trim())
    .map(line => line.replace(/^["'“”‘’]|["'“”‘’]$/g, '').trim())
    .filter(line => line && line.length <= 20 && !line.includes('：') && !line.includes(':') && !line.includes('如下'));
  if (listItems.length > 1) {
    return listItems.slice(0, 6);
  }

  // 4. 尝试顿号/逗号分隔 (如 标签1、标签2、标签3)
  if (text.includes('、') || text.includes(',')) {
    const splitTags = text.split(/[、,，\n]+/)
      .map(t => t.replace(/^[\s*\-•\d\.\、"']+|["'“”‘’]$/g, '').trim())
      .filter(t => t && t.length <= 20 && !t.includes('如下'));
    if (splitTags.length > 0) {
      return splitTags.slice(0, 6);
    }
  }

  if (listItems.length === 1) {
    return listItems;
  }

  return [];
}

// 🌟 空状态占位视图（当没有选中笔记时显示，无需初始化 Tiptap 引擎）
function EmptyEditor({ onBack, layout }) {
  return (
    <div className="flex-1 flex flex-col items-center justify-center bg-mac-editor dark:bg-mac-editorDark text-gray-400 select-none h-full">
      {layout === 'mobile' && onBack && (
        <div className="absolute top-0 left-0 right-0 h-12 flex items-center px-1">
          <button type="button" onClick={onBack} className="p-2 min-w-[44px] min-h-[44px]" aria-label="返回">
            <ChevronLeft className="w-6 h-6 text-gray-800 dark:text-gray-100" />
          </button>
        </div>
      )}
      <div className="text-center space-y-3">
        <div className="w-16 h-16 rounded-2xl bg-gray-100 dark:bg-gray-800 flex items-center justify-center mx-auto shadow-inner text-gray-300 dark:text-gray-600">
          <FileText className="w-8 h-8" />
        </div>
        <h3 className="text-base font-semibold text-gray-600 dark:text-gray-300">请选择或新建一篇笔记</h3>
        <p className="text-xs text-gray-400">支持富文本所见即所得、截图秒级粘贴渲染、Claude 智能分析与 Word 导出</p>
      </div>
    </div>
  );
}

// 🌟 核心编辑器组件（独立生命周期，每个 note 实例独立绑定）
function EditorCore({
  note,
  notebooks = [],
  onUpdateNote,
  onOpenAIChat,
  onGenerateMindMap,
  isUnlocked,
  onLockNote,
  onUnlockNote,
  onRelockNote,
  onCloneNote,
  allNotes = [],
  onSelectNote,
  layout = 'desktop',
  onBack
}) {
  const [title, setTitle] = useState(note?.title || '');
  const [notebookId, setNotebookId] = useState(note?.notebook_id || '');
  const [isLockModalOpen, setIsLockModalOpen] = useState(false);
  const [lockModalMode, setLockModalMode] = useState('lock');
  const [isPreviewMode, setIsPreviewMode] = useState(false);
  
  // 🌟 反向引用与双向链接状态
  const [backlinks, setBacklinks] = useState([]);
  const [showBacklinks, setShowBacklinks] = useState(true);
  const [isLinkPickerOpen, setIsLinkPickerOpen] = useState(false);
  const [linkSearch, setLinkSearch] = useState('');

  // 加载当前笔记的反向引用
  useEffect(() => {
    if (!note?.id) return;
    loadBacklinks();
  }, [note?.id]);

  const loadBacklinks = async () => {
    try {
      const res = await getNoteBacklinks(note.id);
      setBacklinks(res.backlinks || []);
    } catch (e) {
      // 离线环境从 allNotes 中本地搜索反向引用
      const currentTitle = note?.title?.trim()?.toLowerCase();
      if (!currentTitle) return;
      const matched = [];
      (allNotes || []).forEach(n => {
        if (n.id !== note.id && n.content && n.content.toLowerCase().includes(`[[${currentTitle}]]`)) {
          matched.push({
            note_id: n.id,
            note_title: n.title || '无标题笔记',
            snippet: n.content.slice(0, 80),
            updated_at: n.updated_at
          });
        }
      });
      setBacklinks(matched);
    }
  };

  const getInitialTags = () => {
    if (Array.isArray(note?.tags)) return note.tags;
    if (typeof note?.tags === 'string') {
      try {
        const parsed = JSON.parse(note.tags);
        return Array.isArray(parsed) ? parsed : [];
      } catch {
        return [];
      }
    }
    return [];
  };

  const [tags, setTags] = useState(getInitialTags);
  const [newTagInput, setNewTagInput] = useState('');
  const [isAIAnalyzing, setIsAIAnalyzing] = useState(false);
  const [aiActionTip, setAiActionTip] = useState('');
  const [exportSuccessTip, setExportSuccessTip] = useState(false);

  // 🌟 当外部切换笔记或更新标签时保持内部 tags 状态同步
  useEffect(() => {
    setTags(getInitialTags());
  }, [note?.id, note?.tags]);
  
  // 🌟 下拉菜单交互状态
  const [showTableMenu, setShowTableMenu] = useState(false);
  const [showPolishMenu, setShowPolishMenu] = useState(false);
  const [showExportMenu, setShowExportMenu] = useState(false);
  const [showMobileMore, setShowMobileMore] = useState(false);
  const isMobile = layout === 'mobile';
  const tableMenuRef = useRef(null);
  const polishMenuRef = useRef(null);
  const exportMenuRef = useRef(null);

  const saveTimeoutRef = useRef(null);
  const noteIdRef = useRef(note?.id);
  const editorRef = useRef(null);
  const onUpdateNoteRef = useRef(onUpdateNote);
  const lastSavedJsonRef = useRef('');
  const allowSaveRef = useRef(false);
  noteIdRef.current = note?.id;
  onUpdateNoteRef.current = onUpdateNote;

  const buildPayloadFromEditor = (ed) => {
    if (!ed || ed.isDestroyed) return null;
    const json = ed.getJSON();
    const markdown = tiptapJsonToMarkdown(json);
    return {
      content: markdown,
      content_json: JSON.stringify(json),
      summary: makeSummary(markdown)
    };
  };

  const persistPayload = (payload) => {
    const id = noteIdRef.current;
    if (!payload || !id || !onUpdateNoteRef.current) return Promise.resolve();
    if (payload.content_json === lastSavedJsonRef.current) return Promise.resolve();
    lastSavedJsonRef.current = payload.content_json;
    return onUpdateNoteRef.current(id, payload);
  };

  const flushSave = () => {
    if (saveTimeoutRef.current) {
      clearTimeout(saveTimeoutRef.current);
      saveTimeoutRef.current = null;
    }
    if (!allowSaveRef.current) return Promise.resolve();
    return persistPayload(buildPayloadFromEditor(editorRef.current));
  };

  useEffect(() => {
    allowSaveRef.current = false;
    lastSavedJsonRef.current = note?.content_json || '';
    window.__noteFlushSave = flushSave;
    const readyTimer = setTimeout(() => { allowSaveRef.current = true; }, 400);
    return () => {
      clearTimeout(readyTimer);
      flushSave();
      if (window.__noteFlushSave === flushSave) {
        delete window.__noteFlushSave;
      }
    };
  }, [note?.id]);

  // 初始化 Tiptap 所见即所得编辑器
  const editor = useEditor({
    extensions: [
      StarterKit.configure({
        heading: {
          levels: [1, 2, 3]
        }
      }),
      Table.configure({ resizable: true }),
      TableRow,
      TableHeader,
      TableCell,
      HorizontalRule,
      Underline,
      Image.configure({
        inline: true,
        allowBase64: true,
        HTMLAttributes: {
          class: 'rounded-xl shadow-md my-3 max-w-full h-auto border border-gray-200 dark:border-gray-700 select-none'
        }
      }),
      Placeholder.configure({
        placeholder: '在此开始输入正文，或按 Cmd+V 直接粘贴截图图片...'
      })
    ],
    content: parseNoteContent(note),
    immediatelyRender: false,
    editorProps: {
      attributes: {
        class: 'prose dark:prose-invert max-w-none focus:outline-none min-h-[500px] text-sm leading-relaxed px-8 py-6 editor-surface'
      },
      // 🌟 拦截粘贴事件：截图粘贴后直接上传并无缝渲染为真实图片，绝不暴露路径字符！
      handlePaste: (view, event) => {
        const clipboardData = event.clipboardData || event.originalEvent?.clipboardData;
        const items = clipboardData?.items;
        
        // 如果包含 HTML 或文本内容，不拦截，优先让 Tiptap 处理富文本粘贴
        if (clipboardData && (clipboardData.types.includes('text/html') || clipboardData.types.includes('text/plain'))) {
          return false;
        }

        if (items) {
          for (let i = 0; i < items.length; i++) {
            if (items[i].type.indexOf('image') !== -1) {
              event.preventDefault();
              const file = items[i].getAsFile();
              if (file) {
                uploadImage(file).then((data) => {
                  if (data && data.url && editor && !editor.isDestroyed) {
                    editor.chain().focus().setImage({ src: data.url }).run();
                  }
                }).catch(err => {
                  console.error('Failed to paste image', err);
                  alert('图片上传失败: ' + err.message);
                });
                return true;
              }
            }
          }
        }
        return false;
      },
      // 🌟 拦截拖拽图片事件
      handleDrop: (view, event, slice, moved) => {
        if (!moved && event.dataTransfer && event.dataTransfer.files && event.dataTransfer.files[0]) {
          const file = event.dataTransfer.files[0];
          if (file.type.startsWith('image/')) {
            event.preventDefault();
            uploadImage(file).then((data) => {
              if (data && data.url && editor && !editor.isDestroyed) {
                editor.chain().focus().setImage({ src: data.url }).run();
              }
            }).catch(err => {
              console.error('Failed to drop image', err);
            });
            return true;
          }
        }
        return false;
      }
    },
    onCreate: ({ editor: ed }) => {
      editorRef.current = ed;
      lastSavedJsonRef.current = JSON.stringify(ed.getJSON());
    },
    onUpdate: ({ editor: ed, transaction }) => {
      if (!allowSaveRef.current) return;
      if (transaction && transaction.docChanged === false) return;
      const activeId = noteIdRef.current;
      if (!activeId || !ed || ed.isDestroyed) return;
      editorRef.current = ed;
      const payload = buildPayloadFromEditor(ed);
      if (!payload || payload.content_json === lastSavedJsonRef.current) return;
      if (saveTimeoutRef.current) clearTimeout(saveTimeoutRef.current);
      saveTimeoutRef.current = setTimeout(() => {
        if (noteIdRef.current === activeId) persistPayload(payload);
      }, 800);
    }
  }, [note?.id]);

  // 安全获取格式激活状态（防止 destroyed 实例导致 commandManager 崩溃）
  const isFormatActive = (name, attrs) => {
    if (!editor || editor.isDestroyed) return false;
    try {
      return editor.isActive(name, attrs);
    } catch {
      return false;
    }
  };

  // 安全执行 Editor Chain 指令
  const runEditorChain = (fn) => {
    if (!editor || editor.isDestroyed) return;
    try {
      fn(editor.chain().focus()).run();
    } catch (e) {
      console.warn('Editor chain error:', e);
    }
  };

  useEffect(() => {
    editorRef.current = editor;
    if (editor && !editor.isDestroyed) {
      editor.setEditable(!isPreviewMode);
    }
  }, [isPreviewMode]);

  // 组件卸载时清理定时器与全局下拉监听
  useEffect(() => {
    const handleClickOutside = (e) => {
      if (tableMenuRef.current && !tableMenuRef.current.contains(e.target)) {
        setShowTableMenu(false);
      }
      if (polishMenuRef.current && !polishMenuRef.current.contains(e.target)) {
        setShowPolishMenu(false);
      }
      if (exportMenuRef.current && !exportMenuRef.current.contains(e.target)) {
        setShowExportMenu(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, []);

  // 标题修改保存
  const handleTitleChange = (e) => {
    const val = e.target.value;
    setTitle(val);
    if (saveTimeoutRef.current) clearTimeout(saveTimeoutRef.current);
    saveTimeoutRef.current = setTimeout(() => {
      if (note && onUpdateNote) {
        onUpdateNote(note.id, { title: val });
      }
    }, 600);
  };

  // 归属分类切换
  const handleNotebookChange = (e) => {
    const newNbId = e.target.value || null;
    setNotebookId(newNbId);
    if (note && onUpdateNote) {
      onUpdateNote(note.id, { notebook_id: newNbId });
    }
  };

  // 标签添加与删除
  const handleAddTag = (e) => {
    if (e.key === 'Enter' && newTagInput.trim()) {
      e.preventDefault();
      const tagText = newTagInput.trim().replace(/^#/, '');
      if (!tags.includes(tagText)) {
        const updatedTags = [...tags, tagText];
        setTags(updatedTags);
        if (note && onUpdateNote) onUpdateNote(note.id, { tags: updatedTags });
      }
      setNewTagInput('');
    }
  };

  const handleRemoveTag = (tagToRemove) => {
    const updatedTags = tags.filter(t => t !== tagToRemove);
    setTags(updatedTags);
    if (note && onUpdateNote) onUpdateNote(note.id, { tags: updatedTags });
  };

  // 手动点击上传图片
  const handleManualImageUpload = () => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/*';
    input.onchange = async (e) => {
      const file = e.target.files[0];
      if (file) {
        try {
          const data = await uploadImage(file);
          if (data && data.url && editor && !editor.isDestroyed) {
            editor.chain().focus().setImage({ src: data.url }).run();
          }
        } catch (err) {
          alert('上传图片失败: ' + err.message);
        }
      }
    };
    input.click();
  };

  // 快捷 AI 操作
  const handleRunAIAction = async (action) => {
    if (!editor || editor.isDestroyed || !note) return;
    const contentText = editor.getText();
    if (!contentText.trim()) {
      alert('当前笔记暂无文字内容，无法进行 AI 分析。');
      return;
    }
    setIsAIAnalyzing(true);
    setAiActionTip(`正在执行 AI ${action === 'expand' ? '深度扩写' : action === 'summary' ? '智能摘要' : action === 'polish' ? '润色优化' : '提炼标签'}...`);

    try {
      let accumulatedText = '';
      await streamAIAnalyze(
        { content: contentText, action },
        (chunk) => {
          accumulatedText += chunk;
          setAiActionTip(`🌊 正在流式生成 AI ${action === 'expand' ? '扩写' : action === 'summary' ? '摘要' : action === 'polish' ? '润色' : '标签'} (${accumulatedText.length} 字)...`);
        },
        () => {
          const resText = accumulatedText.trim();
          if (!resText || !editor || editor.isDestroyed) return;

          if (action === 'extract_tags') {
            const parsed = parseTagsFromAIResponse(resText);
            if (parsed && parsed.length > 0) {
              const currentTags = getInitialTags();
              const merged = Array.from(new Set([...currentTags, ...parsed]));
              setTags(merged);
              if (onUpdateNote) onUpdateNote(note.id, { tags: merged });
              setAiActionTip(`✅ 已提炼并关联 ${parsed.length} 个新标签：${parsed.join('、')}`);
              setTimeout(() => setAiActionTip(''), 4000);
            } else {
              setAiActionTip(`⚠️ 未能从 AI 返回结果中解析出标签`);
              setTimeout(() => setAiActionTip(''), 4000);
            }
          } else if (action === 'expand') {
            editor.commands.setContent(markdownToRichHTML(resText));
            const payload = buildPayloadFromEditor(editor);
            if (onUpdateNote && payload) onUpdateNote(note.id, payload);
          } else if (action === 'polish') {
            editor.commands.setContent(markdownToRichHTML(resText));
            const payload = buildPayloadFromEditor(editor);
            if (onUpdateNote && payload) onUpdateNote(note.id, payload);
          } else if (action === 'summary') {
            editor.chain().focus().insertContent(`\n\n<blockquote><p>🤖 <strong>AI 核心要点总结：</strong><br/>${resText.replace(/\n/g, '<br/>')}</p></blockquote>\n\n`).run();
            const payload = buildPayloadFromEditor(editor);
            if (onUpdateNote && payload) onUpdateNote(note.id, { ...payload, summary: resText.slice(0, 150) });
          }
        },
        (err) => {
          alert('AI 流式处理失败: ' + err.message);
        }
      );
    } catch (err) {
      alert('AI 处理失败: ' + (err.response?.data?.detail || err.message));
    } finally {
      setIsAIAnalyzing(false);
      setAiActionTip('');
    }
  };

  // 导出为 Word 文档
  const handleExportWord = () => {
    if (!note) return;
    window.location.href = `/api/notes/${note.id}/export/docx`;
    setExportSuccessTip(true);
    setTimeout(() => setExportSuccessTip(false), 4000);
  };

  const handleLockModalConfirm = async (password) => {
    if (lockModalMode === 'lock') {
      await onLockNote(note.id, password);
    } else {
      await onUnlockNote(note.id, password);
    }
  };

  return (
    <main className={`flex-1 bg-mac-editor dark:bg-mac-editorDark flex flex-col overflow-hidden transition-colors ${isMobile ? 'h-full' : 'h-screen'}`}>
      <div 
        style={{ WebkitAppRegion: isMobile ? 'no-drag' : 'drag' }}
        className={`h-12 px-2 sm:px-4 border-b border-mac-border dark:border-mac-borderDark flex items-center justify-between gap-1 bg-white/80 dark:bg-gray-900/80 backdrop-blur shrink-0 cursor-default ${isMobile ? 'min-h-[52px]' : ''}`}
      >
        <div className="flex items-center space-x-1 text-xs text-gray-500 min-w-0 flex-1" style={{ WebkitAppRegion: 'no-drag' }}>
          {isMobile && onBack && (
            <button type="button" onClick={onBack} className="p-2 min-w-[44px] min-h-[44px] -ml-1" aria-label="返回列表">
              <ChevronLeft className="w-6 h-6 text-[#0A84FF]" />
            </button>
          )}
          <Folder className="w-3.5 h-3.5 text-amber-500 shrink-0" />
          <select
            value={notebookId || ''}
            onChange={handleNotebookChange}
            className="bg-transparent text-gray-700 dark:text-gray-300 font-medium focus:outline-none cursor-pointer hover:text-blue-500 max-w-[180px] truncate text-base sm:text-xs"
          >
            <option value="">未分类</option>
            {notebooks.map(nb => (
              <option key={nb.id} value={nb.id}>{nb.name}</option>
            ))}
          </select>
        </div>

        <div className="flex items-center space-x-1 sm:space-x-1.5 shrink-0" style={{ WebkitAppRegion: 'no-drag' }}>
          {isMobile && (
            <>
              <button
                onClick={() => onOpenAIChat && onOpenAIChat(note)}
                className="flex items-center justify-center min-w-[44px] min-h-[44px] bg-blue-500 text-white rounded-full"
                title="AI 助手"
              >
                <Bot className="w-4 h-4" />
              </button>
              <div className="relative">
                <button
                  type="button"
                  onClick={() => setShowMobileMore((v) => !v)}
                  className="flex items-center justify-center min-w-[44px] min-h-[44px] rounded-full bg-gray-100 dark:bg-gray-800"
                  aria-label="更多操作"
                >
                  <MoreHorizontal className="w-5 h-5" />
                </button>
                {showMobileMore && (
                  <div className="absolute right-0 top-full mt-1 bg-white dark:bg-gray-800 shadow-2xl border border-gray-200 dark:border-gray-700 rounded-xl overflow-hidden z-50 w-44 py-1">
                    <button className="w-full text-left px-3 py-3 text-sm" onClick={() => { setIsPreviewMode(!isPreviewMode); setShowMobileMore(false); }}>{isPreviewMode ? '编辑模式' : '阅读模式'}</button>
                    {!note.is_locked ? (
                      <button className="w-full text-left px-3 py-3 text-sm" onClick={() => { setLockModalMode('lock'); setIsLockModalOpen(true); setShowMobileMore(false); }}>加锁</button>
                    ) : (
                      <>
                        <button className="w-full text-left px-3 py-3 text-sm" onClick={() => { onRelockNote(note.id); setShowMobileMore(false); }}>立即锁定</button>
                        <button className="w-full text-left px-3 py-3 text-sm" onClick={() => { setLockModalMode('unlock'); setIsLockModalOpen(true); setShowMobileMore(false); }}>解除密码</button>
                      </>
                    )}
                    <button className="w-full text-left px-3 py-3 text-sm" onClick={() => { onGenerateMindMap && onGenerateMindMap(editor?.getText() || ''); setShowMobileMore(false); }}>思维导图</button>
                    <button className="w-full text-left px-3 py-3 text-sm" onClick={() => { onCloneNote && onCloneNote(note.id); setShowMobileMore(false); }}>复制副本</button>
                    <button className="w-full text-left px-3 py-3 text-sm" onClick={() => { setShowExportMenu(true); setShowMobileMore(false); }}>导出</button>
                  </div>
                )}
              </div>
            </>
          )}
          {!isMobile && (
          <>
          {!note.is_locked ? (
            <button
              onClick={() => { setLockModalMode('lock'); setIsLockModalOpen(true); }}
              className="flex items-center space-x-1 px-2.5 py-1 bg-amber-50 hover:bg-amber-100 dark:bg-amber-950/50 dark:hover:bg-amber-900 text-amber-600 dark:text-amber-300 rounded-md text-xs font-medium transition"
              title="设置密码锁定笔记"
            >
              <Lock className="w-3.5 h-3.5" />
              <span className="hidden md:inline">加锁</span>
            </button>
          ) : (
            <>
              <button
                onClick={() => onRelockNote(note.id)}
                className="flex items-center space-x-1 px-2.5 py-1 bg-amber-500 hover:bg-amber-600 text-white rounded-md text-xs font-medium shadow-sm transition"
                title="立即锁定当前笔记"
              >
                <Lock className="w-3.5 h-3.5" />
                <span className="hidden md:inline">立即锁定</span>
              </button>
              <button
                onClick={() => { setLockModalMode('unlock'); setIsLockModalOpen(true); }}
                className="flex items-center space-x-1 px-2.5 py-1 bg-gray-100 hover:bg-gray-200 dark:bg-gray-800 dark:hover:bg-gray-700 text-gray-700 dark:text-gray-200 rounded-md text-xs font-medium transition"
                title="解除密码锁定"
              >
                <Unlock className="w-3.5 h-3.5" />
                <span className="hidden md:inline">解除密码</span>
              </button>
            </>
          )}

          <button
            onClick={() => onGenerateMindMap && onGenerateMindMap(editor?.getText() || '')}
            className="flex items-center space-x-1 px-2.5 py-1 bg-indigo-50 hover:bg-indigo-100 dark:bg-indigo-950/50 dark:hover:bg-indigo-900 text-indigo-600 dark:text-indigo-300 rounded-md text-xs font-medium transition"
            title="一键生成 Mermaid 思维导图"
          >
            <Network className="w-3.5 h-3.5" />
            <span className="hidden md:inline">脑图</span>
          </button>

          <button
            onClick={() => onOpenAIChat && onOpenAIChat(note)}
            className="flex items-center space-x-1 px-2.5 py-1 bg-blue-500 hover:bg-blue-600 text-white rounded-md text-xs font-medium shadow-sm transition"
            title="唤起 AI 智能副驾驶对话"
          >
            <Bot className="w-3.5 h-3.5" />
            <span>AI 助手</span>
          </button>

          <button
            onClick={() => setIsPreviewMode(!isPreviewMode)}
            className="flex items-center space-x-1 px-2.5 py-1 bg-gray-100 hover:bg-gray-200 dark:bg-gray-800 dark:hover:bg-gray-700 text-gray-700 dark:text-gray-200 rounded-md text-xs font-medium transition"
            title="切换阅读预览/编辑模式"
          >
            {isPreviewMode ? <Edit3 className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
            <span>{isPreviewMode ? '编辑' : '阅读'}</span>
          </button>

          <button
            onClick={() => onCloneNote && onCloneNote(note.id)}
            className="flex items-center space-x-1 px-2.5 py-1 bg-gray-100 hover:bg-gray-200 dark:bg-gray-800 dark:hover:bg-gray-700 text-gray-700 dark:text-gray-200 rounded-md text-xs font-medium transition"
            title="创建笔记副本"
          >
            <Copy className="w-3.5 h-3.5" />
            <span className="hidden md:inline">复制副本</span>
          </button>

          {/* 🌟 多格式导出下拉菜单 */}
          <div className="relative" ref={exportMenuRef}>
            <button
              onClick={(e) => {
                e.stopPropagation();
                setShowExportMenu(!showExportMenu);
              }}
              className={`flex items-center space-x-1 px-2.5 py-1 rounded-md text-xs font-medium transition ${
                showExportMenu
                  ? 'bg-gray-200 dark:bg-gray-700 text-blue-600 font-semibold'
                  : 'bg-gray-100 hover:bg-gray-200 dark:bg-gray-800 dark:hover:bg-gray-700 text-gray-700 dark:text-gray-200'
              }`}
              title="导出笔记"
            >
              <Download className="w-3.5 h-3.5 text-blue-500" />
              <span>导出</span>
              <ChevronDown className="w-3 h-3" />
            </button>
            {showExportMenu && (
              <div className="absolute flex flex-col right-0 top-full mt-1 bg-white dark:bg-gray-800 shadow-2xl border border-gray-200 dark:border-gray-700 rounded-lg overflow-hidden z-50 w-32 py-1 animate-fadeIn">
                <button
                  onClick={() => {
                    window.location.href = `/api/notes/${note.id}/export/docx`;
                    setExportSuccessTip(true);
                    setTimeout(() => setExportSuccessTip(false), 4000);
                    setShowExportMenu(false);
                  }}
                  className="px-3 py-2 text-left text-xs text-gray-700 dark:text-gray-200 hover:bg-blue-50 dark:hover:bg-gray-700 hover:text-blue-600 transition flex items-center space-x-1.5"
                >
                  <span>📄</span>
                  <span>Word (.docx)</span>
                </button>
                <button
                  onClick={() => {
                    window.location.href = `/api/notes/${note.id}/export/md`;
                    setShowExportMenu(false);
                  }}
                  className="px-3 py-2 text-left text-xs text-gray-700 dark:text-gray-200 hover:bg-blue-50 dark:hover:bg-gray-700 hover:text-blue-600 transition flex items-center space-x-1.5"
                >
                  <span>📝</span>
                  <span>Markdown</span>
                </button>
                <button
                  onClick={() => {
                    window.location.href = `/api/notes/${note.id}/export/html`;
                    setShowExportMenu(false);
                  }}
                  className="px-3 py-2 text-left text-xs text-gray-700 dark:text-gray-200 hover:bg-blue-50 dark:hover:bg-gray-700 hover:text-blue-600 transition flex items-center space-x-1.5"
                >
                  <span>🌐</span>
                  <span>HTML</span>
                </button>
                <button
                  onClick={() => {
                    window.location.href = `/api/notes/${note.id}/export/txt`;
                    setShowExportMenu(false);
                  }}
                  className="px-3 py-2 text-left text-xs text-gray-700 dark:text-gray-200 hover:bg-blue-50 dark:hover:bg-gray-700 hover:text-blue-600 transition flex items-center space-x-1.5"
                >
                  <span>📄</span>
                  <span>纯文本</span>
                </button>
              </div>
            )}
          </div>
          </>
          )}
        </div>
      </div>
      {isMobile && showExportMenu && (
        <div className="fixed inset-0 z-[80] bg-black/40" onClick={() => setShowExportMenu(false)}>
          <div className="absolute bottom-0 left-0 right-0 bg-white dark:bg-[#1C1C1E] rounded-t-2xl p-3 pb-8" onClick={(e) => e.stopPropagation()}>
            <div className="text-center text-sm font-semibold py-2">导出笔记</div>
            {[
              ['Word (.docx)', `/api/notes/${note.id}/export/docx`],
              ['Markdown', `/api/notes/${note.id}/export/md`],
              ['HTML', `/api/notes/${note.id}/export/html`],
              ['纯文本', `/api/notes/${note.id}/export/txt`]
            ].map(([label, href]) => (
              <button
                key={label}
                type="button"
                className="w-full text-left px-4 py-3.5 text-[16px] rounded-xl active:bg-gray-100 dark:active:bg-gray-800"
                onClick={() => { window.location.href = href; setShowExportMenu(false); }}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* 导出成功提示浮条 */}
      {exportSuccessTip && (
        <div className="bg-green-50 dark:bg-green-950/50 text-green-700 dark:text-green-300 text-xs px-4 py-1.5 flex items-center justify-between border-b border-green-200 dark:border-green-800 animate-fadeIn">
          <div className="flex items-center space-x-1.5">
            <Check className="w-3.5 h-3.5" />
            <span>Word 文档已下载，并已同步保存在本地磁盘: <span className="font-mono font-bold">./data/uploads/exports/</span></span>
          </div>
        </div>
      )}

      {/* AI 分析中提示 */}
      {isAIAnalyzing && (
        <div className="bg-purple-50 dark:bg-purple-950/50 text-purple-700 dark:text-purple-300 text-xs px-4 py-1.5 flex items-center space-x-2 border-b border-purple-200 dark:border-purple-800 animate-pulse">
          <RefreshCw className="w-3.5 h-3.5 animate-spin" />
          <span>{aiActionTip}</span>
        </div>
      )}

      {/* 笔记标题与标签栏 */}
      <div className={`${isMobile ? 'px-4 pt-4 pb-2' : 'px-8 pt-6 pb-2'} shrink-0 space-y-3 bg-mac-editor dark:bg-mac-editorDark`}>
        <input
          type="text"
          value={title}
          onChange={handleTitleChange}
          placeholder="无标题笔记"
          readOnly={isPreviewMode}
          className={`w-full font-bold bg-transparent text-gray-900 dark:text-white placeholder-gray-300 dark:placeholder-gray-600 focus:outline-none tracking-tight ${isMobile ? 'text-[22px]' : 'text-2xl'}`}
        />

        {/* 标签栏与 AI 快捷算子 */}
        {!isPreviewMode && (
          <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-b border-gray-100 dark:border-gray-800/80 pb-3">
            {/* 标签列表 */}
            <div className="flex flex-wrap items-center gap-1.5">
              <Tag className="w-3.5 h-3.5 text-gray-400 mr-0.5" />
              {tags.map((t, idx) => (
                <span
                  key={idx}
                  className="inline-flex items-center space-x-1 px-2 py-0.5 rounded-full bg-blue-50 dark:bg-blue-950/50 text-blue-600 dark:text-blue-300 text-xs font-medium"
                >
                  <span>#{t}</span>
                  <button onClick={() => handleRemoveTag(t)} className="hover:text-red-500">
                    <X className="w-3 h-3" />
                  </button>
                </span>
              ))}
              <input
                type="text"
                placeholder="+ 标签 (回车添加)..."
                value={newTagInput}
                onChange={(e) => setNewTagInput(e.target.value)}
                onKeyDown={handleAddTag}
                className="bg-transparent text-xs text-gray-600 dark:text-gray-300 placeholder-gray-400 focus:outline-none w-28 px-1"
              />
            </div>

            {/* AI 快捷操作卡片 */}
            <div className={`flex items-center space-x-1 relative group ${isMobile ? 'overflow-x-auto no-scrollbar pb-1 -mx-1 px-1' : ''}`}>
              <button
                onClick={() => handleRunAIAction('continue')}
                disabled={isAIAnalyzing}
                className="flex items-center space-x-1 px-2 py-1 bg-blue-50 hover:bg-blue-100 dark:bg-blue-950/40 dark:hover:bg-blue-900/60 text-blue-600 dark:text-blue-300 rounded text-xs transition font-medium"
                title="从当前光标处无缝流式插入生成内容"
              >
                <span>⚡️ AI 续写</span>
              </button>
              <button
                onClick={() => handleRunAIAction('auto_format')}
                disabled={isAIAnalyzing}
                className="flex items-center space-x-1 px-2 py-1 bg-cyan-50 hover:bg-cyan-100 dark:bg-cyan-950/40 dark:hover:bg-cyan-900/60 text-cyan-600 dark:text-cyan-300 rounded text-xs transition font-medium"
                title="自动重构为结构规范的 Markdown"
              >
                <span>🧹 一键格式化</span>
              </button>
              <button
                onClick={() => handleRunAIAction('correct')}
                disabled={isAIAnalyzing}
                className="flex items-center space-x-1 px-2 py-1 bg-red-50 hover:bg-red-100 dark:bg-red-950/40 dark:hover:bg-red-900/60 text-red-600 dark:text-red-300 rounded text-xs transition"
                title="修正错别字与语病"
              >
                <span>🔍 语法纠错</span>
              </button>
              <button
                onClick={() => handleRunAIAction('summary')}
                disabled={isAIAnalyzing}
                className="flex items-center space-x-1 px-2 py-1 bg-purple-50 hover:bg-purple-100 dark:bg-purple-950/40 dark:hover:bg-purple-900/60 text-purple-600 dark:text-purple-300 rounded text-xs transition"
                title="生成笔记要点总结"
              >
                <Sparkles className="w-3 h-3" />
                <span>AI 摘要</span>
              </button>
              <div className="relative" ref={polishMenuRef}>
                <button
                  disabled={isAIAnalyzing}
                  onClick={(e) => {
                    e.stopPropagation();
                    setShowPolishMenu(!showPolishMenu);
                  }}
                  className={`flex items-center space-x-1 px-2 py-1 rounded text-xs transition ${
                    showPolishMenu
                      ? 'bg-emerald-100 dark:bg-emerald-900/60 text-emerald-700 font-semibold'
                      : 'bg-emerald-50 hover:bg-emerald-100 dark:bg-emerald-950/40 dark:hover:bg-emerald-900/60 text-emerald-600 dark:text-emerald-300'
                  }`}
                  title="优化文字与修正语病"
                >
                  <Wand2 className="w-3 h-3" />
                  <span>智能润色</span>
                  <ChevronDown className="w-3 h-3" />
                </button>
                {showPolishMenu && (
                  <div className="absolute flex flex-col right-0 top-full mt-1 bg-white dark:bg-gray-800 shadow-2xl border border-gray-200 dark:border-gray-700 rounded-lg overflow-hidden z-50 w-36 py-1 animate-fadeIn">
                    <button
                      onClick={() => {
                        handleRunAIAction('polish_formal');
                        setShowPolishMenu(false);
                      }}
                      className="px-3 py-2 text-left text-xs text-gray-700 dark:text-gray-200 hover:bg-emerald-50 dark:hover:bg-gray-700 hover:text-emerald-600 transition flex items-center space-x-1.5"
                    >
                      <span>💼</span>
                      <span>商务正式</span>
                    </button>
                    <button
                      onClick={() => {
                        handleRunAIAction('polish_concise');
                        setShowPolishMenu(false);
                      }}
                      className="px-3 py-2 text-left text-xs text-gray-700 dark:text-gray-200 hover:bg-emerald-50 dark:hover:bg-gray-700 hover:text-emerald-600 transition flex items-center space-x-1.5"
                    >
                      <span>⚡️</span>
                      <span>极简精炼</span>
                    </button>
                    <button
                      onClick={() => {
                        handleRunAIAction('polish_casual');
                        setShowPolishMenu(false);
                      }}
                      className="px-3 py-2 text-left text-xs text-gray-700 dark:text-gray-200 hover:bg-emerald-50 dark:hover:bg-gray-700 hover:text-emerald-600 transition flex items-center space-x-1.5"
                    >
                      <span>💬</span>
                      <span>轻松口语</span>
                    </button>
                    <button
                      onClick={() => {
                        handleRunAIAction('polish_academic');
                        setShowPolishMenu(false);
                      }}
                      className="px-3 py-2 text-left text-xs text-gray-700 dark:text-gray-200 hover:bg-emerald-50 dark:hover:bg-gray-700 hover:text-emerald-600 transition flex items-center space-x-1.5"
                    >
                      <span>🎓</span>
                      <span>学术专业</span>
                    </button>
                  </div>
                )}
              </div>
              <button
                onClick={() => handleRunAIAction('extract_tags')}
                disabled={isAIAnalyzing}
                className="flex items-center space-x-1 px-2 py-1 bg-amber-50 hover:bg-amber-100 dark:bg-amber-950/40 dark:hover:bg-amber-900/60 text-amber-600 dark:text-amber-300 rounded text-xs transition"
                title="根据正文智能生成分类标签"
              >
                <Tag className="w-3 h-3" />
                <span>提炼标签</span>
              </button>
            </div>
          </div>
        )}
      </div>

      {/* 富文本所见即所得工具条 */}
      {editor && !editor.isDestroyed && !isPreviewMode && (
        <div className={`${isMobile ? 'px-3 py-1 overflow-x-auto no-scrollbar min-h-11' : 'px-8 py-1.5'} flex items-center space-x-1 border-b border-gray-100 dark:border-gray-800 text-gray-500 dark:text-gray-400 text-xs shrink-0 bg-gray-50/50 dark:bg-gray-900/20`}>
          <button
            onClick={() => runEditorChain(chain => chain.toggleBold())}
            className={`p-1.5 rounded hover:bg-gray-200 dark:hover:bg-gray-700 ${isFormatActive('bold') ? 'bg-gray-200 dark:bg-gray-700 text-blue-500 font-bold' : ''}`}
            title="粗体"
          >
            <Bold className="w-3.5 h-3.5" />
          </button>
          <button
            onClick={() => runEditorChain(chain => chain.toggleItalic())}
            className={`p-1.5 rounded hover:bg-gray-200 dark:hover:bg-gray-700 ${isFormatActive('italic') ? 'bg-gray-200 dark:bg-gray-700 text-blue-500' : ''}`}
            title="斜体"
          >
            <Italic className="w-3.5 h-3.5" />
          </button>
          <div className="w-px h-3.5 bg-gray-300 dark:bg-gray-700 mx-1" />
          <button
            onClick={() => runEditorChain(chain => chain.toggleUnderline())}
            className={`p-1.5 rounded hover:bg-gray-200 dark:hover:bg-gray-700 ${isFormatActive('underline') ? 'bg-gray-200 dark:bg-gray-700 text-blue-500 font-bold' : ''}`}
            title="下划线"
          >
            <UnderlineIcon className="w-3.5 h-3.5" />
          </button>
          <button
            onClick={() => runEditorChain(chain => chain.toggleStrike())}
            className={`p-1.5 rounded hover:bg-gray-200 dark:hover:bg-gray-700 ${isFormatActive('strike') ? 'bg-gray-200 dark:bg-gray-700 text-blue-500 font-bold' : ''}`}
            title="删除线"
          >
            <Strikethrough className="w-3.5 h-3.5" />
          </button>
          <div className="w-px h-3.5 bg-gray-300 dark:bg-gray-700 mx-1" />
          <button
            onClick={() => runEditorChain(chain => chain.toggleHeading({ level: 1 }))}
            className={`p-1.5 rounded hover:bg-gray-200 dark:hover:bg-gray-700 ${isFormatActive('heading', { level: 1 }) ? 'bg-gray-200 dark:bg-gray-700 text-blue-500 font-bold' : ''}`}
            title="一级标题"
          >
            <Heading1 className="w-3.5 h-3.5" />
          </button>
          <button
            onClick={() => runEditorChain(chain => chain.toggleHeading({ level: 2 }))}
            className={`p-1.5 rounded hover:bg-gray-200 dark:hover:bg-gray-700 ${isFormatActive('heading', { level: 2 }) ? 'bg-gray-200 dark:bg-gray-700 text-blue-500 font-bold' : ''}`}
            title="二级标题"
          >
            <Heading2 className="w-3.5 h-3.5" />
          </button>
          <button
            onClick={() => runEditorChain(chain => chain.toggleHeading({ level: 3 }))}
            className={`p-1.5 rounded hover:bg-gray-200 dark:hover:bg-gray-700 ${isFormatActive('heading', { level: 3 }) ? 'bg-gray-200 dark:bg-gray-700 text-blue-500 font-bold' : ''}`}
            title="三级标题"
          >
            <Heading3 className="w-3.5 h-3.5" />
          </button>
          <div className="w-px h-3.5 bg-gray-300 dark:bg-gray-700 mx-1" />
          <button
            onClick={() => runEditorChain(chain => chain.toggleBulletList())}
            className={`p-1.5 rounded hover:bg-gray-200 dark:hover:bg-gray-700 ${isFormatActive('bulletList') ? 'bg-gray-200 dark:bg-gray-700 text-blue-500' : ''}`}
            title="无序列表"
          >
            <List className="w-3.5 h-3.5" />
          </button>
          <button
            onClick={() => runEditorChain(chain => chain.toggleOrderedList())}
            className={`p-1.5 rounded hover:bg-gray-200 dark:hover:bg-gray-700 ${isFormatActive('orderedList') ? 'bg-gray-200 dark:bg-gray-700 text-blue-500' : ''}`}
            title="有序列表"
          >
            <ListOrdered className="w-3.5 h-3.5" />
          </button>
          <button
            onClick={() => runEditorChain(chain => chain.toggleCodeBlock())}
            className={`p-1.5 rounded hover:bg-gray-200 dark:hover:bg-gray-700 ${isFormatActive('codeBlock') ? 'bg-gray-200 dark:bg-gray-700 text-blue-500' : ''}`}
            title="代码块"
          >
            <Code className="w-3.5 h-3.5" />
          </button>
          <button
            onClick={() => runEditorChain(chain => chain.toggleBlockquote())}
            className={`p-1.5 rounded hover:bg-gray-200 dark:hover:bg-gray-700 ${isFormatActive('blockquote') ? 'bg-gray-200 dark:bg-gray-700 text-blue-500' : ''}`}
            title="引用块"
          >
            <Quote className="w-3.5 h-3.5" />
          </button>
          <button
            onClick={() => runEditorChain(chain => chain.setHorizontalRule())}
            className="p-1.5 rounded hover:bg-gray-200 dark:hover:bg-gray-700"
            title="分割线"
          >
            <Minus className="w-3.5 h-3.5" />
          </button>
          <div className="w-px h-3.5 bg-gray-300 dark:bg-gray-700 mx-1" />
          <button
            onClick={handleManualImageUpload}
            className="p-1.5 rounded hover:bg-gray-200 dark:hover:bg-gray-700 text-blue-500"
            title="插入图片 (亦可直接 Cmd+V 粘贴截图)"
          >
            <ImageIcon className="w-3.5 h-3.5" />
          </button>

          {/* 🔗 插入双向链接按钮 */}
          <button
            onClick={() => setIsLinkPickerOpen(true)}
            className="p-1.5 rounded hover:bg-gray-200 dark:hover:bg-gray-700 text-blue-500"
            title="插入 [[双向链接]] 关联已有笔记"
          >
            <Link2 className="w-3.5 h-3.5" />
          </button>

          {/* 表格工具 */}
          <div className="relative ml-1" ref={tableMenuRef}>
            <button
              onClick={(e) => {
                e.stopPropagation();
                setShowTableMenu(!showTableMenu);
              }}
              className={`p-1.5 rounded flex items-center transition ${
                showTableMenu
                  ? 'bg-blue-100 dark:bg-blue-900/60 text-blue-600 font-bold'
                  : 'hover:bg-gray-200 dark:hover:bg-gray-700 text-blue-500'
              }`}
              title="表格工具"
            >
              <TableIcon className="w-3.5 h-3.5" />
              <ChevronDown className="w-2.5 h-2.5 ml-0.5" />
            </button>
            {showTableMenu && (
              <div className="absolute flex flex-col left-0 top-full mt-1 bg-white dark:bg-gray-800 shadow-2xl border border-gray-200 dark:border-gray-700 rounded-lg overflow-hidden z-50 w-36 py-1 animate-fadeIn">
                <button
                  onClick={() => {
                    runEditorChain(chain => chain.insertTable({ rows: 3, cols: 3, withHeaderRow: true }));
                    setShowTableMenu(false);
                  }}
                  className="px-3 py-2 text-left text-xs text-gray-700 dark:text-gray-200 hover:bg-blue-50 dark:hover:bg-gray-700 hover:text-blue-600 transition flex items-center space-x-1.5 font-medium"
                >
                  <span>➕ 插入 3x3 表格</span>
                </button>
                <div className="h-px bg-gray-100 dark:bg-gray-700 my-1" />
                <button
                  onClick={() => {
                    runEditorChain(chain => chain.addColumnAfter());
                    setShowTableMenu(false);
                  }}
                  className="px-3 py-1.5 text-left text-xs text-gray-700 dark:text-gray-200 hover:bg-blue-50 dark:hover:bg-gray-700 transition"
                >
                  右侧插入列
                </button>
                <button
                  onClick={() => {
                    runEditorChain(chain => chain.deleteColumn());
                    setShowTableMenu(false);
                  }}
                  className="px-3 py-1.5 text-left text-xs text-red-600 hover:bg-red-50 dark:hover:bg-red-950/40 transition"
                >
                  删除当前列
                </button>
                <div className="h-px bg-gray-100 dark:bg-gray-700 my-1" />
                <button
                  onClick={() => {
                    runEditorChain(chain => chain.addRowAfter());
                    setShowTableMenu(false);
                  }}
                  className="px-3 py-1.5 text-left text-xs text-gray-700 dark:text-gray-200 hover:bg-blue-50 dark:hover:bg-gray-700 transition"
                >
                  下方插入行
                </button>
                <button
                  onClick={() => {
                    runEditorChain(chain => chain.deleteRow());
                    setShowTableMenu(false);
                  }}
                  className="px-3 py-1.5 text-left text-xs text-red-600 hover:bg-red-50 dark:hover:bg-red-950/40 transition"
                >
                  删除当前行
                </button>
                <div className="h-px bg-gray-100 dark:bg-gray-700 my-1" />
                <button
                  onClick={() => {
                    runEditorChain(chain => chain.deleteTable());
                    setShowTableMenu(false);
                  }}
                  className="px-3 py-1.5 text-left text-xs text-red-600 font-bold hover:bg-red-50 dark:hover:bg-red-950/40 transition"
                >
                  🗑️ 删除整个表格
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* 所见即所得编辑正文区域 */}
      <div 
        className="flex-1 overflow-y-auto cursor-text bg-white dark:bg-gray-900" 
        onClick={(e) => {
          // 点击内链标签直接跳转
          const linkTarget = e.target.closest('[data-internal-link]');
          if (linkTarget) {
            const targetTitle = linkTarget.getAttribute('data-internal-link');
            const matched = (allNotes || []).find(n => n.title.trim().toLowerCase() === targetTitle.trim().toLowerCase() || n.id === targetTitle);
            if (matched && onSelectNote) {
              onSelectNote(matched.id);
              return;
            }
          }
          if (editor && !editor.isDestroyed) {
            try {
              editor.commands.focus();
            } catch (err) {}
          }
        }}
      >
        {editor && !editor.isDestroyed ? (
          <>
            <EditorContent editor={editor} />
            {editor && !isPreviewMode && (
              <BubbleMenu editor={editor} tippyOptions={{ duration: 100 }} className="flex items-center space-x-1 bg-white dark:bg-gray-800 shadow-xl border border-gray-100 dark:border-gray-700 rounded-lg px-2 py-1.5 z-50">
                <button onClick={() => runEditorChain(chain => chain.toggleBold())} className={`p-1.5 rounded hover:bg-gray-100 dark:hover:bg-gray-700 ${isFormatActive('bold') ? 'text-blue-500' : 'text-gray-600 dark:text-gray-300'}`}><Bold className="w-3.5 h-3.5" /></button>
                <button onClick={() => runEditorChain(chain => chain.toggleItalic())} className={`p-1.5 rounded hover:bg-gray-100 dark:hover:bg-gray-700 ${isFormatActive('italic') ? 'text-blue-500' : 'text-gray-600 dark:text-gray-300'}`}><Italic className="w-3.5 h-3.5" /></button>
                <div className="w-px h-4 bg-gray-200 dark:bg-gray-700 mx-1" />
                <button onClick={() => handleRunAIAction('polish')} className="p-1.5 rounded hover:bg-gray-100 dark:hover:bg-gray-700 text-emerald-500 flex items-center space-x-1 text-xs"><Wand2 className="w-3.5 h-3.5" /><span className="hidden sm:inline">润色</span></button>
                <button onClick={() => handleRunAIAction('expand')} className="p-1.5 rounded hover:bg-gray-100 dark:hover:bg-gray-700 text-cyan-500 flex items-center space-x-1 text-xs"><BookOpenCheck className="w-3.5 h-3.5" /><span className="hidden sm:inline">扩写</span></button>
                <button onClick={() => handleRunAIAction('correct')} className="p-1.5 rounded hover:bg-gray-100 dark:hover:bg-gray-700 text-red-500 flex items-center space-x-1 text-xs"><CheckCheck className="w-3.5 h-3.5" /><span className="hidden sm:inline">纠错</span></button>
              </BubbleMenu>
            )}

            {/* 🔗 底部反向引用 (Backlinks) 折叠面板 */}
            <div className="mx-8 my-8 pt-4 border-t border-gray-100 dark:border-gray-800">
              <div 
                className="p-4 rounded-2xl bg-gray-50/80 dark:bg-gray-800/40 border border-gray-100 dark:border-gray-800/80 space-y-3 cursor-default"
                onClick={(e) => e.stopPropagation()}
              >
                <div 
                  className="flex items-center justify-between cursor-pointer select-none"
                  onClick={() => setShowBacklinks(!showBacklinks)}
                >
                  <div className="flex items-center space-x-2 text-xs font-bold text-gray-700 dark:text-gray-300">
                    <Link2 className="w-4 h-4 text-blue-500" />
                    <span>反向引用 (Backlinks)</span>
                    <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-blue-100 dark:bg-blue-900/60 text-blue-600 dark:text-blue-300 font-mono">
                      {backlinks.length}
                    </span>
                  </div>
                  <ChevronDown className={`w-3.5 h-3.5 text-gray-400 transition-transform ${showBacklinks ? '' : '-rotate-90'}`} />
                </div>

                {showBacklinks && (
                  backlinks.length === 0 ? (
                    <p className="text-xs text-gray-400 leading-relaxed">
                      暂无其他笔记引用此篇。在其他笔记中输入 <span className="font-mono text-blue-500">[[{note.title || '标题'}]]</span> 即可自动建立双向知识网！
                    </p>
                  ) : (
                    <div className="space-y-2 pt-1">
                      {backlinks.map(bl => (
                        <div
                          key={bl.note_id}
                          onClick={() => onSelectNote && onSelectNote(bl.note_id)}
                          className="p-2.5 rounded-xl bg-white dark:bg-gray-800 border border-gray-200/60 dark:border-gray-700 hover:border-blue-500 hover:shadow-xs cursor-pointer transition text-xs space-y-1"
                        >
                          <div className="font-bold text-blue-600 dark:text-blue-400 flex items-center space-x-1.5">
                            <BookOpen className="w-3.5 h-3.5" />
                            <span>{bl.note_title}</span>
                          </div>
                          <p className="text-gray-500 dark:text-gray-400 line-clamp-2 text-[11px] leading-relaxed font-normal">
                            {bl.snippet}
                          </p>
                        </div>
                      ))}
                    </div>
                  )
                )}
              </div>
            </div>
          </>
        ) : (
          <div className="p-8 text-gray-400 text-xs animate-pulse">正在准备编辑器...</div>
        )}
      </div>

      {/* 双向链接选择器弹窗 */}
      {isLinkPickerOpen && (
        <div 
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-xs p-4 animate-fadeIn"
          onClick={() => setIsLinkPickerOpen(false)}
        >
          <div 
            className="bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-700 rounded-2xl shadow-2xl w-full max-w-sm overflow-hidden flex flex-col p-4 space-y-3"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between pb-2 border-b border-gray-100 dark:border-gray-800">
              <div className="flex items-center space-x-1.5 text-xs font-bold text-gray-900 dark:text-white">
                <Link2 className="w-4 h-4 text-blue-500" />
                <span>插入双向链接 (Internal Link)</span>
              </div>
              <button onClick={() => setIsLinkPickerOpen(false)} className="text-gray-400 hover:text-gray-600">
                <X className="w-4 h-4" />
              </button>
            </div>

            <input
              type="text"
              placeholder="搜索要链接的目标笔记标题..."
              value={linkSearch}
              onChange={(e) => setLinkSearch(e.target.value)}
              className="w-full px-3 py-2 text-xs bg-gray-50 dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-xl focus:outline-none focus:border-blue-500"
              autoFocus
            />

            <div className="max-h-48 overflow-y-auto space-y-1">
              {(allNotes || [])
                .filter(n => n.id !== note.id && (!linkSearch || n.title.toLowerCase().includes(linkSearch.toLowerCase())))
                .map(n => (
                  <button
                    key={n.id}
                    onClick={() => {
                      if (editor && !editor.isDestroyed) {
                        editor.chain().focus().insertContent(` [[${n.title || '无标题笔记'}]] `).run();
                      }
                      setIsLinkPickerOpen(false);
                      setLinkSearch('');
                    }}
                    className="w-full text-left px-3 py-2 rounded-xl text-xs hover:bg-blue-50 dark:hover:bg-gray-800 hover:text-blue-600 transition flex items-center space-x-2 text-gray-700 dark:text-gray-200"
                  >
                    <BookOpen className="w-3.5 h-3.5 text-gray-400 shrink-0" />
                    <span className="truncate font-medium">{n.title || '无标题笔记'}</span>
                  </button>
                ))}
            </div>
          </div>
        </div>
      )}

      <LockModal
        isOpen={isLockModalOpen}
        onClose={() => setIsLockModalOpen(false)}
        mode={lockModalMode}
        onConfirm={handleLockModalConfirm}
      />
    </main>
  );
}

// 🌟 锁定屏组件
function LockScreen({ note, onVerifyPassword, onBack, layout }) {
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!password) return;
    setLoading(true);
    setError('');
    try {
      await onVerifyPassword(note.id, password);
    } catch (err) {
      setError(err.response?.data?.detail || err.response?.data?.error || err.message || '密码错误，请重试');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="flex-1 flex flex-col items-center justify-center bg-mac-editor dark:bg-mac-editorDark select-none h-full relative">
      {layout === 'mobile' && onBack && (
        <div className="absolute top-0 left-0 right-0 h-12 flex items-center px-1">
          <button type="button" onClick={onBack} className="p-2 min-w-[44px] min-h-[44px]" aria-label="返回">
            <ChevronLeft className="w-6 h-6 text-[#0A84FF]" />
          </button>
        </div>
      )}
      <div className="bg-white dark:bg-gray-800 rounded-2xl shadow-sm border border-gray-100 dark:border-gray-700 p-8 max-w-sm w-full text-center space-y-6 mx-4">
        <div className="w-16 h-16 bg-amber-100 dark:bg-amber-900/30 rounded-full flex items-center justify-center mx-auto mb-2">
          <Lock className="w-8 h-8 text-amber-500" />
        </div>
        
        <div>
          <h2 className="text-lg font-bold text-gray-800 dark:text-gray-200 truncate px-4">
            {note.title || '无标题笔记'}
          </h2>
          <p className="text-sm text-gray-500 mt-2">
            🔒 此笔记已加密锁定，请输入密码进行二次验证以查看正文
          </p>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="relative">
            <input
              type={showPassword ? 'text' : 'password'}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="输入笔记密码"
              className="w-full bg-gray-50 dark:bg-gray-900 border border-gray-200 dark:border-gray-700 text-gray-800 dark:text-gray-200 rounded-lg px-4 py-2.5 focus:outline-none focus:ring-2 focus:ring-amber-500/50 pr-10"
              autoFocus
            />
            <button
              type="button"
              className="absolute inset-y-0 right-0 px-3 flex items-center text-gray-400 hover:text-gray-600"
              onClick={() => setShowPassword(!showPassword)}
            >
              {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
            </button>
          </div>

          {error && <div className="text-sm text-red-500 text-left">{error}</div>}

          <button
            type="submit"
            disabled={loading || !password}
            className="w-full bg-amber-500 hover:bg-amber-600 disabled:opacity-50 text-white font-medium py-2.5 rounded-lg transition-colors"
          >
            {loading ? '验证中...' : '解锁笔记'}
          </button>
        </form>
      </div>
    </div>
  );
}

// 🌟 导出外层组件：无笔记时纯展示 EmptyEditor，有笔记时独立 key 隔离渲染
export default function Editor(props) {
  if (!props.note) {
    return <EmptyEditor layout={props.layout} onBack={props.onBack} />;
  }
  if (props.note.is_locked && !props.isUnlocked) {
    return <LockScreen note={props.note} onVerifyPassword={props.onVerifyPassword} layout={props.layout} onBack={props.onBack} />;
  }
  return <EditorCore key={props.note.id} {...props} />;
}
