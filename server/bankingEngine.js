import { store, withTransaction } from './store.js';
import {
  generateReferenceId,
  postDoubleEntry,
  writeAuditLog,
  ensureFxClearingAccount,
  ensureCurrencyClearingAndVault
} from './db.js';
import {
  convertMinor,
  formatMoney,
  getCurrencyMeta,
  getRateToInr,
  toMajorUnits
} from '../shared/currencies.js';
import {
  assessTransactionRisk,
  recordFraudAlertIfNeeded,
  notifyUser,
  emitBankEvent
} from './services/riskAndEvents.js';

export async function getFxRatesMap(txStore = store) {
  const rows = await txStore.findMany('fx_rates', {}, { orderBy: 'currency_code', ascending: true });
  const map = { INR: 1.0 };
  for (const r of rows) {
    map[r.currency_code] = Number(r.rate_to_inr);
  }
  return { rows, map };
}

export async function getSettingsMap(txStore = store) {
  const rows = await txStore.findMany('bank_settings', {}, { orderBy: 'key', ascending: true });
  const map = {};
  for (const r of rows) {
    map[r.key] = r.value;
  }
  return {
    rows,
    primaryCurrency: map.primary_currency || 'INR',
    defaultDailyLimitCents: Number(map.default_daily_limit_cents || 10000000), // ₹1,00,000
    verifiedDailyLimitCents: Number(map.verified_daily_limit_cents || 250000000), // ₹25,00,000
    highValueThresholdCents: Number(map.high_value_threshold_cents || 20000000), // ₹2,00,000
    wireFeeCents: Number(map.wire_fee_cents || 2500), // ₹25.00
    savingsApyBps: Number(map.savings_apy_bps || 450), // 4.50%
    allowRegistrations: (map.allow_registrations || 'true') === 'true'
  };
}

async function getGLAccount(txStore, accountNumber) {
  const acc = await txStore.findOne('accounts', { account_number: accountNumber, is_internal_gl: 1 });
  if (!acc) throw new Error(`Missing internal GL account: ${accountNumber}`);
  return acc;
}

async function ensureFeeIncomeAccount(txStore, currency) {
  const code = getCurrencyMeta(currency).code;
  const num = code === 'INR' ? 'GL-FEE-INCOME' : `GL-FEE-INCOME-${code}`;
  let acc = await txStore.findOne('accounts', { account_number: num, is_internal_gl: 1 });
  if (!acc) {
    acc = await txStore.insert('accounts', {
      user_id: null,
      branch_id: 1,
      account_number: num,
      account_type: 'gl_income',
      account_name: `RTGS / FX Fee Revenue (${code})`,
      currency: code,
      balance_cents: 0,
      available_cents: 0,
      status: 'active',
      daily_limit_cents: 999999999999,
      is_internal_gl: 1,
      created_at: new Date().toISOString()
    });
  }
  return acc;
}

export async function ensureCurrencyVaultAccount(txStore, currency) {
  const code = getCurrencyMeta(currency).code;
  const num = code === 'INR' ? 'GL-CASH-VAULT' : `GL-CASH-VAULT-${code}`;
  let acc = await txStore.findOne('accounts', { account_number: num, is_internal_gl: 1 });
  if (!acc) {
    acc = await txStore.insert('accounts', {
      user_id: null,
      branch_id: 1,
      account_number: num,
      account_type: 'gl_asset',
      account_name: `Branch Cash Vault (${code})`,
      currency: code,
      balance_cents: 0,
      available_cents: 0,
      status: 'active',
      daily_limit_cents: 999999999999,
      is_internal_gl: 1,
      created_at: new Date().toISOString()
    });
  }
  return acc;
}

export async function getTodayTransferTotalCents(txStore, accountId, { rail = null } = {}) {
  const todayPrefix = new Date().toISOString().slice(0, 10);
  const txns = await txStore.findMany('transactions', { from_account_id: accountId });
  let sum = 0;
  for (const t of txns) {
    if (
      ['completed', 'pending_review'].includes(t.status) &&
      ['internal_transfer', 'wire_transfer', 'fx_transfer', 'withdrawal'].includes(t.type) &&
      (!rail || t.rail === rail) &&
      String(t.created_at).startsWith(todayPrefix)
    ) {
      sum += Number(t.amount_cents || 0);
    }
  }
  return sum;
}

/**
 * Customer self-service Add Money (UPI / IMPS / NetBanking / Card / SWIFT) in Account's Currency
 */
