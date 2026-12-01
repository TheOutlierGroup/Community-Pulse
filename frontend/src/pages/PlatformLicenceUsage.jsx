import { useNavigate } from 'react-router-dom';
import { Gauge } from 'lucide-react';
import { useAuth } from '../components/shared/Auth.jsx';
import Layout from '../components/shared/Layout.jsx';
import LicenceUsagePanel from '../components/platform/LicenceUsagePanel.jsx';
import { usePlatformAccess, isLicenseeUser } from '../hooks/usePlatformAccess.js';
import { useDocumentTitle, DEFAULT_TAB } from '../hooks/useDocumentTitle.js';

// A Practitioner admin's view of their own licence: the pooled limits
// shared across every client and how each client is using them.
export default function PlatformLicenceUsage() {
  const { user, logout, loading } = useAuth();
  const navigate = useNavigate();
  const ok = usePlatformAccess(user, loading, navigate);
  const allowed = ok && isLicenseeUser(user) && user?.role === 'admin';
  useDocumentTitle(!loading && allowed ? `Licence | ${DEFAULT_TAB}` : null);

  if (loading || !ok) return null;

  return (
    <Layout user={user} onLogout={logout}>
      <div className="page-header-row">
        <h1 style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', margin: 0 }}>
          <Gauge size={28} strokeWidth={1.75} aria-hidden />
          Licence
        </h1>
      </div>
      {allowed ? (
        <LicenceUsagePanel endpoint="/api/platform/licence-usage" />
      ) : (
        <p className="muted">Only Practitioner admins can view licence usage.</p>
      )}
    </Layout>
  );
}
