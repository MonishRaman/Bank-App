import React, { useEffect, useState } from 'react';
import {
  X,
  User,
  Wallet,
  CreditCard,
  FileText,
  Shield,
  Building2,
  Eye,
  EyeOff,
  Snowflake,
  Unlock,
  PlusCircle,
  RotateCcw,
  KeyRound,
  Ban,
  PiggyBank,
  Award,
  CheckCircle2,
  XCircle
} from 'lucide-react';
import {
  apiFetch,
  CURRENCY_LIST,
  formatAccountNumber,
  formatCardNumber,
  formatCurrency,
  formatDateTime,
  toMinorUnits
} from '../api';

export default function CustomerProfileModal({
  userId,
  initialTab = 'overview',
  branches = [],
  isOfficerOrAdmin,
  numberSystem = 'indian',
  onClose,
  onOpenReceipt,
  onJumpToTeller,
  onDataChanged
}) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [tab, setTab] = useState(initialTab);
  const [msg, setMsg] = useState({ type: '', text: '' });
  const [busy, setBusy] = useState(false);

  // Profile edit state
  const [profileForm, setProfileForm] = useState(null);
  const [kycTier, setKycTier] = useState('standard');

  // Home branch transfer
  const [targetBranchId, setTargetBranchId] = useState('1');
  const [applyBranchToAccounts, setApplyBranchToAccounts] = useState(true);

  // New account for customer
  const [newAcc, setNewAcc] = useState({
    accountType: 'savings',
    currency: 'INR',
    branchId: '1',
    accountName: '',
    initialCash: '0'
  });

  // Per-account branch/limit inline states
  const [accBranches, setAccBranches] = useState({});
  const [accLimits, setAccLimits] = useState({});

  // Cards states
  const [revealedCards, setRevealedCards] = useState({});
  const [cardLimits, setCardLimits] = useState({});
  const [issueCardAccId, setIssueCardAccId] = useState('');

  // Reset password
  const [newPassword, setNewPassword] = useState('');

  async function loadProfile() {
    if (!userId) return;
    setLoading(true);
    try {
      const res = await apiFetch(`/api/bank/customers/${userId}`);
      if (!res?.customer) {
        throw new Error('Customer record was not returned by the backend API.');
      }
      setData(res);
      const c = res.customer;
      setProfileForm({
        fullName: c.full_name || '',
        phone: c.phone || '',
        dob: c.dob || '',
        panNumber: c.pan_number || '',
        nationalId: c.national_id || '',
        address: c.address || '',
        preferredCurrency: c.preferred_currency || 'INR',
        status: c.status || 'active'
      });
      setKycTier(c.kyc_status || 'standard');
      setTargetBranchId(String(c.branch_id || branches[0]?.id || '1'));
      setNewAcc((prev) => ({ ...prev, branchId: String(c.branch_id || branches[0]?.id || '1') }));

      const bMap = {};
      const lMap = {};
      for (const a of res.accounts || []) {
        bMap[a.id] = String(a.branch_id || '1');
        const factor = a.currency === 'JPY' ? 1 : 100;
        lMap[a.id] = String(Math.round(Number(a.daily_limit_cents) / factor));
      }
      setAccBranches(bMap);
      setAccLimits(lMap);

      const cMap = {};
      for (const card of res.cards || []) {
        const factor = card.currency === 'JPY' ? 1 : 100;
        cMap[card.id] = String(Math.round(Number(card.daily_spend_limit_cents) / factor));
      }
      setCardLimits(cMap);

      const activeAcc = (res.accounts || []).find((a) => a.status === 'active');
      setIssueCardAccId(activeAcc ? String(activeAcc.id) : '');
    } catch (err) {
      setMsg({ type: 'error', text: err.message });
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    setTab(initialTab || 'overview');
    setMsg({ type: '', text: '' });
    loadProfile();
  }, [userId, initialTab]);

  if (!userId) return null;

  async function runAction(fn, successText) {
    setMsg({ type: '', text: '' });
    setBusy(true);
    try {
      await fn();
      if (successText) setMsg({ type: 'success', text: successText });
      await loadProfile();
      await onDataChanged?.();
    } catch (err) {
      setMsg({ type: 'error', text: err.message });
    } finally {
      setBusy(false);
    }
  }

  async function handleSaveProfile(e) {
    e.preventDefault();
    await runAction(async () => {
      await apiFetch(`/api/bank/customers/${userId}/profile`, {
        method: 'PATCH',
        body: JSON.stringify(profileForm)
      });
      if (isOfficerOrAdmin && kycTier !== data?.customer?.kyc_status) {
        await apiFetch(`/api/bank/users/${userId}/kyc`, {
          method: 'POST',
          body: JSON.stringify({ kycStatus: kycTier })
        });
      }
    }, 'Customer profile and KYC details updated.');
  }

  async function handleChangeHomeBranch(e) {
    e.preventDefault();
    await runAction(
      () =>
        apiFetch(`/api/bank/customers/${userId}/branch`, {
          method: 'POST',
          body: JSON.stringify({ branchId: Number(targetBranchId), applyToAccounts: applyBranchToAccounts })
        }),
      'Customer home branch updated.'
    );
  }

  async function handleOpenAdditionalAccount(e) {
    e.preventDefault();
    const cashCents = newAcc.initialCash ? toMinorUnits(Number(newAcc.initialCash), newAcc.currency) : 0;
    await runAction(async () => {
      await apiFetch(`/api/bank/customers/${userId}/accounts`, {
        method: 'POST',
        body: JSON.stringify({
          accountType: newAcc.accountType,
          currency: newAcc.currency,
          branchId: Number(newAcc.branchId),
          accountName: newAcc.accountName,
          initialCashDepositCents: cashCents
        })
      });
      setNewAcc((prev) => ({ ...prev, accountName: '', initialCash: '0' }));
    }, 'New customer account opened and card issued.');
  }

  async function handleReverseTxn(txn) {
    const reason = window.prompt(`Reverse transfer ${txn.reference_id}? Enter reversal reason (optional):`, 'Customer / compliance reversal');
    if (reason === null) return;
    await runAction(
      () =>
        apiFetch(`/api/bank/transactions/${txn.id}/reverse`, {
          method: 'POST',
          body: JSON.stringify({ reason })
        }),
      `Transfer ${txn.reference_id} reversed and funds restored.`
    );
  }

  const c = data?.customer;
  const accounts = data?.accounts || [];
  const cards = data?.cards || [];
  const beneficiaries = data?.beneficiaries || [];
  const transactions = data?.transactions || [];
  const auditLogs = data?.auditLogs || [];
  const loans = data?.loans || [];
  const fixedDeposits = data?.fixedDeposits || [];
  const recurringDeposits = data?.recurringDeposits || [];
  const billPayments = data?.billPayments || [];
  const cheques = data?.cheques || [];
  const fraudAlerts = data?.fraudAlerts || [];
  const complianceCases = data?.complianceCases || [];
  const supportTickets = data?.supportTickets || [];
  const creditScore = data?.security?.credit_score ?? 765;

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card modal-card-wide" onClick={(e) => e.stopPropagation()}>
        <div className="panel-header">
          <div>
            <h3 className="panel-title">
              <User size={18} color="#1d4ed8" />
              {c ? `${c.full_name} — Customer 360° Profile` : 'Loading Customer Profile...'}
            </h3>
            {c && (
              <div style={{ fontSize: 12.5, color: 'var(--text-muted)', marginTop: 2 }}>
                <span className="mono">{c.email}</span> • Branch: <strong>{c.branch_name}</strong> ({c.branch_ifsc})
              </div>
            )}
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            {c && (
              <>
                <span className={`badge ${c.kyc_status === 'verified' ? 'badge-green' : c.kyc_status === 'rejected' ? 'badge-red' : 'badge-amber'}`}>
                  KYC: {c.kyc_status}
                </span>
                <span className={`badge ${c.status === 'active' ? 'badge-green' : 'badge-red'}`}>
                  Login: {c.status}
                </span>
                <span className="badge badge-blue mono">
                  Score: {creditScore}/900
                </span>
              </>
            )}
            <button className="btn btn-ghost btn-sm" onClick={onClose}>
              <X size={16} />
            </button>
          </div>
        </div>

        <div className="subtabs">
          <button className={`subtab-btn ${tab === 'overview' ? 'active' : ''}`} disabled={!c} onClick={() => setTab('overview')}>
            <User size={14} /> Profile & Branch
          </button>
          <button className={`subtab-btn ${tab === 'accounts' ? 'active' : ''}`} disabled={!c} onClick={() => setTab('accounts')}>
            <Wallet size={14} /> Accounts ({accounts.length})
          </button>
          <button className={`subtab-btn ${tab === 'cards' ? 'active' : ''}`} disabled={!c} onClick={() => setTab('cards')}>
            <CreditCard size={14} /> Debit Cards ({cards.length})
          </button>
          <button className={`subtab-btn ${tab === 'wealth' ? 'active' : ''}`} disabled={!c} onClick={() => setTab('wealth')}>
            <PiggyBank size={14} /> Loans & FDs ({loans.length + fixedDeposits.length})
          </button>
          <button className={`subtab-btn ${tab === 'transactions' ? 'active' : ''}`} disabled={!c} onClick={() => setTab('transactions')}>
            <FileText size={14} /> Transactions ({transactions.length})
          </button>
          <button className={`subtab-btn ${tab === 'security' ? 'active' : ''}`} disabled={!c} onClick={() => setTab('security')}>
            <Shield size={14} /> Security & Audit
          </button>
        </div>

        <div className="panel-body">
          {msg.text && (
            <div className={`alert ${msg.type === 'error' ? 'alert-error' : 'alert-success'}`}>
              <span style={{ flex: 1 }}>{msg.text}</span>
              <button className="btn btn-ghost btn-sm" onClick={() => setMsg({ type: '', text: '' })}>Dismiss</button>
            </div>
          )}

          {loading && !data ? (
            <p style={{ color: 'var(--text-muted)' }}>Loading full customer record...</p>
          ) : !c ? (
            <div style={{ color: 'var(--text-muted)', padding: '12px 0' }}>
              Customer profile could not be loaded. Please check the error above or restart/redeploy the backend server.
            </div>
          ) : (
            <>
              {tab === 'overview' && profileForm && (
                <div className="even-col">
                  <div className="panel" style={{ marginBottom: 0 }}>
                    <div className="panel-header">
                      <h4 className="panel-title">Customer Profile, KYC & Login Status</h4>
                    </div>
                    <div className="panel-body">
                      <form onSubmit={handleSaveProfile}>
                        <div className="form-grid">
                          <div className="field">
                            <label>Full Legal Name</label>
                            <input
                              className="input"
                              required
                              value={profileForm.fullName}
                              onChange={(e) => setProfileForm({ ...profileForm, fullName: e.target.value })}
                            />
                          </div>
                          <div className="field">
                            <label>Mobile Phone</label>
                            <input
                              className="input"
                              value={profileForm.phone}
                              onChange={(e) => setProfileForm({ ...profileForm, phone: e.target.value })}
                            />
                          </div>
                        </div>

                        <div className="form-grid">
                          <div className="field">
                            <label>PAN Number</label>
                            <input
                              className="input mono"
                              value={profileForm.panNumber}
                              onChange={(e) => setProfileForm({ ...profileForm, panNumber: e.target.value })}
                            />
                          </div>
                          <div className="field">
                            <label>Aadhaar / National ID</label>
                            <input
                              className="input mono"
                              value={profileForm.nationalId}
                              onChange={(e) => setProfileForm({ ...profileForm, nationalId: e.target.value })}
                            />
                          </div>
                        </div>

                        <div className="form-grid">
                          <div className="field">
                            <label>Date of Birth</label>
                            <input
                              className="input"
                              type="date"
                              value={profileForm.dob}
                              onChange={(e) => setProfileForm({ ...profileForm, dob: e.target.value })}
                            />
                          </div>
                          <div className="field">
                            <label>Preferred Currency</label>
                            <select
                              className="select"
                              value={profileForm.preferredCurrency}
                              onChange={(e) => setProfileForm({ ...profileForm, preferredCurrency: e.target.value })}
                            >
                              {CURRENCY_LIST.map((cur) => (
                                <option key={cur.code} value={cur.code}>{cur.code} ({cur.symbol})</option>
                              ))}
                            </select>
                          </div>
                        </div>

                        <div className="field">
                          <label>Residential / Registered Address</label>
                          <input
                            className="input"
                            value={profileForm.address}
                            onChange={(e) => setProfileForm({ ...profileForm, address: e.target.value })}
                            placeholder="City, State, PIN"
                          />
                        </div>

                        <div className="form-grid">
                          <div className="field">
                            <label>KYC Verification Tier</label>
                            <select
                              className="select"
                              disabled={!isOfficerOrAdmin}
                              value={kycTier}
                              onChange={(e) => setKycTier(e.target.value)}
                            >
                              <option value="pending">Pending</option>
                              <option value="standard">Standard</option>
                              <option value="verified">Verified</option>
                              <option value="rejected">Rejected</option>
                            </select>
                          </div>
                          <div className="field">
                            <label>Portal Login Access</label>
                            <select
                              className="select"
                              disabled={!isOfficerOrAdmin}
                              value={profileForm.status}
                              onChange={(e) => setProfileForm({ ...profileForm, status: e.target.value })}
                            >
                              <option value="active">Active</option>
                              <option value="suspended">Suspended (Blocked)</option>
                            </select>
                          </div>
                        </div>

                        <button className="btn btn-primary" style={{ width: '100%' }} disabled={busy}>
                          {busy ? 'Saving...' : 'Save Customer Profile & KYC'}
                        </button>
                      </form>
                    </div>
                  </div>

                  <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
                    <div className="panel" style={{ marginBottom: 0 }}>
                      <div className="panel-header">
                        <h4 className="panel-title">
                          <Building2 size={16} color="#059669" /> Change Home Branch (Branch Transfer)
                        </h4>
                      </div>
                      <div className="panel-body">
                        <form onSubmit={handleChangeHomeBranch}>
                          <div className="field">
                            <label>Target Branch & IFSC</label>
                            <select
                              className="select"
                              value={targetBranchId}
                              onChange={(e) => setTargetBranchId(e.target.value)}
                            >
                              {branches.map((b) => (
                                <option key={b.id} value={b.id}>
                                  {b.name} — {b.city} ({b.ifsc_code})
                                </option>
                              ))}
                            </select>
                          </div>
                          <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, marginBottom: 14, cursor: 'pointer' }}>
                            <input
                              type="checkbox"
                              checked={applyBranchToAccounts}
                              onChange={(e) => setApplyBranchToAccounts(e.target.checked)}
                            />
                            Also migrate all open customer accounts & IFSC codes to this branch
                          </label>
                          <button className="btn btn-emerald" style={{ width: '100%' }} disabled={busy}>
                            Transfer Customer Branch
                          </button>
                        </form>
                      </div>
                    </div>

                    <div className="panel" style={{ marginBottom: 0 }}>
                      <div className="panel-header">
                        <h4 className="panel-title">Customer Holdings Summary</h4>
                      </div>
                      <div className="panel-body" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, fontSize: 13 }}>
                        <div><strong>Customer ID:</strong> <span className="mono">#{c.id}</span></div>
                        <div><strong>Onboarded:</strong> {formatDateTime(c.created_at)}</div>
                        <div><strong>Accounts:</strong> {accounts.length} ({accounts.filter((a) => a.status === 'active').length} active)</div>
                        <div><strong>Cards:</strong> {cards.length} ({cards.filter((x) => x.status === 'active').length} active)</div>
                        <div><strong>Payees:</strong> {beneficiaries.length} saved</div>
                        <div><strong>Transactions:</strong> {transactions.length} recent</div>
                        <div><strong>Credit Score:</strong> <span className="mono">{creditScore} / 900</span></div>
                        <div><strong>Loans / FDs / RDs:</strong> {loans.length} / {fixedDeposits.length} / {recurringDeposits.length}</div>
                        <div><strong>UPI VPA:</strong> <span className="mono">{data?.upiProfile?.upi_id || 'Not linked'}</span></div>
                        <div><strong>Cheques / Bills:</strong> {cheques.length} / {billPayments.length}</div>
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {tab === 'accounts' && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
                  {accounts.map((acc) => {
                    const holdCents = Math.max(0, Number(acc.balance_cents) - Number(acc.available_cents));
                    return (
                      <div key={acc.id} style={{ border: '1px solid var(--border)', borderRadius: 12, padding: 16 }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10, marginBottom: 12 }}>
                          <div>
                            <div style={{ fontWeight: 700, fontSize: 15 }}>
                              {acc.account_name}{' '}
                              <span className="badge badge-blue mono">{acc.currency}</span>{' '}
                              <span className={`badge ${acc.status === 'active' ? 'badge-green' : 'badge-red'}`}>{acc.status}</span>
                            </div>
                            <div className="mono" style={{ fontSize: 13, color: 'var(--text-secondary)', marginTop: 2 }}>
                              {formatAccountNumber(acc.account_number)} • {acc.branch_name} ({acc.ifsc_code})
                            </div>
                          </div>
                          <div style={{ textAlign: 'right' }}>
                            <div className="mono" style={{ fontSize: 20, fontWeight: 700 }}>
                              {formatCurrency(acc.balance_cents, acc.currency, numberSystem)}
                            </div>
                            <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                              Avail: <span className="mono">{formatCurrency(acc.available_cents, acc.currency, numberSystem)}</span>
                              {holdCents > 0 && (
                                <span style={{ color: 'var(--amber)', marginLeft: 6 }}>
                                  (Hold: {formatCurrency(holdCents, acc.currency, numberSystem)})
                                </span>
                              )}
                            </div>
                          </div>
                        </div>

                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
                          <button
                            className="btn btn-outline btn-sm"
                            onClick={() => onJumpToTeller?.(acc.account_number)}
                          >
                            <BanknoteIcon /> Teller Cash Desk
                          </button>

                          {acc.status === 'active' && (
                            <button
                              className="btn btn-outline btn-sm"
                              disabled={busy}
                              onClick={() =>
                                runAction(
                                  () => apiFetch(`/api/bank/accounts/${acc.id}/cards`, { method: 'POST' }),
                                  `Issued new debit card for ${formatAccountNumber(acc.account_number)}.`
                                )
                              }
                            >
                              <CreditCard size={13} /> Issue Card
                            </button>
                          )}

                          {isOfficerOrAdmin && acc.status !== 'closed' && (
                            <>
                              <button
                                className="btn btn-outline btn-sm"
                                disabled={busy}
                                onClick={() =>
                                  runAction(
                                    () =>
                                      apiFetch(`/api/bank/accounts/${acc.id}/status`, {
                                        method: 'POST',
                                        body: JSON.stringify({ status: acc.status === 'active' ? 'frozen' : 'active' })
                                      }),
                                    `Account ${acc.status === 'active' ? 'frozen' : 'reactivated'}.`
                                  )
                                }
                              >
                                {acc.status === 'active' ? <Snowflake size={13} /> : <Unlock size={13} />}
                                {acc.status === 'active' ? 'Freeze' : 'Unfreeze'}
                              </button>

                              <button
                                className="btn btn-danger btn-sm"
                                disabled={busy}
                                onClick={() => {
                                  if (!window.confirm(`Close account ${acc.account_number}? Balance must be zero.`)) return;
                                  runAction(
                                    () =>
                                      apiFetch(`/api/bank/accounts/${acc.id}/status`, {
                                        method: 'POST',
                                        body: JSON.stringify({ status: 'closed', reason: 'Closed by Bank Officer' })
                                      }),
                                    `Account ${acc.account_number} closed.`
                                  );
                                }}
                              >
                                <Ban size={13} /> Close Account
                              </button>
                            </>
                          )}
                        </div>

                        {acc.status !== 'closed' && (
                          <div className="form-grid" style={{ marginTop: 12, paddingTop: 12, borderTop: '1px dashed var(--border)' }}>
                            <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                              <select
                                className="select"
                                style={{ fontSize: 12.5, padding: '6px 8px' }}
                                value={accBranches[acc.id] || String(acc.branch_id)}
                                onChange={(e) => setAccBranches({ ...accBranches, [acc.id]: e.target.value })}
                              >
                                {branches.map((b) => (
                                  <option key={b.id} value={b.id}>{b.city} ({b.ifsc_code})</option>
                                ))}
                              </select>
                              <button
                                className="btn btn-outline btn-sm"
                                disabled={busy}
                                onClick={() =>
                                  runAction(
                                    () =>
                                      apiFetch(`/api/bank/accounts/${acc.id}/branch`, {
                                        method: 'POST',
                                        body: JSON.stringify({ branchId: Number(accBranches[acc.id]) })
                                      }),
                                    'Account branch & IFSC updated.'
                                  )
                                }
                              >
                                Move Branch
                              </button>
                            </div>

                            {isOfficerOrAdmin && (
                              <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                                <input
                                  className="input mono"
                                  type="number"
                                  min="1"
                                  style={{ fontSize: 12.5, padding: '6px 8px' }}
                                  value={accLimits[acc.id] || ''}
                                  onChange={(e) => setAccLimits({ ...accLimits, [acc.id]: e.target.value })}
                                  placeholder={`Daily limit (${acc.currency})`}
                                />
                                <button
                                  className="btn btn-outline btn-sm"
                                  disabled={busy}
                                  onClick={() =>
                                    runAction(
                                      () =>
                                        apiFetch(`/api/bank/accounts/${acc.id}/limit`, {
                                          method: 'POST',
                                          body: JSON.stringify({
                                            dailyLimitCents: toMinorUnits(Number(accLimits[acc.id]), acc.currency)
                                          })
                                        }),
                                      'Account limit updated.'
                                    )
                                  }
                                >
                                  Set Limit
                                </button>
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}

                  <div className="panel" style={{ marginBottom: 0 }}>
                    <div className="panel-header">
                      <h4 className="panel-title">
                        <PlusCircle size={16} color="#1d4ed8" /> Open Additional Account for {c.full_name}
                      </h4>
                    </div>
                    <div className="panel-body">
                      <form onSubmit={handleOpenAdditionalAccount}>
                        <div className="form-grid">
                          <div className="field">
                            <label>Account Type</label>
                            <select
                              className="select"
                              value={newAcc.accountType}
                              onChange={(e) => setNewAcc({ ...newAcc, accountType: e.target.value })}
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
                              value={newAcc.currency}
                              onChange={(e) => setNewAcc({ ...newAcc, currency: e.target.value })}
                            >
                              {CURRENCY_LIST.map((cur) => (
                                <option key={cur.code} value={cur.code}>{cur.code} ({cur.symbol}) — {cur.name}</option>
                              ))}
                            </select>
                          </div>
                        </div>
                        <div className="form-grid">
                          <div className="field">
                            <label>Branch (IFSC)</label>
                            <select
                              className="select"
                              value={newAcc.branchId}
                              onChange={(e) => setNewAcc({ ...newAcc, branchId: e.target.value })}
                            >
                              {branches.map((b) => (
                                <option key={b.id} value={b.id}>{b.city} ({b.ifsc_code})</option>
                              ))}
                            </select>
                          </div>
                          <div className="field">
                            <label>Opening Cash Deposit ({newAcc.currency})</label>
                            <input
                              className="input mono"
                              type="number"
                              min="0"
                              step={newAcc.currency === 'JPY' ? '1' : '0.01'}
                              value={newAcc.initialCash}
                              onChange={(e) => setNewAcc({ ...newAcc, initialCash: e.target.value })}
                            />
                          </div>
                        </div>
                        <div className="field">
                          <label>Account Label (optional)</label>
                          <input
                            className="input"
                            value={newAcc.accountName}
                            onChange={(e) => setNewAcc({ ...newAcc, accountName: e.target.value })}
                            placeholder="e.g. Treasury Reserve or Travel FX"
                          />
                        </div>
                        <button className="btn btn-primary" disabled={busy}>
                          Open Account & Generate 12-Digit Number
                        </button>
                      </form>
                    </div>
                  </div>
                </div>
              )}

              {tab === 'cards' && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
                  {accounts.some((a) => a.status === 'active') && (
                    <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', padding: 12, background: 'var(--surface-muted)', borderRadius: 10 }}>
                      <span style={{ fontSize: 13, fontWeight: 600 }}>Issue New Card:</span>
                      <select
                        className="select"
                        style={{ flex: 1, minWidth: 220 }}
                        value={issueCardAccId}
                        onChange={(e) => setIssueCardAccId(e.target.value)}
                      >
                        {accounts
                          .filter((a) => a.status === 'active')
                          .map((a) => (
                            <option key={a.id} value={a.id}>
                              {a.account_name} ({formatAccountNumber(a.account_number)} • {a.currency})
                            </option>
                          ))}
                      </select>
                      <button
                        className="btn btn-primary btn-sm"
                        disabled={busy || !issueCardAccId}
                        onClick={() =>
                          runAction(
                            () => apiFetch(`/api/bank/accounts/${issueCardAccId}/cards`, { method: 'POST' }),
                            'New debit card issued.'
                          )
                        }
                      >
                        <PlusCircle size={14} /> Issue Debit Card
                      </button>
                    </div>
                  )}

                  {cards.length === 0 ? (
                    <p style={{ color: 'var(--text-muted)' }}>No debit cards issued for this customer yet.</p>
                  ) : (
                    <div className="even-col">
                      {cards.map((card) => {
                        const revealed = Boolean(revealedCards[card.id]);
                        return (
                          <div key={card.id} style={{ border: '1px solid var(--border)', borderRadius: 12, padding: 16 }}>
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                              <strong style={{ fontSize: 14 }}>{card.network}</strong>
                              <span className={`badge ${card.status === 'active' ? 'badge-green' : card.status === 'frozen' ? 'badge-amber' : 'badge-red'}`}>
                                {card.status}
                              </span>
                            </div>

                            <div className="mono" style={{ fontSize: 17, fontWeight: 700, letterSpacing: '0.06em', marginBottom: 6 }}>
                              {formatCardNumber(card.card_number, revealed)}
                            </div>

                            <div style={{ fontSize: 12.5, color: 'var(--text-secondary)', marginBottom: 10 }}>
                              Holder: <strong>{card.cardholder_name}</strong> • Exp: <span className="mono">{card.expiry}</span> • CVV:{' '}
                              <span className="mono">{revealed ? card.cvv : '•••'}</span>
                            </div>

                            <div style={{ fontSize: 12, color: 'var(--text-muted)', marginBottom: 12 }}>
                              Linked Account: <span className="mono">{formatAccountNumber(card.account_number)}</span> ({card.currency})
                            </div>

                            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 10 }}>
                              <button
                                className="btn btn-outline btn-sm"
                                onClick={() => setRevealedCards({ ...revealedCards, [card.id]: !revealed })}
                              >
                                {revealed ? <EyeOff size={13} /> : <Eye size={13} />}
                                {revealed ? 'Hide' : 'Reveal'}
                              </button>
                              {card.status !== 'cancelled' && (
                                <button
                                  className="btn btn-outline btn-sm"
                                  disabled={busy}
                                  onClick={() =>
                                    runAction(
                                      () =>
                                        apiFetch(`/api/bank/cards/${card.id}/status`, {
                                          method: 'POST',
                                          body: JSON.stringify({ status: card.status === 'active' ? 'frozen' : 'active' })
                                        }),
                                      `Card ${card.status === 'active' ? 'frozen' : 'unfrozen'}.`
                                    )
                                  }
                                >
                                  {card.status === 'active' ? <Snowflake size={13} /> : <Unlock size={13} />}
                                  {card.status === 'active' ? 'Freeze' : 'Unfreeze'}
                                </button>
                              )}
                              {isOfficerOrAdmin && card.status !== 'cancelled' && (
                                <button
                                  className="btn btn-danger btn-sm"
                                  disabled={busy}
                                  onClick={() => {
                                    if (!window.confirm('Permanently cancel this card? This cannot be undone.')) return;
                                    runAction(
                                      () =>
                                        apiFetch(`/api/bank/cards/${card.id}/status`, {
                                          method: 'POST',
                                          body: JSON.stringify({ status: 'cancelled' })
                                        }),
                                      'Card permanently cancelled.'
                                    );
                                  }}
                                >
                                  <Ban size={13} /> Cancel Card
                                </button>
                              )}
                            </div>

                            {isOfficerOrAdmin && card.status !== 'cancelled' && (
                              <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                                <input
                                  className="input mono"
                                  type="number"
                                  min="1"
                                  style={{ fontSize: 12.5, padding: '6px 8px' }}
                                  value={cardLimits[card.id] || ''}
                                  onChange={(e) => setCardLimits({ ...cardLimits, [card.id]: e.target.value })}
                                />
                                <button
                                  className="btn btn-outline btn-sm"
                                  disabled={busy}
                                  onClick={() =>
                                    runAction(
                                      () =>
                                        apiFetch(`/api/bank/cards/${card.id}/limit`, {
                                          method: 'POST',
                                          body: JSON.stringify({
                                            dailySpendLimitCents: toMinorUnits(Number(cardLimits[card.id]), card.currency)
                                          })
                                        }),
                                      'Card spend limit updated.'
                                    )
                                  }
                                >
                                  Update Spend Limit
                                </button>
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}

              {tab === 'wealth' && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
                  <div className="kpi-grid" style={{ marginBottom: 0 }}>
                    <div className="kpi-card">
                      <div className="kpi-label">Credit Bureau Score</div>
                      <div className="kpi-value mono" style={{ color: 'var(--emerald)', display: 'flex', alignItems: 'center', gap: 6 }}>
                        <Award size={18} /> {creditScore} / 900
                      </div>
                      <div className="kpi-meta">
                        MFA: {data?.security?.mfa_enabled ? 'Enabled' : 'Disabled'} • Txn PIN: {data?.security?.has_txn_pin ? 'Set' : 'Unset'}
                      </div>
                    </div>
                    <div className="kpi-card">
                      <div className="kpi-label">Loans ({loans.length})</div>
                      <div className="kpi-value mono">
                        {formatCurrency(loans.filter((l) => l.status === 'active').reduce((s, l) => s + Number(l.outstanding_cents || 0), 0), 'INR', numberSystem)}
                      </div>
                      <div className="kpi-meta">Outstanding active loan principal</div>
                    </div>
                    <div className="kpi-card">
                      <div className="kpi-label">Fixed Deposits ({fixedDeposits.length})</div>
                      <div className="kpi-value mono">
                        {formatCurrency(fixedDeposits.filter((f) => f.status === 'active').reduce((s, f) => s + Number(f.principal_cents || 0), 0), 'INR', numberSystem)}
                      </div>
                      <div className="kpi-meta">{recurringDeposits.length} Recurring Deposit(s)</div>
                    </div>
                    <div className="kpi-card">
                      <div className="kpi-label">UPI & Merchant VPAs</div>
                      <div className="kpi-value mono" style={{ fontSize: 15 }}>
                        {data?.upiProfile?.upi_id || 'Not registered'}
                      </div>
                      <div className="kpi-meta">{(data?.merchants || []).length} merchant QR(s) • {billPayments.length} BBPS bills</div>
                    </div>
                  </div>

                  <div className="panel" style={{ marginBottom: 0 }}>
                    <div className="panel-header">
                      <h4 className="panel-title">Complete Loan History ({loans.length})</h4>
                    </div>
                    <div className="table-wrap">
                      <table>
                        <thead>
                          <tr>
                            <th>Loan #</th>
                            <th>Type & Purpose</th>
                            <th>Principal</th>
                            <th>Outstanding</th>
                            <th>EMI / Progress</th>
                            <th>Score</th>
                            <th>Status</th>
                            {isOfficerOrAdmin && <th style={{ textAlign: 'right' }}>Action</th>}
                          </tr>
                        </thead>
                        <tbody>
                          {loans.length === 0 ? (
                            <tr>
                              <td colSpan={isOfficerOrAdmin ? 8 : 7} style={{ textAlign: 'center', color: 'var(--text-muted)', padding: 18 }}>
                                No loan applications or loans on record.
                              </td>
                            </tr>
                          ) : (
                            loans.map((l) => (
                              <tr key={l.id}>
                                <td>
                                  <div className="mono" style={{ fontWeight: 700 }}>{l.loan_number}</div>
                                  <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>{formatDateTime(l.created_at)}</div>
                                </td>
                                <td>
                                  <div style={{ textTransform: 'capitalize', fontWeight: 600 }}>{l.loan_type} ({(l.interest_rate_bps / 100).toFixed(2)}%)</div>
                                  <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>{l.purpose}</div>
                                </td>
                                <td className="mono">{formatCurrency(l.principal_cents, 'INR', numberSystem)}</td>
                                <td className="mono" style={{ fontWeight: 700 }}>{formatCurrency(l.outstanding_cents, 'INR', numberSystem)}</td>
                                <td style={{ fontSize: 12 }}>
                                  <div className="mono">{formatCurrency(l.emi_cents, 'INR', numberSystem)}/mo</div>
                                  <div style={{ color: 'var(--text-muted)' }}>{l.emis_paid} / {l.tenure_months} EMIs</div>
                                </td>
                                <td className="mono">{l.credit_score_snapshot}</td>
                                <td>
                                  <span className={`badge ${l.status === 'active' || l.status === 'closed' ? 'badge-green' : l.status === 'applied' ? 'badge-amber' : 'badge-red'}`}>
                                    {l.status}
                                  </span>
                                </td>
                                {isOfficerOrAdmin && (
                                  <td style={{ textAlign: 'right' }}>
                                    {l.status === 'applied' && (
                                      <div style={{ display: 'inline-flex', gap: 6 }}>
                                        <button
                                          className="btn btn-emerald btn-sm"
                                          disabled={busy}
                                          onClick={() =>
                                            runAction(
                                              () => apiFetch(`/api/treasury/loans/${l.id}/review`, { method: 'POST', body: JSON.stringify({ decision: 'approve' }) }),
                                              `Loan ${l.loan_number} approved & disbursed!`
                                            )
                                          }
                                        >
                                          <CheckCircle2 size={12} /> Disburse
                                        </button>
                                        <button
                                          className="btn btn-danger btn-sm"
                                          disabled={busy}
                                          onClick={() =>
                                            runAction(
                                              () => apiFetch(`/api/treasury/loans/${l.id}/review`, { method: 'POST', body: JSON.stringify({ decision: 'reject' }) }),
                                              `Loan ${l.loan_number} rejected.`
                                            )
                                          }
                                        >
                                          <XCircle size={12} /> Reject
                                        </button>
                                      </div>
                                    )}
                                  </td>
                                )}
                              </tr>
                            ))
                          )}
                        </tbody>
                      </table>
                    </div>
                  </div>

                  <div className="even-col">
                    <div className="panel" style={{ marginBottom: 0 }}>
                      <div className="panel-header">
                        <h4 className="panel-title">Fixed Deposits ({fixedDeposits.length})</h4>
                      </div>
                      <div className="panel-body">
                        {fixedDeposits.length === 0 ? (
                          <span style={{ fontSize: 13, color: 'var(--text-muted)' }}>No Fixed Deposits.</span>
                        ) : (
                          fixedDeposits.map((f) => (
                            <div key={f.id} style={{ padding: '8px 0', borderBottom: '1px solid var(--border)', fontSize: 12.5 }}>
                              <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                                <strong className="mono">{f.td_number}</strong>
                                <span className={`badge ${f.status === 'active' ? 'badge-green' : 'badge-slate'}`}>{f.status}</span>
                              </div>
                              <div>
                                Principal: <span className="mono">{formatCurrency(f.principal_cents, f.currency, numberSystem)}</span> @ {(f.interest_rate_bps / 100).toFixed(2)}% • Maturity: <span className="mono">{formatCurrency(f.maturity_amount_cents, f.currency, numberSystem)}</span>
                              </div>
                            </div>
                          ))
                        )}
                      </div>
                    </div>

                    <div className="panel" style={{ marginBottom: 0 }}>
                      <div className="panel-header">
                        <h4 className="panel-title">Recurring Deposits ({recurringDeposits.length}) & Cheques ({cheques.length})</h4>
                      </div>
                      <div className="panel-body">
                        {recurringDeposits.length === 0 && cheques.length === 0 ? (
                          <span style={{ fontSize: 13, color: 'var(--text-muted)' }}>No RDs or cheques recorded.</span>
                        ) : (
                          <>
                            {recurringDeposits.map((r) => (
                              <div key={r.id} style={{ padding: '6px 0', borderBottom: '1px solid var(--border)', fontSize: 12.5 }}>
                                <strong className="mono">{r.rd_number}</strong> — {r.installments_paid}/{r.tenure_months} paid • Total{' '}
                                <span className="mono">{formatCurrency(r.total_deposited_cents, r.currency, numberSystem)}</span> ({r.status})
                              </div>
                            ))}
                            {cheques.slice(0, 6).map((ch) => (
                              <div key={ch.id} style={{ padding: '6px 0', borderBottom: '1px solid var(--border)', fontSize: 12.5 }}>
                                <strong className="mono">{ch.cheque_number}</strong> — {ch.status.replace('_', ' ')}
                                {ch.payee_name ? ` → ${ch.payee_name}` : ''}
                                {ch.payee_account_number ? ` (${ch.payee_account_number})` : ''}
                                {Number(ch.amount_cents) > 0 ? ` • ${formatCurrency(ch.amount_cents, 'INR', numberSystem)}` : ''}
                              </div>
                            ))}
                          </>
                        )}
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {tab === 'transactions' && (
                <div className="table-wrap" style={{ border: '1px solid var(--border)', borderRadius: 10 }}>
                  <table>
                    <thead>
                      <tr>
                        <th>Reference / Date</th>
                        <th>From → To</th>
                        <th>Rail</th>
                        <th>Status</th>
                        <th style={{ textAlign: 'right' }}>Amount</th>
                        {isOfficerOrAdmin && <th style={{ textAlign: 'right' }}>Action</th>}
                      </tr>
                    </thead>
                    <tbody>
                      {transactions.length === 0 ? (
                        <tr>
                          <td colSpan={isOfficerOrAdmin ? 6 : 5} style={{ textAlign: 'center', color: 'var(--text-muted)', padding: 24 }}>
                            No transactions recorded for this customer.
                          </td>
                        </tr>
                      ) : (
                        transactions.map((t) => (
                          <tr key={t.id}>
                            <td style={{ cursor: 'pointer' }} onClick={() => onOpenReceipt?.(t.id)}>
                              <div className="mono" style={{ fontWeight: 600, fontSize: 12.5, color: 'var(--primary)' }}>
                                {t.reference_id}
                              </div>
                              <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>{formatDateTime(t.created_at)}</div>
                            </td>
                            <td>
                              <div style={{ fontSize: 12.5, fontWeight: 600 }}>
                                {t.from_owner_name || t.from_account_name} → {t.to_owner_name || t.to_account_name}
                              </div>
                              <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>{t.description}</div>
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
                            {isOfficerOrAdmin && (
                              <td style={{ textAlign: 'right' }}>
                                {t.status === 'completed' && ['internal_transfer', 'wire_transfer', 'fx_transfer'].includes(t.type) && (
                                  <button
                                    className="btn btn-outline btn-sm"
                                    disabled={busy}
                                    onClick={() => handleReverseTxn(t)}
                                  >
                                    <RotateCcw size={12} /> Reverse
                                  </button>
                                )}
                              </td>
                            )}
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              )}

              {tab === 'security' && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
                  {isOfficerOrAdmin && (
                    <div className="panel" style={{ marginBottom: 0 }}>
                      <div className="panel-header">
                        <h4 className="panel-title">
                          <KeyRound size={16} color="#d97706" /> Reset Customer Portal Password
                        </h4>
                      </div>
                      <div className="panel-body">
                        <form
                          onSubmit={(e) => {
                            e.preventDefault();
                            runAction(async () => {
                              await apiFetch(`/api/bank/customers/${userId}/reset-password`, {
                                method: 'POST',
                                body: JSON.stringify({ newPassword })
                              });
                              setNewPassword('');
                            }, 'Customer password reset and active sessions revoked.');
                          }}
                          style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}
                        >
                          <input
                            className="input"
                            type="password"
                            minLength={6}
                            required
                            style={{ flex: 1, minWidth: 220 }}
                            placeholder="New temporary password (min 6 chars)"
                            value={newPassword}
                            onChange={(e) => setNewPassword(e.target.value)}
                          />
                          <button className="btn btn-primary" disabled={busy}>Reset Password & Revoke Sessions</button>
                        </form>
                      </div>
                    </div>
                  )}

                  <div className="even-col">
                    <div className="panel" style={{ marginBottom: 0 }}>
                      <div className="panel-header">
                        <h4 className="panel-title">Fraud Alerts ({fraudAlerts.length}) & Compliance ({complianceCases.length})</h4>
                      </div>
                      <div className="panel-body" style={{ fontSize: 12.5 }}>
                        {fraudAlerts.length === 0 && complianceCases.length === 0 ? (
                          <span style={{ color: 'var(--text-muted)' }}>No fraud alerts or compliance cases.</span>
                        ) : (
                          <>
                            {fraudAlerts.map((fa) => (
                              <div key={fa.id} style={{ padding: '6px 0', borderBottom: '1px solid var(--border)' }}>
                                <span className={`badge ${fa.severity === 'critical' || fa.severity === 'high' ? 'badge-red' : 'badge-amber'}`}>
                                  Risk {fa.risk_score}/100
                                </span>{' '}
                                <strong>{fa.alert_type}</strong> — {fa.reason} ({fa.status})
                              </div>
                            ))}
                            {complianceCases.map((cc) => (
                              <div key={cc.id} style={{ padding: '6px 0', borderBottom: '1px solid var(--border)' }}>
                                <span className="badge badge-blue">{cc.risk_rating}</span> {cc.notes} ({cc.status})
                              </div>
                            ))}
                          </>
                        )}
                      </div>
                    </div>

                    <div className="panel" style={{ marginBottom: 0 }}>
                      <div className="panel-header">
                        <h4 className="panel-title">Support Tickets & Disputes ({supportTickets.length})</h4>
                      </div>
                      <div className="panel-body" style={{ fontSize: 12.5 }}>
                        {supportTickets.length === 0 ? (
                          <span style={{ color: 'var(--text-muted)' }}>No support tickets or disputes filed.</span>
                        ) : (
                          supportTickets.map((st) => (
                            <div key={st.id} style={{ padding: '6px 0', borderBottom: '1px solid var(--border)' }}>
                              <strong className="mono">{st.ticket_number}</strong> — {st.subject}{' '}
                              <span className="badge badge-slate">{st.status}</span>
                            </div>
                          ))
                        )}
                      </div>
                    </div>
                  </div>

                  <div className="panel" style={{ marginBottom: 0 }}>
                    <div className="panel-header">
                      <h4 className="panel-title">Saved Beneficiaries ({beneficiaries.length})</h4>
                    </div>
                    <div className="table-wrap">
                      <table>
                        <thead>
                          <tr>
                            <th>Nickname</th>
                            <th>Recipient Name</th>
                            <th>Account #</th>
                            <th>IFSC</th>
                          </tr>
                        </thead>
                        <tbody>
                          {beneficiaries.length === 0 ? (
                            <tr>
                              <td colSpan={4} style={{ textAlign: 'center', color: 'var(--text-muted)', padding: 18 }}>
                                No saved payees.
                              </td>
                            </tr>
                          ) : (
                            beneficiaries.map((b) => (
                              <tr key={b.id}>
                                <td style={{ fontWeight: 600 }}>{b.nickname}</td>
                                <td>{b.recipient_name}</td>
                                <td className="mono">{formatAccountNumber(b.account_number)}</td>
                                <td className="mono">{b.ifsc_code}</td>
                              </tr>
                            ))
                          )}
                        </tbody>
                      </table>
                    </div>
                  </div>

                  <div className="panel" style={{ marginBottom: 0 }}>
                    <div className="panel-header">
                      <h4 className="panel-title">Customer Audit Trail ({auditLogs.length})</h4>
                    </div>
                    <div className="table-wrap">
                      <table>
                        <thead>
                          <tr>
                            <th>Time</th>
                            <th>Action</th>
                            <th>Actor</th>
                            <th>Details</th>
                          </tr>
                        </thead>
                        <tbody>
                          {auditLogs.length === 0 ? (
                            <tr>
                              <td colSpan={4} style={{ textAlign: 'center', color: 'var(--text-muted)', padding: 18 }}>
                                No audit events recorded.
                              </td>
                            </tr>
                          ) : (
                            auditLogs.map((l) => (
                              <tr key={l.id}>
                                <td style={{ fontSize: 12 }}>{formatDateTime(l.created_at)}</td>
                                <td><span className="badge badge-blue mono">{l.action}</span></td>
                                <td style={{ fontSize: 12 }}>{l.actor_email}</td>
                                <td style={{ fontSize: 12.5 }}>{l.details}</td>
                              </tr>
                            ))
                          )}
                        </tbody>
                      </table>
                    </div>
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

function BanknoteIcon() {
  return <span style={{ fontWeight: 700 }}>₹</span>;
}
