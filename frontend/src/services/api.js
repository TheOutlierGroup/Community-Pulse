import axios from 'axios';

const api = axios.create({
  baseURL: '',
});

const TOKEN_KEY = 'pulse_token';

export function setAuthToken(token) {
  if (token) {
    api.defaults.headers.common.Authorization = `Bearer ${token}`;
    sessionStorage.setItem(TOKEN_KEY, token);
  } else {
    delete api.defaults.headers.common.Authorization;
    sessionStorage.removeItem(TOKEN_KEY);
  }
}

export function loadStoredToken() {
  const t = sessionStorage.getItem(TOKEN_KEY);
  if (t) api.defaults.headers.common.Authorization = `Bearer ${t}`;
  return t;
}

// Sign-in is kept per tab (sessionStorage), so a link opened in a new tab
// (from an email, chat or bookmark) used to land on the sign-in page even
// with the app open in another tab. A new tab now asks the app's other open
// tabs for their sign-in over a same-origin BroadcastChannel. Nothing is
// written to localStorage: once every tab is closed, the sign-in is gone.
// Tabs in a support-impersonation session never answer.
const TAB_CHANNEL = 'pulse-auth-tabs';

function openTabChannel() {
  try {
    return typeof BroadcastChannel === 'function' ? new BroadcastChannel(TAB_CHANNEL) : null;
  } catch {
    return null;
  }
}

export function answerTokenRequestsFromOtherTabs() {
  const channel = openTabChannel();
  if (!channel) return () => {};
  channel.onmessage = (event) => {
    if (event?.data?.type !== 'token-request') return;
    if (sessionStorage.getItem('pulse_support_impersonation') === '1') return;
    const token = sessionStorage.getItem(TOKEN_KEY);
    if (token) channel.postMessage({ type: 'token-reply', id: event.data.id, token });
  };
  return () => channel.close();
}

export function requestTokenFromOtherTabs(timeoutMs = 400) {
  const channel = openTabChannel();
  if (!channel) return Promise.resolve(null);
  const id = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  return new Promise((resolve) => {
    const finish = (token) => {
      clearTimeout(timer);
      channel.close();
      resolve(token || null);
    };
    const timer = setTimeout(() => finish(null), timeoutMs);
    channel.onmessage = (event) => {
      if (event?.data?.type === 'token-reply' && event.data.id === id && event.data.token) finish(event.data.token);
    };
    channel.postMessage({ type: 'token-request', id });
  });
}

// Step-up re-verification. Protected admin actions only accept a
// multi-factor verification made within the server's re-verify window; once
// it lapses they answer 403 with `mfaReverifyRequired`. The app registers a
// prompt here (see MfaReverifyProvider), and this interceptor collects a
// fresh code, exchanges it for a new token and replays the original request
// so the user does not lose the action they were part-way through.
let reverifyPrompt = null;
let inFlightReverify = null;

export function setMfaReverifyPrompt(prompt) {
  reverifyPrompt = prompt;
}

/**
 * True when a request failed only because the admin's multi-factor
 * verification has lapsed. By the time a caller sees this the prompt has
 * already been offered and was cancelled or failed, so the screen should
 * say how to continue rather than treat it as "no data".
 */
export function isMfaReverifyError(error) {
  return Boolean(error?.response?.status === 403 && error.response.data?.mfaReverifyRequired);
}

function needsReverify(error) {
  return isMfaReverifyError(error) && !error.config?.__mfaReverifyRetry;
}

/** One dialog even when several requests lapse together. */
async function runReverify() {
  if (!inFlightReverify) {
    inFlightReverify = (async () => {
      let message = '';
      // A mistyped code re-prompts rather than dropping the action the
      // user was part-way through.
      for (;;) {
        const code = await reverifyPrompt({ error: message });
        if (!code) return false;
        try {
          const { data } = await api.post(
            '/api/auth/mfa/reverify',
            { code },
            { __mfaReverifyRetry: true }
          );
          if (!data?.token) return false;
          setAuthToken(data.token);
          return true;
        } catch (err) {
          if (err?.response?.status !== 401) return false;
          message = err.response.data?.error || 'Invalid code. Try again.';
        }
      }
    })().finally(() => { inFlightReverify = null; });
  }
  return inFlightReverify;
}

api.interceptors.response.use(
  (response) => response,
  async (error) => {
    if (!reverifyPrompt || !needsReverify(error)) return Promise.reject(error);
    let verified = false;
    try {
      verified = await runReverify();
    } catch {
      verified = false;
    }
    if (!verified) return Promise.reject(error);
    // axios copied the now-stale Authorization into config at send time —
    // drop it so the replay picks up the token the re-verify just minted.
    const retryConfig = { ...error.config, __mfaReverifyRetry: true };
    if (retryConfig.headers) delete retryConfig.headers.Authorization;
    return api(retryConfig);
  }
);

export default api;
