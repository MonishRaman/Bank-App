import crypto from 'node:crypto';
import { store, withTransaction } from '../store.js';
import {
  generateReferenceId,
  hashPassword,
  verifyPassword,
  postDoubleEntry,
  writeAuditLog
} from '../db.js';
import {
  getFxRatesMap,
  transferMoney,
  ensureCurrencyVaultAccount
} from '../bankingEngine.js';
import {
  registerSseClient,
  emitBankEvent,
  safeStore,
  claimIdempotencyKey,
  notifyUser,
  assessTransactionRisk,
  recordFraudAlertIfNeeded
} from './riskAndEvents.js';
import { convertMinor, formatMoney } from '../../shared/currencies.js';

export { registerSseClient, emitBankEvent, safeStore, claimIdempotencyKey, notifyUser };

export async function ensureSystemGLAccount(txStore, { accountNumber, accountType, accountName, currency = 'INR' }) {
  let existing = await txStore.findOne('accounts', { account_number: accountNumber, is_internal_gl: 1 });
  if (!existing) {
    existing = await txStore.insert('accounts', {
      user_id: null,
      branch_id: 1,
      account_number: accountNumber,
      account_type: accountType,
      account_name: accountName,
      currency,
      balance_cents: 0,
      available_cents: 0,
      status: 'active',
      daily_limit_cents: 999999999999,
      is_internal_gl: 1,
      created_at: new Date().toISOString()
    });
  }
  return existing;
}

export async function seedEcosystemDefaults() {
  await safeStore(async () => {
    const atmCount = await store.count('atms');
    if (atmCount === 0) {
      const branches = await store.findMany('branches', {}, { orderBy: 'id', ascending: true });
      const now = new Date().toISOString();
      const presets = [
        { atm_code: 'ATM-MUM-01', branch_id: branches[0]?.id || 1, location_name: 'Mumbai Fort HQ Lobby ATM', cash_available_cents: 85000000 },
        { atm_code: 'ATM-BLR-02', branch_id: branches[1]?.id || 1, location_name: 'Bengaluru Indiranagar Hub ATM', cash_available_cents: 65000000 },
        { atm_code: 'ATM-DEL-03', branch_id: branches[2]?.id || 1, location_name: 'New Delhi Connaught Place ATM', cash_available_cents: 75000000 }
      ];
      for (const p of presets) {
        await store.insert('atms', { ...p, status: 'online', updated_at: now });
      }
    }
  });
}

export async function getOrCreateUserSecurity(txStore, userId) {
  let sec = await safeStore(() => txStore.findOne('user_security', { user_id: userId }), null);
  if (!sec) {
    sec = await safeStore(
      () =>
        txStore.insert('user_security', {
          user_id: userId,
          txn_pin_hash: null,
          mfa_enabled: 0,
          failed_pin_attempts: 0,
          locked_until: null,
          credit_score: 765,
          updated_at: new Date().toISOString()
        }),
      { user_id: userId, txn_pin_hash: null, mfa_enabled: 0, failed_pin_attempts: 0, credit_score: 765 }
    );
  }
  return sec;
}

export async function verifyUserPinOrPass(txStore, userId, pin, hashField = 'txn_pin_hash', storedHashOverride = null) {
  const sec = await getOrCreateUserSecurity(txStore, userId);
  if (sec.locked_until && new Date(sec.locked_until) > new Date()) {
    throw new Error('PIN verification temporarily locked after repeated failures. Try again later.');
  }
  const targetHash = storedHashOverride || sec[hashField];
  if (!targetHash) return true; // PIN not configured yet
  if (!pin || !verifyPassword(String(pin), targetHash)) {
    const attempts = Number(sec.failed_pin_attempts || 0) + 1;
    const lockUntil = attempts >= 5 ? new Date(Date.now() + 10 * 60 * 1000).toISOString() : null;
    await safeStore(() =>
      txStore.update('user_security', { user_id: userId }, {
        failed_pin_attempts: attempts,
        locked_until: lockUntil,
        updated_at: new Date().toISOString()
      })
    );
    if (attempts >= 3) {
      await recordFraudAlertIfNeeded(txStore, {
        userId,
        riskScore: attempts >= 5 ? 85 : 55,
        factors: [`${attempts} consecutive failed PIN attempts`],
        alertType: 'FAILED_PIN_BURST'
      });
    }
    throw new Error(lockUntil ? 'Too many failed PIN attempts. Locked for 10 minutes.' : 'Invalid Transaction/UPI PIN');
  }
  if (sec.failed_pin_attempts > 0) {
    await safeStore(() =>
      txStore.update('user_security', { user_id: userId }, { failed_pin_attempts: 0, locked_until: null, updated_at: new Date().toISOString() })
    );
  }
  return true;
}

/**
 * UPI Ecosystem (VPA, QR Pay, Mobile Pay, Collect Requests)
 */
