import React, { useState, useEffect, useRef } from 'react';
import { 
  X, QrCode, Smartphone, Laptop, RefreshCw, CheckCircle2, 
  AlertCircle, Copy, Check, Wifi, ArrowRightLeft, ShieldCheck, Unlink, Camera
} from 'lucide-react';
import { QRCodeSVG } from 'qrcode.react';
import { SyncService } from '../services/syncService';
import { useIsPhone } from '../hooks/useIsPhone';

function parsePairingQr(raw) {
  if (!raw) return null;
  try {
    const data = JSON.parse(raw);
    if (data?.server_url && data?.pairing_code) {
      return {
        serverUrl: String(data.server_url).trim(),
        pairingCode: String(data.pairing_code).trim().toUpperCase()
      };
    }
  } catch {
    // ignore non-JSON
  }
  return null;
}

export default function SyncModal({ isOpen, onClose, onSyncComplete, role = 'auto' }) {
  const isPhone = useIsPhone();
  const isClient = role === 'client' || (role === 'auto' && isPhone);
  const [activeTab, setActiveTab] = useState('mac'); // 'mac' | 'ios'
  const [syncInfo, setSyncInfo] = useState(null);
  const [loading, setLoading] = useState(false);
  const [copied, setCopied] = useState(false);

  // iOS 客户端配对状态
  const [clientServerUrl, setClientServerUrl] = useState('');
  const [clientPairCode, setClientPairCode] = useState('');
  const [syncStatus, setSyncStatus] = useState({ isPaired: false, serverUrl: '', lastSyncTime: null, isOnline: false });
  const [syncing, setSyncing] = useState(false);
  const [syncResult, setSyncResult] = useState(null);
  const [errorMsg, setErrorMsg] = useState('');
  const [scanning, setScanning] = useState(false);
  const videoRef = useRef(null);
  const streamRef = useRef(null);
  const scanTimerRef = useRef(null);

  const stopScanner = () => {
    if (scanTimerRef.current) {
      cancelAnimationFrame(scanTimerRef.current);
      scanTimerRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
    setScanning(false);
  };

  useEffect(() => {
    if (isOpen) {
      loadInitialData();
    } else {
      stopScanner();
    }
    return () => stopScanner();
  }, [isOpen]);

  const loadInitialData = async () => {
    setLoading(true);
    setErrorMsg('');
    try {
      if (!isClient) {
        const info = await SyncService.getMacSyncInfo();
        if (info) {
          setSyncInfo(info);
          if (!clientServerUrl) {
            setClientServerUrl(`http://${info.server_ip}:${info.port}`);
          }
        }
      }

      const status = await SyncService.getSyncStatus();
      setSyncStatus(status);
      if (status.isPaired || isClient) {
        setActiveTab('ios');
      }
    } catch (err) {
      console.error('Failed to load sync info:', err);
    } finally {
      setLoading(false);
    }
  };

  const pairWithPayload = async (serverUrl, pairingCode) => {
    if (!serverUrl?.trim() || !pairingCode?.trim()) {
      setErrorMsg('请扫描电脑屏幕二维码，或填入电脑上显示的配对码和地址');
      return;
    }
    setLoading(true);
    setErrorMsg('');
    try {
      await SyncService.pairWithMac(serverUrl.trim(), pairingCode.trim());
      const status = await SyncService.getSyncStatus();
      setSyncStatus(status);
      setClientPairCode('');
      handleRunTwoWaySync();
    } catch (err) {
      setErrorMsg(err.response?.data?.detail || err.message || '配对失败，请检查两端是否在同一 Wi-Fi');
    } finally {
      setLoading(false);
    }
  };

  const startScanner = async () => {
    setErrorMsg('');
    if (!navigator.mediaDevices?.getUserMedia || typeof window.BarcodeDetector !== 'function') {
      setErrorMsg('当前环境无法扫码，请手动输入电脑上的 6 位配对码');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' } },
        audio: false
      });
      streamRef.current = stream;
      setScanning(true);
      requestAnimationFrame(() => {
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          videoRef.current.play().catch(() => {});
        }
      });
      const detector = new window.BarcodeDetector({ formats: ['qr_code'] });
      const tick = async () => {
        const video = videoRef.current;
        if (video && video.readyState >= 2) {
          try {
            const codes = await detector.detect(video);
            const parsed = parsePairingQr(codes?.[0]?.rawValue);
            if (parsed) {
              stopScanner();
              setClientServerUrl(parsed.serverUrl);
              setClientPairCode(parsed.pairingCode);
              await pairWithPayload(parsed.serverUrl, parsed.pairingCode);
              return;
            }
          } catch {
            // keep scanning
          }
        }
        scanTimerRef.current = requestAnimationFrame(tick);
      };
      scanTimerRef.current = requestAnimationFrame(tick);
    } catch (err) {
      setScanning(false);
      setErrorMsg('无法打开相机，请允许相机权限，或改为手动输入配对码');
    }
  };

  // 复制配对码
  const handleCopyCode = () => {
    if (!syncInfo?.pairing_code) return;
    navigator.clipboard.writeText(syncInfo.pairing_code);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const handlePairSubmit = async (e) => {
    e.preventDefault();
    await pairWithPayload(clientServerUrl, clientPairCode);
  };

  // 执行一键双向同步
  const handleRunTwoWaySync = async () => {
    setSyncing(true);
    setErrorMsg('');
    setSyncResult(null);
    try {
      const res = await SyncService.executeTwoWaySync();
      setSyncResult(res);
      const status = await SyncService.getSyncStatus();
      setSyncStatus(status);
      if (onSyncComplete) {
        onSyncComplete(res);
      }
    } catch (err) {
      setErrorMsg(err.response?.data?.detail || err.message || '同步失败，请确保 Mac 服务端已启动');
    } finally {
      setSyncing(false);
    }
  };

  // 解除配对
  const handleUnpair = async () => {
    if (window.confirm('确定要解除与当前 Mac 工作站的配对吗？')) {
      await SyncService.unpair();
      const status = await SyncService.getSyncStatus();
      setSyncStatus(status);
      setSyncResult(null);
    }
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm p-4 animate-fadeIn">
      <div className="bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-800 rounded-2xl shadow-2xl w-full max-w-lg overflow-hidden flex flex-col max-h-[90vh]">
        {/* 顶部标题栏 */}
        <div className="px-6 py-4 border-b border-gray-100 dark:border-gray-800 flex items-center justify-between bg-gray-50/50 dark:bg-gray-800/30">
          <div className="flex items-center space-x-2.5 min-w-0 flex-1 pr-2">
            <div className="p-2 rounded-xl bg-blue-500/10 text-blue-600 dark:text-blue-400 shrink-0">
              <ArrowRightLeft className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h3 className="text-base font-bold text-gray-900 dark:text-white">
                {isClient ? '与电脑同步' : '多端数据同步与配对'}
              </h3>
              <p className="text-xs text-gray-500 dark:text-gray-400">
                {isClient
                  ? '扫电脑二维码，或输入电脑上的配对码'
                  : '同一 Wi-Fi 下免公网直接互通与增量双向同步'}
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 rounded-lg hover:bg-gray-200 dark:hover:bg-gray-700 text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 transition shrink-0"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {!isClient && (
        <div className="flex border-b border-gray-100 dark:border-gray-800 px-6 pt-3 bg-gray-50/30 dark:bg-gray-900">
          <button
            onClick={() => setActiveTab('mac')}
            className={`flex items-center space-x-2 pb-3 px-3 text-xs font-semibold border-b-2 transition ${
              activeTab === 'mac'
                ? 'border-blue-500 text-blue-600 dark:text-blue-400'
                : 'border-transparent text-gray-500 hover:text-gray-700 dark:hover:text-gray-300'
            }`}
          >
            <Laptop className="w-4 h-4" />
            <span>macOS 工作站 (服务端)</span>
          </button>

          <button
            onClick={() => setActiveTab('ios')}
            className={`flex items-center space-x-2 pb-3 px-3 text-xs font-semibold border-b-2 transition ${
              activeTab === 'ios'
                ? 'border-blue-500 text-blue-600 dark:text-blue-400'
                : 'border-transparent text-gray-500 hover:text-gray-700 dark:hover:text-gray-300'
            }`}
          >
            <Smartphone className="w-4 h-4" />
            <span>iOS / 移动端 (客户端)</span>
            {syncStatus.isPaired && (
              <span className="w-2 h-2 rounded-full bg-green-500 inline-block" />
            )}
          </button>
        </div>
        )}

        {/* 主内容区域 */}
        <div className="p-6 overflow-y-auto space-y-5">
          {!isClient && activeTab === 'mac' && (
            <div className="space-y-4">
              <div className="flex items-center space-x-2 text-xs text-amber-600 dark:text-amber-400 bg-amber-50 dark:bg-amber-950/40 p-3 rounded-xl border border-amber-200/60 dark:border-amber-800/40">
                <Wifi className="w-4 h-4 shrink-0" />
                <span>请确保 iPhone 与当前 Mac 连接在<strong>同一个 Wi-Fi 无线局域网</strong>。</span>
              </div>

              {/* 二维码与配对码卡片 */}
              {syncInfo ? (
                <div className="flex flex-col items-center justify-center p-5 bg-gray-50 dark:bg-gray-800/50 rounded-2xl border border-gray-200/80 dark:border-gray-700/80 space-y-4">
                  {/* 二维码 */}
                  <div className="p-3 bg-white rounded-xl shadow-md border border-gray-100">
                    <QRCodeSVG
                      value={syncInfo.qr_data || ''}
                      size={170}
                      level="M"
                      includeMargin={false}
                    />
                  </div>

                  {/* 6位配对码 */}
                  <div className="text-center space-y-1">
                    <div className="text-xs text-gray-500 dark:text-gray-400 font-medium">
                      或在手机端输入 6 位配对码：
                    </div>
                    <div className="inline-flex items-center space-x-2 px-4 py-1.5 bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-700 rounded-xl shadow-inner">
                      <span className="text-2xl font-extrabold tracking-widest font-mono text-blue-600 dark:text-blue-400">
                        {syncInfo.pairing_code}
                      </span>
                      <button
                        onClick={handleCopyCode}
                        className="p-1 text-gray-400 hover:text-blue-500 rounded"
                        title="复制配对码"
                      >
                        {copied ? <Check className="w-4 h-4 text-green-500" /> : <Copy className="w-4 h-4" />}
                      </button>
                    </div>
                  </div>

                  {/* 本机局域网地址 */}
                  <div className="text-[11px] text-gray-400 font-mono text-center">
                    局域网直连地址: http://{syncInfo.server_ip}:{syncInfo.port}
                  </div>
                </div>
              ) : (
                <div className="py-12 text-center text-gray-400 text-xs animate-pulse">
                  正在获取局域网同步网络凭证...
                </div>
              )}
            </div>
          )}

          {/* TAB 2: iOS 移动端配对与同步 */}
          {(isClient || activeTab === 'ios') && (
            <div className="space-y-4">
              {/* 如果已配对 */}
              {syncStatus.isPaired ? (
                <div className="space-y-4">
                  {/* 配对成功状态卡片 */}
                  <div className="p-4 rounded-xl bg-green-50 dark:bg-green-950/40 border border-green-200 dark:border-green-800/60 flex items-start justify-between">
                    <div className="flex items-start space-x-3">
                      <CheckCircle2 className="w-5 h-5 text-green-500 shrink-0 mt-0.5" />
                      <div>
                        <div className="text-sm font-bold text-gray-900 dark:text-white flex items-center space-x-2">
                          <span>已配对 {syncStatus.serverName || 'Mac 工作站'}</span>
                          <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-green-200 dark:bg-green-800 text-green-800 dark:text-green-200">
                            已受信
                          </span>
                        </div>
                        <p className="text-xs text-gray-500 dark:text-gray-400 font-mono mt-0.5">
                          {syncStatus.serverUrl}
                        </p>
                        {syncStatus.lastSyncTime && (
                          <p className="text-[11px] text-gray-400 mt-1">
                            上次同步: {new Date(syncStatus.lastSyncTime).toLocaleString()}
                          </p>
                        )}
                      </div>
                    </div>

                    <button
                      onClick={handleUnpair}
                      className="text-xs text-gray-400 hover:text-red-500 p-1 flex items-center space-x-1"
                      title="解除配对"
                    >
                      <Unlink className="w-3.5 h-3.5" />
                      <span>解绑</span>
                    </button>
                  </div>

                  {/* 一键同步按钮 */}
                  <button
                    onClick={handleRunTwoWaySync}
                    disabled={syncing}
                    className="w-full py-3 bg-blue-500 hover:bg-blue-600 active:scale-[0.99] disabled:opacity-50 text-white rounded-xl font-bold text-sm shadow-md transition flex items-center justify-center space-x-2"
                  >
                    <RefreshCw className={`w-4 h-4 ${syncing ? 'animate-spin' : ''}`} />
                    <span>{syncing ? '正在进行增量双向同步...' : '⚡️ 立即执行双向数据同步'}</span>
                  </button>

                  {/* 同步结果展示 */}
                  {syncResult && (
                    <div className="p-3 bg-blue-50 dark:bg-blue-950/40 rounded-xl border border-blue-200 dark:border-blue-800 text-xs text-blue-700 dark:text-blue-300 space-y-1 animate-fadeIn">
                      <div className="font-bold flex items-center space-x-1">
                        <Check className="w-4 h-4 text-green-500" />
                        <span>同步成功！数据已完全对齐</span>
                      </div>
                      <div className="text-[11px] text-gray-600 dark:text-gray-400 space-y-0.5 pl-5">
                        <p>• 推送到 Mac: 新增 {syncResult.stats?.pushed_notes_inserted || 0} 篇，更新 {syncResult.stats?.pushed_notes_updated || 0} 篇</p>
                        <p>• 从 Mac 拉取: 同步 {syncResult.stats?.pulled_notes_count || 0} 篇笔记，{syncResult.stats?.pulled_notebooks_count || 0} 个笔记本分类</p>
                      </div>
                    </div>
                  )}
                </div>
              ) : (
                <div className="space-y-4">
                  <p className="text-sm text-gray-600 dark:text-gray-300 leading-relaxed">
                    手机只需扫描电脑屏幕上的二维码，或填入电脑上显示的 6 位配对码。
                  </p>

                  {scanning ? (
                    <div className="space-y-3">
                      <div className="relative overflow-hidden rounded-2xl bg-black aspect-[3/4]">
                        <video
                          ref={videoRef}
                          className="w-full h-full object-cover"
                          playsInline
                          muted
                          autoPlay
                        />
                        <div className="absolute inset-8 border-2 border-white/80 rounded-xl pointer-events-none" />
                      </div>
                      <button
                        type="button"
                        onClick={stopScanner}
                        className="w-full py-3 bg-gray-100 dark:bg-gray-800 text-gray-800 dark:text-gray-100 rounded-xl font-semibold text-sm"
                      >
                        取消扫码
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={startScanner}
                      className="w-full py-3.5 bg-blue-500 active:bg-blue-600 text-white rounded-xl font-bold text-[16px] shadow-sm flex items-center justify-center space-x-2 min-h-[48px]"
                    >
                      <Camera className="w-5 h-5" />
                      <span>扫描电脑二维码</span>
                    </button>
                  )}

                  <form onSubmit={handlePairSubmit} className="space-y-3">
                    <div className="text-center text-xs text-gray-400">或手动输入电脑上的配对码</div>
                    <div>
                      <label className="block text-xs font-semibold text-gray-700 dark:text-gray-300 mb-1">
                        6 位配对码
                      </label>
                      <input
                        type="text"
                        inputMode="numeric"
                        maxLength={6}
                        value={clientPairCode}
                        onChange={(e) => setClientPairCode(e.target.value.toUpperCase())}
                        placeholder="电脑屏幕上的 6 位数字"
                        className="w-full px-3 py-3 text-base bg-gray-50 dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-xl focus:outline-none focus:border-blue-500 font-mono tracking-[0.35em] uppercase font-bold text-center"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-gray-700 dark:text-gray-300 mb-1">
                        电脑局域网地址
                      </label>
                      <input
                        type="url"
                        inputMode="url"
                        value={clientServerUrl}
                        onChange={(e) => setClientServerUrl(e.target.value)}
                        placeholder="扫码会自动填入，也可从电脑屏幕抄写"
                        className="w-full px-3 py-3 text-base bg-gray-50 dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-xl focus:outline-none focus:border-blue-500 font-mono"
                      />
                    </div>
                    <button
                      type="submit"
                      disabled={loading}
                      className="w-full py-3 bg-gray-900 dark:bg-white disabled:opacity-50 text-white dark:text-gray-900 rounded-xl font-bold text-sm min-h-[48px] flex items-center justify-center space-x-1.5"
                    >
                      <ShieldCheck className="w-4 h-4" />
                      <span>{loading ? '正在验证配对...' : '用配对码连接'}</span>
                    </button>
                  </form>
                </div>
              )}

              {/* 错误提示 */}
              {errorMsg && (
                <div className="p-3 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-800 text-xs text-red-600 dark:text-red-400 flex items-center space-x-1.5 animate-fadeIn">
                  <AlertCircle className="w-4 h-4 shrink-0" />
                  <span>{errorMsg}</span>
                </div>
              )}
            </div>
          )}
        </div>

        {/* 底部信息 */}
        <div className="px-6 py-3 border-t border-gray-100 dark:border-gray-800 bg-gray-50/50 dark:bg-gray-800/30 flex items-center justify-between text-xs text-gray-400">
          <span>🔒 点对点局域网传输，无需公网服务器</span>
          <button
            onClick={onClose}
            className="px-3 py-1 bg-gray-200 dark:bg-gray-700 hover:bg-gray-300 dark:hover:bg-gray-600 text-gray-700 dark:text-gray-200 rounded-lg text-xs font-medium transition"
          >
            完成
          </button>
        </div>
      </div>
    </div>
  );
}
