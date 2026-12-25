import {useCallback, useEffect, useRef, useState} from 'react';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{outcome: 'accepted' | 'dismissed'; platform: string}>;
}

declare global {
  interface Window {
    __tsDeferredPwaPrompt?: BeforeInstallPromptEvent | null;
  }
}

export type InstallOutcome =
  | 'accepted'
  | 'dismissed'
  | 'already_installed'
  | 'open_in_chrome'
  | 'manual_chrome_menu'
  | 'unavailable';

function detectAndroidWebView(ua: string): boolean {
  const lower = ua.toLowerCase();
  if (!lower.includes('android')) return false;
  return (
    lower.includes('; wv)') ||
    lower.includes('fban/') ||
    lower.includes('fbav/') ||
    lower.includes('instagram') ||
    lower.includes('musical_ly') ||
    lower.includes('bytedancewebview') ||
    lower.includes('whatsapp') ||
    lower.includes('telegram') ||
    lower.includes('line/')
  );
}

function checkIsRunningStandalone(): boolean {
  if (typeof window === 'undefined') return false;
  const standaloneMatch =
    window.matchMedia('(display-mode: standalone)').matches ||
    window.matchMedia('(display-mode: fullscreen)').matches ||
    window.matchMedia('(display-mode: minimal-ui)').matches;
  const iosStandalone =
    (window.navigator as unknown as {standalone?: boolean}).standalone === true;
  return standaloneMatch || iosStandalone;
}