export async function addMoney({ actorUser, accountId, amountCents, rail = 'UPI', description = '' }) {
  if (!Number.isInteger(amountCents) || amountCents <= 0) {
    throw new Error('Deposit amount must be a positive integer in minor units');
  }

  const allowedRails = ['UPI', 'IMPS', 'NETBANKING', 'CARD', 'ACH', 'SWIFT'];
  const normalizedRail = allowedRails.includes(rail) ? rail : 'UPI';

  return await withTransaction(async (tx) => {
    const account = await tx.findOne('accounts', { id: accountId, is_internal_gl: 0 });
    if (!account) throw new Error('Account not found');
    if (account.user_id !== actorUser.id && actorUser.role === 'customer') {
      throw new Error('Unauthorized access to this account');
    }
    if (account.status !== 'active') {
      throw new Error(`Cannot deposit into a ${account.status} account`);
    }

    const { map: fxMap } = await getFxRatesMap(tx);
    const inrEquiv = convertMinor(amountCents, account.currency, 'INR', fxMap);
    if (inrEquiv > 500000000) {
      throw new Error('Single self-service deposit cannot exceed ₹50,00,000 equivalent');
    }

    const clearingAcc = await ensureCurrencyClearingAndVault(tx, account.currency);
    const now = new Date().toISOString();
    const referenceId = generateReferenceId('DEP');
    const finalDesc = description?.trim() || `Add Money via ${normalizedRail} (${account.currency})`;

    const txn = await tx.insert('transactions', {
      reference_id: referenceId,
      type: 'deposit',
      rail: normalizedRail,
      from_account_id: clearingAcc.id,
      to_account_id: account.id,
      currency: account.currency,
      amount_cents: amountCents,
      target_currency: account.currency,
      target_amount_cents: amountCents,
      fx_rate: 1.0,
      fee_cents: 0,
      status: 'completed',
      description: finalDesc,
      initiated_by_user_id: actorUser.id,
      created_at: now,
      settled_at: now
    });

    await postDoubleEntry(tx, {
      transactionId: txn.id,
      debitAccountId: clearingAcc.id,
      creditAccountId: account.id,
      amountCents,
      createdAt: now
    });

    await writeAuditLog(tx, {
      actorUserId: actorUser.id,
      actorEmail: actorUser.email,
      actorRole: actorUser.role,
      action: 'CUSTOMER_DEPOSIT',
      targetType: 'account',
      targetId: account.account_number,
      details: `Added ${formatMoney(amountCents, account.currency)} via ${normalizedRail} (${referenceId})`
    });

    return txn;
  });
}

/**
 * Customer Account-to-Account, IMPS/NEFT/RTGS, or Cross-Currency FX Transfer
 */
