import React, { useEffect, useState } from 'react';
import { X, Printer, CheckCircle2, Clock, XCircle, BookOpen } from 'lucide-react';
import { apiFetch, formatAccountNumber, formatCurrency, formatDateTime } from '../api';

export default function ReceiptModal({ transactionId, onClose, numberSystem = 'indian' }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!transactionId) return;
    setLoading(true);
    setError('');
    apiFetch(`/api/customer/transactions/${transactionId}/ledger`)
      .then((res) => setData(res))
      .catch((err) => setError(err.message))
      .finally(() => setLoading(false));
  }, [transactionId]);

  if (!transactionId) return null;

  const txn = data?.transaction;
  const entries = data?.ledgerEntries || [];
  const srcCur = txn?.currency || 'INR';
  const tgtCur = txn?.target_currency || srcCur;
  const isCrossFx = srcCur !== tgtCur;

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="panel-header">
          <h3 className="panel-title">
            <BookOpen size={18} color="#1d4ed8" />
            Transaction Receipt & Double-Entry Ledger
          </h3>
          <div style={{ display: 'flex', gap: 8 }} className="no-print">
            <button className="btn btn-outline btn-sm" onClick={() => window.print()}>
              <Printer size={14} /> Print
            </button>
            <button className="btn btn-ghost btn-sm" onClick={onClose}>
              <X size={16} />
            </button>
          </div>
        </div>

        <div className="panel-body">
          {loading && <p style={{ color: 'var(--text-muted)' }}>Loading ledger details...</p>}
          {error && <div className="alert alert-error">{error}</div>}

          {txn && (
            <>
              <div
                style={{
                  background: 'var(--surface-muted)',
                  border: '1px solid var(--border)',
                  borderRadius: 12,
                  padding: 18,
                  marginBottom: 18
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
                  <div>
                    <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>Reference / UTR ID</div>
                    <div className="mono" style={{ fontWeight: 700, fontSize: 15 }}>{txn.reference_id}</div>
                  </div>
                  <span
                    className={`badge ${
                      txn.status === 'completed'
                        ? 'badge-green'
                        : txn.status === 'pending_review'
                        ? 'badge-amber'
                        : 'badge-red'
                    }`}
                  >
                    {txn.status === 'completed' && <CheckCircle2 size={13} />}
                    {txn.status === 'pending_review' && <Clock size={13} />}
                    {txn.status === 'rejected' && <XCircle size={13} />}
                    {txn.status.replace('_', ' ')}
                  </span>
                </div>

                <div style={{ fontSize: 28, fontWeight: 700, marginBottom: 4 }} className="mono">
                  {formatCurrency(txn.amount_cents, srcCur, numberSystem)}
                  {isCrossFx && (
                    <span style={{ fontSize: 17, color: 'var(--emerald)', marginLeft: 10 }}>
                      → {formatCurrency(txn.target_amount_cents, tgtCur, numberSystem)}
                    </span>
                  )}
                </div>
                {isCrossFx && (
                  <div style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>
                    FX Conversion Rate: <span className="mono">1 {srcCur} = {txn.fx_rate} {tgtCur}</span>
                  </div>
                )}
                {txn.fee_cents > 0 && (
                  <div style={{ fontSize: 12.5, color: 'var(--text-muted)', marginTop: 4 }}>
                    Includes RTGS/Wire fee: <span className="mono">{formatCurrency(txn.fee_cents, srcCur, numberSystem)}</span>
                  </div>
                )}
              </div>

              <div className="form-grid" style={{ marginBottom: 18, fontSize: 13.5 }}>
                <div>
                  <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>From Account</div>
                  <div style={{ fontWeight: 600 }}>{txn.from_owner_name || txn.from_account_name || 'Bank GL'}</div>
                  <div className="mono" style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                    {formatAccountNumber(txn.from_account_number)} ({srcCur})
                  </div>
                </div>
                <div>
                  <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>To Account</div>
                  <div style={{ fontWeight: 600 }}>{txn.to_owner_name || txn.to_account_name || 'Bank GL'}</div>
                  <div className="mono" style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                    {formatAccountNumber(txn.to_account_number)} ({tgtCur})
                  </div>
                </div>
                <div>
                  <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>Rail & Type</div>
                  <div style={{ fontWeight: 600, textTransform: 'capitalize' }}>
                    {txn.type.replace('_', ' ')} ({txn.rail})
                  </div>
                </div>
                <div>
                  <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>Timestamp</div>
                  <div>{formatDateTime(txn.created_at)}</div>
                </div>
              </div>

              <div style={{ marginBottom: 18, fontSize: 13.5 }}>
                <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>Memo / Description</div>
                <div>{txn.description || '—'}</div>
                {txn.review_note && (
                  <div style={{ marginTop: 6, fontSize: 12.5, color: 'var(--text-secondary)' }}>
                    <strong>Officer Review Note:</strong> {txn.review_note}
                  </div>
                )}
              </div>

              <div>
                <h4 style={{ margin: '0 0 10px', fontSize: 13, color: 'var(--text-secondary)' }}>
                  Double-Entry Journal Postings ({entries.length} entries)
                </h4>
                {entries.length === 0 ? (
                  <div className="alert alert-warn" style={{ marginBottom: 0 }}>
                    No journal entries posted yet (transaction is {txn.status.replace('_', ' ')}).
                  </div>
                ) : (
                  <div className="table-wrap" style={{ border: '1px solid var(--border)', borderRadius: 10 }}>
                    <table>
                      <thead>
                        <tr>
                          <th>Account</th>
                          <th>Type</th>
                          <th>Amount</th>
                          <th>Balance After</th>
                        </tr>
                      </thead>
                      <tbody>
                        {entries.map((entry) => (
                          <tr key={entry.id}>
                            <td>
                              <div style={{ fontWeight: 600 }}>{entry.account_name}</div>
                              <div className="mono" style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                                {formatAccountNumber(entry.account_number)} ({entry.currency || 'INR'})
                              </div>
                            </td>
                            <td>
                              <span className={`badge ${entry.entry_type === 'credit' ? 'badge-green' : 'badge-amber'}`}>
                                {entry.entry_type.toUpperCase()}
                              </span>
                            </td>
                            <td className="mono" style={{ fontWeight: 600 }}>
                              {formatCurrency(entry.amount_cents, entry.currency || 'INR', numberSystem)}
                            </td>
                            <td className="mono">{formatCurrency(entry.balance_after_cents, entry.currency || 'INR', numberSystem)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
