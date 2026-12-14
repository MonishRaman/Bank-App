import React, { useEffect, useState } from 'react';
import { PiggyBank, Landmark, Award, Calculator } from 'lucide-react';
import { apiFetch, formatCurrency, formatDateTime, toMinorUnits } from '../api';

export default function WealthLoansHub({ accounts = [], numberSystem = 'indian', onDataChanged }) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [banner, setBanner] = useState({ type: '', text: '' });
  const [busy, setBusy] = useState(false);

  // FD form
  const [fdAccId, setFdAccId] = useState('');
  const [fdAmount, setFdAmount] = useState('50000');
  const [fdTenure, setFdTenure] = useState('12');
  const [fdSenior, setFdSenior] = useState(false);
  const [fdAutoRenew, setFdAutoRenew] = useState(false);

  // RD form
  const [rdAccId, setRdAccId] = useState('');
  const [rdMonthly, setRdMonthly] = useState('5000');
  const [rdTenure, setRdTenure] = useState('12');

  // Loan form
  const [loanAccId, setLoanAccId] = useState('');
  const [loanType, setLoanType] = useState('personal');
  const [loanAmount, setLoanAmount] = useState('100000');
  const [loanTenure, setLoanTenure] = useState('24');
  const [loanPurpose, setLoanPurpose] = useState('');

  async function loadProducts() {
    try {
      const res = await apiFetch('/api/products/overview');
      setData(res);
      const activeAcc = accounts.find((a) => a.status === 'active') || accounts[0];
      if (activeAcc) {
        setFdAccId((p) => p || String(activeAcc.id));
        setRdAccId((p) => p || String(activeAcc.id));
        setLoanAccId((p) => p || String(activeAcc.id));
      }
    } catch (err) {
      setBanner({ type: 'error', text: err.message });
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadProducts();
  }, [accounts.length]);

  const fdPrincipal = Number(fdAmount) || 0;
  const fdBaseRate = Number(fdTenure) >= 36 ? 7.25 : Number(fdTenure) >= 12 ? 6.85 : 6.1;
  const fdRate = fdBaseRate + (fdSenior ? 0.5 : 0);
  const fdEstMaturity = Math.round(fdPrincipal * Math.pow(1 + fdRate / 100 / 4, 4 * (Number(fdTenure) / 12)));

  const loanRateMap = { home: 8.65, education: 9.25, vehicle: 9.75, personal: 11.9 };
  const lRate = loanRateMap[loanType] / 100 / 12;
  const lMonths = Number(loanTenure) || 12;
  const lPrincipal = Number(loanAmount) || 0;
  const estEmi = lPrincipal > 0 ? Math.round((lPrincipal * lRate * Math.pow(1 + lRate, lMonths)) / (Math.pow(1 + lRate, lMonths) - 1)) : 0;

  async function runAction(fn, okMsg) {
    setBanner({ type: '', text: '' });
    setBusy(true);
    try {
      await fn();
      if (okMsg) setBanner({ type: 'success', text: okMsg });
      await loadProducts();
      await onDataChanged?.();
    } catch (err) {
      setBanner({ type: 'error', text: err.message });
    } finally {
      setBusy(false);
    }
  }

  if (loading || !data) return <div style={{ color: 'var(--text-muted)' }}>Loading Deposits & Loans...</div>;

  const activeAccounts = accounts.filter((a) => a.status === 'active');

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
          <div className="kpi-label">Simulated Credit Bureau Score</div>
          <div className="kpi-value mono" style={{ color: 'var(--emerald)', display: 'flex', alignItems: 'center', gap: 8 }}>
            <Award size={22} /> {data.creditScore} / 900
          </div>
          <div className="kpi-meta">Excellent standing • Pre-qualified for instant review</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-label">Active Fixed Deposits</div>
          <div className="kpi-value mono">{data.fixedDeposits.filter((f) => f.status === 'active').length}</div>
          <div className="kpi-meta">6.10% – 7.75% p.a. quarterly compounded</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-label">Active Recurring Deposits</div>
          <div className="kpi-value mono">{data.recurringDeposits.filter((r) => r.status === 'active').length}</div>
          <div className="kpi-meta">6.75% p.a. monthly disciplined savings</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-label">Active & Pending Loans</div>
          <div className="kpi-value mono">{data.loans.filter((l) => ['applied', 'active'].includes(l.status)).length}</div>
          <div className="kpi-meta">Personal, Home, Vehicle & Education</div>
        </div>
      </div>

      <div className="even-col">
        {/* Fixed Deposits */}
        <div className="panel" style={{ marginBottom: 0 }}>
          <div className="panel-header">
            <h3 className="panel-title">
              <PiggyBank size={18} color="#059669" /> Fixed Deposits (FD) & Calculator
            </h3>
          </div>
          <div className="panel-body">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const src = accounts.find((a) => String(a.id) === fdAccId);
                const cents = toMinorUnits(Number(fdAmount), src?.currency || 'INR');
                runAction(
                  () =>
                    apiFetch('/api/products/fd', {
                      method: 'POST',
                      body: JSON.stringify({
                        fundingAccountId: Number(fdAccId),
                        principalCents: cents,
                        tenureMonths: Number(fdTenure),
                        isSeniorCitizen: fdSenior,
                        autoRenew: fdAutoRenew
                      })
                    }),
                  'Fixed Deposit certificate booked!'
                );
              }}
            >
              <div className="field">
                <label>Funding Account</label>
                <select className="select" value={fdAccId} onChange={(e) => setFdAccId(e.target.value)}>
                  {activeAccounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.account_name} ({a.currency}) — {formatCurrency(a.available_cents, a.currency, numberSystem)}
                    </option>
                  ))}
                </select>
              </div>
              <div className="form-grid">
                <div className="field">
                  <label>Principal Amount</label>
                  <input className="input mono" type="number" min="1000" required value={fdAmount} onChange={(e) => setFdAmount(e.target.value)} />
                </div>
                <div className="field">
                  <label>Tenure</label>
                  <select className="select" value={fdTenure} onChange={(e) => setFdTenure(e.target.value)}>
                    <option value="3">3 Months (6.10%)</option>
                    <option value="6">6 Months (6.10%)</option>
                    <option value="12">12 Months (6.85%)</option>
                    <option value="24">24 Months (6.85%)</option>
                    <option value="36">36 Months (7.25%)</option>
                    <option value="60">60 Months (7.25%)</option>
                  </select>
                </div>
              </div>
              <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', marginBottom: 12, fontSize: 13 }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <input type="checkbox" checked={fdSenior} onChange={(e) => setFdSenior(e.target.checked)} />
                  Senior Citizen (+0.50% p.a.)
                </label>
                <label style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <input type="checkbox" checked={fdAutoRenew} onChange={(e) => setFdAutoRenew(e.target.checked)} />
                  Auto-renew on maturity
                </label>
              </div>
              <div className="alert alert-info" style={{ fontSize: 12.5 }}>
                <span>
                  Interest Rate: <strong className="mono">{fdRate.toFixed(2)}% p.a.</strong> • Est. Maturity:{' '}
                  <strong className="mono">{formatCurrency(fdEstMaturity * 100, 'INR', numberSystem)}</strong>
                </span>
              </div>
              <button className="btn btn-emerald" style={{ width: '100%' }} disabled={busy || activeAccounts.length === 0}>
                Book Fixed Deposit
              </button>
            </form>

            {data.fixedDeposits.length > 0 && (
              <div style={{ marginTop: 18, display: 'flex', flexDirection: 'column', gap: 10 }}>
                {data.fixedDeposits.map((fd) => (
                  <div key={fd.id} style={{ border: '1px solid var(--border)', borderRadius: 10, padding: 12 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <strong className="mono">{fd.td_number}</strong>
                      <span className={`badge ${fd.status === 'active' ? 'badge-green' : 'badge-slate'}`}>{fd.status}</span>
                    </div>
                    <div style={{ fontSize: 12.5, marginTop: 4 }}>
                      Principal: <strong className="mono">{formatCurrency(fd.principal_cents, fd.currency, numberSystem)}</strong> • Rate:{' '}
                      <span className="mono">{(fd.interest_rate_bps / 100).toFixed(2)}%</span> • Maturity:{' '}
                      <span className="mono">{formatCurrency(fd.maturity_amount_cents, fd.currency, numberSystem)}</span>
                    </div>
                    <div style={{ fontSize: 11.5, color: 'var(--text-muted)', marginTop: 2 }}>
                      Matures: {formatDateTime(fd.matures_at)}
                    </div>
                    {fd.status === 'active' && (
                      <button
                        className="btn btn-outline btn-sm"
                        style={{ marginTop: 8 }}
                        disabled={busy}
                        onClick={() =>
                          runAction(
                            () => apiFetch(`/api/products/fd/${fd.id}/close`, { method: 'POST' }),
                            `FD ${fd.td_number} closed and proceeds credited.`
                          )
                        }
                      >
                        Withdraw / Close FD
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* Recurring Deposits */}
        <div className="panel" style={{ marginBottom: 0 }}>
          <div className="panel-header">
            <h3 className="panel-title">
              <Calculator size={18} color="#1d4ed8" /> Recurring Deposits (RD)
            </h3>
          </div>
          <div className="panel-body">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const src = accounts.find((a) => String(a.id) === rdAccId);
                const cents = toMinorUnits(Number(rdMonthly), src?.currency || 'INR');
                runAction(
                  () =>
                    apiFetch('/api/products/rd', {
                      method: 'POST',
                      body: JSON.stringify({
                        fundingAccountId: Number(rdAccId),
                        monthlyInstallmentCents: cents,
                        tenureMonths: Number(rdTenure)
                      })
                    }),
                  'Recurring Deposit opened with 1st installment paid!'
                );
              }}
            >
              <div className="field">
                <label>Funding Account</label>
                <select className="select" value={rdAccId} onChange={(e) => setRdAccId(e.target.value)}>
                  {activeAccounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.account_name} ({a.currency}) — {formatCurrency(a.available_cents, a.currency, numberSystem)}
                    </option>
                  ))}
                </select>
              </div>
              <div className="form-grid">
                <div className="field">
                  <label>Monthly Installment (min 500)</label>
                  <input className="input mono" type="number" min="500" required value={rdMonthly} onChange={(e) => setRdMonthly(e.target.value)} />
                </div>
                <div className="field">
                  <label>Tenure (Months)</label>
                  <select className="select" value={rdTenure} onChange={(e) => setRdTenure(e.target.value)}>
                    <option value="6">6 Months (6.75%)</option>
                    <option value="12">12 Months (6.75%)</option>
                    <option value="24">24 Months (6.75%)</option>
                    <option value="36">36 Months (6.75%)</option>
                  </select>
                </div>
              </div>
              <button className="btn btn-primary" style={{ width: '100%' }} disabled={busy || activeAccounts.length === 0}>
                Start Recurring Deposit
              </button>
            </form>

            {data.recurringDeposits.length > 0 && (
              <div style={{ marginTop: 18, display: 'flex', flexDirection: 'column', gap: 10 }}>
                {data.recurringDeposits.map((rd) => (
                  <div key={rd.id} style={{ border: '1px solid var(--border)', borderRadius: 10, padding: 12 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                      <strong className="mono">{rd.rd_number}</strong>
                      <span className="badge badge-blue">{rd.installments_paid} / {rd.tenure_months} paid</span>
                    </div>
                    <div style={{ fontSize: 12.5, marginTop: 4 }}>
                      Installment: <span className="mono">{formatCurrency(rd.monthly_installment_cents, rd.currency, numberSystem)}</span> • Total:{' '}
                      <strong className="mono">{formatCurrency(rd.total_deposited_cents, rd.currency, numberSystem)}</strong>
                    </div>
                    {rd.status === 'active' && (
                      <button
                        className="btn btn-outline btn-sm"
                        style={{ marginTop: 8 }}
                        disabled={busy}
                        onClick={() =>
                          runAction(
                            () => apiFetch(`/api/products/rd/${rd.id}/installment`, { method: 'POST' }),
                            `Paid RD installment for ${rd.rd_number}.`
                          )
                        }
                      >
                        Pay Next Installment
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Loans */}
      <div className="panel" style={{ marginBottom: 0 }}>
        <div className="panel-header">
          <h3 className="panel-title">
            <Landmark size={18} color="#7c3aed" /> Loan Applications, EMI Calculator & Repayments
          </h3>
        </div>
        <div className="panel-body">
          <div className="even-col">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const src = accounts.find((a) => String(a.id) === loanAccId);
                const cents = toMinorUnits(Number(loanAmount), src?.currency || 'INR');
                runAction(
                  () =>
                    apiFetch('/api/products/loans/apply', {
                      method: 'POST',
                      body: JSON.stringify({
                        accountId: Number(loanAccId),
                        loanType,
                        principalCents: cents,
                        tenureMonths: Number(loanTenure),
                        purpose: loanPurpose
                      })
                    }),
                  'Loan application submitted for Bank Officer / Branch Manager approval.'
                );
              }}
            >
              <div className="form-grid">
                <div className="field">
                  <label>Loan Product</label>
                  <select className="select" value={loanType} onChange={(e) => setLoanType(e.target.value)}>
                    <option value="personal">Personal Loan (11.90% p.a.)</option>
                    <option value="home">Home Loan (8.65% p.a.)</option>
                    <option value="vehicle">Vehicle Loan (9.75% p.a.)</option>
                    <option value="education">Education Loan (9.25% p.a.)</option>
                  </select>
                </div>
                <div className="field">
                  <label>Disbursement Account</label>
                  <select className="select" value={loanAccId} onChange={(e) => setLoanAccId(e.target.value)}>
                    {activeAccounts.map((a) => (
                      <option key={a.id} value={a.id}>{a.account_name} ({a.currency})</option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="form-grid">
                <div className="field">
                  <label>Loan Amount (min 10,000)</label>
                  <input className="input mono" type="number" min="10000" required value={loanAmount} onChange={(e) => setLoanAmount(e.target.value)} />
                </div>
                <div className="field">
                  <label>Tenure (Months)</label>
                  <select className="select" value={loanTenure} onChange={(e) => setLoanTenure(e.target.value)}>
                    <option value="12">12 Months</option>
                    <option value="24">24 Months</option>
                    <option value="36">36 Months</option>
                    <option value="60">60 Months</option>
                    <option value="120">120 Months</option>
                  </select>
                </div>
              </div>

              <div className="field">
                <label>Purpose</label>
                <input className="input" value={loanPurpose} onChange={(e) => setLoanPurpose(e.target.value)} placeholder="e.g. Equipment upgrade / Home renovation" />
              </div>

              <div className="alert alert-info" style={{ fontSize: 12.5 }}>
                <span>
                  Estimated Monthly EMI: <strong className="mono">{formatCurrency(estEmi * 100, 'INR', numberSystem)}</strong> @{' '}
                  <strong className="mono">{loanRateMap[loanType]}% p.a.</strong>
                </span>
              </div>

              <button className="btn btn-primary" style={{ width: '100%' }} disabled={busy || activeAccounts.length === 0}>
                Apply for Loan
              </button>
            </form>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {data.loans.length === 0 ? (
                <p style={{ color: 'var(--text-muted)', fontSize: 13 }}>No loan applications or active loans yet.</p>
              ) : (
                data.loans.map((l) => (
                  <div key={l.id} style={{ border: '1px solid var(--border)', borderRadius: 10, padding: 14 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <div>
                        <strong className="mono">{l.loan_number}</strong>{' '}
                        <span style={{ textTransform: 'capitalize', fontSize: 12.5 }}>({l.loan_type})</span>
                      </div>
                      <span className={`badge ${l.status === 'active' ? 'badge-green' : l.status === 'applied' ? 'badge-amber' : 'badge-slate'}`}>
                        {l.status}
                      </span>
                    </div>
                    <div style={{ fontSize: 12.5, marginTop: 6 }}>
                      Principal: <span className="mono">{formatCurrency(l.principal_cents, 'INR', numberSystem)}</span> • Outstanding:{' '}
                      <strong className="mono">{formatCurrency(l.outstanding_cents, 'INR', numberSystem)}</strong>
                    </div>
                    <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 2 }}>
                      EMI: <span className="mono">{formatCurrency(l.emi_cents, 'INR', numberSystem)}</span> • Paid: {l.emis_paid}/{l.tenure_months} • Rate: {(l.interest_rate_bps / 100).toFixed(2)}%
                    </div>
                    {l.status === 'active' && (
                      <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
                        <button
                          className="btn btn-emerald btn-sm"
                          disabled={busy}
                          onClick={() =>
                            runAction(
                              () => apiFetch(`/api/products/loans/${l.id}/repay`, { method: 'POST', body: JSON.stringify({ foreclose: false }) }),
                              `Paid EMI for ${l.loan_number}.`
                            )
                          }
                        >
                          Pay EMI
                        </button>
                        <button
                          className="btn btn-outline btn-sm"
                          disabled={busy}
                          onClick={() =>
                            runAction(
                              () => apiFetch(`/api/products/loans/${l.id}/repay`, { method: 'POST', body: JSON.stringify({ foreclose: true }) }),
                              `Loan ${l.loan_number} foreclosed and closed!`
                            )
                          }
                        >
                          Foreclose Full Balance
                        </button>
                      </div>
                    )}
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