export async function transferMoney({ actorUser, fromAccountId, toAccountNumber, amountCents, rail = 'IMPS', description = '' }) {
  if (!Number.isInteger(amountCents) || amountCents <= 0) {
    throw new Error('Transfer amount must be positive');
  }

  const cleanTargetNumber = String(toAccountNumber || '').replace(/\s+/g, '');
  if (!cleanTargetNumber) throw new Error('Recipient account number is required');

  return await withTransaction(async (tx) => {
    const settings = await getSettingsMap(tx);
    const { map: fxMap } = await getFxRatesMap(tx);

    const fromAcc = await tx.findOne('accounts', { id: fromAccountId, is_internal_gl: 0 });
    if (!fromAcc) throw new Error('Source account not found');
    if (actorUser.role === 'customer' && fromAcc.user_id !== actorUser.id) {
      throw new Error('Unauthorized source account');
    }
    if (fromAcc.status !== 'active') {
      throw new Error(`Source account is ${fromAcc.status}. Transfers are blocked.`);
    }

    const toAcc = await tx.findOne('accounts', { account_number: cleanTargetNumber, is_internal_gl: 0 });
    if (!toAcc) throw new Error('Recipient account number not found');
    if (toAcc.id === fromAcc.id) throw new Error('Cannot transfer to the exact same account');
    if (toAcc.status !== 'active') {
      throw new Error(`Recipient account is currently ${toAcc.status} and cannot receive funds`);
    }

    const isCrossCurrency = fromAcc.currency !== toAcc.currency;
    const isWireOrRtgs = rail === 'RTGS' || rail === 'WIRE' || rail === 'SWIFT';
    const normalizedRail = isCrossCurrency ? 'SWIFT_FX' : rail || 'IMPS';
    const feeCents = isWireOrRtgs
      ? convertMinor(settings.wireFeeCents, 'INR', fromAcc.currency, fxMap)
      : 0;
    const totalDebitCents = amountCents + feeCents;

    if (Number(fromAcc.available_cents) < totalDebitCents) {
      throw new Error(
        `Insufficient available funds. Required: ${formatMoney(totalDebitCents, fromAcc.currency)}, Available: ${formatMoney(fromAcc.available_cents, fromAcc.currency)}`
      );
    }

    if (normalizedRail === 'UPI') {
      const upiLimitCents = convertMinor(settings.defaultDailyLimitCents, 'INR', fromAcc.currency, fxMap);
      const todayUpiUsed = await getTodayTransferTotalCents(tx, fromAcc.id, { rail: 'UPI' });
      if (todayUpiUsed + amountCents > upiLimitCents) {
        const remaining = Math.max(0, upiLimitCents - todayUpiUsed);
        throw new Error(
          `UPI daily limit of ${formatMoney(upiLimitCents, fromAcc.currency)} exceeded. Remaining UPI allowance: ${formatMoney(remaining, fromAcc.currency)}. Use IMPS, NEFT, or RTGS for larger transfers.`
        );
      }
    }

    const targetAmountCents = isCrossCurrency
      ? convertMinor(amountCents, fromAcc.currency, toAcc.currency, fxMap)
      : amountCents;

    if (targetAmountCents <= 0) {
      throw new Error('Converted target amount is too small to settle');
    }

    const fxRate = isCrossCurrency
      ? Number((getRateToInr(fromAcc.currency, fxMap) / getRateToInr(toAcc.currency, fxMap)).toFixed(6))
      : 1.0;

    const inrEquivCents = convertMinor(amountCents, fromAcc.currency, 'INR', fxMap);
    const isOwnAccountTransfer = fromAcc.user_id === toAcc.user_id;
    const risk = isOwnAccountTransfer
      ? { riskScore: 5, factors: [], action: 'normal' }
      : await assessTransactionRisk(tx, { actorUser, fromAcc, toAcc, inrEquivCents, rail: normalizedRail });

    const requiresOfficerReview =
      !isOwnAccountTransfer &&
      (inrEquivCents >= settings.highValueThresholdCents || risk.action === 'officer_review' || risk.action === 'block_investigate');
    const status = requiresOfficerReview ? 'pending_review' : 'completed';

    const txnType = isCrossCurrency ? 'fx_transfer' : isWireOrRtgs ? 'wire_transfer' : 'internal_transfer';
    const now = new Date().toISOString();
    const referenceId = generateReferenceId(isCrossCurrency ? 'FXT' : isWireOrRtgs ? 'RTG' : 'TXN');
    const finalDesc =
      description?.trim() ||
      (isCrossCurrency
        ? `FX Transfer (${fromAcc.currency} → ${toAcc.currency} @ ${fxRate})`
        : isOwnAccountTransfer
        ? 'Self Account Transfer'
        : `Transfer to ${toAcc.account_number}`);

    const txn = await tx.insert('transactions', {
      reference_id: referenceId,
      type: txnType,
      rail: normalizedRail,
      from_account_id: fromAcc.id,
      to_account_id: toAcc.id,
      currency: fromAcc.currency,
      amount_cents: amountCents,
      target_currency: toAcc.currency,
      target_amount_cents: targetAmountCents,
      fx_rate: fxRate,
      fee_cents: feeCents,
      status,
      description: finalDesc,
      initiated_by_user_id: actorUser.id,
      created_at: now,
      settled_at: status === 'completed' ? now : null
    });

    if (status === 'completed') {
      if (isCrossCurrency) {
        const fxFromGL = await ensureFxClearingAccount(tx, fromAcc.currency);
        const fxToGL = await ensureFxClearingAccount(tx, toAcc.currency);
        await postDoubleEntry(tx, {
          transactionId: txn.id,
          debitAccountId: fromAcc.id,
          creditAccountId: fxFromGL.id,
          amountCents,
          createdAt: now
        });
        await postDoubleEntry(tx, {
          transactionId: txn.id,
          debitAccountId: fxToGL.id,
          creditAccountId: toAcc.id,
          amountCents: targetAmountCents,
          createdAt: now
        });
      } else {
        await postDoubleEntry(tx, {
          transactionId: txn.id,
          debitAccountId: fromAcc.id,
          creditAccountId: toAcc.id,
          amountCents,
          createdAt: now
        });
      }

      if (feeCents > 0) {
        const feeAcc = await ensureFeeIncomeAccount(tx, fromAcc.currency);
        await postDoubleEntry(tx, {
          transactionId: txn.id,
          debitAccountId: fromAcc.id,
          creditAccountId: feeAcc.id,
          amountCents: feeCents,
          createdAt: now
        });
      }
    } else {
      await tx.update('accounts', { id: fromAcc.id }, {
        available_cents: Number(fromAcc.available_cents) - totalDebitCents
      });
    }

    await writeAuditLog(tx, {
      actorUserId: actorUser.id,
      actorEmail: actorUser.email,
      actorRole: actorUser.role,
      action: requiresOfficerReview ? 'HIGH_VALUE_TRANSFER_QUEUED' : 'TRANSFER_EXECUTED',
      targetType: 'transaction',
      targetId: referenceId,
      details: `${fromAcc.account_number} (${formatMoney(amountCents, fromAcc.currency)}) -> ${toAcc.account_number} (${formatMoney(targetAmountCents, toAcc.currency)}) [${status}] (Risk: ${risk.riskScore})`
    });

    await recordFraudAlertIfNeeded(tx, {
      userId: actorUser.id,
      transactionId: txn.id,
      riskScore: risk.riskScore,
      factors: risk.factors,
      alertType: risk.action === 'block_investigate' ? 'HIGH_RISK_HOLD' : 'TRANSFER_RISK'
    });

    await notifyUser(tx, {
      userId: fromAcc.user_id,
      title: requiresOfficerReview ? 'Transfer Under Compliance Review' : 'Transfer Sent',
      message: `${formatMoney(amountCents, fromAcc.currency)} via ${normalizedRail} (${referenceId}) is ${status.replace('_', ' ')}.`,
      severity: requiresOfficerReview ? 'warn' : 'success'
    });
    if (status === 'completed' && toAcc.user_id && toAcc.user_id !== fromAcc.user_id) {
      await notifyUser(tx, {
        userId: toAcc.user_id,
        title: 'Incoming Transfer Credited',
        message: `Received ${formatMoney(targetAmountCents, toAcc.currency)} via ${normalizedRail} (${referenceId}).`,
        severity: 'success'
      });
    }
    emitBankEvent([fromAcc.user_id, toAcc.user_id].filter(Boolean), 'balance_update', { referenceId });

    return txn;
  });
}

