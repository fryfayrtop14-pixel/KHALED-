export interface SafeApiJsonResult<T = Record<string, unknown>> {
  ok: boolean;
  status: number;
  authExpired: boolean;
  nonJsonProxy: boolean;
  data: T;
  error?: string;
}

export async function safeApiJson<T extends object = Record<string, unknown>>(
  url: string,
  buildInit: (token: string | null) => RequestInit,
  options: {
    authToken?: string | null;
    getFreshToken?: (forceRefresh?: boolean) => Promise<string | null>;
    timeoutMs?: number;
  } = {},
): Promise<SafeApiJsonResult<T>> {
  const {authToken = null, getFreshToken, timeoutMs} = options;

  const resolveEffectiveAuth = async (forceRefresh = false): Promise<string | null> => {
    return (await getFreshToken?.(forceRefresh)) ?? authToken;
  };

  const execRequest = async (tok: string | null): Promise<Response> => {
    const baseInit = buildInit(tok);
    const headers = new Headers(baseInit.headers || {});
    if (tok && !headers.has('Authorization')) {
      headers.set('Authorization', `Bearer ${tok}`);
    }
    if (!headers.has('X-Requested-With')) {
      headers.set('X-Requested-With', 'TS-Studio');
    }
    const signal =
      baseInit.signal ||
      (typeof timeoutMs === 'number' && typeof AbortSignal !== 'undefined' && 'timeout' in AbortSignal
        ? AbortSignal.timeout(timeoutMs)
        : undefined);
    return fetch(url, {
      ...baseInit,
      headers,
      signal,
      credentials: 'same-origin',
      cache: 'no-store',
    });
  };

  let token = await resolveEffectiveAuth(false);
  let resp = await execRequest(token);

  // Auto-refresh Firebase or guest session token once on 401
  if (resp.status === 401) {
    const refreshed = await resolveEffectiveAuth(true);
    if (refreshed) {
      token = refreshed;
      resp = await execRequest(token);
    }
  }

  if (resp.status === 401) {
    return {
      ok: false,
      status: 401,
      authExpired: true,
      nonJsonProxy: false,
      data: {} as T,
      error: 'انتهت جلسة الاتصال؛ يرجى تحديث الصفحة للمتابعة.',
    };
  }

  let rawText = await resp.text();
  let contentType = (resp.headers.get('content-type') || '').toLowerCase();
  let looksHtml =
    resp.redirected ||
    (!contentType.includes('application/json') && rawText.trimStart().startsWith('<'));

  // Cloud Run preview proxy may return a cookie-check HTML interstitial after idle tabs; re-warm and retry
  if (looksHtml) {
    await fetch('/api/health', {
      method: 'GET',
      credentials: 'same-origin',
      cache: 'no-store',
    }).catch(() => undefined);
    await new Promise((r) => setTimeout(r, 250));

    token = (await resolveEffectiveAuth(false)) ?? token;
    resp = await execRequest(token);
    if (resp.status === 401) {
      return {
        ok: false,
        status: 401,
        authExpired: true,
        nonJsonProxy: false,
        data: {} as T,
        error: 'انتهت جلسة الاتصال؛ يرجى تحديث الصفحة للمتابعة.',
      };
    }
    rawText = await resp.text();
    contentType = (resp.headers.get('content-type') || '').toLowerCase();
    looksHtml =
      resp.redirected ||
      (!contentType.includes('application/json') && rawText.trimStart().startsWith('<'));
  }

  if (looksHtml) {
    return {
      ok: false,
      status: resp.status,
      authExpired: false,
      nonJsonProxy: true,
      data: {} as T,
      error: 'انقطع الاتصال المؤقت بالخادم؛ اضغط «تحديث الصفحة» ثم أعد المحاولة.',
    };
  }

  let parsed = {} as T;
  if (rawText.trim()) {
    try {
      parsed = JSON.parse(rawText) as T;
    } catch {
      return {
        ok: false,
        status: resp.status,
        authExpired: false,
        nonJsonProxy: true,
        data: {} as T,
        error: 'استجاب الخادم بصيغة غير متوقعة؛ حاول تحديث الصفحة ثم أعد المحاولة.',
      };
    }
  }

  const serverError =
    typeof (parsed as {error?: unknown}).error === 'string'
      ? String((parsed as {error?: unknown}).error)
      : undefined;

  return {
    ok: resp.ok,
    status: resp.status,
    authExpired: false,
    nonJsonProxy: false,
    data: parsed,
    error: resp.ok ? undefined : serverError,
  };
}

