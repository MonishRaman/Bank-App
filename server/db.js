import crypto from 'node:crypto';
import { store, withTransaction } from './store.js';
import { CURRENCY_LIST, getCurrencyMeta } from '../shared/currencies.js';

export function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password, storedHash) {
  const [salt, key] = String(storedHash || '').split(':');
  if (!salt || !key) return false;
  const derived = crypto.scryptSync(password, salt, 64);
  const keyBuf = Buffer.from(key, 'hex');
  if (derived.length !== keyBuf.length) return false;
  return crypto.timingSafeEqual(derived, keyBuf);
}

function computeLuhnCheckDigit(digits) {
  let sum = 0;
  let shouldDouble = true;
  for (let i = digits.length - 1; i >= 0; i--) {
    let digit = Number(digits[i]);
    if (shouldDouble) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
    shouldDouble = !shouldDouble;
  }
  return String((10 - (sum % 10)) % 10);
}

/**
 * Generates a unique 12-digit Indian core bank account number ONCE at creation.
 * Format: 91 (India Bank Prefix) + 2-digit branch code + 7 random digits + 1 Luhn check digit
 */
export async function generateUniqueAccountNumber(txStore = store, branchCode = '01') {
  const normalizedBranch = String(branchCode).padStart(2, '0').slice(0, 2);
  for (let attempt = 0; attempt < 25; attempt++) {
    const randNum = crypto.randomInt(1000000, 9999999);
    const body = `91${normalizedBranch}${randNum}`;
    const checkDigit = computeLuhnCheckDigit(body);
    const candidate = `${body}${checkDigit}`;
    const existing = await txStore.findOne('accounts', { account_number: candidate });
    if (!existing) return candidate;
  }
  throw new Error('Unable to generate unique account number');
}

/**
 * Generates a unique 16-digit Luhn-valid virtual debit card number (RuPay / Visa BIN).
 */
export async function generateUniqueCardNumber(txStore = store, currency = 'INR') {
  const bin = currency === 'INR' ? '6521' : '4532'; // 6521 = RuPay BIN, 4532 = Visa Global BIN
  for (let attempt = 0; attempt < 25; attempt++) {
    const p1 = crypto.randomInt(1000, 9999);
    const p2 = crypto.randomInt(1000, 9999);
    const p3 = crypto.randomInt(100, 999);
    const body = `${bin}${p1}${p2}${p3}`;
    const checkDigit = computeLuhnCheckDigit(body);
    const candidate = `${body}${checkDigit}`;
    const existing = await txStore.findOne('cards', { card_number: candidate });
    if (!existing) return candidate;
  }
  throw new Error('Unable to generate unique card number');
}

export function generateReferenceId(prefix = 'TXN') {
  const datePart = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const randPart = crypto.randomBytes(3).toString('hex').toUpperCase();
  return `${prefix}-${datePart}-${randPart}`;
}

export function isDebitNormalAccount(accountType) {
  return accountType === 'gl_asset' || accountType === 'gl_expense';
}

export async function writeAuditLog(
  txStore = store,
  { actorUserId = null, actorEmail = 'system', actorRole = 'system', action, targetType = null, targetId = null, details = null }
) {
  await txStore.insert('audit_logs', {
    actor_user_id: actorUserId,
    actor_email: actorEmail,
    actor_role: actorRole,
    action,
    target_type: targetType,
    target_id: targetId != null ? String(targetId) : null,
    details: details != null ? (typeof details === 'string' ? details : JSON.stringify(details)) : null,
    created_at: new Date().toISOString()
  });
}

