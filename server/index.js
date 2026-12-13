import express from 'express';
import crypto from 'node:crypto';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  db,
  initSchema,
  seedIfEmpty,
  hashPassword,
  verifyPassword,
  createCustomerAccountRecord,
  writeAuditLog
} from './db.js';
import {
  getSettingsMap,
  addMoney,
  transferMoney,
  tellerCashOperation,
  reviewPendingTransaction,
  runMonthlyInterestBatch,
  verifyAccountingIntegrity
} from './bankingEngine.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 4000);

// Initialize database and seed default entities
initSchema();
seedIfEmpty();

const app = express();
app.use(express.json());

// Auth Middleware
function authenticate(req, res, next) {
  const authHeader = req.headers.authorization || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : null;
  if (!token) {
    return res.status(401).json({ error: 'Authentication required' });
  }

  const session = db.prepare(`
    SELECT s.token, s.expires_at, u.*
    FROM sessions s
    JOIN users u ON u.id = s.user_id
    WHERE s.token = ?
  `).get(token);

  if (!session) {
    return res.status(401).json({ error: 'Invalid or expired session' });
  }
  if (new Date(session.expires_at) < new Date()) {
    db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
    return res.status(401).json({ error: 'Session expired' });
  }
  if (session.status !== 'active') {
    return res.status(403).json({ error: 'Your user login has been suspended by an administrator' });
  }

  const { password_hash, ...safeUser } = session;
  void password_hash;
  req.user = safeUser;
  req.sessionToken = token;
  next();
}

function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.user || !roles.includes(req.user.role)) {
      return res.status(403).json({ error: `Access denied. Required role: ${roles.join(' or ')}` });
    }
    next();
  };
}

function createSession(userId) {
  const token = crypto.randomBytes(32).toString('hex');
  const now = new Date();
  const expiresAt = new Date(now.getTime() + 7 * 24 * 3600 * 1000).toISOString();
  db.prepare('INSERT INTO sessions (token, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)').run(
    token,
    userId,
    expiresAt,
    now.toISOString()
  );
  return token;
}

function sanitizeUser(user) {
  if (!user) return null;
  const { password_hash, ...rest } = user;
  void password_hash;
  return rest;
}

function enrichTransactions(rows) {
  return rows.map((t) => ({
    ...t,
    from_account_number: t.from_account_number || null,
    from_account_name: t.from_account_name || null,
    from_owner_name: t.from_owner_name || null,
    to_account_number: t.to_account_number || null,
    to_account_name: t.to_account_name || null,
    to_owner_name: t.to_owner_name || null
  }));
}

const TXN_SELECT_SQL = `
  SELECT t.*,
    fa.account_number AS from_account_number,
    fa.account_name AS from_account_name,
    fa.is_internal_gl AS from_is_gl,
    fu.full_name AS from_owner_name,
    ta.account_number AS to_account_number,
    ta.account_name AS to_account_name,
    ta.is_internal_gl AS to_is_gl,
    tu.full_name AS to_owner_name,
    iu.full_name AS initiated_by_name,
    ru.full_name AS reviewed_by_name
  FROM transactions t
  LEFT JOIN accounts fa ON fa.id = t.from_account_id
  LEFT JOIN users fu ON fu.id = fa.user_id
  LEFT JOIN accounts ta ON ta.id = t.to_account_id
  LEFT JOIN users tu ON tu.id = ta.user_id
  LEFT JOIN users iu ON iu.id = t.initiated_by_user_id
  LEFT JOIN users ru ON ru.id = t.reviewed_by_user_id
`;

// ==========================================
// PUBLIC & AUTH ROUTES
// ==========================================

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, bank: 'Meridian Core Bank', time: new Date().toISOString() });
});

app.get('/api/branches', (_req, res) => {
  const branches = db.prepare('SELECT * FROM branches ORDER BY code ASC').all();
  res.json({ branches });
});

