import {
  db,
  generateReferenceId,
  postDoubleEntry,
  writeAuditLog
} from './db.js';

export function getSettingsMap() {
  const rows = db.prepare('SELECT key, value, description, updated_at FROM bank_settings').all();
  const map = {};
  for (const r of rows) {
    map[r.key] = r.value;
  }
  return {
    rows,
    defaultDailyLimitCents: Number(map.default_daily_limit_cents || 1000000),
    verifiedDailyLimitCents: Number(map.verified_daily_limit_cents || 10000000),
    highValueThresholdCents: Number(map.high_value_threshold_cents || 2500000),
    wireFeeCents: Number(map.wire_fee_cents || 1500),
    savingsApyBps: Number(map.savings_apy_bps || 425),
    allowRegistrations: (map.allow_registrations || 'true') === 'true'
  };
}

function getGLAccount(accountNumber) {
  const acc = db.prepare('SELECT * FROM accounts WHERE account_number = ? AND is_internal_gl = 1').get(accountNumber);
  if (!acc) throw new Error(`Missing internal GL account: ${accountNumber}`);
  return acc;
}

function getTodayTransferTotalCents(accountId) {
  const todayPrefix = new Date().toISOString().slice(0, 10);
  const row = db.prepare(`
    SELECT COALESCE(SUM(amount_cents), 0) AS total
    FROM transactions
    WHERE from_account_id = ?
      AND status IN ('completed', 'pending_review')
      AND type IN ('internal_transfer', 'wire_transfer', 'withdrawal')
      AND created_at LIKE ?
  `).get(accountId, `${todayPrefix}%`);
  return Number(row?.total || 0);
}

/**
 * Customer self-service Add Money (ACH / External Card Top-Up)
 */
