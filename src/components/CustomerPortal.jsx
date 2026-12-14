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
  CURRENCY_LIST,
  convertMinor,
  formatAccountNumber,
  formatCardNumber,
  formatCurrency,
  formatDateTime,
  formatIndianShort,
  getCurrencyMeta,
  toMinorUnits
} from '../api';
import UpiHub from './UpiHub';
import WealthLoansHub from './WealthLoansHub';
import ServicesHub from './ServicesHub';
import AiAssistantDrawer from './AiAssistantDrawer';

export default function CustomerPortal({
  user,
  activeTab,
  setActiveTab,
  onOpenReceipt,
  displayCurrency = 'INR',
  numberSystem = 'indian'
}) {
  const [dashboard, setDashboard] = useState(null);
  const [branches, setBranches] = useState([]);
  const [loading, setLoading] = useState(true);
  const [banner, setBanner] = useState({ type: '', text: '' });
  const [copiedId, setCopiedId] = useState('');

  // Deposit form
  const [depAccountId, setDepAccountId] = useState('');
  const [depAmount, setDepAmount] = useState('5000');
  const [depRail, setDepRail] = useState('UPI');
  const [depDesc, setDepDesc] = useState('');
  const [submitting, setSubmitting] = useState(false);

  // Transfer form
  const [trFromId, setTrFromId] = useState('');
  const [trToNumber, setTrToNumber] = useState('');
  const [trAmount, setTrAmount] = useState('');
  const [trRail, setTrRail] = useState('IMPS');
  const [trDesc, setTrDesc] = useState('');
  const [verifiedRecipient, setVerifiedRecipient] = useState(null);
  const [verifyError, setVerifyError] = useState('');

  // Open new account modal
  const [showNewAccount, setShowNewAccount] = useState(false);
  const [newAccType, setNewAccType] = useState('savings');
  const [newAccCurrency, setNewAccCurrency] = useState('INR');
  const [newAccName, setNewAccName] = useState('');
  const [newAccBranch, setNewAccBranch] = useState('1');
  const [justCreatedAcc, setJustCreatedAcc] = useState(null);

  // Cards & Beneficiaries
  const [revealedCards, setRevealedCards] = useState({});
  const [cardLimits, setCardLimits] = useState({});
  const [issueCardAccId, setIssueCardAccId] = useState('');
  const [benNickname, setBenNickname] = useState('');
  const [benAccNum, setBenAccNum] = useState('');

  // Customer Profile, Branch & Password
  const [profileForm, setProfileForm] = useState({
    phone: user.phone || '',
    address: user.address || '',
    preferredCurrency: user.preferred_currency || 'INR',
    branchId: String(user.branch_id || '1'),
    applyBranchToAccounts: true
  });
  const [pwForm, setPwForm] = useState({ currentPassword: '', newPassword: '' });
  const [analytics, setAnalytics] = useState(null);
  const [securityInfo, setSecurityInfo] = useState(null);
  const [txnPinInput, setTxnPinInput] = useState('');
  const [cardControls, setCardControls] = useState({});

  // History filters
  const [txSearch, setTxSearch] = useState('');
  const [txStatusFilter, setTxStatusFilter] = useState('all');

  async function loadDashboard() {
    try {
      const [dashRes, branchRes, prodRes, secRes] = await Promise.all([
        apiFetch('/api/customer/dashboard'),
        apiFetch('/api/branches'),
        apiFetch('/api/products/overview').catch(() => null),
        apiFetch('/api/security/overview').catch(() => null)
      ]);
      setDashboard(dashRes);
      setBranches(branchRes.branches || []);
      if (prodRes?.analytics) setAnalytics(prodRes.analytics);
      if (secRes) setSecurityInfo(secRes);
      if (dashRes.accounts.length > 0) {
        setDepAccountId((prev) => prev || String(dashRes.accounts[0].id));
        setTrFromId((prev) => prev || String(dashRes.accounts[0].id));
        const activeAcc = dashRes.accounts.find((a) => a.status === 'active') || dashRes.accounts[0];
        setIssueCardAccId((prev) => prev || String(activeAcc.id));
      }
      if (dashRes.cards) {
        const lMap = {};
        for (const c of dashRes.cards) {
          const factor = c.currency === 'JPY' ? 1 : 100;
          lMap[c.id] = String(Math.round(Number(c.daily_spend_limit_cents) / factor));
        }
        setCardLimits(lMap);
      }
      if (dashRes.profile) {
        setProfileForm((prev) => ({
          ...prev,
          phone: dashRes.profile.phone || '',
          address: dashRes.profile.address || '',
          preferredCurrency: dashRes.profile.preferred_currency || 'INR',
          branchId: String(dashRes.profile.branch_id || '1')
        }));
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
    const srcAcc = dashboard?.accounts.find((a) => String(a.id) === depAccountId);
    const cur = srcAcc?.currency || 'INR';
    const cents = toMinorUnits(Number(depAmount), cur);
    if (!Number.isFinite(cents) || cents <= 0) {
      setBanner({ type: 'error', text: 'Enter a valid positive amount.' });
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
        text: `Added ${formatCurrency(cents, cur, numberSystem)} successfully! UTR/Ref: ${res.transaction.reference_id}`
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
    const srcAcc = dashboard?.accounts.find((a) => String(a.id) === trFromId);
    const cur = srcAcc?.currency || 'INR';
    const cents = toMinorUnits(Number(trAmount), cur);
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
          text: `Transfer ${txn.reference_id} for ${formatCurrency(cents, cur, numberSystem)} placed in Bank Officer compliance review (funds held until approved).`
        });
      } else {
        const fxNote =
          txn.currency !== txn.target_currency
            ? ` (Converted to ${formatCurrency(txn.target_amount_cents, txn.target_currency, numberSystem)})`
            : '';
        setBanner({
          type: 'success',
          text: `Transfer completed! ${formatCurrency(cents, cur, numberSystem)} sent${fxNote}. Ref: ${txn.reference_id}`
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
          currency: newAccCurrency,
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
    const headers = ['Reference', 'Date', 'Type', 'Rail', 'From Account', 'To Account', 'Currency', 'Amount', 'Target Currency', 'Target Amount', 'Fee', 'Status', 'Description'];
    const rows = dashboard.transactions.map((t) => {
      const c1 = getCurrencyMeta(t.currency || 'INR');
      const c2 = getCurrencyMeta(t.target_currency || t.currency || 'INR');
      return [
        t.reference_id,
        t.created_at,
        t.type,
        t.rail,
        t.from_account_number || '',
        t.to_account_number || '',
        c1.code,
        (t.amount_cents / Math.pow(10, c1.decimals)).toFixed(c1.decimals),
        c2.code,
        ((t.target_amount_cents ?? t.amount_cents) / Math.pow(10, c2.decimals)).toFixed(c2.decimals),
        (t.fee_cents / Math.pow(10, c1.decimals)).toFixed(c1.decimals),
        t.status,
        `"${(t.description || '').replace(/"/g, '""')}"`
      ];
    });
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

  const { accounts, cards, beneficiaries, transactions, settings, ratesToInr } = dashboard;
  const myAccountIds = new Set(accounts.map((a) => a.id));

  // Consolidate multi-currency accounts into selected displayCurrency (INR primary)
  const totalDisplayBalance = accounts.reduce(
    (sum, a) => sum + convertMinor(a.balance_cents, a.currency, displayCurrency, ratesToInr),
    0
  );
  const totalDisplayAvailable = accounts.reduce(
    (sum, a) => sum + convertMinor(a.available_cents, a.currency, displayCurrency, ratesToInr),
    0
  );

  const selectedDepAcc = accounts.find((a) => String(a.id) === depAccountId) || accounts[0];
  const selectedTrFrom = accounts.find((a) => String(a.id) === trFromId) || accounts[0];
  const depCur = selectedDepAcc?.currency || 'INR';
  const trFromCur = selectedTrFrom?.currency || 'INR';
  const trMinor = toMinorUnits(Number(trAmount) || 0, trFromCur);
  const trInrEquiv = convertMinor(trMinor, trFromCur, 'INR', ratesToInr);
  const isCrossFxTransfer = verifiedRecipient && verifiedRecipient.currency !== trFromCur;
  const fxPreviewTargetMinor = isCrossFxTransfer
    ? convertMinor(trMinor, trFromCur, verifiedRecipient.currency, ratesToInr)
    : trMinor;

  const wireFeeInFromCur = convertMinor(settings.wireFeeCents, 'INR', trFromCur, ratesToInr);
  const upiLimitInFromCur = selectedTrFrom?.upi_limit_cents ?? convertMinor(settings.defaultDailyLimitCents || 10000000, 'INR', trFromCur, ratesToInr);
  const upiUsedInFromCur = selectedTrFrom?.upi_used_cents ?? 0;
  const upiRemainingInFromCur = Math.max(0, upiLimitInFromCur - upiUsedInFromCur);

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

    const cur = t.currency || 'INR';
    const tgtCur = t.target_currency || cur;
    const displayAmt = !isDebit && !isSelfMove && cur !== tgtCur ? t.target_amount_cents : t.amount_cents;
    const displayAmtCur = !isDebit && !isSelfMove && cur !== tgtCur ? tgtCur : cur;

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
          {formatCurrency(displayAmt, displayAmtCur, numberSystem)}
          {cur !== tgtCur && (
            <div style={{ fontSize: 11, fontWeight: 400, color: 'var(--text-muted)' }}>
              FX: {cur} → {tgtCur}
            </div>
          )}
          {t.fee_cents > 0 && (
            <div style={{ fontSize: 11, fontWeight: 400, color: 'var(--text-muted)' }}>
              Fee: {formatCurrency(t.fee_cents, cur, numberSystem)}
            </div>
          )}
        </td>
      </tr>
    );
  }

  const shortHint = formatIndianShort(totalDisplayBalance, displayCurrency);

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
              <div className="kpi-label">
                <span>Consolidated Net Balance ({displayCurrency})</span>
                {shortHint && <span className="badge badge-blue">{shortHint}</span>}
              </div>
              <div className="kpi-value mono">{formatCurrency(totalDisplayBalance, displayCurrency, numberSystem)}</div>
              <div className="kpi-meta">Across {accounts.length} multi-currency deposit account(s)</div>
            </div>
            <div className="kpi-card">
              <div className="kpi-label">Available to Spend ({displayCurrency})</div>
              <div className="kpi-value mono" style={{ color: 'var(--emerald)' }}>
                {formatCurrency(totalDisplayAvailable, displayCurrency, numberSystem)}
              </div>
              <div className="kpi-meta">
                {totalDisplayBalance > totalDisplayAvailable
                  ? `${formatCurrency(totalDisplayBalance - totalDisplayAvailable, displayCurrency, numberSystem)} on compliance hold`
                  : 'All funds cleared & available'}
              </div>
            </div>
            <div className="kpi-card">
              <div className="kpi-label">KYC & Compliance Tier</div>
              <div className="kpi-value" style={{ fontSize: 20, display: 'flex', alignItems: 'center', gap: 8 }}>
                <ShieldCheck size={20} color={user.kyc_status === 'verified' ? '#059669' : '#d97706'} />
                <span style={{ textTransform: 'capitalize' }}>{user.kyc_status}</span>
              </div>
              <div className="kpi-meta">
                Savings: {(settings.savingsApyBps / 100).toFixed(2)}% p.a. • RTGS Review ≥{' '}
                {formatCurrency(settings.highValueThresholdCents, 'INR', numberSystem)}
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
                <button className="btn btn-outline btn-sm" onClick={() => setActiveTab('upi')}>
                  UPI & QR
                </button>
                <button className="btn btn-outline btn-sm" onClick={() => { setJustCreatedAcc(null); setShowNewAccount(true); }}>
                  + New Account
                </button>
              </div>
            </div>
            {analytics && (
              <div className="kpi-card">
                <div className="kpi-label">Net Worth & Cashflow (INR)</div>
                <div className="kpi-value mono" style={{ color: 'var(--primary)' }}>
                  {formatCurrency(analytics.netWorthInrCents, 'INR', numberSystem)}
                </div>
                <div className="kpi-meta">
                  In: <span className="mono">{formatCurrency(analytics.incomeInrCents, 'INR', numberSystem)}</span> • Out:{' '}
                  <span className="mono">{formatCurrency(analytics.expenseInrCents, 'INR', numberSystem)}</span>
                </div>
              </div>
            )}
          </div>

          {analytics?.spendingByCategory?.length > 0 && (
            <div className="panel" style={{ marginBottom: 20 }}>
              <div className="panel-header">
                <h3 className="panel-title">Spending Analytics by Category</h3>
              </div>
              <div className="panel-body" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 12 }}>
                {analytics.spendingByCategory.map((cat) => {
                  const pct = Math.min(100, Math.round((cat.amountCents / Math.max(1, analytics.expenseInrCents)) * 100));
                  return (
                    <div key={cat.category} style={{ padding: 12, border: '1px solid var(--border)', borderRadius: 10 }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12.5, marginBottom: 6 }}>
                        <strong>{cat.category}</strong>
                        <span className="mono">{formatCurrency(cat.amountCents, 'INR', numberSystem)}</span>
                      </div>
                      <div className="progress-track">
                        <div className="progress-fill" style={{ width: `${pct}%` }} />
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 }}>
            <h3 style={{ margin: 0, fontSize: 16 }}>Your Bank Accounts (INR Primary & Multi-Currency)</h3>
            <button
              className="btn btn-outline btn-sm"
              onClick={() => {
                setJustCreatedAcc(null);
                setShowNewAccount(true);
              }}
            >
              <PlusCircle size={14} /> Open INR / Multi-Currency Account
            </button>
          </div>

          <div className="accounts-grid">
            {accounts.map((acc) => {
              const upiLimit = acc.upi_limit_cents || acc.daily_limit_cents;
              const upiUsed = acc.upi_used_cents ?? 0;
              const limitPct = Math.min(100, Math.round((upiUsed / Math.max(1, upiLimit)) * 100));
              const accShort = formatIndianShort(acc.balance_cents, acc.currency);
              const convertedView =
                acc.currency !== displayCurrency
                  ? convertMinor(acc.balance_cents, acc.currency, displayCurrency, ratesToInr)
                  : null;

              return (
                <div key={acc.id} className={`account-card ${acc.status === 'frozen' ? 'frozen' : ''}`}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
                    <div>
                      <div style={{ fontWeight: 700, fontSize: 16 }}>{acc.account_name}</div>
                      <div style={{ fontSize: 12, color: 'var(--text-muted)', textTransform: 'capitalize' }}>
                        {acc.account_type} • {acc.currency} • {acc.branch_name}
                      </div>
                    </div>
                    <div style={{ display: 'flex', gap: 6 }}>
                      <span className="badge badge-blue mono">{acc.currency}</span>
                      <span className={`badge ${acc.status === 'active' ? 'badge-green' : 'badge-red'}`}>
                        {acc.status}
                      </span>
                    </div>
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
                    <div style={{ fontSize: 12, color: 'var(--text-muted)', display: 'flex', justifyContent: 'space-between' }}>
                      <span>Native Balance ({acc.currency})</span>
                      {accShort && <span className="mono" style={{ fontWeight: 600, color: 'var(--primary)' }}>≈ {accShort}</span>}
                    </div>
                    <div className="mono" style={{ fontSize: 26, fontWeight: 700 }}>
                      {formatCurrency(acc.balance_cents, acc.currency, numberSystem)}
                    </div>
                    {convertedView !== null && (
                      <div style={{ fontSize: 12.5, color: 'var(--emerald)', fontWeight: 600 }} className="mono">
                        ≈ {formatCurrency(convertedView, displayCurrency, numberSystem)} ({displayCurrency} equiv.)
                      </div>
                    )}
                    <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 2 }}>
                      Avail: <span className="mono">{formatCurrency(acc.available_cents, acc.currency, numberSystem)}</span> • IFSC:{' '}
                      <span className="mono">{acc.ifsc_code}</span>
                    </div>
                  </div>

                  <div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11.5, color: 'var(--text-muted)', marginBottom: 5 }}>
                      <span>Daily UPI Limit Used</span>
                      <span className="mono">
                        {formatCurrency(upiUsed, acc.currency, numberSystem)} / {formatCurrency(upiLimit, acc.currency, numberSystem)}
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
                    <th>UTR / Reference</th>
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
                <PlusCircle size={18} color="#059669" /> Add Money (UPI / IMPS / NetBanking / Card)
              </h3>
            </div>
            <div className="panel-body">
              <form onSubmit={handleDeposit}>
                <div className="field">
                  <label>Destination Account</label>
                  <select className="select" value={depAccountId} onChange={(e) => setDepAccountId(e.target.value)}>
                    {accounts.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.account_name} [{a.currency}] ({formatAccountNumber(a.account_number)}) — {formatCurrency(a.balance_cents, a.currency, numberSystem)}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="field">
                  <label>Payment Rail</label>
                  <select className="select" value={depRail} onChange={(e) => setDepRail(e.target.value)}>
                    <option value="UPI">UPI Instant (BHIM / GPay / PhonePe — ₹0 Fee)</option>
                    <option value="IMPS">IMPS 24x7 Instant Bank Transfer (₹0 Fee)</option>
                    <option value="NETBANKING">NetBanking External Account Link (₹0 Fee)</option>
                    <option value="CARD">RuPay / Visa Debit Card Top-Up</option>
                    <option value="SWIFT">International SWIFT Inward Remittance</option>
                  </select>
                </div>

                <div className="field">
                  <label>Deposit Amount ({depCur})</label>
                  <input
                    className="input mono"
                    type="number"
                    min="1"
                    step={depCur === 'JPY' ? '1' : '0.01'}
                    required
                    value={depAmount}
                    onChange={(e) => setDepAmount(e.target.value)}
                  />
                  <div style={{ display: 'flex', gap: 8, marginTop: 6, flexWrap: 'wrap' }}>
                    {(depCur === 'INR' ? [500, 2500, 10000, 50000, 100000] : [100, 500, 1000, 5000]).map((preset) => (
                      <button
                        key={preset}
                        type="button"
                        className="btn btn-outline btn-sm mono"
                        onClick={() => setDepAmount(String(preset))}
                      >
                        +{getCurrencyMeta(depCur).symbol}{preset.toLocaleString('en-IN')}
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
                    placeholder="e.g. UPI wallet load or Salary advance"
                  />
                </div>

                <button className="btn btn-emerald" style={{ width: '100%', padding: 11 }} disabled={submitting}>
                  {submitting
                    ? 'Settling Deposit...'
                    : `Deposit ${formatCurrency(toMinorUnits(Number(depAmount) || 0, depCur), depCur, numberSystem)}`}
                </button>
              </form>
            </div>
          </div>

          <div className="panel">
            <div className="panel-header">
              <h3 className="panel-title">Live INR FX Reference Table</h3>
            </div>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Currency</th>
                    <th>Format Sample</th>
                    <th style={{ textAlign: 'right' }}>1 Unit in INR</th>
                  </tr>
                </thead>
                <tbody>
                  {CURRENCY_LIST.map((c) => {
                    const rate = ratesToInr?.[c.code] ?? c.defaultRateToInr;
                    return (
                      <tr key={c.code}>
                        <td>
                          <strong>{c.code}</strong> <span style={{ color: 'var(--text-muted)', fontSize: 12 }}>({c.name})</span>
                        </td>
                        <td className="mono">{formatCurrency(toMinorUnits(1000, c.code), c.code, numberSystem)}</td>
                        <td className="mono" style={{ textAlign: 'right', fontWeight: 600 }}>
                          ₹{Number(rate).toFixed(2)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {activeTab === 'transfer' && (
        <div className="two-col">
          <div className="panel">
            <div className="panel-header">
              <h3 className="panel-title">
                <Send size={18} color="#1d4ed8" /> Transfer Money (Domestic & Multi-Currency FX)
              </h3>
            </div>
            <div className="panel-body">
              <form onSubmit={handleTransfer}>
                <div className="field">
                  <label>From Your Account</label>
                  <select className="select" value={trFromId} onChange={(e) => setTrFromId(e.target.value)}>
                    {accounts.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.account_name} [{a.currency}] ({formatAccountNumber(a.account_number)}) — Avail: {formatCurrency(a.available_cents, a.currency, numberSystem)}
                      </option>
                    ))}
                  </select>
                </div>

                {accounts.length > 1 && (
                  <div style={{ marginBottom: 14 }}>
                    <div style={{ fontSize: 12, color: 'var(--text-muted)', marginBottom: 6 }}>Quick Own-Account / FX Transfer:</div>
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
                            {a.account_name} [{a.currency}]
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
                      placeholder="12-digit account number (e.g. 9102...)"
                    />
                    <button type="button" className="btn btn-outline" onClick={() => handleVerifyRecipient()}>
                      Verify
                    </button>
                  </div>
                  {verifiedRecipient && (
                    <div className="alert alert-success" style={{ marginTop: 8, marginBottom: 0, padding: '8px 12px', fontSize: 12.5 }}>
                      <Check size={16} />
                      <span>
                        Verified: <strong>{verifiedRecipient.owner_name}</strong> — {verifiedRecipient.account_name}{' '}
                        [<strong>{verifiedRecipient.currency}</strong>, IFSC: <span className="mono">{verifiedRecipient.ifsc_code}</span>]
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
                    <label>Amount ({trFromCur})</label>
                    <input
                      className="input mono"
                      type="number"
                      min="0.01"
                      step={trFromCur === 'JPY' ? '1' : '0.01'}
                      required
                      value={trAmount}
                      onChange={(e) => setTrAmount(e.target.value)}
                      placeholder={trFromCur === 'INR' ? '5000' : '250'}
                    />
                  </div>
                  <div className="field">
                    <label>Transfer Rail</label>
                    <select className="select" value={trRail} onChange={(e) => setTrRail(e.target.value)}>
                      <option value="IMPS">IMPS Instant (₹0 Fee)</option>
                      <option value="UPI">UPI Account Transfer (₹0 Fee • Max {formatCurrency(upiLimitInFromCur, trFromCur, numberSystem)}/day)</option>
                      <option value="NEFT">NEFT Clearing (₹0 Fee)</option>
                      <option value="RTGS">RTGS Priority ({formatCurrency(wireFeeInFromCur, trFromCur, numberSystem)} Fee)</option>
                      <option value="SWIFT">SWIFT Cross-Border ({formatCurrency(wireFeeInFromCur, trFromCur, numberSystem)} Fee)</option>
                    </select>
                  </div>
                </div>

                {isCrossFxTransfer && trMinor > 0 && (
                  <div className="alert alert-info" style={{ fontSize: 12.5 }}>
                    <span>
                      <strong>Live FX Conversion Preview:</strong>{' '}
                      <span className="mono">
                        {formatCurrency(trMinor, trFromCur, numberSystem)} → {formatCurrency(fxPreviewTargetMinor, verifiedRecipient.currency, numberSystem)}
                      </span>{' '}
                      (settled automatically via multi-currency GL clearing)
                    </span>
                  </div>
                )}

                <div className="field">
                  <label>Payment Remarks / Purpose</label>
                  <input
                    className="input"
                    value={trDesc}
                    onChange={(e) => setTrDesc(e.target.value)}
                    placeholder="e.g. Vendor payment or Family remittance"
                  />
                </div>

                {trRail === 'UPI' && !isCrossFxTransfer && (
                  <div className={`alert ${trMinor > upiRemainingInFromCur ? 'alert-error' : 'alert-info'}`} style={{ fontSize: 12.5 }}>
                    <span>
                      <strong>UPI Daily Cap:</strong> Max {formatCurrency(upiLimitInFromCur, trFromCur, numberSystem)}/day.
                      Remaining today: <strong className="mono">{formatCurrency(upiRemainingInFromCur, trFromCur, numberSystem)}</strong>.
                      {trMinor > upiRemainingInFromCur && ' Switch to IMPS, NEFT, or RTGS for larger transfers.'}
                    </span>
                  </div>
                )}

                {trInrEquiv >= settings.highValueThresholdCents && (
                  <div className="alert alert-warn" style={{ fontSize: 12.5 }}>
                    Transfers equivalent to {formatCurrency(settings.highValueThresholdCents, 'INR', numberSystem)} or more to
                    another customer require Bank Officer approval before settlement.
                  </div>
                )}

                <button className="btn btn-primary" style={{ width: '100%', padding: 11 }} disabled={submitting}>
                  {submitting
                    ? 'Processing Transfer...'
                    : `Send ${formatCurrency(trMinor, trFromCur, numberSystem)}${
                        ['RTGS', 'SWIFT', 'WIRE'].includes(trRail) ? ` (+ ${formatCurrency(wireFeeInFromCur, trFromCur, numberSystem)} fee)` : ''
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
                          {formatAccountNumber(b.account_number)} • IFSC: {b.ifsc_code || 'MRID0000001'}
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
                <CreditCard size={18} color="#1d4ed8" /> Virtual RuPay & Global Debit Cards
              </h3>
              {accounts.some((a) => a.status === 'active') && (
                <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                  <select
                    className="select"
                    style={{ width: 175, padding: '5px 8px', fontSize: 12 }}
                    value={issueCardAccId}
                    onChange={(e) => setIssueCardAccId(e.target.value)}
                  >
                    {accounts
                      .filter((a) => a.status === 'active')
                      .map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.account_name} ({a.currency})
                        </option>
                      ))}
                  </select>
                  <button
                    className="btn btn-primary btn-sm"
                    disabled={submitting || !issueCardAccId}
                    onClick={async () => {
                      setBanner({ type: '', text: '' });
                      try {
                        const res = await apiFetch(`/api/customer/accounts/${issueCardAccId}/cards`, { method: 'POST' });
                        setBanner({
                          type: 'success',
                          text: `Issued ${res.card.network} ending in •••• ${res.card.card_number.slice(-4)}.`
                        });
                        await loadDashboard();
                      } catch (err) {
                        setBanner({ type: 'error', text: err.message });
                      }
                    }}
                  >
                    <PlusCircle size={13} /> Issue Card
                  </button>
                </div>
              )}
            </div>
            <div className="panel-body">
              {cards.length === 0 ? (
                <p style={{ color: 'var(--text-muted)' }}>No virtual debit cards issued yet.</p>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
                  {cards.map((card) => {
                    const isRevealed = Boolean(revealedCards[card.id]);
                    return (
                      <div key={card.id}>
                        <div className={`debit-card ${card.status === 'frozen' ? 'frozen' : ''}`}>
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                            <span style={{ fontSize: 13, fontWeight: 700, letterSpacing: '0.06em' }}>
                              {(card.network || 'MERIDIAN RUPAY').toUpperCase()} ({card.currency || 'INR'})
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
                            {card.account_name} (<span className="mono">{formatAccountNumber(card.account_number)}</span>)
                          </span>
                          <div style={{ display: 'flex', gap: 8 }}>
                            <button
                              className="btn btn-outline btn-sm"
                              onClick={() => setRevealedCards((p) => ({ ...p, [card.id]: !p[card.id] }))}
                            >
                              {isRevealed ? <EyeOff size={14} /> : <Eye size={14} />}
                              {isRevealed ? 'Hide' : 'Reveal'}
                            </button>
                            {card.status !== 'cancelled' && (
                              <button className="btn btn-outline btn-sm" onClick={() => handleToggleCardFreeze(card.id)}>
                                {card.status === 'active' ? <Snowflake size={14} /> : <Unlock size={14} />}
                                {card.status === 'active' ? 'Freeze' : 'Unfreeze'}
                              </button>
                            )}
                          </div>
                        </div>

                        {card.status !== 'cancelled' && (
                          <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 8 }}>
                            <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                              <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>Daily Spend Limit ({card.currency}):</span>
                              <input
                                className="input mono"
                                type="number"
                                min="1"
                                style={{ width: 130, padding: '4px 8px', fontSize: 12.5 }}
                                value={cardLimits[card.id] || ''}
                                onChange={(e) => setCardLimits({ ...cardLimits, [card.id]: e.target.value })}
                              />
                              <button
                                className="btn btn-outline btn-sm"
                                onClick={async () => {
                                  setBanner({ type: '', text: '' });
                                  try {
                                    await apiFetch(`/api/customer/cards/${card.id}/limit`, {
                                      method: 'POST',
                                      body: JSON.stringify({
                                        dailySpendLimitCents: toMinorUnits(Number(cardLimits[card.id]), card.currency)
                                      })
                                    });
                                    setBanner({ type: 'success', text: 'Card daily spend limit updated.' });
                                    await loadDashboard();
                                  } catch (err) {
                                    setBanner({ type: 'error', text: err.message });
                                  }
                                }}
                              >
                                Update Limit
                              </button>
                            </div>
                            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', fontSize: 12, padding: 8, background: 'var(--surface-muted)', borderRadius: 8 }}>
                              <label style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                                <input
                                  type="checkbox"
                                  checked={cardControls[card.id]?.allowOnline ?? true}
                                  onChange={async (e) => {
                                    const next = { ...(cardControls[card.id] || { allowOnline: true, allowInternational: false, allowContactless: true }), allowOnline: e.target.checked };
                                    setCardControls({ ...cardControls, [card.id]: next });
                                    await apiFetch(`/api/cards/${card.id}/controls`, { method: 'PUT', body: JSON.stringify(next) }).catch(() => {});
                                  }}
                                />
                                Online
                              </label>
                              <label style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                                <input
                                  type="checkbox"
                                  checked={cardControls[card.id]?.allowContactless ?? true}
                                  onChange={async (e) => {
                                    const next = { ...(cardControls[card.id] || { allowOnline: true, allowInternational: false, allowContactless: true }), allowContactless: e.target.checked };
                                    setCardControls({ ...cardControls, [card.id]: next });
                                    await apiFetch(`/api/cards/${card.id}/controls`, { method: 'PUT', body: JSON.stringify(next) }).catch(() => {});
                                  }}
                                />
                                Contactless (NFC)
                              </label>
                              <label style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                                <input
                                  type="checkbox"
                                  checked={cardControls[card.id]?.allowInternational ?? false}
                                  onChange={async (e) => {
                                    const next = { ...(cardControls[card.id] || { allowOnline: true, allowInternational: false, allowContactless: true }), allowInternational: e.target.checked };
                                    setCardControls({ ...cardControls, [card.id]: next });
                                    await apiFetch(`/api/cards/${card.id}/controls`, { method: 'PUT', body: JSON.stringify(next) }).catch(() => {});
                                  }}
                                />
                                International
                              </label>
                            </div>
                          </div>
                        )}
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
                      placeholder="e.g. Rent / Vikram"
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
                        {formatAccountNumber(b.account_number)} • {b.ifsc_code || 'MRID0000001'}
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
                  placeholder="Search UTR, memo, account..."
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
                  <th>UTR / Reference</th>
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

      {activeTab === 'profile' && (
        <div className="even-col">
          <div className="panel">
            <div className="panel-header">
              <h3 className="panel-title">
                <Building size={18} color="#1d4ed8" /> Profile, KYC & Home Branch Transfer
              </h3>
            </div>
            <div className="panel-body">
              <div style={{ background: 'var(--surface-muted)', padding: 14, borderRadius: 10, marginBottom: 16, fontSize: 13 }}>
                <div><strong>Legal Name:</strong> {dashboard.profile?.full_name || user.full_name}</div>
                <div><strong>Email:</strong> <span className="mono">{dashboard.profile?.email || user.email}</span></div>
                <div>
                  <strong>PAN:</strong> <span className="mono">{dashboard.profile?.pan_number || '—'}</span> •{' '}
                  <strong>Aadhaar:</strong> <span className="mono">{dashboard.profile?.national_id || '—'}</span>
                </div>
                <div>
                  <strong>Current Home Branch:</strong> {dashboard.profile?.branch_name} (
                  <span className="mono">{dashboard.profile?.branch_ifsc}</span>)
                </div>
              </div>

              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  setBanner({ type: '', text: '' });
                  setSubmitting(true);
                  try {
                    await apiFetch('/api/customer/profile', {
                      method: 'PATCH',
                      body: JSON.stringify({
                        phone: profileForm.phone,
                        address: profileForm.address,
                        preferredCurrency: profileForm.preferredCurrency,
                        branchId: Number(profileForm.branchId),
                        applyBranchToAccounts: profileForm.applyBranchToAccounts
                      })
                    });
                    setBanner({ type: 'success', text: 'Profile and home branch settings updated.' });
                    await loadDashboard();
                  } catch (err) {
                    setBanner({ type: 'error', text: err.message });
                  } finally {
                    setSubmitting(false);
                  }
                }}
              >
                <div className="form-grid">
                  <div className="field">
                    <label>Mobile Phone</label>
                    <input
                      className="input"
                      value={profileForm.phone}
                      onChange={(e) => setProfileForm({ ...profileForm, phone: e.target.value })}
                      placeholder="+91-98200-12345"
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
                  <label>Registered Address</label>
                  <input
                    className="input"
                    value={profileForm.address}
                    onChange={(e) => setProfileForm({ ...profileForm, address: e.target.value })}
                    placeholder="Residential or corporate address"
                  />
                </div>

                <div className="field">
                  <label>Home Branch (IFSC)</label>
                  <select
                    className="select"
                    value={profileForm.branchId}
                    onChange={(e) => setProfileForm({ ...profileForm, branchId: e.target.value })}
                  >
                    {branches.map((b) => (
                      <option key={b.id} value={b.id}>{b.name} — {b.city} ({b.ifsc_code})</option>
                    ))}
                  </select>
                </div>

                <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, marginBottom: 14, cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={profileForm.applyBranchToAccounts}
                    onChange={(e) => setProfileForm({ ...profileForm, applyBranchToAccounts: e.target.checked })}
                  />
                  Update my open accounts & IFSC codes when changing branch
                </label>

                <button className="btn btn-primary" style={{ width: '100%' }} disabled={submitting}>
                  Save Profile & Branch Changes
                </button>
              </form>
            </div>
          </div>

          <div className="panel">
            <div className="panel-header">
              <h3 className="panel-title">
                <ShieldCheck size={18} color="#059669" /> Portal Security & Password
              </h3>
            </div>
            <div className="panel-body">
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  setBanner({ type: '', text: '' });
                  setSubmitting(true);
                  try {
                    await apiFetch('/api/customer/change-password', {
                      method: 'POST',
                      body: JSON.stringify(pwForm)
                    });
                    setPwForm({ currentPassword: '', newPassword: '' });
                    setBanner({ type: 'success', text: 'Your portal password has been updated.' });
                  } catch (err) {
                    setBanner({ type: 'error', text: err.message });
                  } finally {
                    setSubmitting(false);
                  }
                }}
              >
                <div className="field">
                  <label>Current Password</label>
                  <input
                    className="input"
                    type="password"
                    required
                    value={pwForm.currentPassword}
                    onChange={(e) => setPwForm({ ...pwForm, currentPassword: e.target.value })}
                  />
                </div>
                <div className="field">
                  <label>New Password (min 6 chars)</label>
                  <input
                    className="input"
                    type="password"
                    required
                    minLength={6}
                    value={pwForm.newPassword}
                    onChange={(e) => setPwForm({ ...pwForm, newPassword: e.target.value })}
                  />
                </div>
                <button className="btn btn-emerald" style={{ width: '100%' }} disabled={submitting}>
                  Update Portal Password
                </button>
              </form>

              <hr style={{ border: 'none', borderTop: '1px solid var(--border)', margin: '20px 0' }} />

              <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    setBanner({ type: '', text: '' });
                    try {
                      await apiFetch('/api/security/txn-pin', { method: 'POST', body: JSON.stringify({ pin: txnPinInput }) });
                      setTxnPinInput('');
                      setBanner({ type: 'success', text: 'Transaction PIN saved.' });
                      await loadDashboard();
                    } catch (err) {
                      setBanner({ type: 'error', text: err.message });
                    }
                  }}
                  style={{ display: 'flex', gap: 8, alignItems: 'center' }}
                >
                  <input
                    className="input mono"
                    type="password"
                    maxLength={6}
                    required
                    value={txnPinInput}
                    onChange={(e) => setTxnPinInput(e.target.value)}
                    placeholder={securityInfo?.hasTxnPin ? 'Update 4-6 digit Transaction PIN' : 'Set 4-6 digit Transaction PIN'}
                  />
                  <button className="btn btn-outline btn-sm">Save PIN</button>
                </form>

                <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: 10, border: '1px solid var(--border)', borderRadius: 8, fontSize: 13 }}>
                  <span>Two-Factor OTP Verification (MFA)</span>
                  <input
                    type="checkbox"
                    checked={Boolean(securityInfo?.mfaEnabled)}
                    onChange={async (e) => {
                      await apiFetch('/api/security/mfa', { method: 'POST', body: JSON.stringify({ enabled: e.target.checked }) });
                      await loadDashboard();
                    }}
                  />
                </label>

                <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                  Active Sessions: <strong>{securityInfo?.activeSessionsCount ?? 1}</strong> • Simulated Credit Score:{' '}
                  <strong className="mono">{securityInfo?.creditScore ?? 765}</strong>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {activeTab === 'upi' && (
        <UpiHub numberSystem={numberSystem} onOpenReceipt={onOpenReceipt} onDataChanged={loadDashboard} />
      )}

      {activeTab === 'wealth' && (
        <WealthLoansHub accounts={accounts} numberSystem={numberSystem} onDataChanged={loadDashboard} />
      )}

      {activeTab === 'services' && (
        <ServicesHub
          accounts={accounts}
          cards={cards}
          beneficiaries={beneficiaries}
          numberSystem={numberSystem}
          onOpenReceipt={onOpenReceipt}
          onDataChanged={loadDashboard}
        />
      )}

      {showNewAccount && (
        <div className="modal-backdrop" onClick={() => setShowNewAccount(false)}>
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            <div className="panel-header">
              <h3 className="panel-title">
                <Building size={18} color="#1d4ed8" /> Open INR or Multi-Currency Account
              </h3>
              <button className="btn btn-ghost btn-sm" onClick={() => setShowNewAccount(false)}>Close</button>
            </div>
            <div className="panel-body">
              {justCreatedAcc ? (
                <div>
                  <div className="alert alert-success">
                    New {justCreatedAcc.currency} account opened! Its unique 12-digit account number has been permanently generated.
                  </div>
                  <div style={{ background: '#0f172a', color: '#fff', borderRadius: 12, padding: 18, marginBottom: 16 }}>
                    <div style={{ fontSize: 12, color: '#94a3b8' }}>
                      {justCreatedAcc.account_name} ({justCreatedAcc.account_type} • {justCreatedAcc.currency})
                    </div>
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
                  <div className="form-grid">
                    <div className="field">
                      <label>Account Type</label>
                      <select className="select" value={newAccType} onChange={(e) => setNewAccType(e.target.value)}>
                        <option value="savings">Savings Account ({(settings.savingsApyBps / 100).toFixed(2)}% p.a.)</option>
                        <option value="checking">Current Account</option>
                        <option value="business">Business Operating</option>
                      </select>
                    </div>
                    <div className="field">
                      <label>Account Currency</label>
                      <select className="select" value={newAccCurrency} onChange={(e) => setNewAccCurrency(e.target.value)}>
                        {CURRENCY_LIST.map((c) => (
                          <option key={c.code} value={c.code}>
                            {c.code} ({c.symbol}) — {c.name} {c.primary ? '★ Primary' : ''}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                  <div className="field">
                    <label>Account Nickname</label>
                    <input
                      className="input"
                      value={newAccName}
                      onChange={(e) => setNewAccName(e.target.value)}
                      placeholder={`e.g. Travel Wallet (${newAccCurrency})`}
                    />
                  </div>
                  <div className="field">
                    <label>Issuing Branch (IFSC)</label>
                    <select className="select" value={newAccBranch} onChange={(e) => setNewAccBranch(e.target.value)}>
                      {branches.map((b) => (
                        <option key={b.id} value={b.id}>{b.city} — {b.ifsc_code}</option>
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
      <AiAssistantDrawer />
    </div>
  );
}
