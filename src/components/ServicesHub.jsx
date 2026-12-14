import React, { useEffect, useState } from 'react';
import { Receipt, CalendarClock, Banknote, FileSpreadsheet, Store, LifeBuoy, CheckCircle2, ArrowDownLeft } from 'lucide-react';
import { apiFetch, formatAccountNumber, formatCurrency, formatDateTime, toMinorUnits } from '../api';

export default function ServicesHub({ accounts = [], cards = [], beneficiaries = [], numberSystem = 'indian', onOpenReceipt, onDataChanged }) {
  const [data, setData] = useState(null);
  const [tickets, setTickets] = useState([]);
  const [activeTicket, setActiveTicket] = useState(null);
  const [ticketReply, setTicketReply] = useState('');
  const [loading, setLoading] = useState(true);
  const [banner, setBanner] = useState({ type: '', text: '' });
  const [busy, setBusy] = useState(false);

  // BBPS Bill
  const [billForm, setBillForm] = useState({
    accountId: '',
    category: 'electricity',
    billerName: 'BESCOM / Tata Power',
    consumerNumber: '',
    amount: '1250',
    isAutopay: false
  });

  // Scheduled / Standing Instruction
  const [schedForm, setSchedForm] = useState({
    fromAccountId: '',
    toAccountNumber: '',
    amount: '2500',
    rail: 'NEFT',
    frequency: 'monthly',
    description: ''
  });

  // Bulk Transfer
  const [bulkFromId, setBulkFromId] = useState('');
  const [bulkText, setBulkText] = useState('');

  // ATM Withdrawal
  const [atmForm, setAtmForm] = useState({ cardId: '', atmId: '', amount: '2000' });

  // Cheque
  const [chqAccId, setChqAccId] = useState('');
  const [chqIssueForm, setChqIssueForm] = useState({
    chequeId: '',
    toAccountNumber: '',
    payeeName: '',
    amount: '',
    chequeDate: new Date().toISOString().slice(0, 10),
    remarks: 'A/C Payee Only'
  });
  const [chqLookup, setChqLookup] = useState(null);

  // Merchant
  const [mrcForm, setMrcForm] = useState({ accountId: '', businessName: '', category: 'Retail', qrVpa: '' });

  // Support Ticket
  const [tktForm, setTktForm] = useState({ category: 'dispute', subject: '', description: '', priority: 'medium' });

  async function loadAll() {
    try {
      const [prod, tkt] = await Promise.all([apiFetch('/api/products/overview'), apiFetch('/api/support/tickets')]);
      setData(prod);
      setTickets(tkt.tickets || []);
      const activeAcc = accounts.find((a) => a.status === 'active') || accounts[0];
      if (activeAcc) {
        setBillForm((p) => ({ ...p, accountId: p.accountId || String(activeAcc.id) }));
        setSchedForm((p) => ({ ...p, fromAccountId: p.fromAccountId || String(activeAcc.id) }));
        setBulkFromId((p) => p || String(activeAcc.id));
        setChqAccId((p) => p || String(activeAcc.id));
        setMrcForm((p) => ({ ...p, accountId: p.accountId || String(activeAcc.id) }));
      }
      const firstIssued = (prod.cheques || []).find((c) => c.status === 'issued');
      setChqIssueForm((p) => ({
        ...p,
        chequeId:
          firstIssued && (!p.chequeId || !(prod.cheques || []).some((c) => String(c.id) === String(p.chequeId) && c.status === 'issued'))
            ? String(firstIssued.id)
            : firstIssued
            ? p.chequeId
            : ''
      }));
      const activeCard = cards.find((c) => c.status === 'active') || cards[0];
      if (activeCard) setAtmForm((p) => ({ ...p, cardId: p.cardId || String(activeCard.id) }));
      if (prod.atms?.length > 0) setAtmForm((p) => ({ ...p, atmId: p.atmId || String(prod.atms[0].id) }));
    } catch (err) {
      setBanner({ type: 'error', text: err.message });
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadAll();
  }, [accounts.length, cards.length]);

  async function runAction(fn, okMsg) {
    setBanner({ type: '', text: '' });
    setBusy(true);
    try {
      await fn();
      if (okMsg) setBanner({ type: 'success', text: okMsg });
      await loadAll();
      await onDataChanged?.();
    } catch (err) {
      setBanner({ type: 'error', text: err.message });
    } finally {
      setBusy(false);
    }
  }

  async function lookupChequeReceiver(accNum) {
    const clean = String(accNum ?? chqIssueForm.toAccountNumber).replace(/\s+/g, '');
    setChqLookup(null);
    if (!clean) return null;
    try {
      const res = await apiFetch(`/api/customer/lookup-account?accountNumber=${encodeURIComponent(clean)}`);
      setChqLookup(res.account);
      setChqIssueForm((p) => ({
        ...p,
        toAccountNumber: clean,
        payeeName: res.account.owner_name || p.payeeName
      }));
      return res.account;
    } catch (err) {
      setChqLookup({ error: err.message });
      return null;
    }
  }

  async function openTicketThread(id) {
    try {
      const res = await apiFetch(`/api/support/tickets/${id}`);
      setActiveTicket(res);
    } catch (err) {
      setBanner({ type: 'error', text: err.message });
    }
  }

  if (loading || !data) return <div style={{ color: 'var(--text-muted)' }}>Loading BBPS, ATM, Cheques & Support...</div>;

  const activeAccounts = accounts.filter((a) => a.status === 'active');

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
      {banner.text && (
        <div className={`alert ${banner.type === 'error' ? 'alert-error' : 'alert-success'}`}>
          <span style={{ flex: 1 }}>{banner.text}</span>
          <button className="btn btn-ghost btn-sm" onClick={() => setBanner({ type: '', text: '' })}>Dismiss</button>
        </div>
      )}

      <div className="even-col">
        {/* BBPS Bill Pay */}
        <div className="panel" style={{ marginBottom: 0 }}>
          <div className="panel-header">
            <h3 className="panel-title">
              <Receipt size={18} color="#1d4ed8" /> BBPS Utility Bills & Recharges
            </h3>
          </div>
          <div className="panel-body">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const src = accounts.find((a) => String(a.id) === billForm.accountId);
                const cents = toMinorUnits(Number(billForm.amount), src?.currency || 'INR');
                runAction(
                  () =>
                    apiFetch('/api/products/bills/pay', {
                      method: 'POST',
                      body: JSON.stringify({ ...billForm, accountId: Number(billForm.accountId), amountCents: cents })
                    }),
                  `BBPS ${billForm.category} bill paid!`
                );
              }}
            >
              <div className="form-grid">
                <div className="field">
                  <label>Category</label>
                  <select className="select" value={billForm.category} onChange={(e) => setBillForm({ ...billForm, category: e.target.value })}>
                    <option value="electricity">Electricity Bill</option>
                    <option value="water">Water Bill</option>
                    <option value="gas">Piped Gas</option>
                    <option value="broadband">Broadband / Fiber</option>
                    <option value="mobile">Mobile Recharge</option>
                    <option value="dth">DTH Recharge</option>
                    <option value="insurance">Insurance Premium</option>
                    <option value="fastag">FASTag Recharge</option>
                  </select>
                </div>
                <div className="field">
                  <label>Pay From Account</label>
                  <select className="select" value={billForm.accountId} onChange={(e) => setBillForm({ ...billForm, accountId: e.target.value })}>
                    {activeAccounts.map((a) => (
                      <option key={a.id} value={a.id}>{a.account_name} ({a.currency})</option>
                    ))}
                  </select>
                </div>
              </div>
              <div className="form-grid">
                <div className="field">
                  <label>Biller Name</label>
                  <input className="input" required value={billForm.billerName} onChange={(e) => setBillForm({ ...billForm, billerName: e.target.value })} />
                </div>
                <div className="field">
                  <label>Consumer / Mobile #</label>
                  <input className="input mono" required value={billForm.consumerNumber} onChange={(e) => setBillForm({ ...billForm, consumerNumber: e.target.value })} placeholder="9820012345" />
                </div>
              </div>
              <div className="form-grid">
                <div className="field">
                  <label>Bill Amount</label>
                  <input className="input mono" type="number" min="1" required value={billForm.amount} onChange={(e) => setBillForm({ ...billForm, amount: e.target.value })} />
                </div>
                <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, marginTop: 18 }}>
                  <input type="checkbox" checked={billForm.isAutopay} onChange={(e) => setBillForm({ ...billForm, isAutopay: e.target.checked })} />
                  Enable Monthly AutoPay
                </label>
              </div>
              <button className="btn btn-primary" style={{ width: '100%' }} disabled={busy || activeAccounts.length === 0}>
                Pay Utility Bill (BBPS)
              </button>
            </form>

            {data.billPayments.length > 0 && (
              <div style={{ marginTop: 14, fontSize: 12.5 }}>
                <strong>Recent Bills:</strong>
                {data.billPayments.slice(0, 4).map((b) => (
                  <div key={b.id} style={{ display: 'flex', justifyContent: 'space-between', padding: '5px 0', borderBottom: '1px solid var(--border)' }}>
                    <span>{b.biller_name} ({b.category})</span>
                    <span className="mono">{formatCurrency(b.amount_cents, 'INR', numberSystem)}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* Scheduled & Bulk Transfers */}
        <div className="panel" style={{ marginBottom: 0 }}>
          <div className="panel-header">
            <h3 className="panel-title">
              <CalendarClock size={18} color="#059669" /> Standing Instructions & Bulk Payouts
            </h3>
          </div>
          <div className="panel-body">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const src = accounts.find((a) => String(a.id) === schedForm.fromAccountId);
                const cents = toMinorUnits(Number(schedForm.amount), src?.currency || 'INR');
                runAction(
                  () =>
                    apiFetch('/api/products/scheduled', {
                      method: 'POST',
                      body: JSON.stringify({ ...schedForm, fromAccountId: Number(schedForm.fromAccountId), amountCents: cents })
                    }),
                  'Standing instruction created.'
                );
              }}
              style={{ marginBottom: 16 }}
            >
              <div className="form-grid">
                <div className="field">
                  <label>Source Account</label>
                  <select className="select" value={schedForm.fromAccountId} onChange={(e) => setSchedForm({ ...schedForm, fromAccountId: e.target.value })}>
                    {activeAccounts.map((a) => (
                      <option key={a.id} value={a.id}>{a.account_name} ({a.currency})</option>
                    ))}
                  </select>
                </div>
                <div className="field">
                  <label>Recipient Account #</label>
                  <input className="input mono" required value={schedForm.toAccountNumber} onChange={(e) => setSchedForm({ ...schedForm, toAccountNumber: e.target.value })} placeholder="9101..." />
                </div>
              </div>
              <div className="form-grid">
                <div className="field">
                  <label>Amount</label>
                  <input className="input mono" type="number" min="1" required value={schedForm.amount} onChange={(e) => setSchedForm({ ...schedForm, amount: e.target.value })} />
                </div>
                <div className="field">
                  <label>Frequency / Rail</label>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <select className="select" value={schedForm.frequency} onChange={(e) => setSchedForm({ ...schedForm, frequency: e.target.value })}>
                      <option value="once">Once</option>
                      <option value="weekly">Weekly</option>
                      <option value="monthly">Monthly</option>
                    </select>
                    <select className="select" value={schedForm.rail} onChange={(e) => setSchedForm({ ...schedForm, rail: e.target.value })}>
                      <option value="NEFT">NEFT</option>
                      <option value="IMPS">IMPS</option>
                      <option value="RTGS">RTGS</option>
                    </select>
                  </div>
                </div>
              </div>
              <button className="btn btn-emerald btn-sm" style={{ width: '100%' }} disabled={busy}>
                Save Standing Instruction
              </button>
            </form>

            {data.scheduledTransfers.filter((s) => s.status === 'active').map((s) => (
              <div key={s.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: 8, border: '1px solid var(--border)', borderRadius: 8, marginBottom: 8, fontSize: 12.5 }}>
                <div>
                  <div className="mono">{formatAccountNumber(s.to_account_number)} • {formatCurrency(s.amount_cents, 'INR', numberSystem)}</div>
                  <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>{s.frequency} • {s.rail}</div>
                </div>
                <div style={{ display: 'flex', gap: 6 }}>
                  <button
                    className="btn btn-outline btn-sm"
                    disabled={busy}
                    onClick={() => runAction(() => apiFetch(`/api/products/scheduled/${s.id}/execute`, { method: 'POST' }), 'Scheduled transfer executed!')}
                  >
                    Run Now
                  </button>
                  <button
                    className="btn btn-ghost btn-sm"
                    disabled={busy}
                    onClick={() => runAction(() => apiFetch(`/api/products/scheduled/${s.id}`, { method: 'DELETE' }), 'Standing instruction cancelled.')}
                  >
                    Cancel
                  </button>
                </div>
              </div>
            ))}

            <hr style={{ border: 'none', borderTop: '1px solid var(--border)', margin: '12px 0' }} />
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const items = bulkText
                  .split('\n')
                  .map((line) => line.trim())
                  .filter(Boolean)
                  .map((line) => {
                    const [toAccountNumber, amt, description] = line.split(',').map((x) => x.trim());
                    return { toAccountNumber, amountCents: toMinorUnits(Number(amt), 'INR'), description };
                  });
                runAction(
                  () => apiFetch('/api/products/bulk-transfer', { method: 'POST', body: JSON.stringify({ fromAccountId: Number(bulkFromId), rail: 'NEFT', items }) }),
                  `Bulk batch submitted (${items.length} transfers)!`
                );
              }}
            >
              <label style={{ fontSize: 12, fontWeight: 600, display: 'block', marginBottom: 4 }}>
                Bulk Transfer (1 per line: accountNumber, amount, note)
              </label>
              <textarea
                className="input mono"
                rows={2}
                value={bulkText}
                onChange={(e) => setBulkText(e.target.value)}
                placeholder="910146887765, 1500, Vendor A"
              />
              <button className="btn btn-outline btn-sm" style={{ marginTop: 8 }} disabled={busy || !bulkText.trim()}>
                Execute Bulk Batch
              </button>
            </form>
          </div>
        </div>
      </div>

      <div className="even-col">
        {/* ATM Simulator */}
        <div className="panel" style={{ marginBottom: 0 }}>
          <div className="panel-header">
            <h3 className="panel-title">
              <Banknote size={18} color="#059669" /> ATM Cash Simulator
            </h3>
          </div>
          <div className="panel-body">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const cents = toMinorUnits(Number(atmForm.amount), 'INR');
                runAction(
                  () => apiFetch('/api/products/atm/withdraw', { method: 'POST', body: JSON.stringify({ ...atmForm, amountCents: cents }) }),
                  `ATM dispensed ${formatCurrency(cents, 'INR', numberSystem)} cash!`
                );
              }}
            >
              <div className="field">
                <label>Select Debit Card</label>
                <select className="select" value={atmForm.cardId} onChange={(e) => setAtmForm({ ...atmForm, cardId: e.target.value })}>
                  {cards.filter((c) => c.status === 'active').map((c) => (
                    <option key={c.id} value={c.id}>{c.network} •••• {c.card_number.slice(-4)} ({c.currency})</option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label>ATM Terminal</label>
                <select className="select" value={atmForm.atmId} onChange={(e) => setAtmForm({ ...atmForm, atmId: e.target.value })}>
                  {data.atms.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.atm_code} — {a.location_name} (Cash: {formatCurrency(a.cash_available_cents, 'INR', numberSystem)})
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label>Cash Amount (INR)</label>
                <input className="input mono" type="number" min="100" step="100" required value={atmForm.amount} onChange={(e) => setAtmForm({ ...atmForm, amount: e.target.value })} />
              </div>
              <button className="btn btn-emerald" style={{ width: '100%' }} disabled={busy || !atmForm.cardId}>
                Withdraw Cash at ATM
              </button>
            </form>
          </div>
        </div>

        {/* Cheque Clearing */}
        <div className="panel" style={{ marginBottom: 0 }}>
          <div className="panel-header">
            <h3 className="panel-title">
              <FileSpreadsheet size={18} color="#1d4ed8" /> CTS Cheque Book & Clearing Desk
            </h3>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              <select className="select" style={{ width: 155, padding: '4px 8px', fontSize: 12 }} value={chqAccId} onChange={(e) => setChqAccId(e.target.value)}>
                {activeAccounts.map((a) => (
                  <option key={a.id} value={a.id}>{a.account_name} ({a.currency})</option>
                ))}
              </select>
              <button
                className="btn btn-primary btn-sm"
                disabled={busy || !chqAccId}
                onClick={() => runAction(() => apiFetch('/api/products/cheques/book', { method: 'POST', body: JSON.stringify({ accountId: Number(chqAccId) }) }), 'Issued new 5-leaf CTS cheque book!')}
              >
                Request Book (5 Leaves)
              </button>
            </div>
          </div>
          <div className="panel-body">
            {(() => {
              const issuedLeaves = (data.cheques || []).filter((c) => c.status === 'issued');
              const selectedLeaf = issuedLeaves.find((c) => String(c.id) === String(chqIssueForm.chequeId)) || issuedLeaves[0];
              const drawerAcc = accounts.find((a) => a.id === selectedLeaf?.account_id);
              const incomingList = data.incomingCheques || [];

              return (
                <>
                  {issuedLeaves.length === 0 ? (
                    <div className="alert alert-info" style={{ fontSize: 12.5, marginBottom: 14 }}>
                      No unused cheque leaves available. Click <strong>Request Book (5 Leaves)</strong> above to issue a CTS cheque book for your account.
                    </div>
                  ) : (
                    <form
                      onSubmit={async (e) => {
                        e.preventDefault();
                        if (!selectedLeaf) return;
                        const cur = drawerAcc?.currency || 'INR';
                        const cents = toMinorUnits(Number(chqIssueForm.amount), cur);
                        if (!Number.isFinite(cents) || cents <= 0) {
                          setBanner({ type: 'error', text: 'Enter a valid positive cheque amount.' });
                          return;
                        }
                        await runAction(async () => {
                          await apiFetch(`/api/products/cheques/${selectedLeaf.id}/present`, {
                            method: 'POST',
                            body: JSON.stringify({
                              toAccountNumber: chqIssueForm.toAccountNumber,
                              payeeName: chqIssueForm.payeeName,
                              amountCents: cents,
                              chequeDate: chqIssueForm.chequeDate,
                              remarks: chqIssueForm.remarks
                            })
                          });
                          setChqIssueForm((p) => ({
                            ...p,
                            chequeId: '',
                            toAccountNumber: '',
                            payeeName: '',
                            amount: ''
                          }));
                          setChqLookup(null);
                        }, `Cheque ${selectedLeaf.cheque_number} raised! Funds held, receiver notified, and queued for Bank Officer CTS approval.`);
                      }}
                      style={{ border: '1px solid #cbd5e1', background: '#f8fafc', borderRadius: 10, padding: 12, marginBottom: 14 }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8, flexWrap: 'wrap', gap: 6 }}>
                        <strong style={{ fontSize: 13 }}>Raise / Issue CTS Cheque Leaf</strong>
                        {drawerAcc && (
                          <span style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                            Avail: <strong className="mono">{formatCurrency(drawerAcc.available_cents, drawerAcc.currency, numberSystem)}</strong>
                          </span>
                        )}
                      </div>

                      <div className="form-grid">
                        <div className="field">
                          <label>Select Cheque Leaf *</label>
                          <select
                            className="select mono"
                            value={selectedLeaf ? String(selectedLeaf.id) : ''}
                            onChange={(e) => setChqIssueForm({ ...chqIssueForm, chequeId: e.target.value })}
                          >
                            {issuedLeaves.map((c) => (
                              <option key={c.id} value={c.id}>
                                {c.cheque_number} — {c.account_name} ({c.currency})
                              </option>
                            ))}
                          </select>
                        </div>
                        {beneficiaries.length > 0 && (
                          <div className="field">
                            <label>Saved Payee (Quick Fill)</label>
                            <select
                              className="select"
                              defaultValue=""
                              onChange={(e) => {
                                const accNum = e.target.value;
                                if (!accNum) return;
                                setChqIssueForm((p) => ({ ...p, toAccountNumber: accNum }));
                                lookupChequeReceiver(accNum);
                              }}
                            >
                              <option value="">-- Pick saved beneficiary --</option>
                              {beneficiaries.map((b) => (
                                <option key={b.id} value={b.beneficiary_account_number}>
                                  {b.nickname} ({b.beneficiary_account_number})
                                </option>
                              ))}
                            </select>
                          </div>
                        )}
                      </div>

                      <div className="field">
                        <label>Receiver Account Number *</label>
                        <div style={{ display: 'flex', gap: 6 }}>
                          <input
                            className="input mono"
                            required
                            placeholder="12-digit Meridian account #"
                            value={chqIssueForm.toAccountNumber}
                            onChange={(e) => {
                              setChqIssueForm({ ...chqIssueForm, toAccountNumber: e.target.value });
                              setChqLookup(null);
                            }}
                          />
                          <button type="button" className="btn btn-outline btn-sm" onClick={() => lookupChequeReceiver()}>
                            Verify
                          </button>
                        </div>
                        {chqLookup && !chqLookup.error && (
                          <div style={{ marginTop: 6, padding: '6px 10px', borderRadius: 6, background: '#ecfdf5', border: '1px solid #a7f3d0', color: '#065f46', fontSize: 12, display: 'flex', alignItems: 'center', gap: 6 }}>
                            <CheckCircle2 size={14} />
                            <span>
                              Verified: <strong>{chqLookup.owner_name}</strong> — {chqLookup.account_name} ({chqLookup.currency}, IFSC {chqLookup.ifsc_code})
                            </span>
                          </div>
                        )}
                        {chqLookup?.error && (
                          <div style={{ marginTop: 6, fontSize: 12, color: '#b91c1c' }}>{chqLookup.error}</div>
                        )}
                      </div>

                      <div className="form-grid">
                        <div className="field">
                          <label>Payee Name (On Cheque)</label>
                          <input
                            className="input"
                            placeholder="Auto-filled on Verify"
                            value={chqIssueForm.payeeName}
                            onChange={(e) => setChqIssueForm({ ...chqIssueForm, payeeName: e.target.value })}
                          />
                        </div>
                        <div className="field">
                          <label>Amount ({drawerAcc?.currency || 'INR'}) *</label>
                          <input
                            className="input mono"
                            type="number"
                            min="1"
                            step={drawerAcc?.currency === 'JPY' ? '1' : '0.01'}
                            required
                            placeholder="e.g. 25000"
                            value={chqIssueForm.amount}
                            onChange={(e) => setChqIssueForm({ ...chqIssueForm, amount: e.target.value })}
                          />
                        </div>
                      </div>

                      <div className="form-grid">
                        <div className="field">
                          <label>Cheque Date</label>
                          <input
                            className="input"
                            type="date"
                            value={chqIssueForm.chequeDate}
                            onChange={(e) => setChqIssueForm({ ...chqIssueForm, chequeDate: e.target.value })}
                          />
                        </div>
                        <div className="field">
                          <label>Crossing / Remarks</label>
                          <input
                            className="input"
                            value={chqIssueForm.remarks}
                            onChange={(e) => setChqIssueForm({ ...chqIssueForm, remarks: e.target.value })}
                            placeholder="A/C Payee Only • Invoice #"
                          />
                        </div>
                      </div>

                      <div style={{ fontSize: 11.5, color: '#475569', marginBottom: 8 }}>
                        Raising deducts the amount from your Available Balance immediately, notifies the receiver with cheque details, and settles into the receiver's account upon Bank Officer CTS approval (same as NEFT).
                      </div>
                      <button className="btn btn-primary btn-sm" style={{ width: '100%' }} disabled={busy}>
                        {busy ? 'Submitting to CTS...' : `Raise Cheque ${selectedLeaf?.cheque_number || ''} for Bank Clearing`}
                      </button>
                    </form>
                  )}

                  <div style={{ fontSize: 12.5, fontWeight: 700, marginBottom: 6 }}>
                    Outgoing / Issued Cheque Leaves ({(data.cheques || []).length})
                  </div>
                  {(data.cheques || []).length === 0 ? (
                    <p style={{ color: 'var(--text-muted)', fontSize: 12.5, marginTop: 0 }}>No cheques issued yet.</p>
                  ) : (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, maxHeight: 220, overflowY: 'auto', marginBottom: 14 }}>
                      {data.cheques.slice(0, 12).map((chq) => {
                        const badgeClass =
                          chq.status === 'cleared'
                            ? 'badge-green'
                            : chq.status === 'pending_clearing'
                            ? 'badge-amber'
                            : chq.status === 'issued'
                            ? 'badge-blue'
                            : 'badge-red';
                        return (
                          <div key={chq.id} style={{ border: '1px solid var(--border)', borderRadius: 8, padding: 10, fontSize: 12 }}>
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                              <div>
                                <strong className="mono">{chq.cheque_number}</strong>
                                {chq.cheque_date && <span style={{ color: 'var(--text-muted)', marginLeft: 6 }}>• {chq.cheque_date}</span>}
                              </div>
                              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                                <span className={`badge ${badgeClass}`}>{chq.status.replace('_', ' ')}</span>
                                {(chq.status === 'issued' || chq.status === 'pending_clearing') && (
                                  <button
                                    type="button"
                                    className="btn btn-danger btn-sm"
                                    style={{ padding: '2px 8px', fontSize: 11 }}
                                    disabled={busy}
                                    onClick={() => runAction(() => apiFetch(`/api/products/cheques/${chq.id}/stop`, { method: 'POST' }), `Stop payment placed on ${chq.cheque_number}.`)}
                                  >
                                    Stop
                                  </button>
                                )}
                              </div>
                            </div>
                            <div style={{ color: 'var(--text-secondary)', marginTop: 4 }}>
                              {chq.status === 'issued' ? (
                                <span>Unused leaf on {chq.account_name} ({formatAccountNumber(chq.account_number)})</span>
                              ) : chq.payee_name ? (
                                <>
                                  To: <strong>{chq.payee_name}</strong>
                                  {chq.payee_account_number && <span className="mono"> ({formatAccountNumber(chq.payee_account_number)})</span>}
                                  {' • '}
                                  <strong className="mono">{formatCurrency(chq.amount_cents, chq.currency || 'INR', numberSystem)}</strong>
                                  {chq.remarks && <div style={{ color: 'var(--text-muted)', fontSize: 11 }}>Memo: {chq.remarks}</div>}
                                  {chq.transaction_id && onOpenReceipt && (
                                    <button
                                      type="button"
                                      className="btn btn-ghost btn-sm"
                                      style={{ padding: '2px 0', fontSize: 11, color: '#1d4ed8' }}
                                      onClick={() => onOpenReceipt(chq.transaction_id)}
                                    >
                                      View Receipt ({chq.transaction_reference_id})
                                    </button>
                                  )}
                                  {chq.rejection_reason && <div style={{ color: '#b91c1c', fontSize: 11 }}>Note: {chq.rejection_reason}</div>}
                                </>
                              ) : (
                                <span>{chq.rejection_reason || 'Stopped'}</span>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {incomingList.length > 0 && (
                    <>
                      <div style={{ fontSize: 12.5, fontWeight: 700, marginBottom: 6, display: 'flex', alignItems: 'center', gap: 6 }}>
                        <ArrowDownLeft size={14} color="#059669" /> Incoming Cheques Raised to You ({incomingList.length})
                      </div>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 8, maxHeight: 200, overflowY: 'auto' }}>
                        {incomingList.map((chq) => {
                          const badgeClass =
                            chq.status === 'cleared'
                              ? 'badge-green'
                              : chq.status === 'pending_clearing'
                              ? 'badge-amber'
                              : 'badge-red';
                          return (
                            <div key={`in-${chq.id}`} style={{ border: '1px solid #d1fae5', background: '#f0fdf4', borderRadius: 8, padding: 10, fontSize: 12 }}>
                              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                                <div>
                                  <strong className="mono">{chq.cheque_number}</strong>
                                  <span style={{ marginLeft: 6, color: 'var(--text-muted)' }}>Dated {chq.cheque_date || formatDateTime(chq.presented_at || chq.issued_at)}</span>
                                </div>
                                <span className={`badge ${badgeClass}`}>
                                  {chq.status === 'pending_clearing' ? 'Pending Bank Approval' : chq.status === 'cleared' ? 'Cleared & Credited' : chq.status.replace('_', ' ')}
                                </span>
                              </div>
                              <div style={{ marginTop: 4 }}>
                                From: <strong>{chq.drawer_name}</strong> (<span className="mono">{formatAccountNumber(chq.account_number)}</span> • IFSC {chq.drawer_ifsc})
                              </div>
                              <div style={{ marginTop: 2 }}>
                                To Your A/C: <span className="mono">{formatAccountNumber(chq.payee_account_number)}</span> • Amount:{' '}
                                <strong className="mono" style={{ color: '#047857' }}>
                                  {formatCurrency(chq.target_amount_cents || chq.amount_cents, chq.target_currency || chq.currency || 'INR', numberSystem)}
                                </strong>
                              </div>
                              {chq.remarks && <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>Memo: {chq.remarks}</div>}
                              {chq.transaction_id && onOpenReceipt && (
                                <button
                                  type="button"
                                  className="btn btn-ghost btn-sm"
                                  style={{ padding: '2px 0', fontSize: 11, color: '#1d4ed8' }}
                                  onClick={() => onOpenReceipt(chq.transaction_id)}
                                >
                                  View CTS Slip ({chq.transaction_reference_id})
                                </button>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </>
                  )}
                </>
              );
            })()}
          </div>
        </div>
      </div>

      {/* Merchant QR & Customer Support */}
      <div className="even-col">
        <div className="panel" style={{ marginBottom: 0 }}>
          <div className="panel-header">
            <h3 className="panel-title">
              <Store size={18} color="#7c3aed" /> Merchant QR Banking
            </h3>
          </div>
          <div className="panel-body">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                runAction(
                  () => apiFetch('/api/products/merchants/register', { method: 'POST', body: JSON.stringify({ ...mrcForm, accountId: Number(mrcForm.accountId) }) }),
                  'Merchant VPA registered! Customers can pay via UPI Hub.'
                );
              }}
              style={{ marginBottom: 14 }}
            >
              <div className="form-grid">
                <div className="field">
                  <label>Settlement Account</label>
                  <select className="select" value={mrcForm.accountId} onChange={(e) => setMrcForm({ ...mrcForm, accountId: e.target.value })}>
                    {activeAccounts.map((a) => <option key={a.id} value={a.id}>{a.account_name}</option>)}
                  </select>
                </div>
                <div className="field">
                  <label>Business Name</label>
                  <input className="input" required value={mrcForm.businessName} onChange={(e) => setMrcForm({ ...mrcForm, businessName: e.target.value })} placeholder="Meridian Mart" />
                </div>
              </div>
              <div className="form-grid">
                <div className="field">
                  <label>Merchant QR VPA</label>
                  <input className="input mono" required value={mrcForm.qrVpa} onChange={(e) => setMrcForm({ ...mrcForm, qrVpa: e.target.value })} placeholder="mart@meridian" />
                </div>
                <div className="field">
                  <label>Category</label>
                  <input className="input" value={mrcForm.category} onChange={(e) => setMrcForm({ ...mrcForm, category: e.target.value })} />
                </div>
              </div>
              <button className="btn btn-primary btn-sm" disabled={busy}>Register Merchant QR</button>
            </form>

            {data.merchants.map((m) => (
              <div key={m.id} style={{ padding: 10, border: '1px solid var(--border)', borderRadius: 8, marginBottom: 8, fontSize: 12.5 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                  <strong>{m.business_name}</strong>
                  <span className="mono">{formatCurrency(m.total_volume_cents, 'INR', numberSystem)}</span>
                </div>
                <div className="mono" style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>{m.merchant_code} • {m.qr_vpa}</div>
              </div>
            ))}
          </div>
        </div>

        <div className="panel" style={{ marginBottom: 0 }}>
          <div className="panel-header">
            <h3 className="panel-title">
              <LifeBuoy size={18} color="#d97706" /> Support Tickets & Transaction Disputes
            </h3>
          </div>
          <div className="panel-body">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                runAction(
                  () => apiFetch('/api/support/tickets', { method: 'POST', body: JSON.stringify(tktForm) }),
                  'Support ticket opened.'
                );
                setTktForm({ category: 'dispute', subject: '', description: '', priority: 'medium' });
              }}
              style={{ marginBottom: 14 }}
            >
              <div className="form-grid">
                <div className="field">
                  <label>Issue Type</label>
                  <select className="select" value={tktForm.category} onChange={(e) => setTktForm({ ...tktForm, category: e.target.value })}>
                    <option value="dispute">Transaction Dispute</option>
                    <option value="unauthorized_txn">Unauthorized Transaction</option>
                    <option value="failed_upi">Failed UPI Payment</option>
                    <option value="card_replacement">Card Replacement</option>
                    <option value="account_closure">Account Closure Request</option>
                    <option value="general">General Banking Help</option>
                  </select>
                </div>
                <div className="field">
                  <label>Priority</label>
                  <select className="select" value={tktForm.priority} onChange={(e) => setTktForm({ ...tktForm, priority: e.target.value })}>
                    <option value="low">Low</option>
                    <option value="medium">Medium</option>
                    <option value="high">High</option>
                  </select>
                </div>
              </div>
              <div className="field">
                <label>Subject</label>
                <input className="input" required value={tktForm.subject} onChange={(e) => setTktForm({ ...tktForm, subject: e.target.value })} placeholder="Brief summary" />
              </div>
              <div className="field">
                <label>Details</label>
                <textarea className="input" rows={2} required value={tktForm.description} onChange={(e) => setTktForm({ ...tktForm, description: e.target.value })} placeholder="Include UTR / reference ID if applicable" />
              </div>
              <button className="btn btn-primary btn-sm" disabled={busy}>Submit Ticket / Dispute</button>
            </form>

            {tickets.map((t) => (
              <div
                key={t.id}
                style={{ padding: 10, border: '1px solid var(--border)', borderRadius: 8, marginBottom: 8, cursor: 'pointer', fontSize: 12.5 }}
                onClick={() => openTicketThread(t.id)}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                  <span><strong className="mono">{t.ticket_number}</strong> — {t.subject}</span>
                  <span className={`badge ${t.status === 'resolved' || t.status === 'closed' ? 'badge-green' : 'badge-amber'}`}>{t.status}</span>
                </div>
                <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>{formatDateTime(t.created_at)}</div>
              </div>
            ))}

            {activeTicket && (
              <div style={{ marginTop: 12, padding: 12, background: 'var(--surface-muted)', borderRadius: 10 }}>
                <div style={{ fontWeight: 700, marginBottom: 8 }}>{activeTicket.ticket.ticket_number}: {activeTicket.ticket.subject}</div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginBottom: 10 }}>
                  {activeTicket.messages.map((m) => (
                    <div key={m.id} style={{ background: '#fff', padding: 8, borderRadius: 6, fontSize: 12.5 }}>
                      <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>{m.sender_role} • {formatDateTime(m.created_at)}</div>
                      <div>{m.message}</div>
                    </div>
                  ))}
                </div>
                <div style={{ display: 'flex', gap: 6 }}>
                  <input className="input" value={ticketReply} onChange={(e) => setTicketReply(e.target.value)} placeholder="Reply to support..." />
                  <button
                    className="btn btn-primary btn-sm"
                    onClick={async () => {
                      if (!ticketReply.trim()) return;
                      await apiFetch(`/api/support/tickets/${activeTicket.ticket.id}/messages`, {
                        method: 'POST',
                        body: JSON.stringify({ message: ticketReply })
                      });
                      setTicketReply('');
                      await openTicketThread(activeTicket.ticket.id);
                    }}
                  >
                    Send
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
