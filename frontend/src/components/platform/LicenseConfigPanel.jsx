import { useEffect, useMemo, useState } from 'react';
import api from '../../services/api.js';
import { useToast } from '../shared/ToastProvider.jsx';

function defaultReconciliationMonth() {
  const now = new Date();
  const prevMonth = now.getUTCMonth() === 0 ? 12 : now.getUTCMonth();
  const prevYear = now.getUTCMonth() === 0 ? now.getUTCFullYear() - 1 : now.getUTCFullYear();
  return `${prevYear}-${String(prevMonth).padStart(2, '0')}`;
}

const LICENSE_TIER_OPTIONS = [
  { id: 'practitioner', label: 'Practitioner' },
  { id: 'enterprise', label: 'Enterprise' },
  { id: 'guided', label: 'Guided' },
];

// Retired Enterprise sizes, folded into 'enterprise' by migration 090.
const LEGACY_ENTERPRISE_TIERS = ['enterprise_mid', 'enterprise_large', 'enterprise_unlimited'];

// A standalone client org holds a Guided or Enterprise licence;
// Practitioner is the licensee (reseller) tier and the backend refuses it
// for clients.
const CLIENT_TIER_OPTIONS = LICENSE_TIER_OPTIONS.filter((opt) => opt.id !== 'practitioner');

// Mirrors TIER_DEFAULTS in backend/src/models/LicenseConfig.js, used to
// prefill the caps when a licence is being set up for the first time.
// They are defaults only; any cap can be raised per licence.
const TIER_DEFAULTS = {
  // Practitioner limits are pooled across all its clients; respondents are
  // a total (respondentPool), not a per-assessment cap.
  practitioner: { adminUserLimit: 50, assessmentsIncluded: 64, respondentCap: null, respondentPool: 2000 },
  enterprise: { adminUserLimit: 10, assessmentsIncluded: 12, respondentCap: 250, respondentPool: null },
  guided: { adminUserLimit: 10, assessmentsIncluded: 12, respondentCap: 250, respondentPool: null },
};

const LICENSE_STATUS_OPTIONS = [
  { id: 'active', label: 'Active' },
  { id: 'suspended', label: 'Suspended' },
  { id: 'expired', label: 'Expired' },
];