/**
 * Bank Teller Over-the-Counter Cash Deposit or Withdrawal
 */
export async function tellerCashOperation({ actorUser, accountNumber, operation, amountCents, description = '' }) {
  if (!Number.isInteger(amountCents) || amountCents <= 0) {
    throw new Error('Amount must be positive');
  }
  if (!['deposit', 'withdrawal'].includes(operation)) {
    throw new Error('Operation must be deposit or withdrawal');
  }

  const cleanAccNum = String(accountNumber || '').replace(/\s+/g, '');

  return await withTransaction(async (tx) => {
    const account = await tx.findOne('accounts', { account_number: cleanAccNum, is_internal_gl: 0 });
    if (!account) throw new Error('Customer account not found');
    if (account.status !== 'active') {
      throw new Error(`Account is ${account.status}. Teller transaction denied.`);
    }

    const vaultAcc = await ensureCurrencyVaultAccount(tx, account.currency);
    if (operation === 'withdrawal' && Number(account.available_cents) < amountCents) {
      throw new Error(`Insufficient funds. Available: ${formatMoney(account.available_cents, account.currency)}`);
    }

    const now = new Date().toISOString();
    const isDeposit = operation === 'deposit';
    const referenceId = generateReferenceId(isDeposit ? 'TDP' : 'TWD');
    const finalDesc = description?.trim() || `Branch Cash ${isDeposit ? 'Deposit' : 'Withdrawal'} (Teller: ${actorUser.full_name})`;

    const txn = await tx.insert('transactions', {
      reference_id: referenceId,
      type: isDeposit ? 'teller_deposit' : 'teller_withdrawal',
      rail: 'CASH_TELLER',
      from_account_id: isDeposit ? vaultAcc.id : account.id,
      to_account_id: isDeposit ? account.id : vaultAcc.id,
      currency: account.currency,
      amount_cents: amountCents,
      target_currency: account.currency,
      target_amount_cents: amountCents,
      fx_rate: 1.0,
      fee_cents: 0,
      status: 'completed',
      description: finalDesc,
      initiated_by_user_id: actorUser.id,
      reviewed_by_user_id: actorUser.id,
      created_at: now,
      settled_at: now
    });

    await postDoubleEntry(tx, {
      transactionId: txn.id,
      debitAccountId: isDeposit ? vaultAcc.id : account.id,
      creditAccountId: isDeposit ? account.id : vaultAcc.id,
      amountCents,
      createdAt: now
    });

    await writeAuditLog(tx, {
      actorUserId: actorUser.id,
      actorEmail: actorUser.email,
      actorRole: actorUser.role,
      action: isDeposit ? 'TELLER_CASH_DEPOSIT' : 'TELLER_CASH_WITHDRAWAL',
      targetType: 'account',
      targetId: account.account_number,
      details: `${isDeposit ? 'Deposited' : 'Withdrew'} ${formatMoney(amountCents, account.currency)} (${referenceId})`
    });

    return txn;
  });
}