export async function setupUpiProfile({ user, upiId, linkedAccountId, upiPin }) {
  const cleanVpa = String(upiId || '').trim().toLowerCase();
  if (!/^[a-z0-9._-]{3,32}@[a-z0-9]{2,20}$/.test(cleanVpa)) {
    throw new Error('UPI ID must follow handle@meridian format (e.g. aarav@meridian)');
  }
  const acc = await store.findOne('accounts', { id: Number(linkedAccountId), user_id: user.id, is_internal_gl: 0 });
  if (!acc) throw new Error('Selected linked account not found');
  if (acc.status !== 'active') throw new Error('Linked account must be active');

  const clash = await store.findOne('upi_profiles', { upi_id: cleanVpa });
  if (clash && clash.user_id !== user.id) {
    throw new Error('This UPI ID is already registered to another customer');
  }

  const existing = await store.findOne('upi_profiles', { user_id: user.id });
  const pinHash = upiPin ? hashPassword(String(upiPin)) : existing?.upi_pin_hash || null;
  if (upiPin && !/^\d{4,6}$/.test(String(upiPin))) {
    throw new Error('UPI PIN must be 4 to 6 digits');
  }

  if (existing) {
    await store.update('upi_profiles', { user_id: user.id }, {
      upi_id: cleanVpa,
      linked_account_id: acc.id,
      upi_pin_hash: pinHash
    });
  } else {
    await store.insert('upi_profiles', {
      user_id: user.id,
      upi_id: cleanVpa,
      linked_account_id: acc.id,
      upi_pin_hash: pinHash,
      status: 'active',
      created_at: new Date().toISOString()
    });
  }

  await writeAuditLog(store, {
    actorUserId: user.id,
    actorEmail: user.email,
    actorRole: user.role,
    action: 'UPI_PROFILE_UPDATED',
    targetType: 'upi',
    targetId: cleanVpa,
    details: `Linked UPI ${cleanVpa} to account ${acc.account_number}`
  });

  return await store.findOne('upi_profiles', { user_id: user.id });
}

export async function resolveUpiOrMobileRecipient(identifier) {
  const raw = String(identifier || '').trim();
  if (!raw) throw new Error('Enter a UPI ID or mobile number');

  if (raw.includes('@')) {
    const profile = await store.findOne('upi_profiles', { upi_id: raw.toLowerCase(), status: 'active' });
    if (profile) {
      const acc = await store.findOne('accounts', { id: profile.linked_account_id, is_internal_gl: 0 });
      const owner = await store.findOne('users', { id: profile.user_id });
      if (!acc || !owner) throw new Error('Recipient UPI account not active');
      return { upiId: profile.upi_id, user: owner, account: acc };
    }
    const merchant = await store.findOne('merchants', { qr_vpa: raw.toLowerCase(), status: 'active' });
    if (merchant) {
      const acc = await store.findOne('accounts', { id: merchant.account_id, is_internal_gl: 0 });
      const owner = await store.findOne('users', { id: merchant.owner_user_id });
      return { upiId: merchant.qr_vpa, user: owner, account: acc, merchant };
    }
    throw new Error(`No active UPI ID found for ${raw}`);
  }

  const digits = raw.replace(/\D/g, '').slice(-10);
  if (digits.length < 10) throw new Error('Enter a valid 10-digit mobile number or UPI ID');
  const users = await store.findMany('users', { role: 'customer' });
  const matchedUser = users.find((u) => String(u.phone || '').replace(/\D/g, '').endsWith(digits));
  if (!matchedUser) throw new Error('No Meridian customer found with that mobile number');

  const profile = await store.findOne('upi_profiles', { user_id: matchedUser.id, status: 'active' });
  let acc = profile ? await store.findOne('accounts', { id: profile.linked_account_id, is_internal_gl: 0 }) : null;
  if (!acc) {
    const accs = await store.findMany('accounts', { user_id: matchedUser.id, is_internal_gl: 0, status: 'active' });
    acc = accs.find((a) => a.currency === 'INR') || accs[0];
  }
  if (!acc) throw new Error('Recipient has no active account');
  return { upiId: profile?.upi_id || `${digits}@meridian`, user: matchedUser, account: acc };
}

export async function executeUpiPayment({ actorUser, recipientIdentifier, amountCents, note = '', upiPin = '' }) {
  const senderProfile = await store.findOne('upi_profiles', { user_id: actorUser.id });
  if (!senderProfile) throw new Error('Create your Meridian UPI ID first before sending UPI payments');
  if (senderProfile.upi_pin_hash) {
    await verifyUserPinOrPass(store, actorUser.id, upiPin, 'upi_pin_hash', senderProfile.upi_pin_hash);
  }

  const target = await resolveUpiOrMobileRecipient(recipientIdentifier);
  if (target.account.id === senderProfile.linked_account_id) {
    throw new Error('Cannot send UPI payment to the same linked account');
  }

  const txn = await transferMoney({
    actorUser,
    fromAccountId: senderProfile.linked_account_id,
    toAccountNumber: target.account.account_number,
    amountCents,
    rail: 'UPI',
    description: note?.trim() || `UPI to ${target.upiId}`
  });

  if (target.merchant && txn.status === 'completed') {
    await store.update('merchants', { id: target.merchant.id }, {
      total_volume_cents: Number(target.merchant.total_volume_cents || 0) + amountCents
    });
  }

  return { transaction: txn, recipient: { name: target.user.full_name, upiId: target.upiId } };
}