export async function postDoubleEntry(txStore, { transactionId, debitAccountId, creditAccountId, amountCents, createdAt }) {
  if (amountCents <= 0) throw new Error('Ledger amount must be positive');

  const debitAcc = await txStore.findOne('accounts', { id: debitAccountId });
  const creditAcc = await txStore.findOne('accounts', { id: creditAccountId });
  if (!debitAcc || !creditAcc) throw new Error('Invalid ledger account reference');
  if (debitAcc.currency !== creditAcc.currency) {
    throw new Error(`Currency mismatch in ledger leg: ${debitAcc.currency} vs ${creditAcc.currency}`);
  }

  const debitDelta = isDebitNormalAccount(debitAcc.account_type) ? amountCents : -amountCents;
  const newDebitBal = Number(debitAcc.balance_cents) + debitDelta;
  const newDebitAvail = Number(debitAcc.available_cents) + debitDelta;
  await txStore.update('accounts', { id: debitAcc.id }, {
    balance_cents: newDebitBal,
    available_cents: newDebitAvail
  });
  await txStore.insert('ledger_entries', {
    transaction_id: transactionId,
    account_id: debitAcc.id,
    currency: debitAcc.currency,
    entry_type: 'debit',
    amount_cents: amountCents,
    balance_after_cents: newDebitBal,
    created_at: createdAt
  });

  const creditDelta = isDebitNormalAccount(creditAcc.account_type) ? -amountCents : amountCents;
  const newCreditBal = Number(creditAcc.balance_cents) + creditDelta;
  const newCreditAvail = Number(creditAcc.available_cents) + creditDelta;
  await txStore.update('accounts', { id: creditAcc.id }, {
    balance_cents: newCreditBal,
    available_cents: newCreditAvail
  });
  await txStore.insert('ledger_entries', {
    transaction_id: transactionId,
    account_id: creditAcc.id,
    currency: creditAcc.currency,
    entry_type: 'credit',
    amount_cents: amountCents,
    balance_after_cents: newCreditBal,
    created_at: createdAt
  });
}

export async function issueCardRecord(txStore, { account, user }) {
  const validCurrency = getCurrencyMeta(account.currency).code;
  const cardNumber = await generateUniqueCardNumber(txStore, validCurrency);
  const expYear = String((new Date().getFullYear() + 5) % 100).padStart(2, '0');
  const expMonth = String(new Date().getMonth() + 1).padStart(2, '0');
  const cvv = String(crypto.randomInt(100, 999));

  return await txStore.insert('cards', {
    account_id: account.id,
    user_id: user.id,
    card_number: cardNumber,
    cardholder_name: user.full_name.toUpperCase(),
    network: validCurrency === 'INR' ? 'RuPay Platinum' : 'Visa Global Multi-Currency',
    expiry: `${expMonth}/${expYear}`,
    cvv,
    status: 'active',
    daily_spend_limit_cents: validCurrency === 'INR' ? 10000000 : 250000,
    created_at: new Date().toISOString()
  });
}

export async function createCustomerAccountRecord(txStore, { userId, branchId, accountType, accountName, currency = 'INR', dailyLimitCents }) {
  const validCurrency = getCurrencyMeta(currency).code;
  let branch = await txStore.findOne('branches', { id: branchId });
  if (!branch) {
    const allBranches = await txStore.findMany('branches', {}, { orderBy: 'id', ascending: true, limit: 1 });
    branch = allBranches[0];
  }
  const accountNumber = await generateUniqueAccountNumber(txStore, branch.code);
  const now = new Date().toISOString();

  const account = await txStore.insert('accounts', {
    user_id: userId,
    branch_id: branch.id,
    account_number: accountNumber,
    account_type: accountType,
    account_name: accountName,
    currency: validCurrency,
    balance_cents: 0,
    available_cents: 0,
    status: 'active',
    daily_limit_cents: dailyLimitCents,
    is_internal_gl: 0,
    created_at: now
  });

  let card = null;
  if (accountType === 'checking' || accountType === 'business' || accountType === 'savings') {
    const user = await txStore.findOne('users', { id: userId });
    card = await issueCardRecord(txStore, { account, user });
  }

  return { account, card };
}

