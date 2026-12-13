import React, { useEffect, useState } from 'react';
import {
  PlusCircle,
  Send,
  Copy,
  Check,
  CreditCard,
  Eye,
  EyeOff,
  Snowflake,
  Unlock,
  Search,
  Download,
  UserPlus,
  Trash2,
  ShieldCheck,
  ArrowUpRight,
  ArrowDownLeft,
  Building
} from 'lucide-react';
import {
  apiFetch,
  formatAccountNumber,
  formatCardNumber,
  formatCurrency,
  formatDateTime
} from '../api';

export default function CustomerPortal({ user, activeTab, setActiveTab, onOpenReceipt }) {
  const [dashboard, setDashboard] = useState(null);
  const [branches, setBranches] = useState([]);
  const [loading, setLoading] = useState(true);
  const [banner, setBanner] = useState({ type: '', text: '' });
  const [copiedId, setCopiedId] = useState('');

  // Deposit form
  const [depAccountId, setDepAccountId] = useState('');
  const [depAmount, setDepAmount] = useState('500');
  const [depRail, setDepRail] = useState('ACH');
  const [depDesc, setDepDesc] = useState('');
  const [submitting, setSubmitting] = useState(false);

  // Transfer form
  const [trFromId, setTrFromId] = useState('');
  const [trToNumber, setTrToNumber] = useState('');
  const [trAmount, setTrAmount] = useState('');
  const [trRail, setTrRail] = useState('INTERNAL');
  const [trDesc, setTrDesc] = useState('');
  const [verifiedRecipient, setVerifiedRecipient] = useState(null);
  const [verifyError, setVerifyError] = useState('');

  // Open new account modal
  const [showNewAccount, setShowNewAccount] = useState(false);
  const [newAccType, setNewAccType] = useState('savings');
  const [newAccName, setNewAccName] = useState('');
  const [newAccBranch, setNewAccBranch] = useState('1');
  const [justCreatedAcc, setJustCreatedAcc] = useState(null);

  // Cards & Beneficiaries
  const [revealedCards, setRevealedCards] = useState({});
  const [benNickname, setBenNickname] = useState('');
  const [benAccNum, setBenAccNum] = useState('');

  // History filters
  const [txSearch, setTxSearch] = useState('');
  const [txStatusFilter, setTxStatusFilter] = useState('all');

  async function loadDashboard() {
    try {
      const [dashRes, branchRes] = await Promise.all([
        apiFetch('/api/customer/dashboard'),
        apiFetch('/api/branches')
      ]);
      setDashboard(dashRes);
      setBranches(branchRes.branches || []);
      if (dashRes.accounts.length > 0) {
        setDepAccountId((prev) => prev || String(dashRes.accounts[0].id));
        setTrFromId((prev) => prev || String(dashRes.accounts[0].id));
      }
    } catch (err) {
      setBanner({ type: 'error', text: err.message });
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadDashboard();
  }, []);

  function copyAccountNum(accNum) {
    navigator.clipboard?.writeText(accNum);
    setCopiedId(accNum);
    setTimeout(() => setCopiedId(''), 1800);
  }

  async function handleVerifyRecipient(overrideNumber) {
    const num = (overrideNumber ?? trToNumber).replace(/\s+/g, '');
    setVerifiedRecipient(null);
    setVerifyError('');
    if (!num) return;
    try {
      const res = await apiFetch(`/api/customer/lookup-account?accountNumber=${encodeURIComponent(num)}`);
      setVerifiedRecipient(res.account);
    } catch (err) {
      setVerifyError(err.message);
    }
  }

  async function handleDeposit(e) {
    e.preventDefault();
    setBanner({ type: '', text: '' });
    const cents = Math.round(Number(depAmount) * 100);
    if (!Number.isFinite(cents) || cents <= 0) {
      setBanner({ type: 'error', text: 'Enter a valid positive dollar amount.' });
      return;
    }
    setSubmitting(true);
    try {
      const res = await apiFetch('/api/customer/deposit', {
        method: 'POST',
        body: JSON.stringify({
          accountId: Number(depAccountId),
          amountCents: cents,
          rail: depRail,
          description: depDesc
        })
      });
      setBanner({
        type: 'success',
        text: `Added ${formatCurrency(cents)} successfully! Reference: ${res.transaction.reference_id}`
      });
      setDepDesc('');
      await loadDashboard();
    } catch (err) {
      setBanner({ type: 'error', text: err.message });
    } finally {
      setSubmitting(false);
    }
  }

  async function handleTransfer(e) {
    e.preventDefault();
    setBanner({ type: '', text: '' });
    const cents = Math.round(Number(trAmount) * 100);
    if (!Number.isFinite(cents) || cents <= 0) {
      setBanner({ type: 'error', text: 'Enter a valid positive transfer amount.' });
      return;
    }
    setSubmitting(true);
    try {
      const res = await apiFetch('/api/customer/transfer', {
        method: 'POST',
        body: JSON.stringify({
          fromAccountId: Number(trFromId),
          toAccountNumber: trToNumber,
          amountCents: cents,
          rail: trRail,
          description: trDesc
        })
      });
      const txn = res.transaction;
      if (txn.status === 'pending_review') {
        setBanner({
          type: 'warn',
          text: `Transfer ${txn.reference_id} for ${formatCurrency(cents)} placed in Bank Officer compliance review (funds held until approved).`
        });
      } else {
        setBanner({
          type: 'success',
          text: `Transfer completed! ${formatCurrency(cents)} sent. Reference: ${txn.reference_id}`
        });
      }
      setTrAmount('');
      setTrDesc('');
      await loadDashboard();
    } catch (err) {
      setBanner({ type: 'error', text: err.message });
    } finally {
      setSubmitting(false);
    }
  }

  async function handleOpenAccount(e) {
    e.preventDefault();
    setSubmitting(true);
    setBanner({ type: '', text: '' });
    try {
      const res = await apiFetch('/api/customer/accounts', {
        method: 'POST',
        body: JSON.stringify({
          accountType: newAccType,
          accountName: newAccName,
          branchId: Number(newAccBranch)
        })
      });
      setJustCreatedAcc(res.account);
      setNewAccName('');
      await loadDashboard();
    } catch (err) {
      setBanner({ type: 'error', text: err.message });
    } finally {
      setSubmitting(false);
    }
  }

  async function handleToggleCardFreeze(cardId) {
    try {
      await apiFetch(`/api/customer/cards/${cardId}/toggle-freeze`, { method: 'POST' });
      await loadDashboard();
    } catch (err) {
      setBanner({ type: 'error', text: err.message });
    }
  }

  async function handleAddBeneficiary(e) {
    e.preventDefault();
    setBanner({ type: '', text: '' });
    try {
      await apiFetch('/api/customer/beneficiaries', {
        method: 'POST',
        body: JSON.stringify({ nickname: benNickname, accountNumber: benAccNum })
      });
      setBenNickname('');
      setBenAccNum('');
      setBanner({ type: 'success', text: 'Beneficiary verified and saved.' });
      await loadDashboard();
    } catch (err) {
      setBanner({ type: 'error', text: err.message });
    }
  }

  async function handleDeleteBeneficiary(id) {
    await apiFetch(`/api/customer/beneficiaries/${id}`, { method: 'DELETE' });
    await loadDashboard();
  }

  function exportCsv() {
    if (!dashboard?.transactions) return;
    const headers = ['Reference', 'Date', 'Type', 'Rail', 'From Account', 'To Account', 'Amount USD', 'Fee USD', 'Status', 'Description'];
    const rows = dashboard.transactions.map((t) => [
      t.reference_id,
      t.created_at,
      t.type,
      t.rail,
      t.from_account_number || '',
      t.to_account_number || '',
      (t.amount_cents / 100).toFixed(2),
      (t.fee_cents / 100).toFixed(2),
      t.status,
      `"${(t.description || '').replace(/"/g, '""')}"`
    ]);
    const csv = [headers.join(','), ...rows.map((r) => r.join(','))].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `meridian-statement-${new Date().toISOString().slice(0, 10)}.csv`;
    link.click();
    URL.revokeObjectURL(url);
  }

  if (loading || !dashboard) {
    return <div style={{ color: 'var(--text-muted)' }}>Loading your accounts...</div>;
  }

  const { accounts, cards, beneficiaries, transactions, settings } = dashboard;
  const myAccountIds = new Set(accounts.map((a) => a.id));
  const totalBalanceCents = accounts.reduce((s, a) => s + a.balance_cents, 0);
  const totalAvailableCents = accounts.reduce((s, a) => s + a.available_cents, 0);

  const filteredTxns = transactions.filter((t) => {
    if (txStatusFilter !== 'all' && t.status !== txStatusFilter) return false;
    if (!txSearch.trim()) return true;
    const q = txSearch.toLowerCase();
    return (
      t.reference_id.toLowerCase().includes(q) ||
      (t.description || '').toLowerCase().includes(q) ||
      (t.from_account_number || '').includes(q) ||
      (t.to_account_number || '').includes(q) ||
      (t.from_owner_name || '').toLowerCase().includes(q) ||
      (t.to_owner_name || '').toLowerCase().includes(q)
    );
  });

  function renderTxnRow(t) {
    const isDebit = myAccountIds.has(t.from_account_id) && !myAccountIds.has(t.to_account_id);
    const isSelfMove = myAccountIds.has(t.from_account_id) && myAccountIds.has(t.to_account_id);
    const counterparty = isSelfMove
      ? `${t.from_account_name} → ${t.to_account_name}`
      : isDebit
      ? `${t.to_owner_name || t.to_account_name || 'External'} (${formatAccountNumber(t.to_account_number)})`
      : `${t.from_owner_name || t.from_account_name || 'Deposit'} (${formatAccountNumber(t.from_account_number)})`;

    return (
      <tr key={t.id} style={{ cursor: 'pointer' }} onClick={() => onOpenReceipt(t.id)}>
        <td>
          <div className="mono" style={{ fontWeight: 600, fontSize: 12.5 }}>{t.reference_id}</div>
          <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>{formatDateTime(t.created_at)}</div>
        </td>
        <td>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span
              style={{
                width: 28,
                height: 28,
                borderRadius: 8,
                display: 'grid',
                placeItems: 'center',
                background: isSelfMove ? 'var(--primary-soft)' : isDebit ? 'var(--danger-soft)' : 'var(--emerald-soft)',
                color: isSelfMove ? 'var(--primary)' : isDebit ? 'var(--danger)' : 'var(--emerald)'
              }}
            >
              {isDebit ? <ArrowUpRight size={15} /> : <ArrowDownLeft size={15} />}
            </span>
            <div>
              <div style={{ fontWeight: 600 }}>{t.description || t.type.replace('_', ' ')}</div>
              <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>{counterparty}</div>
            </div>
          </div>
        </td>
        <td>
          <span className="badge badge-slate">{t.rail}</span>
        </td>
        <td>
          <span
            className={`badge ${
              t.status === 'completed'
                ? 'badge-green'
                : t.status === 'pending_review'
                ? 'badge-amber'
                : 'badge-red'
            }`}
          >
            {t.status.replace('_', ' ')}
          </span>
        </td>
        <td
          className="mono"
          style={{
            fontWeight: 700,
            textAlign: 'right',
            color: isSelfMove ? 'var(--text)' : isDebit ? 'var(--danger)' : 'var(--emerald)'
          }}
        >
          {isSelfMove ? '' : isDebit ? '-' : '+'}
          {formatCurrency(t.amount_cents)}
          {t.fee_cents > 0 && (
            <div style={{ fontSize: 11, fontWeight: 400, color: 'var(--text-muted)' }}>
              Fee: {formatCurrency(t.fee_cents)}
            </div>
          )}
        </td>
      </tr>
    );
  }

  return (
    <div>
      {banner.text && (
        <div className={`alert ${banner.type === 'error' ? 'alert-error' : banner.type === 'warn' ? 'alert-warn' : 'alert-success'}`}>
          <span style={{ flex: 1 }}>{banner.text}</span>
          <button className="btn btn-ghost btn-sm" onClick={() => setBanner({ type: '', text: '' })}>Dismiss</button>
        </div>
      )}

      {activeTab === 'overview' && (
        <>
          <div className="kpi-grid">
            <div className="kpi-card">
              <div className="kpi-label">Total Consolidated Balance</div>
              <div className="kpi-value mono">{formatCurrency(totalBalanceCents)}</div>
              <div className="kpi-meta">Across {accounts.length} active deposit account(s)</div>
            </div>
            <div className="kpi-card">
              <div className="kpi-label">Available to Spend / Transfer</div>
              <div className="kpi-value mono" style={{ color: 'var(--emerald)' }}>
                {formatCurrency(totalAvailableCents)}
              </div>
              <div className="kpi-meta">
                {totalBalanceCents > totalAvailableCents
                  ? `${formatCurrency(totalBalanceCents - totalAvailableCents)} currently on compliance hold`
                  : 'All funds cleared & available'}
              </div>
            </div>
            <div className="kpi-card">
              <div className="kpi-label">KYC Verification Tier</div>
              <div className="kpi-value" style={{ fontSize: 20, display: 'flex', alignItems: 'center', gap: 8 }}>
                <ShieldCheck size={20} color={user.kyc_status === 'verified' ? '#059669' : '#d97706'} />
                <span style={{ textTransform: 'capitalize' }}>{user.kyc_status}</span>
              </div>
              <div className="kpi-meta">
                Savings APY: {(settings.savingsApyBps / 100).toFixed(2)}% • Wire Review ≥ {formatCurrency(settings.highValueThresholdCents)}
              </div>
            </div>
            <div className="kpi-card" style={{ display: 'flex', flexDirection: 'column', justifyContent: 'space-between' }}>
              <div className="kpi-label">Quick Actions</div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <button className="btn btn-emerald btn-sm" onClick={() => setActiveTab('deposit')}>
                  <PlusCircle size={14} /> Add Money
                </button>
                <button className="btn btn-primary btn-sm" onClick={() => setActiveTab('transfer')}>
                  <Send size={14} /> Transfer
                </button>
                <button className="btn btn-outline btn-sm" onClick={() => { setJustCreatedAcc(null); setShowNewAccount(true); }}>
                  + New Account
                </button>
              </div>
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 }}>
            <h3 style={{ margin: 0, fontSize: 16 }}>Your Bank Accounts</h3>
            <button
              className="btn btn-outline btn-sm"
              onClick={() => {
                setJustCreatedAcc(null);
                setShowNewAccount(true);
              }}
            >
              <PlusCircle size={14} /> Open Checking / Savings Account
            </button>
          </div>

          <div className="accounts-grid">
            {accounts.map((acc) => {
              const limitPct = Math.min(100, Math.round((acc.daily_used_cents / Math.max(1, acc.daily_limit_cents)) * 100));
              return (
                <div key={acc.id} className={`account-card ${acc.status === 'frozen' ? 'frozen' : ''}`}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
                    <div>
                      <div style={{ fontWeight: 700, fontSize: 16 }}>{acc.account_name}</div>
                      <div style={{ fontSize: 12, color: 'var(--text-muted)', textTransform: 'capitalize' }}>
                        {acc.account_type} • {acc.branch_name}
                      </div>
                    </div>
                    <span className={`badge ${acc.status === 'active' ? 'badge-green' : 'badge-red'}`}>
                      {acc.status}
                    </span>
                  </div>

                  <div>
                    <div style={{ fontSize: 11.5, color: 'var(--text-muted)', marginBottom: 4 }}>Unique Account Number</div>
                    <div className="acc-num-pill">
                      <span className="mono" style={{ fontWeight: 600 }}>{formatAccountNumber(acc.account_number)}</span>
                      <button
                        className="btn btn-ghost btn-sm"
                        style={{ padding: 2 }}
                        onClick={() => copyAccountNum(acc.account_number)}
                        title="Copy Account Number"
                      >
                        {copiedId === acc.account_number ? <Check size={14} color="#059669" /> : <Copy size={14} />}
                      </button>
                    </div>
                  </div>

                  <div>
                    <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>Ledger Balance</div>
                    <div className="mono" style={{ fontSize: 26, fontWeight: 700 }}>{formatCurrency(acc.balance_cents)}</div>
                    <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                      Available: <span className="mono">{formatCurrency(acc.available_cents)}</span> • Routing:{' '}
                      <span className="mono">{acc.routing_number}</span>
                    </div>
                  </div>

                  <div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11.5, color: 'var(--text-muted)', marginBottom: 5 }}>
                      <span>Daily Transfer Limit Used</span>
                      <span className="mono">
                        {formatCurrency(acc.daily_used_cents)} / {formatCurrency(acc.daily_limit_cents)}
                      </span>
                    </div>
                    <div className="progress-track">
                      <div className="progress-fill" style={{ width: `${limitPct}%` }} />
                    </div>
                  </div>

                  <div style={{ display: 'flex', gap: 8 }}>
                    <button
                      className="btn btn-outline btn-sm"
                      style={{ flex: 1 }}
                      onClick={() => {
                        setDepAccountId(String(acc.id));
                        setActiveTab('deposit');
                      }}
                    >
                      <PlusCircle size={13} /> Add Money
                    </button>
                    <button
                      className="btn btn-primary btn-sm"
                      style={{ flex: 1 }}
                      onClick={() => {
                        setTrFromId(String(acc.id));
                        setActiveTab('transfer');
                      }}
                    >
                      <Send size={13} /> Send
                    </button>
                  </div>
                </div>
              );
            })}
          </div>

          <div className="panel">
            <div className="panel-header">
              <h3 className="panel-title">Recent Transactions</h3>
              <button className="btn btn-outline btn-sm" onClick={() => setActiveTab('history')}>
                View Full Ledger
              </button>
            </div>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Reference / Date</th>
                    <th>Description & Counterparty</th>
                    <th>Rail</th>
                    <th>Status</th>
                    <th style={{ textAlign: 'right' }}>Amount</th>
                  </tr>
                </thead>
                <tbody>
                  {transactions.slice(0, 8).map(renderTxnRow)}
                  {transactions.length === 0 && (
                    <tr>
                      <td colSpan={5} style={{ textAlign: 'center', color: 'var(--text-muted)', padding: 28 }}>
                        No transactions yet. Use "Add Money" to fund your account!
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}

      {activeTab === 'deposit' && (
        <div className="two-col">
          <div className="panel">
            <div className="panel-header">
              <h3 className="panel-title">
                <PlusCircle size={18} color="#059669" /> Add Money (Self-Service Deposit)
              </h3>
            </div>
            <div className="panel-body">
              <form onSubmit={handleDeposit}>
                <div className="field">
                  <label>Destination Meridian Account</label>
                  <select className="select" value={depAccountId} onChange={(e) => setDepAccountId(e.target.value)}>
                    {accounts.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.account_name} ({formatAccountNumber(a.account_number)}) — {formatCurrency(a.balance_cents)}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="field">
                  <label>Funding Source / Rail</label>
                  <select className="select" value={depRail} onChange={(e) => setDepRail(e.target.value)}>
                    <option value="ACH">ACH Instant Bank Transfer ($0 Fee)</option>
                    <option value="CARD">Linked Debit Card Top-Up ($0 Fee)</option>
                    <option value="EXTERNAL_BANK">External Linked Bank Account ($0 Fee)</option>
                  </select>
                </div>

                <div className="field">
                  <label>Deposit Amount (USD)</label>
                  <input
                    className="input mono"
                    type="number"
                    min="1"
                    max="500000"
                    step="0.01"
                    required
                    value={depAmount}
                    onChange={(e) => setDepAmount(e.target.value)}
                  />
                  <div style={{ display: 'flex', gap: 8, marginTop: 6, flexWrap: 'wrap' }}>
                    {[100, 500, 1000, 5000, 15000].map((preset) => (
                      <button
                        key={preset}
                        type="button"
                        className="btn btn-outline btn-sm mono"
                        onClick={() => setDepAmount(String(preset))}
                      >
                        +${preset.toLocaleString()}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="field">
                  <label>Memo / Reference Note (Optional)</label>
                  <input
                    className="input"
                    value={depDesc}
                    onChange={(e) => setDepDesc(e.target.value)}
                    placeholder="e.g. Payroll top-up or Savings deposit"
                  />
                </div>

                <button className="btn btn-emerald" style={{ width: '100%', padding: 11 }} disabled={submitting}>
                  {submitting ? 'Settling Deposit...' : `Deposit ${formatCurrency(Math.round((Number(depAmount) || 0) * 100))}`}
                </button>
              </form>
            </div>
          </div>

          <div className="panel">
            <div className="panel-header">
              <h3 className="panel-title">How Deposits Work in Core Ledger</h3>
            </div>
            <div className="panel-body" style={{ fontSize: 13.5, color: 'var(--text-secondary)', lineHeight: 1.65 }}>
              <p style={{ marginTop: 0 }}>
                Every deposit creates an atomic double-entry posting:
              </p>
              <ul style={{ paddingLeft: 18 }}>
                <li><strong>Debit:</strong> <span className="mono">GL-EXT-CLEARING</span> (External Settlement Receivable)</li>
                <li><strong>Credit:</strong> Your selected customer account</li>
              </ul>
              <p>
                Need to deposit physical cash? Visit the <strong>Bank Side (Teller Desk)</strong> logged in as{' '}
                <span className="mono">teller@meridianbank.com</span> to process an over-the-counter branch cash deposit against{' '}
                <span className="mono">GL-CASH-VAULT</span>!
              </p>
            </div>
          </div>
        </div>
      )}

      {activeTab === 'transfer' && (
        <div className="two-col">
          <div className="panel">
            <div className="panel-header">
              <h3 className="panel-title">
                <Send size={18} color="#1d4ed8" /> Transfer Money (Account-to-Account)
              </h3>
            </div>
            <div className="panel-body">
              <form onSubmit={handleTransfer}>
                <div className="field">
                  <label>From Your Account</label>
                  <select className="select" value={trFromId} onChange={(e) => setTrFromId(e.target.value)}>
                    {accounts.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.account_name} ({formatAccountNumber(a.account_number)}) — Avail: {formatCurrency(a.available_cents)}
                      </option>
                    ))}
                  </select>
                </div>

                {accounts.length > 1 && (
                  <div style={{ marginBottom: 14 }}>
                    <div style={{ fontSize: 12, color: 'var(--text-muted)', marginBottom: 6 }}>Quick Own-Account Transfer:</div>
                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                      {accounts
                        .filter((a) => String(a.id) !== trFromId)
                        .map((a) => (
                          <button
                            key={a.id}
                            type="button"
                            className="btn btn-outline btn-sm"
                            onClick={() => {
                              setTrToNumber(a.account_number);
                              handleVerifyRecipient(a.account_number);
                            }}
                          >
                            {a.account_name} ({a.account_number.slice(-4)})
                          </button>
                        ))}
                    </div>
                  </div>
                )}

                <div className="field">
                  <label>Recipient Unique Account Number</label>
                  <div style={{ display: 'flex', gap: 8 }}>
                    <input
                      className="input mono"
                      required
                      value={trToNumber}
                      onChange={(e) => {
                        setTrToNumber(e.target.value);
                        setVerifiedRecipient(null);
                        setVerifyError('');
                      }}
                      placeholder="12-digit account number (e.g. 1002...)"
                    />
                    <button
                      type="button"
                      className="btn btn-outline"
                      onClick={() => handleVerifyRecipient()}
                    >
                      Verify
                    </button>
                  </div>
                  {verifiedRecipient && (
                    <div className="alert alert-success" style={{ marginTop: 8, marginBottom: 0, padding: '8px 12px', fontSize: 12.5 }}>
                      <Check size={16} />
                      <span>
                        Verified: <strong>{verifiedRecipient.owner_name}</strong> — {verifiedRecipient.account_name} (
                        {verifiedRecipient.account_type}, {verifiedRecipient.branch_name}) [{verifiedRecipient.status}]
                      </span>
                    </div>
                  )}
                  {verifyError && (
                    <div className="alert alert-error" style={{ marginTop: 8, marginBottom: 0, padding: '8px 12px', fontSize: 12.5 }}>
                      {verifyError}
                    </div>
                  )}
                </div>

                <div className="form-grid">
                  <div className="field">
                    <label>Amount (USD)</label>
                    <input
                      className="input mono"
                      type="number"
                      min="0.01"
                      step="0.01"
                      required
                      value={trAmount}
                      onChange={(e) => setTrAmount(e.target.value)}
                      placeholder="250.00"
                    />
                  </div>
                  <div className="field">
                    <label>Transfer Rail</label>
                    <select className="select" value={trRail} onChange={(e) => setTrRail(e.target.value)}>
                      <option value="INTERNAL">Internal Instant Transfer ($0 Fee)</option>
                      <option value="WIRE">Priority Wire Transfer ({formatCurrency(settings.wireFeeCents)} Fee)</option>
                    </select>
                  </div>
                </div>

                <div className="field">
                  <label>Payment Description / Purpose</label>
                  <input
                    className="input"
                    value={trDesc}
                    onChange={(e) => setTrDesc(e.target.value)}
                    placeholder="e.g. Invoice #104 or Rent split"
                  />
                </div>

                {Number(trAmount) * 100 >= settings.highValueThresholdCents && (
                  <div className="alert alert-warn" style={{ fontSize: 12.5 }}>
                    Transfers of {formatCurrency(settings.highValueThresholdCents)} or more to another customer require
                    Bank Officer approval before final settlement.
                  </div>
                )}

                <button className="btn btn-primary" style={{ width: '100%', padding: 11 }} disabled={submitting}>
                  {submitting
                    ? 'Processing Transfer...'
                    : `Send ${formatCurrency(Math.round((Number(trAmount) || 0) * 100))}${
                        trRail === 'WIRE' ? ` (+ ${formatCurrency(settings.wireFeeCents)} fee)` : ''
                      }`}
                </button>
              </form>
            </div>
          </div>

          <div className="panel">
            <div className="panel-header">
              <h3 className="panel-title">Saved Beneficiaries</h3>
              <button className="btn btn-outline btn-sm" onClick={() => setActiveTab('cards')}>
                Manage Payees
              </button>
            </div>
            <div className="panel-body">
              {beneficiaries.length === 0 ? (
                <p style={{ color: 'var(--text-muted)', fontSize: 13.5, margin: 0 }}>
                  No saved beneficiaries yet. Add frequent recipients in the Cards & Payees tab.
                </p>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                  {beneficiaries.map((b) => (
                    <div
                      key={b.id}
                      style={{
                        border: '1px solid var(--border)',
                        borderRadius: 10,
                        padding: 12,
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center'
                      }}
                    >
                      <div>
                        <div style={{ fontWeight: 600 }}>{b.nickname} ({b.recipient_name})</div>
                        <div className="mono" style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                          {formatAccountNumber(b.account_number)}
                        </div>
                      </div>
                      <button
                        type="button"
                        className="btn btn-outline btn-sm"
                        onClick={() => {
                          setTrToNumber(b.account_number);
                          handleVerifyRecipient(b.account_number);
                        }}
                      >
                        Select
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {activeTab === 'cards' && (
        <div className="even-col">
          <div className="panel">
            <div className="panel-header">
              <h3 className="panel-title">
                <CreditCard size={18} color="#1d4ed8" /> Virtual Debit Cards
              </h3>
            </div>
            <div className="panel-body">
              {cards.length === 0 ? (
                <p style={{ color: 'var(--text-muted)' }}>
                  No virtual debit cards issued yet. Open a Checking or Business account to get an instant card.
                </p>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
                  {cards.map((card) => {
                    const isRevealed = Boolean(revealedCards[card.id]);
                    return (
                      <div key={card.id}>
                        <div className={`debit-card ${card.status === 'frozen' ? 'frozen' : ''}`}>
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                            <span style={{ fontSize: 13, fontWeight: 700, letterSpacing: '0.06em' }}>
                              MERIDIAN DEBIT
                            </span>
                            <span className={`badge ${card.status === 'active' ? 'badge-green' : 'badge-amber'}`}>
                              {card.status}
                            </span>
                          </div>

                          <div className="mono" style={{ fontSize: 21, letterSpacing: '0.1em', margin: '18px 0' }}>
                            {formatCardNumber(card.card_number, isRevealed)}
                          </div>

                          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12 }}>
                            <div>
                              <div style={{ opacity: 0.7, fontSize: 10 }}>CARDHOLDER</div>
                              <div style={{ fontWeight: 600 }}>{card.cardholder_name}</div>
                            </div>
                            <div>
                              <div style={{ opacity: 0.7, fontSize: 10 }}>EXPIRES</div>
                              <div className="mono">{card.expiry}</div>
                            </div>
                            <div>
                              <div style={{ opacity: 0.7, fontSize: 10 }}>CVV</div>
                              <div className="mono">{isRevealed ? card.cvv : '•••'}</div>
                            </div>
                          </div>
                        </div>

                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 10 }}>
                          <span style={{ fontSize: 12.5, color: 'var(--text-muted)' }}>
                            Linked to {card.account_name} (<span className="mono">{formatAccountNumber(card.account_number)}</span>)
                          </span>
                          <div style={{ display: 'flex', gap: 8 }}>
                            <button
                              className="btn btn-outline btn-sm"
                              onClick={() => setRevealedCards((p) => ({ ...p, [card.id]: !p[card.id] }))}
                            >
                              {isRevealed ? <EyeOff size={14} /> : <Eye size={14} />}
                              {isRevealed ? 'Hide' : 'Reveal'}
                            </button>
                            <button
                              className="btn btn-outline btn-sm"
                              onClick={() => handleToggleCardFreeze(card.id)}
                            >
                              {card.status === 'active' ? <Snowflake size={14} /> : <Unlock size={14} />}
                              {card.status === 'active' ? 'Freeze Card' : 'Unfreeze'}
                            </button>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>

          <div className="panel">
            <div className="panel-header">
              <h3 className="panel-title">
                <UserPlus size={18} color="#059669" /> Beneficiaries / Payees
              </h3>
            </div>
            <div className="panel-body">
              <form onSubmit={handleAddBeneficiary} style={{ marginBottom: 20 }}>
                <div className="form-grid">
                  <div className="field">
                    <label>Nickname</label>
                    <input
                      className="input"
                      required
                      value={benNickname}
                      onChange={(e) => setBenNickname(e.target.value)}
                      placeholder="e.g. Rent / Bob"
                    />
                  </div>
                  <div className="field">
                    <label>Meridian Account Number</label>
                    <input
                      className="input mono"
                      required
                      value={benAccNum}
                      onChange={(e) => setBenAccNum(e.target.value)}
                      placeholder="12-digit number"
                    />
                  </div>
                </div>
                <button className="btn btn-primary btn-sm">Verify & Save Payee</button>
              </form>

              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                {beneficiaries.map((b) => (
                  <div
                    key={b.id}
                    style={{
                      border: '1px solid var(--border)',
                      borderRadius: 10,
                      padding: 12,
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center'
                    }}
                  >
                    <div>
                      <div style={{ fontWeight: 600 }}>{b.nickname}</div>
                      <div style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>{b.recipient_name}</div>
                      <div className="mono" style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                        {formatAccountNumber(b.account_number)}
                      </div>
                    </div>
                    <div style={{ display: 'flex', gap: 6 }}>
                      <button
                        className="btn btn-outline btn-sm"
                        onClick={() => {
                          setTrToNumber(b.account_number);
                          handleVerifyRecipient(b.account_number);
                          setActiveTab('transfer');
                        }}
                      >
                        Send
                      </button>
                      <button className="btn btn-ghost btn-sm" onClick={() => handleDeleteBeneficiary(b.id)}>
                        <Trash2 size={14} color="#dc2626" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {activeTab === 'history' && (
        <div className="panel">
          <div className="panel-header">
            <h3 className="panel-title">Statements & Ledger History</h3>
            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
              <div style={{ position: 'relative' }}>
                <Search size={14} style={{ position: 'absolute', left: 10, top: 11, color: 'var(--text-muted)' }} />
                <input
                  className="input"
                  style={{ paddingLeft: 32, width: 230 }}
                  placeholder="Search ref, memo, account..."
                  value={txSearch}
                  onChange={(e) => setTxSearch(e.target.value)}
                />
              </div>
              <select
                className="select"
                style={{ width: 150 }}
                value={txStatusFilter}
                onChange={(e) => setTxStatusFilter(e.target.value)}
              >
                <option value="all">All Statuses</option>
                <option value="completed">Completed</option>
                <option value="pending_review">Pending Review</option>
                <option value="rejected">Rejected</option>
              </select>
              <button className="btn btn-outline btn-sm" onClick={exportCsv}>
                <Download size={14} /> Export CSV
              </button>
            </div>
          </div>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Reference / Date</th>
                  <th>Description & Counterparty</th>
                  <th>Rail</th>
                  <th>Status</th>
                  <th style={{ textAlign: 'right' }}>Amount</th>
                </tr>
              </thead>
              <tbody>
                {filteredTxns.map(renderTxnRow)}
                {filteredTxns.length === 0 && (
                  <tr>
                    <td colSpan={5} style={{ textAlign: 'center', color: 'var(--text-muted)', padding: 28 }}>
                      No matching transactions found.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {showNewAccount && (
        <div className="modal-backdrop" onClick={() => setShowNewAccount(false)}>
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            <div className="panel-header">
              <h3 className="panel-title">
                <Building size={18} color="#1d4ed8" /> Open Additional Bank Account
              </h3>
              <button className="btn btn-ghost btn-sm" onClick={() => setShowNewAccount(false)}>Close</button>
            </div>
            <div className="panel-body">
              {justCreatedAcc ? (
                <div>
                  <div className="alert alert-success">
                    New account opened! Its unique 12-digit account number has been permanently generated.
                  </div>
                  <div style={{ background: '#0f172a', color: '#fff', borderRadius: 12, padding: 18, marginBottom: 16 }}>
                    <div style={{ fontSize: 12, color: '#94a3b8' }}>{justCreatedAcc.account_name} ({justCreatedAcc.account_type})</div>
                    <div className="mono" style={{ fontSize: 22, fontWeight: 700, marginTop: 4 }}>
                      {formatAccountNumber(justCreatedAcc.account_number)}
                    </div>
                  </div>
                  <button className="btn btn-primary" style={{ width: '100%' }} onClick={() => setShowNewAccount(false)}>
                    Done
                  </button>
                </div>
              ) : (
                <form onSubmit={handleOpenAccount}>
                  <div className="field">
                    <label>Account Type</label>
                    <select className="select" value={newAccType} onChange={(e) => setNewAccType(e.target.value)}>
                      <option value="savings">High-Yield Savings ({(settings.savingsApyBps / 100).toFixed(2)}% APY)</option>
                      <option value="checking">Everyday Checking (Includes Virtual Debit Card)</option>
                      <option value="business">Business Operating (Includes Virtual Debit Card)</option>
                    </select>
                  </div>
                  <div className="field">
                    <label>Account Nickname</label>
                    <input
                      className="input"
                      value={newAccName}
                      onChange={(e) => setNewAccName(e.target.value)}
                      placeholder="e.g. Emergency Reserve"
                    />
                  </div>
                  <div className="field">
                    <label>Issuing Branch</label>
                    <select className="select" value={newAccBranch} onChange={(e) => setNewAccBranch(e.target.value)}>
                      {branches.map((b) => (
                        <option key={b.id} value={b.id}>{b.code} — {b.name} ({b.city})</option>
                      ))}
                    </select>
                  </div>
                  <button className="btn btn-primary" style={{ width: '100%' }} disabled={submitting}>
                    {submitting ? 'Generating Account...' : 'Create Account & Generate Unique Number'}
                  </button>
                </form>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
