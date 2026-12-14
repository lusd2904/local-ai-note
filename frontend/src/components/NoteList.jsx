import React from 'react';
import { 
  Search, Plus, Star, Trash2, Mic,
  Clock, FileText, RotateCcw, Lock, Upload
} from 'lucide-react';

export default function NoteList({
  notes = [],
  selectedNoteId,
  onSelectNote,
  onCreateNote,
  onToggleStar,
  onDeleteNote,
  onRestoreNote,
  onEmptyTrash,
  onBatchImport,
  isTrashView = false,
  searchKeyword = '',
  onSearchChange,
  currentViewTitle = '全部笔记',
  layout = 'desktop'
}) {
  const fileInputRef = React.useRef(null);

  const safeNotes = Array.isArray(notes) ? notes : [];

  const sortedNotes = React.useMemo(() => {
    const toTime = (value) => {
      const time = new Date(value || 0).getTime();
      return Number.isNaN(time) ? 0 : time;
    };
    return [...safeNotes].sort((a, b) => toTime(b.updated_at) - toTime(a.updated_at));
  }, [safeNotes]);

  const formatDate = (dateStr) => {
    if (!dateStr) return '';
    try {
      const date = new Date(dateStr);
      const now = new Date();
      const isToday = date.toDateString() === now.toDateString();
      
      if (isToday) {
        return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      }
      return `${date.getMonth() + 1}月${date.getDate()}日`;
    } catch (e) {
      return '';
    }
  };

  const getSafeTags = (tags) => {
    if (Array.isArray(tags)) return tags;
    if (typeof tags === 'string') {
      try {
        const parsed = JSON.parse(tags);
        if (Array.isArray(parsed)) return parsed;
      } catch (e) {
        return tags.split(',').map(t => t.trim()).filter(Boolean);
      }
    }
    return [];
  };

  const isMobile = layout === 'mobile';

  return (
    <section className={isMobile
      ? 'w-full h-full bg-[#F2F2F7] dark:bg-black flex flex-col select-none'
      : 'w-80 bg-mac-list dark:bg-mac-listDark border-r border-mac-border dark:border-mac-borderDark flex flex-col h-screen select-none shrink-0 transition-colors'
    }>
      <div 
        style={{ WebkitAppRegion: isMobile ? 'no-drag' : 'drag' }}
        className={isMobile
          ? 'px-4 pt-2 pb-3 space-y-3 cursor-default shrink-0 bg-[#F2F2F7] dark:bg-black'
          : 'p-3 border-b border-mac-border dark:border-mac-borderDark space-y-2 cursor-default shrink-0'
        }
      >
        <div className="flex items-center justify-between">
          <h2 className={isMobile
            ? 'text-[28px] font-bold tracking-tight text-gray-900 dark:text-white truncate'
            : 'text-base font-bold text-gray-800 dark:text-gray-100 truncate'
          }>
            {currentViewTitle.replace(/^[^\w\u4e00-\u9fa5]+/, '')}
          </h2>
          <div className="flex items-center space-x-1.5" style={{ WebkitAppRegion: 'no-drag' }}>
            {!isTrashView ? (
              <>
                <button 
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  style={{ WebkitAppRegion: 'no-drag' }}
                  className={isMobile
                    ? 'flex items-center justify-center w-11 h-11 rounded-full bg-white dark:bg-[#1C1C1E] text-indigo-500'
                    : 'flex items-center space-x-1 px-2.5 py-1 bg-gray-100 hover:bg-gray-200 dark:bg-gray-800 dark:hover:bg-gray-700 active:scale-95 text-gray-700 dark:text-gray-200 rounded-md text-xs font-medium transition-all cursor-pointer shadow-2xs'
                  }
                  title="批量导入本地 Markdown / TXT 笔记"
                >
                  <Upload className={isMobile ? 'w-5 h-5' : 'w-3.5 h-3.5 text-indigo-500'} />
                  {!isMobile && <span>导入</span>}
                </button>
                <input
                  ref={fileInputRef}
                  type="file"
                  multiple
                  accept=".md,.txt,.markdown"
                  className="hidden"
                  onChange={(e) => {
                    if (e.target.files && e.target.files.length > 0) {
                      onBatchImport && onBatchImport(Array.from(e.target.files));
                      e.target.value = '';
                    }
                  }}
                />

                <button
                  onClick={onCreateNote}
                  style={{ WebkitAppRegion: 'no-drag' }}
                  className={isMobile
                    ? 'flex items-center justify-center w-11 h-11 rounded-full bg-[#0A84FF] text-white active:scale-95'
                    : 'flex items-center space-x-1 px-2.5 py-1 bg-blue-500 hover:bg-blue-600 active:scale-95 text-white rounded-md text-xs font-semibold shadow-xs transition-all cursor-pointer'
                  }
                  title="新建笔记"
                >
                  <Plus className={isMobile ? 'w-5 h-5' : 'w-3.5 h-3.5'} />
                  {!isMobile && <span>新建</span>}
                </button>
              </>
            ) : (
              safeNotes.length > 0 && (
                <button
                  onClick={onEmptyTrash}
                  className="flex items-center space-x-1 px-2 py-1 bg-red-100 hover:bg-red-200 text-red-600 dark:bg-red-900/30 dark:hover:bg-red-900/50 dark:text-red-400 rounded-md text-xs font-medium transition cursor-pointer"
                >
                  <Trash2 className="w-3 h-3" />
                  <span>清空废纸篓</span>
                </button>
              )
            )}
          </div>
        </div>

        {/* 搜索框 */}
        <div className="relative" style={{ WebkitAppRegion: 'no-drag' }}>
          <Search className={`text-gray-400 absolute ${isMobile ? 'w-4 h-4 left-3.5 top-3.5' : 'w-3.5 h-3.5 left-2.5 top-2.5'}`} />
          <input
            id="note-search-input"
            type="search"
            inputMode="search"
            placeholder={isMobile ? '搜索笔记' : '搜索笔记标题与内容... (⌘F)'}
            value={searchKeyword}
            onChange={(e) => onSearchChange(e.target.value)}
            className={isMobile
              ? 'w-full bg-white dark:bg-[#1C1C1E] text-gray-900 dark:text-gray-100 text-base pl-10 pr-4 py-2.5 rounded-xl border-0 focus:outline-none'
              : 'w-full bg-gray-100 dark:bg-gray-800 text-gray-800 dark:text-gray-200 text-xs pl-8 pr-3 py-1.5 rounded-lg border border-transparent focus:border-blue-400 focus:bg-white dark:focus:bg-gray-900 focus:outline-none transition'
            }
          />
        </div>
      </div>

      <div className={isMobile
        ? 'flex-1 overflow-y-auto px-4 pb-4'
        : 'flex-1 overflow-y-auto divide-y divide-gray-100 dark:divide-gray-800/60'
      }>
        {sortedNotes.length === 0 ? (
          <div className={`p-8 text-center text-gray-400 dark:text-gray-500 space-y-2 ${isMobile ? 'text-sm' : 'text-xs'}`}>
            <FileText className="w-8 h-8 mx-auto opacity-40" />
            <p>{isTrashView ? '废纸篓空空如也' : '暂无笔记内容'}</p>
            {!isTrashView && (
              <button
                onClick={onCreateNote}
                className="text-[#0A84FF] font-medium inline-block mt-1 min-h-[44px]"
              >
                新建第一篇笔记
              </button>
            )}
          </div>
        ) : (
          sortedNotes.map((note) => {
            const isSelected = selectedNoteId === note.id;
            const safeTags = getSafeTags(note.tags);

            return (
              <div
                key={note.id}
                draggable={!isMobile && !isTrashView && !note.is_database}
                onDragStart={(e) => {
                  if (note.is_database) return;
                  e.dataTransfer.setData('application/x-note-id', note.id);
                  e.dataTransfer.effectAllowed = 'move';
                }}
                onClick={() => onSelectNote(note.id)}
                className={isMobile
                  ? `relative mb-2 rounded-2xl bg-white dark:bg-[#1C1C1E] p-4 active:scale-[0.99] transition ${isSelected ? 'ring-2 ring-[#0A84FF]/30' : ''}`
                  : `p-3 cursor-pointer transition-all relative group ${
                      isSelected
                        ? 'bg-blue-50 dark:bg-blue-950/40 border-l-4 border-blue-500'
                        : 'hover:bg-gray-50 dark:hover:bg-gray-800/50'
                    }`
                }
              >
                <div className="flex items-start justify-between gap-2 mb-1">
                  <h3 className={`font-semibold truncate flex-1 flex items-center gap-1 ${
                    isMobile ? 'text-[17px]' : 'text-sm'
                  } ${
                    isSelected && !isMobile ? 'text-blue-600 dark:text-blue-400' : 'text-gray-800 dark:text-gray-200'
                  }`}>
                    {note.is_locked && <Lock className="w-3 h-3 text-amber-500 shrink-0" />}
                    {note.title || '无标题笔记'}
                  </h3>

                  <div className="flex items-center space-x-1 shrink-0">
                    {!isTrashView && (
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          onToggleStar(note.id, !note.is_starred);
                        }}
                        className={`p-0.5 rounded transition ${
                          note.is_starred
                            ? 'text-amber-500 fill-amber-500'
                            : 'text-gray-300 dark:text-gray-600 hover:text-amber-400'
                        }`}
                        title={note.is_starred ? "取消收藏" : "加入收藏"}
                      >
                        <Star className={`w-3.5 h-3.5 ${note.is_starred ? 'fill-amber-500' : ''}`} />
                      </button>
                    )}

                    {note.audio_count > 0 && (
                      <span title="包含录音与纪要" className="text-purple-500">
                        <Mic className="w-3.5 h-3.5" />
                      </span>
                    )}
                  </div>
                </div>

                <p className={`${isMobile ? 'text-[15px]' : 'text-xs'} text-gray-500 dark:text-gray-400 line-clamp-2 leading-relaxed mb-2 font-normal`}>
                  {note.is_locked ? (
                    <span className="text-amber-600 dark:text-amber-400 font-medium flex items-center space-x-1">
                      <span>🔒 此重要笔记已设置密码锁定保护</span>
                    </span>
                  ) : (
                    note.summary || note.content?.replace(/[#*`>-]/g, '').slice(0, 80) || '（暂无正文内容）'
                  )}
                </p>

                <div className="flex items-center justify-between text-[11px] text-gray-400">
                  <div className="flex items-center space-x-1.5 font-mono">
                    <Clock className="w-3 h-3 text-gray-400" />
                    <span>{formatDate(note.updated_at)}</span>
                  </div>

                  {safeTags.length > 0 && (
                    <div className="flex items-center space-x-1 overflow-hidden max-w-[120px]">
                      {safeTags.slice(0, 2).map((t, idx) => (
                        <span
                          key={idx}
                          className="px-1.5 py-0.5 rounded bg-gray-100 dark:bg-gray-800 text-gray-600 dark:text-gray-300 text-[10px] truncate"
                        >
                          #{t}
                        </span>
                      ))}
                    </div>
                  )}
                </div>

                <div className={`absolute right-2 bottom-2 items-center space-x-1 ${isMobile ? 'flex' : 'hidden group-hover:flex'}`} style={{ WebkitAppRegion: 'no-drag' }}>
                  {!isTrashView ? (
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        onDeleteNote(note.id);
                      }}
                      className="p-1 bg-white dark:bg-gray-800 shadow-sm border border-gray-200 dark:border-gray-700 text-gray-400 hover:text-red-500 rounded transition"
                      title="移入废纸篓"
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  ) : (
                    <div className="flex items-center space-x-1">
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          onRestoreNote(note.id);
                        }}
                        className="flex items-center space-x-0.5 px-2 py-0.5 bg-blue-500 hover:bg-blue-600 text-white text-[10px] rounded shadow-sm transition"
                        title="恢复笔记到正常列表"
                      >
                        <RotateCcw className="w-2.5 h-2.5" />
                        <span>还原</span>
                      </button>
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          onDeleteNote(note.id, true);
                        }}
                        className="px-2 py-0.5 bg-red-500 hover:bg-red-600 text-white text-[10px] rounded shadow-sm transition"
                        title="彻底永久删除"
                      >
                        永久删除
                      </button>
                    </div>
                  )}
                </div>
              </div>
            );
          })
        )}
      </div>
    </section>
  );
}
