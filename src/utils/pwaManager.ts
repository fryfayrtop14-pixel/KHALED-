export type PWAUpdatePhase = 'idle' | 'checking' | 'up_to_date' | 'updating' | 'error';

export interface PWAUpdateState {
  phase: PWAUpdatePhase;
  message: string;
}

const DEFAULT_UP_TO_DATE_MSG = 'أنت تستخدم أحدث إصدار من TS STORE بالفعل.';

let initialized = false;
let swRegistration: ServiceWorkerRegistration | null = null;
let currentState: PWAUpdateState = {
  phase: 'idle',
  message: DEFAULT_UP_TO_DATE_MSG,
};

const listeners = new Set<(state: PWAUpdateState) => void>();

function setUpdateState(next: PWAUpdateState) {
  currentState = next;
  for (const listener of listeners) {
    listener(currentState);
  }
}

export function initPWA(): void {
  if (initialized || typeof window === 'undefined' || !('serviceWorker' in navigator)) {
    return;
  }
  initialized = true;

  const registerServiceWorker = async () => {
    try {
      // Unregister legacy dev-sw.js registrations if any exist from earlier builds
      const existingRegs = await navigator.serviceWorker.getRegistrations();
      for (const reg of existingRegs) {
        const scriptUrl = reg.active?.scriptURL || reg.installing?.scriptURL || reg.waiting?.scriptURL || '';
        if (scriptUrl.includes('dev-sw.js')) {
          await reg.unregister().catch(() => false);
        }
      }

      const registration = await navigator.serviceWorker.register('/sw.js', {scope: '/'});
      swRegistration = registration;

      registration.addEventListener('updatefound', () => {
        const installing = registration.installing;
        if (!installing) return;
        installing.addEventListener('statechange', () => {
          if (installing.state === 'installed' && navigator.serviceWorker.controller) {
            installing.postMessage({type: 'SKIP_WAITING'});
          }
        });
      });

      // If a waiting worker is already present, activate it cleanly
      if (registration.waiting) {
        registration.waiting.postMessage({type: 'SKIP_WAITING'});
      }
    } catch {
      // Ignore service worker registration errors in restricted iframe/WebView contexts
    }
  };

  void registerServiceWorker();
}

export function getPWAUpdateState(): PWAUpdateState {
  return currentState;
}

export function subscribePWAUpdateState(listener: (state: PWAUpdateState) => void): () => void {
  listeners.add(listener);
  listener(currentState);
  return () => {
    listeners.delete(listener);
  };
}

export async function checkForAppUpdate(): Promise<void> {
  if (typeof window === 'undefined' || !('serviceWorker' in navigator)) {
    setUpdateState({
      phase: 'up_to_date',
      message: DEFAULT_UP_TO_DATE_MSG,
    });
    return;
  }

  setUpdateState({
    phase: 'checking',
    message: 'جاري التحقق من وجود تحديث جديد...',
  });

  try {
    let reg = swRegistration;
    if (!reg) {
      reg =
        (await navigator.serviceWorker.getRegistration('/')) ??
        (await navigator.serviceWorker.getRegistration()) ??
        null;
      if (reg) {
        swRegistration = reg;
      }
    }

    if (!reg) {
      reg = await navigator.serviceWorker.register('/sw.js', {scope: '/'});
      swRegistration = reg;
      setUpdateState({
        phase: 'up_to_date',
        message: DEFAULT_UP_TO_DATE_MSG,
      });
      return;
    }

    if (reg.waiting) {
      setUpdateState({
        phase: 'updating',
        message: 'جاري تثبيت التحديث الجديد وإعادة التشغيل...',
      });
      reg.waiting.postMessage({type: 'SKIP_WAITING'});
      setTimeout(() => {
        window.location.reload();
      }, 500);
      return;
    }

    await reg.update();

    const foundNewWorker = await new Promise<boolean>((resolve) => {
      if (reg?.waiting || reg?.installing) {
        resolve(true);
        return;
      }
      let settled = false;
      const onFound = () => {
        if (settled) return;
        settled = true;
        reg?.removeEventListener('updatefound', onFound);
        resolve(true);
      };
      reg?.addEventListener('updatefound', onFound);
      setTimeout(() => {
        if (settled) return;
        settled = true;
        reg?.removeEventListener('updatefound', onFound);
        resolve(Boolean(reg?.waiting || reg?.installing));
      }, 900);
    });

    if (foundNewWorker) {
      setUpdateState({
        phase: 'updating',
        message: 'تم العثور على تحديث جديد — جاري التحديث...',
      });
      const worker = reg.waiting || reg.installing;
      if (worker) {
        if (worker.state === 'installed') {
          worker.postMessage({type: 'SKIP_WAITING'});
          setTimeout(() => window.location.reload(), 450);
          return;
        }
        worker.addEventListener('statechange', () => {
          if (worker.state === 'installed' || worker.state === 'activated') {
            worker.postMessage({type: 'SKIP_WAITING'});
            setTimeout(() => window.location.reload(), 400);
          }
        });
        return;
      }
    }

    setUpdateState({
      phase: 'up_to_date',
      message: DEFAULT_UP_TO_DATE_MSG,
    });
  } catch {
    setUpdateState({
      phase: 'error',
      message: 'تعذر التحقق من التحديثات الآن؛ تأكد من اتصال الإنترنت.',
    });
  }
}

export async function forceUpdateAndReload(): Promise<void> {
  if (typeof window === 'undefined') return;

  setUpdateState({
    phase: 'updating',
    message: 'جاري تحديث الموقع وتحميل أحدث نسخة...',
  });

  const withLimit = <T,>(promise: Promise<T>, ms = 1800): Promise<void> =>
    Promise.race([
      promise.then(
        () => undefined,
        () => undefined,
      ),
      new Promise<void>((resolve) => setTimeout(resolve, ms)),
    ]);

  try {
    if ('serviceWorker' in navigator) {
      const reg =
        swRegistration ??
        (await navigator.serviceWorker.getRegistration('/')) ??
        (await navigator.serviceWorker.getRegistration()) ??
        null;

      if (reg) {
        await withLimit(reg.update(), 1800);
        if (reg.waiting) {
          reg.waiting.postMessage({type: 'SKIP_WAITING'});
        }
        if (reg.installing) {
          reg.installing.postMessage({type: 'SKIP_WAITING'});
        }
      }
    }

    if ('caches' in window) {
      const keys = await window.caches.keys();
      await withLimit(Promise.all(keys.map((k) => window.caches.delete(k))), 1800);
    }
  } catch {
    // Still reload even if CacheStorage or SW APIs are restricted
  }

  window.location.reload();
}