/**
 * Bank Officer approves or rejects a pending_review high-value transfer
 */
export async function reviewPendingTransaction({ actorUser, transactionId, decision, note = '' }) {
  if (!['approve', 'reject'].includes(decision)) {
    throw new Error('Decision must be approve or reject');
  }

  return await withTransaction(async (tx) => {
    const txn = await tx.findOne('transactions', { id: transactionId });
    if (!txn) throw new Error('Transaction not found');
    if (txn.status !== 'pending_review') {
      throw new Error(`Transaction is already ${txn.status}`);
    }
    if (txn.initiated_by_user_id === actorUser.id && actorUser.role !== 'admin') {
      throw new Error('Maker-checker policy: an employee cannot approve or reject their own initiated transfer');
    }

    const fromAcc = await tx.findOne('accounts', { id: txn.from_account_id });
    const toAcc = await tx.findOne('accounts', { id: txn.to_account_id });
    const fromOwner = fromAcc?.user_id ? await tx.findOne('users', { id: fromAcc.user_id }) : null;
    const toOwner = toAcc?.user_id ? await tx.findOne('users', { id: toAcc.user_id }) : null;
    const linkedCheque =
      txn.type === 'cheque_clearing' ? await tx.findOne('cheques', { transaction_id: txn.id }) : null;

    const totalHold = Number(txn.amount_cents) + Number(txn.fee_cents);
    const now = new Date().toISOString();

    // Release temporary hold first
    await tx.update('accounts', { id: fromAcc.id }, {
      available_cents: Number(fromAcc.available_cents) + totalHold
    });

    if (decision === 'reject') {
      const rejectNote = note || (linkedCheque ? 'Cheque rejected / returned during Bank Officer verification' : 'Rejected by Bank Compliance Officer');
      await tx.update('transactions', { id: txn.id }, {
        status: 'rejected',
        reviewed_by_user_id: actorUser.id,
        review_note: rejectNote,
        settled_at: now
      });

      if (linkedCheque) {
        await tx.update('cheques', { id: linkedCheque.id }, {
          status: 'dishonoured',
          reviewed_by_user_id: actorUser.id,
          rejection_reason: rejectNote
        });
      }

      await writeAuditLog(tx, {
        actorUserId: actorUser.id,
        actorEmail: actorUser.email,
        actorRole: actorUser.role,
        action: linkedCheque ? 'CHEQUE_REJECTED' : 'TRANSFER_REJECTED',
        targetType: 'transaction',
        targetId: txn.reference_id,
        details: linkedCheque
          ? `Rejected Cheque ${linkedCheque.cheque_number} (${formatMoney(txn.amount_cents, txn.currency)}) from ${fromAcc.account_number}: ${rejectNote}`
          : `Rejected ${formatMoney(txn.amount_cents, txn.currency)} from ${fromAcc.account_number}`
      });

      await notifyUser(tx, {
        userId: fromAcc.user_id,
        title: linkedCheque ? 'Cheque Returned / Rejected' : 'Transfer Rejected — Hold Released',
        message: linkedCheque
          ? `Cheque ${linkedCheque.cheque_number} for ${formatMoney(txn.amount_cents, txn.currency)} to ${toOwner?.full_name || linkedCheque.payee_name || 'Payee'} (A/C ${toAcc?.account_number || linkedCheque.payee_account_number || ''}) was returned by bank (${rejectNote}). Held funds have been released. Ref: ${txn.reference_id}`
          : `Your transfer of ${formatMoney(txn.amount_cents, txn.currency)} (${txn.reference_id}) was rejected (${rejectNote}). Held funds were released.`,
        severity: 'error'
      });

      if (linkedCheque && toAcc?.user_id && toAcc.user_id !== fromAcc.user_id) {
        await notifyUser(tx, {
          userId: toAcc.user_id,
          title: 'Incoming Cheque Returned / Rejected',
          message: `Cheque ${linkedCheque.cheque_number} from ${fromOwner?.full_name || 'Drawer'} (A/C ${fromAcc.account_number}) for ${formatMoney(txn.target_amount_cents || txn.amount_cents, txn.target_currency || txn.currency)} was returned by the bank (${rejectNote}). Ref: ${txn.reference_id}`,
          severity: 'warn'
        });
      }
    } else {
      if (fromAcc.status !== 'active' || toAcc.status !== 'active') {
        throw new Error('Cannot settle transfer because one of the accounts is no longer active');
      }

      const isCrossCurrency = fromAcc.currency !== toAcc.currency;
      if (isCrossCurrency) {
        const fxFromGL = await ensureFxClearingAccount(tx, fromAcc.currency);
        const fxToGL = await ensureFxClearingAccount(tx, toAcc.currency);
        await postDoubleEntry(tx, {
          transactionId: txn.id,
          debitAccountId: fromAcc.id,
          creditAccountId: fxFromGL.id,
          amountCents: Number(txn.amount_cents),
          createdAt: now
        });
        await postDoubleEntry(tx, {
          transactionId: txn.id,
          debitAccountId: fxToGL.id,
          creditAccountId: toAcc.id,
          amountCents: Number(txn.target_amount_cents),
          createdAt: now
        });
      } else {
        await postDoubleEntry(tx, {
          transactionId: txn.id,
          debitAccountId: fromAcc.id,
          creditAccountId: toAcc.id,
          amountCents: Number(txn.amount_cents),
          createdAt: now
        });
      }

      if (Number(txn.fee_cents) > 0) {
        const feeAcc = await ensureFeeIncomeAccount(tx, fromAcc.currency);
        await postDoubleEntry(tx, {
          transactionId: txn.id,
          debitAccountId: fromAcc.id,
          creditAccountId: feeAcc.id,
          amountCents: Number(txn.fee_cents),
          createdAt: now
        });
      }

      await tx.update('transactions', { id: txn.id }, {
        status: 'completed',
        reviewed_by_user_id: actorUser.id,
        review_note: note || (linkedCheque ? 'Cheque verified & cleared by Bank Officer' : 'Approved and settled by Bank Officer'),
        settled_at: now
      });

      if (linkedCheque) {
        await tx.update('cheques', { id: linkedCheque.id }, {
          status: 'cleared',
          cleared_at: now,
          reviewed_by_user_id: actorUser.id
        });
      }

      await writeAuditLog(tx, {
        actorUserId: actorUser.id,
        actorEmail: actorUser.email,
        actorRole: actorUser.role,
        action: linkedCheque ? 'CHEQUE_CLEARED' : 'TRANSFER_APPROVED',
        targetType: 'transaction',
        targetId: txn.reference_id,
        details: linkedCheque
          ? `Approved & cleared Cheque ${linkedCheque.cheque_number} (${formatMoney(txn.amount_cents, txn.currency)}) from ${fromAcc.account_number} to ${toAcc.account_number}`
          : `Approved & settled ${formatMoney(txn.amount_cents, txn.currency)} to ${toAcc.account_number}`
      });

      const creditedAmt = Number(txn.target_amount_cents || txn.amount_cents);
      const creditedCur = txn.target_currency || txn.currency;

      await notifyUser(tx, {
        userId: fromAcc.user_id,
        title: linkedCheque ? 'Cheque Cleared & Settled' : 'Transfer Approved & Settled',
        message: linkedCheque
          ? `Cheque ${linkedCheque.cheque_number} for ${formatMoney(txn.amount_cents, txn.currency)} payable to ${toOwner?.full_name || linkedCheque.payee_name || 'Payee'} (A/C ${toAcc.account_number}) has been approved by the bank and cleared. Ref: ${txn.reference_id}`
          : `Your transfer of ${formatMoney(txn.amount_cents, txn.currency)} to ${toAcc.account_number} (${txn.reference_id}) has been approved and settled.`,
        severity: 'success'
      });

      if (toAcc?.user_id && toAcc.user_id !== fromAcc.user_id) {
        await notifyUser(tx, {
          userId: toAcc.user_id,
          title: linkedCheque ? 'Cheque Cleared — Funds Credited' : 'Incoming Transfer Credited',
          message: linkedCheque
            ? `Cheque ${linkedCheque.cheque_number} from ${fromOwner?.full_name || 'Drawer'} (A/C ${fromAcc.account_number}) for ${formatMoney(creditedAmt, creditedCur)} has been cleared by the bank and credited to your account ${toAcc.account_number}. Ref: ${txn.reference_id}`
            : `Received ${formatMoney(creditedAmt, creditedCur)} from ${fromOwner?.full_name || fromAcc.account_number} (${txn.reference_id}).`,
          severity: 'success'
        });
      }
    }

    emitBankEvent([fromAcc.user_id, toAcc?.user_id].filter(Boolean), 'balance_update', {
      referenceId: txn.reference_id
    });

    return await tx.findOne('transactions', { id: txn.id });
  });
}

