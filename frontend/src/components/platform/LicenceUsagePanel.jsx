import { useEffect, useState } from 'react';
import api from '../../services/api.js';

// Practitioner licence usage: the pooled limits (admin users, assessments,
// respondents) shared across every client, with a per-client breakdown.
// `endpoint` is '/api/platform/licence-usage' for a Practitioner viewing
// its own licence, or '/api/platform/organizations/:id/licence-usage' for
// an Outlier admin viewing a Practitioner.

function formatDate(value) {
  if (!value) return null;
  const dt = new Date(value);
  if (Number.isNaN(dt.getTime())) return null;
  return dt.toLocaleDateString('en-AU', { day: 'numeric', month: 'short', year: 'numeric' });
}

function UsageMeter({ label, used, limit }) {
  const hasLimit = limit != null && limit > 0;
  const pct = hasLimit ? Math.min(100, Math.round((used / limit) * 100)) : 0;
  const colour = !hasLimit
    ? '#94a3b8'
    : used >= limit
      ? '#dc2626'
      : pct >= 80
        ? '#d97706'
        : '#16a34a';
  return (
    <div style={{ minWidth: 0 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: '0.5rem', fontSize: '0.875rem' }}>
        <strong>{label}</strong>
        <span className="muted">
          {hasLimit ? `${used} of ${limit}` : `${used} (no limit)`}
        </span>
      </div>
      <div
        role="meter"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={hasLimit ? limit : undefined}
        aria-valuenow={used}
        style={{ height: 8, borderRadius: 4, background: 'rgba(0,0,0,0.06)', overflow: 'hidden', marginTop: '0.35rem' }}
      >
        <div style={{ width: hasLimit ? `${pct}%` : '100%', height: '100%', background: colour }} />
      </div>
      {hasLimit && used >= limit && (
        <p className="error" style={{ margin: '0.35rem 0 0', fontSize: '0.8125rem' }}>
          Limit reached. Contact Outlier to raise it.
        </p>
      )}
    </div>
  );
}

export default function LicenceUsagePanel({ endpoint, title = 'Licence usage' }) {
  const [usage, setUsage] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError('');
    api
      .get(endpoint)
      .then(({ data }) => {
        if (!cancelled) setUsage(data?.usage || null);
      })
      .catch((err) => {
        if (!cancelled) setError(err.response?.data?.error || 'Could not load licence usage.');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [endpoint]);

  const since = formatDate(usage?.periodStart);

  return (
    <div className="card platform-client-dashboard__card" style={{ marginBottom: '1.5rem' }}>
      <h2 className="platform-client-dashboard__h2" style={{ marginTop: 0 }}>{title}</h2>
      <p className="muted" style={{ marginTop: '-0.25rem' }}>
        Your licence limits are shared across all of your clients.
        {since ? ` Counted from the contract start (${since}).` : ''}
      </p>
      {loading && <p className="muted">Loading…</p>}
      {error && <p className="error">{error}</p>}
      {usage && !loading && (
        <>
          <div
            style={{
              display: 'grid',
              gap: '1rem',
              gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))',
              marginBottom: '1.25rem',
            }}
          >
            <UsageMeter label="Admin users" used={usage.totals.admins} limit={usage.limits.adminUserLimit} />
            <UsageMeter label="Assessments" used={usage.totals.assessments} limit={usage.limits.assessmentsIncluded} />
            <UsageMeter label="Respondents" used={usage.totals.respondents} limit={usage.limits.respondentPool} />
          </div>
          <div style={{ overflowX: 'auto' }}>
            <table className="data-table" style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.875rem' }}>
              <thead>
                <tr>
                  <th style={{ textAlign: 'left', padding: '0.4rem 0.5rem' }}>Client</th>
                  <th style={{ textAlign: 'right', padding: '0.4rem 0.5rem' }}>Admin users</th>
                  <th style={{ textAlign: 'right', padding: '0.4rem 0.5rem' }}>Assessments</th>
                  <th style={{ textAlign: 'right', padding: '0.4rem 0.5rem' }}>Respondents</th>
                </tr>
              </thead>
              <tbody>
                <tr style={{ borderTop: '1px solid var(--border)' }}>
                  <td style={{ padding: '0.4rem 0.5rem' }}>
                    {usage.organizationName} <span className="muted">(your organisation)</span>
                  </td>
                  <td style={{ textAlign: 'right', padding: '0.4rem 0.5rem' }}>{usage.totals.practitionerAdmins}</td>
                  <td style={{ textAlign: 'right', padding: '0.4rem 0.5rem' }} className="muted">–</td>
                  <td style={{ textAlign: 'right', padding: '0.4rem 0.5rem' }} className="muted">–</td>
                </tr>
                {usage.clients.map((c) => (
                  <tr key={c.organizationId} style={{ borderTop: '1px solid var(--border)' }}>
                    <td style={{ padding: '0.4rem 0.5rem' }}>{c.name}</td>
                    <td style={{ textAlign: 'right', padding: '0.4rem 0.5rem' }}>{c.admins}</td>
                    <td style={{ textAlign: 'right', padding: '0.4rem 0.5rem' }}>{c.assessments}</td>
                    <td style={{ textAlign: 'right', padding: '0.4rem 0.5rem' }}>{c.respondents}</td>
                  </tr>
                ))}
                {usage.clients.length === 0 && (
                  <tr style={{ borderTop: '1px solid var(--border)' }}>
                    <td colSpan={4} className="muted" style={{ padding: '0.6rem 0.5rem' }}>
                      No clients yet.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}
