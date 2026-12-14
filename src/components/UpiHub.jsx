import React, { useEffect, useMemo, useState } from 'react';
import { QrCode, Send, ArrowDownLeft, Shield, CheckCircle2, XCircle, Copy, Check } from 'lucide-react';
import { apiFetch, formatAccountNumber, formatCurrency, formatDateTime, toMinorUnits } from '../api';

function QrMatrix({ value }) {
  const cells = useMemo(() => {
    const str = String(value || 'meridian@upi');
    const grid = [];
    for (let r = 0; r < 11; r++) {
      for (let c = 0; c < 11; c++) {
        const isCorner = (r < 3 && c < 3) || (r < 3 && c > 7) || (r > 7 && c < 3);
        const code = str.charCodeAt((r * 11 + c) % str.length);
        const on = isCorner || ((code + r * 7 + c * 13) % 3 === 0);
        grid.push({ r, c, on });
      }
    }
    return grid;
  }, [value]);

  return (
    <svg width="112" height="112" viewBox="0 0 110 110" style={{ background: '#fff', padding: 6, borderRadius: 10, border: '1px solid var(--border)' }}>
      {cells.map((cell, i) =>
        cell.on ? <rect key={i} x={cell.c * 10} y={cell.r * 10} width="8.5" height="8.5" rx="1.5" fill="#0f172a" /> : null
      )}
    </svg>
  );
}