export function usePWAInstall() {
  const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(() => {
    if (typeof window !== 'undefined' && window.__tsDeferredPwaPrompt) {
      return window.__tsDeferredPwaPrompt;
    }
    return null;
  });
  const [isInstalled, setIsInstalled] = useState<boolean>(() => checkIsRunningStandalone());
  const [isIOS, setIsIOS] = useState(false);
  const [isAndroid, setIsAndroid] = useState(false);
  const [isChromeAndroid, setIsChromeAndroid] = useState(false);
  const [isAndroidWebView, setIsAndroidWebView] = useState(false);
  const [isAndroidCustomTab, setIsAndroidCustomTab] = useState(false);
  const [isInIframe, setIsInIframe] = useState(false);
  const [openedInstallIntent, setOpenedInstallIntent] = useState(false);
  const promptingRef = useRef(false);

  useEffect(() => {
    setIsInstalled(checkIsRunningStandalone());

    const userAgent = window.navigator.userAgent || '';
    const lowerUa = userAgent.toLowerCase();
    const android = /android/.test(lowerUa);
    const webview = detectAndroidWebView(userAgent);
    const customTab =
      android && typeof document !== 'undefined' && document.referrer.startsWith('android-app://');
    const chromeAndroid =
      android &&
      !webview &&
      !customTab &&
      /chrome\//.test(lowerUa) &&
      !/edg|opr|opera|samsungbrowser|ucbrowser|firefox/.test(lowerUa);

    setIsIOS(/iphone|ipad|ipod/.test(lowerUa));
    setIsAndroid(android);
    setIsAndroidWebView(webview);
    setIsAndroidCustomTab(customTab);
    setIsChromeAndroid(chromeAndroid);

    let inIframe = false;
    try {
      inIframe = window.self !== window.top;
    } catch {
      inIframe = true;
    }
    setIsInIframe(inIframe);

    const params = new URLSearchParams(window.location.search);
    if (params.get('install') === '1') {
      setOpenedInstallIntent(true);
    }

    const syncFromWindow = () => {
      if (window.__tsDeferredPwaPrompt) {
        setDeferredPrompt(window.__tsDeferredPwaPrompt);
      }
    };
    syncFromWindow();

    const handleBeforeInstallPrompt = (e: Event) => {
      e.preventDefault();
      const promptEvent = e as BeforeInstallPromptEvent;
      window.__tsDeferredPwaPrompt = promptEvent;
      setDeferredPrompt(promptEvent);
    };

    const handlePromptReady = () => {
      syncFromWindow();
    };

    const handleAppInstalled = () => {
      window.__tsDeferredPwaPrompt = null;
      setDeferredPrompt(null);
      setIsInstalled(true);
    };

    const mediaQuery = window.matchMedia('(display-mode: standalone)');
    const handleDisplayChange = () => {
      setIsInstalled(checkIsRunningStandalone());
    };

    window.addEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
    window.addEventListener('ts-pwa-prompt-ready', handlePromptReady);
    window.addEventListener('appinstalled', handleAppInstalled);
    window.addEventListener('ts-pwa-installed', handleAppInstalled);
    mediaQuery.addEventListener('change', handleDisplayChange);

    return () => {
      window.removeEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
      window.removeEventListener('ts-pwa-prompt-ready', handlePromptReady);
      window.removeEventListener('appinstalled', handleAppInstalled);
      window.removeEventListener('ts-pwa-installed', handleAppInstalled);
      mediaQuery.removeEventListener('change', handleDisplayChange);
    };
  }, []);

  const install = useCallback(async (): Promise<InstallOutcome> => {
    if (promptingRef.current) return 'dismissed';

    const runPrompt = async (promptObj: BeforeInstallPromptEvent): Promise<InstallOutcome> => {
      promptingRef.current = true;
      window.__tsDeferredPwaPrompt = null;
      setDeferredPrompt(null);
      try {
        await promptObj.prompt();
        const {outcome} = await promptObj.userChoice;
        if (outcome === 'accepted') {
          setIsInstalled(true);
          return 'accepted';
        }
        return 'dismissed';
      } catch {
        return isChromeAndroid ? 'manual_chrome_menu' : isAndroid ? 'open_in_chrome' : 'unavailable';
      } finally {
        promptingRef.current = false;
      }
    };

    // 1. Trigger immediately in the synchronous user-activation tick when Chrome prompt is ready
    const immediatePrompt = deferredPrompt || window.__tsDeferredPwaPrompt || null;
    if (immediatePrompt) {
      return runPrompt(immediatePrompt);
    }

    // 2. Only report installed when actually running in standalone app mode
    if (checkIsRunningStandalone()) {
      setIsInstalled(true);
      return 'already_installed';
    }

    // 3. In-app browsers (WhatsApp/Facebook/Custom Tabs) cannot mint WebAPKs — jump to Chrome
    if (isAndroidWebView || isAndroidCustomTab) {
      return 'open_in_chrome';
    }

    // 4. Briefly check if Service Worker activation just emitted beforeinstallprompt
    const latePrompt = await new Promise<BeforeInstallPromptEvent | null>((resolve) => {
      if (window.__tsDeferredPwaPrompt) {
        resolve(window.__tsDeferredPwaPrompt);
        return;
      }
      let settled = false;
      const done = (ev: BeforeInstallPromptEvent | null) => {
        if (settled) return;
        settled = true;
        window.removeEventListener('ts-pwa-prompt-ready', onReady);
        clearTimeout(timer);
        resolve(ev);
      };
      const onReady = () => done(window.__tsDeferredPwaPrompt || null);
      const timer = setTimeout(() => done(window.__tsDeferredPwaPrompt || null), 1200);
      window.addEventListener('ts-pwa-prompt-ready', onReady);
    });

    if (latePrompt) {
      return runPrompt(latePrompt);
    }

    if (isChromeAndroid) {
      return 'manual_chrome_menu';
    }
    return isAndroid ? 'open_in_chrome' : 'manual_chrome_menu';
  }, [deferredPrompt, isAndroid, isAndroidCustomTab, isAndroidWebView, isChromeAndroid]);

  return {
    isInstallable: Boolean(deferredPrompt),
    isInstalled,
    isIOS,
    isAndroid,
    isChromeAndroid,
    isAndroidWebView,
    isAndroidCustomTab,
    isInIframe,
    openedInstallIntent,
    install,
  };
}
