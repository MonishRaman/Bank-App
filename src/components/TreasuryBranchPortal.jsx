import React, { useEffect, useState } from 'react';
import { Building2, RefreshCw, CheckCircle2, XCircle, Banknote, Globe2, Eye } from 'lucide-react';
import { apiFetch, formatCurrency } from '../api';
import CustomerProfileModal from './CustomerProfileModal';

export default function TreasuryBranchPortal({ user, onOpenReceipt, displayCurrency = 'INR', numberSystem = 'indian' }) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [banner, setBanner] = useState({ type: '', text: '' });
  const [busy, setBusy] = useState(false);
  const [inspectCustomerId, setInspectCustomerId] = useState(null);

  const isReadOnly = user.role === 'auditor';

  async function loadTreasury() {
    try {
      const res = await apiFetch('/api/treasury/overview');
      setData(res);
    } catch (err) {
      setBanner({ type: 'error', text: err.message });
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadTreasury();
  }, []);

  async function runAction(fn, okMsg) {
    setBanner({ type: '', text: '' });
    setBusy(true);
    try {
      await fn();
      if (okMsg) setBanner({ type: 'success', text: okMsg });
      await loadTreasury();
    } catch (err) {
      setBanner({ type: 'error', text: err.message });
    } finally {
      setBusy(false);
    }
  }

  if (loading || !data) return <div style={{ color: 'var(--text-muted)' }}>Loading Treasury & Branch Network...</div>;

  const { integrity } = data;
  const show = (inrPaise) => formatCurrency(inrPaise, 'INR', numberSystem);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
      {banner.text && (
        <div className={`alert ${banner.type === 'error' ? 'alert-error' : 'alert-success'}`}>
          <span style={{ flex: 1 }}>{banner.text}</span>
          <button className="btn btn-ghost btn-sm" onClick={() => setBanner({ type: '', text: '' })}>Dismiss</button>
        </div>
      )}

      <div className="kpi-grid">
        <div className="kpi-card">
          <div className="kpi-label">Total Customer Deposits</div>
          <div className="kpi-value mono" style={{ color: 'var(--primary)' }}>{show(integrity.customerDepositsCents)}</div>
          <div className="kpi-meta">Term FDs: <span className="mono">{show(data.totalFdBookInr)}</span></div>
        </div>
        <div className="kpi-card">
          <div className="kpi-label">Active Loan Portfolio</div>
          <div className="kpi-value mono" style={{ color: 'var(--emerald)' }}>{show(data.totalLoanBookInr)}</div>
          <div className="kpi-meta">{data.loans.filter((l) => l.status === 'applied').length} pending approval</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-label">Available Vault & Assets</div>
          <div className="kpi-value mono">{show(integrity.assetsCents)}</div>
          <div className="kpi-meta">Net Fee/Interest: <span className="mono">{show(integrity.feeIncomeCents - integrity.interestExpenseCents)}</span></div>
        </div>
        <div className="kpi-card">
          <div className="kpi-label">Settlement Reconciliation</div>
          <div className="kpi-value mono" style={{ color: integrity.balanced ? 'var(--emerald)' : 'var(--danger)' }}>
            {integrity.balanced ? 'BALANCED' : 'CHECK'}
          </div>
          <div className="kpi-meta">
            {!isReadOnly && (
              <button
                className="btn btn-outline btn-sm"
                style={{ marginTop: 4 }}
                disabled={busy}
                onClick={() => runAction(() => apiFetch('/api/treasury/reconcile', { method: 'POST' }), 'Global GL settlement reconciliation verified & logged.')}
              >
                <RefreshCw size={12} /> Run Reconciliation
              </button>
            )}
          </div>
        </div>
      </div>

      <div className="even-col">
        {/* Branch Network Performance */}
        <div className="panel" style={{ marginBottom: 0 }}>
          <div className="panel-header">
            <h3 className="panel-title">
              <Building2 size={18} color="#1d4ed8" /> Branch Network Deposits & IFSC
            </h3>
          </div>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Branch</th>
                  <th>IFSC</th>
                  <th>Accounts</th>
                  <th style={{ textAlign: 'right' }}>Total Deposits</th>
                </tr>
              </thead>
              <tbody>
                {data.branchStats.map((b) => (
                  <tr key={b.id}>
                    <td>
                      <div style={{ fontWeight: 600 }}>{b.name}</div>
                      <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>{b.city}</div>
                    </td>
                    <td className="mono" style={{ fontSize: 12 }}>{b.ifsc_code}</td>
                    <td className="mono">{b.accountCount}</td>
                    <td className="mono" style={{ textAlign: 'right', fontWeight: 700 }}>{show(b.depositsInrCents)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        {/* ATM Cash-in-Transit & FX Exposure */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          <div className="panel" style={{ marginBottom: 0 }}>
            <div className="panel-header">
              <h3 className="panel-title">
                <Banknote size={18} color="#059669" /> ATM Cash Fleet & Replenishment
              </h3>
            </div>
            <div className="panel-body" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {data.atms.map((atm) => (
                <div key={atm.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: 10, border: '1px solid var(--border)', borderRadius: 8 }}>
                  <div>
                    <div className="mono" style={{ fontWeight: 700, fontSize: 13 }}>{atm.atm_code} <span className={`badge ${atm.status === 'online' ? 'badge-green' : 'badge-amber'}`}>{atm.status}</span></div>
                    <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>{atm.location_name}</div>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                    <span className="mono" style={{ fontWeight: 700 }}>{show(atm.cash_available_cents)}</span>
                    {!isReadOnly && (
                      <button
                        className="btn btn-outline btn-sm"
                        disabled={busy}
                        onClick={() => runAction(() => apiFetch(`/api/treasury/atms/${atm.id}/refill`, { method: 'POST', body: JSON.stringify({ amountCents: 50000000 }) }), `Replenished ${atm.atm_code} with ₹5,00,000.`)}
                      >
                        +₹5L Refill
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div className="panel" style={{ marginBottom: 0 }}>
            <div className="panel-header">
              <h3 className="panel-title">
                <Globe2 size={18} color="#7c3aed" /> Non-INR Currency Exposure
              </h3>
            </div>
            <div className="panel-body">
              {data.fxExposure.length === 0 ? (
                <span style={{ fontSize: 13, color: 'var(--text-muted)' }}>No foreign currency exposure.</span>
              ) : (
                data.fxExposure.map((f) => (
                  <div key={f.currency} style={{ display: 'flex', justifyContent: 'space-between', padding: '6px 0', borderBottom: '1px solid var(--border)', fontSize: 13 }}>
                    <span className="badge badge-blue mono">{f.currency}</span>
                    <span className="mono" style={{ fontWeight: 600 }}>{show(f.inrCents)}</span>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Loan Underwriting & Disbursement Queue */}
      <div className="panel" style={{ marginBottom: 0 }}>
        <div className="panel-header">
          <h3 className="panel-title">Loan Underwriting & Disbursement Queue</h3>
        </div>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Loan #</th>
                <th>Customer</th>
                <th>Type / Tenure</th>
                <th>Credit Score</th>
                <th>Principal</th>
                <th>Status</th>
                <th style={{ textAlign: 'right' }}>Customer & Decision</th>
              </tr>
            </thead>
            <tbody>
              {data.loans.length === 0 ? (
                <tr>
                  <td colSpan={7} style={{ textAlign: 'center', color: 'var(--text-muted)', padding: 20 }}>
                    No loan applications yet.
                  </td>
                </tr>
              ) : (
                data.loans.map((l) => (
                  <tr key={l.id} style={{ cursor: 'pointer' }} onClick={() => setInspectCustomerId(l.user_id)}>
                    <td className="mono" style={{ fontWeight: 600 }}>{l.loan_number}</td>
                    <td style={{ color: 'var(--primary)', fontWeight: 600 }}>{l.customer_name}</td>
                    <td style={{ textTransform: 'capitalize' }}>{l.loan_type} ({l.tenure_months}M @ {(l.interest_rate_bps / 100).toFixed(2)}%)</td>
                    <td className="mono">{l.credit_score_snapshot}</td>
                    <td className="mono" style={{ fontWeight: 700 }}>{show(l.principal_cents)}</td>
                    <td><span className={`badge ${l.status === 'active' ? 'badge-green' : l.status === 'applied' ? 'badge-amber' : 'badge-slate'}`}>{l.status}</span></td>
                    <td style={{ textAlign: 'right' }}>
                      <div style={{ display: 'inline-flex', gap: 6, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                        <button
                          className="btn btn-outline btn-sm"
                          onClick={(e) => {
                            e.stopPropagation();
                            setInspectCustomerId(l.user_id);
                          }}
                        >
                          <Eye size={12} /> Full Profile & Score
                        </button>
                        {!isReadOnly && l.status === 'applied' && (
                          <>
                            <button
                              className="btn btn-emerald btn-sm"
                              disabled={busy}
                              onClick={(e) => {
                                e.stopPropagation();
                                runAction(() => apiFetch(`/api/treasury/loans/${l.id}/review`, { method: 'POST', body: JSON.stringify({ decision: 'approve' }) }), `Loan ${l.loan_number} approved & disbursed!`);
                              }}
                            >
                              <CheckCircle2 size={13} /> Disburse
                            </button>
                            <button
                              className="btn btn-danger btn-sm"
                              disabled={busy}
                              onClick={(e) => {
                                e.stopPropagation();
                                runAction(() => apiFetch(`/api/treasury/loans/${l.id}/review`, { method: 'POST', body: JSON.stringify({ decision: 'reject' }) }), `Loan ${l.loan_number} rejected.`);
                              }}
                            >
                              <XCircle size={13} /> Reject
                            </button>
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {inspectCustomerId && (
        <CustomerProfileModal
          userId={inspectCustomerId}
          initialTab="wealth"
          branches={data.branchStats || []}
          isOfficerOrAdmin={!isReadOnly && ['bank_officer', 'branch_manager', 'treasury_officer', 'admin'].includes(user.role)}
          numberSystem={numberSystem}
          onClose={() => setInspectCustomerId(null)}
          onOpenReceipt={onOpenReceipt}
          onDataChanged={() => loadTreasury()}
        />
      )}
    </div>
  );
}
