import crypto from 'node:crypto';
import express from 'express';
import { store, withTransaction } from '../store.js';
import { generateReferenceId, postDoubleEntry, writeAuditLog } from '../db.js';
import { transferMoney } from '../bankingEngine.js';
import {
  bookFixedDeposit,
  closeFixedDeposit,
  openRecurringDeposit,
  applyForLoan,
  repayLoanEmi,
  payUtilityBill,
  executeAtmWithdrawal,
  getCustomerAnalytics,
  answerBankingAssistant,
  ensureSystemGLAccount,
  getOrCreateUserSecurity,
  safeStore
} from '../services/ecosystemEngine.js';
import { formatMoney } from '../../shared/currencies.js';

export function createProductsRouter({ authenticate }) {
  const router = express.Router();

  router.get('/overview', authenticate, async (req, res) => {
    try {
      const uid = req.user.id;
      const [
        fixedDeposits,
        recurringDeposits,
        loans,
        billPayments,
        scheduledTransfers,
        cheques,
        atms,
        merchants,
        analytics,
        security
      ] = await Promise.all([
        safeStore(() => store.findMany('fixed_deposits', { user_id: uid }, { orderBy: 'id', ascending: false }), []),
        safeStore(() => store.findMany('recurring_deposits', { user_id: uid }, { orderBy: 'id', ascending: false }), []),
        safeStore(() => store.findMany('loans', { user_id: uid }, { orderBy: 'id', ascending: false }), []),
        safeStore(() => store.findMany('bill_payments', { user_id: uid }, { orderBy: 'id', ascending: false, limit: 30 }), []),
        safeStore(() => store.findMany('scheduled_transfers', { user_id: uid }, { orderBy: 'id', ascending: false }), []),
        safeStore(() => store.findMany('cheques', { user_id: uid }, { orderBy: 'id', ascending: false }), []),
        safeStore(() => store.findMany('atms', {}, { orderBy: 'id', ascending: true }), []),
        safeStore(() => store.findMany('merchants', { owner_user_id: uid }, { orderBy: 'id', ascending: false }), []),
        getCustomerAnalytics(uid),
        getOrCreateUserSecurity(store, uid)
      ]);

      res.json({
        fixedDeposits,
        recurringDeposits,
        loans,
        billPayments,
        scheduledTransfers,
        cheques,
        atms,
        merchants,
        analytics,
        creditScore: security.credit_score || 765
      });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // Fixed & Recurring Deposits
  router.post('/fd', authenticate, async (req, res) => {
    try {
      const { fundingAccountId, principalCents, tenureMonths, isSeniorCitizen, autoRenew, maturityAction } = req.body || {};
      const out = await bookFixedDeposit({
        actorUser: req.user,
        fundingAccountId,
        principalCents: Math.round(Number(principalCents)),
        tenureMonths: Number(tenureMonths),
        isSeniorCitizen: Boolean(isSeniorCitizen),
        autoRenew: Boolean(autoRenew),
        maturityAction
      });
      res.status(201).json(out);
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  router.post('/fd/:id/close', authenticate, async (req, res) => {
    try {
      const out = await closeFixedDeposit({ actorUser: req.user, fdId: Number(req.params.id) });
      res.json(out);
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  router.post('/rd', authenticate, async (req, res) => {
    try {
      const { fundingAccountId, monthlyInstallmentCents, tenureMonths } = req.body || {};
      const out = await openRecurringDeposit({
        actorUser: req.user,
        fundingAccountId,
        monthlyInstallmentCents: Math.round(Number(monthlyInstallmentCents)),
        tenureMonths: Number(tenureMonths)
      });
      res.status(201).json(out);
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  router.post('/rd/:id/installment', authenticate, async (req, res) => {
    try {
      const out = await withTransaction(async (tx) => {
        const rd = await tx.findOne('recurring_deposits', { id: Number(req.params.id), user_id: req.user.id });
        if (!rd || rd.status !== 'active') throw new Error('Active RD not found');
        const acc = await tx.findOne('accounts', { id: rd.funding_account_id, is_internal_gl: 0 });
        if (!acc || acc.status !== 'active') throw new Error('Funding account must be active');
        const amt = Number(rd.monthly_installment_cents);
        if (Number(acc.available_cents) < amt) throw new Error('Insufficient balance for RD installment');

        const rdGl = await ensureSystemGLAccount(tx, {
          accountNumber: `GL-RD-${rd.currency}`,
          accountType: 'gl_liability',
          accountName: `Recurring Deposit Liability (${rd.currency})`,
          currency: rd.currency
        });

        const now = new Date();
        const txn = await tx.insert('transactions', {
          reference_id: generateReferenceId('RDI'),
          type: 'rd_installment',
          rail: 'CORE_RD',
          from_account_id: acc.id,
          to_account_id: rdGl.id,
          currency: rd.currency,
          amount_cents: amt,
          target_currency: rd.currency,
          target_amount_cents: amt,
          fx_rate: 1.0,
          fee_cents: 0,
          status: 'completed',
          description: `RD Installment #${Number(rd.installments_paid) + 1} (${rd.rd_number})`,
          initiated_by_user_id: req.user.id,
          created_at: now.toISOString(),
          settled_at: now.toISOString()
        });

        await postDoubleEntry(tx, {
          transactionId: txn.id,
          debitAccountId: acc.id,
          creditAccountId: rdGl.id,
          amountCents: amt,
          createdAt: now.toISOString()
        });

        const nextPaid = Number(rd.installments_paid) + 1;
        const completed = nextPaid >= Number(rd.tenure_months);
        const nextDue = new Date(now);
        nextDue.setMonth(nextDue.getMonth() + 1);

        await tx.update('recurring_deposits', { id: rd.id }, {
          installments_paid: nextPaid,
          total_deposited_cents: Number(rd.total_deposited_cents) + amt,
          next_due_at: nextDue.toISOString(),
          status: completed ? 'matured' : 'active'
        });

        return { rd: await tx.findOne('recurring_deposits', { id: rd.id }), transaction: txn };
      });
      res.json(out);
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  // Loans
  router.post('/loans/apply', authenticate, async (req, res) => {
    try {
      const { accountId, loanType, principalCents, tenureMonths, purpose } = req.body || {};
      const loan = await applyForLoan({
        actorUser: req.user,
        accountId,
        loanType,
        principalCents: Math.round(Number(principalCents)),
        tenureMonths: Number(tenureMonths),
        purpose
      });
      res.status(201).json({ loan });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  router.post('/loans/:id/repay', authenticate, async (req, res) => {
    try {
      const out = await repayLoanEmi({
        actorUser: req.user,
        loanId: Number(req.params.id),
        foreclose: Boolean(req.body?.foreclose)
      });
      res.json(out);
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  // BBPS Utility Bills
  router.post('/bills/pay', authenticate, async (req, res) => {
    try {
      const { accountId, category, billerName, consumerNumber, amountCents, isAutopay } = req.body || {};
      const out = await payUtilityBill({
        actorUser: req.user,
        accountId,
        category,
        billerName,
        consumerNumber,
        amountCents: Math.round(Number(amountCents)),
        isAutopay: Boolean(isAutopay)
      });
      res.status(201).json(out);
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  // Scheduled & Bulk Transfers
  router.post('/scheduled', authenticate, async (req, res) => {
    try {
      const { fromAccountId, toAccountNumber, amountCents, rail = 'NEFT', description = '', frequency = 'monthly', nextRunAt } = req.body || {};
      const amt = Math.round(Number(amountCents));
      if (!Number.isInteger(amt) || amt <= 0) return res.status(400).json({ error: 'Positive amount required' });
      const acc = await store.findOne('accounts', { id: Number(fromAccountId), user_id: req.user.id, is_internal_gl: 0 });
      if (!acc) return res.status(404).json({ error: 'Source account not found' });

      const cleanTarget = String(toAccountNumber || '').replace(/\s+/g, '');
      const toAcc = await store.findOne('accounts', { account_number: cleanTarget, is_internal_gl: 0 });
      if (!toAcc) return res.status(404).json({ error: 'Recipient account number not found' });

      const sched = await store.insert('scheduled_transfers', {
        user_id: req.user.id,
        from_account_id: acc.id,
        to_account_number: cleanTarget,
        amount_cents: amt,
        rail,
        description: description.trim() || `Standing instruction (${frequency})`,
        frequency,
        next_run_at: nextRunAt || new Date(Date.now() + 86400000).toISOString(),
        status: 'active',
        created_at: new Date().toISOString()
      });
      res.status(201).json({ scheduled: sched });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  router.post('/scheduled/:id/execute', authenticate, async (req, res) => {
    try {
      const sched = await store.findOne('scheduled_transfers', { id: Number(req.params.id), user_id: req.user.id });
      if (!sched || sched.status !== 'active') return res.status(404).json({ error: 'Active scheduled transfer not found' });

      const txn = await transferMoney({
        actorUser: req.user,
        fromAccountId: sched.from_account_id,
        toAccountNumber: sched.to_account_number,
        amountCents: Number(sched.amount_cents),
        rail: sched.rail,
        description: sched.description
      });

      const nextDate = new Date();
      if (sched.frequency === 'weekly') nextDate.setDate(nextDate.getDate() + 7);
      else if (sched.frequency === 'monthly') nextDate.setMonth(nextDate.getMonth() + 1);

      await store.update('scheduled_transfers', { id: sched.id }, {
        last_txn_id: txn.id,
        status: sched.frequency === 'once' ? 'executed' : 'active',
        next_run_at: nextDate.toISOString()
      });

      res.json({ transaction: txn });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  router.delete('/scheduled/:id', authenticate, async (req, res) => {
    await store.update('scheduled_transfers', { id: Number(req.params.id), user_id: req.user.id }, { status: 'cancelled' });
    res.json({ ok: true });
  });

  router.post('/bulk-transfer', authenticate, async (req, res) => {
    try {
      const { fromAccountId, rail = 'NEFT', items = [] } = req.body || {};
      if (!Array.isArray(items) || items.length === 0) return res.status(400).json({ error: 'Provide at least one recipient line' });
      const results = [];
      for (const item of items.slice(0, 10)) {
        const txn = await transferMoney({
          actorUser: req.user,
          fromAccountId: Number(fromAccountId),
          toAccountNumber: item.toAccountNumber,
          amountCents: Math.round(Number(item.amountCents)),
          rail,
          description: item.description || 'Bulk payout'
        });
        results.push(txn);
      }
      res.status(201).json({ count: results.length, transactions: results });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  // Cheques
  router.post('/cheques/book', authenticate, async (req, res) => {
    try {
      const acc = await store.findOne('accounts', { id: Number(req.body?.accountId), user_id: req.user.id, is_internal_gl: 0 });
      if (!acc || acc.status !== 'active') return res.status(400).json({ error: 'Active account required for cheque book' });
      const now = new Date().toISOString();
      const issued = [];
      const base = crypto.randomInt(100000, 999000);
      for (let i = 0; i < 5; i++) {
        const c = await store.insert('cheques', {
          user_id: req.user.id,
          account_id: acc.id,
          cheque_number: `CHQ-${base + i}`,
          status: 'issued',
          issued_at: now
        });
        issued.push(c);
      }
      res.status(201).json({ cheques: issued });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  router.post('/cheques/:id/present', authenticate, async (req, res) => {
    try {
      const out = await withTransaction(async (tx) => {
        const chq = await tx.findOne('cheques', { id: Number(req.params.id), user_id: req.user.id });
        if (!chq) throw new Error('Cheque leaf not found');
        if (chq.status !== 'issued') throw new Error(`Cheque is ${chq.status} and cannot be cleared`);

        const amt = Math.round(Number(req.body?.amountCents));
        const payee = String(req.body?.payeeName || '').trim() || 'Bearer';
        if (!Number.isInteger(amt) || amt <= 0) throw new Error('Positive cheque amount required');

        const acc = await tx.findOne('accounts', { id: chq.account_id, is_internal_gl: 0 });
        if (!acc || acc.status !== 'active') throw new Error('Linked account not active');

        if (Number(acc.available_cents) < amt) {
          await tx.update('cheques', { id: chq.id }, { status: 'dishonoured', payee_name: payee, amount_cents: amt });
          throw new Error('Cheque dishonoured due to insufficient funds');
        }

        const chqGl = await ensureSystemGLAccount(tx, {
          accountNumber: `GL-CHQ-${acc.currency}`,
          accountType: 'gl_asset',
          accountName: `CTS Cheque Clearing (${acc.currency})`,
          currency: acc.currency
        });

        const now = new Date().toISOString();
        const txn = await tx.insert('transactions', {
          reference_id: generateReferenceId('CHQ'),
          type: 'cheque_clearing',
          rail: 'CTS_CHEQUE',
          from_account_id: acc.id,
          to_account_id: chqGl.id,
          currency: acc.currency,
          amount_cents: amt,
          target_currency: acc.currency,
          target_amount_cents: amt,
          fx_rate: 1.0,
          fee_cents: 0,
          status: 'completed',
          description: `Cheque ${chq.cheque_number} cleared to ${payee}`,
          initiated_by_user_id: req.user.id,
          created_at: now,
          settled_at: now
        });

        await postDoubleEntry(tx, {
          transactionId: txn.id,
          debitAccountId: acc.id,
          creditAccountId: chqGl.id,
          amountCents: amt,
          createdAt: now
        });

        await tx.update('cheques', { id: chq.id }, {
          payee_name: payee,
          amount_cents: amt,
          status: 'cleared',
          cleared_at: now
        });

        return { cheque: await tx.findOne('cheques', { id: chq.id }), transaction: txn };
      });
      res.json(out);
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  router.post('/cheques/:id/stop', authenticate, async (req, res) => {
    const chq = await store.findOne('cheques', { id: Number(req.params.id), user_id: req.user.id });
    if (!chq) return res.status(404).json({ error: 'Cheque not found' });
    if (chq.status !== 'issued') return res.status(400).json({ error: `Cannot stop a ${chq.status} cheque` });
    await store.update('cheques', { id: chq.id }, { status: 'stopped' });
    res.json({ cheque: await store.findOne('cheques', { id: chq.id }) });
  });

  // ATM Simulator
  router.post('/atm/withdraw', authenticate, async (req, res) => {
    try {
      const { cardId, atmId, amountCents } = req.body || {};
      const out = await executeAtmWithdrawal({
        actorUser: req.user,
        cardId,
        atmId,
        amountCents: Math.round(Number(amountCents))
      });
      res.status(201).json(out);
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  // Merchant Banking
  router.post('/merchants/register', authenticate, async (req, res) => {
    try {
      const { accountId, businessName, category = 'Retail', qrVpa } = req.body || {};
      if (!businessName?.trim() || !qrVpa?.trim()) return res.status(400).json({ error: 'Business name and Merchant VPA required' });
      const cleanVpa = qrVpa.trim().toLowerCase();
      if (!cleanVpa.includes('@')) return res.status(400).json({ error: 'Merchant VPA must include @ (e.g. store@meridian)' });

      const acc = await store.findOne('accounts', { id: Number(accountId), user_id: req.user.id, is_internal_gl: 0 });
      if (!acc || acc.status !== 'active') return res.status(400).json({ error: 'Active settlement account required' });

      const merchant = await store.insert('merchants', {
        owner_user_id: req.user.id,
        account_id: acc.id,
        merchant_code: `MRC-${crypto.randomInt(10000, 99999)}`,
        business_name: businessName.trim(),
        category,
        qr_vpa: cleanVpa,
        total_volume_cents: 0,
        fee_bps: 0,
        status: 'active',
        created_at: new Date().toISOString()
      });
      await writeAuditLog(store, {
        actorUserId: req.user.id,
        actorEmail: req.user.email,
        actorRole: req.user.role,
        action: 'MERCHANT_REGISTERED',
        targetType: 'merchant',
        targetId: cleanVpa,
        details: `Registered merchant ${businessName.trim()} (${formatMoney(0, acc.currency)})`
      });
      res.status(201).json({ merchant });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  // AI Banking Assistant (read-only analysis)
  router.post('/assistant', authenticate, async (req, res) => {
    try {
      const answer = await answerBankingAssistant(req.user, req.body?.question || '');
      res.json({ answer });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  return router;
}