export function addMoney({ actorUser, accountId, amountCents, rail = 'ACH', description = '' }) {
  if (!Number.isInteger(amountCents) || amountCents <= 0) {
    throw new Error('Deposit amount must be a positive integer in cents');
  }
  if (amountCents > 50000000) {
    throw new Error('Single self-service deposit cannot exceed $500,000.00');
  }

  const allowedRails = ['ACH', 'CARD', 'EXTERNAL_BANK'];
  const normalizedRail = allowedRails.includes(rail) ? rail : 'ACH';

  db.exec('BEGIN IMMEDIATE');
  try {
    const account = db.prepare('SELECT * FROM accounts WHERE id = ? AND is_internal_gl = 0').get(accountId);
    if (!account) throw new Error('Account not found');
    if (account.user_id !== actorUser.id && actorUser.role === 'customer') {
      throw new Error('Unauthorized access to this account');
    }
    if (account.status !== 'active') {
      throw new Error(`Cannot deposit into a ${account.status} account`);
    }

    const clearingAcc = getGLAccount('GL-EXT-CLEARING');
    const now = new Date().toISOString();
    const referenceId = generateReferenceId('DEP');
    const finalDesc = description?.trim() || `Add Money via ${normalizedRail === 'CARD' ? 'Debit Card' : normalizedRail === 'EXTERNAL_BANK' ? 'External Bank Link' : 'ACH Instant Transfer'}`;

    const txnRes = db.prepare(`
      INSERT INTO transactions (reference_id, type, rail, from_account_id, to_account_id, amount_cents, fee_cents, status, description, initiated_by_user_id, created_at, settled_at)
      VALUES (?, 'deposit', ?, ?, ?, ?, 0, 'completed', ?, ?, ?, ?)
    `).run(referenceId, normalizedRail, clearingAcc.id, account.id, amountCents, finalDesc, actorUser.id, now, now);

    const transactionId = Number(txnRes.lastInsertRowid);
    postDoubleEntry({
      transactionId,
      debitAccountId: clearingAcc.id,
      creditAccountId: account.id,
      amountCents,
      createdAt: now
    });

    writeAuditLog({
      actorUserId: actorUser.id,
      actorEmail: actorUser.email,
      actorRole: actorUser.role,
      action: 'CUSTOMER_DEPOSIT',
      targetType: 'account',
      targetId: account.account_number,
      details: `Added $${(amountCents / 100).toFixed(2)} via ${normalizedRail} (${referenceId})`
    });

    db.exec('COMMIT');
    return db.prepare('SELECT * FROM transactions WHERE id = ?').get(transactionId);
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

/**
 * Customer Account-to-Account or Wire Transfer
 */
export function transferMoney({ actorUser, fromAccountId, toAccountNumber, amountCents, rail = 'INTERNAL', description = '' }) {
  if (!Number.isInteger(amountCents) || amountCents <= 0) {
    throw new Error('Transfer amount must be positive');
  }

  const cleanTargetNumber = String(toAccountNumber || '').replace(/\s+/g, '');
  if (!cleanTargetNumber) throw new Error('Recipient account number is required');

  const settings = getSettingsMap();
  const isWire = rail === 'WIRE';
  const feeCents = isWire ? settings.wireFeeCents : 0;
  const totalDebitCents = amountCents + feeCents;

  db.exec('BEGIN IMMEDIATE');
  try {
    const fromAcc = db.prepare('SELECT * FROM accounts WHERE id = ? AND is_internal_gl = 0').get(fromAccountId);
    if (!fromAcc) throw new Error('Source account not found');
    if (actorUser.role === 'customer' && fromAcc.user_id !== actorUser.id) {
      throw new Error('Unauthorized source account');
    }
    if (fromAcc.status !== 'active') {
      throw new Error(`Source account is ${fromAcc.status}. Transfers are blocked.`);
    }

    const toAcc = db.prepare('SELECT * FROM accounts WHERE account_number = ? AND is_internal_gl = 0').get(cleanTargetNumber);
    if (!toAcc) throw new Error('Recipient account number not found');
    if (toAcc.id === fromAcc.id) throw new Error('Cannot transfer to the exact same account');
    if (toAcc.status !== 'active') {
      throw new Error(`Recipient account is currently ${toAcc.status} and cannot receive funds`);
    }

    if (fromAcc.available_cents < totalDebitCents) {
      throw new Error(`Insufficient available funds. Required: $${(totalDebitCents / 100).toFixed(2)}, Available: $${(fromAcc.available_cents / 100).toFixed(2)}`);
    }

    const todayUsed = getTodayTransferTotalCents(fromAcc.id);
    if (todayUsed + amountCents > fromAcc.daily_limit_cents) {
      const remaining = Math.max(0, fromAcc.daily_limit_cents - todayUsed);
      throw new Error(`Daily transfer limit exceeded. Remaining daily allowance: $${(remaining / 100).toFixed(2)}`);
    }

    const isOwnAccountTransfer = fromAcc.user_id === toAcc.user_id;
    const requiresOfficerReview = !isOwnAccountTransfer && amountCents >= settings.highValueThresholdCents;
    const status = requiresOfficerReview ? 'pending_review' : 'completed';
    const txnType = isWire ? 'wire_transfer' : 'internal_transfer';
    const now = new Date().toISOString();
    const referenceId = generateReferenceId(isWire ? 'WIR' : 'TXN');
    const finalDesc = description?.trim() || (isOwnAccountTransfer ? 'Own Account Transfer' : `Transfer to ${toAcc.account_number}`);

    const txnRes = db.prepare(`
      INSERT INTO transactions (reference_id, type, rail, from_account_id, to_account_id, amount_cents, fee_cents, status, description, initiated_by_user_id, created_at, settled_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      referenceId,
      txnType,
      isWire ? 'WIRE' : 'INTERNAL',
      fromAcc.id,
      toAcc.id,
      amountCents,
      feeCents,
      status,
      finalDesc,
      actorUser.id,
      now,
      status === 'completed' ? now : null
    );
    const transactionId = Number(txnRes.lastInsertRowid);

    if (status === 'completed') {
      postDoubleEntry({
        transactionId,
        debitAccountId: fromAcc.id,
        creditAccountId: toAcc.id,
        amountCents,
        createdAt: now
      });

      if (feeCents > 0) {
        const feeAcc = getGLAccount('GL-FEE-INCOME');
        postDoubleEntry({
          transactionId,
          debitAccountId: fromAcc.id,
          creditAccountId: feeAcc.id,
          amountCents: feeCents,
          createdAt: now
        });
      }
    } else {
      // Hold available funds while awaiting Bank Officer review
      db.prepare('UPDATE accounts SET available_cents = available_cents - ? WHERE id = ?').run(totalDebitCents, fromAcc.id);
    }

    writeAuditLog({
      actorUserId: actorUser.id,
      actorEmail: actorUser.email,
      actorRole: actorUser.role,
      action: requiresOfficerReview ? 'HIGH_VALUE_TRANSFER_QUEUED' : 'TRANSFER_EXECUTED',
      targetType: 'transaction',
      targetId: referenceId,
      details: `${fromAcc.account_number} -> ${toAcc.account_number} $${(amountCents / 100).toFixed(2)} (fee $${(feeCents / 100).toFixed(2)}) [${status}]`
    });

    db.exec('COMMIT');
    return db.prepare('SELECT * FROM transactions WHERE id = ?').get(transactionId);
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

/**
 * Bank Teller Over-the-Counter Cash Deposit or Withdrawal
 */
export function tellerCashOperation({ actorUser, accountNumber, operation, amountCents, description = '' }) {
  if (!Number.isInteger(amountCents) || amountCents <= 0) {
    throw new Error('Amount must be positive');
  }
  if (!['deposit', 'withdrawal'].includes(operation)) {
    throw new Error('Operation must be deposit or withdrawal');
  }

  const cleanAccNum = String(accountNumber || '').replace(/\s+/g, '');

  db.exec('BEGIN IMMEDIATE');
  try {
    const account = db.prepare('SELECT * FROM accounts WHERE account_number = ? AND is_internal_gl = 0').get(cleanAccNum);
    if (!account) throw new Error('Customer account not found');
    if (account.status !== 'active') {
      throw new Error(`Account is ${account.status}. Teller transaction denied.`);
    }

    const vaultAcc = getGLAccount('GL-CASH-VAULT');
    if (operation === 'withdrawal' && account.available_cents < amountCents) {
      throw new Error(`Insufficient funds for cash withdrawal. Available: $${(account.available_cents / 100).toFixed(2)}`);
    }

    const now = new Date().toISOString();
    const isDeposit = operation === 'deposit';
    const referenceId = generateReferenceId(isDeposit ? 'TDP' : 'TWD');
    const finalDesc = description?.trim() || `Branch Cash ${isDeposit ? 'Deposit' : 'Withdrawal'} (Teller: ${actorUser.full_name})`;

    const txnRes = db.prepare(`
      INSERT INTO transactions (reference_id, type, rail, from_account_id, to_account_id, amount_cents, fee_cents, status, description, initiated_by_user_id, reviewed_by_user_id, created_at, settled_at)
      VALUES (?, ?, 'CASH_TELLER', ?, ?, ?, 0, 'completed', ?, ?, ?, ?, ?)
    `).run(
      referenceId,
      isDeposit ? 'teller_deposit' : 'teller_withdrawal',
      isDeposit ? vaultAcc.id : account.id,
      isDeposit ? account.id : vaultAcc.id,
      amountCents,
      finalDesc,
      actorUser.id,
      actorUser.id,
      now,
      now
    );

    const transactionId = Number(txnRes.lastInsertRowid);
    postDoubleEntry({
      transactionId,
      debitAccountId: isDeposit ? vaultAcc.id : account.id,
      creditAccountId: isDeposit ? account.id : vaultAcc.id,
      amountCents,
      createdAt: now
    });

    writeAuditLog({
      actorUserId: actorUser.id,
      actorEmail: actorUser.email,
      actorRole: actorUser.role,
      action: isDeposit ? 'TELLER_CASH_DEPOSIT' : 'TELLER_CASH_WITHDRAWAL',
      targetType: 'account',
      targetId: account.account_number,
      details: `${isDeposit ? 'Deposited' : 'Withdrew'} $${(amountCents / 100).toFixed(2)} (${referenceId})`
    });

    db.exec('COMMIT');
    return db.prepare('SELECT * FROM transactions WHERE id = ?').get(transactionId);
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

/**
 * Bank Officer approves or rejects a pending_review high-value transfer
 */
export function reviewPendingTransaction({ actorUser, transactionId, decision, note = '' }) {
  if (!['approve', 'reject'].includes(decision)) {
    throw new Error('Decision must be approve or reject');
  }

  db.exec('BEGIN IMMEDIATE');
  try {
    const txn = db.prepare('SELECT * FROM transactions WHERE id = ?').get(transactionId);
    if (!txn) throw new Error('Transaction not found');
    if (txn.status !== 'pending_review') {
      throw new Error(`Transaction is already ${txn.status}`);
    }

    const fromAcc = db.prepare('SELECT * FROM accounts WHERE id = ?').get(txn.from_account_id);
    const toAcc = db.prepare('SELECT * FROM accounts WHERE id = ?').get(txn.to_account_id);
    const totalHold = txn.amount_cents + txn.fee_cents;
    const now = new Date().toISOString();

    // Release temporary hold first so postDoubleEntry or rejection leaves available_cents exact
    db.prepare('UPDATE accounts SET available_cents = available_cents + ? WHERE id = ?').run(totalHold, fromAcc.id);

    if (decision === 'reject') {
      db.prepare(`
        UPDATE transactions
        SET status = 'rejected', reviewed_by_user_id = ?, review_note = ?, settled_at = ?
        WHERE id = ?
      `).run(actorUser.id, note || 'Rejected by Bank Compliance Officer', now, txn.id);

      writeAuditLog({
        actorUserId: actorUser.id,
        actorEmail: actorUser.email,
        actorRole: actorUser.role,
        action: 'TRANSFER_REJECTED',
        targetType: 'transaction',
        targetId: txn.reference_id,
        details: `Rejected $${(txn.amount_cents / 100).toFixed(2)} from ${fromAcc.account_number}. Note: ${note || 'N/A'}`
      });
    } else {
      if (fromAcc.status !== 'active' || toAcc.status !== 'active') {
        throw new Error('Cannot settle transfer because one of the accounts is no longer active');
      }

      postDoubleEntry({
        transactionId: txn.id,
        debitAccountId: fromAcc.id,
        creditAccountId: toAcc.id,
        amountCents: txn.amount_cents,
        createdAt: now
      });

      if (txn.fee_cents > 0) {
        const feeAcc = getGLAccount('GL-FEE-INCOME');
        postDoubleEntry({
          transactionId: txn.id,
          debitAccountId: fromAcc.id,
          creditAccountId: feeAcc.id,
          amountCents: txn.fee_cents,
          createdAt: now
        });
      }

      db.prepare(`
        UPDATE transactions
        SET status = 'completed', reviewed_by_user_id = ?, review_note = ?, settled_at = ?
        WHERE id = ?
      `).run(actorUser.id, note || 'Approved and settled by Bank Officer', now, txn.id);

      writeAuditLog({
        actorUserId: actorUser.id,
        actorEmail: actorUser.email,
        actorRole: actorUser.role,
        action: 'TRANSFER_APPROVED',
        targetType: 'transaction',
        targetId: txn.reference_id,
        details: `Approved & settled $${(txn.amount_cents / 100).toFixed(2)} from ${fromAcc.account_number} to ${toAcc.account_number}`
      });
    }

    db.exec('COMMIT');
    return db.prepare('SELECT * FROM transactions WHERE id = ?').get(txn.id);
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

/**
 * Admin / Treasury Monthly Savings Interest Payout Batch
 */
export function runMonthlyInterestBatch({ actorUser }) {
  const settings = getSettingsMap();
  const apyRate = settings.savingsApyBps / 10000;
  const monthlyRate = apyRate / 12;

  db.exec('BEGIN IMMEDIATE');
  try {
    const interestExpAcc = getGLAccount('GL-INT-EXPENSE');
    const savingsAccounts = db.prepare(`
      SELECT * FROM accounts
      WHERE account_type = 'savings' AND status = 'active' AND is_internal_gl = 0 AND balance_cents > 0
    `).all();

    const now = new Date().toISOString();
    let paidCount = 0;
    let totalInterestCents = 0;

    for (const acc of savingsAccounts) {
      const interestCents = Math.floor(acc.balance_cents * monthlyRate);
      if (interestCents <= 0) continue;

      const ref = generateReferenceId('INT');
      const txnRes = db.prepare(`
        INSERT INTO transactions (reference_id, type, rail, from_account_id, to_account_id, amount_cents, fee_cents, status, description, initiated_by_user_id, created_at, settled_at)
        VALUES (?, 'interest_payout', 'BATCH', ?, ?, ?, 0, 'completed', ?, ?, ?, ?)
      `).run(
        ref,
        interestExpAcc.id,
        acc.id,
        interestCents,
        `Monthly Savings Interest Credit (${(settings.savingsApyBps / 100).toFixed(2)}% APY)`,
        actorUser.id,
        now,
        now
      );

      postDoubleEntry({
        transactionId: Number(txnRes.lastInsertRowid),
        debitAccountId: interestExpAcc.id,
        creditAccountId: acc.id,
        amountCents: interestCents,
        createdAt: now
      });

      paidCount++;
      totalInterestCents += interestCents;
    }

    writeAuditLog({
      actorUserId: actorUser.id,
      actorEmail: actorUser.email,
      actorRole: actorUser.role,
      action: 'MONTHLY_INTEREST_BATCH',
      targetType: 'system',
      targetId: 'savings',
      details: `Credited $${(totalInterestCents / 100).toFixed(2)} across ${paidCount} active savings accounts`
    });

    db.exec('COMMIT');
    return { paidCount, totalInterestCents, apyPercent: settings.savingsApyBps / 100 };
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

/**
 * Verifies Double-Entry Ledger & Balance Sheet Integrity
 */
export function verifyAccountingIntegrity() {
  const sums = db.prepare(`
    SELECT
      COALESCE(SUM(CASE WHEN entry_type = 'debit' THEN amount_cents ELSE 0 END), 0) AS total_debits,
      COALESCE(SUM(CASE WHEN entry_type = 'credit' THEN amount_cents ELSE 0 END), 0) AS total_credits,
      COUNT(*) AS entry_count
    FROM ledger_entries
  `).get();

  const buckets = db.prepare(`
    SELECT
      COALESCE(SUM(CASE WHEN account_type = 'gl_asset' THEN balance_cents ELSE 0 END), 0) AS assets_cents,
      COALESCE(SUM(CASE WHEN account_type IN ('checking', 'savings', 'business') THEN balance_cents ELSE 0 END), 0) AS customer_deposits_cents,
      COALESCE(SUM(CASE WHEN account_type = 'gl_liability' THEN balance_cents ELSE 0 END), 0) AS bank_capital_cents,
      COALESCE(SUM(CASE WHEN account_type = 'gl_income' THEN balance_cents ELSE 0 END), 0) AS fee_income_cents,
      COALESCE(SUM(CASE WHEN account_type = 'gl_expense' THEN balance_cents ELSE 0 END), 0) AS interest_expense_cents
    FROM accounts
  `).get();

  const totalAssets = Number(buckets.assets_cents);
  const totalLiabilitiesAndEquity =
    Number(buckets.customer_deposits_cents) +
    Number(buckets.bank_capital_cents) +
    Number(buckets.fee_income_cents) -
    Number(buckets.interest_expense_cents);

  const ledgerDiscrepancy = Number(sums.total_debits) - Number(sums.total_credits);
  const balanceSheetDiscrepancy = totalAssets - totalLiabilitiesAndEquity;

  return {
    balanced: ledgerDiscrepancy === 0 && balanceSheetDiscrepancy === 0,
    entryCount: Number(sums.entry_count),
    totalDebitsCents: Number(sums.total_debits),
    totalCreditsCents: Number(sums.total_credits),
    ledgerDiscrepancyCents: ledgerDiscrepancy,
    balanceSheetDiscrepancyCents: balanceSheetDiscrepancy,
    assetsCents: totalAssets,
    customerDepositsCents: Number(buckets.customer_deposits_cents),
    bankCapitalCents: Number(buckets.bank_capital_cents),
    feeIncomeCents: Number(buckets.fee_income_cents),
    interestExpenseCents: Number(buckets.interest_expense_cents)
  };
}
