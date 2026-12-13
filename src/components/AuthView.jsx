import React, { useEffect, useState } from 'react';
import { Landmark, ShieldCheck, ArrowRightLeft, Building2, UserCheck, Sparkles } from 'lucide-react';
import { apiFetch, formatAccountNumber, formatCurrency } from '../api';

const DEMO_ACCOUNTS = [
  { label: 'Customer (Alice)', sub: 'Verified • Checking & Savings', email: 'alice@example.com', pass: 'Customer@123' },
  { label: 'Customer (Clara)', sub: 'Business • Pending Wire', email: 'clara@example.com', pass: 'Customer@123' },
  { label: 'Bank Officer (Elena)', sub: 'Approvals, KYC & Freeze', email: 'officer@meridianbank.com', pass: 'Bank@123' },
  { label: 'Bank Teller (David)', sub: 'Branch Cash Desk & Onboarding', email: 'teller@meridianbank.com', pass: 'Bank@123' },
  { label: 'System Admin (Marcus)', sub: 'GL Integrity, Rules & Staff', email: 'admin@meridianbank.com', pass: 'Admin@123' }
];

export default function AuthView({ onAuthenticated }) {
  const [mode, setMode] = useState('login');
  const [branches, setBranches] = useState([]);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  // Login state
  const [email, setEmail] = useState('alice@example.com');
  const [password, setPassword] = useState('Customer@123');

  // Register state
  const [regForm, setRegForm] = useState({
    fullName: '',
    email: '',
    password: '',
    phone: '',
    dob: '1994-05-18',
    nationalId: '',
    address: '',
    branchId: '1',
    accountType: 'checking',
    accountName: '',
    initialDeposit: '1000'
  });

  // Show newly generated account confirmation before entering dashboard
  const [createdWelcome, setCreatedWelcome] = useState(null);

  useEffect(() => {
    apiFetch('/api/branches')
      .then((res) => setBranches(res.branches || []))
      .catch(() => {});
  }, []);

  async function handleLogin(e, customEmail, customPass) {
    if (e) e.preventDefault();
    setError('');
    setLoading(true);
    try {
      const res = await apiFetch('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({
          email: customEmail ?? email,
          password: customPass ?? password
        })
      });
      onAuthenticated(res.token, res.user);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }

  async function handleRegister(e) {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      const depositDollars = Number(regForm.initialDeposit || 0);
      const initialDepositCents = Number.isFinite(depositDollars) && depositDollars > 0 ? Math.round(depositDollars * 100) : 0;

      const res = await apiFetch('/api/auth/register', {
        method: 'POST',
        body: JSON.stringify({
          ...regForm,
          branchId: Number(regForm.branchId),
          initialDepositCents
        })
      });
      setCreatedWelcome(res);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }

  if (createdWelcome) {
    return (
      <div className="auth-panel" style={{ minHeight: '100vh', background: '#0b1324' }}>
        <div className="auth-card" style={{ maxWidth: 520 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, color: 'var(--emerald)', marginBottom: 10 }}>
            <Sparkles size={22} />
            <strong style={{ fontSize: 15 }}>Account Created & Number Generated!</strong>
          </div>
          <h2 style={{ margin: '0 0 8px' }}>Welcome to Meridian Core Bank, {createdWelcome.user.full_name}</h2>
          <p style={{ color: 'var(--text-secondary)', fontSize: 14, marginBottom: 18 }}>
            Your unique Luhn-validated 12-digit account number has been permanently assigned once at account creation.
          </p>

          <div
            style={{
              background: '#0f172a',
              color: '#fff',
              borderRadius: 14,
              padding: 20,
              marginBottom: 18
            }}
          >
            <div style={{ fontSize: 12, color: '#94a3b8', marginBottom: 4 }}>
              {createdWelcome.account.account_name} ({createdWelcome.account.account_type.toUpperCase()})
            </div>
            <div className="mono" style={{ fontSize: 24, fontWeight: 700, letterSpacing: '0.06em', marginBottom: 12 }}>
              {formatAccountNumber(createdWelcome.account.account_number)}
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13, color: '#cbd5e1' }}>
              <span>Opening Balance: <strong className="mono">{formatCurrency(createdWelcome.account.balance_cents)}</strong></span>
              {createdWelcome.card && (
                <span>Virtual Card: <strong className="mono">•••• {createdWelcome.card.card_number.slice(-4)}</strong></span>
              )}
            </div>
          </div>

          <button
            className="btn btn-primary"
            style={{ width: '100%', padding: 12 }}
            onClick={() => onAuthenticated(createdWelcome.token, createdWelcome.user)}
          >
            Enter Customer Banking Portal
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="auth-shell">
      <div className="auth-hero">
        <div className="brand-lockup">
          <div className="brand-mark">
            <Landmark size={22} />
          </div>
          <div>
            <div className="brand-name">Meridian Core Bank</div>
            <div className="brand-sub">Real-World Banking Simulation</div>
          </div>
        </div>

        <div className="hero-copy" style={{ margin: '36px 0' }}>
          <h1>Customer, Bank Operations & Admin Core in One Ledger.</h1>
          <p>
            Experience end-to-end banking backed by an atomic double-entry SQLite ledger: instant unique
            account number generation, self-service deposits, live recipient verification, branch teller desk,
            AML compliance queues, and General Ledger audits.
          </p>

          <div className="feature-grid">
            <div className="feature-tile">
              <UserCheck size={18} color="#60a5fa" />
              <h4>Customer Side</h4>
              <p>Open accounts with unique 12-digit numbers, add money, transfer funds, manage virtual cards.</p>
            </div>
            <div className="feature-tile">
              <Building2 size={18} color="#34d399" />
              <h4>Bank Side</h4>
              <p>Teller cash deposit/withdrawal desk, KYC tiering, freeze controls, and wire approval queue.</p>
            </div>
            <div className="feature-tile">
              <ShieldCheck size={18} color="#a78bfa" />
              <h4>Admin Side</h4>
              <p>Double-entry GL balance verification, staff provisioning, interest batch, and audit trail.</p>
            </div>
          </div>

          <div className="demo-box">
            <div className="demo-box-title">
              <span>1-Click Demo Role Sign-In</span>
              <span className="mono" style={{ fontSize: 11 }}>Seeded Sandbox</span>
            </div>
            <div className="demo-pills">
              {DEMO_ACCOUNTS.map((demo) => (
                <button
                  key={demo.email}
                  type="button"
                  className="demo-btn"
                  disabled={loading}
                  onClick={() => handleLogin(null, demo.email, demo.pass)}
                >
                  <div>
                    <strong>{demo.label}</strong>
                    <span>{demo.sub}</span>
                  </div>
                  <ArrowRightLeft size={14} color="#94a3b8" />
                </button>
              ))}
            </div>
          </div>
        </div>

        <div style={{ fontSize: 12, color: '#64748b' }}>
          Double-Entry Accounting • Integer-Cent Precision • Luhn-Validated Account Numbers
        </div>
      </div>

      <div className="auth-panel">
        <div className="auth-card">
          <div className="auth-tabs">
            <button
              type="button"
              className={`auth-tab ${mode === 'login' ? 'active' : ''}`}
              onClick={() => {
                setMode('login');
                setError('');
              }}
            >
              Sign In
            </button>
            <button
              type="button"
              className={`auth-tab ${mode === 'register' ? 'active' : ''}`}
              onClick={() => {
                setMode('register');
                setError('');
              }}
            >
              Open Customer Account
            </button>
          </div>

          {error && <div className="alert alert-error">{error}</div>}

          {mode === 'login' ? (
            <form onSubmit={handleLogin}>
              <div className="field">
                <label>Email Address</label>
                <input
                  className="input"
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="you@example.com"
                />
              </div>

              <div className="field">
                <label>Password</label>
                <input
                  className="input"
                  type="password"
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Enter password"
                />
              </div>

              <button className="btn btn-primary" style={{ width: '100%', padding: 11 }} disabled={loading}>
                {loading ? 'Authenticating...' : 'Sign In to Portal'}
              </button>

              <div className="alert alert-info" style={{ marginTop: 16, marginBottom: 0, fontSize: 12.5 }}>
                <span>
                  Use the 1-click demo buttons on the left to switch between <strong>Customer</strong>,{' '}
                  <strong>Bank Officer / Teller</strong>, and <strong>System Admin</strong> sides, or open a brand-new
                  customer account to generate a unique account number.
                </span>
              </div>
            </form>
          ) : (
            <form onSubmit={handleRegister}>
              <div className="form-grid">
                <div className="field">
                  <label>Full Legal Name *</label>
                  <input
                    className="input"
                    required
                    value={regForm.fullName}
                    onChange={(e) => setRegForm({ ...regForm, fullName: e.target.value })}
                    placeholder="Jordan Taylor"
                  />
                </div>
                <div className="field">
                  <label>Email Address *</label>
                  <input
                    className="input"
                    type="email"
                    required
                    value={regForm.email}
                    onChange={(e) => setRegForm({ ...regForm, email: e.target.value })}
                    placeholder="jordan@example.com"
                  />
                </div>
              </div>

              <div className="form-grid">
                <div className="field">
                  <label>Password (min 6 chars) *</label>
                  <input
                    className="input"
                    type="password"
                    required
                    minLength={6}
                    value={regForm.password}
                    onChange={(e) => setRegForm({ ...regForm, password: e.target.value })}
                  />
                </div>
                <div className="field">
                  <label>Phone Number</label>
                  <input
                    className="input"
                    value={regForm.phone}
                    onChange={(e) => setRegForm({ ...regForm, phone: e.target.value })}
                    placeholder="+1-555-0192"
                  />
                </div>
              </div>

              <div className="form-grid">
                <div className="field">
                  <label>Account Type</label>
                  <select
                    className="select"
                    value={regForm.accountType}
                    onChange={(e) => setRegForm({ ...regForm, accountType: e.target.value })}
                  >
                    <option value="checking">Checking (with Virtual Card)</option>
                    <option value="savings">High-Yield Savings</option>
                    <option value="business">Business Operating</option>
                  </select>
                </div>
                <div className="field">
                  <label>Home Branch</label>
                  <select
                    className="select"
                    value={regForm.branchId}
                    onChange={(e) => setRegForm({ ...regForm, branchId: e.target.value })}
                  >
                    {branches.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.code} — {b.city}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="form-grid">
                <div className="field">
                  <label>Account Nickname</label>
                  <input
                    className="input"
                    value={regForm.accountName}
                    onChange={(e) => setRegForm({ ...regForm, accountName: e.target.value })}
                    placeholder="e.g. Everyday Checking"
                  />
                </div>
                <div className="field">
                  <label>Opening Deposit (USD)</label>
                  <input
                    className="input mono"
                    type="number"
                    min="0"
                    step="0.01"
                    value={regForm.initialDeposit}
                    onChange={(e) => setRegForm({ ...regForm, initialDeposit: e.target.value })}
                  />
                </div>
              </div>

              <div className="form-grid">
                <div className="field">
                  <label>Govt ID / SSN Last 4</label>
                  <input
                    className="input"
                    value={regForm.nationalId}
                    onChange={(e) => setRegForm({ ...regForm, nationalId: e.target.value })}
                    placeholder="XXX-XX-1234"
                  />
                </div>
                <div className="field">
                  <label>Date of Birth</label>
                  <input
                    className="input"
                    type="date"
                    value={regForm.dob}
                    onChange={(e) => setRegForm({ ...regForm, dob: e.target.value })}
                  />
                </div>
              </div>

              <button className="btn btn-emerald" style={{ width: '100%', padding: 11 }} disabled={loading}>
                {loading ? 'Generating Unique Account...' : 'Create Account & Generate Unique Number'}
              </button>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