/**
 * Bank Officer reverses a completed transfer by posting offsetting double-entry legs
 */
export async function reverseCompletedTransaction({ actorUser, transactionId, reason = '' }) {
  return await withTransaction(async (tx) => {
    const txn = await tx.findOne('transactions', { id: transactionId });
    if (!txn) throw new Error('Transaction not found');
    if (txn.status !== 'completed') {
      throw new Error(`Only completed transfers can be reversed (current status: ${txn.status})`);
    }
    if (!['internal_transfer', 'wire_transfer', 'fx_transfer'].includes(txn.type)) {
      throw new Error(`Reversal is only supported for transfers (not ${txn.type})`);
    }

    const fromAcc = await tx.findOne('accounts', { id: txn.from_account_id });
    const toAcc = await tx.findOne('accounts', { id: txn.to_account_id });
    if (!fromAcc || !toAcc) throw new Error('Source or recipient account not found');
    if (fromAcc.status === 'closed' || toAcc.status === 'closed') {
      throw new Error('Cannot reverse transfer involving a closed account');
    }

    const targetAmt = Number(txn.target_amount_cents || txn.amount_cents);
    if (Number(toAcc.available_cents) < targetAmt) {
      throw new Error(
        `Recipient account has insufficient available balance (${formatMoney(toAcc.available_cents, toAcc.currency)}) to reverse ${formatMoney(targetAmt, toAcc.currency)}`
      );
    }

    const now = new Date().toISOString();
    const isCrossCurrency = fromAcc.currency !== toAcc.currency;
    if (isCrossCurrency) {
      const fxToGL = await ensureFxClearingAccount(tx, toAcc.currency);
      const fxFromGL = await ensureFxClearingAccount(tx, fromAcc.currency);
      await postDoubleEntry(tx, {
        transactionId: txn.id,
        debitAccountId: toAcc.id,
        creditAccountId: fxToGL.id,
        amountCents: targetAmt,
        createdAt: now
      });
      await postDoubleEntry(tx, {
        transactionId: txn.id,
        debitAccountId: fxFromGL.id,
        creditAccountId: fromAcc.id,
        amountCents: Number(txn.amount_cents),
        createdAt: now
      });
    } else {
      await postDoubleEntry(tx, {
        transactionId: txn.id,
        debitAccountId: toAcc.id,
        creditAccountId: fromAcc.id,
        amountCents: Number(txn.amount_cents),
        createdAt: now
      });
    }

    if (Number(txn.fee_cents) > 0) {
      const feeAcc = await ensureFeeIncomeAccount(tx, fromAcc.currency);
      await postDoubleEntry(tx, {
        transactionId: txn.id,
        debitAccountId: feeAcc.id,
        creditAccountId: fromAcc.id,
        amountCents: Number(txn.fee_cents),
        createdAt: now
      });
    }

    await tx.update('transactions', { id: txn.id }, {
      status: 'reversed',
      reviewed_by_user_id: actorUser.id,
      review_note: reason?.trim() || 'Reversed by Bank Officer',
      settled_at: now
    });

    await writeAuditLog(tx, {
      actorUserId: actorUser.id,
      actorEmail: actorUser.email,
      actorRole: actorUser.role,
      action: 'TRANSFER_REVERSED',
      targetType: 'transaction',
      targetId: txn.reference_id,
      details: `Reversed ${formatMoney(txn.amount_cents, txn.currency)} from ${toAcc.account_number} back to ${fromAcc.account_number}. ${reason || ''}`.trim()
    });

    return await tx.findOne('transactions', { id: txn.id });
  });
}