/**
 * Fixed Deposits (FD) & Recurring Deposits (RD)
 */
export function calculateFdMaturity({ principalCents, annualRateBps, tenureMonths }) {
  const years = tenureMonths / 12;
  const r = annualRateBps / 10000;
  // Quarterly compounding like Indian commercial banks
  const maturity = Math.round(principalCents * Math.pow(1 + r / 4, 4 * years));
  return maturity;
}

export async function bookFixedDeposit({ actorUser, fundingAccountId, principalCents, tenureMonths, isSeniorCitizen = false, autoRenew = false, maturityAction = 'credit_account' }) {
  if (!Number.isInteger(principalCents) || principalCents < 100000) {
    throw new Error('Minimum Fixed Deposit principal is ₹1,000 (or 1,000 minor units)');
  }
  if (![3, 6, 12, 24, 36, 60].includes(Number(tenureMonths))) {
    throw new Error('Tenure must be 3, 6, 12, 24, 36, or 60 months');
  }

  return await withTransaction(async (tx) => {
    const acc = await tx.findOne('accounts', { id: Number(fundingAccountId), user_id: actorUser.id, is_internal_gl: 0 });
    if (!acc || acc.status !== 'active') throw new Error('Active funding account required');
    if (Number(acc.available_cents) < principalCents) {
      throw new Error(`Insufficient balance. Available: ${formatMoney(acc.available_cents, acc.currency)}`);
    }

    const baseBps = Number(tenureMonths) >= 36 ? 725 : Number(tenureMonths) >= 12 ? 685 : 610;
    const rateBps = baseBps + (isSeniorCitizen ? 50 : 0);
    const maturityCents = calculateFdMaturity({ principalCents, annualRateBps: rateBps, tenureMonths: Number(tenureMonths) });

    const fdLiabilityGl = await ensureSystemGLAccount(tx, {
      accountNumber: `GL-FD-${acc.currency}`,
      accountType: 'gl_liability',
      accountName: `Fixed Deposit Liability (${acc.currency})`,
      currency: acc.currency
    });

    const now = new Date();
    const maturesAt = new Date(now);
    maturesAt.setMonth(maturesAt.getMonth() + Number(tenureMonths));
    const tdNumber = `FD-${Date.now().toString().slice(-6)}-${crypto.randomInt(100, 999)}`;
    const refId = generateReferenceId('FDB');

    const txn = await tx.insert('transactions', {
      reference_id: refId,
      type: 'fd_booking',
      rail: 'CORE_FD',
      from_account_id: acc.id,
      to_account_id: fdLiabilityGl.id,
      currency: acc.currency,
      amount_cents: principalCents,
      target_currency: acc.currency,
      target_amount_cents: principalCents,
      fx_rate: 1.0,
      fee_cents: 0,
      status: 'completed',
      description: `Fixed Deposit ${tdNumber} (${tenureMonths}M @ ${(rateBps / 100).toFixed(2)}% p.a.)`,
      initiated_by_user_id: actorUser.id,
      created_at: now.toISOString(),
      settled_at: now.toISOString()
    });

    await postDoubleEntry(tx, {
      transactionId: txn.id,
      debitAccountId: acc.id,
      creditAccountId: fdLiabilityGl.id,
      amountCents: principalCents,
      createdAt: now.toISOString()
    });

    const fd = await tx.insert('fixed_deposits', {
      user_id: actorUser.id,
      funding_account_id: acc.id,
      td_number: tdNumber,
      principal_cents: principalCents,
      currency: acc.currency,
      interest_rate_bps: rateBps,
      tenure_months: Number(tenureMonths),
      is_senior_citizen: isSeniorCitizen ? 1 : 0,
      auto_renew: autoRenew ? 1 : 0,
      maturity_action: maturityAction,
      maturity_amount_cents: maturityCents,
      status: 'active',
      starts_at: now.toISOString(),
      matures_at: maturesAt.toISOString()
    });

    await notifyUser(tx, {
      userId: actorUser.id,
      title: 'Fixed Deposit Opened',
      message: `${tdNumber} booked for ${formatMoney(principalCents, acc.currency)} @ ${(rateBps / 100).toFixed(2)}% p.a.`,
      severity: 'success'
    });

    return { fd, transaction: txn };
  });
}

