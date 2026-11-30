import { useCallback, useEffect, useRef, useState } from 'react';
import api, { isMfaReverifyError } from '../../services/api.js';

/**
 * Loads the platform service catalog and keeps the reason it could not be
 * loaded. Callers used to collapse every failure into an empty list, which
 * hid the Services section outright when the admin's MFA window had lapsed
 * and they cancelled the re-verify prompt.
 *
 * status: 'loading' | 'ready' | 'reverify' | 'error'
 */
export function useServiceCatalog({ enabled = true } = {}) {
  const [services, setServices] = useState([]);
  const [status, setStatus] = useState('loading');
  const [error, setError] = useState('');
  const requestId = useRef(0);

  const reload = useCallback(async () => {
    const id = ++requestId.current;
    setStatus('loading');
    setError('');
    try {
      // A lapsed verification is handled by the api interceptor: it shows
      // the "Confirm it's you" prompt and replays this request.
      const { data } = await api.get('/api/platform/service-catalog');
      if (id !== requestId.current) return;
      setServices(Array.isArray(data?.services) ? data.services : []);
      setStatus('ready');
    } catch (err) {
      if (id !== requestId.current) return;
      setServices([]);
      if (isMfaReverifyError(err)) {
        setStatus('reverify');
      } else {
        setStatus('error');
        setError(err?.response?.data?.error || err?.message || '');
      }
    }
  }, []);

  useEffect(() => {
    if (!enabled) return undefined;
    reload();
    return () => {
      requestId.current += 1;
    };
  }, [enabled, reload]);

  return { services, status, error, reload };
}

/**
 * What to show in place of the service options while they are not
 * available. Renders nothing once the catalog has loaded.
 */
export function ServiceCatalogNotice({ status, error, onRetry, disabled = false }) {
  if (status === 'loading') {
    return <p className="muted" style={{ margin: 0, fontSize: '0.9rem' }} role="status">Loading services…</p>;
  }
  if (status === 'reverify') {
    return (
      <div role="alert" style={{ display: 'grid', gap: '0.5rem', justifyItems: 'start' }}>
        <p style={{ margin: 0, fontSize: '0.9rem' }}>
          Your verification has expired. Enter a code from your authenticator app to edit services.
        </p>
        <button type="button" className="btn btn-ghost" onClick={onRetry} disabled={disabled}>
          Enter code
        </button>
      </div>
    );
  }
  if (status === 'error') {
    return (
      <div role="alert" style={{ display: 'grid', gap: '0.5rem', justifyItems: 'start' }}>
        <p className="error" style={{ margin: 0 }}>
          Could not load services{error ? `: ${error}` : '.'}
        </p>
        <button type="button" className="btn btn-ghost" onClick={onRetry} disabled={disabled}>
          Try again
        </button>
      </div>
    );
  }
  return null;
}