export default function UpiHub({ numberSystem = 'indian', onOpenReceipt, onDataChanged }) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [banner, setBanner] = useState({ type: '', text: '' });
  const [busy, setBusy] = useState(false);
  const [copiedQr, setCopiedQr] = useState(false);

  // Setup UPI
  const [vpaInput, setVpaInput] = useState('');
  const [linkedAccId, setLinkedAccId] = useState('');
  const [upiPinSetup, setUpiPinSetup] = useState('');

  // Pay via UPI / Mobile / QR
  const [payTarget, setPayTarget] = useState('');
  const [resolved, setResolved] = useState(null);
  const [payAmount, setPayAmount] = useState('');
  const [payNote, setPayNote] = useState('');
  const [payPin, setPayPin] = useState('');
  const [qrInput, setQrInput] = useState('');

  // Collect Request
  const [colTarget, setColTarget] = useState('');
  const [colAmount, setColAmount] = useState('');
  const [colNote, setColNote] = useState('');
  const [colPinById, setColPinById] = useState({});

  async function loadUpi() {
    try {
      const res = await apiFetch('/api/upi/me');
      setData(res);
      if (res.profile) {
        setVpaInput(res.profile.upi_id);
        setLinkedAccId(String(res.profile.linked_account_id));
      } else if (res.accounts?.length > 0) {
        const activeInr = res.accounts.find((a) => a.status === 'active' && a.currency === 'INR') || res.accounts[0];
        setLinkedAccId(String(activeInr.id));
      }
    } catch (err) {
      setBanner({ type: 'error', text: err.message });
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadUpi();
  }, []);

  async function handleSaveProfile(e) {
    e.preventDefault();
    setBanner({ type: '', text: '' });
    setBusy(true);
    try {
      await apiFetch('/api/upi/profile', {
        method: 'POST',
        body: JSON.stringify({
          upiId: vpaInput,
          linkedAccountId: Number(linkedAccId),
          upiPin: upiPinSetup || undefined
        })
      });
      setUpiPinSetup('');
      setBanner({ type: 'success', text: `UPI ID ${vpaInput.toLowerCase()} saved & linked.` });
      await loadUpi();
    } catch (err) {
      setBanner({ type: 'error', text: err.message });
    } finally {
      setBusy(false);
    }
  }

  async function handleResolve(identifierOverride) {
    const val = (identifierOverride ?? payTarget).trim();
    setResolved(null);
    if (!val) return;
    try {
      const res = await apiFetch(`/api/upi/resolve?identifier=${encodeURIComponent(val)}`);
      setResolved(res.recipient);
    } catch (err) {
      setBanner({ type: 'error', text: err.message });
    }
  }

  function handleScanQrPayload() {
    const raw = qrInput.trim();
    if (!raw) return;
    try {
      let pa = raw;
      let am = '';
      let tn = '';
      if (raw.startsWith('upi://')) {
        const url = new URL(raw);
        pa = url.searchParams.get('pa') || '';
        am = url.searchParams.get('am') || '';
        tn = url.searchParams.get('tn') || '';
      }
      setPayTarget(pa);
      if (am) setPayAmount(am);
      if (tn) setPayNote(tn);
      handleResolve(pa);
    } catch {
      setBanner({ type: 'error', text: 'Invalid UPI QR string. Expected upi://pay?pa=handle@meridian&am=500' });
    }
  }

  async function handlePay(e) {
    e.preventDefault();
    setBanner({ type: '', text: '' });
    const cents = toMinorUnits(Number(payAmount), 'INR');
    if (!Number.isFinite(cents) || cents <= 0) {
      setBanner({ type: 'error', text: 'Enter a valid positive INR amount.' });
      return;
    }
    setBusy(true);
    try {
      const res = await apiFetch('/api/upi/pay', {
        method: 'POST',
        headers: { 'X-Idempotency-Key': `${Date.now()}-${Math.random().toString(36).slice(2, 8)}` },
        body: JSON.stringify({
          recipientIdentifier: payTarget,
          amountCents: cents,
          note: payNote,
          upiPin: payPin
        })
      });
      setBanner({
        type: 'success',
        text: `UPI Payment of ${formatCurrency(cents, 'INR', numberSystem)} to ${res.recipient.upiId} (${res.transaction.reference_id}) succeeded!`
      });
      setPayAmount('');
      setPayNote('');
      setPayPin('');
      await loadUpi();
      await onDataChanged?.();
    } catch (err) {
      setBanner({ type: 'error', text: err.message });
    } finally {
      setBusy(false);
    }
  }

  async function handleSendCollect(e) {
    e.preventDefault();
    setBanner({ type: '', text: '' });
    const cents = toMinorUnits(Number(colAmount), 'INR');
    setBusy(true);
    try {
      await apiFetch('/api/upi/collect', {
        method: 'POST',
        body: JSON.stringify({ payerIdentifier: colTarget, amountCents: cents, note: colNote })
      });
      setColTarget('');
      setColAmount('');
      setColNote('');
      setBanner({ type: 'success', text: 'UPI collect request sent!' });
      await loadUpi();
    } catch (err) {
      setBanner({ type: 'error', text: err.message });
    } finally {
      setBusy(false);
    }
  }

  async function handleRespondCollect(collectId, decision) {
    setBanner({ type: '', text: '' });
    setBusy(true);
    try {
      await apiFetch(`/api/upi/collect/${collectId}/respond`, {
        method: 'POST',
        body: JSON.stringify({ decision, upiPin: colPinById[collectId] || '' })
      });
      setBanner({ type: decision === 'pay' ? 'success' : 'warn', text: `Collect request ${decision === 'pay' ? 'paid' : 'declined'}.` });
      await loadUpi();
      await onDataChanged?.();
    } catch (err) {
      setBanner({ type: 'error', text: err.message });
    } finally {
      setBusy(false);
    }
  }

  if (loading || !data) return <div style={{ color: 'var(--text-muted)' }}>Loading Meridian UPI Ecosystem...</div>;

  const qrString = data.profile ? `upi://pay?pa=${data.profile.upi_id}&pn=Meridian%20User&cu=INR` : '';

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
      {banner.text && (
        <div className={`alert ${banner.type === 'error' ? 'alert-error' : banner.type === 'warn' ? 'alert-warn' : 'alert-success'}`}>
          <span style={{ flex: 1 }}>{banner.text}</span>
          <button className="btn btn-ghost btn-sm" onClick={() => setBanner({ type: '', text: '' })}>Dismiss</button>
        </div>
      )}

      <div className="even-col">
        <div className="panel" style={{ marginBottom: 0 }}>
          <div className="panel-header">
            <h3 className="panel-title">
              <QrCode size={18} color="#1d4ed8" /> Meridian UPI ID & QR Profile
            </h3>
            {data.profile && <span className="badge badge-green">Active VPA</span>}
          </div>
          <div className="panel-body">
            {data.profile && (
              <div style={{ display: 'flex', gap: 16, alignItems: 'center', marginBottom: 18, padding: 14, background: 'var(--surface-muted)', borderRadius: 12 }}>
                <QrMatrix value={qrString} />
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>Your Personal UPI VPA</div>
                  <div className="mono" style={{ fontSize: 17, fontWeight: 700, marginBottom: 4 }}>{data.profile.upi_id}</div>
                  <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginBottom: 8 }}>
                    Linked: {data.linkedAccount?.account_name} (<span className="mono">{formatAccountNumber(data.linkedAccount?.account_number)}</span>)
                  </div>
                  <button
                    type="button"
                    className="btn btn-outline btn-sm"
                    onClick={() => {
                      navigator.clipboard?.writeText(qrString);
                      setCopiedQr(true);
                      setTimeout(() => setCopiedQr(false), 1800);
                    }}
                  >
                    {copiedQr ? <Check size={13} color="#059669" /> : <Copy size={13} />}
                    {copiedQr ? 'Copied QR Payload!' : 'Copy UPI QR String'}
                  </button>
                </div>
              </div>
            )}

            <form onSubmit={handleSaveProfile}>
              <div className="field">
                <label>UPI Handle (VPA)</label>
                <input
                  className="input mono"
                  required
                  value={vpaInput}
                  onChange={(e) => setVpaInput(e.target.value)}
                  placeholder="yourname@meridian"
                />
              </div>
              <div className="form-grid">
                <div className="field">
                  <label>Linked Primary Account</label>
                  <select className="select" value={linkedAccId} onChange={(e) => setLinkedAccId(e.target.value)}>
                    {(data.accounts || [])
                      .filter((a) => a.status === 'active')
                      .map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.account_name} ({a.currency}) — {formatCurrency(a.available_cents, a.currency, numberSystem)}
                        </option>
                      ))}
                  </select>
                </div>
                <div className="field">
                  <label>{data.profile?.has_pin ? 'Change UPI PIN (optional)' : 'Set 4-6 Digit UPI PIN'}</label>
                  <input
                    className="input mono"
                    type="password"
                    maxLength={6}
                    value={upiPinSetup}
                    onChange={(e) => setUpiPinSetup(e.target.value)}
                    placeholder="••••"
                  />
                </div>
              </div>
              <button className="btn btn-primary" style={{ width: '100%' }} disabled={busy}>
                {data.profile ? 'Update UPI Profile & PIN' : 'Activate Meridian UPI ID'}
              </button>
            </form>
          </div>
        </div>

        <div className="panel" style={{ marginBottom: 0 }}>
          <div className="panel-header">
            <h3 className="panel-title">
              <Send size={18} color="#059669" /> Pay via UPI ID, Mobile, or Scan QR
            </h3>
          </div>
          <div className="panel-body">
            <div style={{ display: 'flex', gap: 8, marginBottom: 14 }}>
              <input
                className="input mono"
                value={qrInput}
                onChange={(e) => setQrInput(e.target.value)}
                placeholder="Paste scanned QR (upi://pay?pa=name@meridian&am=500)"
              />
              <button type="button" className="btn btn-outline btn-sm" onClick={handleScanQrPayload}>
                Parse QR
              </button>
            </div>

            <form onSubmit={handlePay}>
              <div className="field">
                <label>Recipient UPI ID or 10-Digit Mobile</label>
                <div style={{ display: 'flex', gap: 8 }}>
                  <input
                    className="input mono"
                    required
                    value={payTarget}
                    onChange={(e) => {
                      setPayTarget(e.target.value);
                      setResolved(null);
                    }}
                    placeholder="priya@meridian or 9810466231"
                  />
                  <button type="button" className="btn btn-outline" onClick={() => handleResolve()}>Verify</button>
                </div>
                {resolved && (
                  <div className="alert alert-success" style={{ marginTop: 8, marginBottom: 0, padding: '8px 12px', fontSize: 12.5 }}>
                    Verified: <strong>{resolved.name}</strong> ({resolved.upiId})
                  </div>
                )}
              </div>

              <div className="form-grid">
                <div className="field">
                  <label>Amount (INR)</label>
                  <input
                    className="input mono"
                    type="number"
                    min="1"
                    step="0.01"
                    required
                    value={payAmount}
                    onChange={(e) => setPayAmount(e.target.value)}
                    placeholder="500"
                  />
                </div>
                <div className="field">
                  <label>UPI PIN {data.profile?.has_pin ? '*' : '(optional if unset)'}</label>
                  <input
                    className="input mono"
                    type="password"
                    maxLength={6}
                    required={Boolean(data.profile?.has_pin)}
                    value={payPin}
                    onChange={(e) => setPayPin(e.target.value)}
                    placeholder="••••"
                  />
                </div>
              </div>

              <div className="field">
                <label>Remarks</label>
                <input className="input" value={payNote} onChange={(e) => setPayNote(e.target.value)} placeholder="Dinner / Merchant payment" />
              </div>

              <button className="btn btn-emerald" style={{ width: '100%' }} disabled={busy || !data.profile}>
                {busy ? 'Settling UPI...' : 'Authorize & Pay via UPI'}
              </button>
            </form>
          </div>
        </div>
      </div>

      <div className="even-col">
        <div className="panel" style={{ marginBottom: 0 }}>
          <div className="panel-header">
            <h3 className="panel-title">
              <ArrowDownLeft size={18} color="#d97706" /> UPI Collect Requests
            </h3>
          </div>
          <div className="panel-body">
            <form onSubmit={handleSendCollect} style={{ marginBottom: 16 }}>
              <div className="form-grid">
                <div className="field">
                  <label>Request From (UPI ID or Mobile)</label>
                  <input className="input mono" required value={colTarget} onChange={(e) => setColTarget(e.target.value)} placeholder="aarav@meridian" />
                </div>
                <div className="field">
                  <label>Amount (INR)</label>
                  <input className="input mono" type="number" min="1" required value={colAmount} onChange={(e) => setColAmount(e.target.value)} />
                </div>
              </div>
              <div style={{ display: 'flex', gap: 8 }}>
                <input className="input" value={colNote} onChange={(e) => setColNote(e.target.value)} placeholder="Split bill / invoice note" />
                <button className="btn btn-primary btn-sm" disabled={busy || !data.profile}>Request</button>
              </div>
            </form>

            {data.incomingCollects.length === 0 ? (
              <p style={{ fontSize: 13, color: 'var(--text-muted)' }}>No incoming collect requests.</p>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                {data.incomingCollects.map((c) => (
                  <div key={c.id} style={{ padding: 12, border: '1px solid var(--border)', borderRadius: 10 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 6 }}>
                      <strong>{c.requester_upi_id}</strong>
                      <span className="mono" style={{ fontWeight: 700 }}>{formatCurrency(c.amount_cents, 'INR', numberSystem)}</span>
                    </div>
                    <div style={{ fontSize: 12, color: 'var(--text-muted)', marginBottom: 8 }}>
                      {c.note} • Status: <strong>{c.status}</strong>
                    </div>
                    {c.status === 'pending' && (
                      <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                        {data.profile?.has_pin && (
                          <input
                            className="input mono"
                            type="password"
                            placeholder="PIN"
                            style={{ width: 90, padding: '4px 8px', fontSize: 12 }}
                            value={colPinById[c.id] || ''}
                            onChange={(e) => setColPinById({ ...colPinById, [c.id]: e.target.value })}
                          />
                        )}
                        <button className="btn btn-emerald btn-sm" disabled={busy} onClick={() => handleRespondCollect(c.id, 'pay')}>
                          <CheckCircle2 size={13} /> Pay
                        </button>
                        <button className="btn btn-outline btn-sm" disabled={busy} onClick={() => handleRespondCollect(c.id, 'decline')}>
                          <XCircle size={13} /> Decline
                        </button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        <div className="panel" style={{ marginBottom: 0 }}>
          <div className="panel-header">
            <h3 className="panel-title">
              <Shield size={18} color="#1d4ed8" /> Recent UPI History
            </h3>
          </div>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Reference</th>
                  <th>Description</th>
                  <th style={{ textAlign: 'right' }}>Amount</th>
                </tr>
              </thead>
              <tbody>
                {data.upiTransactions.length === 0 ? (
                  <tr>
                    <td colSpan={3} style={{ textAlign: 'center', color: 'var(--text-muted)', padding: 18 }}>
                      No UPI transactions yet.
                    </td>
                  </tr>
                ) : (
                  data.upiTransactions.map((t) => (
                    <tr key={t.id} style={{ cursor: 'pointer' }} onClick={() => onOpenReceipt?.(t.id)}>
                      <td>
                        <div className="mono" style={{ fontSize: 12, fontWeight: 600 }}>{t.reference_id}</div>
                        <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>{formatDateTime(t.created_at)}</div>
                      </td>
                      <td style={{ fontSize: 12.5 }}>{t.description}</td>
                      <td className="mono" style={{ textAlign: 'right', fontWeight: 700 }}>
                        {formatCurrency(t.amount_cents, t.currency || 'INR', numberSystem)}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  );
}