export default function LicenseConfigPanel({
  orgId,
  licenseConfig,
  onSaved,
  isPractitioner = true,
  selfServiceView = false,
}) {
  const { showToast } = useToast();
  const tierOptions = isPractitioner ? LICENSE_TIER_OPTIONS : CLIENT_TIER_OPTIONS;
  // '' = no tier chosen yet. A client org never falls back to Practitioner:
  // until an admin picks an Enterprise size, the select stays empty and
  // saving is blocked.
  const [tier, setTier] = useState(isPractitioner ? 'practitioner' : '');
  const noLicenceYet = !licenseConfig;
  const needsTierChoice = !isPractitioner && !tier;
  const [status, setStatus] = useState('active');
  const [adminUserLimit, setAdminUserLimit] = useState('5');
  const [assessmentsIncluded, setAssessmentsIncluded] = useState('0');
  const [assessmentsConsumed, setAssessmentsConsumed] = useState('0');
  const [respondentCap, setRespondentCap] = useState('');
  const [respondentPool, setRespondentPool] = useState('');
  const [benchmarkAccess, setBenchmarkAccess] = useState(false);
  const [onboardingFeePaid, setOnboardingFeePaid] = useState(false);
  const [notes, setNotes] = useState('');
  const [brandDisplayName, setBrandDisplayName] = useState('');
  const [brandPrimaryColor, setBrandPrimaryColor] = useState('');
  const [brandUseForDownstream, setBrandUseForDownstream] = useState(true);
  const [expirySubject, setExpirySubject] = useState('');
  const [expiryIntro, setExpiryIntro] = useState('');
  const [supportEmail, setSupportEmail] = useState('');
  const [supportUrl, setSupportUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [reconciliationMonth, setReconciliationMonth] = useState(defaultReconciliationMonth());
  const [reconciliationBusy, setReconciliationBusy] = useState(false);

  const includedNum = Number.parseInt(assessmentsIncluded, 10) || 0;
  const consumedNum = Number.parseInt(assessmentsConsumed, 10) || 0;
  const isUnlimited = includedNum === 0;
  const usagePct = isUnlimited
    ? 0
    : Math.min(100, Math.round((consumedNum / includedNum) * 100));
  const overQuota = !isUnlimited && consumedNum >= includedNum;
  const usageBarColor = overQuota
    ? '#dc2626'
    : usagePct >= 80
      ? '#d97706'
      : '#16a34a';
  const remainingLabel = useMemo(() => {
    if (isUnlimited) return 'Unlimited assessments';
    const remaining = Math.max(includedNum - consumedNum, 0);
    return `${remaining} of ${includedNum} assessments remaining (${consumedNum} consumed)`;
  }, [isUnlimited, includedNum, consumedNum]);

  useEffect(() => {
    // A <select> whose bound value doesn't match any <option> silently
    // renders showing the first option ("Practitioner") without that ever
    // being reflected back into state — normalize defensively so the
    // displayed tier always matches a real, known value.
    const rawTier = licenseConfig?.licenseTier;
    const incomingTier = LEGACY_ENTERPRISE_TIERS.includes(rawTier) ? 'enterprise' : rawTier;
    const options = isPractitioner ? LICENSE_TIER_OPTIONS : CLIENT_TIER_OPTIONS;
    if (options.some((opt) => opt.id === incomingTier)) setTier(incomingTier);
    else setTier(isPractitioner ? 'practitioner' : '');
    setStatus(licenseConfig?.status || 'active');
    setAdminUserLimit(String(licenseConfig?.adminUserLimit ?? 5));
    setAssessmentsIncluded(String(licenseConfig?.assessmentsIncluded ?? 0));
    setAssessmentsConsumed(String(licenseConfig?.assessmentsConsumed ?? 0));
    setRespondentCap(
      licenseConfig?.respondentCapPerAssessment == null
        ? ''
        : String(licenseConfig.respondentCapPerAssessment)
    );
    setRespondentPool(licenseConfig?.respondentPool == null ? '' : String(licenseConfig.respondentPool));
    setBenchmarkAccess(Boolean(licenseConfig?.benchmarkAccess));
    setOnboardingFeePaid(Boolean(licenseConfig?.onboardingFeePaid));
    setNotes(licenseConfig?.notes || '');
    setBrandDisplayName(licenseConfig?.brandDisplayName || '');
    setBrandPrimaryColor(licenseConfig?.brandPrimaryColor || '');
    setBrandUseForDownstream(licenseConfig?.brandUseForDownstream !== false);
    const overrides = licenseConfig?.emailTemplateOverrides || {};
    setExpirySubject(overrides?.expiryWarning?.subject || '');
    setExpiryIntro(overrides?.expiryWarning?.intro || '');
    setSupportEmail(licenseConfig?.supportEmail || '');
    setSupportUrl(licenseConfig?.supportUrl || '');
  }, [licenseConfig, isPractitioner]);

  function changeTier(nextTier) {
    setTier(nextTier);
    // First-time set-up: prefill the caps from the chosen tier so saving
    // doesn't overwrite the tier's defaults with the panel's blank values.
    if (noLicenceYet && TIER_DEFAULTS[nextTier]) {
      const d = TIER_DEFAULTS[nextTier];
      setAdminUserLimit(String(d.adminUserLimit));
      setAssessmentsIncluded(String(d.assessmentsIncluded));
      setRespondentCap(d.respondentCap == null ? '' : String(d.respondentCap));
      setRespondentPool(d.respondentPool == null ? '' : String(d.respondentPool));
    }
  }

  async function save(e) {
    e.preventDefault();
    if (needsTierChoice) {
      setError('Choose a Guided or Enterprise licence before saving.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const payload = {
        // Licence type is fixed once the licence exists; only sent on setup.
        ...(noLicenceYet ? { licenseTier: tier } : {}),
        status,
        adminUserLimit: Number.parseInt(adminUserLimit, 10),
        assessmentsIncluded: Number.parseInt(assessmentsIncluded, 10),
        assessmentsConsumed: Number.parseInt(assessmentsConsumed, 10),
        ...(isPractitioner
          ? { respondentPool: respondentPool === '' ? null : Number.parseInt(respondentPool, 10) }
          : { respondentCapPerAssessment: respondentCap === '' ? null : Number.parseInt(respondentCap, 10) }),
        benchmarkAccess,
        onboardingFeePaid,
        notes,
        brandDisplayName: brandDisplayName.trim() || null,
        brandPrimaryColor: brandPrimaryColor.trim() || null,
        brandUseForDownstream,
        emailTemplateOverrides: {
          ...(licenseConfig?.emailTemplateOverrides || {}),
          expiryWarning: (() => {
            const subject = expirySubject.trim();
            const intro = expiryIntro.trim();
            const next = {};
            if (subject) next.subject = subject;
            if (intro) next.intro = intro;
            return next;
          })(),
        },
        supportEmail: supportEmail.trim() || null,
        supportUrl: supportUrl.trim() || null,
      };
      await api.patch(`/api/platform/organizations/${orgId}/licence-config`, payload);
      showToast('Licence saved.', { variant: 'success' });
      if (typeof onSaved === 'function') await onSaved();
    } catch (err) {
      setError(err.response?.data?.error || 'Could not save licence.');
    } finally {
      setBusy(false);
    }
  }

  if (selfServiceView) {
    return (
      <div className="card platform-client-dashboard__card" style={{ marginBottom: '1.5rem' }}>
        <h2 className="platform-client-dashboard__h2" style={{ marginTop: 0 }}>
          Licence
        </h2>
        <div style={{ display: 'flex', gap: '1.5rem', flexWrap: 'wrap', marginBottom: '0.75rem' }}>
          <div>
            <div className="muted" style={{ fontSize: '0.8rem' }}>Assessments included</div>
            <div style={{ fontSize: '1.25rem', fontWeight: 600 }}>
              {isUnlimited ? 'Unlimited' : includedNum}
            </div>
          </div>
          <div>
            <div className="muted" style={{ fontSize: '0.8rem' }}>Assessments consumed</div>
            <div style={{ fontSize: '1.25rem', fontWeight: 600 }}>{consumedNum}</div>
          </div>
        </div>
        <div
          aria-hidden
          style={{ height: 8, borderRadius: 4, background: 'rgba(0,0,0,0.06)', overflow: 'hidden' }}
        >
          <div
            style={{
              width: isUnlimited ? '100%' : `${usagePct}%`,
              height: '100%',
              background: isUnlimited ? '#94a3b8' : usageBarColor,
              transition: 'width 0.2s ease',
            }}
          />
        </div>
        <p className="muted" style={{ margin: '0.4rem 0 0', fontSize: '0.8125rem' }}>{remainingLabel}</p>
      </div>
    );
  }

  return (
    <div className="card platform-client-dashboard__card" style={{ marginBottom: '1.5rem' }}>
      <h2 className="platform-client-dashboard__h2" style={{ marginTop: 0 }}>
        Licence
      </h2>
      <p className="muted" style={{ marginTop: '-0.25rem' }}>
        Commercial guardrails for this {isPractitioner ? 'Rhythm Engine Practitioner' : 'Rhythm Engine client'}.
        Only Outlier platform admins can edit these.
        {!isPractitioner && (
          <> An Enterprise licence tier also gives this client&rsquo;s own admins/employees self-service
          portal access (Dashboard, Users, Tasks, Rhythm Engine); a Guided licence keeps them on the restricted
          Guided dashboard. The licence type is fixed once set; only the limits can be adjusted.</>
        )}
      </p>
      {!isPractitioner && needsTierChoice && (
        <p className="error" role="status" style={{ marginBottom: '0.75rem' }}>
          No licence set. Choose a Guided or Enterprise licence below and save to set this client up.
        </p>
      )}
      {error && <p className="error" style={{ marginBottom: '0.75rem' }}>{error}</p>}
      <div style={{ marginBottom: '1rem' }}>
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'baseline',
            marginBottom: '0.35rem',
            fontSize: '0.875rem',
          }}
        >
          <strong>Assessment usage</strong>
          <span className="muted">{remainingLabel}</span>
        </div>
        <div
          aria-hidden
          style={{
            height: 8,
            borderRadius: 4,
            background: 'rgba(0,0,0,0.06)',
            overflow: 'hidden',
          }}
        >
          <div
            style={{
              width: isUnlimited ? '100%' : `${usagePct}%`,
              height: '100%',
              background: isUnlimited ? '#94a3b8' : usageBarColor,
              transition: 'width 0.2s ease',
            }}
          />
        </div>
        {overQuota && (
          <p className="error" style={{ margin: '0.4rem 0 0', fontSize: '0.8125rem' }}>
            Quota reached. New assessment opens are blocked until "Assessments included" is increased.
          </p>
        )}
      </div>
      <form onSubmit={save}>
        <div style={{ display: 'grid', gap: '0.9rem', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))' }}>
          <div className="field">
            <label htmlFor="lc-tier">Licence tier</label>
            <select
              id="lc-tier"
              value={tier}
              onChange={(e) => changeTier(e.target.value)}
              disabled={busy || !noLicenceYet}
              required
            >
              {needsTierChoice && <option value="" disabled>Choose a licence…</option>}
              {tierOptions.map((opt) => (
                <option key={opt.id} value={opt.id}>{opt.label}</option>
              ))}
            </select>
            {!noLicenceYet && (
              <p className="muted" style={{ fontSize: '0.8rem', marginTop: '0.35rem' }}>
                Set when the licence was created and cannot be changed.
              </p>
            )}
          </div>
          <div className="field">
            <label htmlFor="lc-status">Status</label>
            <select id="lc-status" value={status} onChange={(e) => setStatus(e.target.value)} disabled={busy}>
              {LICENSE_STATUS_OPTIONS.map((opt) => (
                <option key={opt.id} value={opt.id}>{opt.label}</option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="lc-admin-limit">{isPractitioner ? 'Admin users (across all clients)' : 'Admin user limit'}</label>
            <input
              id="lc-admin-limit"
              type="number"
              min="1"
              value={adminUserLimit}
              onChange={(e) => setAdminUserLimit(e.target.value)}
              disabled={busy}
            />
          </div>
          {isPractitioner ? (
            <div className="field">
              <label htmlFor="lc-resp-pool">Respondents in total (across all clients)</label>
              <input
                id="lc-resp-pool"
                type="number"
                min="1"
                placeholder="No limit"
                value={respondentPool}
                onChange={(e) => setRespondentPool(e.target.value)}
                disabled={busy}
              />
            </div>
          ) : (
            <div className="field">
              <label htmlFor="lc-resp-cap">Respondent cap per assessment</label>
              <input
                id="lc-resp-cap"
                type="number"
                min="1"
                placeholder="No cap"
                value={respondentCap}
                onChange={(e) => setRespondentCap(e.target.value)}
                disabled={busy}
              />
            </div>
          )}
          <div className="field">
            <label htmlFor="lc-assess-included">{isPractitioner ? 'Assessments included (across all clients)' : 'Assessments included'}</label>
            <input
              id="lc-assess-included"
              type="number"
              min="0"
              value={assessmentsIncluded}
              onChange={(e) => setAssessmentsIncluded(e.target.value)}
              disabled={busy}
            />
          </div>
          <div className="field">
            <label htmlFor="lc-assess-consumed">Assessments consumed</label>
            <input
              id="lc-assess-consumed"
              type="number"
              min="0"
              value={assessmentsConsumed}
              onChange={(e) => setAssessmentsConsumed(e.target.value)}
              disabled={busy}
            />
          </div>
        </div>
        <div style={{ display: 'flex', gap: '1.25rem', marginTop: '0.75rem', flexWrap: 'wrap' }}>
          <label style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
            <input
              type="checkbox"
              checked={benchmarkAccess}
              onChange={(e) => setBenchmarkAccess(e.target.checked)}
              disabled={busy}
            />
            Benchmark access
          </label>
          <label style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
            <input
              type="checkbox"
              checked={onboardingFeePaid}
              onChange={(e) => setOnboardingFeePaid(e.target.checked)}
              disabled={busy}
            />
            Onboarding fee paid
          </label>
        </div>
        <div className="field" style={{ marginTop: '0.75rem' }}>
          <label htmlFor="lc-notes">Notes (internal)</label>
          <textarea
            id="lc-notes"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            rows={3}
            className="platform-textarea"
            disabled={busy}
          />
        </div>
        {isPractitioner && (
        <>
        <fieldset
          style={{
            marginTop: '1.25rem',
            padding: '1rem 1rem 0.75rem',
            border: '1px solid rgba(0,0,0,0.08)',
            borderRadius: 8,
          }}
        >
          <legend style={{ padding: '0 0.5rem', fontWeight: 600 }}>Brand (white-label)</legend>
          <p className="muted" style={{ margin: '0 0 0.75rem', fontSize: '0.85rem' }}>
            Used in the Practitioner’s own workspace, in their downstream client surveys, and in
            licence emails. The logo is the Practitioner organisation’s company logo (uploaded via
            the company logo control elsewhere on this page).
          </p>
          <div style={{ display: 'grid', gap: '0.9rem', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))' }}>
            <div className="field">
              <label htmlFor="lc-brand-name">Display name</label>
              <input
                id="lc-brand-name"
                type="text"
                value={brandDisplayName}
                onChange={(e) => setBrandDisplayName(e.target.value)}
                placeholder="(uses organisation name)"
                maxLength={120}
                disabled={busy}
              />
            </div>
            <div className="field">
              <label htmlFor="lc-brand-color">Primary colour</label>
              <input
                id="lc-brand-color"
                type="text"
                value={brandPrimaryColor}
                onChange={(e) => setBrandPrimaryColor(e.target.value)}
                placeholder="#0066cc"
                pattern="^#[0-9A-Fa-f]{6}$"
                disabled={busy}
              />
            </div>
          </div>
          <label style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginTop: '0.5rem' }}>
            <input
              type="checkbox"
              checked={brandUseForDownstream}
              onChange={(e) => setBrandUseForDownstream(e.target.checked)}
              disabled={busy}
            />
            Apply this brand to the licensee’s downstream client surveys (white-label)
          </label>
        </fieldset>
        <fieldset className="card-fieldset" style={{ marginTop: '0.75rem' }}>
          <legend>Email template overrides</legend>
          <p className="muted" style={{ margin: '0 0 0.5rem', fontSize: '0.85rem' }}>
            Customise the licence-expiry warning email that goes to this licensee's admins.
            Use <code>{'{org}'}</code> in the subject as a placeholder for the organisation name.
            Leave blank to use the platform default.
          </p>
          <div className="field">
            <label htmlFor="lc-expiry-subject">Expiry warning subject</label>
            <input
              id="lc-expiry-subject"
              type="text"
              value={expirySubject}
              onChange={(e) => setExpirySubject(e.target.value)}
              maxLength={200}
              placeholder="(default: Your Rhythm Engine licence expires…)"
              disabled={busy}
            />
          </div>
          <div className="field">
            <label htmlFor="lc-expiry-intro">Expiry warning intro</label>
            <textarea
              id="lc-expiry-intro"
              value={expiryIntro}
              onChange={(e) => setExpiryIntro(e.target.value)}
              rows={3}
              maxLength={1000}
              placeholder="Optional one-paragraph intro placed before the standard body."
              disabled={busy}
            />
          </div>
        </fieldset>
        <fieldset className="card-fieldset" style={{ marginTop: '0.75rem' }}>
          <legend>Downstream-client support contact</legend>
          <p className="muted" style={{ margin: '0 0 0.5rem', fontSize: '0.85rem' }}>
            Shown on white-labeled survey pages so respondents reach <em>you</em> instead of Outlier.
          </p>
          <div className="field">
            <label htmlFor="lc-support-email">Support email</label>
            <input
              id="lc-support-email"
              type="email"
              value={supportEmail}
              onChange={(e) => setSupportEmail(e.target.value)}
              placeholder="support@yourcompany.com"
              maxLength={200}
              disabled={busy}
            />
          </div>
          <div className="field">
            <label htmlFor="lc-support-url">Support URL (optional)</label>
            <input
              id="lc-support-url"
              type="url"
              value={supportUrl}
              onChange={(e) => setSupportUrl(e.target.value)}
              placeholder="https://yourcompany.com/help"
              maxLength={300}
              disabled={busy}
            />
          </div>
        </fieldset>
        </>
        )}
        <div style={{ marginTop: '0.75rem' }}>
          <button type="submit" className="btn btn-primary" disabled={busy}>
            {busy ? 'Saving…' : 'Save licence'}
          </button>
        </div>
      </form>

      <div style={{ marginTop: '1.5rem' }}>
        <h3 style={{ margin: '0 0 0.5rem', fontSize: '0.95rem' }}>Monthly reconciliation</h3>
        <p className="muted" style={{ margin: '0 0 0.5rem', fontSize: '0.85rem' }}>
          Download the row-level CSV used for billing reconciliation. Defaults to last completed month.
        </p>
        <div style={{ display: 'flex', alignItems: 'flex-end', gap: '0.5rem', marginBottom: '1rem' }}>
          <div className="field" style={{ marginBottom: 0, minWidth: 180 }}>
            <label htmlFor="lc-reconciliation-month">Month</label>
            <input
              id="lc-reconciliation-month"
              type="month"
              value={reconciliationMonth}
              onChange={(e) => setReconciliationMonth(e.target.value)}
              disabled={reconciliationBusy}
            />
          </div>
          <button
            type="button"
            className="btn btn-secondary"
            disabled={reconciliationBusy || !reconciliationMonth}
            onClick={async () => {
              setReconciliationBusy(true);
              try {
                const res = await api.get(
                  `/api/platform/organizations/${orgId}/reconciliation.csv?month=${encodeURIComponent(reconciliationMonth)}`,
                  { responseType: 'blob' }
                );
                const blob = new Blob([res.data], { type: 'text/csv;charset=utf-8' });
                const downloadUrl = window.URL.createObjectURL(blob);
                const a = document.createElement('a');
                a.href = downloadUrl;
                a.download = `reconciliation_${orgId}_${reconciliationMonth}.csv`;
                document.body.appendChild(a);
                a.click();
                a.remove();
                window.URL.revokeObjectURL(downloadUrl);
              } catch (err) {
                showToast(err?.response?.data?.error || 'Could not download reconciliation', 'error');
              } finally {
                setReconciliationBusy(false);
              }
            }}
          >
            {reconciliationBusy ? 'Preparing…' : 'Download CSV'}
          </button>
        </div>
      </div>
    </div>
  );
}
