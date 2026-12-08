/**
 * SplitShare Real-Time API & Authenticated WebSocket Client
 */

export function getBackendBaseUrl(): string {
  // 1. Check if user configured a custom backend in localStorage
  const savedUrl = localStorage.getItem('SPLITSHARE_SERVER_URL');
  if (savedUrl) {
    return savedUrl.replace(/\/$/, '');
  }

  // 2. Read from Vite environment variable (production / staging)
  const envUrl = import.meta.env.VITE_API_BASE_URL;
  if (envUrl) {
    return envUrl.replace(/\/$/, '');
  }

  // 3. Web version running in browser uses relative path with Vite proxy
  return '';
}

export function setBackendBaseUrl(url: string) {
  if (!url) {
    localStorage.removeItem('SPLITSHARE_SERVER_URL');
  } else {
    localStorage.setItem('SPLITSHARE_SERVER_URL', url.trim().replace(/\/$/, ''));
  }
}

export function getStoredToken(): string | null {
  try {
    return localStorage.getItem('splitshare_auth_jwt_token');
  } catch {
    return null;
  }
}

export function setStoredToken(token: string | null) {
  try {
    if (token) {
      localStorage.setItem('splitshare_auth_jwt_token', token);
    } else {
      localStorage.removeItem('splitshare_auth_jwt_token');
    }
  } catch (e) {
    console.error('Failed to set auth token', e);
  }
}

export function formatFriendlyApiError(err: any): string {
  if (!err) return 'Service is temporarily unavailable. Please try again.';
  const str = typeof err === 'string' ? err : err.message || '';
  if (/fetch|network|offline|econnrefused|load failed|networkerror/i.test(str)) {
    return 'Service is temporarily unreachable. Please check your internet connection or try again shortly.';
  }
  if (/timeout|timed out|abort/i.test(str) || err?.name === 'AbortError') {
    return 'Connection timed out. Server is taking a moment to wake up, please try again.';
  }
  if (/json|syntaxerror/i.test(str)) {
    return 'Service is temporarily updating. Please refresh in a moment.';
  }
  if (/MongoError|CastError|ValidationError|TypeError|ReferenceError/i.test(str)) {
    return 'A temporary service hiccup occurred. Please try again.';
  }
  return str || 'Service is temporarily unavailable. Please try again.';
}

async function apiFetch(endpoint: string, options: RequestInit = {}) {
  const base = getBackendBaseUrl();
  const url = base ? `${base}${endpoint}` : endpoint;

  const token = getStoredToken();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(options.headers as Record<string, string>),
  };

  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 20000);

  try {
    const res = await fetch(url, {
      ...options,
      headers,
      signal: options.signal ?? controller.signal,
    });
    const isAuthEndpoint =
      endpoint.startsWith('/api/auth/signin') ||
      endpoint.startsWith('/api/auth/signup') ||
      endpoint.startsWith('/api/auth/federated');

    if (res.status === 401) {
      let serverError = 'Your session has expired. Please sign in again.';
      try {
        const contentType = res.headers.get('content-type');
        if (contentType && contentType.includes('application/json')) {
          const errBody = await res.json();
          if (errBody?.error) {
            serverError = formatFriendlyApiError(errBody.error);
          }
        }
      } catch {}

      if (!isAuthEndpoint) {
        setStoredToken(null);
        try {
          localStorage.removeItem('splitshare_auth_account_v5');
          window.dispatchEvent(new CustomEvent('splitshare:unauthorized'));
        } catch {}
      }
      return { success: false, status: 401, error: serverError };
    }

    if (res.status === 502 || res.status === 503 || res.status === 504) {
      return {
        success: false,
        status: res.status,
        error: 'Service is temporarily waking up or updating. Please try again in a few moments.',
      };
    }

    if (res.status >= 500) {
      return {
        success: false,
        status: res.status,
        error: 'Service is temporarily unavailable. Please try again shortly.',
      };
    }

    const contentType = res.headers.get('content-type');
    if (contentType && contentType.includes('application/json')) {
      const data = await res.json();
      if (data && typeof data === 'object') {
        if (data.status === undefined) {
          data.status = res.status;
        }
        if (!data.success && data.error) {
          data.error = formatFriendlyApiError(data.error);
        }
      }
      return data;
    }
    return { success: res.ok, status: res.status };
  } catch (err: any) {
    return {
      success: false,
      offline: err?.name === 'AbortError' ? false : true,
      error: formatFriendlyApiError(err),
    };
  } finally {
    clearTimeout(timeoutId);
  }
}

export async function fetchState() {
  const token = getStoredToken();
  if (!token) {
    return { success: false, unauthenticated: true, data: null };
  }
  return apiFetch('/api/state');
}

export async function apiFederatedAuth(account: any, idToken?: string) {
  return apiFetch('/api/auth/federated', {
    method: 'POST',
    body: JSON.stringify({ account, idToken: idToken || account?.idToken }),
  });
}

export async function apiSignUp(data: any) {
  return apiFetch('/api/auth/signup', {
    method: 'POST',
    body: JSON.stringify(data),
  });
}

export async function apiSignIn(identifier: string, password: string) {
  return apiFetch('/api/auth/signin', {
    method: 'POST',
    body: JSON.stringify({ identifier, password }),
  });
}

export async function apiUpdateAccount(userId: string, updates: any) {
  return apiFetch('/api/auth/update', {
    method: 'POST',
    body: JSON.stringify({ userId, updates }),
  });
}

export async function apiDeleteAccount() {
  return apiFetch('/api/auth/account', {
    method: 'DELETE',
  });
}

export async function apiCreateGroup(data: any) {
  return apiFetch('/api/groups', {
    method: 'POST',
    body: JSON.stringify(data),
  });
}