export async function closeFixedDeposit({ actorUser, fdId }) {
  return await withTransaction(async (tx) => {
    const fd = await tx.findOne('fixed_deposits', { id: Number(fdId), user_id: actorUser.id });
    if (!fd) throw new Error('Fixed Deposit not found');
    if (fd.status !== 'active') throw new Error('Fixed Deposit is already closed');

    const acc = await tx.findOne('accounts', { id: fd.funding_account_id, is_internal_gl: 0 });
    if (!acc || acc.status !== 'active') throw new Error('Linked payout account must be active');

    const now = new Date();
    const isMatured = now >= new Date(fd.matures_at);
    const elapsedDays = Math.max(1, Math.floor((now - new Date(fd.starts_at)) / 86400000));
    const effectiveBps = isMatured ? fd.interest_rate_bps : Math.max(300, fd.interest_rate_bps - 100);
    const accruedInterest = isMatured
      ? Number(fd.maturity_amount_cents) - Number(fd.principal_cents)
      : Math.round(Number(fd.principal_cents) * (effectiveBps / 10000) * (elapsedDays / 365));

    const fdLiabilityGl = await ensureSystemGLAccount(tx, {
      accountNumber: `GL-FD-${fd.currency}`,
      accountType: 'gl_liability',
      accountName: `Fixed Deposit Liability (${fd.currency})`,
      currency: fd.currency
    });
    const intExpGl = await ensureSystemGLAccount(tx, {
      accountNumber: `GL-INT-EXP-${fd.currency}`,
      accountType: 'gl_expense',
      accountName: `Deposit Interest Expense (${fd.currency})`,
      currency: fd.currency
    });

    const totalPayout = Number(fd.principal_cents) + Math.max(0, accruedInterest);
    const refId = generateReferenceId('FDP');
    const txn = await tx.insert('transactions', {
      reference_id: refId,
      type: 'fd_payout',
      rail: 'CORE_FD',
      from_account_id: fdLiabilityGl.id,
      to_account_id: acc.id,
      currency: fd.currency,
      amount_cents: totalPayout,
      target_currency: fd.currency,
      target_amount_cents: totalPayout,
      fx_rate: 1.0,
      fee_cents: 0,
      status: 'completed',
      description: `${isMatured ? 'FD Maturity' : 'Premature FD Closure'} ${fd.td_number} (+${formatMoney(accruedInterest, fd.currency)} int.)`,
      initiated_by_user_id: actorUser.id,
      created_at: now.toISOString(),
      settled_at: now.toISOString()
    });

    await postDoubleEntry(tx, {
      transactionId: txn.id,
      debitAccountId: fdLiabilityGl.id,
      creditAccountId: acc.id,
      amountCents: Number(fd.principal_cents),
      createdAt: now.toISOString()
    });

    if (accruedInterest > 0) {
      await postDoubleEntry(tx, {
        transactionId: txn.id,
        debitAccountId: intExpGl.id,
        creditAccountId: acc.id,
        amountCents: accruedInterest,
        createdAt: now.toISOString()
      });
    }

    await tx.update('fixed_deposits', { id: fd.id }, {
      status: isMatured ? 'matured' : 'premature_closed',
      closed_at: now.toISOString()
    });

    return { payoutCents: totalPayout, interestCents: accruedInterest, transaction: txn };
  });
}

export async function openRecurringDeposit({ actorUser, fundingAccountId, monthlyInstallmentCents, tenureMonths }) {
  if (!Number.isInteger(monthlyInstallmentCents) || monthlyInstallmentCents < 50000) {
    throw new Error('Minimum RD monthly installment is ₹500 (or 500 minor units)');
  }
  return await withTransaction(async (tx) => {
    const acc = await tx.findOne('accounts', { id: Number(fundingAccountId), user_id: actorUser.id, is_internal_gl: 0 });
    if (!acc || acc.status !== 'active') throw new Error('Active funding account required');
    if (Number(acc.available_cents) < monthlyInstallmentCents) {
      throw new Error('Insufficient balance for first RD installment');
    }

    const rdGl = await ensureSystemGLAccount(tx, {
      accountNumber: `GL-RD-${acc.currency}`,
      accountType: 'gl_liability',
      accountName: `Recurring Deposit Liability (${acc.currency})`,
      currency: acc.currency
    });

    const now = new Date();
    const nextDue = new Date(now);
    nextDue.setMonth(nextDue.getMonth() + 1);
    const maturesAt = new Date(now);
    maturesAt.setMonth(maturesAt.getMonth() + Number(tenureMonths));
    const rdNumber = `RD-${Date.now().toString().slice(-6)}-${crypto.randomInt(100, 999)}`;

    const txn = await tx.insert('transactions', {
      reference_id: generateReferenceId('RDI'),
      type: 'rd_installment',
      rail: 'CORE_RD',
      from_account_id: acc.id,
      to_account_id: rdGl.id,
      currency: acc.currency,
      amount_cents: monthlyInstallmentCents,
      target_currency: acc.currency,
      target_amount_cents: monthlyInstallmentCents,
      fx_rate: 1.0,
      fee_cents: 0,
      status: 'completed',
      description: `RD Opening Installment ${rdNumber}`,
      initiated_by_user_id: actorUser.id,
      created_at: now.toISOString(),
      settled_at: now.toISOString()
    });

    await postDoubleEntry(tx, {
      transactionId: txn.id,
      debitAccountId: acc.id,
      creditAccountId: rdGl.id,
      amountCents: monthlyInstallmentCents,
      createdAt: now.toISOString()
    });

    const rd = await tx.insert('recurring_deposits', {
      user_id: actorUser.id,
      funding_account_id: acc.id,
      rd_number: rdNumber,
      monthly_installment_cents: monthlyInstallmentCents,
      currency: acc.currency,
      interest_rate_bps: 675,
      tenure_months: Number(tenureMonths),
      installments_paid: 1,
      total_deposited_cents: monthlyInstallmentCents,
      status: 'active',
      next_due_at: nextDue.toISOString(),
      matures_at: maturesAt.toISOString(),
      created_at: now.toISOString()
    });

    return { rd, transaction: txn };
  });
}

