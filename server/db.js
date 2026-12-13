import { DatabaseSync } from 'node:sqlite';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DB_PATH = path.join(__dirname, '..', 'bank.sqlite');

export const db = new DatabaseSync(DB_PATH);

// Enable WAL and foreign keys for reliability and concurrency
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;
`);

export function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password, storedHash) {
  const [salt, key] = storedHash.split(':');
  if (!salt || !key) return false;
  const derived = crypto.scryptSync(password, salt, 64);
  const keyBuf = Buffer.from(key, 'hex');
  if (derived.length !== keyBuf.length) return false;
  return crypto.timingSafeEqual(derived, keyBuf);
}

// Luhn check digit calculation for realistic account & card numbers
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
 * Generates a unique 12-digit bank account number ONCE when an account is created.
 * Format: 10 (Bank Prefix) + 2-digit branch code + 7 random digits + 1 Luhn check digit
 */
export function generateUniqueAccountNumber(branchCode = '01') {
  const normalizedBranch = String(branchCode).padStart(2, '0').slice(0, 2);
  const checkStmt = db.prepare('SELECT id FROM accounts WHERE account_number = ?');

  for (let attempt = 0; attempt < 25; attempt++) {
    const randNum = crypto.randomInt(1000000, 9999999);
    const body = `10${normalizedBranch}${randNum}`;
    const checkDigit = computeLuhnCheckDigit(body);
    const candidate = `${body}${checkDigit}`;
    if (!checkStmt.get(candidate)) {
      return candidate;
    }
  }
  throw new Error('Unable to generate unique account number after multiple attempts');
}

/**
 * Generates a unique 16-digit Luhn-valid virtual debit card number.
 */
export function generateUniqueCardNumber() {
  const checkStmt = db.prepare('SELECT id FROM cards WHERE card_number = ?');
  for (let attempt = 0; attempt < 25; attempt++) {
    // 4532 = Visa-style virtual debit BIN
    const p1 = crypto.randomInt(1000, 9999);
    const p2 = crypto.randomInt(1000, 9999);
    const p3 = crypto.randomInt(100, 999);
    const body = `4532${p1}${p2}${p3}`;
    const checkDigit = computeLuhnCheckDigit(body);
    const candidate = `${body}${checkDigit}`;
    if (!checkStmt.get(candidate)) {
      return candidate;
    }
  }
  throw new Error('Unable to generate unique card number');
}

export function generateReferenceId(prefix = 'TXN') {
  const datePart = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const randPart = crypto.randomBytes(3).toString('hex').toUpperCase();
  return `${prefix}-${datePart}-${randPart}`;
}

export function initSchema() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS branches (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      code TEXT UNIQUE NOT NULL,
      name TEXT NOT NULL,
      routing_number TEXT NOT NULL,
      swift_code TEXT NOT NULL,
      city TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      email TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      full_name TEXT NOT NULL,
      phone TEXT,
      role TEXT NOT NULL CHECK(role IN ('customer', 'bank_teller', 'bank_officer', 'admin')),
      status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'suspended')),
      kyc_status TEXT NOT NULL DEFAULT 'standard' CHECK(kyc_status IN ('pending', 'standard', 'verified', 'rejected')),
      dob TEXT,
      national_id TEXT,
      address TEXT,
      branch_id INTEGER REFERENCES branches(id),
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sessions (
      token TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS accounts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER REFERENCES users(id),
      branch_id INTEGER REFERENCES branches(id),
      account_number TEXT UNIQUE NOT NULL,
      account_type TEXT NOT NULL CHECK(account_type IN ('checking', 'savings', 'business', 'gl_asset', 'gl_liability', 'gl_income', 'gl_expense')),
      account_name TEXT NOT NULL,
      currency TEXT NOT NULL DEFAULT 'USD',
      balance_cents INTEGER NOT NULL DEFAULT 0,
      available_cents INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'frozen', 'closed')),
      daily_limit_cents INTEGER NOT NULL DEFAULT 1000000,
      is_internal_gl INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS cards (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      account_id INTEGER NOT NULL REFERENCES accounts(id),
      user_id INTEGER NOT NULL REFERENCES users(id),
      card_number TEXT UNIQUE NOT NULL,
      cardholder_name TEXT NOT NULL,
      expiry TEXT NOT NULL,
      cvv TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'frozen', 'cancelled')),
      daily_spend_limit_cents INTEGER NOT NULL DEFAULT 250000,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS transactions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      reference_id TEXT UNIQUE NOT NULL,
      type TEXT NOT NULL CHECK(type IN ('deposit', 'withdrawal', 'internal_transfer', 'wire_transfer', 'fee', 'interest_payout', 'teller_deposit', 'teller_withdrawal', 'capital_injection')),
      rail TEXT NOT NULL DEFAULT 'INTERNAL',
      from_account_id INTEGER REFERENCES accounts(id),
      to_account_id INTEGER REFERENCES accounts(id),
      amount_cents INTEGER NOT NULL,
      fee_cents INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL CHECK(status IN ('completed', 'pending_review', 'rejected', 'reversed')),
      description TEXT,
      initiated_by_user_id INTEGER REFERENCES users(id),
      reviewed_by_user_id INTEGER REFERENCES users(id),
      review_note TEXT,
      created_at TEXT NOT NULL,
      settled_at TEXT
    );

    CREATE TABLE IF NOT EXISTS ledger_entries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      transaction_id INTEGER NOT NULL REFERENCES transactions(id),
      account_id INTEGER NOT NULL REFERENCES accounts(id),
      entry_type TEXT NOT NULL CHECK(entry_type IN ('debit', 'credit')),
      amount_cents INTEGER NOT NULL,
      balance_after_cents INTEGER NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS beneficiaries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id),
      nickname TEXT NOT NULL,
      recipient_name TEXT NOT NULL,
      account_number TEXT NOT NULL,
      bank_name TEXT NOT NULL DEFAULT 'Meridian Core Bank',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS bank_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      description TEXT,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      actor_user_id INTEGER REFERENCES users(id),
      actor_email TEXT,
      actor_role TEXT,
      action TEXT NOT NULL,
      target_type TEXT,
      target_id TEXT,
      details TEXT,
      created_at TEXT NOT NULL
    );
  `);
}