export async function apiDeleteGroup(groupId: string, userId: string) {
  return apiFetch(`/api/groups/${groupId}`, {
    method: 'DELETE',
    body: JSON.stringify({ userId }),
  });
}

export async function apiLeaveGroup(groupId: string, userId: string) {
  return apiFetch(`/api/groups/${groupId}/leave`, {
    method: 'POST',
    body: JSON.stringify({ userId }),
  });
}

export async function apiInviteEmail(groupId: string, email: string) {
  return apiFetch(`/api/groups/${groupId}/invite`, {
    method: 'POST',
    body: JSON.stringify({ email }),
  });
}

export async function apiAcceptInvite(inviteId: string) {
  return apiFetch(`/api/invites/${inviteId}/accept`, {
    method: 'POST',
  });
}

export async function apiDeclineInvite(inviteId: string) {
  return apiFetch(`/api/invites/${inviteId}/decline`, {
    method: 'POST',
  });
}

export async function apiAddExpense(expenseData: any) {
  return apiFetch('/api/expenses', {
    method: 'POST',
    body: JSON.stringify(expenseData),
  });
}

export async function apiUpdateExpense(expenseId: string, expenseData: any) {
  return apiFetch(`/api/expenses/${expenseId}`, {
    method: 'PATCH',
    body: JSON.stringify(expenseData),
  });
}

export async function apiDeleteExpense(expenseId: string) {
  return apiFetch(`/api/expenses/${expenseId}`, {
    method: 'DELETE',
  });
}

export async function apiRespondApproval(expenseId: string, status: string, queryNote?: string) {
  return apiFetch(`/api/expenses/${expenseId}/respond`, {
    method: 'POST',
    body: JSON.stringify({ status, queryNote }),
  });
}

export async function apiSendReminder(expenseId: string, memberId: string, senderName: string) {
  return apiFetch(`/api/expenses/${expenseId}/remind`, {
    method: 'POST',
    body: JSON.stringify({ memberId, senderName }),
  });
}

export async function apiRecordSettlement(settlementData: any) {
  return apiFetch('/api/settlements', {
    method: 'POST',
    body: JSON.stringify(settlementData),
  });
}

export async function apiAddKittyContribution(data: any) {
  return apiFetch('/api/kitty/contribute', {
    method: 'POST',
    body: JSON.stringify(data),
  });
}

export async function apiAddKittyExpense(data: any) {
  return apiFetch('/api/kitty/expense', {
    method: 'POST',
    body: JSON.stringify(data),
  });
}

export async function apiGetGroupMessages(groupId: string) {
  return apiFetch(`/api/groups/${groupId}/messages`);
}

export async function apiSendGroupMessage(groupId: string, data: { text: string; mediaUrl?: string }) {
  return apiFetch(`/api/groups/${groupId}/messages`, {
    method: 'POST',
    body: JSON.stringify(data),
  });
}

/**
 * Connect to WebSocket with JWT auth & exponential backoff
 */
export function connectWebSocket(onStateUpdate: (data: any) => void) {
  const backendBase = getBackendBaseUrl();
  const token = getStoredToken();
  if (!token) return () => {};

  let wsUrl = '';
  if (backendBase) {
    const wsBase = backendBase.replace(/^http/, 'ws');
    wsUrl = `${wsBase}/ws`;
  } else {
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    wsUrl = `${protocol}//${window.location.host}/ws`;
  }

  let ws: WebSocket | null = null;
  let reconnectTimer: any = null;
  let reconnectAttempts = 0;
  const maxDelay = 30000;

  function connect() {
    if (document.hidden) return; // Battery saver: pause connection when app is in background

    try {
      ws = new WebSocket(wsUrl);

      ws.onopen = () => {
        reconnectAttempts = 0;
        const activeToken = getStoredToken();
        if (!activeToken) {
          ws?.close(4001, 'Token required');
          return;
        }
        ws?.send(JSON.stringify({ type: 'AUTH', token: activeToken }));
      };

      ws.onmessage = (event) => {
        try {
          const message = JSON.parse(event.data);
          if (message.type === 'INIT_STATE' || message.type === 'STATE_UPDATED') {
            onStateUpdate(message.payload);
          }
        } catch (e) {
          console.error('Error parsing WS message:', e);
        }
      };

      ws.onclose = (event) => {
        if (event.code !== 4001) { // Do not reconnect if unauthorized
          reconnectAttempts++;
          // Progressive backoff to prevent console flooding if backend is offline
          const delay = reconnectAttempts > 6
            ? 30000
            : Math.min(20000, 3000 * Math.pow(1.5, reconnectAttempts - 1));
          reconnectTimer = setTimeout(connect, delay);
        }
      };

      ws.onerror = () => {
        try {
          ws?.close();
        } catch {}
      };
    } catch {
      reconnectAttempts++;
      const delay = reconnectAttempts > 6 ? 30000 : 5000;
      reconnectTimer = setTimeout(connect, delay);
    }
  }

  connect();

  const handleVisibilityChange = () => {
    if (!document.hidden && (!ws || ws.readyState === WebSocket.CLOSED)) {
      connect();
    }
  };

  const handleOnline = () => {
    reconnectAttempts = 0;
    if (!ws || ws.readyState === WebSocket.CLOSED) {
      connect();
    }
  };

  document.addEventListener('visibilitychange', handleVisibilityChange);
  window.addEventListener('online', handleOnline);

  return () => {
    document.removeEventListener('visibilitychange', handleVisibilityChange);
    window.removeEventListener('online', handleOnline);
    if (reconnectTimer) clearTimeout(reconnectTimer);
    ws?.close();
  };
}