/**
 * Loans & EMI Engine
 */
export function computeEmiCents(principalCents, annualRateBps, tenureMonths) {
  const r = annualRateBps / 10000 / 12;
  if (r <= 0) return Math.ceil(principalCents / tenureMonths);
  const pow = Math.pow(1 + r, tenureMonths);
  return Math.round((principalCents * r * pow) / (pow - 1));
}

export async function applyForLoan({ actorUser, accountId, loanType, principalCents, tenureMonths, purpose = '' }) {
  if (!['personal', 'home', 'vehicle', 'education'].includes(loanType)) {
    throw new Error('Loan type must be personal, home, vehicle, or education');
  }
  if (!Number.isInteger(principalCents) || principalCents < 1000000) {
    throw new Error('Minimum loan principal is ₹10,000');
  }
  const acc = await store.findOne('accounts', { id: Number(accountId), user_id: actorUser.id, is_internal_gl: 0 });
  if (!acc || acc.status !== 'active') throw new Error('Active disbursement account required');

  const rateMap = { home: 865, education: 925, vehicle: 975, personal: 1190 };
  const rateBps = rateMap[loanType];
  const emiCents = computeEmiCents(principalCents, rateBps, Number(tenureMonths));
  const sec = await getOrCreateUserSecurity(store, actorUser.id);
  const loanNumber = `LN-${Date.now().toString().slice(-6)}-${crypto.randomInt(100, 999)}`;

  const loan = await store.insert('loans', {
    user_id: actorUser.id,
    account_id: acc.id,
    loan_number: loanNumber,
    loan_type: loanType,
    principal_cents: principalCents,
    outstanding_cents: principalCents,
    interest_rate_bps: rateBps,
    tenure_months: Number(tenureMonths),
    emi_cents: emiCents,
    emis_paid: 0,
    credit_score_snapshot: sec.credit_score || 765,
    status: 'applied',
    purpose: purpose.trim() || `${loanType.toUpperCase()} Loan Application`,
    created_at: new Date().toISOString()
  });

  await writeAuditLog(store, {
    actorUserId: actorUser.id,
    actorEmail: actorUser.email,
    actorRole: actorUser.role,
    action: 'LOAN_APPLIED',
    targetType: 'loan',
    targetId: loanNumber,
    details: `Applied for ${formatMoney(principalCents, acc.currency)} ${loanType} loan (${tenureMonths}M)`
  });

  return loan;
}