app.post('/api/auth/register', (req, res) => {
  try {
    const settings = getSettingsMap();
    if (!settings.allowRegistrations) {
      return res.status(403).json({ error: 'Self-service customer registration is currently paused by the Administrator' });
    }

    const {
      fullName,
      email,
      password,
      phone = '',
      dob = '',
      nationalId = '',
      address = '',
      branchId = 1,
      accountType = 'checking',
      accountName = '',
      initialDepositCents = 0
    } = req.body || {};

    if (!fullName?.trim() || !email?.trim() || !password) {
      return res.status(400).json({ error: 'Full name, email, and password are required' });
    }
    if (password.length < 6) {
      return res.status(400).json({ error: 'Password must be at least 6 characters' });
    }
    if (!['checking', 'savings', 'business'].includes(accountType)) {
      return res.status(400).json({ error: 'Invalid account type' });
    }

    const normalizedEmail = email.trim().toLowerCase();
    const existing = db.prepare('SELECT id FROM users WHERE email = ?').get(normalizedEmail);
    if (existing) {
      return res.status(409).json({ error: 'An account with this email already exists' });
    }

    const now = new Date().toISOString();
    let createdUser;
    let createdAccount;
    let createdCard;

    db.exec('BEGIN IMMEDIATE');
    try {
      const userRes = db.prepare(`
        INSERT INTO users (email, password_hash, full_name, phone, role, status, kyc_status, dob, national_id, address, branch_id, created_at)
        VALUES (?, ?, ?, ?, 'customer', 'active', 'standard', ?, ?, ?, ?, ?)
      `).run(
        normalizedEmail,
        hashPassword(password),
        fullName.trim(),
        phone.trim(),
        dob,
        nationalId,
        address,
        Number(branchId) || 1,
        now
      );
      const userId = Number(userRes.lastInsertRowid);
      createdUser = db.prepare('SELECT * FROM users WHERE id = ?').get(userId);

      const defaultLabel = accountType === 'checking' ? 'Primary Checking' : accountType === 'savings' ? 'High-Yield Savings' : 'Business Operating';
      const accResult = createCustomerAccountRecord({
        userId,
        branchId: Number(branchId) || 1,
        accountType,
        accountName: accountName.trim() || defaultLabel,
        dailyLimitCents: settings.defaultDailyLimitCents
      });
      createdAccount = accResult.account;
      createdCard = accResult.card;

      writeAuditLog({
        actorUserId: userId,
        actorEmail: normalizedEmail,
        actorRole: 'customer',
        action: 'CUSTOMER_REGISTERED',
        targetType: 'account',
        targetId: createdAccount.account_number,
        details: `Self-registered customer and generated unique ${accountType} account ${createdAccount.account_number}`
      });

      db.exec('COMMIT');
    } catch (innerErr) {
      db.exec('ROLLBACK');
      throw innerErr;
    }

    // Process optional opening deposit if provided
    const depositInt = Number(initialDepositCents) || 0;
    if (depositInt > 0) {
      addMoney({
        actorUser: createdUser,
        accountId: createdAccount.id,
        amountCents: depositInt,
        rail: 'ACH',
        description: 'Opening Account Deposit'
      });
      createdAccount = db.prepare('SELECT * FROM accounts WHERE id = ?').get(createdAccount.id);
    }

    const token = createSession(createdUser.id);
    res.status(201).json({
      token,
      user: sanitizeUser(createdUser),
      account: createdAccount,
      card: createdCard
    });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/auth/login', (req, res) => {
  try {
    const { email, password } = req.body || {};
    if (!email || !password) {
      return res.status(400).json({ error: 'Email and password are required' });
    }
    const user = db.prepare('SELECT * FROM users WHERE email = ?').get(email.trim().toLowerCase());
    if (!user || !verifyPassword(password, user.password_hash)) {
      return res.status(401).json({ error: 'Invalid email or password' });
    }
    if (user.status !== 'active') {
      return res.status(403).json({ error: 'This user account is suspended. Contact System Admin.' });
    }

    const token = createSession(user.id);
    writeAuditLog({
      actorUserId: user.id,
      actorEmail: user.email,
      actorRole: user.role,
      action: 'USER_LOGIN',
      targetType: 'user',
      targetId: user.id,
      details: `Signed in as ${user.role}`
    });

    res.json({ token, user: sanitizeUser(user) });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/auth/logout', authenticate, (req, res) => {
  db.prepare('DELETE FROM sessions WHERE token = ?').run(req.sessionToken);
  res.json({ ok: true });
});

app.get('/api/auth/me', authenticate, (req, res) => {
  const settings = getSettingsMap();
  res.json({
    user: req.user,
    settings: {
      highValueThresholdCents: settings.highValueThresholdCents,
      wireFeeCents: settings.wireFeeCents,
      savingsApyBps: settings.savingsApyBps,
      allowRegistrations: settings.allowRegistrations
    }
  });
});

// ==========================================
// CUSTOMER PORTAL ROUTES
// ==========================================

app.get('/api/customer/dashboard', authenticate, (req, res) => {
  const userId = req.user.id;
  const accounts = db.prepare(`
    SELECT a.*, b.code AS branch_code, b.name AS branch_name, b.routing_number, b.swift_code
    FROM accounts a
    LEFT JOIN branches b ON b.id = a.branch_id
    WHERE a.user_id = ? AND a.is_internal_gl = 0
    ORDER BY a.created_at ASC
  `).all(userId);

  const cards = db.prepare(`
    SELECT c.*, a.account_number, a.account_name
    FROM cards c
    JOIN accounts a ON a.id = c.account_id
    WHERE c.user_id = ?
    ORDER BY c.created_at ASC
  `).all(userId);

  const beneficiaries = db.prepare(`
    SELECT * FROM beneficiaries WHERE user_id = ? ORDER BY created_at DESC
  `).all(userId);

  const accountIds = accounts.map((a) => a.id);
  let transactions = [];
  if (accountIds.length > 0) {
    const placeholders = accountIds.map(() => '?').join(',');
    const rows = db.prepare(`
      ${TXN_SELECT_SQL}
      WHERE t.from_account_id IN (${placeholders}) OR t.to_account_id IN (${placeholders})
      ORDER BY t.created_at DESC
      LIMIT 100
    `).all(...accountIds, ...accountIds);
    transactions = enrichTransactions(rows);
  }

  // Daily usage per account
  const todayPrefix = new Date().toISOString().slice(0, 10);
  const accountsWithUsage = accounts.map((acc) => {
    const usedRow = db.prepare(`
      SELECT COALESCE(SUM(amount_cents), 0) AS used
      FROM transactions
      WHERE from_account_id = ?
        AND status IN ('completed', 'pending_review')
        AND type IN ('internal_transfer', 'wire_transfer', 'withdrawal')
        AND created_at LIKE ?
    `).get(acc.id, `${todayPrefix}%`);
    return {
      ...acc,
      daily_used_cents: Number(usedRow?.used || 0)
    };
  });

  const settings = getSettingsMap();

  res.json({
    accounts: accountsWithUsage,
    cards,
    beneficiaries,
    transactions,
    settings: {
      highValueThresholdCents: settings.highValueThresholdCents,
      wireFeeCents: settings.wireFeeCents,
      savingsApyBps: settings.savingsApyBps
    }
  });
});

app.post('/api/customer/accounts', authenticate, (req, res) => {
  try {
    const { accountType = 'savings', accountName = '', branchId } = req.body || {};
    if (!['checking', 'savings', 'business'].includes(accountType)) {
      return res.status(400).json({ error: 'Account type must be checking, savings, or business' });
    }

    const settings = getSettingsMap();
    const limit = req.user.kyc_status === 'verified'
      ? settings.verifiedDailyLimitCents
      : settings.defaultDailyLimitCents;

    const defaultLabel = accountType === 'checking' ? 'Checking Account' : accountType === 'savings' ? 'High-Yield Savings' : 'Business Account';

    db.exec('BEGIN IMMEDIATE');
    let result;
    try {
      result = createCustomerAccountRecord({
        userId: req.user.id,
        branchId: Number(branchId) || req.user.branch_id || 1,
        accountType,
        accountName: accountName.trim() || defaultLabel,
        dailyLimitCents: limit
      });

      writeAuditLog({
        actorUserId: req.user.id,
        actorEmail: req.user.email,
        actorRole: req.user.role,
        action: 'ACCOUNT_OPENED',
        targetType: 'account',
        targetId: result.account.account_number,
        details: `Opened new ${accountType} account (${result.account.account_number})`
      });
      db.exec('COMMIT');
    } catch (innerErr) {
      db.exec('ROLLBACK');
      throw innerErr;
    }

    res.status(201).json(result);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.get('/api/customer/lookup-account', authenticate, (req, res) => {
  const raw = String(req.query.accountNumber || '').replace(/\s+/g, '');
  if (!raw) {
    return res.status(400).json({ error: 'Account number is required' });
  }

  const acc = db.prepare(`
    SELECT a.account_number, a.account_type, a.account_name, a.status, u.full_name AS owner_name, b.name AS branch_name
    FROM accounts a
    JOIN users u ON u.id = a.user_id
    LEFT JOIN branches b ON b.id = a.branch_id
    WHERE a.account_number = ? AND a.is_internal_gl = 0
  `).get(raw);

  if (!acc) {
    return res.status(404).json({ error: 'No Meridian account matches that account number' });
  }
  res.json({ account: acc });
});

app.post('/api/customer/deposit', authenticate, (req, res) => {
  try {
    const { accountId, amountCents, rail, description } = req.body || {};
    const txn = addMoney({
      actorUser: req.user,
      accountId: Number(accountId),
      amountCents: Math.round(Number(amountCents)),
      rail,
      description
    });
    res.status(201).json({ transaction: txn });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/customer/transfer', authenticate, (req, res) => {
  try {
    const { fromAccountId, toAccountNumber, amountCents, rail, description } = req.body || {};
    const txn = transferMoney({
      actorUser: req.user,
      fromAccountId: Number(fromAccountId),
      toAccountNumber,
      amountCents: Math.round(Number(amountCents)),
      rail,
      description
    });
    res.status(201).json({ transaction: txn });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/customer/cards/:cardId/toggle-freeze', authenticate, (req, res) => {
  try {
    const card = db.prepare('SELECT * FROM cards WHERE id = ? AND user_id = ?').get(Number(req.params.cardId), req.user.id);
    if (!card) return res.status(404).json({ error: 'Card not found' });

    const nextStatus = card.status === 'active' ? 'frozen' : 'active';
    db.prepare('UPDATE cards SET status = ? WHERE id = ?').run(nextStatus, card.id);
    writeAuditLog({
      actorUserId: req.user.id,
      actorEmail: req.user.email,
      actorRole: req.user.role,
      action: nextStatus === 'frozen' ? 'CARD_FROZEN' : 'CARD_UNFROZEN',
      targetType: 'card',
      targetId: `****${card.card_number.slice(-4)}`,
      details: `Card status changed to ${nextStatus}`
    });
    res.json({ card: db.prepare('SELECT * FROM cards WHERE id = ?').get(card.id) });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/customer/beneficiaries', authenticate, (req, res) => {
  try {
    const { nickname, accountNumber } = req.body || {};
    const cleanNum = String(accountNumber || '').replace(/\s+/g, '');
    if (!nickname?.trim() || !cleanNum) {
      return res.status(400).json({ error: 'Nickname and account number are required' });
    }
    const targetAcc = db.prepare(`
      SELECT a.*, u.full_name FROM accounts a JOIN users u ON u.id = a.user_id
      WHERE a.account_number = ? AND a.is_internal_gl = 0
    `).get(cleanNum);

    if (!targetAcc) {
      return res.status(404).json({ error: 'Recipient account number does not exist in Meridian Core Bank' });
    }

    const now = new Date().toISOString();
    const resInsert = db.prepare(`
      INSERT INTO beneficiaries (user_id, nickname, recipient_name, account_number, bank_name, created_at)
      VALUES (?, ?, ?, ?, 'Meridian Core Bank', ?)
    `).run(req.user.id, nickname.trim(), targetAcc.full_name, cleanNum, now);

    res.status(201).json({
      beneficiary: db.prepare('SELECT * FROM beneficiaries WHERE id = ?').get(Number(resInsert.lastInsertRowid))
    });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.delete('/api/customer/beneficiaries/:id', authenticate, (req, res) => {
  db.prepare('DELETE FROM beneficiaries WHERE id = ? AND user_id = ?').run(Number(req.params.id), req.user.id);
  res.json({ ok: true });
});

app.get('/api/customer/transactions/:id/ledger', authenticate, (req, res) => {
  const txnId = Number(req.params.id);
  const txn = db.prepare(`${TXN_SELECT_SQL} WHERE t.id = ?`).get(txnId);
  if (!txn) return res.status(404).json({ error: 'Transaction not found' });

  // Verify access if customer
  if (req.user.role === 'customer') {
    const owned = db.prepare('SELECT id FROM accounts WHERE user_id = ? AND id IN (?, ?)').get(
      req.user.id,
      txn.from_account_id || -1,
      txn.to_account_id || -1
    );
    if (!owned) return res.status(403).json({ error: 'Forbidden' });
  }

  const entries = db.prepare(`
    SELECT le.*, a.account_number, a.account_name, a.is_internal_gl
    FROM ledger_entries le
    JOIN accounts a ON a.id = le.account_id
    WHERE le.transaction_id = ?
    ORDER BY le.id ASC
  `).all(txnId);

  res.json({ transaction: txn, ledgerEntries: entries });
});

// ==========================================
// BANK OPERATIONS / TELLER / OFFICER ROUTES
// ==========================================

app.get('/api/bank/overview', authenticate, requireRole('bank_teller', 'bank_officer', 'admin'), (req, res) => {
  const glAccounts = db.prepare('SELECT * FROM accounts WHERE is_internal_gl = 1 ORDER BY id ASC').all();
  const customerSummary = db.prepare(`
    SELECT
      COUNT(*) AS total_accounts,
      COALESCE(SUM(CASE WHEN status = 'active' THEN 1 ELSE 0 END), 0) AS active_accounts,
      COALESCE(SUM(CASE WHEN status = 'frozen' THEN 1 ELSE 0 END), 0) AS frozen_accounts,
      COALESCE(SUM(balance_cents), 0) AS total_customer_deposits_cents
    FROM accounts WHERE is_internal_gl = 0
  `).get();

  const pendingCount = db.prepare("SELECT COUNT(*) AS cnt FROM transactions WHERE status = 'pending_review'").get().cnt;
  const pendingKycCount = db.prepare("SELECT COUNT(*) AS cnt FROM users WHERE role = 'customer' AND kyc_status = 'pending'").get().cnt;
  const recentTransactions = enrichTransactions(
    db.prepare(`${TXN_SELECT_SQL} ORDER BY t.created_at DESC LIMIT 40`).all()
  );
  const pendingTransfers = enrichTransactions(
    db.prepare(`${TXN_SELECT_SQL} WHERE t.status = 'pending_review' ORDER BY t.created_at ASC`).all()
  );

  res.json({
    glAccounts,
    summary: {
      ...customerSummary,
      pendingTransfersCount: pendingCount,
      pendingKycCount
    },
    pendingTransfers,
    recentTransactions
  });
});

app.get('/api/bank/customers', authenticate, requireRole('bank_teller', 'bank_officer', 'admin'), (req, res) => {
  const q = String(req.query.q || '').trim().toLowerCase();
  const customers = db.prepare(`
    SELECT u.id, u.email, u.full_name, u.phone, u.role, u.status, u.kyc_status, u.dob, u.national_id, u.address, u.branch_id, u.created_at,
      b.name AS branch_name
    FROM users u
    LEFT JOIN branches b ON b.id = u.branch_id
    WHERE u.role = 'customer'
    ORDER BY u.created_at DESC
  `).all();

  const accounts = db.prepare(`
    SELECT a.*, b.name AS branch_name, b.code AS branch_code
    FROM accounts a
    LEFT JOIN branches b ON b.id = a.branch_id
    WHERE a.is_internal_gl = 0
    ORDER BY a.created_at ASC
  `).all();

  const accountsByUser = new Map();
  for (const acc of accounts) {
    if (!accountsByUser.has(acc.user_id)) accountsByUser.set(acc.user_id, []);
    accountsByUser.get(acc.user_id).push(acc);
  }

  let combined = customers.map((c) => ({
    ...c,
    accounts: accountsByUser.get(c.id) || []
  }));

  if (q) {
    combined = combined.filter((c) =>
      c.full_name.toLowerCase().includes(q) ||
      c.email.toLowerCase().includes(q) ||
      c.accounts.some((a) => a.account_number.includes(q.replace(/\s+/g, '')))
    );
  }

  res.json({ customers: combined });
});

app.post('/api/bank/customers', authenticate, requireRole('bank_teller', 'bank_officer', 'admin'), (req, res) => {
  try {
    const {
      fullName,
      email,
      password = 'Customer@123',
      phone = '',
      dob = '',
      nationalId = '',
      address = '',
      branchId = 1,
      accountType = 'checking',
      accountName = '',
      kycStatus = 'verified',
      initialCashDepositCents = 0
    } = req.body || {};

    if (!fullName?.trim() || !email?.trim()) {
      return res.status(400).json({ error: 'Full name and email are required' });
    }
    const normalizedEmail = email.trim().toLowerCase();
    if (db.prepare('SELECT id FROM users WHERE email = ?').get(normalizedEmail)) {
      return res.status(409).json({ error: 'Customer email already exists' });
    }

    const settings = getSettingsMap();
    const validKyc = ['pending', 'standard', 'verified'].includes(kycStatus) ? kycStatus : 'verified';
    const dailyLimit = validKyc === 'verified' ? settings.verifiedDailyLimitCents : settings.defaultDailyLimitCents;
    const now = new Date().toISOString();

    let createdUser;
    let accResult;
    db.exec('BEGIN IMMEDIATE');
    try {
      const userRes = db.prepare(`
        INSERT INTO users (email, password_hash, full_name, phone, role, status, kyc_status, dob, national_id, address, branch_id, created_at)
        VALUES (?, ?, ?, ?, 'customer', 'active', ?, ?, ?, ?, ?, ?)
      `).run(normalizedEmail, hashPassword(password), fullName.trim(), phone, validKyc, dob, nationalId, address, Number(branchId) || 1, now);

      const userId = Number(userRes.lastInsertRowid);
      createdUser = db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
      accResult = createCustomerAccountRecord({
        userId,
        branchId: Number(branchId) || 1,
        accountType,
        accountName: accountName.trim() || (accountType === 'checking' ? 'Branch Checking' : accountType === 'savings' ? 'Branch Savings' : 'Business Account'),
        dailyLimitCents: dailyLimit
      });

      writeAuditLog({
        actorUserId: req.user.id,
        actorEmail: req.user.email,
        actorRole: req.user.role,
        action: 'BRANCH_CUSTOMER_ONBOARDED',
        targetType: 'account',
        targetId: accResult.account.account_number,
        details: `Onboarded ${fullName.trim()} (${normalizedEmail}) with account ${accResult.account.account_number}`
      });
      db.exec('COMMIT');
    } catch (innerErr) {
      db.exec('ROLLBACK');
      throw innerErr;
    }

    const cashInt = Number(initialCashDepositCents) || 0;
    if (cashInt > 0) {
      tellerCashOperation({
        actorUser: req.user,
        accountNumber: accResult.account.account_number,
        operation: 'deposit',
        amountCents: cashInt,
        description: 'Opening Branch Cash Deposit'
      });
    }

    const updatedAccount = db.prepare('SELECT * FROM accounts WHERE id = ?').get(accResult.account.id);
    res.status(201).json({
      customer: sanitizeUser(createdUser),
      account: updatedAccount,
      card: accResult.card
    });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/bank/teller/transaction', authenticate, requireRole('bank_teller', 'bank_officer', 'admin'), (req, res) => {
  try {
    const { accountNumber, operation, amountCents, description } = req.body || {};
    const txn = tellerCashOperation({
      actorUser: req.user,
      accountNumber,
      operation,
      amountCents: Math.round(Number(amountCents)),
      description
    });
    res.status(201).json({ transaction: txn });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/bank/accounts/:accountId/status', authenticate, requireRole('bank_officer', 'admin'), (req, res) => {
  try {
    const { status, reason = '' } = req.body || {};
    if (!['active', 'frozen', 'closed'].includes(status)) {
      return res.status(400).json({ error: 'Invalid status' });
    }
    const acc = db.prepare('SELECT * FROM accounts WHERE id = ? AND is_internal_gl = 0').get(Number(req.params.accountId));
    if (!acc) return res.status(404).json({ error: 'Account not found' });

    db.prepare('UPDATE accounts SET status = ? WHERE id = ?').run(status, acc.id);
    writeAuditLog({
      actorUserId: req.user.id,
      actorEmail: req.user.email,
      actorRole: req.user.role,
      action: `ACCOUNT_STATUS_${status.toUpperCase()}`,
      targetType: 'account',
      targetId: acc.account_number,
      details: reason || `Account status updated from ${acc.status} to ${status}`
    });

    res.json({ account: db.prepare('SELECT * FROM accounts WHERE id = ?').get(acc.id) });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/bank/users/:userId/kyc', authenticate, requireRole('bank_officer', 'admin'), (req, res) => {
  try {
    const { kycStatus } = req.body || {};
    if (!['pending', 'standard', 'verified', 'rejected'].includes(kycStatus)) {
      return res.status(400).json({ error: 'Invalid KYC status' });
    }
    const user = db.prepare("SELECT * FROM users WHERE id = ? AND role = 'customer'").get(Number(req.params.userId));
    if (!user) return res.status(404).json({ error: 'Customer not found' });

    const settings = getSettingsMap();
    const newLimit = kycStatus === 'verified' ? settings.verifiedDailyLimitCents : settings.defaultDailyLimitCents;

    db.exec('BEGIN IMMEDIATE');
    try {
      db.prepare('UPDATE users SET kyc_status = ? WHERE id = ?').run(kycStatus, user.id);
      db.prepare('UPDATE accounts SET daily_limit_cents = ? WHERE user_id = ? AND is_internal_gl = 0').run(newLimit, user.id);
      writeAuditLog({
        actorUserId: req.user.id,
        actorEmail: req.user.email,
        actorRole: req.user.role,
        action: 'KYC_TIER_UPDATED',
        targetType: 'user',
        targetId: user.email,
        details: `Updated KYC status to ${kycStatus} (daily limit $${(newLimit / 100).toFixed(2)})`
      });
      db.exec('COMMIT');
    } catch (innerErr) {
      db.exec('ROLLBACK');
      throw innerErr;
    }

    res.json({ user: sanitizeUser(db.prepare('SELECT * FROM users WHERE id = ?').get(user.id)) });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/bank/transactions/:id/review', authenticate, requireRole('bank_officer', 'admin'), (req, res) => {
  try {
    const { decision, note } = req.body || {};
    const txn = reviewPendingTransaction({
      actorUser: req.user,
      transactionId: Number(req.params.id),
      decision,
      note
    });
    res.json({ transaction: txn });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// ==========================================
// SYSTEM ADMIN ROUTES
// ==========================================

app.get('/api/admin/overview', authenticate, requireRole('admin'), (req, res) => {
  const integrity = verifyAccountingIntegrity();
  const glAccounts = db.prepare('SELECT * FROM accounts WHERE is_internal_gl = 1 ORDER BY id ASC').all();
  const branches = db.prepare(`
    SELECT b.*,
      (SELECT COUNT(*) FROM accounts a WHERE a.branch_id = b.id AND a.is_internal_gl = 0) AS account_count,
      (SELECT COALESCE(SUM(a.balance_cents), 0) FROM accounts a WHERE a.branch_id = b.id AND a.is_internal_gl = 0) AS total_deposits_cents
    FROM branches b
    ORDER BY b.code ASC
  `).all();

  const roleCounts = db.prepare(`
    SELECT role, COUNT(*) AS count FROM users GROUP BY role
  `).all();

  const txnStats = db.prepare(`
    SELECT
      COUNT(*) AS total_txns,
      COALESCE(SUM(CASE WHEN status = 'completed' THEN amount_cents ELSE 0 END), 0) AS settled_volume_cents,
      COALESCE(SUM(CASE WHEN status = 'pending_review' THEN 1 ELSE 0 END), 0) AS pending_count
    FROM transactions
  `).get();

  const settings = getSettingsMap();

  res.json({
    integrity,
    glAccounts,
    branches,
    roleCounts,
    txnStats,
    settings: settings.rows
  });
});

app.get('/api/admin/users', authenticate, requireRole('admin'), (req, res) => {
  const users = db.prepare(`
    SELECT u.id, u.email, u.full_name, u.phone, u.role, u.status, u.kyc_status, u.branch_id, u.created_at,
      b.name AS branch_name,
      (SELECT COUNT(*) FROM accounts a WHERE a.user_id = u.id AND a.is_internal_gl = 0) AS account_count,
      (SELECT COALESCE(SUM(a.balance_cents), 0) FROM accounts a WHERE a.user_id = u.id AND a.is_internal_gl = 0) AS total_balance_cents
    FROM users u
    LEFT JOIN branches b ON b.id = u.branch_id
    ORDER BY u.created_at DESC
  `).all();
  res.json({ users });
});

app.post('/api/admin/staff', authenticate, requireRole('admin'), (req, res) => {
  try {
    const { fullName, email, password, role, branchId = 1, phone = '' } = req.body || {};
    if (!fullName?.trim() || !email?.trim() || !password) {
      return res.status(400).json({ error: 'Full name, email, and password are required' });
    }
    if (!['bank_teller', 'bank_officer', 'admin'].includes(role)) {
      return res.status(400).json({ error: 'Role must be bank_teller, bank_officer, or admin' });
    }
    const normalizedEmail = email.trim().toLowerCase();
    if (db.prepare('SELECT id FROM users WHERE email = ?').get(normalizedEmail)) {
      return res.status(409).json({ error: 'Email already exists' });
    }

    const now = new Date().toISOString();
    const resInsert = db.prepare(`
      INSERT INTO users (email, password_hash, full_name, phone, role, status, kyc_status, branch_id, created_at)
      VALUES (?, ?, ?, ?, ?, 'active', 'verified', ?, ?)
    `).run(normalizedEmail, hashPassword(password), fullName.trim(), phone, role, Number(branchId) || 1, now);

    const created = db.prepare('SELECT * FROM users WHERE id = ?').get(Number(resInsert.lastInsertRowid));
    writeAuditLog({
      actorUserId: req.user.id,
      actorEmail: req.user.email,
      actorRole: req.user.role,
      action: 'STAFF_CREATED',
      targetType: 'user',
      targetId: created.email,
      details: `Provisioned ${role} user ${created.full_name}`
    });

    res.status(201).json({ user: sanitizeUser(created) });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/admin/users/:id/status', authenticate, requireRole('admin'), (req, res) => {
  const targetId = Number(req.params.id);
  const { status } = req.body || {};
  if (!['active', 'suspended'].includes(status)) {
    return res.status(400).json({ error: 'Status must be active or suspended' });
  }
  if (targetId === req.user.id && status === 'suspended') {
    return res.status(400).json({ error: 'Cannot suspend your own active admin session' });
  }

  const target = db.prepare('SELECT * FROM users WHERE id = ?').get(targetId);
  if (!target) return res.status(404).json({ error: 'User not found' });

  db.prepare('UPDATE users SET status = ? WHERE id = ?').run(status, targetId);
  if (status === 'suspended') {
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(targetId);
  }

  writeAuditLog({
    actorUserId: req.user.id,
    actorEmail: req.user.email,
    actorRole: req.user.role,
    action: status === 'suspended' ? 'USER_SUSPENDED' : 'USER_ACTIVATED',
    targetType: 'user',
    targetId: target.email,
    details: `User login status changed to ${status}`
  });

  res.json({ user: sanitizeUser(db.prepare('SELECT * FROM users WHERE id = ?').get(targetId)) });
});

app.put('/api/admin/settings', authenticate, requireRole('admin'), (req, res) => {
  try {
    const updates = req.body?.settings;
    if (!updates || typeof updates !== 'object') {
      return res.status(400).json({ error: 'Settings payload required' });
    }
    const now = new Date().toISOString();
    const stmt = db.prepare('UPDATE bank_settings SET value = ?, updated_at = ? WHERE key = ?');

    db.exec('BEGIN IMMEDIATE');
    try {
      for (const [key, val] of Object.entries(updates)) {
        stmt.run(String(val), now, key);
      }
      writeAuditLog({
        actorUserId: req.user.id,
        actorEmail: req.user.email,
        actorRole: req.user.role,
        action: 'BANK_SETTINGS_UPDATED',
        targetType: 'settings',
        targetId: 'global',
        details: JSON.stringify(updates)
      });
      db.exec('COMMIT');
    } catch (innerErr) {
      db.exec('ROLLBACK');
      throw innerErr;
    }

    res.json({ settings: getSettingsMap().rows });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/admin/branches', authenticate, requireRole('admin'), (req, res) => {
  try {
    const { code, name, routingNumber, swiftCode, city } = req.body || {};
    if (!code?.trim() || !name?.trim() || !routingNumber?.trim() || !city?.trim()) {
      return res.status(400).json({ error: 'Branch code, name, routing number, and city are required' });
    }
    const cleanCode = code.trim().padStart(2, '0').slice(0, 2);
    const now = new Date().toISOString();
    const resInsert = db.prepare(`
      INSERT INTO branches (code, name, routing_number, swift_code, city, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(cleanCode, name.trim(), routingNumber.trim(), (swiftCode || 'MRIDUS33XXX').trim().toUpperCase(), city.trim(), now);

    const branch = db.prepare('SELECT * FROM branches WHERE id = ?').get(Number(resInsert.lastInsertRowid));
    writeAuditLog({
      actorUserId: req.user.id,
      actorEmail: req.user.email,
      actorRole: req.user.role,
      action: 'BRANCH_CREATED',
      targetType: 'branch',
      targetId: branch.code,
      details: `Created branch ${branch.name} (${branch.city})`
    });

    res.status(201).json({ branch });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/admin/interest-batch', authenticate, requireRole('admin'), (req, res) => {
  try {
    const result = runMonthlyInterestBatch({ actorUser: req.user });
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.get('/api/admin/audit-logs', authenticate, requireRole('admin'), (req, res) => {
  const limit = Math.min(200, Number(req.query.limit) || 100);
  const logs = db.prepare('SELECT * FROM audit_logs ORDER BY id DESC LIMIT ?').all(limit);
  res.json({ logs });
});

// Serve built frontend in production if dist/ exists
const distPath = path.join(__dirname, '..', 'dist');
if (fs.existsSync(distPath)) {
  app.use(express.static(distPath));
  app.get('/{*splat}', (_req, res) => {
    res.sendFile(path.join(distPath, 'index.html'));
  });
}

app.listen(PORT, () => {
  console.log(`Meridian Core Bank server running on http://localhost:${PORT}`);
});
