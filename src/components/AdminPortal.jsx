import React, { useEffect, useState } from 'react';
import {
  CheckCircle2,
  AlertTriangle,
  Users,
  Sliders,
  Sparkles,
  Building2,
  ScrollText,
  UserPlus,
  RefreshCw,
  Database,
  Copy,
  Check,
  Globe2,
  Eye
} from 'lucide-react';
import { apiFetch, convertMinor, formatCurrency, formatDateTime } from '../api';
import CustomerProfileModal from './CustomerProfileModal';
import StaffProfileModal from './StaffProfileModal';

export default function AdminPortal({ user = { role: 'admin' }, activeTab, onOpenReceipt, displayCurrency = 'INR', numberSystem = 'indian' }) {
  const [overview, setOverview] = useState(null);
  const [users, setUsers] = useState([]);
  const [auditLogs, setAuditLogs] = useState([]);
  const [loading, setLoading] = useState(true);
  const [banner, setBanner] = useState({ type: '', text: '' });
  const [submitting, setSubmitting] = useState(false);
  const [copiedSchema, setCopiedSchema] = useState(false);

  const [staffForm, setStaffForm] = useState({
    fullName: '',
    email: '',
    password: '',
    role: 'bank_teller',
    branchId: '1',
    phone: ''
  });

  const [settingsForm, setSettingsForm] = useState({});
  const [fxForm, setFxForm] = useState({});

  const [branchForm, setBranchForm] = useState({
    code: '',
    name: '',
    ifscCode: '',
    swiftCode: 'MRIDINBBXXX',
    city: ''
  });

  const [auditFilter, setAuditFilter] = useState('');
  const [inspectCustomerId, setInspectCustomerId] = useState(null);
  const [inspectStaffId, setInspectStaffId] = useState(null);
  const isReadOnly = user?.role === 'auditor';

  async function loadAdminData() {
    try {
      const [ov, usr, logs] = await Promise.all([
        apiFetch('/api/admin/overview'),
        apiFetch('/api/admin/users'),
        apiFetch('/api/admin/audit-logs?limit=150')
      ]);
      setOverview(ov);
      setUsers(usr.users || []);
      setAuditLogs(logs.logs || []);

      const sMap = {};
      for (const s of ov.settings || []) sMap[s.key] = s.value;
      setSettingsForm(sMap);

      const fMap = {};
      for (const f of ov.fxRates || []) fMap[f.currency_code] = String(f.rate_to_inr);
      setFxForm(fMap);
    } catch (err) {
      setBanner({ type: 'error', text: err.message });
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadAdminData();
  }, []);

  async function handleCopySchema() {
    try {
      const res = await apiFetch('/api/admin/supabase-schema');
      await navigator.clipboard.writeText(res.schemaSql);
      setCopiedSchema(true);
      setTimeout(() => setCopiedSchema(false), 2000);
    } catch (err) {
      setBanner({ type: 'error', text: err.message });
    }
  }

  async function handleCreateStaff(e) {
    e.preventDefault();
    setBanner({ type: '', text: '' });
    setSubmitting(true);
    try {
      const res = await apiFetch('/api/admin/staff', {
        method: 'POST',
        body: JSON.stringify({ ...staffForm, branchId: Number(staffForm.branchId) })
      });
      setBanner({
        type: 'success',
        text: `Provisioned ${res.user.role} account for ${res.user.full_name} (${res.user.email}).`
      });
      setStaffForm({ fullName: '', email: '', password: '', role: 'bank_teller', branchId: '1', phone: '' });
      await loadAdminData();
    } catch (err) {
      setBanner({ type: 'error', text: err.message });
    } finally {
      setSubmitting(false);
    }
  }

  async function handleToggleUserStatus(target) {
    const nextStatus = target.status === 'active' ? 'suspended' : 'active';
    setBanner({ type: '', text: '' });
    try {
      await apiFetch(`/api/admin/users/${target.id}/status`, {
        method: 'POST',
        body: JSON.stringify({ status: nextStatus })
      });
      setBanner({ type: 'success', text: `User ${target.email} is now ${nextStatus}.` });
      await loadAdminData();
    } catch (err) {
      setBanner({ type: 'error', text: err.message });
    }
  }

  async function handleSaveSettings(e) {
    e.preventDefault();
    setBanner({ type: '', text: '' });
    setSubmitting(true);
    try {
      await apiFetch('/api/admin/settings', {
        method: 'PUT',
        body: JSON.stringify({ settings: settingsForm })
      });
      setBanner({ type: 'success', text: 'Global banking rules updated and logged.' });
      await loadAdminData();
    } catch (err) {
      setBanner({ type: 'error', text: err.message });
    } finally {
      setSubmitting(false);
    }
  }

  async function handleSaveFxRates(e) {
    e.preventDefault();
    setBanner({ type: '', text: '' });
    setSubmitting(true);
    try {
      await apiFetch('/api/admin/fx-rates', {
        method: 'PUT',
        body: JSON.stringify({ rates: fxForm })
      });
      setBanner({ type: 'success', text: 'Live INR FX conversion rates updated!' });
      await loadAdminData();
    } catch (err) {
      setBanner({ type: 'error', text: err.message });
    } finally {
      setSubmitting(false);
    }
  }

  async function handleRunInterestBatch() {
    setBanner({ type: '', text: '' });
    setSubmitting(true);
    try {
      const res = await apiFetch('/api/admin/interest-batch', { method: 'POST' });
      setBanner({
        type: 'success',
        text: `Monthly Interest Batch complete! Paid ${formatCurrency(res.totalInterestCents, 'INR', numberSystem)} across ${res.paidCount} INR savings accounts at ${res.apyPercent.toFixed(2)}% p.a.`
      });
      await loadAdminData();
    } catch (err) {
      setBanner({ type: 'error', text: err.message });
    } finally {
      setSubmitting(false);
    }
  }

  async function handleCreateBranch(e) {
    e.preventDefault();
    setBanner({ type: '', text: '' });
    setSubmitting(true);
    try {
      const res = await apiFetch('/api/admin/branches', {
        method: 'POST',
        body: JSON.stringify(branchForm)
      });
      setBanner({ type: 'success', text: `Created Branch ${res.branch.code} — ${res.branch.name} (${res.branch.ifsc_code}).` });
      setBranchForm({ code: '', name: '', ifscCode: '', swiftCode: 'MRIDINBBXXX', city: '' });
      await loadAdminData();
    } catch (err) {
      setBanner({ type: 'error', text: err.message });
    } finally {
      setSubmitting(false);
    }
  }

  if (loading || !overview) {
    return <div style={{ color: 'var(--text-muted)' }}>Loading System Admin console...</div>;
  }

  const { integrity, dbStatus, branches, txnStats } = overview;
  const ratesMap = Object.fromEntries((overview.fxRates || []).map((r) => [r.currency_code, r.rate_to_inr]));
  const showConverted = (inrPaise) =>
    formatCurrency(convertMinor(inrPaise, 'INR', displayCurrency, ratesMap), displayCurrency, numberSystem);

  const filteredLogs = auditLogs.filter((l) => {
    if (!auditFilter.trim()) return true;
    const q = auditFilter.toLowerCase();
    return (
      l.action.toLowerCase().includes(q) ||
      (l.actor_email || '').toLowerCase().includes(q) ||
      (l.details || '').toLowerCase().includes(q) ||
      (l.target_id || '').toLowerCase().includes(q)
    );
  });

  return (
    <div>
      {banner.text && (
        <div className={`alert ${banner.type === 'error' ? 'alert-error' : 'alert-success'}`}>
          <span style={{ flex: 1 }}>{banner.text}</span>
          <button className="btn btn-ghost btn-sm" onClick={() => setBanner({ type: '', text: '' })}>Dismiss</button>
        </div>
      )}

      {activeTab === 'overview' && (
        <>
          <div className={`alert ${integrity.balanced ? 'alert-success' : 'alert-error'}`} style={{ alignItems: 'center' }}>
            {integrity.balanced ? <CheckCircle2 size={20} /> : <AlertTriangle size={20} />}
            <div style={{ flex: 1 }}>
              <strong>
                Multi-Currency Double-Entry Ledger Audit:{' '}
                {integrity.balanced ? 'BALANCED (0.00 Discrepancy Across All Currencies)' : 'IMBALANCE DETECTED'}
              </strong>
              <div style={{ fontSize: 12.5, marginTop: 2 }}>
                Journal Entries: <span className="mono">{integrity.entryCount}</span> • Consolidated INR Debits:{' '}
                <span className="mono">{showConverted(integrity.totalDebitsCents)}</span> • Consolidated INR Credits:{' '}
                <span className="mono">{showConverted(integrity.totalCreditsCents)}</span>
              </div>
            </div>
            <button className="btn btn-outline btn-sm" onClick={loadAdminData}>
              <RefreshCw size={13} /> Re-verify
            </button>
          </div>

          <div className="panel">
            <div className="panel-header">
              <h3 className="panel-title">
                <Database size={18} color="#059669" /> Supabase Cloud Database Connection
              </h3>
              <span className={`badge ${dbStatus.mode === 'local_sqlite' ? 'badge-amber' : 'badge-green'}`}>
                {dbStatus.modeLabel}
              </span>
            </div>
            <div className="panel-body" style={{ fontSize: 13.5 }}>
              <div className="form-grid" style={{ marginBottom: 12 }}>
                <div>
                  <div><strong>Active Mode:</strong> {dbStatus.modeLabel}</div>
                  <div><strong>Connection Healthy:</strong> {dbStatus.connected ? 'Yes' : 'No'}</div>
                  <div><strong>Schema Ready:</strong> {dbStatus.schemaReady ? 'Yes' : 'Run supabase/schema.sql'}</div>
                </div>
                <div>
                  <div><strong>SUPABASE_URL:</strong> {dbStatus.supabaseUrlConfigured ? dbStatus.supabaseUrlPreview : 'Not set in .env'}</div>
                  <div><strong>SERVICE_ROLE_KEY:</strong> {dbStatus.serviceRoleConfigured ? 'Configured' : 'Not set in .env'}</div>
                  <div><strong>DATABASE_URL (Direct PG):</strong> {dbStatus.databaseUrlConfigured ? 'Configured (auto-schema)' : 'Optional / Not set'}</div>
                </div>
              </div>
              {dbStatus.error && <div className="alert alert-warn">{dbStatus.error}</div>}
              <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
                <button className="btn btn-outline btn-sm" onClick={handleCopySchema}>
                  {copiedSchema ? <Check size={14} color="#059669" /> : <Copy size={14} />}
                  {copiedSchema ? 'Copied supabase/schema.sql!' : 'Copy supabase/schema.sql for Supabase SQL Editor'}
                </button>
                <span style={{ fontSize: 12.5, color: 'var(--text-muted)' }}>
                  Add your Supabase URL & Service Role Key (or Postgres URI) to <span className="mono">d:\bank\.env</span> and restart the server to switch seamlessly to Supabase Cloud.
                </span>
              </div>
            </div>
          </div>

          <div className="kpi-grid">
            <div className="kpi-card">
              <div className="kpi-label">Total Bank Assets ({displayCurrency})</div>
              <div className="kpi-value mono">{showConverted(integrity.assetsCents)}</div>
              <div className="kpi-meta">Vault Cash + NPCI / FX Clearing</div>
            </div>
            <div className="kpi-card">
              <div className="kpi-label">Customer Deposit Liabilities</div>
              <div className="kpi-value mono" style={{ color: 'var(--primary)' }}>
                {showConverted(integrity.customerDepositsCents)}
              </div>
              <div className="kpi-meta">Capital Reserve: <span className="mono">{showConverted(integrity.bankCapitalCents)}</span></div>
            </div>
            <div className="kpi-card">
              <div className="kpi-label">Settled Transaction Volume</div>
              <div className="kpi-value mono" style={{ color: 'var(--emerald)' }}>
                {showConverted(txnStats.settled_volume_cents)}
              </div>
              <div className="kpi-meta">{txnStats.total_txns} total txns ({txnStats.pending_count} pending)</div>
            </div>
            <div className="kpi-card">
              <div className="kpi-label">Fee Income vs Interest Exp</div>
              <div className="kpi-value mono">
                {showConverted(integrity.feeIncomeCents - integrity.interestExpenseCents)}
              </div>
              <div className="kpi-meta">
                Fees: <span className="mono">{showConverted(integrity.feeIncomeCents)}</span>
              </div>
            </div>
          </div>

          {integrity.perCurrency?.length > 0 && (
            <div className="panel">
              <div className="panel-header">
                <h3 className="panel-title">Per-Currency Ledger Balance Verification</h3>
              </div>
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Currency</th>
                      <th>Journal Entries</th>
                      <th>Total Debits</th>
                      <th>Total Credits</th>
                      <th style={{ textAlign: 'right' }}>Discrepancy</th>
                    </tr>
                  </thead>
                  <tbody>
                    {integrity.perCurrency.map((row) => (
                      <tr key={row.currency}>
                        <td><span className="badge badge-blue mono">{row.currency}</span></td>
                        <td className="mono">{row.entries}</td>
                        <td className="mono">{formatCurrency(row.debits, row.currency, numberSystem)}</td>
                        <td className="mono">{formatCurrency(row.credits, row.currency, numberSystem)}</td>
                        <td className="mono" style={{ textAlign: 'right', fontWeight: 700, color: row.discrepancy === 0 ? 'var(--emerald)' : 'var(--danger)' }}>
                          {formatCurrency(row.discrepancy, row.currency, numberSystem)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          <div className="panel">
            <div className="panel-header">
              <h3 className="panel-title">
                <Building2 size={18} color="#1d4ed8" /> Indian Branch Network (IFSC & SWIFT)
              </h3>
            </div>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Code</th>
                    <th>Branch Name</th>
                    <th>City</th>
                    <th>IFSC / SWIFT</th>
                    <th>Accounts</th>
                    <th style={{ textAlign: 'right' }}>Total Deposits ({displayCurrency})</th>
                  </tr>
                </thead>
                <tbody>
                  {branches.map((b) => (
                    <tr key={b.id}>
                      <td className="mono" style={{ fontWeight: 700 }}>{b.code}</td>
                      <td style={{ fontWeight: 600 }}>{b.name}</td>
                      <td>{b.city}</td>
                      <td className="mono" style={{ fontSize: 12 }}>
                        {b.ifsc_code} / {b.swift_code}
                      </td>
                      <td className="mono">{b.account_count}</td>
                      <td className="mono" style={{ textAlign: 'right', fontWeight: 700 }}>
                        {showConverted(b.total_deposits_cents)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}

      {activeTab === 'users' && (
        <div className="two-col">
          <div className="panel">
            <div className="panel-header">
              <h3 className="panel-title">
                <Users size={18} color="#1d4ed8" /> All Platform Users ({users.length})
              </h3>
            </div>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>User</th>
                    <th>Role</th>
                    <th>Branch</th>
                    <th>Accounts / Net ({displayCurrency})</th>
                    <th>Status</th>
                    <th style={{ textAlign: 'right' }}>Control</th>
                  </tr>
                </thead>
                <tbody>
                  {users.map((u) => (
                    <tr
                      key={u.id}
                      style={{ cursor: 'pointer' }}
                      onClick={() => (u.role === 'customer' ? setInspectCustomerId(u.id) : setInspectStaffId(u.id))}
                    >
                      <td>
                        <div style={{ fontWeight: 600, color: 'var(--primary)' }}>{u.full_name}</div>
                        <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>{u.email}</div>
                      </td>
                      <td>
                        <span className={`badge ${u.role === 'admin' ? 'badge-purple' : u.role.startsWith('bank') ? 'badge-blue' : 'badge-slate'}`}>
                          {u.role.replace('_', ' ')}
                        </span>
                      </td>
                      <td style={{ fontSize: 12.5 }}>{u.branch_name || '—'}</td>
                      <td className="mono" style={{ fontSize: 12.5 }}>
                        {u.role === 'customer' ? `${u.account_count} acc • ${showConverted(u.total_balance_cents)}` : 'Staff'}
                      </td>
                      <td>
                        <span className={`badge ${u.status === 'active' ? 'badge-green' : 'badge-red'}`}>
                          {u.status}
                        </span>
                      </td>
                      <td style={{ textAlign: 'right' }}>
                        <div style={{ display: 'inline-flex', gap: 6 }}>
                          <button
                            className="btn btn-primary btn-sm"
                            onClick={(e) => {
                              e.stopPropagation();
                              u.role === 'customer' ? setInspectCustomerId(u.id) : setInspectStaffId(u.id);
                            }}
                          >
                            <Eye size={12} /> Details
                          </button>
                          {!isReadOnly && (
                            <button
                              className="btn btn-outline btn-sm"
                              onClick={(e) => {
                                e.stopPropagation();
                                handleToggleUserStatus(u);
                              }}
                            >
                              {u.status === 'active' ? 'Suspend' : 'Activate'}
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

          <div className="panel">
            <div className="panel-header">
              <h3 className="panel-title">
                <UserPlus size={18} color="#059669" /> Provision Bank Staff / Admin
              </h3>
            </div>
            <div className="panel-body">
              <form onSubmit={handleCreateStaff}>
                <div className="field">
                  <label>Staff Full Name *</label>
                  <input
                    className="input"
                    required
                    value={staffForm.fullName}
                    onChange={(e) => setStaffForm({ ...staffForm, fullName: e.target.value })}
                    placeholder="e.g. Siddharth Verma"
                  />
                </div>
                <div className="field">
                  <label>Corporate Email *</label>
                  <input
                    className="input"
                    type="email"
                    required
                    value={staffForm.email}
                    onChange={(e) => setStaffForm({ ...staffForm, email: e.target.value })}
                    placeholder="siddharth@meridianbank.in"
                  />
                </div>
                <div className="field">
                  <label>Initial Password *</label>
                  <input
                    className="input"
                    type="password"
                    required
                    minLength={6}
                    value={staffForm.password}
                    onChange={(e) => setStaffForm({ ...staffForm, password: e.target.value })}
                  />
                </div>
                <div className="form-grid">
                  <div className="field">
                    <label>Role</label>
                    <select className="select" value={staffForm.role} onChange={(e) => setStaffForm({ ...staffForm, role: e.target.value })}>
                      <option value="bank_teller">Bank Teller</option>
                      <option value="bank_officer">Bank Officer</option>
                      <option value="branch_manager">Branch Manager</option>
                      <option value="compliance_officer">Compliance Officer (KYC/AML)</option>
                      <option value="fraud_analyst">Fraud Analyst</option>
                      <option value="treasury_officer">Treasury Officer</option>
                      <option value="support_agent">Support Agent</option>
                      <option value="auditor">Auditor (Read-Only)</option>
                      <option value="admin">System Admin</option>
                    </select>
                  </div>
                  <div className="field">
                    <label>Assigned Branch</label>
                    <select className="select" value={staffForm.branchId} onChange={(e) => setStaffForm({ ...staffForm, branchId: e.target.value })}>
                      {branches.map((b) => (
                        <option key={b.id} value={b.id}>{b.code} — {b.city}</option>
                      ))}
                    </select>
                  </div>
                </div>
                <button className="btn btn-primary" style={{ width: '100%' }} disabled={submitting}>
                  Create Staff Account
                </button>
              </form>
            </div>
          </div>
        </div>
      )}

      {activeTab === 'settings' && (
        <div className="even-col">
          <div className="panel">
            <div className="panel-header">
              <h3 className="panel-title">
                <Sliders size={18} color="#1d4ed8" /> Core Banking Policy (INR Paise)
              </h3>
            </div>
            <div className="panel-body">
              <form onSubmit={handleSaveSettings}>
                <div className="field">
                  <label>Standard KYC Daily Limit (INR paise — 10000000 = ₹1,00,000)</label>
                  <input
                    className="input mono"
                    type="number"
                    value={settingsForm.default_daily_limit_cents || ''}
                    onChange={(e) => setSettingsForm({ ...settingsForm, default_daily_limit_cents: e.target.value })}
                  />
                </div>
                <div className="field">
                  <label>Verified KYC Daily Limit (INR paise — 250000000 = ₹25,00,000)</label>
                  <input
                    className="input mono"
                    type="number"
                    value={settingsForm.verified_daily_limit_cents || ''}
                    onChange={(e) => setSettingsForm({ ...settingsForm, verified_daily_limit_cents: e.target.value })}
                  />
                </div>
                <div className="field">
                  <label>RTGS / High-Value Officer Approval Threshold (INR paise — 20000000 = ₹2,00,000)</label>
                  <input
                    className="input mono"
                    type="number"
                    value={settingsForm.high_value_threshold_cents || ''}
                    onChange={(e) => setSettingsForm({ ...settingsForm, high_value_threshold_cents: e.target.value })}
                  />
                </div>
                <div className="form-grid">
                  <div className="field">
                    <label>RTGS / Wire Fee (paise)</label>
                    <input
                      className="input mono"
                      type="number"
                      value={settingsForm.wire_fee_cents || ''}
                      onChange={(e) => setSettingsForm({ ...settingsForm, wire_fee_cents: e.target.value })}
                    />
                  </div>
                  <div className="field">
                    <label>Savings Rate (bps — 450 = 4.50%)</label>
                    <input
                      className="input mono"
                      type="number"
                      value={settingsForm.savings_apy_bps || ''}
                      onChange={(e) => setSettingsForm({ ...settingsForm, savings_apy_bps: e.target.value })}
                    />
                  </div>
                </div>
                <div className="field">
                  <label>Self-Service Customer Registration</label>
                  <select
                    className="select"
                    value={settingsForm.allow_registrations || 'true'}
                    onChange={(e) => setSettingsForm({ ...settingsForm, allow_registrations: e.target.value })}
                  >
                    <option value="true">Enabled</option>
                    <option value="false">Paused</option>
                  </select>
                </div>
                <button className="btn btn-primary" style={{ width: '100%' }} disabled={submitting}>
                  Save Global Policy Rules
                </button>
              </form>

              <hr style={{ border: 'none', borderTop: '1px solid var(--border)', margin: '24px 0' }} />

              <h4 style={{ margin: '0 0 10px', fontSize: 14, display: 'flex', alignItems: 'center', gap: 6 }}>
                <Sparkles size={15} color="#059669" /> Monthly INR Savings Interest Batch
              </h4>
              <button className="btn btn-emerald" onClick={handleRunInterestBatch} disabled={submitting}>
                <Sparkles size={15} /> Run Monthly INR Interest Batch
              </button>
            </div>
          </div>

          <div className="panel">
            <div className="panel-header">
              <h3 className="panel-title">
                <Globe2 size={18} color="#059669" /> Multi-Currency FX Rates (INR Base)
              </h3>
            </div>
            <div className="panel-body">
              <form onSubmit={handleSaveFxRates}>
                <div className="form-grid">
                  {Object.keys(fxForm)
                    .filter((c) => c !== 'INR')
                    .map((code) => (
                      <div className="field" key={code}>
                        <label>1 {code} = ? INR (₹)</label>
                        <input
                          className="input mono"
                          type="number"
                          step="0.01"
                          min="0.01"
                          value={fxForm[code] || ''}
                          onChange={(e) => setFxForm({ ...fxForm, [code]: e.target.value })}
                        />
                      </div>
                    ))}
                </div>
                <button className="btn btn-primary" style={{ width: '100%' }} disabled={submitting}>
                  Update Live FX Rates
                </button>
              </form>

              <hr style={{ border: 'none', borderTop: '1px solid var(--border)', margin: '24px 0' }} />

              <h4 style={{ margin: '0 0 12px', fontSize: 14 }}>Register New Indian Branch</h4>
              <form onSubmit={handleCreateBranch}>
                <div className="form-grid">
                  <div className="field">
                    <label>2-Digit Code *</label>
                    <input
                      className="input mono"
                      maxLength={2}
                      required
                      value={branchForm.code}
                      onChange={(e) => setBranchForm({ ...branchForm, code: e.target.value })}
                      placeholder="04"
                    />
                  </div>
                  <div className="field">
                    <label>City *</label>
                    <input
                      className="input"
                      required
                      value={branchForm.city}
                      onChange={(e) => setBranchForm({ ...branchForm, city: e.target.value })}
                      placeholder="Hyderabad, TS"
                    />
                  </div>
                </div>
                <div className="field">
                  <label>Branch Name *</label>
                  <input
                    className="input"
                    required
                    value={branchForm.name}
                    onChange={(e) => setBranchForm({ ...branchForm, name: e.target.value })}
                    placeholder="HITEC City Branch"
                  />
                </div>
                <div className="form-grid">
                  <div className="field">
                    <label>IFSC Code *</label>
                    <input
                      className="input mono"
                      required
                      value={branchForm.ifscCode}
                      onChange={(e) => setBranchForm({ ...branchForm, ifscCode: e.target.value })}
                      placeholder="MRID0000004"
                    />
                  </div>
                  <div className="field">
                    <label>SWIFT Code</label>
                    <input
                      className="input mono"
                      value={branchForm.swiftCode}
                      onChange={(e) => setBranchForm({ ...branchForm, swiftCode: e.target.value })}
                    />
                  </div>
                </div>
                <button className="btn btn-outline">Add Branch</button>
              </form>
            </div>
          </div>
        </div>
      )}

      {activeTab === 'audit' && (
        <div className="panel">
          <div className="panel-header">
            <h3 className="panel-title">
              <ScrollText size={18} color="#6d28d9" /> Immutable Core Audit Log
            </h3>
            <input
              className="input"
              style={{ width: 260 }}
              placeholder="Filter action, actor, target..."
              value={auditFilter}
              onChange={(e) => setAuditFilter(e.target.value)}
            />
          </div>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Timestamp</th>
                  <th>Actor</th>
                  <th>Action</th>
                  <th>Target</th>
                  <th>Details</th>
                </tr>
              </thead>
              <tbody>
                {filteredLogs.map((log) => (
                  <tr key={log.id}>
                    <td style={{ fontSize: 12, whiteSpace: 'nowrap', color: 'var(--text-muted)' }}>
                      {formatDateTime(log.created_at)}
                    </td>
                    <td>
                      <div style={{ fontWeight: 600, fontSize: 12.5 }}>{log.actor_email}</div>
                      <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>{log.actor_role}</div>
                    </td>
                    <td>
                      <span className="badge badge-slate mono" style={{ fontSize: 11 }}>{log.action}</span>
                    </td>
                    <td className="mono" style={{ fontSize: 12 }}>{log.target_id || '—'}</td>
                    <td style={{ fontSize: 13 }}>{log.details}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {inspectCustomerId && (
        <CustomerProfileModal
          userId={inspectCustomerId}
          branches={overview.branches || []}
          isOfficerOrAdmin={!isReadOnly}
          numberSystem={numberSystem}
          onClose={() => setInspectCustomerId(null)}
          onOpenReceipt={onOpenReceipt}
          onDataChanged={loadAdminData}
        />
      )}

      {inspectStaffId && (
        <StaffProfileModal
          userId={inspectStaffId}
          isReadOnly={isReadOnly}
          onClose={() => setInspectStaffId(null)}
          onDataChanged={loadAdminData}
        />
      )}
    </div>
  );
}