export async function reviewLoanApplication({ actorUser, loanId, decision }) {
  if (!['approve', 'reject'].includes(decision)) throw new Error('Decision must be approve or reject');
  return await withTransaction(async (tx) => {
    const loan = await tx.findOne('loans', { id: Number(loanId) });
    if (!loan) throw new Error('Loan application not found');
    if (loan.status !== 'applied') throw new Error(`Loan is already ${loan.status}`);

    const now = new Date().toISOString();
    if (decision === 'reject') {
      await tx.update('loans', { id: loan.id }, { status: 'rejected', reviewed_by_user_id: actorUser.id });
      await notifyUser(tx, {
        userId: loan.user_id,
        title: 'Loan Application Declined',
        message: `Your loan application ${loan.loan_number} was not approved.`,
        severity: 'warn'
      });
      return await tx.findOne('loans', { id: loan.id });
    }

    const acc = await tx.findOne('accounts', { id: loan.account_id, is_internal_gl: 0 });
    if (!acc || acc.status !== 'active') throw new Error('Target customer account is not active');

    const loanPortfolioGl = await ensureSystemGLAccount(tx, {
      accountNumber: `GL-LOAN-${acc.currency}`,
      accountType: 'gl_asset',
      accountName: `Loan Asset Portfolio (${acc.currency})`,
      currency: acc.currency
    });

    const txn = await tx.insert('transactions', {
      reference_id: generateReferenceId('LND'),
      type: 'loan_disbursement',
      rail: 'CORE_LOAN',
      from_account_id: loanPortfolioGl.id,
      to_account_id: acc.id,
      currency: acc.currency,
      amount_cents: Number(loan.principal_cents),
      target_currency: acc.currency,
      target_amount_cents: Number(loan.principal_cents),
      fx_rate: 1.0,
      fee_cents: 0,
      status: 'completed',
      description: `Loan Disbursement ${loan.loan_number} (${loan.loan_type})`,
      initiated_by_user_id: actorUser.id,
      reviewed_by_user_id: actorUser.id,
      created_at: now,
      settled_at: now
    });

    await postDoubleEntry(tx, {
      transactionId: txn.id,
      debitAccountId: loanPortfolioGl.id,
      creditAccountId: acc.id,
      amountCents: Number(loan.principal_cents),
      createdAt: now
    });

    await tx.update('loans', { id: loan.id }, {
      status: 'active',
      reviewed_by_user_id: actorUser.id,
      disbursed_at: now
    });

    await notifyUser(tx, {
      userId: loan.user_id,
      title: 'Loan Disbursed',
      message: `${formatMoney(loan.principal_cents, acc.currency)} disbursed for ${loan.loan_number}.`,
      severity: 'success'
    });

    return await tx.findOne('loans', { id: loan.id });
  });
}

export async function repayLoanEmi({ actorUser, loanId, foreclose = false }) {
  return await withTransaction(async (tx) => {
    const loan = await tx.findOne('loans', { id: Number(loanId), user_id: actorUser.id });
    if (!loan || loan.status !== 'active') throw new Error('Active loan not found');

    const acc = await tx.findOne('accounts', { id: loan.account_id, is_internal_gl: 0 });
    if (!acc || acc.status !== 'active') throw new Error('Linked repayment account must be active');

    const payCents = foreclose ? Number(loan.outstanding_cents) : Math.min(Number(loan.emi_cents), Number(loan.outstanding_cents));
    if (Number(acc.available_cents) < payCents) {
      throw new Error(`Insufficient balance for loan payment (${formatMoney(payCents, acc.currency)})`);
    }

    const loanPortfolioGl = await ensureSystemGLAccount(tx, {
      accountNumber: `GL-LOAN-${acc.currency}`,
      accountType: 'gl_asset',
      accountName: `Loan Asset Portfolio (${acc.currency})`,
      currency: acc.currency
    });

    const now = new Date().toISOString();
    const txn = await tx.insert('transactions', {
      reference_id: generateReferenceId('EMI'),
      type: 'loan_repayment',
      rail: 'CORE_LOAN',
      from_account_id: acc.id,
      to_account_id: loanPortfolioGl.id,
      currency: acc.currency,
      amount_cents: payCents,
      target_currency: acc.currency,
      target_amount_cents: payCents,
      fx_rate: 1.0,
      fee_cents: 0,
      status: 'completed',
      description: `${foreclose ? 'Loan Foreclosure' : `EMI #${Number(loan.emis_paid) + 1}`} — ${loan.loan_number}`,
      initiated_by_user_id: actorUser.id,
      created_at: now,
      settled_at: now
    });

    await postDoubleEntry(tx, {
      transactionId: txn.id,
      debitAccountId: acc.id,
      creditAccountId: loanPortfolioGl.id,
      amountCents: payCents,
      createdAt: now
    });

    const nextOutstanding = Math.max(0, Number(loan.outstanding_cents) - payCents);
    await tx.update('loans', { id: loan.id }, {
      outstanding_cents: nextOutstanding,
      emis_paid: Number(loan.emis_paid) + 1,
      status: nextOutstanding === 0 ? 'closed' : 'active'
    });

    return { loan: await tx.findOne('loans', { id: loan.id }), transaction: txn };
  });
}

/**
 * BBPS Utility Bill Payment
 */