/**
 * Admin Monthly Savings Interest Payout Batch (INR Savings accounts)
 */
export async function runMonthlyInterestBatch({ actorUser }) {
  return await withTransaction(async (tx) => {
    const settings = await getSettingsMap(tx);
    const apyRate = settings.savingsApyBps / 10000;
    const monthlyRate = apyRate / 12;

    const interestExpAcc = await getGLAccount(tx, 'GL-INT-EXPENSE');
    const allSavings = await tx.findMany('accounts', { account_type: 'savings', status: 'active', is_internal_gl: 0 });
    const inrSavings = allSavings.filter((a) => a.currency === 'INR' && Number(a.balance_cents) > 0);

    const now = new Date().toISOString();
    let paidCount = 0;
    let totalInterestCents = 0;

    for (const acc of inrSavings) {
      const interestCents = Math.floor(Number(acc.balance_cents) * monthlyRate);
      if (interestCents <= 0) continue;

      const ref = generateReferenceId('INT');
      const txn = await tx.insert('transactions', {
        reference_id: ref,
        type: 'interest_payout',
        rail: 'BATCH',
        from_account_id: interestExpAcc.id,
        to_account_id: acc.id,
        currency: 'INR',
        amount_cents: interestCents,
        target_currency: 'INR',
        target_amount_cents: interestCents,
        fx_rate: 1.0,
        fee_cents: 0,
        status: 'completed',
        description: `Monthly Savings Interest Credit (${(settings.savingsApyBps / 100).toFixed(2)}% p.a.)`,
        initiated_by_user_id: actorUser.id,
        created_at: now,
        settled_at: now
      });

      await postDoubleEntry(tx, {
        transactionId: txn.id,
        debitAccountId: interestExpAcc.id,
        creditAccountId: acc.id,
        amountCents: interestCents,
        createdAt: now
      });

      paidCount++;
      totalInterestCents += interestCents;
    }

    await writeAuditLog(tx, {
      actorUserId: actorUser.id,
      actorEmail: actorUser.email,
      actorRole: actorUser.role,
      action: 'MONTHLY_INTEREST_BATCH',
      targetType: 'system',
      targetId: 'INR_SAVINGS',
      details: `Credited ${formatMoney(totalInterestCents, 'INR')} across ${paidCount} active INR savings accounts`
    });

    return { paidCount, totalInterestCents, apyPercent: settings.savingsApyBps / 100 };
  });
}