export function writeAuditLog({ actorUserId = null, actorEmail = 'system', actorRole = 'system', action, targetType = null, targetId = null, details = null }) {
  db.prepare(`
    INSERT INTO audit_logs (actor_user_id, actor_email, actor_role, action, target_type, target_id, details, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    actorUserId,
    actorEmail,
    actorRole,
    action,
    targetType,
    targetId != null ? String(targetId) : null,
    details != null ? (typeof details === 'string' ? details : JSON.stringify(details)) : null,
    new Date().toISOString()
  );
}

/**
 * Helper to execute an atomic double-entry ledger transaction.
 * Accounts with type 'gl_asset' or 'gl_expense' increase on DEBIT and decrease on CREDIT.
 * Customer accounts ('checking', 'savings', 'business') and 'gl_liability' / 'gl_income' increase on CREDIT and decrease on DEBIT.
 */
export function isDebitNormalAccount(accountType) {
  return accountType === 'gl_asset' || accountType === 'gl_expense';
}

export function postDoubleEntry({ transactionId, debitAccountId, creditAccountId, amountCents, createdAt }) {
  if (amountCents <= 0) throw new Error('Ledger amount must be positive');

  const getAcc = db.prepare('SELECT * FROM accounts WHERE id = ?');
  const updateBal = db.prepare('UPDATE accounts SET balance_cents = ?, available_cents = available_cents + ? WHERE id = ?');
  const insertLedger = db.prepare(`
    INSERT INTO ledger_entries (transaction_id, account_id, entry_type, amount_cents, balance_after_cents, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `);

  const debitAcc = getAcc.get(debitAccountId);
  const creditAcc = getAcc.get(creditAccountId);
  if (!debitAcc || !creditAcc) throw new Error('Invalid ledger account reference');

  const debitDelta = isDebitNormalAccount(debitAcc.account_type) ? amountCents : -amountCents;
  const newDebitBal = debitAcc.balance_cents + debitDelta;
  // Note: for customer holds, available_cents may already have been deducted when pending; caller handles available_cents adjustment or passes normal flow
  updateBal.run(newDebitBal, debitDelta, debitAcc.id);
  insertLedger.run(transactionId, debitAcc.id, 'debit', amountCents, newDebitBal, createdAt);

  const creditDelta = isDebitNormalAccount(creditAcc.account_type) ? -amountCents : amountCents;
  const newCreditBal = creditAcc.balance_cents + creditDelta;
  updateBal.run(newCreditBal, creditDelta, creditAcc.id);
  insertLedger.run(transactionId, creditAcc.id, 'credit', amountCents, newCreditBal, createdAt);
}

export function createCustomerAccountRecord({ userId, branchId, accountType, accountName, dailyLimitCents }) {
  const branch = db.prepare('SELECT * FROM branches WHERE id = ?').get(branchId) ||
                 db.prepare('SELECT * FROM branches ORDER BY id ASC LIMIT 1').get();
  const accountNumber = generateUniqueAccountNumber(branch.code);
  const now = new Date().toISOString();

  const res = db.prepare(`
    INSERT INTO accounts (user_id, branch_id, account_number, account_type, account_name, currency, balance_cents, available_cents, status, daily_limit_cents, is_internal_gl, created_at)
    VALUES (?, ?, ?, ?, ?, 'USD', 0, 0, 'active', ?, 0, ?)
  `).run(userId, branch.id, accountNumber, accountType, accountName, dailyLimitCents, now);

  const accountId = Number(res.lastInsertRowid);

  // Issue virtual debit card for checking or business accounts
  let card = null;
  if (accountType === 'checking' || accountType === 'business') {
    const user = db.prepare('SELECT full_name FROM users WHERE id = ?').get(userId);
    const cardNumber = generateUniqueCardNumber();
    const expYear = String((new Date().getFullYear() + 4) % 100).padStart(2, '0');
    const expMonth = String(new Date().getMonth() + 1).padStart(2, '0');
    const cvv = String(crypto.randomInt(100, 999));

    const cardRes = db.prepare(`
      INSERT INTO cards (account_id, user_id, card_number, cardholder_name, expiry, cvv, status, daily_spend_limit_cents, created_at)
      VALUES (?, ?, ?, ?, ?, ?, 'active', 250000, ?)
    `).run(accountId, userId, cardNumber, user.full_name.toUpperCase(), `${expMonth}/${expYear}`, cvv, now);

    card = db.prepare('SELECT * FROM cards WHERE id = ?').get(Number(cardRes.lastInsertRowid));
  }

  return {
    account: db.prepare('SELECT * FROM accounts WHERE id = ?').get(accountId),
    card
  };
}

export function seedIfEmpty() {
  const existingUsers = db.prepare('SELECT COUNT(*) AS cnt FROM users').get();
  if (existingUsers.cnt > 0) return;

  const now = new Date().toISOString();
  const hoursAgo = (h) => new Date(Date.now() - h * 3600 * 1000).toISOString();

  db.exec('BEGIN IMMEDIATE');
  try {
    // 1. Seed Branches
    const insertBranch = db.prepare(`
      INSERT INTO branches (code, name, routing_number, swift_code, city, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `);
    insertBranch.run('01', 'Meridian HQ Main Branch', '021000021', 'MRIDUS33NYC', 'New York, NY', now);
    insertBranch.run('02', 'West Coast Financial Hub', '121000358', 'MRIDUS33SFO', 'San Francisco, CA', now);
    insertBranch.run('03', 'Midwest Commercial Center', '071000013', 'MRIDUS33CHI', 'Chicago, IL', now);

    // 2. Seed Bank Settings
    const insertSetting = db.prepare(`
      INSERT INTO bank_settings (key, value, description, updated_at)
      VALUES (?, ?, ?, ?)
    `);
    insertSetting.run('default_daily_limit_cents', '1000000', 'Default daily transfer limit for Standard KYC customers ($10,000)', now);
    insertSetting.run('verified_daily_limit_cents', '10000000', 'Daily transfer limit for Verified KYC customers ($100,000)', now);
    insertSetting.run('high_value_threshold_cents', '2500000', 'Transfers at or above this amount require Bank Officer approval ($25,000)', now);
    insertSetting.run('wire_fee_cents', '1500', 'Flat fee charged for external/priority wire transfers ($15.00)', now);
    insertSetting.run('savings_apy_bps', '425', 'Annual Percentage Yield for Savings accounts in basis points (4.25% APY)', now);
    insertSetting.run('allow_registrations', 'true', 'Allow self-service customer account registration', now);

    // 3. Seed Internal Bank General Ledger (GL) Accounts
    const insertGL = db.prepare(`
      INSERT INTO accounts (user_id, branch_id, account_number, account_type, account_name, currency, balance_cents, available_cents, status, daily_limit_cents, is_internal_gl, created_at)
      VALUES (NULL, 1, ?, ?, ?, 'USD', 0, 0, 'active', 999999999999, 1, ?)
    `);
    const vaultId = Number(insertGL.run('GL-CASH-VAULT', 'gl_asset', 'Bank Cash & Reserve Vault', now).lastInsertRowid);
    const clearingId = Number(insertGL.run('GL-EXT-CLEARING', 'gl_asset', 'External ACH & Card Settlement Clearing', now).lastInsertRowid);
    const equityId = Number(insertGL.run('GL-BANK-CAPITAL', 'gl_liability', 'Bank Paid-In Reserve Capital', now).lastInsertRowid);
    const feeIncomeId = Number(insertGL.run('GL-FEE-INCOME', 'gl_income', 'Wire & Service Fee Revenue', now).lastInsertRowid);
    const interestExpId = Number(insertGL.run('GL-INT-EXPENSE', 'gl_expense', 'Customer Savings Interest Expense', now).lastInsertRowid);

    // 4. Seed Users (Admin, Bank Officer, Bank Teller, 3 Customers)
    const insertUser = db.prepare(`
      INSERT INTO users (email, password_hash, full_name, phone, role, status, kyc_status, dob, national_id, address, branch_id, created_at)
      VALUES (?, ?, ?, ?, ?, 'active', ?, ?, ?, ?, ?, ?)
    `);

    const adminId = Number(insertUser.run(
      'admin@meridianbank.com', hashPassword('Admin@123'), 'Marcus Vance', '+1-212-555-0100',
      'admin', 'verified', '1982-04-12', 'EMP-ADM-001', '100 Wall Street, New York, NY', 1, now
    ).lastInsertRowid);

    const officerId = Number(insertUser.run(
      'officer@meridianbank.com', hashPassword('Bank@123'), 'Elena Rostova', '+1-212-555-0142',
      'bank_officer', 'verified', '1988-09-21', 'EMP-OFC-014', '100 Wall Street, New York, NY', 1, now
    ).lastInsertRowid);

    const tellerId = Number(insertUser.run(
      'teller@meridianbank.com', hashPassword('Bank@123'), 'David Chen', '+1-415-555-0199',
      'bank_teller', 'verified', '1993-11-03', 'EMP-TLR-027', '555 California St, San Francisco, CA', 2, now
    ).lastInsertRowid);

    const aliceId = Number(insertUser.run(
      'alice@example.com', hashPassword('Customer@123'), 'Alice Morgan', '+1-212-555-0177',
      'customer', 'verified', '1991-06-15', 'XXX-XX-4821', '420 Lexington Ave, Apt 8B, New York, NY', 1, hoursAgo(120)
    ).lastInsertRowid);

    const bobId = Number(insertUser.run(
      'bob@example.com', hashPassword('Customer@123'), 'Bob Castellano', '+1-415-555-0134',
      'customer', 'standard', '1986-02-28', 'XXX-XX-9104', '742 Market St, San Francisco, CA', 2, hoursAgo(96)
    ).lastInsertRowid);

    const claraId = Number(insertUser.run(
      'clara@example.com', hashPassword('Customer@123'), 'Clara Okafor', '+1-312-555-0166',
      'customer', 'verified', '1995-12-08', 'XXX-XX-3379', '233 S Wacker Dr, Chicago, IL', 3, hoursAgo(72)
    ).lastInsertRowid);

    // 5. Initial Bank Capitalization ($50,000,000.00 into GL-CASH-VAULT from GL-BANK-CAPITAL)
    const capTxn = Number(db.prepare(`
      INSERT INTO transactions (reference_id, type, rail, from_account_id, to_account_id, amount_cents, fee_cents, status, description, initiated_by_user_id, created_at, settled_at)
      VALUES (?, 'capital_injection', 'INTERNAL', ?, ?, ?, 0, 'completed', 'Initial Core Bank Reserve Capitalization', ?, ?, ?)
    `).run(generateReferenceId('CAP'), equityId, vaultId, 5000000000, adminId, hoursAgo(150), hoursAgo(150)).lastInsertRowid);
    postDoubleEntry({ transactionId: capTxn, debitAccountId: vaultId, creditAccountId: equityId, amountCents: 5000000000, createdAt: hoursAgo(150) });

    // 6. Create Customer Accounts with Unique Account Numbers
    const aliceChecking = createCustomerAccountRecord({ userId: aliceId, branchId: 1, accountType: 'checking', accountName: 'Everyday Checking', dailyLimitCents: 10000000 }).account;
    const aliceSavings = createCustomerAccountRecord({ userId: aliceId, branchId: 1, accountType: 'savings', accountName: 'High-Yield Savings', dailyLimitCents: 10000000 }).account;
    const bobChecking = createCustomerAccountRecord({ userId: bobId, branchId: 2, accountType: 'checking', accountName: 'Personal Checking', dailyLimitCents: 1000000 }).account;
    const claraBusiness = createCustomerAccountRecord({ userId: claraId, branchId: 3, accountType: 'business', accountName: 'Okafor Studio Business', dailyLimitCents: 10000000 }).account;

    // 7. Seed Realistic Transactions via Double-Entry Engine
    const seedTxn = ({ type, rail, fromId, toId, amountCents, feeCents = 0, status = 'completed', desc, actorId, time }) => {
      const ref = generateReferenceId('TXN');
      const res = db.prepare(`
        INSERT INTO transactions (reference_id, type, rail, from_account_id, to_account_id, amount_cents, fee_cents, status, description, initiated_by_user_id, created_at, settled_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(ref, type, rail, fromId, toId, amountCents, feeCents, status, desc, actorId, time, status === 'completed' ? time : null);
      const txnId = Number(res.lastInsertRowid);

      if (status === 'completed') {
        postDoubleEntry({ transactionId: txnId, debitAccountId: fromId, creditAccountId: toId, amountCents, createdAt: time });
        if (feeCents > 0) {
          postDoubleEntry({ transactionId: txnId, debitAccountId: fromId, creditAccountId: feeIncomeId, amountCents: feeCents, createdAt: time });
        }
      } else if (status === 'pending_review') {
        // Place hold on available balance
        db.prepare('UPDATE accounts SET available_cents = available_cents - ? WHERE id = ?').run(amountCents + feeCents, fromId);
      }
      return txnId;
    };

    // Alice deposits $18,500 via ACH & $35,000 cash at branch
    seedTxn({ type: 'deposit', rail: 'ACH', fromId: clearingId, toId: aliceChecking.id, amountCents: 1850000, desc: 'Payroll Direct Deposit - Meridian Tech', actorId: aliceId, time: hoursAgo(90) });
    seedTxn({ type: 'teller_deposit', rail: 'CASH_TELLER', fromId: vaultId, toId: aliceSavings.id, amountCents: 3500000, desc: 'Branch Cash Deposit (Teller: David Chen)', actorId: tellerId, time: hoursAgo(80) });

    // Bob deposits $6,200
    seedTxn({ type: 'deposit', rail: 'CARD', fromId: clearingId, toId: bobChecking.id, amountCents: 620000, desc: 'Instant Debit Card Top-Up', actorId: bobId, time: hoursAgo(70) });

    // Clara deposits $64,000 into Business account
    seedTxn({ type: 'deposit', rail: 'ACH', fromId: clearingId, toId: claraBusiness.id, amountCents: 6400000, desc: 'Client Retainer Settlement #INV-409', actorId: claraId, time: hoursAgo(60) });

    // Alice transfers $2,450 to Bob
    seedTxn({ type: 'internal_transfer', rail: 'INTERNAL', fromId: aliceChecking.id, toId: bobChecking.id, amountCents: 245000, desc: 'Shared NYC Summit Expenses', actorId: aliceId, time: hoursAgo(40) });

    // Clara sends priority wire $4,800 to Alice ($15 fee)
    seedTxn({ type: 'wire_transfer', rail: 'WIRE', fromId: claraBusiness.id, toId: aliceChecking.id, amountCents: 480000, feeCents: 1500, desc: 'Design Consulting Milestone Payment', actorId: claraId, time: hoursAgo(24) });

    // Alice transfers $5,000 from Checking to own Savings
    seedTxn({ type: 'internal_transfer', rail: 'INTERNAL', fromId: aliceChecking.id, toId: aliceSavings.id, amountCents: 500000, desc: 'Monthly Savings Sweep', actorId: aliceId, time: hoursAgo(12) });

    // Clara initiates a high-value $28,000 transfer to Alice (pending Bank Officer review!)
    seedTxn({ type: 'wire_transfer', rail: 'WIRE', fromId: claraBusiness.id, toId: aliceChecking.id, amountCents: 2800000, feeCents: 1500, status: 'pending_review', desc: 'Q4 Software Licensing Settlement (Requires Officer Approval)', actorId: claraId, time: hoursAgo(2) });

    // 8. Seed Saved Beneficiaries
    db.prepare(`
      INSERT INTO beneficiaries (user_id, nickname, recipient_name, account_number, bank_name, created_at)
      VALUES (?, ?, ?, ?, 'Meridian Core Bank', ?)
    `).run(aliceId, 'Bob Checking', 'Bob Castellano', bobChecking.account_number, hoursAgo(35));

    db.prepare(`
      INSERT INTO beneficiaries (user_id, nickname, recipient_name, account_number, bank_name, created_at)
      VALUES (?, ?, ?, ?, 'Meridian Core Bank', ?)
    `).run(claraId, 'Alice Morgan', 'Alice Morgan', aliceChecking.account_number, hoursAgo(20));

    // 9. Seed Audit Logs
    writeAuditLog({ actorUserId: adminId, actorEmail: 'admin@meridianbank.com', actorRole: 'admin', action: 'SYSTEM_INITIALIZED', targetType: 'system', targetId: 'core', details: 'Core banking ledger initialized with $50,000,000 vault reserve' });
    writeAuditLog({ actorUserId: tellerId, actorEmail: 'teller@meridianbank.com', actorRole: 'bank_teller', action: 'TELLER_DEPOSIT', targetType: 'account', targetId: aliceSavings.account_number, details: 'Processed $35,000.00 branch cash deposit for Alice Morgan' });
    writeAuditLog({ actorUserId: claraId, actorEmail: 'clara@example.com', actorRole: 'customer', action: 'HIGH_VALUE_TRANSFER_FLAGGED', targetType: 'account', targetId: claraBusiness.account_number, details: '$28,000.00 transfer queued for Bank Officer compliance review' });

    // Unused variable guard
    void officerId;
    void interestExpId;

    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}