export async function payUtilityBill({ actorUser, accountId, category, billerName, consumerNumber, amountCents, isAutopay = false }) {
  if (!Number.isInteger(amountCents) || amountCents <= 0) throw new Error('Valid positive bill amount required');
  return await withTransaction(async (tx) => {
    const acc = await tx.findOne('accounts', { id: Number(accountId), user_id: actorUser.id, is_internal_gl: 0 });
    if (!acc || acc.status !== 'active') throw new Error('Active payment account required');
    if (Number(acc.available_cents) < amountCents) {
      throw new Error(`Insufficient balance. Available: ${formatMoney(acc.available_cents, acc.currency)}`);
    }

    const billerGl = await ensureSystemGLAccount(tx, {
      accountNumber: `GL-BBPS-${acc.currency}`,
      accountType: 'gl_asset',
      accountName: `BBPS Biller Clearing (${acc.currency})`,
      currency: acc.currency
    });

    const now = new Date();
    const txn = await tx.insert('transactions', {
      reference_id: generateReferenceId('BBP'),
      type: 'bill_payment',
      rail: 'BBPS',
      from_account_id: acc.id,
      to_account_id: billerGl.id,
      currency: acc.currency,
      amount_cents: amountCents,
      target_currency: acc.currency,
      target_amount_cents: amountCents,
      fx_rate: 1.0,
      fee_cents: 0,
      status: 'completed',
      description: `BBPS ${category.toUpperCase()} — ${billerName} (${consumerNumber})`,
      initiated_by_user_id: actorUser.id,
      created_at: now.toISOString(),
      settled_at: now.toISOString()
    });

    await postDoubleEntry(tx, {
      transactionId: txn.id,
      debitAccountId: acc.id,
      creditAccountId: billerGl.id,
      amountCents,
      createdAt: now.toISOString()
    });

    const nextRun = isAutopay ? new Date(now.getTime() + 30 * 86400000).toISOString() : null;
    const bill = await tx.insert('bill_payments', {
      user_id: actorUser.id,
      account_id: acc.id,
      category,
      biller_name: billerName.trim(),
      consumer_number: consumerNumber.trim(),
      amount_cents: amountCents,
      is_autopay: isAutopay ? 1 : 0,
      frequency: isAutopay ? 'monthly' : 'once',
      next_run_at: nextRun,
      status: 'completed',
      transaction_id: txn.id,
      created_at: now.toISOString()
    });

    return { bill, transaction: txn };
  });
}

/**
 * ATM Cash Withdrawal Simulation
 */
export async function executeAtmWithdrawal({ actorUser, cardId, atmId, amountCents }) {
  if (!Number.isInteger(amountCents) || amountCents <= 0) throw new Error('Enter a positive ATM withdrawal amount');
  return await withTransaction(async (tx) => {
    const card = await tx.findOne('cards', { id: Number(cardId), user_id: actorUser.id });
    if (!card || card.status !== 'active') throw new Error('Card must be active for ATM withdrawal');

    const acc = await tx.findOne('accounts', { id: card.account_id, is_internal_gl: 0 });
    if (!acc || acc.status !== 'active') throw new Error('Linked account is not active');

    const ctrl = await safeStore(() => tx.findOne('card_controls', { card_id: card.id }), null);
    const atmLimit = Number(ctrl?.atm_limit_cents || card.daily_spend_limit_cents || 5000000);
    if (amountCents > atmLimit) {
      throw new Error(`Amount exceeds card ATM withdrawal limit (${formatMoney(atmLimit, acc.currency)})`);
    }
    if (Number(acc.available_cents) < amountCents) {
      throw new Error(`Insufficient balance. Available: ${formatMoney(acc.available_cents, acc.currency)}`);
    }

    const atm = await tx.findOne('atms', { id: Number(atmId) });
    if (!atm || atm.status === 'offline') throw new Error('Selected ATM is currently offline');
    if (Number(atm.cash_available_cents) < amountCents) throw new Error('Selected ATM has insufficient cash notes');

    const vaultAcc = await ensureCurrencyVaultAccount(tx, acc.currency);
    const now = new Date().toISOString();
    const txn = await tx.insert('transactions', {
      reference_id: generateReferenceId('ATM'),
      type: 'atm_withdrawal',
      rail: 'ATM_SWITCH',
      from_account_id: acc.id,
      to_account_id: vaultAcc.id,
      currency: acc.currency,
      amount_cents: amountCents,
      target_currency: acc.currency,
      target_amount_cents: amountCents,
      fx_rate: 1.0,
      fee_cents: 0,
      status: 'completed',
      description: `ATM Cash Withdrawal — ${atm.atm_code} (${atm.location_name})`,
      initiated_by_user_id: actorUser.id,
      created_at: now,
      settled_at: now
    });

    await postDoubleEntry(tx, {
      transactionId: txn.id,
      debitAccountId: acc.id,
      creditAccountId: vaultAcc.id,
      amountCents,
      createdAt: now
    });

    const remainingCash = Number(atm.cash_available_cents) - amountCents;
    await tx.update('atms', { id: atm.id }, {
      cash_available_cents: remainingCash,
      status: remainingCash < 5000000 ? 'low_cash' : 'online',
      updated_at: now
    });

    return { transaction: txn, atmRemainingCents: remainingCash };
  });
}

/**
 * Customer Spending Analytics & AI Assistant Response
 */
