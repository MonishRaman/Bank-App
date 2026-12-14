import React, { useState } from 'react';
import { Bot, X, Send } from 'lucide-react';
import { apiFetch } from '../api';

const QUICK_PROMPTS = [
  'What is my net worth & balances?',
  'Analyze my spending & income',
  'Check my loan eligibility & credit score',
  'What are Meridian FD interest rates?'
];

export default function AiAssistantDrawer() {
  const [open, setOpen] = useState(false);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [messages, setMessages] = useState([
    {
      role: 'assistant',
      text: 'Hello! I am the Meridian Banking Assistant. Ask me about your balances, spending patterns, FD rates, or loan eligibility.'
    }
  ]);

  async function ask(text) {
    const q = (text ?? input).trim();
    if (!q || busy) return;
    setMessages((m) => [...m, { role: 'user', text: q }]);
    if (!text) setInput('');
    setBusy(true);
    try {
      const res = await apiFetch('/api/products/assistant', {
        method: 'POST',
        body: JSON.stringify({ question: q })
      });
      setMessages((m) => [...m, { role: 'assistant', text: res.answer }]);
    } catch (err) {
      setMessages((m) => [...m, { role: 'assistant', text: err.message }]);
    } finally {
      setBusy(false);
    }
  }

  if (!open) {
    return (
      <button
        onClick={() => setOpen(true)}
        className="btn btn-primary no-print"
        style={{
          position: 'fixed',
          right: 22,
          bottom: 22,
          borderRadius: 999,
          padding: '12px 18px',
          boxShadow: '0 10px 25px rgba(29, 78, 216, 0.35)',
          zIndex: 90
        }}
      >
        <Bot size={18} /> Meridian AI Assistant
      </button>
    );
  }

  return (
    <div
      className="panel no-print"
      style={{
        position: 'fixed',
        right: 22,
        bottom: 22,
        width: 370,
        maxWidth: 'calc(100vw - 32px)',
        zIndex: 95,
        boxShadow: '0 18px 40px rgba(15, 23, 42, 0.25)',
        marginBottom: 0
      }}
    >
      <div className="panel-header" style={{ background: '#0f172a', color: '#fff' }}>
        <h4 className="panel-title" style={{ color: '#fff', fontSize: 14 }}>
          <Bot size={16} color="#60a5fa" /> Meridian AI Banking Assistant
        </h4>
        <button className="btn btn-ghost btn-sm" style={{ color: '#cbd5e1' }} onClick={() => setOpen(false)}>
          <X size={16} />
        </button>
      </div>
      <div className="panel-body" style={{ padding: 12 }}>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 10 }}>
          {QUICK_PROMPTS.map((p) => (
            <button key={p} className="btn btn-outline btn-sm" style={{ fontSize: 11, padding: '4px 8px' }} onClick={() => ask(p)}>
              {p}
            </button>
          ))}
        </div>
        <div style={{ maxHeight: 260, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 8, marginBottom: 10 }}>
          {messages.map((m, i) => (
            <div
              key={i}
              style={{
                alignSelf: m.role === 'user' ? 'flex-end' : 'flex-start',
                background: m.role === 'user' ? '#1d4ed8' : 'var(--surface-muted)',
                color: m.role === 'user' ? '#fff' : 'var(--text)',
                padding: '8px 11px',
                borderRadius: 10,
                fontSize: 12.5,
                whiteSpace: 'pre-line',
                maxWidth: '88%'
              }}
            >
              {m.text}
            </div>
          ))}
        </div>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            ask();
          }}
          style={{ display: 'flex', gap: 6 }}
        >
          <input className="input" value={input} onChange={(e) => setInput(e.target.value)} placeholder="Ask about balances, loans, spending..." />
          <button className="btn btn-primary btn-sm" disabled={busy}>
            <Send size={14} />
          </button>
        </form>
      </div>
    </div>
  );
}