export async function ensureFxClearingAccount(txStore, currency) {
  const code = getCurrencyMeta(currency).code;
  const glNum = `GL-FX-${code}`;
  let existing = await txStore.findOne('accounts', { account_number: glNum, is_internal_gl: 1 });
  if (!existing) {
    existing = await txStore.insert('accounts', {
      user_id: null,
      branch_id: 1,
      account_number: glNum,
      account_type: 'gl_asset',
      account_name: `FX Settlement Position (${code})`,
      currency: code,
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

export async function ensureCurrencyClearingAndVault(txStore, currency) {
  const code = getCurrencyMeta(currency).code;
  const clearingNum = code === 'INR' ? 'GL-EXT-CLEARING' : `GL-EXT-CLEARING-${code}`;
  let acc = await txStore.findOne('accounts', { account_number: clearingNum, is_internal_gl: 1 });
  if (!acc) {
    acc = await txStore.insert('accounts', {
      user_id: null,
      branch_id: 1,
      account_number: clearingNum,
      account_type: 'gl_asset',
      account_name: `External Settlement Clearing (${code})`,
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

export async function seedIfEmpty() {
  try {
    const userCount = await store.count('users');
    if (userCount > 0) return;
  } catch (err) {
    // Table may not exist yet in Supabase before schema.sql is run
    console.warn('Skipping seed check:', err.message);
    return;
  }

  const now = new Date().toISOString();
  const hoursAgo = (h) => new Date(Date.now() - h * 3600 * 1000).toISOString();

  await withTransaction(async (tx) => {
    // 1. Seed Indian Branches
    const b1 = await tx.insert('branches', {
      code: '01',
      name: 'Mumbai Fort HQ Branch',
      ifsc_code: 'MRID0000001',
      routing_number: 'MRID0000001',
      swift_code: 'MRIDINBBMUM',
      city: 'Mumbai, MH',
      created_at: now
    });
    const b2 = await tx.insert('branches', {
      code: '02',
      name: 'Bengaluru Tech Hub Branch',
      ifsc_code: 'MRID0000002',
      routing_number: 'MRID0000002',
      swift_code: 'MRIDINBBBLR',
      city: 'Bengaluru, KA',
      created_at: now
    });
    const b3 = await tx.insert('branches', {
      code: '03',
      name: 'New Delhi Connaught Place',
      ifsc_code: 'MRID0000003',
      routing_number: 'MRID0000003',
      swift_code: 'MRIDINBBDEL',
      city: 'New Delhi, DL',
      created_at: now
    });

    // 2. Seed Bank Settings (INR Paise based!)
    const settings = [
      ['primary_currency', 'INR', 'Primary core banking currency (Indian Rupee)'],
      ['default_daily_limit_cents', '10000000', 'Default daily transfer limit in INR paise (₹1,00,000)'],
      ['verified_daily_limit_cents', '250000000', 'Verified KYC daily transfer limit in INR paise (₹25,00,000)'],
      ['high_value_threshold_cents', '20000000', 'Transfers >= ₹2,00,000 (RTGS tier) require Officer approval'],
      ['wire_fee_cents', '2500', 'RTGS / Priority Wire fee in INR paise (₹25.00)'],
      ['savings_apy_bps', '450', 'Savings annual interest rate in basis points (4.50% p.a.)'],
      ['allow_registrations', 'true', 'Allow online customer self-registration']
    ];
    for (const [key, value, description] of settings) {
      await tx.insert('bank_settings', { key, value, description, updated_at: now }, { returning: false });
    }

    // 3. Seed FX Rates
    for (const cur of CURRENCY_LIST) {
      await tx.insert('fx_rates', {
        currency_code: cur.code,
        rate_to_inr: cur.defaultRateToInr,
        updated_at: now
      }, { returning: false });
    }

    // 4. Seed Core Internal GL Accounts (INR Primary + FX Clearing positions)
    const createGL = (num, type, name, currency = 'INR') =>
      tx.insert('accounts', {
        user_id: null,
        branch_id: b1.id,
        account_number: num,
        account_type: type,
        account_name: name,
        currency,
        balance_cents: 0,
        available_cents: 0,
        status: 'active',
        daily_limit_cents: 999999999999,
        is_internal_gl: 1,
        created_at: now
      });

    const vaultAcc = await createGL('GL-CASH-VAULT', 'gl_asset', 'RBI & Branch Cash Vault (INR)', 'INR');
    const clearingAcc = await createGL('GL-EXT-CLEARING', 'gl_asset', 'NPCI / UPI / IMPS Clearing (INR)', 'INR');
    const equityAcc = await createGL('GL-BANK-CAPITAL', 'gl_liability', 'Bank Paid-In Reserve Capital (INR)', 'INR');
    const feeIncomeAcc = await createGL('GL-FEE-INCOME', 'gl_income', 'RTGS / FX Fee Revenue (INR)', 'INR');
    await createGL('GL-INT-EXPENSE', 'gl_expense', 'Savings Interest Expense (INR)', 'INR');

    for (const cur of CURRENCY_LIST) {
      await ensureFxClearingAccount(tx, cur.code);
    }

    // 5. Seed Users (Admin, Bank Officer, Bank Teller, 3 Indian Customers)
    const admin = await tx.insert('users', {
      email: 'admin@meridianbank.in',
      password_hash: hashPassword('Admin@123'),
      full_name: 'Rajeshwari Iyer',
      phone: '+91-98201-00100',
      role: 'admin',
      status: 'active',
      kyc_status: 'verified',
      dob: '1980-03-14',
      national_id: 'XXXX-XXXX-0100',
      pan_number: 'ABCDE0100A',
      address: 'Nariman Point, Mumbai, MH',
      preferred_currency: 'INR',
      branch_id: b1.id,
      created_at: now
    });

    const officer = await tx.insert('users', {
      email: 'officer@meridianbank.in',
      password_hash: hashPassword('Bank@123'),
      full_name: 'Ananya Deshmukh',
      phone: '+91-98201-00142',
      role: 'bank_officer',
      status: 'active',
      kyc_status: 'verified',
      dob: '1987-08-22',
      national_id: 'XXXX-XXXX-0142',
      pan_number: 'FGHIJ0142B',
      address: 'Fort, Mumbai, MH',
      preferred_currency: 'INR',
      branch_id: b1.id,
      created_at: now
    });

    const teller = await tx.insert('users', {
      email: 'teller@meridianbank.in',
      password_hash: hashPassword('Bank@123'),
      full_name: 'Karthik Rao',
      phone: '+91-98450-00199',
      role: 'bank_teller',
      status: 'active',
      kyc_status: 'verified',
      dob: '1993-11-05',
      national_id: 'XXXX-XXXX-0199',
      pan_number: 'KLMNO0199C',
      address: 'MG Road, Bengaluru, KA',
      preferred_currency: 'INR',
      branch_id: b2.id,
      created_at: now
    });

    const aarav = await tx.insert('users', {
      email: 'aarav@example.in',
      password_hash: hashPassword('Customer@123'),
      full_name: 'Aarav Sharma',
      phone: '+91-98111-44210',
      role: 'customer',
      status: 'active',
      kyc_status: 'verified',
      dob: '1992-06-18',
      national_id: 'XXXX-XXXX-4821',
      pan_number: 'BXZPS4821K',
      address: 'Bandra West, Mumbai, MH',
      preferred_currency: 'INR',
      branch_id: b1.id,
      created_at: hoursAgo(120)
    });

    const vikram = await tx.insert('users', {
      email: 'vikram@example.in',
      password_hash: hashPassword('Customer@123'),
      full_name: 'Vikram Mehta',
      phone: '+91-98452-77890',
      role: 'customer',
      status: 'active',
      kyc_status: 'standard',
      dob: '1989-02-25',
      national_id: 'XXXX-XXXX-9104',
      pan_number: 'DFGPM9104Q',
      address: 'Indiranagar, Bengaluru, KA',
      preferred_currency: 'INR',
      branch_id: b2.id,
      created_at: hoursAgo(96)
    });

    const priya = await tx.insert('users', {
      email: 'priya@example.in',
      password_hash: hashPassword('Customer@123'),
      full_name: 'Priya Nair',
      phone: '+91-98104-66231',
      role: 'customer',
      status: 'active',
      kyc_status: 'verified',
      dob: '1994-12-09',
      national_id: 'XXXX-XXXX-3379',
      pan_number: 'HJLPN3379M',
      address: 'Connaught Place, New Delhi, DL',
      preferred_currency: 'INR',
      branch_id: b3.id,
      created_at: hoursAgo(72)
    });

    // 6. Capitalize Bank Vault with ₹50,00,00,000.00 (50 Crore INR = 50000000000 paise)
    const capTxn = await tx.insert('transactions', {
      reference_id: generateReferenceId('CAP'),
      type: 'capital_injection',
      rail: 'RBI_CORE',
      from_account_id: equityAcc.id,
      to_account_id: vaultAcc.id,
      currency: 'INR',
      amount_cents: 50000000000,
      target_currency: 'INR',
      target_amount_cents: 50000000000,
      fx_rate: 1.0,
      fee_cents: 0,
      status: 'completed',
      description: 'Initial RBI & Meridian Reserve Capitalization (₹50 Cr)',
      initiated_by_user_id: admin.id,
      created_at: hoursAgo(150),
      settled_at: hoursAgo(150)
    });
    await postDoubleEntry(tx, {
      transactionId: capTxn.id,
      debitAccountId: vaultAcc.id,
      creditAccountId: equityAcc.id,
      amountCents: 50000000000,
      createdAt: hoursAgo(150)
    });

    // 7. Create Customer Accounts (INR primary + Global USD account for Aarav)
    const aaravSavings = (await createCustomerAccountRecord(tx, {
      userId: aarav.id, branchId: b1.id, accountType: 'savings', accountName: 'Primary Savings (INR)', currency: 'INR', dailyLimitCents: 250000000
    })).account;
    const aaravReserve = (await createCustomerAccountRecord(tx, {
      userId: aarav.id, branchId: b1.id, accountType: 'savings', accountName: 'Wealth Reserve (INR)', currency: 'INR', dailyLimitCents: 250000000
    })).account;
    const aaravUsd = (await createCustomerAccountRecord(tx, {
      userId: aarav.id, branchId: b1.id, accountType: 'checking', accountName: 'Global Multi-Currency (USD)', currency: 'USD', dailyLimitCents: 2500000
    })).account;
    const vikramSavings = (await createCustomerAccountRecord(tx, {
      userId: vikram.id, branchId: b2.id, accountType: 'savings', accountName: 'Personal Savings (INR)', currency: 'INR', dailyLimitCents: 10000000
    })).account;
    const priyaBusiness = (await createCustomerAccountRecord(tx, {
      userId: priya.id, branchId: b3.id, accountType: 'business', accountName: 'Nair Exports Current (INR)', currency: 'INR', dailyLimitCents: 250000000
    })).account;

    const seedTxn = async ({ type, rail, fromId, toId, currency = 'INR', amountCents, feeCents = 0, status = 'completed', desc, actorId, time }) => {
      const txn = await tx.insert('transactions', {
        reference_id: generateReferenceId('TXN'),
        type,
        rail,
        from_account_id: fromId,
        to_account_id: toId,
        currency,
        amount_cents: amountCents,
        target_currency: currency,
        target_amount_cents: amountCents,
        fx_rate: 1.0,
        fee_cents: feeCents,
        status,
        description: desc,
        initiated_by_user_id: actorId,
        created_at: time,
        settled_at: status === 'completed' ? time : null
      });
      if (status === 'completed') {
        await postDoubleEntry(tx, { transactionId: txn.id, debitAccountId: fromId, creditAccountId: toId, amountCents, createdAt: time });
        if (feeCents > 0) {
          await postDoubleEntry(tx, { transactionId: txn.id, debitAccountId: fromId, creditAccountId: feeIncomeAcc.id, amountCents: feeCents, createdAt: time });
        }
      } else if (status === 'pending_review') {
        const curFrom = await tx.findOne('accounts', { id: fromId });
        await tx.update('accounts', { id: fromId }, { available_cents: Number(curFrom.available_cents) - (amountCents + feeCents) });
      }
      return txn;
    };

    const usdClearing = await ensureCurrencyClearingAndVault(tx, 'USD');

    // Deposits & Transfers
    await seedTxn({ type: 'deposit', rail: 'UPI', fromId: clearingAcc.id, toId: aaravSavings.id, amountCents: 22500000, desc: 'Salary Credit via NEFT - Infosys Payroll', actorId: aarav.id, time: hoursAgo(90) });
    await seedTxn({ type: 'teller_deposit', rail: 'CASH_TELLER', fromId: vaultAcc.id, toId: aaravReserve.id, amountCents: 125000000, desc: 'Branch Cash Deposit (Mumbai HQ)', actorId: teller.id, time: hoursAgo(80) });
    await seedTxn({ type: 'deposit', rail: 'SWIFT', fromId: usdClearing.id, toId: aaravUsd.id, currency: 'USD', amountCents: 240000, desc: 'International Consulting Payout ($2,400)', actorId: aarav.id, time: hoursAgo(75) });
    await seedTxn({ type: 'deposit', rail: 'UPI', fromId: clearingAcc.id, toId: vikramSavings.id, amountCents: 6200000, desc: 'UPI Instant Top-Up (BHIM)', actorId: vikram.id, time: hoursAgo(70) });
    await seedTxn({ type: 'deposit', rail: 'RTGS', fromId: clearingAcc.id, toId: priyaBusiness.id, amountCents: 245000000, desc: 'Export Invoice #EXP-209 Settlement', actorId: priya.id, time: hoursAgo(60) });
    await seedTxn({ type: 'internal_transfer', rail: 'IMPS', fromId: aaravSavings.id, toId: vikramSavings.id, amountCents: 1850000, desc: 'Bengaluru Trip Split via IMPS', actorId: aarav.id, time: hoursAgo(40) });
    await seedTxn({ type: 'wire_transfer', rail: 'RTGS', fromId: priyaBusiness.id, toId: aaravSavings.id, amountCents: 4500000, feeCents: 2500, desc: 'Design Retainer Payment (RTGS)', actorId: priya.id, time: hoursAgo(24) });
    // Pending high-value RTGS >= ₹2,00,000
    await seedTxn({ type: 'wire_transfer', rail: 'RTGS', fromId: priyaBusiness.id, toId: aaravSavings.id, amountCents: 35000000, feeCents: 2500, status: 'pending_review', desc: 'Q4 Cloud Infrastructure Settlement (Requires Officer Approval)', actorId: priya.id, time: hoursAgo(2) });

    // Beneficiaries
    await tx.insert('beneficiaries', {
      user_id: aarav.id,
      nickname: 'Vikram Bengaluru',
      recipient_name: 'Vikram Mehta',
      account_number: vikramSavings.account_number,
      ifsc_code: b2.ifsc_code,
      bank_name: 'Meridian India Core Bank',
      created_at: hoursAgo(35)
    });
    await tx.insert('beneficiaries', {
      user_id: priya.id,
      nickname: 'Aarav Mumbai',
      recipient_name: 'Aarav Sharma',
      account_number: aaravSavings.account_number,
      ifsc_code: b1.ifsc_code,
      bank_name: 'Meridian India Core Bank',
      created_at: hoursAgo(20)
    });

    await writeAuditLog(tx, {
      actorUserId: admin.id,
      actorEmail: admin.email,
      actorRole: 'admin',
      action: 'SYSTEM_INITIALIZED',
      targetType: 'system',
      targetId: 'INR_CORE',
      details: 'Initialized Meridian India Core Bank (INR primary + Multi-Currency FX) with ₹50,00,00,000 reserve'
    });

    void officer;
  });
}