export async function getCustomerAnalytics(userId) {
  const accounts = await store.findMany('accounts', { user_id: userId, is_internal_gl: 0 });
  const myIds = new Set(accounts.map((a) => a.id));
  const { map: ratesToInr } = await getFxRatesMap(store);

  const txns = myIds.size > 0
    ? (await store.findMany('transactions', {}, { orderBy: 'created_at', ascending: false, limit: 300 }))
        .filter((t) => myIds.has(t.from_account_id) || myIds.has(t.to_account_id))
    : [];

  let incomeInr = 0;
  let expenseInr = 0;
  const byCategory = {};

  for (const t of txns) {
    if (t.status !== 'completed') continue;
    const isOut = myIds.has(t.from_account_id) && !myIds.has(t.to_account_id);
    const isIn = myIds.has(t.to_account_id) && !myIds.has(t.from_account_id);
    const inr = convertMinor(Number(t.amount_cents || 0), t.currency || 'INR', 'INR', ratesToInr);
    if (isIn) incomeInr += inr;
    if (isOut) {
      expenseInr += inr;
      const cat =
        t.type === 'bill_payment'
          ? 'Utility & BBPS Bills'
          : t.type === 'loan_repayment'
          ? 'Loan EMIs'
          : t.type === 'fd_booking' || t.type === 'rd_installment'
          ? 'FD / RD Investments'
          : t.type === 'atm_withdrawal' || t.type === 'teller_withdrawal'
          ? 'Cash Withdrawals'
          : t.rail === 'UPI'
          ? 'UPI Payments'
          : 'Transfers & Wire';
      byCategory[cat] = (byCategory[cat] || 0) + inr;
    }
  }

  const netBalancesInr = accounts.reduce(
    (s, a) => s + convertMinor(Number(a.balance_cents || 0), a.currency, 'INR', ratesToInr),
    0
  );
  const fds = await safeStore(() => store.findMany('fixed_deposits', { user_id: userId, status: 'active' }), []);
  const fdTotalInr = fds.reduce((s, f) => s + convertMinor(Number(f.principal_cents || 0), f.currency, 'INR', ratesToInr), 0);
  const loans = await safeStore(() => store.findMany('loans', { user_id: userId, status: 'active' }), []);
  const loanDebtInr = loans.reduce((s, l) => s + Number(l.outstanding_cents || 0), 0);

  return {
    incomeInrCents: incomeInr,
    expenseInrCents: expenseInr,
    netWorthInrCents: netBalancesInr + fdTotalInr - loanDebtInr,
    fdTotalInrCents: fdTotalInr,
    loanDebtInrCents: loanDebtInr,
    spendingByCategory: Object.entries(byCategory).map(([category, amountCents]) => ({ category, amountCents }))
  };
}

export async function answerBankingAssistant(user, question) {
  const q = String(question || '').trim().toLowerCase();
  const analytics = await getCustomerAnalytics(user.id);
  const accounts = await store.findMany('accounts', { user_id: user.id, is_internal_gl: 0 });
  const sec = await getOrCreateUserSecurity(store, user.id);

  if (q.includes('balance') || q.includes('net worth') || q.includes('money')) {
    const lines = accounts.map((a) => `• ${a.account_name} (${a.account_number}): ${formatMoney(a.balance_cents, a.currency)}`);
    return `You currently hold ${accounts.length} account(s) with a net worth of ${formatMoney(analytics.netWorthInrCents, 'INR')}:\n${lines.join('\n')}`;
  }
  if (q.includes('spend') || q.includes('expense') || q.includes('income')) {
    const top = analytics.spendingByCategory.sort((a, b) => b.amountCents - a.amountCents).slice(0, 3);
    const breakdown = top.length > 0 ? top.map((c) => `• ${c.category}: ${formatMoney(c.amountCents, 'INR')}`).join('\n') : 'No outgoing expenses recorded yet.';
    return `Monthly cashflow summary — Credits: ${formatMoney(analytics.incomeInrCents, 'INR')}, Outflows: ${formatMoney(analytics.expenseInrCents, 'INR')}.\nTop categories:\n${breakdown}`;
  }
  if (q.includes('loan') || q.includes('credit') || q.includes('score') || q.includes('eligib')) {
    const maxLoan = Math.max(5000000, Math.round(analytics.netWorthInrCents * 2));
    return `Your simulated Credit Bureau score is ${sec.credit_score}/900. Based on your profile and net worth (${formatMoney(analytics.netWorthInrCents, 'INR')}), estimated pre-qualified loan eligibility is up to ${formatMoney(maxLoan, 'INR')}. You can apply directly in the FD, RD & Loans tab.`;
  }
  if (q.includes('fd') || q.includes('deposit') || q.includes('interest')) {
    return `Meridian offers Fixed Deposits starting from ₹1,000 at 6.10%–7.25% p.a. (+0.50% Senior Citizen bonus) and Recurring Deposits at 6.75% p.a. Open one anytime under FD, RD & Loans.`;
  }
  return `Here is a quick snapshot for ${user.full_name}: Net worth ${formatMoney(analytics.netWorthInrCents, 'INR')}, Credit Score ${sec.credit_score}, Active Accounts ${accounts.length}. Ask me about your balances, spending breakdown, FD rates, or loan eligibility — all financial transfers require your explicit confirmation in the portal.`;
}
