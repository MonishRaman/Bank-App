import React, { useEffect, useState } from 'react';
import {
  Landmark,
  LayoutDashboard,
  PlusCircle,
  Send,
  CreditCard,
  FileText,
  Banknote,
  ShieldAlert,
  Users,
  Sliders,
  ScrollText,
  LogOut,
  Building2,
  ShieldCheck,
  UserCheck,
  QrCode,
  PiggyBank,
  Receipt,
  Bell,
  FileCheck2,
  LifeBuoy,
  Menu,
  X
} from 'lucide-react';
import { apiFetch, CURRENCY_LIST, formatDateTime, getStoredToken, setStoredToken } from './api';
import AuthView from './components/AuthView';
import CustomerPortal from './components/CustomerPortal';
import BankPortal from './components/BankPortal';
import AdminPortal from './components/AdminPortal';
import RiskCompliancePortal from './components/RiskCompliancePortal';
import TreasuryBranchPortal from './components/TreasuryBranchPortal';
import SupportDeskPortal from './components/SupportDeskPortal';
import ReceiptModal from './components/ReceiptModal';

const PORTAL_NAV = {
  customer: [
    { id: 'overview', label: 'Accounts & Analytics', icon: LayoutDashboard },
    { id: 'upi', label: 'UPI & QR Hub', icon: QrCode },
    { id: 'deposit', label: 'Add Money (UPI/IMPS)', icon: PlusCircle },
    { id: 'transfer', label: 'Transfer & FX', icon: Send },
    { id: 'cards', label: 'RuPay Cards & Payees', icon: CreditCard },
    { id: 'wealth', label: 'FD, RD & Loans', icon: PiggyBank },
    { id: 'services', label: 'BBPS, ATM, Cheques & Help', icon: Receipt },
    { id: 'history', label: 'Statements & Ledger', icon: FileText },
    { id: 'profile', label: 'Profile, Branch & Security', icon: UserCheck }
  ],
  bank: [
    { id: 'overview', label: 'Treasury & GL Overview', icon: LayoutDashboard },
    { id: 'teller', label: 'Teller Cash Desk', icon: Banknote },
    { id: 'approvals', label: 'Approval Queue', icon: ShieldAlert, badgeKey: 'pending' },
    { id: 'customers', label: 'Customers & KYC', icon: Users },
    { id: 'transactions', label: 'All Bank Transactions', icon: FileText }
  ],
  risk: [
    { id: 'risk', label: 'Fraud & Risk Intelligence', icon: ShieldAlert }
  ],
  compliance: [
    { id: 'compliance', label: 'Compliance & AML Screening', icon: FileCheck2 }
  ],
  treasury: [
    { id: 'treasury', label: 'Treasury, Loans & Branches', icon: Building2 }
  ],
  support: [
    { id: 'support', label: 'Customer Support & Disputes', icon: LifeBuoy }
  ],
  admin: [
    { id: 'overview', label: 'Core Health, Supabase & GL', icon: LayoutDashboard },
    { id: 'users', label: 'Staff & User Access', icon: Users },
    { id: 'settings', label: 'Rules, FX Rates & Batch', icon: Sliders },
    { id: 'audit', label: 'Audit Logs', icon: ScrollText }
  ]
};

function defaultPortalForRole(role) {
  if (role === 'admin' || role === 'auditor') return 'admin';
  if (role === 'fraud_analyst') return 'risk';
  if (role === 'compliance_officer') return 'compliance';
  if (role === 'treasury_officer' || role === 'branch_manager') return 'treasury';
  if (role === 'support_agent') return 'support';
  if (role === 'bank_teller' || role === 'bank_officer') return 'bank';
  return 'customer';
}

