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
  UserCheck
} from 'lucide-react';
import { apiFetch, CURRENCY_LIST, getStoredToken, setStoredToken } from './api';
import AuthView from './components/AuthView';
import CustomerPortal from './components/CustomerPortal';
import BankPortal from './components/BankPortal';
import AdminPortal from './components/AdminPortal';
import ReceiptModal from './components/ReceiptModal';

const PORTAL_NAV = {
  customer: [
    { id: 'overview', label: 'Accounts Overview', icon: LayoutDashboard },
    { id: 'deposit', label: 'Add Money (UPI/IMPS)', icon: PlusCircle },
    { id: 'transfer', label: 'Transfer & FX', icon: Send },
    { id: 'cards', label: 'RuPay Cards & Payees', icon: CreditCard },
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
  admin: [
    { id: 'overview', label: 'Core Health, Supabase & GL', icon: LayoutDashboard },
    { id: 'users', label: 'Staff & User Access', icon: Users },
    { id: 'settings', label: 'Rules, FX Rates & Batch', icon: Sliders },
    { id: 'audit', label: 'Audit Logs', icon: ScrollText }
  ]
};

function defaultPortalForRole(role) {
  if (role === 'admin') return 'admin';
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

  // Primary INR currency + multi-currency display format switcher
  const [displayCurrency, setDisplayCurrency] = useState('INR');
  const [numberSystem, setNumberSystem] = useState('indian'); // 'indian' (1,00,000) | 'intl' (100,000)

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
      })
      .catch(() => {
        setStoredToken(null);
      })
      .finally(() => setBooting(false));
  }, []);

  function handleAuthenticated(token, loggedInUser) {
    setStoredToken(token);
    setUser(loggedInUser);
    setPortal(defaultPortalForRole(loggedInUser.role));
    setActiveTab('overview');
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
      : portal === 'bank'
      ? 'Bank Operations Side'
      : 'Customer Banking Side';

  const initials = user.full_name
    .split(' ')
    .map((p) => p[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();

  const isSupabase = dbMode === 'supabase_postgres' || dbMode === 'supabase_client';

  return (
    <div className="app-layout">
      <aside className="sidebar">
        <div className="brand-lockup" style={{ padding: '4px 8px' }}>
          <div className="brand-mark">
            <Landmark size={20} />
          </div>
          <div>
            <div className="brand-name" style={{ fontSize: 16 }}>Meridian India</div>
            <div className="brand-sub" style={{ fontSize: 10 }}>INR Core Banking</div>
          </div>
        </div>

        <div className="portal-badge">
          {portal === 'admin' && <ShieldCheck size={15} color="#a78bfa" />}
          {portal === 'bank' && <Building2 size={15} color="#34d399" />}
          {portal === 'customer' && <UserCheck size={15} color="#60a5fa" />}
          <span>{portalLabel}</span>
        </div>

        {user.role === 'admin' && (
          <div style={{ marginTop: 10, display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
            <button
              className={`btn btn-sm ${portal === 'admin' ? 'btn-primary' : 'btn-ghost'}`}
              style={{ color: '#fff', border: '1px solid rgba(255,255,255,0.12)' }}
              onClick={() => {
                setPortal('admin');
                setActiveTab('overview');
              }}
            >
              Admin
            </button>
            <button
              className={`btn btn-sm ${portal === 'bank' ? 'btn-primary' : 'btn-ghost'}`}
              style={{ color: '#fff', border: '1px solid rgba(255,255,255,0.12)' }}
              onClick={() => {
                setPortal('bank');
                setActiveTab('overview');
              }}
            >
              Bank Ops
            </button>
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
                onClick={() => setActiveTab(item.id)}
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
          <div>
            <h2>{activeNav.label}</h2>
            <div className="topbar-sub">
              {portalLabel} • <span className="mono">{user.email}</span>
            </div>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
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
          {portal === 'admin' && (
            <AdminPortal
              activeTab={activeTab}
              displayCurrency={displayCurrency}
              numberSystem={numberSystem}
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
