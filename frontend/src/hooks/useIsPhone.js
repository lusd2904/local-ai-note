import { useEffect, useState } from 'react';

function readIsPhone() {
  if (typeof window === 'undefined') return false;
  const ua = navigator.userAgent || '';
  const isIPhone = /iPhone|iPod/i.test(ua);
  const isAndroidPhone = /Android/i.test(ua) && /Mobile/i.test(ua);
  const isIPad = /iPad/i.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const narrow = window.matchMedia('(max-width: 767px)').matches;
  const nativeIOS = window.__NOTE_PLATFORM === 'ios';

  if (isIPhone || isAndroidPhone) return true;
  if (nativeIOS && !isIPad) return true;
  if (isIPad && window.innerWidth < 768) return true;
  return narrow;
}

export function haptic() {
  try {
    window.webkit?.messageHandlers?.iosNativeSync?.postMessage({ action: 'haptic' });
  } catch {
    // native bridge optional
  }
}

export function useIsPhone() {
  const [isPhone, setIsPhone] = useState(readIsPhone);

  useEffect(() => {
    const update = () => setIsPhone(readIsPhone());
    const mq = window.matchMedia('(max-width: 767px)');
    mq.addEventListener?.('change', update);
    window.addEventListener('resize', update);
    window.addEventListener('orientationchange', update);
    update();
    return () => {
      mq.removeEventListener?.('change', update);
      window.removeEventListener('resize', update);
      window.removeEventListener('orientationchange', update);
    };
  }, []);

  useEffect(() => {
    document.documentElement.classList.toggle('phone-ui', isPhone);
    document.body.classList.toggle('phone-ui', isPhone);
    return () => {
      document.documentElement.classList.remove('phone-ui');
      document.body.classList.remove('phone-ui');
    };
  }, [isPhone]);

  useEffect(() => {
    if (!isPhone) return undefined;
    const root = document.documentElement;
    const apply = () => {
      const height = window.visualViewport?.height || window.innerHeight;
      root.style.setProperty('--app-height', `${Math.round(height)}px`);
    };
    apply();
    window.visualViewport?.addEventListener('resize', apply);
    window.visualViewport?.addEventListener('scroll', apply);
    window.addEventListener('resize', apply);
    return () => {
      window.visualViewport?.removeEventListener('resize', apply);
      window.visualViewport?.removeEventListener('scroll', apply);
      window.removeEventListener('resize', apply);
    };
  }, [isPhone]);

  return isPhone;
}
