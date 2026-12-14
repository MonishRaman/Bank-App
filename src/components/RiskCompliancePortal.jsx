import React, { useEffect, useState } from 'react';
import { ShieldAlert, FileCheck2, Snowflake, CheckCircle2, AlertTriangle } from 'lucide-react';
import { apiFetch, formatDateTime } from '../api';

export default function RiskCompliancePortal({ user, mode = 'risk' }) {
  const [riskData, setRiskData] = useState(null);
  const [compData, setCompData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [banner, setBanner] = useState({ type: '', text: '' });
  const [busy, setBusy] = useState(false);
  const [selectedCustId, setSelectedCustId] = useState('');
  const [alertNotes, setAlertNotes] = useState({});

  const isReadOnly = user.role === 'auditor';

  async function loadData() {
    try {
      const [r, c] = await Promise.all([
        apiFetch('/api/risk/overview').catch(() => null),
        apiFetch('/api/compliance/overview').catch(() => null)
      ]);
      setRiskData(r);
      setCompData(c);
      if (c?.customers?.length > 0) setSelectedCustId((p) => p || String(c.customers[0].id));
    } catch (err) {
      setBanner({ type: 'error', text: err.message });
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadData();
  }, []);

  async function runAction(fn, okText) {
    setBanner({ type: '', text: '' });
    setBusy(true);
    try {
      await fn();
      if (okText) setBanner({ type: 'success', text: okText });
      await loadData();
    } catch (err) {
      setBanner({ type: 'error', text: err.message });
    } finally {
      setBusy(false);
    }
  }

  if (loading) return <div style={{ color: 'var(--text-muted)' }}>Loading Risk & Compliance Intelligence...</div>;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
      {banner.text && (
        <div className={`alert ${banner.type === 'error' ? 'alert-error' : 'alert-success'}`}>
          <span style={{ flex: 1 }}>{banner.text}</span>
          <button className="btn btn-ghost btn-sm" onClick={() => setBanner({ type: '', text: '' })}>Dismiss</button>
        </div>
      )}

      {mode === 'risk' && riskData && (
        <>
          <div className="kpi-grid">
            <div className="kpi-card">
              <div className="kpi-label">Open / Investigating Alerts</div>
              <div className="kpi-value mono" style={{ color: riskData.openCount > 0 ? 'var(--danger)' : 'var(--emerald)' }}>
                {riskData.openCount}
              </div>
              <div className="kpi-meta">Real-time transfer & PIN velocity engine</div>
            </div>
            <div className="kpi-card">
              <div className="kpi-label">Critical Risk (81–100)</div>
              <div className="kpi-value mono" style={{ color: 'var(--danger)' }}>{riskData.distribution.critical}</div>
              <div className="kpi-meta">Auto-held for investigation</div>
            </div>
            <div className="kpi-card">
              <div className="kpi-label">High Risk (61–80)</div>
              <div className="kpi-value mono" style={{ color: 'var(--amber)' }}>{riskData.distribution.high}</div>
              <div className="kpi-meta">Officer review triggered</div>
            </div>
            <div className="kpi-card">
              <div className="kpi-label">Elevated (31–60)</div>
              <div className="kpi-value mono">{riskData.distribution.medium}</div>
              <div className="kpi-meta">Monitored activity</div>
            </div>
          </div>

          <div className="panel" style={{ marginBottom: 0 }}>
            <div className="panel-header">
              <h3 className="panel-title">
                <ShieldAlert size={18} color="#dc2626" /> Live Fraud Alerts & Investigation Queue
              </h3>
            </div>
            <div className="panel-body">
              {riskData.alerts.length === 0 ? (
                <div style={{ textAlign: 'center', padding: 24, color: 'var(--text-muted)' }}>
                  <CheckCircle2 size={28} color="#059669" style={{ marginBottom: 8 }} />
                  <div>No suspicious fraud alerts detected.</div>
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                  {riskData.alerts.map((a) => (
                    <div key={a.id} style={{ border: '1px solid var(--border)', borderRadius: 12, padding: 14 }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8, marginBottom: 6 }}>
                        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                          <span className={`badge ${a.severity === 'critical' || a.severity === 'high' ? 'badge-red' : 'badge-amber'}`}>
                            Risk {a.risk_score}/100 ({a.severity})
                          </span>
                          <strong>{a.customer_name}</strong>
                          <span className="mono" style={{ fontSize: 12, color: 'var(--text-muted)' }}>({a.customer_email})</span>
                        </div>
                        <span className={`badge ${a.status === 'resolved' ? 'badge-green' : a.status === 'escalated' ? 'badge-red' : 'badge-amber'}`}>
                          {a.status}
                        </span>
                      </div>
                      <div style={{ fontSize: 13, marginBottom: 6 }}>{a.reason}</div>
                      <div style={{ fontSize: 11.5, color: 'var(--text-muted)', marginBottom: 10 }}>
                        Alert #{a.id} • {a.alert_type} • {formatDateTime(a.created_at)}
                      </div>

                      {!isReadOnly && (
                        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                          <input
                            className="input"
                            style={{ flex: 1, minWidth: 200 }}
                            placeholder="Investigation note..."
                            value={alertNotes[a.id] || ''}
                            onChange={(e) => setAlertNotes({ ...alertNotes, [a.id]: e.target.value })}
                          />
                          <button
                            className="btn btn-outline btn-sm"
                            disabled={busy}
                            onClick={() =>
                              runAction(
                                () => apiFetch(`/api/risk/alerts/${a.id}/update`, { method: 'POST', body: JSON.stringify({ status: 'investigating', resolutionNote: alertNotes[a.id] || '' }) }),
                                `Alert #${a.id} marked investigating.`
                              )
                            }
                          >
                            Investigate
                          </button>
                          <button
                            className="btn btn-emerald btn-sm"
                            disabled={busy}
                            onClick={() =>
                              runAction(
                                () => apiFetch(`/api/risk/alerts/${a.id}/update`, { method: 'POST', body: JSON.stringify({ status: 'resolved', resolutionNote: alertNotes[a.id] || 'Cleared by analyst' }) }),
                                `Alert #${a.id} resolved.`
                              )
                            }
                          >
                            Clear / Resolve
                          </button>
                          <button
                            className="btn btn-danger btn-sm"
                            disabled={busy}
                            onClick={() =>
                              runAction(
                                () =>
                                  apiFetch(`/api/risk/alerts/${a.id}/update`, {
                                    method: 'POST',
                                    body: JSON.stringify({
                                      status: 'escalated',
                                      resolutionNote: alertNotes[a.id] || 'Escalated & accounts frozen',
                                      freezeCustomerAccounts: true
                                    })
                                  }),
                                `Alert #${a.id} escalated and customer accounts frozen!`
                              )
                            }
                          >
                            <Snowflake size={13} /> Escalate & Freeze
                          </button>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </>
      )}

      {mode === 'compliance' && compData && (
        <>
          <div className="panel" style={{ marginBottom: 0 }}>
            <div className="panel-header">
              <h3 className="panel-title">
                <FileCheck2 size={18} color="#1d4ed8" /> Simulated KYC, PAN / Aadhaar & PEP / Sanctions Screening
              </h3>
            </div>
            <div className="panel-body">
              {!isReadOnly && (
                <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center', marginBottom: 16 }}>
                  <select className="select" style={{ flex: 1, minWidth: 240 }} value={selectedCustId} onChange={(e) => setSelectedCustId(e.target.value)}>
                    {compData.customers.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.full_name} ({c.email}) — KYC: {c.kyc_status} • PAN: {c.pan_number || 'None'}
                      </option>
                    ))}
                  </select>
                  <button
                    className="btn btn-primary"
                    disabled={busy || !selectedCustId}
                    onClick={() =>
                      runAction(
                        () => apiFetch('/api/compliance/screen', { method: 'POST', body: JSON.stringify({ userId: Number(selectedCustId) }) }),
                        'Simulated RBI KYC / AML / PEP screening completed.'
                      )
                    }
                  >
                    Run KYC / AML Screening
                  </button>
                </div>
              )}

              <div className="table-wrap" style={{ border: '1px solid var(--border)', borderRadius: 10 }}>
                <table>
                  <thead>
                    <tr>
                      <th>Customer</th>
                      <th>Checks</th>
                      <th>Risk Rating</th>
                      <th>Status</th>
                      <th>Notes</th>
                      {!isReadOnly && <th style={{ textAlign: 'right' }}>Action</th>}
                    </tr>
                  </thead>
                  <tbody>
                    {compData.cases.length === 0 ? (
                      <tr>
                        <td colSpan={isReadOnly ? 5 : 6} style={{ textAlign: 'center', color: 'var(--text-muted)', padding: 20 }}>
                          Run a screening above to create compliance records.
                        </td>
                      </tr>
                    ) : (
                      compData.cases.map((c) => (
                        <tr key={c.id}>
                          <td>
                            <div style={{ fontWeight: 600 }}>{c.customer_name}</div>
                            <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>{c.customer_email}</div>
                          </td>
                          <td style={{ fontSize: 12 }}>
                            PAN: {c.pan_verified ? '✅' : '⚠️'} • Aadhaar: {c.aadhaar_verified ? '✅' : '⚠️'} • PEP: {c.pep_match ? '🚩' : 'Clear'}
                          </td>
                          <td>
                            <span className={`badge ${c.risk_rating === 'high' ? 'badge-red' : c.risk_rating === 'medium' ? 'badge-amber' : 'badge-green'}`}>
                              {c.risk_rating}
                            </span>
                          </td>
                          <td><span className="badge badge-blue">{c.status}</span></td>
                          <td style={{ fontSize: 12, maxWidth: 260 }}>{c.notes}</td>
                          {!isReadOnly && (
                            <td style={{ textAlign: 'right' }}>
                              {c.status !== 'cleared' && (
                                <button
                                  className="btn btn-emerald btn-sm"
                                  disabled={busy}
                                  onClick={() =>
                                    runAction(
                                      () => apiFetch(`/api/compliance/cases/${c.id}/update`, { method: 'POST', body: JSON.stringify({ status: 'cleared' }) }),
                                      'Compliance case cleared.'
                                    )
                                  }
                                >
                                  Clear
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
            </div>
          </div>
        </>
      )}
    </div>
  );
}
