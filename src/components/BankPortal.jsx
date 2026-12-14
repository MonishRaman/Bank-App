import React, { useEffect, useState } from 'react';
import {
  Landmark,
  Banknote,
  CheckCircle2,
  XCircle,
  Search,
  UserPlus,
  Snowflake,
  Unlock,
  ShieldAlert,
  Clock,
  Eye,
  RotateCcw
} from 'lucide-react';
import CustomerProfileModal from './CustomerProfileModal';
import {
  apiFetch,
  CURRENCY_LIST,
  convertMinor,
  formatAccountNumber,
  formatCurrency,
  formatDateTime,
  toMinorUnits
} from '../api';

export default function BankPortal({
  user,
  activeTab,
  setActiveTab,
  onOpenReceipt,
  onBadgeUpdate,
  displayCurrency = 'INR',
  numberSystem = 'indian'
}) {
  const [overview, setOverview] = useState(null);
  const [customers, setCustomers] = useState([]);
  const [branches, setBranches] = useState([]);
  const [searchQ, setSearchQ] = useState('');
  const [loading, setLoading] = useState(true);
  const [banner, setBanner] = useState({ type: '', text: '' });
  const [submitting, setSubmitting] = useState(false);

  // Teller Cash Operation
  const [tellerAccNum, setTellerAccNum] = useState('');
  const [tellerOp, setTellerOp] = useState('deposit');
  const [tellerAmount, setTellerAmount] = useState('5000');
  const [tellerDesc, setTellerDesc] = useState('');
  const [tellerLookup, setTellerLookup] = useState(null);

  // Branch Onboarding
  const [onboardForm, setOnboardForm] = useState({
    fullName: '',
    email: '',
    phone: '',
    panNumber: '',
    branchId: '1',
    accountType: 'savings',
    currency: 'INR',
    kycStatus: 'verified',
    initialCash: '10000'
  });

  const [reviewNotes, setReviewNotes] = useState({});
  const [selectedCustomerId, setSelectedCustomerId] = useState(null);
  const isOfficerOrAdmin = user.role === 'bank_officer' || user.role === 'admin';

  async function loadBankData(q = searchQ) {
    try {
      const [ov, cust, br] = await Promise.all([
        apiFetch('/api/bank/overview'),
        apiFetch(`/api/bank/customers?q=${encodeURIComponent(q)}`),
        apiFetch('/api/branches')
      ]);
      setOverview(ov);
      setCustomers(cust.customers || []);
      setBranches(br.branches || []);
      onBadgeUpdate?.(ov.summary?.pendingTransfersCount || 0);
    } catch (err) {
      setBanner({ type: 'error', text: err.message });
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadBankData('');
  }, []);

  async function lookupTellerAccount(num) {
    const clean = (num ?? tellerAccNum).replace(/\s+/g, '');
    setTellerLookup(null);
    if (!clean) return;
    try {
      const res = await apiFetch(`/api/customer/lookup-account?accountNumber=${encodeURIComponent(clean)}`);
      setTellerLookup(res.account);
    } catch (err) {
      setTellerLookup({ error: err.message });
    }
  }

  async function handleTellerSubmit(e) {
    e.preventDefault();
    setBanner({ type: '', text: '' });
    const targetCur = tellerLookup?.currency || 'INR';
    const cents = toMinorUnits(Number(tellerAmount), targetCur);
    if (!Number.isFinite(cents) || cents <= 0) {
      setBanner({ type: 'error', text: 'Enter a valid positive cash amount.' });
      return;
    }
    setSubmitting(true);
    try {
      const res = await apiFetch('/api/bank/teller/transaction', {
        method: 'POST',
        body: JSON.stringify({
          accountNumber: tellerAccNum,
          operation: tellerOp,
          amountCents: cents,
          description: tellerDesc
        })
      });
      setBanner({
        type: 'success',
        text: `Teller ${tellerOp} of ${formatCurrency(cents, targetCur, numberSystem)} settled! Ref: ${res.transaction.reference_id}`
      });
      setTellerDesc('');
      await loadBankData();
      await lookupTellerAccount(tellerAccNum);
    } catch (err) {
      setBanner({ type: 'error', text: err.message });
    } finally {
      setSubmitting(false);
    }
  }

  async function handleBranchOnboard(e) {
    e.preventDefault();
    setBanner({ type: '', text: '' });
    setSubmitting(true);
    try {
      const cashCents = onboardForm.initialCash
        ? toMinorUnits(Number(onboardForm.initialCash), onboardForm.currency)
        : 0;
      const res = await apiFetch('/api/bank/customers', {
        method: 'POST',
        body: JSON.stringify({
          ...onboardForm,
          branchId: Number(onboardForm.branchId),
          initialCashDepositCents: cashCents
        })
      });
      setBanner({
        type: 'success',
        text: `Onboarded ${res.customer.full_name}! Unique Account: ${formatAccountNumber(res.account.account_number)} [${res.account.currency}] (Balance: ${formatCurrency(res.account.balance_cents, res.account.currency, numberSystem)})`
      });
      setOnboardForm({
        fullName: '',
        email: '',
        phone: '',
        panNumber: '',
        branchId: '1',
        accountType: 'savings',
        currency: 'INR',
        kycStatus: 'verified',
        initialCash: '10000'
      });
      await loadBankData();
    } catch (err) {
      setBanner({ type: 'error', text: err.message });
    } finally {
      setSubmitting(false);
    }
  }

  async function handleReview(txnId, decision) {
    setBanner({ type: '', text: '' });
    try {
      const res = await apiFetch(`/api/bank/transactions/${txnId}/review`, {
        method: 'POST',
        body: JSON.stringify({ decision, note: reviewNotes[txnId] || '' })
      });
      setBanner({
        type: decision === 'approve' ? 'success' : 'warn',
        text: `Transaction ${res.transaction.reference_id} marked ${res.transaction.status}.`
      });
      await loadBankData();
    } catch (err) {
      setBanner({ type: 'error', text: err.message });
    }
  }

  async function handleAccountStatus(accountId, nextStatus) {
    setBanner({ type: '', text: '' });
    try {
      await apiFetch(`/api/bank/accounts/${accountId}/status`, {
        method: 'POST',
        body: JSON.stringify({ status: nextStatus })
      });
      setBanner({ type: 'success', text: `Account status updated to ${nextStatus}.` });
      await loadBankData();
    } catch (err) {
      setBanner({ type: 'error', text: err.message });
    }
  }

  async function handleKycChange(userId, kycStatus) {
    setBanner({ type: '', text: '' });
    try {
      await apiFetch(`/api/bank/users/${userId}/kyc`, {
        method: 'POST',
        body: JSON.stringify({ kycStatus })
      });
      setBanner({ type: 'success', text: `Customer KYC tier updated to ${kycStatus}.` });
      await loadBankData();
    } catch (err) {
      setBanner({ type: 'error', text: err.message });
    }
  }

  async function handleReverseTransaction(e, txn) {
    e.stopPropagation();
    const reason = window.prompt(`Reverse transfer ${txn.reference_id}? Enter reason (optional):`, 'Bank Officer reversal');
    if (reason === null) return;
    setBanner({ type: '', text: '' });
    try {
      await apiFetch(`/api/bank/transactions/${txn.id}/reverse`, {
        method: 'POST',
        body: JSON.stringify({ reason })
      });
      setBanner({ type: 'warn', text: `Transaction ${txn.reference_id} reversed and double-entry offset posted.` });
      await loadBankData();
    } catch (err) {
      setBanner({ type: 'error', text: err.message });
    }
  }

  if (loading || !overview) {
    return <div style={{ color: 'var(--text-muted)' }}>Loading Bank Operations console...</div>;
  }

  const rates = overview.ratesToInr || {};
  const glByNum = Object.fromEntries(overview.glAccounts.map((g) => [g.account_number, g]));
  const vaultCashInr = glByNum['GL-CASH-VAULT']?.balance_cents || 0;
  const feeRevenueInr = glByNum['GL-FEE-INCOME']?.balance_cents || 0;
  const extClearingInr = glByNum['GL-EXT-CLEARING']?.balance_cents || 0;

  const showConverted = (inrPaise) =>
    formatCurrency(convertMinor(inrPaise, 'INR', displayCurrency, rates), displayCurrency, numberSystem);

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
              <div className="kpi-label">RBI & Branch Vault Cash ({displayCurrency})</div>
              <div className="kpi-value mono">{showConverted(vaultCashInr)}</div>
              <div className="kpi-meta"><span className="mono">GL-CASH-VAULT</span> (INR Reserve)</div>
            </div>
            <div className="kpi-card">
              <div className="kpi-label">Total Customer Deposits ({displayCurrency})</div>
              <div className="kpi-value mono" style={{ color: 'var(--primary)' }}>
                {showConverted(overview.summary.total_customer_deposits_cents)}
              </div>
              <div className="kpi-meta">
                {overview.summary.active_accounts} active • {overview.summary.frozen_accounts} frozen accounts
              </div>
            </div>
            <div className="kpi-card">
              <div className="kpi-label">RTGS / Wire Fee Revenue</div>
              <div className="kpi-value mono" style={{ color: 'var(--emerald)' }}>
                {showConverted(feeRevenueInr)}
              </div>
              <div className="kpi-meta">NPCI Clearing: <span className="mono">{showConverted(extClearingInr)}</span></div>
            </div>
            <div className="kpi-card">
              <div className="kpi-label">Compliance Approval Queue</div>
              <div className="kpi-value mono" style={{ color: overview.summary.pendingTransfersCount > 0 ? 'var(--amber)' : 'var(--text)' }}>
                {overview.summary.pendingTransfersCount}
              </div>
              <div className="kpi-meta">
                <button className="btn btn-outline btn-sm" style={{ marginTop: 4 }} onClick={() => setActiveTab('approvals')}>
                  Open Approval Queue
                </button>
              </div>
            </div>
          </div>

          <div className="panel">
            <div className="panel-header">
              <h3 className="panel-title">
                <Landmark size={18} color="#1d4ed8" /> Bank Internal General Ledger (GL) Accounts
              </h3>
            </div>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>GL Account #</th>
                    <th>Account Name</th>
                    <th>Currency</th>
                    <th>Classification</th>
                    <th style={{ textAlign: 'right' }}>Current Balance</th>
                  </tr>
                </thead>
                <tbody>
                  {overview.glAccounts.map((gl) => (
                    <tr key={gl.id}>
                      <td className="mono" style={{ fontWeight: 600 }}>{gl.account_number}</td>
                      <td style={{ fontWeight: 600 }}>{gl.account_name}</td>
                      <td><span className="badge badge-blue mono">{gl.currency}</span></td>
                      <td><span className="badge badge-purple">{gl.account_type.replace('_', ' ')}</span></td>
                      <td className="mono" style={{ textAlign: 'right', fontWeight: 700 }}>
                        {formatCurrency(gl.balance_cents, gl.currency, numberSystem)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div className="panel">
            <div className="panel-header">
              <h3 className="panel-title">Latest Bank-Wide Transactions</h3>
              <button className="btn btn-outline btn-sm" onClick={() => setActiveTab('transactions')}>
                View All
              </button>
            </div>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>UTR / Reference</th>
                    <th>From → To</th>
                    <th>Rail</th>
                    <th>Status</th>
                    <th style={{ textAlign: 'right' }}>Amount</th>
                  </tr>
                </thead>
                <tbody>
                  {overview.recentTransactions.slice(0, 10).map((t) => (
                    <tr key={t.id} style={{ cursor: 'pointer' }} onClick={() => onOpenReceipt(t.id)}>
                      <td>
                        <div className="mono" style={{ fontWeight: 600, fontSize: 12.5 }}>{t.reference_id}</div>
                        <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>{formatDateTime(t.created_at)}</div>
                      </td>
                      <td>
                        <div style={{ fontWeight: 600, fontSize: 13 }}>
                          {t.from_owner_name || t.from_account_name} → {t.to_owner_name || t.to_account_name}
                        </div>
                        <div className="mono" style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                          {formatAccountNumber(t.from_account_number)} → {formatAccountNumber(t.to_account_number)}
                        </div>
                      </td>
                      <td><span className="badge badge-slate">{t.rail}</span></td>
                      <td>
                        <span className={`badge ${t.status === 'completed' ? 'badge-green' : t.status === 'pending_review' ? 'badge-amber' : 'badge-red'}`}>
                          {t.status.replace('_', ' ')}
                        </span>
                      </td>
                      <td className="mono" style={{ textAlign: 'right', fontWeight: 700 }}>
                        {formatCurrency(t.amount_cents, t.currency || 'INR', numberSystem)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}

      {activeTab === 'teller' && (
        <div className="even-col">
          <div className="panel">
            <div className="panel-header">
              <h3 className="panel-title">
                <Banknote size={18} color="#059669" /> Over-the-Counter Cash Deposit / Withdrawal
              </h3>
            </div>
            <div className="panel-body">
              <form onSubmit={handleTellerSubmit}>
                <div className="field">
                  <label>Customer Unique Account Number</label>
                  <div style={{ display: 'flex', gap: 8 }}>
                    <input
                      className="input mono"
                      required
                      value={tellerAccNum}
                      onChange={(e) => {
                        setTellerAccNum(e.target.value);
                        setTellerLookup(null);
                      }}
                      placeholder="12-digit account number"
                    />
                    <button type="button" className="btn btn-outline" onClick={() => lookupTellerAccount()}>
                      Lookup
                    </button>
                  </div>
                  {tellerLookup && !tellerLookup.error && (
                    <div className="alert alert-info" style={{ marginTop: 8, marginBottom: 0, padding: '8px 12px', fontSize: 12.5 }}>
                      Holder: <strong>{tellerLookup.owner_name}</strong> ({tellerLookup.account_name} • <strong>{tellerLookup.currency}</strong>, {tellerLookup.status})
                    </div>
                  )}
                  {tellerLookup?.error && (
                    <div className="alert alert-error" style={{ marginTop: 8, marginBottom: 0, padding: '8px 12px', fontSize: 12.5 }}>
                      {tellerLookup.error}
                    </div>
                  )}
                </div>

                <div className="form-grid">
                  <div className="field">
                    <label>Teller Operation</label>
                    <select className="select" value={tellerOp} onChange={(e) => setTellerOp(e.target.value)}>
                      <option value="deposit">Cash Deposit (Credit Customer)</option>
                      <option value="withdrawal">Cash Withdrawal (Debit Customer)</option>
                    </select>
                  </div>
                  <div className="field">
                    <label>Cash Amount ({tellerLookup?.currency || 'INR'})</label>
                    <input
                      className="input mono"
                      type="number"
                      min="1"
                      step={tellerLookup?.currency === 'JPY' ? '1' : '0.01'}
                      required
                      value={tellerAmount}
                      onChange={(e) => setTellerAmount(e.target.value)}
                    />
                  </div>
                </div>

                <div className="field">
                  <label>Teller Slip Note</label>
                  <input
                    className="input"
                    value={tellerDesc}
                    onChange={(e) => setTellerDesc(e.target.value)}
                    placeholder="e.g. Verified cash bundle at Counter #2"
                  />
                </div>

                <button className="btn btn-emerald" style={{ width: '100%' }} disabled={submitting}>
                  {submitting ? 'Posting to Vault...' : `Post Cash ${tellerOp === 'deposit' ? 'Deposit' : 'Withdrawal'}`}
                </button>
              </form>
            </div>
          </div>

          <div className="panel">
            <div className="panel-header">
              <h3 className="panel-title">
                <UserPlus size={18} color="#1d4ed8" /> Branch Customer Onboarding
              </h3>
            </div>
            <div className="panel-body">
              <form onSubmit={handleBranchOnboard}>
                <div className="form-grid">
                  <div className="field">
                    <label>Customer Legal Name *</label>
                    <input
                      className="input"
                      required
                      value={onboardForm.fullName}
                      onChange={(e) => setOnboardForm({ ...onboardForm, fullName: e.target.value })}
                    />
                  </div>
                  <div className="field">
                    <label>Email *</label>
                    <input
                      className="input"
                      type="email"
                      required
                      value={onboardForm.email}
                      onChange={(e) => setOnboardForm({ ...onboardForm, email: e.target.value })}
                    />
                  </div>
                </div>

                <div className="form-grid">
                  <div className="field">
                    <label>Account Type</label>
                    <select
                      className="select"
                      value={onboardForm.accountType}
                      onChange={(e) => setOnboardForm({ ...onboardForm, accountType: e.target.value })}
                    >
                      <option value="savings">Savings Account</option>
                      <option value="checking">Current Account</option>
                      <option value="business">Business Operating</option>
                    </select>
                  </div>
                  <div className="field">
                    <label>Currency</label>
                    <select
                      className="select"
                      value={onboardForm.currency}
                      onChange={(e) => setOnboardForm({ ...onboardForm, currency: e.target.value })}
                    >
                      {CURRENCY_LIST.map((c) => (
                        <option key={c.code} value={c.code}>
                          {c.code} ({c.symbol}) {c.primary ? '★ Primary' : ''}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div className="form-grid">
                  <div className="field">
                    <label>Branch (IFSC)</label>
                    <select
                      className="select"
                      value={onboardForm.branchId}
                      onChange={(e) => setOnboardForm({ ...onboardForm, branchId: e.target.value })}
                    >
                      {branches.map((b) => (
                        <option key={b.id} value={b.id}>{b.city} — {b.ifsc_code}</option>
                      ))}
                    </select>
                  </div>
                  <div className="field">
                    <label>PAN Number</label>
                    <input
                      className="input mono"
                      value={onboardForm.panNumber}
                      onChange={(e) => setOnboardForm({ ...onboardForm, panNumber: e.target.value })}
                      placeholder="ABCDE1234F"
                    />
                  </div>
                </div>

                <div className="form-grid">
                  <div className="field">
                    <label>In-Person KYC Tier</label>
                    <select
                      className="select"
                      value={onboardForm.kycStatus}
                      onChange={(e) => setOnboardForm({ ...onboardForm, kycStatus: e.target.value })}
                    >
                      <option value="verified">Verified (₹25L Daily Limit)</option>
                      <option value="standard">Standard (₹1L Daily Limit)</option>
                    </select>
                  </div>
                  <div className="field">
                    <label>Opening Cash ({onboardForm.currency})</label>
                    <input
                      className="input mono"
                      type="number"
                      min="0"
                      step={onboardForm.currency === 'JPY' ? '1' : '0.01'}
                      value={onboardForm.initialCash}
                      onChange={(e) => setOnboardForm({ ...onboardForm, initialCash: e.target.value })}
                    />
                  </div>
                </div>

                <button className="btn btn-primary" style={{ width: '100%' }} disabled={submitting}>
                  Open Branch Account & Generate Number
                </button>
                <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 8 }}>
                  Default login password assigned: <span className="mono">Customer@123</span>
                </div>
              </form>
            </div>
          </div>
        </div>
      )}

      {activeTab === 'approvals' && (
        <div className="panel">
          <div className="panel-header">
            <h3 className="panel-title">
              <ShieldAlert size={18} color="#d97706" /> High-Value Transfer & Compliance Queue
            </h3>
            <span className="badge badge-amber">{overview.pendingTransfers.length} Pending</span>
          </div>
          <div className="panel-body">
            {!isOfficerOrAdmin && (
              <div className="alert alert-info">
                Signed in as Bank Teller. Only a <strong>Bank Officer</strong> or <strong>Admin</strong> can approve or reject held transfers.
              </div>
            )}
            {overview.pendingTransfers.length === 0 ? (
              <div style={{ textAlign: 'center', padding: 28, color: 'var(--text-muted)' }}>
                <CheckCircle2 size={28} color="#059669" style={{ marginBottom: 8 }} />
                <div>Compliance queue is clear!</div>
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                {overview.pendingTransfers.map((t) => {
                  const isCheque = t.rail === 'CTS_CHEQUE' || t.type === 'cheque_clearing';
                  return (
                  <div key={t.id} style={{ border: isCheque ? '1px solid #93c5fd' : '1px solid #fde68a', background: isCheque ? '#eff6ff' : '#fffdf5', borderRadius: 12, padding: 16 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 12, marginBottom: 10 }}>
                      <div>
                        <span className="badge badge-amber" style={{ marginRight: 8 }}>
                          <Clock size={12} /> {isCheque ? 'CTS Cheque Clearing Queue' : 'Held for Officer Review'}
                        </span>
                        <span className={`badge ${isCheque ? 'badge-blue' : 'badge-slate'}`} style={{ marginRight: 8 }}>{t.rail}</span>
                        <span className="mono" style={{ fontWeight: 700 }}>{t.reference_id}</span>
                        <div style={{ fontSize: 12.5, color: 'var(--text-muted)', marginTop: 4 }}>
                          Submitted {formatDateTime(t.created_at)} • {t.description}
                        </div>
                      </div>
                      <div style={{ textAlign: 'right' }}>
                        <div className="mono" style={{ fontSize: 22, fontWeight: 700 }}>
                          {formatCurrency(t.amount_cents, t.currency || 'INR', numberSystem)}
                        </div>
                        {t.fee_cents > 0 && (
                          <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                            + {formatCurrency(t.fee_cents, t.currency || 'INR', numberSystem)} fee
                          </div>
                        )}
                      </div>
                    </div>

                    <div className="form-grid" style={{ marginBottom: 12, fontSize: 13 }}>
                      <div>
                        <strong>{isCheque ? 'Drawer (Sender):' : 'Sender:'}</strong> {t.from_owner_name} (<span className="mono">{formatAccountNumber(t.from_account_number)}</span>)
                      </div>
                      <div>
                        <strong>{isCheque ? 'Payee (Receiver):' : 'Recipient:'}</strong> {t.to_owner_name} (<span className="mono">{formatAccountNumber(t.to_account_number)}</span>)
                      </div>
                    </div>

                    {isOfficerOrAdmin && (
                      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
                        <input
                          className="input"
                          style={{ flex: 1, minWidth: 220 }}
                          placeholder={isCheque ? 'CTS verification note (optional)...' : 'Compliance review note (optional)...'}
                          value={reviewNotes[t.id] || ''}
                          onChange={(e) => setReviewNotes({ ...reviewNotes, [t.id]: e.target.value })}
                        />
                        <button className="btn btn-emerald btn-sm" onClick={() => handleReview(t.id, 'approve')}>
                          <CheckCircle2 size={14} /> {isCheque ? 'Approve & Clear Cheque' : 'Approve & Settle'}
                        </button>
                        <button className="btn btn-danger btn-sm" onClick={() => handleReview(t.id, 'reject')}>
                          <XCircle size={14} /> {isCheque ? 'Return / Reject Cheque' : 'Reject & Release Hold'}
                        </button>
                      </div>
                    )}
                  </div>
                );})}
              </div>
            )}
          </div>
        </div>
      )}

      {activeTab === 'customers' && (
        <div className="panel">
          <div className="panel-header">
            <h3 className="panel-title">Customer Directory, KYC & Account Controls</h3>
            <div style={{ position: 'relative' }}>
              <Search size={14} style={{ position: 'absolute', left: 10, top: 11, color: 'var(--text-muted)' }} />
              <input
                className="input"
                style={{ paddingLeft: 32, width: 260 }}
                placeholder="Name, PAN, email, or account #..."
                value={searchQ}
                onChange={(e) => {
                  setSearchQ(e.target.value);
                  loadBankData(e.target.value);
                }}
              />
            </div>
          </div>
          <div className="panel-body">
            <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              {customers.map((c) => (
                <div key={c.id} style={{ border: '1px solid var(--border)', borderRadius: 12, padding: 16 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10, marginBottom: 12 }}>
                    <div style={{ cursor: 'pointer' }} onClick={() => setSelectedCustomerId(c.id)}>
                      <div style={{ fontWeight: 700, fontSize: 15, display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                        <span>{c.full_name}</span>
                        <span style={{ fontWeight: 400, color: 'var(--text-muted)', fontSize: 13 }}>({c.email})</span>
                        <span className={`badge ${c.status === 'active' ? 'badge-green' : 'badge-red'}`}>{c.status}</span>
                        <span className="badge badge-slate">{c.cards_count ?? 0} card(s)</span>
                      </div>
                      <div style={{ fontSize: 12.5, color: 'var(--text-muted)' }}>
                        Branch: {c.branch_name} ({c.branch_ifsc || 'MRID0000001'}) • PAN: <span className="mono">{c.pan_number || '—'}</span> • Aadhaar: <span className="mono">{c.national_id || '—'}</span>
                      </div>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                      <button
                        className="btn btn-primary btn-sm"
                        onClick={() => setSelectedCustomerId(c.id)}
                      >
                        <Eye size={13} /> Open Profile (360°)
                      </button>
                      <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>KYC Tier:</span>
                      <select
                        className="select"
                        style={{ width: 135, padding: '5px 8px', fontSize: 12.5 }}
                        disabled={!isOfficerOrAdmin}
                        value={c.kyc_status}
                        onChange={(e) => handleKycChange(c.id, e.target.value)}
                      >
                        <option value="pending">Pending</option>
                        <option value="standard">Standard</option>
                        <option value="verified">Verified</option>
                        <option value="rejected">Rejected</option>
                      </select>
                    </div>
                  </div>

                  <div className="table-wrap" style={{ border: '1px solid var(--border)', borderRadius: 8 }}>
                    <table>
                      <thead>
                        <tr>
                          <th>Account #</th>
                          <th>Name & Currency</th>
                          <th>Balance</th>
                          <th>IFSC</th>
                          <th>Status</th>
                          <th style={{ textAlign: 'right' }}>Actions</th>
                        </tr>
                      </thead>
                      <tbody>
                        {c.accounts.map((acc) => (
                          <tr key={acc.id}>
                            <td className="mono" style={{ fontWeight: 600 }}>{formatAccountNumber(acc.account_number)}</td>
                            <td>
                              {acc.account_name} <span className="badge badge-blue mono" style={{ marginLeft: 4 }}>{acc.currency}</span>
                            </td>
                            <td className="mono" style={{ fontWeight: 700 }}>{formatCurrency(acc.balance_cents, acc.currency, numberSystem)}</td>
                            <td className="mono">{acc.ifsc_code}</td>
                            <td>
                              <span className={`badge ${acc.status === 'active' ? 'badge-green' : 'badge-red'}`}>
                                {acc.status}
                              </span>
                            </td>
                            <td style={{ textAlign: 'right' }}>
                              <div style={{ display: 'inline-flex', gap: 6 }}>
                                <button
                                  className="btn btn-outline btn-sm"
                                  onClick={() => {
                                    setTellerAccNum(acc.account_number);
                                    lookupTellerAccount(acc.account_number);
                                    setActiveTab('teller');
                                  }}
                                >
                                  Teller Ops
                                </button>
                                {isOfficerOrAdmin && acc.status !== 'closed' && (
                                  <button
                                    className="btn btn-outline btn-sm"
                                    onClick={() => handleAccountStatus(acc.id, acc.status === 'active' ? 'frozen' : 'active')}
                                  >
                                    {acc.status === 'active' ? <Snowflake size={13} /> : <Unlock size={13} />}
                                    {acc.status === 'active' ? 'Freeze' : 'Unfreeze'}
                                  </button>
                                )}
                              </div>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {activeTab === 'transactions' && (
        <div className="panel">
          <div className="panel-header">
            <h3 className="panel-title">Bank-Wide Transaction Ledger</h3>
            <span style={{ fontSize: 12.5, color: 'var(--text-muted)' }}>Click any row to inspect double-entry postings</span>
          </div>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>UTR / Date</th>
                  <th>From → To</th>
                  <th>Description</th>
                  <th>Rail</th>
                  <th>Status</th>
                  <th style={{ textAlign: 'right' }}>Amount</th>
                  {isOfficerOrAdmin && <th style={{ textAlign: 'right' }}>Action</th>}
                </tr>
              </thead>
              <tbody>
                {overview.recentTransactions.map((t) => (
                  <tr key={t.id} style={{ cursor: 'pointer' }} onClick={() => onOpenReceipt(t.id)}>
                    <td>
                      <div className="mono" style={{ fontWeight: 600, fontSize: 12.5 }}>{t.reference_id}</div>
                      <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>{formatDateTime(t.created_at)}</div>
                    </td>
                    <td>
                      <div style={{ fontWeight: 600, fontSize: 13 }}>
                        {t.from_owner_name || t.from_account_name} → {t.to_owner_name || t.to_account_name}
                      </div>
                      <div className="mono" style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                        {formatAccountNumber(t.from_account_number)} → {formatAccountNumber(t.to_account_number)}
                      </div>
                    </td>
                    <td style={{ maxWidth: 260 }}>{t.description}</td>
                    <td><span className="badge badge-slate">{t.rail}</span></td>
                    <td>
                      <span className={`badge ${t.status === 'completed' ? 'badge-green' : t.status === 'pending_review' ? 'badge-amber' : 'badge-red'}`}>
                        {t.status.replace('_', ' ')}
                      </span>
                    </td>
                    <td className="mono" style={{ textAlign: 'right', fontWeight: 700 }}>
                      {formatCurrency(t.amount_cents, t.currency || 'INR', numberSystem)}
                    </td>
                    {isOfficerOrAdmin && (
                      <td style={{ textAlign: 'right' }}>
                        {t.status === 'completed' && ['internal_transfer', 'wire_transfer', 'fx_transfer'].includes(t.type) && (
                          <button className="btn btn-outline btn-sm" onClick={(e) => handleReverseTransaction(e, t)}>
                            <RotateCcw size={12} /> Reverse
                          </button>
                        )}
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {selectedCustomerId && (
        <CustomerProfileModal
          userId={selectedCustomerId}
          branches={branches}
          isOfficerOrAdmin={isOfficerOrAdmin}
          numberSystem={numberSystem}
          onClose={() => setSelectedCustomerId(null)}
          onOpenReceipt={onOpenReceipt}
          onJumpToTeller={(accNum) => {
            setSelectedCustomerId(null);
            setTellerAccNum(accNum);
            lookupTellerAccount(accNum);
            setActiveTab('teller');
          }}
          onDataChanged={() => loadBankData()}
        />
      )}
    </div>
  );
}
