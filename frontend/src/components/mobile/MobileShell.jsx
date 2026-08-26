import React, { useEffect, useMemo, useState } from 'react';
import {
  BookOpen, Zap, Mic, Bot, LayoutGrid, ChevronLeft, Sparkles
} from 'lucide-react';
import Sidebar from '../Sidebar';
import { haptic } from '../../hooks/useIsPhone';

const AI_VIEWS = ['ai_hub', 'ai_consultation', 'ai_doubao', 'ai_deepseek', 'ai_kimi', 'ai_grok', 'ai_gemini'];
const NOTE_VIEWS = ['all', 'starred', 'trash', 'notebook', 'database'];

const TABS = [
  { id: 'notes', label: '笔记', icon: BookOpen },
  { id: 'memos', label: '闪念', icon: Zap },
  { id: 'audio', label: '录音', icon: Mic },
  { id: 'ai', label: 'AI', icon: Bot },
  { id: 'more', label: '更多', icon: LayoutGrid }
];

const AI_LAUNCHERS = [
  { id: 'ai_consultation', title: '智能咨询', desc: '本地多模型深度对话', iconSrc: null },
  { id: 'ai_doubao', title: '豆包', desc: '官方网页，登录态本地保存', iconSrc: '/icons/doubao.svg' },
  { id: 'ai_deepseek', title: 'DeepSeek', desc: '官方网页，登录态本地保存', iconSrc: '/icons/deepseek.svg' },
  { id: 'ai_kimi', title: 'Kimi', desc: '官方网页，登录态本地保存', iconSrc: '/icons/kimi.svg' },
  { id: 'ai_grok', title: 'Grok', desc: '官方网页，登录态本地保存', iconSrc: '/icons/grok.svg' },
  { id: 'ai_gemini', title: 'Gemini', desc: '官方网页，登录态本地保存', iconSrc: '/icons/gemini.svg' }
];

function activeTabFromView(currentView) {
  if (currentView === 'memos') return 'memos';
  if (currentView === 'audio_studio') return 'audio';
  if (AI_VIEWS.includes(currentView)) return 'ai';
  return 'notes';
}

export function MobileAIHub({ onSelect }) {
  return (
    <div className="h-full overflow-y-auto bg-[#F2F2F7] dark:bg-black px-4 pt-3 pb-6">
      <h1 className="text-[28px] font-bold tracking-tight text-gray-900 dark:text-white mb-1 px-1">AI 智库</h1>
      <p className="text-sm text-gray-500 dark:text-gray-400 mb-4 px-1">全部模型入口都在这里，与桌面端能力一致。</p>
      <div className="grid grid-cols-2 gap-3">
        {AI_LAUNCHERS.map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => {
              haptic();
              onSelect(item.id);
            }}
            className="text-left rounded-2xl bg-white dark:bg-[#1C1C1E] p-4 min-h-[112px] active:scale-[0.98] transition"
          >
            <div className="w-9 h-9 rounded-xl bg-gray-100 dark:bg-gray-800 flex items-center justify-center mb-3">
              {item.iconSrc ? (
                <img src={item.iconSrc} alt="" className="w-5 h-5 object-contain" />
              ) : (
                <Sparkles className="w-5 h-5 text-blue-500" />
              )}
            </div>
            <div className="text-[15px] font-semibold text-gray-900 dark:text-white">{item.title}</div>
            <div className="text-[11px] text-gray-500 dark:text-gray-400 mt-1 leading-snug">{item.desc}</div>
          </button>
        ))}
      </div>
    </div>
  );
}

export default function MobileShell({
  currentView,
  onSelectView,
  mobilePane,
  setMobilePane,
  children,
  sidebarProps,
  showEditor,
  onBackFromSpecial
}) {
  const [moreOpen, setMoreOpen] = useState(false);
  const activeTab = moreOpen ? 'more' : activeTabFromView(currentView);
  const hideTabBar = showEditor && NOTE_VIEWS.includes(currentView) && currentView !== 'database';

  const specialBack = useMemo(() => {
    if (currentView === 'database') return { title: '数据表', back: () => { onSelectView('all'); setMobilePane?.('list'); } };
    if (currentView === 'ai_consultation') return { title: '智能咨询', back: () => onSelectView('ai_hub') };
    if (currentView === 'ai_doubao') return { title: '豆包', back: () => onSelectView('ai_hub') };
    if (currentView === 'ai_deepseek') return { title: 'DeepSeek', back: () => onSelectView('ai_hub') };
    if (currentView === 'ai_kimi') return { title: 'Kimi', back: () => onSelectView('ai_hub') };
    if (currentView === 'ai_grok') return { title: 'Grok', back: () => onSelectView('ai_hub') };
    if (currentView === 'ai_gemini') return { title: 'Gemini', back: () => onSelectView('ai_hub') };
    return null;
  }, [currentView, onSelectView, setMobilePane]);

  useEffect(() => {
    const onPop = () => {
      if (showEditor) {
        setMobilePane?.('list');
        return;
      }
      if (moreOpen) {
        setMoreOpen(false);
      }
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, [showEditor, moreOpen, setMobilePane]);

  const selectTab = (tab) => {
    haptic();
    if (tab === 'more') {
      setMoreOpen(true);
      if (!window.history.state?.more) {
        window.history.pushState({ more: true }, '');
      }
      return;
    }
    setMoreOpen(false);
    if (tab === 'notes') {
      if (!NOTE_VIEWS.includes(currentView) || currentView === 'database') {
        onSelectView('all');
      }
      setMobilePane?.('list');
      return;
    }
    if (tab === 'memos') {
      onSelectView('memos');
      return;
    }
    if (tab === 'audio') {
      onSelectView('audio_studio');
      return;
    }
    if (tab === 'ai') {
      if (!AI_VIEWS.includes(currentView)) onSelectView('ai_hub');
    }
  };

  return (
    <div className="phone-shell">
      {specialBack && !showEditor && (
        <div className="phone-subhead">
          <button type="button" className="phone-icon-btn" onClick={() => { haptic(); (onBackFromSpecial || specialBack.back)(); }} aria-label="返回">
            <ChevronLeft className="w-6 h-6" />
          </button>
          <div className="flex-1 text-[17px] font-semibold truncate">{specialBack.title}</div>
          <span className="w-11" />
        </div>
      )}

      <div className="phone-body">
        {children}
      </div>

      {!hideTabBar && (
        <nav className="phone-tabbar" aria-label="主导航">
          {TABS.map((tab) => {
            const Icon = tab.icon;
            const selected = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                className={`phone-tab ${selected ? 'is-active' : ''}`}
                onClick={() => selectTab(tab.id)}
              >
                <Icon className="w-[22px] h-[22px]" strokeWidth={selected ? 2.2 : 1.8} />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </nav>
      )}

      {moreOpen && (
        <div className="phone-more-overlay" onClick={() => setMoreOpen(false)}>
          <div className="phone-more-sheet" onClick={(e) => e.stopPropagation()}>
            <div className="phone-more-handle" />
            <div className="phone-more-title">全部功能</div>
            <div className="phone-more-body">
              <Sidebar
                variant="sheet"
                onNavigate={() => setMoreOpen(false)}
                {...sidebarProps}
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
