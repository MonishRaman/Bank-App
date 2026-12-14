import React, { useEffect, useState } from 'react';
import { Landmark, ShieldCheck, Building2, UserCheck, Sparkles, Lock, Eye, EyeOff } from 'lucide-react';
import { apiFetch, CURRENCY_LIST, formatAccountNumber, formatCurrency, toMinorUnits } from '../api';

export default function AuthView({ onAuthenticated }) {
  const [mode, setMode] = useState('login');
  const [branches, setBranches] = useState([]);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [showRegPassword, setShowRegPassword] = useState(false);

  const [regForm, setRegForm] = useState({
    fullName: '',
    email: '',
    password: '',
    phone: '',
    dob: '',
    panNumber: '',
    nationalId: '',
    address: '',
    branchId: '1',
    accountType: 'savings',
    currency: 'INR',
    accountName: '',
    initialDeposit: '0'
  });

  const [createdWelcome, setCreatedWelcome] = useState(null);

  useEffect(() => {
    apiFetch('/api/branches')
      .then((res) => setBranches(res.branches || []))
      .catch(() => {});
  }, []);

  async function handleLogin(e) {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      const res = await apiFetch('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({
          email: email.trim(),
          password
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
      const depositMajor = Number(regForm.initialDeposit || 0);
      const initialDepositCents = depositMajor > 0 ? toMinorUnits(depositMajor, regForm.currency) : 0;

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
    const accCur = createdWelcome.account.currency || 'INR';
    return (
      <div className="auth-panel" style={{ minHeight: '100vh', background: '#0b1324' }}>
        <div className="auth-card" style={{ maxWidth: 520 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, color: 'var(--emerald)', marginBottom: 10 }}>
            <Sparkles size={22} />
            <strong style={{ fontSize: 15 }}>Account Created & Number Generated!</strong>
          </div>
          <h2 style={{ margin: '0 0 8px' }}>Welcome to Meridian India Core Bank, {createdWelcome.user.full_name}</h2>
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
              {createdWelcome.account.account_name} ({createdWelcome.account.account_type.toUpperCase()} • {accCur})
            </div>
            <div className="mono" style={{ fontSize: 24, fontWeight: 700, letterSpacing: '0.06em', marginBottom: 12 }}>
              {formatAccountNumber(createdWelcome.account.account_number)}
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13, color: '#cbd5e1' }}>
              <span>
                Opening Balance: <strong className="mono">{formatCurrency(createdWelcome.account.balance_cents, accCur)}</strong>
              </span>
              {createdWelcome.card && (
                <span>
                  {createdWelcome.card.network}: <strong className="mono">•••• {createdWelcome.card.card_number.slice(-4)}</strong>
                </span>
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
            <div className="brand-name">Meridian India Core Bank</div>
            <div className="brand-sub">Retail • Corporate • Multi-Currency</div>
          </div>
        </div>

        <div className="hero-copy" style={{ margin: '34px 0' }}>
          <h1>Unified Core Banking & Multi-Currency Treasury.</h1>
          <p>
            Manage <strong>INR (₹)</strong> primary accounts with Indian Lakhs/Crores formatting, instant
            UPI / IMPS / NEFT / RTGS transfers, 11-currency FX settlements (USD, EUR, GBP, AED, SGD, JPY & more),
            and Luhn-verified 12-digit accounts from one secure banking portal.
          </p>

          <div className="feature-grid">
            <div className="feature-tile">
              <UserCheck size={18} color="#60a5fa" />
              <h4>Personal & Business</h4>
              <p>Open INR or FX accounts with instant 12-digit numbers, UPI/IMPS/RTGS transfers & RuPay/Visa cards.</p>
            </div>
            <div className="feature-tile">
              <Building2 size={18} color="#34d399" />
              <h4>Branch & Treasury Ops</h4>
              <p>Teller cash desk, KYC & PAN verification, account freeze controls, and high-value RTGS approvals.</p>
            </div>
            <div className="feature-tile">
              <ShieldCheck size={18} color="#a78bfa" />
              <h4>Risk, FX & General Ledger</h4>
              <p>Per-currency double-entry GL audit, treasury FX rate controls, interest batching & full audit trail.</p>
            </div>
          </div>

          <div className="trust-box">
            <div className="trust-box-title">
              <span>Core Settlement & Security Standards</span>
              <span className="mono" style={{ fontSize: 11 }}>IFSC: MRID0000001</span>
            </div>
            <div className="trust-grid">
              <div className="trust-item">
                <strong>24×7 Payment Rails</strong>
                <span>UPI • IMPS • NEFT • RTGS • SWIFT</span>
              </div>
              <div className="trust-item">
                <strong>Luhn Core Account IDs</strong>
                <span>12-digit permanent branch-coded numbers</span>
              </div>
              <div className="trust-item">
                <strong>Double-Entry Ledger</strong>
                <span>Balanced real-time GL & audit logging</span>
              </div>
              <div className="trust-item">
                <strong>Encrypted Sessions</strong>
                <span>Scrypt credential hashing & token expiry</span>
              </div>
            </div>
          </div>
        </div>

        <div style={{ fontSize: 12, color: '#64748b' }}>
          INR (₹) Primary • 11 Supported Currencies • Real-Time Double-Entry Core Banking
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
              Open Bank Account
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
                  autoComplete="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="name@domain.in"
                />
              </div>

              <div className="field">
                <label>Password</label>
                <div className="password-wrap">
                  <input
                    className="input"
                    type={showPassword ? 'text' : 'password'}
                    autoComplete="current-password"
                    required
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Enter your password"
                  />
                  <button
                    type="button"
                    className="password-toggle"
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                    onClick={() => setShowPassword((v) => !v)}
                  >
                    {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                  </button>
                </div>
              </div>

              <button className="btn btn-primary" style={{ width: '100%', padding: 11 }} disabled={loading}>
                {loading ? 'Authenticating...' : 'Sign In to Portal'}
              </button>

              <div className="security-note">
                <Lock size={14} style={{ flexShrink: 0, marginTop: 2 }} />
                <span>
                  Protected with TLS encryption and hashed session tokens. Never share your password, PIN, or
                  account credentials with anyone.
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
                    placeholder="Rohan Kulkarni"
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
                    placeholder="rohan@example.in"
                  />
                </div>
              </div>

              <div className="form-grid">
                <div className="field">
                  <label>Password (min 6 chars) *</label>
                  <div className="password-wrap">
                    <input
                      className="input"
                      type={showRegPassword ? 'text' : 'password'}
                      autoComplete="new-password"
                      required
                      minLength={6}
                      value={regForm.password}
                      onChange={(e) => setRegForm({ ...regForm, password: e.target.value })}
                      placeholder="Create a strong password"
                    />
                    <button
                      type="button"
                      className="password-toggle"
                      aria-label={showRegPassword ? 'Hide password' : 'Show password'}
                      onClick={() => setShowRegPassword((v) => !v)}
                    >
                      {showRegPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                    </button>
                  </div>
                </div>
                <div className="field">
                  <label>Mobile Number</label>
                  <input
                    className="input"
                    value={regForm.phone}
                    onChange={(e) => setRegForm({ ...regForm, phone: e.target.value })}
                    placeholder="+91-98200-12345"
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
                    <option value="savings">Savings Account (4.50% p.a.)</option>
                    <option value="checking">Current Account</option>
                    <option value="business">Business Operating</option>
                  </select>
                </div>
                <div className="field">
                  <label>Account Currency</label>
                  <select
                    className="select"
                    value={regForm.currency}
                    onChange={(e) => setRegForm({ ...regForm, currency: e.target.value })}
                  >
                    {CURRENCY_LIST.map((c) => (
                      <option key={c.code} value={c.code}>
                        {c.code} ({c.symbol}) — {c.name} {c.primary ? '★ Primary' : ''}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="form-grid">
                <div className="field">
                  <label>Home Branch (IFSC)</label>
                  <select
                    className="select"
                    value={regForm.branchId}
                    onChange={(e) => setRegForm({ ...regForm, branchId: e.target.value })}
                  >
                    {branches.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.city} ({b.ifsc_code})
                      </option>
                    ))}
                  </select>
                </div>
                <div className="field">
                  <label>Opening Deposit ({regForm.currency})</label>
                  <input
                    className="input mono"
                    type="number"
                    min="0"
                    step={regForm.currency === 'JPY' ? '1' : '0.01'}
                    value={regForm.initialDeposit}
                    onChange={(e) => setRegForm({ ...regForm, initialDeposit: e.target.value })}
                  />
                </div>
              </div>

              <div className="form-grid">
                <div className="field">
                  <label>PAN Number</label>
                  <input
                    className="input mono"
                    value={regForm.panNumber}
                    onChange={(e) => setRegForm({ ...regForm, panNumber: e.target.value })}
                    placeholder="ABCDE1234F"
                  />
                </div>
                <div className="field">
                  <label>Aadhaar Last 4</label>
                  <input
                    className="input mono"
                    value={regForm.nationalId}
                    onChange={(e) => setRegForm({ ...regForm, nationalId: e.target.value })}
                    placeholder="XXXX-XXXX-1234"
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