/**
 * Multi-Currency Double-Entry Ledger & INR Consolidated Balance Sheet Audit
 */
export async function verifyAccountingIntegrity() {
  const entries = await store.findMany('ledger_entries', {});
  const accounts = await store.findMany('accounts', {});
  const { map: fxMap } = await getFxRatesMap(store);

  const perCurrency = {};
  let totalDebitsInrPaise = 0;
  let totalCreditsInrPaise = 0;

  for (const e of entries) {
    const cur = e.currency || 'INR';
    if (!perCurrency[cur]) {
      perCurrency[cur] = { currency: cur, debits: 0, credits: 0, discrepancy: 0, entries: 0 };
    }
    const amt = Number(e.amount_cents || 0);
    const inrAmt = convertMinor(amt, cur, 'INR', fxMap);
    perCurrency[cur].entries += 1;
    if (e.entry_type === 'debit') {
      perCurrency[cur].debits += amt;
      totalDebitsInrPaise += inrAmt;
    } else {
      perCurrency[cur].credits += amt;
      totalCreditsInrPaise += inrAmt;
    }
  }

  let allCurrenciesBalanced = true;
  for (const row of Object.values(perCurrency)) {
    row.discrepancy = row.debits - row.credits;
    if (row.discrepancy !== 0) allCurrenciesBalanced = false;
  }

  // Consolidated Balance Sheet in INR Paise
  let assetsInrPaise = 0;
  let customerDepositsInrPaise = 0;
  let bankCapitalInrPaise = 0;
  let feeIncomeInrPaise = 0;
  let interestExpenseInrPaise = 0;

  for (const a of accounts) {
    const balInr = convertMinor(Number(a.balance_cents || 0), a.currency, 'INR', fxMap);
    if (a.account_type === 'gl_asset') assetsInrPaise += balInr;
    else if (['savings', 'checking', 'business'].includes(a.account_type)) customerDepositsInrPaise += balInr;
    else if (a.account_type === 'gl_liability') bankCapitalInrPaise += balInr;
    else if (a.account_type === 'gl_income') feeIncomeInrPaise += balInr;
    else if (a.account_type === 'gl_expense') interestExpenseInrPaise += balInr;
  }

  return {
    balanced: allCurrenciesBalanced,
    entryCount: entries.length,
    perCurrency: Object.values(perCurrency),
    totalDebitsCents: totalDebitsInrPaise,
    totalCreditsCents: totalCreditsInrPaise,
    ledgerDiscrepancyCents: Object.values(perCurrency).reduce((s, r) => s + Math.abs(r.discrepancy), 0),
    assetsCents: assetsInrPaise,
    customerDepositsCents: customerDepositsInrPaise,
    bankCapitalCents: bankCapitalInrPaise,
    feeIncomeCents: feeIncomeInrPaise,
    interestExpenseCents: interestExpenseInrPaise,
    fxRatesCount: Object.keys(fxMap).length,
    inrTotalAssetsDisplay: toMajorUnits(assetsInrPaise, 'INR')
  };
}