export interface SafeApiBlobResult {
  ok: boolean;
  status: number;
  authExpired: boolean;
  nonJsonProxy: boolean;
  blob: Blob | null;
  error?: string;
}

export async function safeApiBlob(
  url: string,
  buildInit: (token: string | null) => RequestInit,
  options: {
    authToken?: string | null;
    getFreshToken?: (forceRefresh?: boolean) => Promise<string | null>;
  } = {},
): Promise<SafeApiBlobResult> {
  const {authToken = null, getFreshToken} = options;

  const resolveEffectiveAuth = async (forceRefresh = false): Promise<string | null> => {
    return (await getFreshToken?.(forceRefresh)) ?? authToken;
  };

  const execRequest = async (tok: string | null): Promise<Response> => {
    const baseInit = buildInit(tok);
    const headers = new Headers(baseInit.headers || {});
    if (tok && !headers.has('Authorization')) {
      headers.set('Authorization', `Bearer ${tok}`);
    }
    if (!headers.has('X-Requested-With')) {
      headers.set('X-Requested-With', 'TS-Studio');
    }
    return fetch(url, {
      ...baseInit,
      headers,
      credentials: 'same-origin',
      cache: 'no-store',
    });
  };

  let token = await resolveEffectiveAuth(false);
  let resp = await execRequest(token);

  if (resp.status === 401) {
    const refreshed = await resolveEffectiveAuth(true);
    if (refreshed) {
      token = refreshed;
      resp = await execRequest(token);
    }
  }

  if (resp.status === 401) {
    return {
      ok: false,
      status: 401,
      authExpired: true,
      nonJsonProxy: false,
      blob: null,
      error: 'انتهت جلسة الاتصال؛ يرجى تحديث الصفحة للمتابعة.',
    };
  }

  let contentType = (resp.headers.get('content-type') || '').toLowerCase();
  if (resp.redirected || contentType.includes('text/html')) {
    await fetch('/api/health', {
      method: 'GET',
      credentials: 'same-origin',
      cache: 'no-store',
    }).catch(() => undefined);
    await new Promise((r) => setTimeout(r, 250));
    token = (await resolveEffectiveAuth(false)) ?? token;
    resp = await execRequest(token);
    if (resp.status === 401) {
      return {
        ok: false,
        status: 401,
        authExpired: true,
        nonJsonProxy: false,
        blob: null,
        error: 'انتهت جلسة الاتصال؛ يرجى تحديث الصفحة للمتابعة.',
      };
    }
    contentType = (resp.headers.get('content-type') || '').toLowerCase();
  }

  if (resp.redirected || contentType.includes('text/html')) {
    return {
      ok: false,
      status: resp.status,
      authExpired: false,
      nonJsonProxy: true,
      blob: null,
      error: 'انقطع الاتصال المؤقت بالخادم؛ اضغط «تحديث الصفحة» ثم أعد المحاولة.',
    };
  }

  if (!resp.ok) {
    let errText: string | undefined;
    if (contentType.includes('application/json')) {
      const parsed = (await resp.json().catch(() => ({}))) as {error?: unknown};
      if (typeof parsed.error === 'string') {
        errText = parsed.error;
      }
    }
    return {
      ok: false,
      status: resp.status,
      authExpired: false,
      nonJsonProxy: false,
      blob: null,
      error: errText,
    };
  }

  const blob = await resp.blob();
  return {
    ok: true,
    status: resp.status,
    authExpired: false,
    nonJsonProxy: false,
    blob,
  };
}
