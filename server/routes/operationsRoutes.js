import crypto from 'node:crypto';
import express from 'express';
import { store, withTransaction } from '../store.js';
import { hashPassword, writeAuditLog } from '../db.js';
import { getFxRatesMap, verifyAccountingIntegrity, reverseCompletedTransaction } from '../bankingEngine.js';
import {
  registerSseClient,
  safeStore,
  notifyUser,
  getOrCreateUserSecurity,
  reviewLoanApplication
} from '../services/ecosystemEngine.js';
import { convertMinor } from '../../shared/currencies.js';

export function createOperationsRouter({ authenticate, requireRole, sanitizeUser }) {
  const router = express.Router();

  // Real-time SSE notifications stream (also supports token query param for EventSource)
  router.get('/events/stream', async (req, res) => {
    try {
      const authHeader = req.headers.authorization || '';
      const token = (authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : null) || req.query.token;
      if (!token) return res.status(401).end();
      const session = await store.findOne('sessions', { token });
      if (!session || new Date(session.expires_at) < new Date()) return res.status(401).end();

      res.setHeader('Content-Type', 'text/event-stream');
      res.setHeader('Cache-Control', 'no-cache');
      res.setHeader('Connection', 'keep-alive');
      res.flushHeaders?.();
      res.write(`event: connected\ndata: ${JSON.stringify({ ok: true })}\n\n`);

      const unregister = registerSseClient(session.user_id, res);
      const timer = setInterval(() => {
        try {
          res.write(': ping\n\n');
        } catch {
          clearInterval(timer);
        }
      }, 20000);

      req.on('close', () => {
        clearInterval(timer);
        unregister();
      });
    } catch {
      res.status(500).end();
    }
  });

  // Notifications
  router.get('/notifications', authenticate, async (req, res) => {
    const items = await safeStore(
      () => store.findMany('notifications', { user_id: req.user.id }, { orderBy: 'id', ascending: false, limit: 30 }),
      []
    );
    const unreadCount = items.filter((n) => !n.is_read).length;
    res.json({ notifications: items, unreadCount });
  });

  router.post('/notifications/read-all', authenticate, async (req, res) => {
    await safeStore(() => store.update('notifications', { user_id: req.user.id }, { is_read: 1 }));
    res.json({ ok: true });
  });

  // Card Controls & Security
  router.get('/cards/:cardId/controls', authenticate, async (req, res) => {
    const card = await store.findOne('cards', { id: Number(req.params.cardId) });
    if (!card) return res.status(404).json({ error: 'Card not found' });
    if (req.user.role === 'customer' && card.user_id !== req.user.id) return res.status(403).json({ error: 'Forbidden' });
    const controls = await safeStore(() => store.findOne('card_controls', { card_id: card.id }), null);
    res.json({
      controls: controls || {
        card_id: card.id,
        allow_online: 1,
        allow_international: 0,
        allow_contactless: 1,
        atm_limit_cents: 5000000,
        blocked_mcc_categories: ''
      }
    });
  });

  router.put('/cards/:cardId/controls', authenticate, async (req, res) => {
    try {
      const card = await store.findOne('cards', { id: Number(req.params.cardId) });
      if (!card) return res.status(404).json({ error: 'Card not found' });
      if (req.user.role === 'customer' && card.user_id !== req.user.id) return res.status(403).json({ error: 'Forbidden' });

      const { allowOnline = true, allowInternational = false, allowContactless = true, atmLimitCents = 5000000, blockedMccCategories = '' } = req.body || {};
      const payload = {
        allow_online: allowOnline ? 1 : 0,
        allow_international: allowInternational ? 1 : 0,
        allow_contactless: allowContactless ? 1 : 0,
        atm_limit_cents: Math.max(100000, Math.round(Number(atmLimitCents) || 5000000)),
        blocked_mcc_categories: String(blockedMccCategories || ''),
        updated_at: new Date().toISOString()
      };

      const existing = await store.findOne('card_controls', { card_id: card.id });
      if (existing) await store.update('card_controls', { card_id: card.id }, payload);
      else await store.insert('card_controls', { card_id: card.id, ...payload });

      res.json({ controls: await store.findOne('card_controls', { card_id: card.id }) });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  router.get('/security/overview', authenticate, async (req, res) => {
    const sec = await getOrCreateUserSecurity(store, req.user.id);
    const devices = await safeStore(
      () => store.findMany('trusted_devices', { user_id: req.user.id }, { orderBy: 'id', ascending: false }),
      []
    );
    const sessions = await store.findMany('sessions', { user_id: req.user.id }, { orderBy: 'created_at', ascending: false });
    res.json({
      hasTxnPin: Boolean(sec.txn_pin_hash),
      mfaEnabled: Boolean(sec.mfa_enabled),
      creditScore: sec.credit_score || 765,
      devices,
      activeSessionsCount: sessions.length
    });
  });

  router.post('/security/txn-pin', authenticate, async (req, res) => {
    const pin = String(req.body?.pin || '');
    if (!/^\d{4,6}$/.test(pin)) return res.status(400).json({ error: 'Transaction PIN must be 4 to 6 digits' });
    await getOrCreateUserSecurity(store, req.user.id);
    await store.update('user_security', { user_id: req.user.id }, {
      txn_pin_hash: hashPassword(pin),
      failed_pin_attempts: 0,
      locked_until: null,
      updated_at: new Date().toISOString()
    });
    res.json({ ok: true });
  });

  router.post('/security/mfa', authenticate, async (req, res) => {
    await getOrCreateUserSecurity(store, req.user.id);
    await store.update('user_security', { user_id: req.user.id }, {
      mfa_enabled: req.body?.enabled ? 1 : 0,
      updated_at: new Date().toISOString()
    });
    res.json({ ok: true });
  });

  router.post('/security/devices/:id/revoke', authenticate, async (req, res) => {
    await safeStore(() => store.delete('trusted_devices', { id: Number(req.params.id), user_id: req.user.id }));
    res.json({ ok: true });
  });

  // Customer Support & Disputes
  router.get('/support/tickets', authenticate, async (req, res) => {
    const isStaff = req.user.role !== 'customer';
    const tickets = await safeStore(
      () =>
        store.findMany(
          'support_tickets',
          isStaff ? {} : { user_id: req.user.id },
          { orderBy: 'id', ascending: false, limit: 100 }
        ),
      []
    );
    const users = await store.findMany('users', {});
    const userMap = new Map(users.map((u) => [u.id, sanitizeUser(u)]));
    res.json({
      tickets: tickets.map((t) => ({
        ...t,
        customer_name: userMap.get(t.user_id)?.full_name || 'Customer',
        customer_email: userMap.get(t.user_id)?.email || '',
        assignee_name: t.assigned_to_user_id ? userMap.get(t.assigned_to_user_id)?.full_name : null
      }))
    });
  });

  router.post('/support/tickets', authenticate, async (req, res) => {
    try {
      const { category = 'general', subject, description, relatedTxnId = null, priority = 'medium' } = req.body || {};
      if (!subject?.trim() || !description?.trim()) return res.status(400).json({ error: 'Subject and description required' });
      const now = new Date().toISOString();
      const ticket = await store.insert('support_tickets', {
        ticket_number: `TKT-${Date.now().toString().slice(-5)}-${crypto.randomInt(100, 999)}`,
        user_id: req.user.id,
        category,
        related_txn_id: relatedTxnId ? Number(relatedTxnId) : null,
        subject: subject.trim(),
        description: description.trim(),
        priority,
        status: 'open',
        created_at: now,
        updated_at: now
      });
      await store.insert('ticket_messages', {
        ticket_id: ticket.id,
        sender_user_id: req.user.id,
        sender_role: req.user.role,
        is_internal: 0,
        message: description.trim(),
        created_at: now
      });
      res.status(201).json({ ticket });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  router.get('/support/tickets/:id', authenticate, async (req, res) => {
    const ticket = await store.findOne('support_tickets', { id: Number(req.params.id) });
    if (!ticket) return res.status(404).json({ error: 'Ticket not found' });
    if (req.user.role === 'customer' && ticket.user_id !== req.user.id) return res.status(403).json({ error: 'Forbidden' });
    const rawMsgs = await store.findMany('ticket_messages', { ticket_id: ticket.id }, { orderBy: 'id', ascending: true });
    const messages = req.user.role === 'customer' ? rawMsgs.filter((m) => !m.is_internal) : rawMsgs;
    res.json({ ticket, messages });
  });

  router.post('/support/tickets/:id/messages', authenticate, async (req, res) => {
    try {
      const ticket = await store.findOne('support_tickets', { id: Number(req.params.id) });
      if (!ticket) return res.status(404).json({ error: 'Ticket not found' });
      if (req.user.role === 'customer' && ticket.user_id !== req.user.id) return res.status(403).json({ error: 'Forbidden' });

      const message = String(req.body?.message || '').trim();
      if (!message) return res.status(400).json({ error: 'Message required' });
      const isInternal = req.user.role !== 'customer' && Boolean(req.body?.isInternal);
      const now = new Date().toISOString();

      const msg = await store.insert('ticket_messages', {
        ticket_id: ticket.id,
        sender_user_id: req.user.id,
        sender_role: req.user.role,
        is_internal: isInternal ? 1 : 0,
        message,
        created_at: now
      });
      await store.update('support_tickets', { id: ticket.id }, { updated_at: now });

      if (!isInternal && req.user.role !== 'customer') {
        await notifyUser(store, {
          userId: ticket.user_id,
          title: `Support Update (${ticket.ticket_number})`,
          message,
          severity: 'info'
        });
      }

      res.status(201).json({ message: msg });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  router.post('/support/tickets/:id/status', authenticate, requireRole('support_agent', 'bank_officer', 'branch_manager', 'admin'), async (req, res) => {
    try {
      const ticket = await store.findOne('support_tickets', { id: Number(req.params.id) });
      if (!ticket) return res.status(404).json({ error: 'Ticket not found' });
      const { status, resolutionNote = '', refundDisputedTxn = false } = req.body || {};
      if (!['open', 'assigned', 'in_progress', 'resolved', 'closed'].includes(status)) {
        return res.status(400).json({ error: 'Invalid ticket status' });
      }

      if (refundDisputedTxn && ticket.related_txn_id && ['bank_officer', 'admin', 'branch_manager'].includes(req.user.role)) {
        await reverseCompletedTransaction({
          actorUser: req.user,
          transactionId: ticket.related_txn_id,
          reason: `Dispute refund via ${ticket.ticket_number}: ${resolutionNote || 'Approved'}`
        });
      }

      await store.update('support_tickets', { id: ticket.id }, {
        status,
        assigned_to_user_id: req.user.id,
        resolution_note: resolutionNote || ticket.resolution_note,
        updated_at: new Date().toISOString()
      });

      await notifyUser(store, {
        userId: ticket.user_id,
        title: `Ticket ${ticket.ticket_number} → ${status.replace('_', ' ')}`,
        message: resolutionNote || `Support ticket marked ${status}.`,
        severity: status === 'resolved' ? 'success' : 'info'
      });

      res.json({ ticket: await store.findOne('support_tickets', { id: ticket.id }) });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  // Fraud & Risk Portal
  router.get('/risk/overview', authenticate, requireRole('fraud_analyst', 'bank_officer', 'branch_manager', 'compliance_officer', 'admin', 'auditor'), async (req, res) => {
    const alerts = await safeStore(() => store.findMany('fraud_alerts', {}, { orderBy: 'id', ascending: false, limit: 100 }), []);
    const users = await store.findMany('users', { role: 'customer' });
    const userMap = new Map(users.map((u) => [u.id, sanitizeUser(u)]));

    const distribution = { low: 0, medium: 0, high: 0, critical: 0 };
    for (const a of alerts) {
      if (a.risk_score >= 81) distribution.critical++;
      else if (a.risk_score >= 61) distribution.high++;
      else if (a.risk_score >= 31) distribution.medium++;
      else distribution.low++;
    }

    res.json({
      alerts: alerts.map((a) => ({
        ...a,
        customer_name: userMap.get(a.user_id)?.full_name || 'Customer',
        customer_email: userMap.get(a.user_id)?.email || '',
        customer_status: userMap.get(a.user_id)?.status || 'active'
      })),
      distribution,
      openCount: alerts.filter((a) => a.status === 'open' || a.status === 'investigating').length
    });
  });

  router.post('/risk/alerts/:id/update', authenticate, requireRole('fraud_analyst', 'bank_officer', 'branch_manager', 'admin'), async (req, res) => {
    try {
      const alert = await store.findOne('fraud_alerts', { id: Number(req.params.id) });
      if (!alert) return res.status(404).json({ error: 'Alert not found' });

      const { status, resolutionNote = '', freezeCustomerAccounts = false } = req.body || {};
      if (!['open', 'investigating', 'resolved', 'escalated'].includes(status)) {
        return res.status(400).json({ error: 'Invalid alert status' });
      }

      await withTransaction(async (tx) => {
        await tx.update('fraud_alerts', { id: alert.id }, {
          status,
          assigned_to_user_id: req.user.id,
          resolution_note: resolutionNote,
          updated_at: new Date().toISOString()
        });
        if (freezeCustomerAccounts) {
          const accs = await tx.findMany('accounts', { user_id: alert.user_id, is_internal_gl: 0 });
          for (const a of accs) {
            if (a.status === 'active') await tx.update('accounts', { id: a.id }, { status: 'frozen' });
          }
          await notifyUser(tx, {
            userId: alert.user_id,
            title: 'Security Freeze Applied',
            message: 'Accounts temporarily frozen by Fraud & Risk Desk pending review.',
            severity: 'alert'
          });
        }
        await writeAuditLog(tx, {
          actorUserId: req.user.id,
          actorEmail: req.user.email,
          actorRole: req.user.role,
          action: 'FRAUD_ALERT_UPDATED',
          targetType: 'fraud_alert',
          targetId: String(alert.id),
          details: `Marked ${status}${freezeCustomerAccounts ? ' + froze customer accounts' : ''}`
        });
      });

      res.json({ alert: await store.findOne('fraud_alerts', { id: alert.id }) });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  // Compliance & AML Portal
  router.get('/compliance/overview', authenticate, requireRole('compliance_officer', 'bank_officer', 'branch_manager', 'admin', 'auditor'), async (req, res) => {
    const cases = await safeStore(() => store.findMany('compliance_cases', {}, { orderBy: 'id', ascending: false, limit: 100 }), []);
    const customers = (await store.findMany('users', { role: 'customer' })).map(sanitizeUser);
    const userMap = new Map(customers.map((u) => [u.id, u]));

    res.json({
      cases: cases.map((c) => ({
        ...c,
        customer_name: userMap.get(c.user_id)?.full_name || 'Customer',
        customer_email: userMap.get(c.user_id)?.email || '',
        kyc_status: userMap.get(c.user_id)?.kyc_status || 'standard'
      })),
      customers
    });
  });

  router.post('/compliance/screen', authenticate, requireRole('compliance_officer', 'bank_officer', 'branch_manager', 'admin'), async (req, res) => {
    try {
      const userId = Number(req.body?.userId);
      const customer = await store.findOne('users', { id: userId, role: 'customer' });
      if (!customer) return res.status(404).json({ error: 'Customer not found' });

      const panValid = /^[A-Z]{5}\d{4}[A-Z]$/.test(String(customer.pan_number || '').trim().toUpperCase());
      const aadhaarValid = String(customer.national_id || '').trim().length >= 4;
      const pepMatch = customer.full_name.toLowerCase().includes('minister') ? 1 : 0;
      const sanctionsMatch = 0;
      const riskRating = pepMatch ? 'high' : panValid && aadhaarValid ? 'low' : 'medium';

      const now = new Date().toISOString();
      const created = await store.insert('compliance_cases', {
        user_id: customer.id,
        case_type: 'aml_kyc_screening',
        risk_rating: riskRating,
        pan_verified: panValid ? 1 : 0,
        aadhaar_verified: aadhaarValid ? 1 : 0,
        pep_match: pepMatch,
        sanctions_match: sanctionsMatch,
        notes: `Simulated RBI KYC/AML screen: PAN=${panValid ? 'Valid' : 'Missing/Invalid'}, Aadhaar=${aadhaarValid ? 'Present' : 'Missing'}, Watchlist=Clear`,
        status: riskRating === 'low' ? 'cleared' : 'under_review',
        assigned_to_user_id: req.user.id,
        created_at: now,
        updated_at: now
      });

      await writeAuditLog(store, {
        actorUserId: req.user.id,
        actorEmail: req.user.email,
        actorRole: req.user.role,
        action: 'COMPLIANCE_SCREENING_RUN',
        targetType: 'user',
        targetId: customer.email,
        details: `Risk=${riskRating}, PAN=${panValid}, Aadhaar=${aadhaarValid}`
      });

      res.status(201).json({ complianceCase: created });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  router.post('/compliance/cases/:id/update', authenticate, requireRole('compliance_officer', 'bank_officer', 'admin'), async (req, res) => {
    const c = await store.findOne('compliance_cases', { id: Number(req.params.id) });
    if (!c) return res.status(404).json({ error: 'Compliance case not found' });
    const { status, notes } = req.body || {};
    await store.update('compliance_cases', { id: c.id }, {
      status: status || c.status,
      notes: notes ?? c.notes,
      assigned_to_user_id: req.user.id,
      updated_at: new Date().toISOString()
    });
    res.json({ complianceCase: await store.findOne('compliance_cases', { id: c.id }) });
  });

  // Treasury & Branch Operations Portal
  router.get('/treasury/overview', authenticate, requireRole('treasury_officer', 'branch_manager', 'bank_officer', 'admin', 'auditor'), async (req, res) => {
    const integrity = await verifyAccountingIntegrity();
    const { map: ratesToInr } = await getFxRatesMap(store);
    const branches = await store.findMany('branches', {}, { orderBy: 'code', ascending: true });
    const accounts = await store.findMany('accounts', { is_internal_gl: 0 });
    const glAccounts = await store.findMany('accounts', { is_internal_gl: 1 });
    const loans = await safeStore(() => store.findMany('loans', {}, { orderBy: 'id', ascending: false }), []);
    const fds = await safeStore(() => store.findMany('fixed_deposits', {}, { orderBy: 'id', ascending: false }), []);
    const atms = await safeStore(() => store.findMany('atms', {}, { orderBy: 'id', ascending: true }), []);

    const users = await store.findMany('users', { role: 'customer' });
    const userMap = new Map(users.map((u) => [u.id, u.full_name]));

    const fxExposure = {};
    for (const a of accounts) {
      if (a.currency === 'INR') continue;
      const inr = convertMinor(Number(a.balance_cents || 0), a.currency, 'INR', ratesToInr);
      fxExposure[a.currency] = (fxExposure[a.currency] || 0) + inr;
    }

    const totalLoanBookInr = loans
      .filter((l) => l.status === 'active')
      .reduce((s, l) => s + Number(l.outstanding_cents || 0), 0);
    const totalFdBookInr = fds
      .filter((f) => f.status === 'active')
      .reduce((s, f) => s + convertMinor(Number(f.principal_cents || 0), f.currency, 'INR', ratesToInr), 0);

    const branchStats = branches.map((b) => {
      const bAccs = accounts.filter((a) => a.branch_id === b.id);
      const depInr = bAccs.reduce((s, a) => s + convertMinor(Number(a.balance_cents || 0), a.currency, 'INR', ratesToInr), 0);
      return { ...b, accountCount: bAccs.length, depositsInrCents: depInr };
    });

    res.json({
      integrity,
      glAccounts,
      branchStats,
      atms,
      loans: loans.map((l) => ({ ...l, customer_name: userMap.get(l.user_id) || 'Customer' })),
      totalLoanBookInr,
      totalFdBookInr,
      fxExposure: Object.entries(fxExposure).map(([currency, inrCents]) => ({ currency, inrCents }))
    });
  });

  router.post('/treasury/loans/:id/review', authenticate, requireRole('branch_manager', 'bank_officer', 'treasury_officer', 'admin'), async (req, res) => {
    try {
      const loan = await reviewLoanApplication({
        actorUser: req.user,
        loanId: Number(req.params.id),
        decision: req.body?.decision
      });
      res.json({ loan });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  router.post('/treasury/atms/:id/refill', authenticate, requireRole('branch_manager', 'treasury_officer', 'bank_officer', 'admin'), async (req, res) => {
    const atm = await store.findOne('atms', { id: Number(req.params.id) });
    if (!atm) return res.status(404).json({ error: 'ATM not found' });
    const addCents = Math.round(Number(req.body?.amountCents || 50000000));
    await store.update('atms', { id: atm.id }, {
      cash_available_cents: Number(atm.cash_available_cents) + addCents,
      status: 'online',
      updated_at: new Date().toISOString()
    });
    res.json({ atm: await store.findOne('atms', { id: atm.id }) });
  });

  router.post('/treasury/reconcile', authenticate, requireRole('treasury_officer', 'branch_manager', 'admin'), async (req, res) => {
    const integrity = await verifyAccountingIntegrity();
    await writeAuditLog(store, {
      actorUserId: req.user.id,
      actorEmail: req.user.email,
      actorRole: req.user.role,
      action: 'TREASURY_RECONCILIATION_RUN',
      targetType: 'ledger',
      targetId: 'GLOBAL',
      details: `Balanced=${integrity.balanced}, Entries=${integrity.entryCount}, Discrepancy=${integrity.ledgerDiscrepancyCents}`
    });
    res.json({ integrity, reconciledAt: new Date().toISOString() });
  });

  return router;
}
