import crypto from 'node:crypto';
import express from 'express';
import { store, withTransaction } from '../store.js';
import { generateReferenceId, postDoubleEntry, writeAuditLog } from '../db.js';
import { transferMoney, getFxRatesMap } from '../bankingEngine.js';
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
  safeStore,
  notifyUser,
  emitBankEvent
} from '../services/ecosystemEngine.js';
import { formatMoney, convertMinor, getRateToInr } from '../../shared/currencies.js';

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
        rawCheques,
        rawIncomingCheques,
        atms,
        merchants,
        analytics,
        security,
        accountsAll,
        usersAll,
        branchesAll,
        chqTxnsAll
      ] = await Promise.all([
        safeStore(() => store.findMany('fixed_deposits', { user_id: uid }, { orderBy: 'id', ascending: false }), []),
        safeStore(() => store.findMany('recurring_deposits', { user_id: uid }, { orderBy: 'id', ascending: false }), []),
        safeStore(() => store.findMany('loans', { user_id: uid }, { orderBy: 'id', ascending: false }), []),
        safeStore(() => store.findMany('bill_payments', { user_id: uid }, { orderBy: 'id', ascending: false, limit: 30 }), []),
        safeStore(() => store.findMany('scheduled_transfers', { user_id: uid }, { orderBy: 'id', ascending: false }), []),
        safeStore(() => store.findMany('cheques', { user_id: uid }, { orderBy: 'id', ascending: false }), []),
        safeStore(() => store.findMany('cheques', { payee_user_id: uid }, { orderBy: 'id', ascending: false }), []),
        safeStore(() => store.findMany('atms', {}, { orderBy: 'id', ascending: true }), []),
        safeStore(() => store.findMany('merchants', { owner_user_id: uid }, { orderBy: 'id', ascending: false }), []),
        getCustomerAnalytics(uid),
        getOrCreateUserSecurity(store, uid),
        safeStore(() => store.findMany('accounts', { is_internal_gl: 0 }), []),
        safeStore(() => store.findMany('users', {}), []),
        safeStore(() => store.findMany('branches', {}), []),
        safeStore(() => store.findMany('transactions', { type: 'cheque_clearing' }), [])
      ]);

      const accMap = new Map(accountsAll.map((a) => [a.id, a]));
      const usrMap = new Map(usersAll.map((u) => [u.id, u]));
      const brMap = new Map(branchesAll.map((b) => [b.id, b]));
      const txnMap = new Map(chqTxnsAll.map((t) => [t.id, t]));

      const enrichCheque = (c) => {
        const fromAcc = accMap.get(c.account_id);
        const toAcc = c.payee_account_id ? accMap.get(c.payee_account_id) : null;
        const drawer = usrMap.get(c.user_id);
        const fromBr = fromAcc ? brMap.get(fromAcc.branch_id) : null;
        const toBr = toAcc ? brMap.get(toAcc.branch_id) : null;
        const linkedTxn = c.transaction_id ? txnMap.get(c.transaction_id) : null;
        return {
          ...c,
          account_number: fromAcc?.account_number || '',
          account_name: fromAcc?.account_name || '',
          currency: fromAcc?.currency || 'INR',
          drawer_name: drawer?.full_name || 'Customer',
          drawer_ifsc: fromBr?.ifsc_code || 'MRID0000001',
          drawer_branch_name: fromBr?.name || '',
          payee_ifsc: toBr?.ifsc_code || '',
          payee_branch_name: toBr?.name || '',
          target_currency: linkedTxn?.target_currency || toAcc?.currency || fromAcc?.currency || 'INR',
          target_amount_cents: linkedTxn?.target_amount_cents ?? c.amount_cents,
          transaction_reference_id: linkedTxn?.reference_id || null,
          transaction_status: linkedTxn?.status || null,
          review_note: linkedTxn?.review_note || c.rejection_reason || null
        };
      };

      const cheques = rawCheques.map(enrichCheque);
      const incomingCheques = rawIncomingCheques.map(enrichCheque);

      res.json({
        fixedDeposits,
        recurringDeposits,
        loans,
        billPayments,
        scheduledTransfers,
        cheques,
        incomingCheques,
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
        if (chq.status !== 'issued') throw new Error(`Cheque is ${chq.status} and cannot be raised`);

        const cleanToNumber = String(req.body?.toAccountNumber || '').replace(/\s+/g, '');
        if (!cleanToNumber) throw new Error('Receiver account number is required to raise a cheque');

        const amt = Math.round(Number(req.body?.amountCents));
        if (!Number.isInteger(amt) || amt <= 0) throw new Error('Positive cheque amount required');

        const fromAcc = await tx.findOne('accounts', { id: chq.account_id, is_internal_gl: 0 });
        if (!fromAcc || fromAcc.status !== 'active') throw new Error('Drawer account is not active');

        const toAcc = await tx.findOne('accounts', { account_number: cleanToNumber, is_internal_gl: 0 });
        if (!toAcc) throw new Error('Receiver account number not found');
        if (toAcc.id === fromAcc.id) throw new Error('Cannot issue a cheque payable to the exact same account');
        if (toAcc.status !== 'active') throw new Error(`Receiver account is ${toAcc.status} and cannot receive cheque clearing`);

        if (Number(fromAcc.available_cents) < amt) {
          throw new Error(
            `Insufficient available balance to raise cheque. Required: ${formatMoney(amt, fromAcc.currency)}, Available: ${formatMoney(fromAcc.available_cents, fromAcc.currency)}`
          );
        }

        const { map: fxMap } = await getFxRatesMap(tx);
        const isCrossCurrency = fromAcc.currency !== toAcc.currency;
        const targetAmountCents = isCrossCurrency
          ? convertMinor(amt, fromAcc.currency, toAcc.currency, fxMap)
          : amt;
        if (targetAmountCents <= 0) throw new Error('Converted cheque amount is too small to clear');
        const fxRate = isCrossCurrency
          ? Number((getRateToInr(fromAcc.currency, fxMap) / getRateToInr(toAcc.currency, fxMap)).toFixed(6))
          : 1.0;

        const senderUser = await tx.findOne('users', { id: fromAcc.user_id });
        const receiverUser = await tx.findOne('users', { id: toAcc.user_id });
        const fromBranch = await tx.findOne('branches', { id: fromAcc.branch_id });
        const toBranch = await tx.findOne('branches', { id: toAcc.branch_id });

        const payeeDisplay = String(req.body?.payeeName || '').trim() || receiverUser?.full_name || toAcc.account_name;
        const now = new Date().toISOString();
        const chequeDate = String(req.body?.chequeDate || '').trim() || now.slice(0, 10);
        const remarks = String(req.body?.remarks || '').trim();
        const referenceId = generateReferenceId('CHQ');

        // Deduct from sender's available balance (earmarked hold until Bank Officer CTS clearing)
        await tx.update('accounts', { id: fromAcc.id }, {
          available_cents: Number(fromAcc.available_cents) - amt
        });

        const txn = await tx.insert('transactions', {
          reference_id: referenceId,
          type: 'cheque_clearing',
          rail: 'CTS_CHEQUE',
          from_account_id: fromAcc.id,
          to_account_id: toAcc.id,
          currency: fromAcc.currency,
          amount_cents: amt,
          target_currency: toAcc.currency,
          target_amount_cents: targetAmountCents,
          fx_rate: fxRate,
          fee_cents: 0,
          status: 'pending_review',
          description: `Cheque ${chq.cheque_number} (Dated ${chequeDate}) to ${payeeDisplay} [${toAcc.account_number}]${remarks ? ' — ' + remarks : ''}`,
          initiated_by_user_id: req.user.id,
          created_at: now,
          settled_at: null
        });

        await tx.update('cheques', { id: chq.id }, {
          payee_name: payeeDisplay,
          payee_account_id: toAcc.id,
          payee_account_number: toAcc.account_number,
          payee_user_id: toAcc.user_id,
          amount_cents: amt,
          cheque_date: chequeDate,
          remarks,
          transaction_id: txn.id,
          status: 'pending_clearing',
          presented_at: now
        });

        await writeAuditLog(tx, {
          actorUserId: req.user.id,
          actorEmail: req.user.email,
          actorRole: req.user.role,
          action: 'CHEQUE_RAISED',
          targetType: 'cheque',
          targetId: chq.cheque_number,
          details: `${fromAcc.account_number} raised Cheque ${chq.cheque_number} for ${formatMoney(amt, fromAcc.currency)} to ${toAcc.account_number} (${payeeDisplay}) — held for Bank Officer CTS approval (${referenceId})`
        });

        await notifyUser(tx, {
          userId: fromAcc.user_id,
          title: 'Cheque Raised & Sent for Bank Approval',
          message: `Cheque ${chq.cheque_number} (Dated ${chequeDate}) for ${formatMoney(amt, fromAcc.currency)} payable to ${payeeDisplay} (A/C ${toAcc.account_number}, IFSC ${toBranch?.ifsc_code || ''}) is raised and awaiting Bank Officer clearing. Funds are held under Ref: ${referenceId}`,
          severity: 'info'
        });

        if (toAcc.user_id && toAcc.user_id !== fromAcc.user_id) {
          await notifyUser(tx, {
            userId: toAcc.user_id,
            title: 'Incoming Cheque Raised for You',
            message: `${senderUser?.full_name || 'Sender'} (A/C ${fromAcc.account_number}, IFSC ${fromBranch?.ifsc_code || ''}) raised Cheque ${chq.cheque_number} (Dated ${chequeDate}) for ${formatMoney(targetAmountCents, toAcc.currency)} to your account ${toAcc.account_number}.${remarks ? ` Note: ${remarks}.` : ''} Awaiting Bank Officer CTS approval. Ref: ${referenceId}`,
            severity: 'info'
          });
        }

        emitBankEvent([fromAcc.user_id, toAcc.user_id].filter(Boolean), 'balance_update', {
          referenceId,
          chequeNumber: chq.cheque_number
        });

        return { cheque: await tx.findOne('cheques', { id: chq.id }), transaction: txn };
      });
      res.status(201).json(out);
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  router.post('/cheques/:id/stop', authenticate, async (req, res) => {
    try {
      const updated = await withTransaction(async (tx) => {
        const chq = await tx.findOne('cheques', { id: Number(req.params.id), user_id: req.user.id });
        if (!chq) throw new Error('Cheque not found');
        if (!['issued', 'pending_clearing'].includes(chq.status)) {
          throw new Error(`Cannot stop a ${chq.status.replace('_', ' ')} cheque`);
        }

        const now = new Date().toISOString();
        let notifyUsers = [];

        if (chq.status === 'pending_clearing' && chq.transaction_id) {
          const txn = await tx.findOne('transactions', { id: chq.transaction_id });
          if (txn && txn.status === 'pending_review') {
            const fromAcc = await tx.findOne('accounts', { id: txn.from_account_id });
            if (fromAcc) {
              const totalHold = Number(txn.amount_cents) + Number(txn.fee_cents);
              await tx.update('accounts', { id: fromAcc.id }, {
                available_cents: Number(fromAcc.available_cents) + totalHold
              });
              notifyUsers.push(fromAcc.user_id);
            }
            await tx.update('transactions', { id: txn.id }, {
              status: 'rejected',
              review_note: 'Stop payment placed by drawer prior to CTS clearing',
              settled_at: now
            });
            if (chq.payee_user_id && chq.payee_user_id !== req.user.id) {
              notifyUsers.push(chq.payee_user_id);
              await notifyUser(tx, {
                userId: chq.payee_user_id,
                title: 'Incoming Cheque Stopped by Drawer',
                message: `Cheque ${chq.cheque_number} (${formatMoney(chq.amount_cents, txn.currency)}) was stopped by the drawer prior to bank clearing.`,
                severity: 'warn'
              });
            }
            await notifyUser(tx, {
              userId: req.user.id,
              title: 'Cheque Stop Payment Executed',
              message: `Stop payment placed on Cheque ${chq.cheque_number}. Held funds (${formatMoney(txn.amount_cents, txn.currency)}) have been released.`,
              severity: 'info'
            });
          }
        }

        await tx.update('cheques', { id: chq.id }, {
          status: 'stopped',
          rejection_reason: chq.status === 'pending_clearing' ? 'Stop payment placed by drawer prior to clearing' : 'Leaf stopped by customer'
        });

        await writeAuditLog(tx, {
          actorUserId: req.user.id,
          actorEmail: req.user.email,
          actorRole: req.user.role,
          action: 'CHEQUE_STOPPED',
          targetType: 'cheque',
          targetId: chq.cheque_number,
          details: `Drawer placed stop payment on cheque ${chq.cheque_number}`
        });

        if (notifyUsers.length > 0) {
          emitBankEvent(notifyUsers, 'balance_update', { chequeNumber: chq.cheque_number });
        }

        return await tx.findOne('cheques', { id: chq.id });
      });
      res.json({ cheque: updated });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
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
