import React, { useEffect, useState } from 'react';
import { X, ShieldCheck, KeyRound, ScrollText } from 'lucide-react';
import { apiFetch, formatDateTime } from '../api';

export default function StaffProfileModal({ userId, isReadOnly = false, onClose, onDataChanged }) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [msg, setMsg] = useState({ type: '', text: '' });
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState(null);
  const [newPassword, setNewPassword] = useState('');

  async function loadUser() {
    if (!userId) return;
    setLoading(true);
    try {
      const res = await apiFetch(`/api/admin/users/${userId}`);
      setData(res);
      setForm({
        fullName: res.user.full_name || '',
        phone: res.user.phone || '',
        role: res.user.role || 'bank_teller',
        branchId: String(res.user.branch_id || '1'),
        status: res.user.status || 'active'
      });
    } catch (err) {
      setMsg({ type: 'error', text: err.message });
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    setMsg({ type: '', text: '' });
    loadUser();
  }, [userId]);

  if (!userId) return null;

  const u = data?.user;

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card modal-card-wide" onClick={(e) => e.stopPropagation()}>
        <div className="panel-header">
          <div>
            <h3 className="panel-title">
              <ShieldCheck size={18} color="#7c3aed" />
              {u ? `${u.full_name} — Employee / User Details` : 'Loading User Details...'}
            </h3>
            {u && (
              <div style={{ fontSize: 12.5, color: 'var(--text-muted)', marginTop: 2 }}>
                <span className="mono">{u.email}</span> • Role: <strong>{u.role.replace('_', ' ')}</strong> • Branch: {u.branch_name || 'HQ'}
              </div>
            )}
          </div>
          <button className="btn btn-ghost btn-sm" onClick={onClose}>
            <X size={16} />
          </button>
        </div>

        <div className="panel-body">
          {msg.text && (
            <div className={`alert ${msg.type === 'error' ? 'alert-error' : 'alert-success'}`}>
              <span style={{ flex: 1 }}>{msg.text}</span>
              <button className="btn btn-ghost btn-sm" onClick={() => setMsg({ type: '', text: '' })}>Dismiss</button>
            </div>
          )}

          {loading || !u || !form ? (
            <p style={{ color: 'var(--text-muted)' }}>Loading user record...</p>
          ) : (
            <div className="even-col">
              <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
                <div className="panel" style={{ marginBottom: 0 }}>
                  <div className="panel-header">
                    <h4 className="panel-title">Role, Branch & Access Control</h4>
                  </div>
                  <div className="panel-body">
                    <form
                      onSubmit={async (e) => {
                        e.preventDefault();
                        setMsg({ type: '', text: '' });
                        setBusy(true);
                        try {
                          await apiFetch(`/api/admin/users/${userId}`, {
                            method: 'PATCH',
                            body: JSON.stringify({ ...form, branchId: Number(form.branchId) })
                          });
                          setMsg({ type: 'success', text: 'Employee record updated.' });
                          await loadUser();
                          await onDataChanged?.();
                        } catch (err) {
                          setMsg({ type: 'error', text: err.message });
                        } finally {
                          setBusy(false);
                        }
                      }}
                    >
                      <div className="form-grid">
                        <div className="field">
                          <label>Full Name</label>
                          <input className="input" disabled={isReadOnly} required value={form.fullName} onChange={(e) => setForm({ ...form, fullName: e.target.value })} />
                        </div>
                        <div className="field">
                          <label>Phone</label>
                          <input className="input" disabled={isReadOnly} value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} />
                        </div>
                      </div>

                      <div className="form-grid">
                        <div className="field">
                          <label>Department Role</label>
                          <select className="select" disabled={isReadOnly} value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })}>
                            <option value="bank_teller">Bank Teller</option>
                            <option value="bank_officer">Bank Officer</option>
                            <option value="branch_manager">Branch Manager</option>
                            <option value="compliance_officer">Compliance Officer</option>
                            <option value="fraud_analyst">Fraud Analyst</option>
                            <option value="treasury_officer">Treasury Officer</option>
                            <option value="support_agent">Support Agent</option>
                            <option value="auditor">Auditor (Read-Only)</option>
                            <option value="admin">System Admin</option>
                          </select>
                        </div>
                        <div className="field">
                          <label>Assigned Branch</label>
                          <select className="select" disabled={isReadOnly} value={form.branchId} onChange={(e) => setForm({ ...form, branchId: e.target.value })}>
                            {(data.branches || []).map((b) => (
                              <option key={b.id} value={b.id}>{b.code} — {b.name}</option>
                            ))}
                          </select>
                        </div>
                      </div>

                      <div className="field">
                        <label>Login Status</label>
                        <select className="select" disabled={isReadOnly} value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value })}>
                          <option value="active">Active</option>
                          <option value="suspended">Suspended</option>
                        </select>
                      </div>

                      {!isReadOnly && (
                        <button className="btn btn-primary" style={{ width: '100%' }} disabled={busy}>
                          Save Employee Changes
                        </button>
                      )}
                    </form>
                  </div>
                </div>

                {!isReadOnly && (
                  <div className="panel" style={{ marginBottom: 0 }}>
                    <div className="panel-header">
                      <h4 className="panel-title">
                        <KeyRound size={15} color="#d97706" /> Reset Password & Revoke Sessions
                      </h4>
                    </div>
                    <div className="panel-body">
                      <form
                        onSubmit={async (e) => {
                          e.preventDefault();
                          setMsg({ type: '', text: '' });
                          setBusy(true);
                          try {
                            await apiFetch(`/api/admin/users/${userId}/reset-password`, {
                              method: 'POST',
                              body: JSON.stringify({ newPassword })
                            });
                            setNewPassword('');
                            setMsg({ type: 'success', text: 'Password reset & active sessions revoked.' });
                          } catch (err) {
                            setMsg({ type: 'error', text: err.message });
                          } finally {
                            setBusy(false);
                          }
                        }}
                        style={{ display: 'flex', gap: 8 }}
                      >
                        <input
                          className="input"
                          type="password"
                          minLength={6}
                          required
                          placeholder="New temporary password (min 6 chars)"
                          value={newPassword}
                          onChange={(e) => setNewPassword(e.target.value)}
                        />
                        <button className="btn btn-outline btn-sm" disabled={busy}>Reset</button>
                      </form>
                    </div>
                  </div>
                )}
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
                <div className="panel" style={{ marginBottom: 0 }}>
                  <div className="panel-header">
                    <h4 className="panel-title">Activity Metrics</h4>
                  </div>
                  <div className="panel-body" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, fontSize: 13 }}>
                    <div><strong>User ID:</strong> <span className="mono">#{u.id}</span></div>
                    <div><strong>Joined:</strong> {formatDateTime(u.created_at)}</div>
                    <div><strong>Txns Reviewed:</strong> <span className="mono">{data.stats?.reviewedTxnsCount ?? 0}</span></div>
                    <div><strong>Txns Initiated:</strong> <span className="mono">{data.stats?.initiatedTxnsCount ?? 0}</span></div>
                  </div>
                </div>

                <div className="panel" style={{ marginBottom: 0 }}>
                  <div className="panel-header">
                    <h4 className="panel-title">
                      <ScrollText size={15} color="#1d4ed8" /> Recent Audit Events ({(data.activityLogs || []).length})
                    </h4>
                  </div>
                  <div className="panel-body" style={{ maxHeight: 320, overflowY: 'auto' }}>
                    {(data.activityLogs || []).length === 0 ? (
                      <span style={{ fontSize: 13, color: 'var(--text-muted)' }}>No audit events recorded for this user.</span>
                    ) : (
                      data.activityLogs.map((l) => (
                        <div key={l.id} style={{ padding: '7px 0', borderBottom: '1px solid var(--border)', fontSize: 12 }}>
                          <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                            <span className="badge badge-blue mono">{l.action}</span>
                            <span style={{ color: 'var(--text-muted)' }}>{formatDateTime(l.created_at)}</span>
                          </div>
                          <div style={{ marginTop: 3 }}>{l.details}</div>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
