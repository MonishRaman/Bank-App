import React, { useEffect, useState } from 'react';
import { LifeBuoy, Send, RotateCcw } from 'lucide-react';
import { apiFetch, formatDateTime } from '../api';

export default function SupportDeskPortal({ user }) {
  const [tickets, setTickets] = useState([]);
  const [selected, setSelected] = useState(null);
  const [replyText, setReplyText] = useState('');
  const [isInternal, setIsInternal] = useState(false);
  const [loading, setLoading] = useState(true);
  const [banner, setBanner] = useState({ type: '', text: '' });

  const isReadOnly = user.role === 'auditor';
  const canRefund = ['bank_officer', 'branch_manager', 'admin'].includes(user.role);

  async function loadTickets() {
    try {
      const res = await apiFetch('/api/support/tickets');
      setTickets(res.tickets || []);
    } catch (err) {
      setBanner({ type: 'error', text: err.message });
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadTickets();
  }, []);

  async function openTicket(id) {
    const res = await apiFetch(`/api/support/tickets/${id}`);
    setSelected(res);
  }

  async function updateStatus(status, refundDisputedTxn = false) {
    if (!selected) return;
    setBanner({ type: '', text: '' });
    try {
      await apiFetch(`/api/support/tickets/${selected.ticket.id}/status`, {
        method: 'POST',
        body: JSON.stringify({ status, resolutionNote: replyText || `Updated to ${status}`, refundDisputedTxn })
      });
      setBanner({ type: 'success', text: `Ticket ${selected.ticket.ticket_number} updated to ${status}.` });
      await loadTickets();
      await openTicket(selected.ticket.id);
    } catch (err) {
      setBanner({ type: 'error', text: err.message });
    }
  }

  if (loading) return <div style={{ color: 'var(--text-muted)' }}>Loading Support & Disputes Desk...</div>;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {banner.text && (
        <div className={`alert ${banner.type === 'error' ? 'alert-error' : 'alert-success'}`}>
          <span style={{ flex: 1 }}>{banner.text}</span>
          <button className="btn btn-ghost btn-sm" onClick={() => setBanner({ type: '', text: '' })}>Dismiss</button>
        </div>
      )}

      <div className="even-col">
        <div className="panel" style={{ marginBottom: 0 }}>
          <div className="panel-header">
            <h3 className="panel-title">
              <LifeBuoy size={18} color="#1d4ed8" /> Customer Tickets & Disputes ({tickets.length})
            </h3>
          </div>
          <div className="panel-body">
            {tickets.length === 0 ? (
              <p style={{ color: 'var(--text-muted)' }}>No support tickets or disputes filed.</p>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                {tickets.map((t) => (
                  <div
                    key={t.id}
                    onClick={() => openTicket(t.id)}
                    style={{
                      padding: 12,
                      borderRadius: 10,
                      border: selected?.ticket?.id === t.id ? '2px solid var(--primary)' : '1px solid var(--border)',
                      cursor: 'pointer'
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4 }}>
                      <strong className="mono">{t.ticket_number}</strong>
                      <span className={`badge ${t.status === 'resolved' || t.status === 'closed' ? 'badge-green' : 'badge-amber'}`}>{t.status}</span>
                    </div>
                    <div style={{ fontWeight: 600, fontSize: 13.5 }}>{t.subject}</div>
                    <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                      {t.customer_name} ({t.customer_email}) • {t.category} • {formatDateTime(t.created_at)}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        <div className="panel" style={{ marginBottom: 0 }}>
          <div className="panel-header">
            <h3 className="panel-title">Ticket Workspace</h3>
          </div>
          <div className="panel-body">
            {!selected ? (
              <p style={{ color: 'var(--text-muted)' }}>Select a ticket on the left to view conversation, add internal notes, or resolve.</p>
            ) : (
              <>
                <div style={{ marginBottom: 12 }}>
                  <div style={{ fontWeight: 700, fontSize: 16 }}>{selected.ticket.subject}</div>
                  <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                    {selected.ticket.ticket_number} • Category: {selected.ticket.category} • Priority: {selected.ticket.priority}
                  </div>
                </div>

                <div style={{ display: 'flex', flexDirection: 'column', gap: 8, maxHeight: 260, overflowY: 'auto', marginBottom: 14 }}>
                  {selected.messages.map((m) => (
                    <div
                      key={m.id}
                      style={{
                        padding: 10,
                        borderRadius: 8,
                        background: m.is_internal ? '#fef3c7' : 'var(--surface-muted)',
                        fontSize: 13
                      }}
                    >
                      <div style={{ fontSize: 11, color: 'var(--text-muted)', marginBottom: 2 }}>
                        {m.sender_role} {m.is_internal ? '(Internal Note)' : ''} • {formatDateTime(m.created_at)}
                      </div>
                      <div>{m.message}</div>
                    </div>
                  ))}
                </div>

                {!isReadOnly && (
                  <>
                    <form
                      onSubmit={async (e) => {
                        e.preventDefault();
                        if (!replyText.trim()) return;
                        await apiFetch(`/api/support/tickets/${selected.ticket.id}/messages`, {
                          method: 'POST',
                          body: JSON.stringify({ message: replyText, isInternal })
                        });
                        setReplyText('');
                        await openTicket(selected.ticket.id);
                      }}
                      style={{ marginBottom: 12 }}
                    >
                      <textarea className="input" rows={2} value={replyText} onChange={(e) => setReplyText(e.target.value)} placeholder="Type customer response or internal note..." />
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 8 }}>
                        <label style={{ fontSize: 12.5, display: 'flex', alignItems: 'center', gap: 6 }}>
                          <input type="checkbox" checked={isInternal} onChange={(e) => setIsInternal(e.target.checked)} />
                          Internal staff note only
                        </label>
                        <button className="btn btn-primary btn-sm">
                          <Send size={13} /> Post Message
                        </button>
                      </div>
                    </form>

                    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                      <button className="btn btn-outline btn-sm" onClick={() => updateStatus('in_progress')}>Mark In Progress</button>
                      <button className="btn btn-emerald btn-sm" onClick={() => updateStatus('resolved')}>Resolve</button>
                      <button className="btn btn-outline btn-sm" onClick={() => updateStatus('closed')}>Close</button>
                      {canRefund && selected.ticket.related_txn_id && (
                        <button className="btn btn-danger btn-sm" onClick={() => updateStatus('resolved', true)}>
                          <RotateCcw size={13} /> Refund Linked Txn & Resolve
                        </button>
                      )}
                    </div>
                  </>
                )}
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
