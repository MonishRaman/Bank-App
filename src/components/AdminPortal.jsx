import React, { useEffect, useState } from 'react';
import {
  ShieldCheck,
  CheckCircle2,
  AlertTriangle,
  Users,
  Sliders,
  Sparkles,
  Building2,
  ScrollText,
  UserPlus,
  RefreshCw
} from 'lucide-react';
import { apiFetch, formatCurrency, formatDateTime } from '../api';

export default function AdminPortal({ activeTab }) {
  const [overview, setOverview] = useState(null);
  const [users, setUsers] = useState([]);
  const [auditLogs, setAuditLogs] = useState([]);
  const [loading, setLoading] = useState(true);
  const [banner, setBanner] = useState({ type: '', text: '' });
  const [submitting, setSubmitting] = useState(false);

  // Staff provisioning form
  const [staffForm, setStaffForm] = useState({
    fullName: '',
    email: '',
    password: '',
    role: 'bank_teller',
    branchId: '1',
    phone: ''
  });

  // Settings form state
  const [settingsForm, setSettingsForm] = useState({});

  // New Branch form
  const [branchForm, setBranchForm] = useState({
    code: '',
    name: '',
    routingNumber: '',
    swiftCode: 'MRIDUS33XXX',
    city: ''
  });

  // Audit filter
  const [auditFilter, setAuditFilter] = useState('');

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
      for (const s of ov.settings || []) {
        sMap[s.key] = s.value;
      }
      setSettingsForm(sMap);
    } catch (err) {
      setBanner({ type: 'error', text: err.message });
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadAdminData();
  }, []);

  async function handleCreateStaff(e) {
    e.preventDefault();
    setBanner({ type: '', text: '' });
    setSubmitting(true);
    try {
      const res = await apiFetch('/api/admin/staff', {
        method: 'POST',
        body: JSON.stringify({
          ...staffForm,
          branchId: Number(staffForm.branchId)
        })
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

  async function handleRunInterestBatch() {
    setBanner({ type: '', text: '' });
    setSubmitting(true);
    try {
      const res = await apiFetch('/api/admin/interest-batch', { method: 'POST' });
      setBanner({
        type: 'success',
        text: `Monthly Interest Batch complete! Paid ${formatCurrency(res.totalInterestCents)} across ${res.paidCount} savings accounts at ${res.apyPercent.toFixed(2)}% APY.`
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
      setBanner({ type: 'success', text: `Created Branch ${res.branch.code} — ${res.branch.name}.` });
      setBranchForm({ code: '', name: '', routingNumber: '', swiftCode: 'MRIDUS33XXX', city: '' });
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

  const { integrity, branches, txnStats } = overview;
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
                Double-Entry Core Ledger Audit:{' '}
                {integrity.balanced ? 'BALANCED ($0.00 Discrepancy)' : 'IMBALANCE DETECTED'}
              </strong>
              <div style={{ fontSize: 12.5, marginTop: 2 }}>
                Journal Entries: <span className="mono">{integrity.entryCount}</span> • Total Debits:{' '}
                <span className="mono">{formatCurrency(integrity.totalDebitsCents)}</span> • Total Credits:{' '}
                <span className="mono">{formatCurrency(integrity.totalCreditsCents)}</span>
              </div>
            </div>
            <button className="btn btn-outline btn-sm" onClick={loadAdminData}>
              <RefreshCw size={13} /> Re-verify
            </button>
          </div>

          <div className="kpi-grid">
            <div className="kpi-card">
              <div className="kpi-label">Total Bank Assets (GL)</div>
              <div className="kpi-value mono">{formatCurrency(integrity.assetsCents)}</div>
              <div className="kpi-meta">Vault Cash + Clearing Receivables</div>
            </div>
            <div className="kpi-card">
              <div className="kpi-label">Customer Deposit Liabilities</div>
              <div className="kpi-value mono" style={{ color: 'var(--primary)' }}>
                {formatCurrency(integrity.customerDepositsCents)}
              </div>
              <div className="kpi-meta">Capital Reserve: <span className="mono">{formatCurrency(integrity.bankCapitalCents)}</span></div>
            </div>
            <div className="kpi-card">
              <div className="kpi-label">Settled Transaction Volume</div>
              <div className="kpi-value mono" style={{ color: 'var(--emerald)' }}>
                {formatCurrency(txnStats.settled_volume_cents)}
              </div>
              <div className="kpi-meta">{txnStats.total_txns} total txns ({txnStats.pending_count} pending)</div>
            </div>
            <div className="kpi-card">
              <div className="kpi-label">Net Fee Income vs Interest Exp</div>
              <div className="kpi-value mono">
                {formatCurrency(integrity.feeIncomeCents - integrity.interestExpenseCents)}
              </div>
              <div className="kpi-meta">
                Fees: <span className="mono">{formatCurrency(integrity.feeIncomeCents)}</span> • Interest:{' '}
                <span className="mono">{formatCurrency(integrity.interestExpenseCents)}</span>
              </div>
            </div>
          </div>

          <div className="panel">
            <div className="panel-header">
              <h3 className="panel-title">
                <Building2 size={18} color="#1d4ed8" /> Branch Network Deposit Summary
              </h3>
            </div>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Code</th>
                    <th>Branch Name</th>
                    <th>City</th>
                    <th>Routing / SWIFT</th>
                    <th>Customer Accounts</th>
                    <th style={{ textAlign: 'right' }}>Total Deposits</th>
                  </tr>
                </thead>
                <tbody>
                  {branches.map((b) => (
                    <tr key={b.id}>
                      <td className="mono" style={{ fontWeight: 700 }}>{b.code}</td>
                      <td style={{ fontWeight: 600 }}>{b.name}</td>
                      <td>{b.city}</td>
                      <td className="mono" style={{ fontSize: 12 }}>
                        {b.routing_number} / {b.swift_code}
                      </td>
                      <td className="mono">{b.account_count}</td>
                      <td className="mono" style={{ textAlign: 'right', fontWeight: 700 }}>
                        {formatCurrency(b.total_deposits_cents)}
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
                    <th>Accounts / Balance</th>
                    <th>Status</th>
                    <th style={{ textAlign: 'right' }}>Control</th>
                  </tr>
                </thead>
                <tbody>
                  {users.map((u) => (
                    <tr key={u.id}>
                      <td>
                        <div style={{ fontWeight: 600 }}>{u.full_name}</div>
                        <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>{u.email}</div>
                      </td>
                      <td>
                        <span
                          className={`badge ${
                            u.role === 'admin'
                              ? 'badge-purple'
                              : u.role.startsWith('bank')
                              ? 'badge-blue'
                              : 'badge-slate'
                          }`}
                        >
                          {u.role.replace('_', ' ')}
                        </span>
                      </td>
                      <td style={{ fontSize: 12.5 }}>{u.branch_name || '—'}</td>
                      <td className="mono" style={{ fontSize: 12.5 }}>
                        {u.role === 'customer' ? `${u.account_count} acc • ${formatCurrency(u.total_balance_cents)}` : 'Staff'}
                      </td>
                      <td>
                        <span className={`badge ${u.status === 'active' ? 'badge-green' : 'badge-red'}`}>
                          {u.status}
                        </span>
                      </td>
                      <td style={{ textAlign: 'right' }}>
                        <button
                          className="btn btn-outline btn-sm"
                          onClick={() => handleToggleUserStatus(u)}
                        >
                          {u.status === 'active' ? 'Suspend' : 'Activate'}
                        </button>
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
                    placeholder="e.g. Sophia Patel"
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
                    placeholder="sophia@meridianbank.com"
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
                    <select
                      className="select"
                      value={staffForm.role}
                      onChange={(e) => setStaffForm({ ...staffForm, role: e.target.value })}
                    >
                      <option value="bank_teller">Bank Teller</option>
                      <option value="bank_officer">Bank Officer</option>
                      <option value="admin">System Admin</option>
                    </select>
                  </div>
                  <div className="field">
                    <label>Assigned Branch</label>
                    <select
                      className="select"
                      value={staffForm.branchId}
                      onChange={(e) => setStaffForm({ ...staffForm, branchId: e.target.value })}
                    >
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
                <Sliders size={18} color="#1d4ed8" /> Core Banking Policy & Fee Rules
              </h3>
            </div>
            <div className="panel-body">
              <form onSubmit={handleSaveSettings}>
                <div className="field">
                  <label>Standard KYC Daily Transfer Limit (cents — e.g. 1000000 = $10,000)</label>
                  <input
                    className="input mono"
                    type="number"
                    value={settingsForm.default_daily_limit_cents || ''}
                    onChange={(e) => setSettingsForm({ ...settingsForm, default_daily_limit_cents: e.target.value })}
                  />
                </div>
                <div className="field">
                  <label>Verified KYC Daily Transfer Limit (cents)</label>
                  <input
                    className="input mono"
                    type="number"
                    value={settingsForm.verified_daily_limit_cents || ''}
                    onChange={(e) => setSettingsForm({ ...settingsForm, verified_daily_limit_cents: e.target.value })}
                  />
                </div>
                <div className="field">
                  <label>High-Value Officer Approval Threshold (cents — e.g. 2500000 = $25,000)</label>
                  <input
                    className="input mono"
                    type="number"
                    value={settingsForm.high_value_threshold_cents || ''}
                    onChange={(e) => setSettingsForm({ ...settingsForm, high_value_threshold_cents: e.target.value })}
                  />
                </div>
                <div className="form-grid">
                  <div className="field">
                    <label>Wire Fee (cents)</label>
                    <input
                      className="input mono"
                      type="number"
                      value={settingsForm.wire_fee_cents || ''}
                      onChange={(e) => setSettingsForm({ ...settingsForm, wire_fee_cents: e.target.value })}
                    />
                  </div>
                  <div className="field">
                    <label>Savings APY (bps — 425 = 4.25%)</label>
                    <input
                      className="input mono"
                      type="number"
                      value={settingsForm.savings_apy_bps || ''}
                      onChange={(e) => setSettingsForm({ ...settingsForm, savings_apy_bps: e.target.value })}
                    />
                  </div>
                </div>
                <div className="field">
                  <label>Allow Self-Service Customer Registration</label>
                  <select
                    className="select"
                    value={settingsForm.allow_registrations || 'true'}
                    onChange={(e) => setSettingsForm({ ...settingsForm, allow_registrations: e.target.value })}
                  >
                    <option value="true">Enabled (Customers can open accounts online)</option>
                    <option value="false">Paused (Branch onboarding only)</option>
                  </select>
                </div>
                <button className="btn btn-primary" style={{ width: '100%' }} disabled={submitting}>
                  Save Global Policy Rules
                </button>
              </form>
            </div>
          </div>

          <div className="panel">
            <div className="panel-header">
              <h3 className="panel-title">
                <Sparkles size={18} color="#059669" /> Treasury Batch Operations
              </h3>
            </div>
            <div className="panel-body">
              <p style={{ fontSize: 13.5, color: 'var(--text-secondary)', marginTop: 0, lineHeight: 1.6 }}>
                Run the end-of-month Savings Interest Payout job. Calculates 1/12th of the configured{' '}
                <strong>{((Number(settingsForm.savings_apy_bps) || 425) / 100).toFixed(2)}% APY</strong> across every
                active Savings account and posts double-entry credits from <span className="mono">GL-INT-EXPENSE</span>.
              </p>
              <button className="btn btn-emerald" onClick={handleRunInterestBatch} disabled={submitting}>
                <Sparkles size={15} /> Run Monthly Savings Interest Batch
              </button>

              <hr style={{ border: 'none', borderTop: '1px solid var(--border)', margin: '24px 0' }} />

              <h4 style={{ margin: '0 0 12px', fontSize: 14 }}>Register New Bank Branch</h4>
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
                      placeholder="Austin, TX"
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
                    placeholder="Texas Innovation Branch"
                  />
                </div>
                <div className="form-grid">
                  <div className="field">
                    <label>Routing Number *</label>
                    <input
                      className="input mono"
                      required
                      value={branchForm.routingNumber}
                      onChange={(e) => setBranchForm({ ...branchForm, routingNumber: e.target.value })}
                      placeholder="111000614"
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
    </div>
  );
}
