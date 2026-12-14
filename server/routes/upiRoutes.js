import express from 'express';
import { store } from '../store.js';
import {
  setupUpiProfile,
  resolveUpiOrMobileRecipient,
  executeUpiPayment,
  safeStore,
  claimIdempotencyKey,
  notifyUser
} from '../services/ecosystemEngine.js';
import { formatMoney } from '../../shared/currencies.js';

export function createUpiRouter({ authenticate }) {
  const router = express.Router();

  router.get('/me', authenticate, async (req, res) => {
    try {
      const profile = await safeStore(() => store.findOne('upi_profiles', { user_id: req.user.id }), null);
      const accounts = await store.findMany('accounts', { user_id: req.user.id, is_internal_gl: 0 });
      const linkedAccount = profile ? accounts.find((a) => a.id === profile.linked_account_id) || null : null;

      const allCollects = await safeStore(
        () => store.findMany('upi_collect_requests', {}, { orderBy: 'created_at', ascending: false, limit: 100 }),
        []
      );
      const incomingCollects = allCollects.filter(
        (c) => c.payer_user_id === req.user.id || (profile && c.payer_upi_id === profile.upi_id)
      );
      const outgoingCollects = allCollects.filter((c) => c.requester_user_id === req.user.id);

      const myAccIds = new Set(accounts.map((a) => a.id));
      const allTxns = await store.findMany('transactions', { rail: 'UPI' }, { orderBy: 'created_at', ascending: false, limit: 100 });
      const upiTransactions = allTxns.filter((t) => myAccIds.has(t.from_account_id) || myAccIds.has(t.to_account_id)).slice(0, 40);

      res.json({
        profile: profile
          ? {
              id: profile.id,
              upi_id: profile.upi_id,
              linked_account_id: profile.linked_account_id,
              has_pin: Boolean(profile.upi_pin_hash),
              status: profile.status,
              created_at: profile.created_at
            }
          : null,
        linkedAccount,
        accounts,
        incomingCollects,
        outgoingCollects,
        upiTransactions
      });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  router.post('/profile', authenticate, async (req, res) => {
    try {
      const { upiId, linkedAccountId, upiPin } = req.body || {};
      const profile = await setupUpiProfile({
        user: req.user,
        upiId,
        linkedAccountId,
        upiPin
      });
      res.json({
        profile: {
          id: profile.id,
          upi_id: profile.upi_id,
          linked_account_id: profile.linked_account_id,
          has_pin: Boolean(profile.upi_pin_hash),
          status: profile.status
        }
      });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  router.get('/resolve', authenticate, async (req, res) => {
    try {
      const resolved = await resolveUpiOrMobileRecipient(req.query.identifier);
      res.json({
        recipient: {
          name: resolved.merchant ? resolved.merchant.business_name : resolved.user.full_name,
          upiId: resolved.upiId,
          accountNumber: resolved.account.account_number,
          currency: resolved.account.currency,
          isMerchant: Boolean(resolved.merchant)
        }
      });
    } catch (err) {
      res.status(404).json({ error: err.message });
    }
  });

  router.post('/pay', authenticate, async (req, res) => {
    let releaseKey = null;
    try {
      const idem = req.headers['x-idempotency-key'];
      if (idem) releaseKey = claimIdempotencyKey(`upi-pay:${req.user.id}:${idem}`);

      const { recipientIdentifier, amountCents, note, upiPin } = req.body || {};
      const result = await executeUpiPayment({
        actorUser: req.user,
        recipientIdentifier,
        amountCents: Math.round(Number(amountCents)),
        note,
        upiPin
      });
      res.status(201).json(result);
    } catch (err) {
      releaseKey?.();
      res.status(400).json({ error: err.message });
    }
  });

  router.post('/collect', authenticate, async (req, res) => {
    try {
      const profile = await store.findOne('upi_profiles', { user_id: req.user.id });
      if (!profile) return res.status(400).json({ error: 'Create your UPI ID first' });

      const { payerIdentifier, amountCents, note = '' } = req.body || {};
      const amt = Math.round(Number(amountCents));
      if (!Number.isInteger(amt) || amt <= 0) return res.status(400).json({ error: 'Positive amount required' });

      const target = await resolveUpiOrMobileRecipient(payerIdentifier);
      if (target.user.id === req.user.id) return res.status(400).json({ error: 'Cannot send collect request to yourself' });

      const now = new Date().toISOString();
      const collect = await store.insert('upi_collect_requests', {
        requester_user_id: req.user.id,
        requester_upi_id: profile.upi_id,
        payer_upi_id: target.upiId,
        payer_user_id: target.user.id,
        account_id: profile.linked_account_id,
        amount_cents: amt,
        note: note.trim() || 'UPI Collect Request',
        status: 'pending',
        created_at: now,
        updated_at: now
      });

      await notifyUser(store, {
        userId: target.user.id,
        title: 'New UPI Collect Request',
        message: `${profile.upi_id} requested ${formatMoney(amt, 'INR')}`,
        severity: 'info'
      });

      res.status(201).json({ collect });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  router.post('/collect/:id/respond', authenticate, async (req, res) => {
    try {
      const { decision, upiPin } = req.body || {};
      if (!['pay', 'decline'].includes(decision)) return res.status(400).json({ error: 'Decision must be pay or decline' });

      const collect = await store.findOne('upi_collect_requests', { id: Number(req.params.id) });
      if (!collect) return res.status(404).json({ error: 'Collect request not found' });
      if (collect.payer_user_id !== req.user.id) return res.status(403).json({ error: 'Forbidden' });
      if (collect.status !== 'pending') return res.status(400).json({ error: `Request is already ${collect.status}` });

      const now = new Date().toISOString();
      if (decision === 'decline') {
        await store.update('upi_collect_requests', { id: collect.id }, { status: 'declined', updated_at: now });
        return res.json({ collect: await store.findOne('upi_collect_requests', { id: collect.id }) });
      }

      const result = await executeUpiPayment({
        actorUser: req.user,
        recipientIdentifier: collect.requester_upi_id,
        amountCents: Number(collect.amount_cents),
        note: collect.note || `UPI Collect #${collect.id}`,
        upiPin
      });

      await store.update('upi_collect_requests', { id: collect.id }, {
        status: 'paid',
        transaction_id: result.transaction.id,
        updated_at: now
      });

      res.json({ collect: await store.findOne('upi_collect_requests', { id: collect.id }), transaction: result.transaction });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  return router;
}