export default function App() {
  const [user, setUser] = useState(null);
  const [booting, setBooting] = useState(true);
  const [portal, setPortal] = useState('customer');
  const [activeTab, setActiveTab] = useState('overview');
  const [receiptTxnId, setReceiptTxnId] = useState(null);
  const [pendingBadge, setPendingBadge] = useState(0);
  const [dbMode, setDbMode] = useState('local_sqlite');
  const [notifications, setNotifications] = useState([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [showNotifs, setShowNotifs] = useState(false);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);

  // Primary INR currency + multi-currency display format switcher
  const [displayCurrency, setDisplayCurrency] = useState('INR');
  const [numberSystem, setNumberSystem] = useState('indian'); // 'indian' (1,00,000) | 'intl' (100,000)

  async function refreshNotifications() {
    if (!getStoredToken()) return;
    try {
      const res = await apiFetch('/api/notifications');
      setNotifications(res.notifications || []);
      setUnreadCount(res.unreadCount || 0);
    } catch {
      // ignore
    }
  }

  useEffect(() => {
    apiFetch('/api/health')
      .then((h) => {
        if (h.dbMode) setDbMode(h.dbMode);
      })
      .catch(() => {});

    const token = getStoredToken();
    if (!token) {
      setBooting(false);
      return;
    }
    apiFetch('/api/auth/me')
      .then((res) => {
        setUser(res.user);
        setPortal(defaultPortalForRole(res.user.role));
        refreshNotifications();
      })
      .catch(() => {
        setStoredToken(null);
      })
      .finally(() => setBooting(false));
  }, []);

  useEffect(() => {
    const token = getStoredToken();
    if (!user || !token) return;
    const timer = setInterval(refreshNotifications, 15000);
    let es = null;
    try {
      es = new EventSource(`/api/events/stream?token=${encodeURIComponent(token)}`);
      es.addEventListener('notification', () => {
        refreshNotifications();
      });
    } catch {
      // fallback polling handles updates
    }
    return () => {
      clearInterval(timer);
      es?.close();
    };
  }, [user?.id]);

  function handleAuthenticated(token, loggedInUser) {
    setStoredToken(token);
    setUser(loggedInUser);
    const nextPortal = defaultPortalForRole(loggedInUser.role);
    setPortal(nextPortal);
    setActiveTab(PORTAL_NAV[nextPortal][0].id);
    refreshNotifications();
  }

  async function handleLogout() {
    try {
      await apiFetch('/api/auth/logout', { method: 'POST' });
    } catch {
      // ignore
    }
    setStoredToken(null);
    setUser(null);
    setActiveTab('overview');
  }

  if (booting) {
    return (
      <div style={{ minHeight: '100vh', display: 'grid', placeItems: 'center', color: '#64748b' }}>
        Connecting to Meridian India Core Banking Ledger...
      </div>
    );
  }

  if (!user) {
    return <AuthView onAuthenticated={handleAuthenticated} />;
  }

  const navItems = PORTAL_NAV[portal] || PORTAL_NAV.customer;
  const activeNav = navItems.find((n) => n.id === activeTab) || navItems[0];

  const portalLabel =
    portal === 'admin'
      ? 'System Admin Side'
      : portal === 'risk'
      ? 'Fraud & Risk Intelligence'
      : portal === 'compliance'
      ? 'Compliance & AML Portal'
      : portal === 'treasury'
      ? 'Treasury & Branch Network'
      : portal === 'support'
      ? 'Customer Support Desk'
      : portal === 'bank'
      ? 'Bank Operations Side'
      : 'Customer Banking Side';

  const switchablePortals =
    user.role === 'admin' || user.role === 'auditor'
      ? [
          { id: 'admin', label: 'Admin' },
          { id: 'bank', label: 'Bank Ops' },
          { id: 'risk', label: 'Risk' },
          { id: 'compliance', label: 'AML' },
          { id: 'treasury', label: 'Treasury' },
          { id: 'support', label: 'Support' }
        ]
      : user.role === 'bank_officer' || user.role === 'branch_manager'
      ? [
          { id: 'bank', label: 'Bank Ops' },
          { id: 'treasury', label: 'Treasury' },
          { id: 'risk', label: 'Risk' },
          { id: 'compliance', label: 'AML' },
          { id: 'support', label: 'Support' }
        ]
      : [];

  const initials = user.full_name
    .split(' ')
    .map((p) => p[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();

  const isSupabase = dbMode === 'supabase_postgres' || dbMode === 'supabase_client';

  return (
    <div className="app-layout">
      {mobileNavOpen && (
        <div className="sidebar-backdrop" onClick={() => setMobileNavOpen(false)} />
      )}
      <aside className={`sidebar ${mobileNavOpen ? 'open' : ''}`}>
        <div className="brand-lockup" style={{ padding: '4px 8px', justifyContent: 'space-between' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 11 }}>
            <div className="brand-mark">
              <Landmark size={20} />
            </div>
            <div>
              <div className="brand-name" style={{ fontSize: 16 }}>Meridian India</div>
              <div className="brand-sub" style={{ fontSize: 10 }}>INR Core Banking</div>
            </div>
          </div>
          <button
            type="button"
            className="btn btn-ghost btn-sm mobile-close-btn"
            style={{ color: '#cbd5e1' }}
            onClick={() => setMobileNavOpen(false)}
            aria-label="Close navigation"
          >
            <X size={18} />
          </button>
        </div>

        <div className="portal-badge">
          {portal === 'admin' && <ShieldCheck size={15} color="#a78bfa" />}
          {portal === 'bank' && <Building2 size={15} color="#34d399" />}
          {portal === 'customer' && <UserCheck size={15} color="#60a5fa" />}
          <span>{portalLabel}</span>
        </div>

        {switchablePortals.length > 0 && (
          <div style={{ marginTop: 10, display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
            {switchablePortals.map((sp) => (
              <button
                key={sp.id}
                className={`btn btn-sm ${portal === sp.id ? 'btn-primary' : 'btn-ghost'}`}
                style={{ color: '#fff', border: '1px solid rgba(255,255,255,0.12)' }}
                onClick={() => {
                  setPortal(sp.id);
                  setActiveTab(PORTAL_NAV[sp.id][0].id);
                  setMobileNavOpen(false);
                }}
              >
                {sp.label}
              </button>
            ))}
          </div>
        )}

        <div className="nav-section-label">Navigation</div>
        <nav className="nav-list">
          {navItems.map((item) => {
            const Icon = item.icon;
            const showBadge = item.badgeKey === 'pending' && pendingBadge > 0;
            return (
              <button
                key={item.id}
                className={`nav-item ${activeTab === item.id ? 'active' : ''}`}
                onClick={() => {
                  setActiveTab(item.id);
                  setMobileNavOpen(false);
                }}
              >
                <span className="nav-item-left">
                  <Icon size={17} />
                  <span>{item.label}</span>
                </span>
                {showBadge && <span className="nav-count">{pendingBadge}</span>}
              </button>
            );
          })}
        </nav>

        <div className="sidebar-footer">
          <div className="user-chip">
            <div className="avatar">{initials}</div>
            <div style={{ minWidth: 0 }}>
              <div style={{ fontWeight: 600, fontSize: 13.5, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                {user.full_name}
              </div>
              <div style={{ fontSize: 11.5, color: '#94a3b8', textTransform: 'capitalize' }}>
                {user.role.replace('_', ' ')}
              </div>
            </div>
          </div>
          <button
            className="btn btn-outline btn-sm"
            style={{ width: '100%', background: 'rgba(255,255,255,0.06)', color: '#e2e8f0', borderColor: 'rgba(255,255,255,0.14)' }}
            onClick={handleLogout}
          >
            <LogOut size={14} /> Sign Out
          </button>
        </div>
      </aside>

      <div className="main-area">
        <header className="topbar">
          <div className="topbar-left">
            <button
              type="button"
              className="btn btn-outline btn-sm mobile-menu-btn"
              onClick={() => setMobileNavOpen((v) => !v)}
              aria-label="Toggle navigation"
            >
              <Menu size={18} />
            </button>
            <div style={{ minWidth: 0 }}>
              <h2>{activeNav.label}</h2>
              <div className="topbar-sub">
                {portalLabel} • <span className="mono">{user.email}</span>
              </div>
            </div>
          </div>
          <div className="topbar-actions">
            <select
              className="select"
              style={{ width: 175, padding: '6px 10px', fontSize: 12.5 }}
              value={displayCurrency}
              onChange={(e) => setDisplayCurrency(e.target.value)}
              title="Display Consolidated Currency"
            >
              {CURRENCY_LIST.map((c) => (
                <option key={c.code} value={c.code}>
                  {c.code} ({c.symbol}) {c.primary ? '— Primary' : ''}
                </option>
              ))}
            </select>
            <select
              className="select"
              style={{ width: 155, padding: '6px 10px', fontSize: 12.5 }}
              value={numberSystem}
              onChange={(e) => setNumberSystem(e.target.value)}
              title="Numbering Format"
            >
              <option value="indian">Indian (1,00,000)</option>
              <option value="intl">Intl (100,000)</option>
            </select>
            <span className={`badge ${isSupabase ? 'badge-green' : 'badge-amber'}`}>
              {isSupabase ? 'Supabase Cloud' : 'Local SQLite'}
            </span>
            <div style={{ position: 'relative' }}>
              <button
                className="btn btn-outline btn-sm"
                onClick={async () => {
                  const next = !showNotifs;
                  setShowNotifs(next);
                  if (next && unreadCount > 0) {
                    await apiFetch('/api/notifications/read-all', { method: 'POST' }).catch(() => {});
                    setUnreadCount(0);
                  }
                }}
                title="Real-Time Notifications"
              >
                <Bell size={15} />
                {unreadCount > 0 && <span className="badge badge-red">{unreadCount}</span>}
              </button>
              {showNotifs && (
                <div
                  className="panel"
                  style={{
                    position: 'absolute',
                    right: 0,
                    top: 40,
                    width: 320,
                    zIndex: 110,
                    boxShadow: '0 14px 32px rgba(15, 23, 42, 0.18)',
                    marginBottom: 0
                  }}
                >
                  <div className="panel-header" style={{ padding: '10px 14px' }}>
                    <strong style={{ fontSize: 13 }}>Notifications</strong>
                    <button className="btn btn-ghost btn-sm" onClick={() => setShowNotifs(false)}>Close</button>
                  </div>
                  <div className="panel-body" style={{ maxHeight: 280, overflowY: 'auto', padding: 10 }}>
                    {notifications.length === 0 ? (
                      <div style={{ fontSize: 12.5, color: 'var(--text-muted)', padding: 8 }}>No notifications yet.</div>
                    ) : (
                      notifications.map((n) => (
                        <div key={n.id} style={{ padding: 8, borderBottom: '1px solid var(--border)', fontSize: 12 }}>
                          <div style={{ fontWeight: 700 }}>{n.title}</div>
                          <div style={{ color: 'var(--text-secondary)' }}>{n.message}</div>
                          <div style={{ fontSize: 10.5, color: 'var(--text-muted)', marginTop: 2 }}>{formatDateTime(n.created_at)}</div>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              )}
            </div>
          </div>
        </header>

        <main className="content">
          {portal === 'customer' && (
            <CustomerPortal
              user={user}
              activeTab={activeTab}
              setActiveTab={setActiveTab}
              onOpenReceipt={(id) => setReceiptTxnId(id)}
              displayCurrency={displayCurrency}
              numberSystem={numberSystem}
            />
          )}
          {portal === 'bank' && (
            <BankPortal
              user={user}
              activeTab={activeTab}
              setActiveTab={setActiveTab}
              onOpenReceipt={(id) => setReceiptTxnId(id)}
              onBadgeUpdate={setPendingBadge}
              displayCurrency={displayCurrency}
              numberSystem={numberSystem}
            />
          )}
          {portal === 'risk' && <RiskCompliancePortal user={user} mode="risk" />}
          {portal === 'compliance' && <RiskCompliancePortal user={user} mode="compliance" />}
          {portal === 'treasury' && (
            <TreasuryBranchPortal
              user={user}
              displayCurrency={displayCurrency}
              numberSystem={numberSystem}
              onOpenReceipt={(id) => setReceiptTxnId(id)}
            />
          )}
          {portal === 'support' && <SupportDeskPortal user={user} />}
          {portal === 'admin' && (
            <AdminPortal
              activeTab={activeTab}
              user={user}
              displayCurrency={displayCurrency}
              numberSystem={numberSystem}
              onOpenReceipt={(id) => setReceiptTxnId(id)}
            />
          )}
        </main>
      </div>

      <ReceiptModal
        transactionId={receiptTxnId}
        onClose={() => setReceiptTxnId(null)}
        numberSystem={numberSystem}
      />
    </div>
  );
}
