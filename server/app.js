import express from 'express';
import crypto from 'node:crypto';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  initStore,
  store,
  withTransaction,
  getDbStatus,
  getSchemaSqlText
} from './store.js';
import {
  seedIfEmpty,
  hashPassword,
  verifyPassword,
  createCustomerAccountRecord,
  issueCardRecord,
  writeAuditLog
} from './db.js';
import {
  getSettingsMap,
  getFxRatesMap,
  getTodayTransferTotalCents,
  addMoney,
  transferMoney,
  tellerCashOperation,
  reviewPendingTransaction,
  reverseCompletedTransaction,
  runMonthlyInterestBatch,
  verifyAccountingIntegrity
} from './bankingEngine.js';
import { CURRENCY_LIST, getCurrencyMeta, convertMinor } from '../shared/currencies.js';
import { seedEcosystemDefaults, claimIdempotencyKey, safeStore, getOrCreateUserSecurity } from './services/ecosystemEngine.js';
import { createUpiRouter } from './routes/upiRoutes.js';
import { createProductsRouter } from './routes/productsRoutes.js';
import { createOperationsRouter } from './routes/operationsRoutes.js';

const MODULE_DIR = import.meta.url ? path.dirname(fileURLToPath(import.meta.url)) : process.cwd();

let readyPromise = null;
export function ensureReady() {
  if (!readyPromise) {
    readyPromise = (async () => {
      await initStore();
      await seedIfEmpty();
      await seedEcosystemDefaults();
    })().catch((err) => {
      readyPromise = null;
      throw err;
    });
  }
  return readyPromise;
}

export const app = express();
app.use(express.json());

// Normalize Netlify Function path prefix if routed via /.netlify/functions/api
app.use((req, _res, next) => {
  if (req.url.startsWith('/.netlify/functions/api')) {
    req.url = '/api' + (req.url.slice('/.netlify/functions/api'.length) || '/');
  }
  next();
});

app.use(async (_req, _res, next) => {
  try {
    await ensureReady();
    next();
  } catch (err) {
    next(err);
  }
});

function sanitizeUser(user) {
  if (!user) return null;
  const { password_hash, ...rest } = user;
  void password_hash;
  return rest;
}

async function authenticate(req, res, next) {
  try {
    const authHeader = req.headers.authorization || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : null;
    if (!token) {
      return res.status(401).json({ error: 'Authentication required' });
    }

    const session = await store.findOne('sessions', { token });
    if (!session) {
      return res.status(401).json({ error: 'Invalid or expired session' });
    }
    if (new Date(session.expires_at) < new Date()) {
      await store.delete('sessions', { token });
      return res.status(401).json({ error: 'Session expired' });
    }

    const user = await store.findOne('users', { id: session.user_id });
    if (!user || user.status !== 'active') {
      return res.status(403).json({ error: 'Your user login is suspended or missing' });
    }

    req.user = sanitizeUser(user);
    req.sessionToken = token;
    next();
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
}

function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.user || !roles.includes(req.user.role)) {
      return res.status(403).json({ error: `Access denied. Required role: ${roles.join(' or ')}` });
    }
    next();
  };
}

async function createSession(userId) {
  const token = crypto.randomBytes(32).toString('hex');
  const now = new Date();
  const expiresAt = new Date(now.getTime() + 7 * 24 * 3600 * 1000).toISOString();
  await store.insert('sessions', {
    token,
    user_id: userId,
    expires_at: expiresAt,
    created_at: now.toISOString()
  }, { returning: false });
  return token;
}

async function enrichTransactionsList(txns) {
  if (!txns || txns.length === 0) return [];
  const allAccounts = await store.findMany('accounts', {});
  const allUsers = await store.findMany('users', {});

  const accById = new Map(allAccounts.map((a) => [a.id, a]));
  const userById = new Map(allUsers.map((u) => [u.id, u]));

  return txns.map((t) => {
    const fa = t.from_account_id ? accById.get(t.from_account_id) : null;
    const ta = t.to_account_id ? accById.get(t.to_account_id) : null;
    const fu = fa?.user_id ? userById.get(fa.user_id) : null;
    const tu = ta?.user_id ? userById.get(ta.user_id) : null;
    const iu = t.initiated_by_user_id ? userById.get(t.initiated_by_user_id) : null;
    const ru = t.reviewed_by_user_id ? userById.get(t.reviewed_by_user_id) : null;

    return {
      ...t,
      from_account_number: fa?.account_number || null,
      from_account_name: fa?.account_name || null,
      from_currency: fa?.currency || t.currency || 'INR',
      from_owner_name: fu?.full_name || null,
      to_account_number: ta?.account_number || null,
      to_account_name: ta?.account_name || null,
      to_currency: ta?.currency || t.target_currency || t.currency || 'INR',
      to_owner_name: tu?.full_name || null,
      initiated_by_name: iu?.full_name || null,
      reviewed_by_name: ru?.full_name || null
    };
  });
}

// ==========================================
// PUBLIC, CURRENCY & AUTH ROUTES
// ==========================================

app.get('/api/health', async (_req, res) => {
  const dbStatus = await getDbStatus();
  res.json({
    ok: true,
    bank: 'Meridian India Core Bank',
    primaryCurrency: 'INR',
    dbMode: dbStatus.mode,
    supabaseConfigured: dbStatus.databaseUrlConfigured || (dbStatus.supabaseUrlConfigured && dbStatus.serviceRoleConfigured),
    dbNote: dbStatus.error || null,
    time: new Date().toISOString()
  });
});

app.get('/api/currencies', async (_req, res) => {
  try {
    const { map } = await getFxRatesMap(store);
    const currencies = CURRENCY_LIST.map((c) => ({
      ...c,
      rateToInr: map[c.code] ?? c.defaultRateToInr
    }));
    res.json({ primary: 'INR', currencies, ratesToInr: map });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/branches', async (_req, res) => {
  try {
    const branches = await store.findMany('branches', {}, { orderBy: 'code', ascending: true });
    res.json({ branches });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/auth/register', async (req, res) => {
  try {
    const settings = await getSettingsMap(store);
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
      panNumber = '',
      address = '',
      branchId = 1,
      accountType = 'savings',
      accountName = '',
      currency = 'INR',
      initialDepositCents = 0
    } = req.body || {};

    if (!fullName?.trim() || !email?.trim() || !password) {
      return res.status(400).json({ error: 'Full name, email, and password are required' });
    }
    if (password.length < 6) {
      return res.status(400).json({ error: 'Password must be at least 6 characters' });
    }
    if (!['savings', 'checking', 'business'].includes(accountType)) {
      return res.status(400).json({ error: 'Invalid account type' });
    }

    const validCurrency = getCurrencyMeta(currency).code;
    const normalizedEmail = email.trim().toLowerCase();
    const existing = await store.findOne('users', { email: normalizedEmail });
    if (existing) {
      return res.status(409).json({ error: 'An account with this email already exists' });
    }

    const now = new Date().toISOString();
    const { createdUser, createdAccount, createdCard } = await withTransaction(async (tx) => {
      const user = await tx.insert('users', {
        email: normalizedEmail,
        password_hash: hashPassword(password),
        full_name: fullName.trim(),
        phone: phone.trim(),
        role: 'customer',
        status: 'active',
        kyc_status: 'standard',
        dob,
        national_id: nationalId,
        pan_number: panNumber.trim().toUpperCase(),
        address,
        preferred_currency: validCurrency,
        branch_id: Number(branchId) || 1,
        created_at: now
      });

      const defaultLabel =
        accountType === 'savings'
          ? `Primary Savings (${validCurrency})`
          : accountType === 'checking'
          ? `Current Account (${validCurrency})`
          : `Business Operating (${validCurrency})`;

      const accRes = await createCustomerAccountRecord(tx, {
        userId: user.id,
        branchId: Number(branchId) || 1,
        accountType,
        accountName: accountName.trim() || defaultLabel,
        currency: validCurrency,
        dailyLimitCents: settings.defaultDailyLimitCents
      });

      await writeAuditLog(tx, {
        actorUserId: user.id,
        actorEmail: normalizedEmail,
        actorRole: 'customer',
        action: 'CUSTOMER_REGISTERED',
        targetType: 'account',
        targetId: accRes.account.account_number,
        details: `Registered ${validCurrency} ${accountType} account ${accRes.account.account_number}`
      });

      return { createdUser: user, createdAccount: accRes.account, createdCard: accRes.card };
    });

    const depositInt = Math.round(Number(initialDepositCents) || 0);
    let finalAccount = createdAccount;
    if (depositInt > 0) {
      await addMoney({
        actorUser: sanitizeUser(createdUser),
        accountId: createdAccount.id,
        amountCents: depositInt,
        rail: validCurrency === 'INR' ? 'UPI' : 'SWIFT',
        description: 'Opening Account Deposit'
      });
      finalAccount = await store.findOne('accounts', { id: createdAccount.id });
    }

    const token = await createSession(createdUser.id);
    res.status(201).json({
      token,
      user: sanitizeUser(createdUser),
      account: finalAccount,
      card: createdCard
    });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/auth/login', async (req, res) => {
  try {
    const { email, password } = req.body || {};
    if (!email || !password) {
      return res.status(400).json({ error: 'Email and password are required' });
    }
    const user = await store.findOne('users', { email: email.trim().toLowerCase() });
    if (!user || !verifyPassword(password, user.password_hash)) {
      return res.status(401).json({ error: 'Invalid email or password' });
    }
    if (user.status !== 'active') {
      return res.status(403).json({ error: 'This user account is suspended. Contact System Admin.' });
    }

    const token = await createSession(user.id);
    await writeAuditLog(store, {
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

app.post('/api/auth/logout', authenticate, async (req, res) => {
  await store.delete('sessions', { token: req.sessionToken });
  res.json({ ok: true });
});

app.get('/api/auth/me', authenticate, async (req, res) => {
  const settings = await getSettingsMap(store);
  const { map: ratesToInr } = await getFxRatesMap(store);
  res.json({
    user: req.user,
    settings: {
      primaryCurrency: settings.primaryCurrency,
      highValueThresholdCents: settings.highValueThresholdCents,
      wireFeeCents: settings.wireFeeCents,
      savingsApyBps: settings.savingsApyBps,
      allowRegistrations: settings.allowRegistrations
    },
    ratesToInr
  });
});

// ==========================================
// CUSTOMER PORTAL ROUTES
// ==========================================

app.get('/api/customer/dashboard', authenticate, async (req, res) => {
  try {
    const userId = req.user.id;
    const rawAccounts = await store.findMany('accounts', { user_id: userId, is_internal_gl: 0 }, { orderBy: 'created_at', ascending: true });
    const branches = await store.findMany('branches', {});
    const branchById = new Map(branches.map((b) => [b.id, b]));

    const settings = await getSettingsMap(store);
    const { map: ratesToInr } = await getFxRatesMap(store);

    const accounts = [];
    for (const acc of rawAccounts) {
      const b = branchById.get(acc.branch_id);
      const dailyUsed = await getTodayTransferTotalCents(store, acc.id);
      const upiUsed = await getTodayTransferTotalCents(store, acc.id, { rail: 'UPI' });
      const upiLimitCents = convertMinor(settings.defaultDailyLimitCents, 'INR', acc.currency, ratesToInr);
      accounts.push({
        ...acc,
        branch_code: b?.code || '01',
        branch_name: b?.name || 'Mumbai Fort HQ',
        ifsc_code: b?.ifsc_code || 'MRID0000001',
        routing_number: b?.routing_number || 'MRID0000001',
        swift_code: b?.swift_code || 'MRIDINBBMUM',
        daily_used_cents: dailyUsed,
        upi_used_cents: upiUsed,
        upi_limit_cents: upiLimitCents
      });
    }

    const rawCards = await store.findMany('cards', { user_id: userId }, { orderBy: 'created_at', ascending: true });
    const accById = new Map(accounts.map((a) => [a.id, a]));
    const cards = rawCards.map((c) => {
      const a = accById.get(c.account_id);
      return {
        ...c,
        account_number: a?.account_number || '',
        account_name: a?.account_name || '',
        currency: a?.currency || 'INR'
      };
    });

    const beneficiaries = await store.findMany('beneficiaries', { user_id: userId }, { orderBy: 'created_at', ascending: false });

    const myIds = new Set(accounts.map((a) => a.id));
    let transactions = [];
    if (myIds.size > 0) {
      const allTxns = await store.findMany('transactions', {}, { orderBy: 'created_at', ascending: false, limit: 250 });
      const mine = allTxns.filter((t) => myIds.has(t.from_account_id) || myIds.has(t.to_account_id)).slice(0, 100);
      transactions = await enrichTransactionsList(mine);
    }

    const homeBranch = branchById.get(req.user.branch_id);

    res.json({
      profile: {
        ...req.user,
        branch_name: homeBranch?.name || 'Mumbai Fort HQ Branch',
        branch_ifsc: homeBranch?.ifsc_code || 'MRID0000001'
      },
      accounts,
      cards,
      beneficiaries,
      transactions,
      ratesToInr,
      settings: {
        primaryCurrency: settings.primaryCurrency,
        defaultDailyLimitCents: settings.defaultDailyLimitCents,
        highValueThresholdCents: settings.highValueThresholdCents,
        wireFeeCents: settings.wireFeeCents,
        savingsApyBps: settings.savingsApyBps
      }
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/customer/accounts', authenticate, async (req, res) => {
  try {
    const { accountType = 'savings', accountName = '', branchId, currency = 'INR' } = req.body || {};
    if (!['savings', 'checking', 'business'].includes(accountType)) {
      return res.status(400).json({ error: 'Account type must be savings, checking, or business' });
    }
    const validCurrency = getCurrencyMeta(currency).code;
    const settings = await getSettingsMap(store);
    const limit = req.user.kyc_status === 'verified' ? settings.verifiedDailyLimitCents : settings.defaultDailyLimitCents;
    const defaultLabel =
      accountType === 'savings'
        ? `Savings Account (${validCurrency})`
        : accountType === 'checking'
        ? `Current Account (${validCurrency})`
        : `Business Account (${validCurrency})`;

    const result = await withTransaction(async (tx) => {
      const created = await createCustomerAccountRecord(tx, {
        userId: req.user.id,
        branchId: Number(branchId) || req.user.branch_id || 1,
        accountType,
        accountName: accountName.trim() || defaultLabel,
        currency: validCurrency,
        dailyLimitCents: limit
      });
      await writeAuditLog(tx, {
        actorUserId: req.user.id,
        actorEmail: req.user.email,
        actorRole: req.user.role,
        action: 'ACCOUNT_OPENED',
        targetType: 'account',
        targetId: created.account.account_number,
        details: `Opened new ${validCurrency} ${accountType} account (${created.account.account_number})`
      });
      return created;
    });

    res.status(201).json(result);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.get('/api/customer/lookup-account', authenticate, async (req, res) => {
  const raw = String(req.query.accountNumber || '').replace(/\s+/g, '');
  if (!raw) return res.status(400).json({ error: 'Account number is required' });

  const acc = await store.findOne('accounts', { account_number: raw, is_internal_gl: 0 });
  if (!acc) return res.status(404).json({ error: 'No Meridian account matches that account number' });

  const owner = await store.findOne('users', { id: acc.user_id });
  const branch = await store.findOne('branches', { id: acc.branch_id });

  res.json({
    account: {
      account_number: acc.account_number,
      account_type: acc.account_type,
      account_name: acc.account_name,
      currency: acc.currency,
      status: acc.status,
      owner_name: owner?.full_name || 'Customer',
      branch_name: branch?.name || 'Mumbai Fort HQ',
      ifsc_code: branch?.ifsc_code || 'MRID0000001'
    }
  });
});

app.post('/api/customer/deposit', authenticate, async (req, res) => {
  try {
    const { accountId, amountCents, rail, description } = req.body || {};
    const txn = await addMoney({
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

app.post('/api/customer/transfer', authenticate, async (req, res) => {
  let releaseKey = null;
  try {
    const idem = req.headers['x-idempotency-key'];
    if (idem) releaseKey = claimIdempotencyKey(`transfer:${req.user.id}:${idem}`);
    const { fromAccountId, toAccountNumber, amountCents, rail, description } = req.body || {};
    const txn = await transferMoney({
      actorUser: req.user,
      fromAccountId: Number(fromAccountId),
      toAccountNumber,
      amountCents: Math.round(Number(amountCents)),
      rail,
      description
    });
    res.status(201).json({ transaction: txn });
  } catch (err) {
    releaseKey?.();
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/customer/cards/:cardId/toggle-freeze', authenticate, async (req, res) => {
  try {
    const card = await store.findOne('cards', { id: Number(req.params.cardId), user_id: req.user.id });
    if (!card) return res.status(404).json({ error: 'Card not found' });

    const nextStatus = card.status === 'active' ? 'frozen' : 'active';
    await store.update('cards', { id: card.id }, { status: nextStatus });
    await writeAuditLog(store, {
      actorUserId: req.user.id,
      actorEmail: req.user.email,
      actorRole: req.user.role,
      action: nextStatus === 'frozen' ? 'CARD_FROZEN' : 'CARD_UNFROZEN',
      targetType: 'card',
      targetId: `****${card.card_number.slice(-4)}`,
      details: `Card status changed to ${nextStatus}`
    });
    res.json({ card: await store.findOne('cards', { id: card.id }) });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/customer/beneficiaries', authenticate, async (req, res) => {
  try {
    const { nickname, accountNumber } = req.body || {};
    const cleanNum = String(accountNumber || '').replace(/\s+/g, '');
    if (!nickname?.trim() || !cleanNum) {
      return res.status(400).json({ error: 'Nickname and account number are required' });
    }
    const targetAcc = await store.findOne('accounts', { account_number: cleanNum, is_internal_gl: 0 });
    if (!targetAcc) {
      return res.status(404).json({ error: 'Recipient account number does not exist in Meridian Core Bank' });
    }
    const owner = await store.findOne('users', { id: targetAcc.user_id });
    const branch = await store.findOne('branches', { id: targetAcc.branch_id });

    const ben = await store.insert('beneficiaries', {
      user_id: req.user.id,
      nickname: nickname.trim(),
      recipient_name: owner?.full_name || 'Customer',
      account_number: cleanNum,
      ifsc_code: branch?.ifsc_code || 'MRID0000001',
      bank_name: 'Meridian India Core Bank',
      created_at: new Date().toISOString()
    });
    res.status(201).json({ beneficiary: ben });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.delete('/api/customer/beneficiaries/:id', authenticate, async (req, res) => {
  await store.delete('beneficiaries', { id: Number(req.params.id), user_id: req.user.id });
  res.json({ ok: true });
});

app.patch('/api/customer/profile', authenticate, async (req, res) => {
  try {
    const { phone, address, preferredCurrency, branchId, applyBranchToAccounts = false } = req.body || {};
    const patch = {};
    if (phone !== undefined) patch.phone = String(phone).trim();
    if (address !== undefined) patch.address = String(address).trim();
    if (preferredCurrency !== undefined) patch.preferred_currency = getCurrencyMeta(preferredCurrency).code;

    let newBranch = null;
    if (branchId !== undefined) {
      newBranch = await store.findOne('branches', { id: Number(branchId) });
      if (!newBranch) return res.status(404).json({ error: 'Selected branch not found' });
      patch.branch_id = newBranch.id;
    }

    if (Object.keys(patch).length === 0) {
      return res.status(400).json({ error: 'No profile fields provided' });
    }

    await withTransaction(async (tx) => {
      await tx.update('users', { id: req.user.id }, patch);
      if (newBranch && applyBranchToAccounts) {
        const myAccs = await tx.findMany('accounts', { user_id: req.user.id, is_internal_gl: 0 });
        for (const a of myAccs) {
          if (a.status !== 'closed') {
            await tx.update('accounts', { id: a.id }, { branch_id: newBranch.id });
          }
        }
      }
      await writeAuditLog(tx, {
        actorUserId: req.user.id,
        actorEmail: req.user.email,
        actorRole: req.user.role,
        action: newBranch ? 'CUSTOMER_BRANCH_UPDATED' : 'CUSTOMER_SELF_PROFILE_UPDATED',
        targetType: 'user',
        targetId: req.user.email,
        details: newBranch
          ? `Changed home branch to ${newBranch.name} (${newBranch.ifsc_code})${applyBranchToAccounts ? ' including accounts' : ''}`
          : 'Updated contact / preference details'
      });
    });

    res.json({ user: sanitizeUser(await store.findOne('users', { id: req.user.id })) });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/customer/change-password', authenticate, async (req, res) => {
  try {
    const { currentPassword, newPassword } = req.body || {};
    if (!currentPassword || !newPassword || String(newPassword).length < 6) {
      return res.status(400).json({ error: 'Current password and a new password (min 6 chars) are required' });
    }
    const dbUser = await store.findOne('users', { id: req.user.id });
    if (!dbUser || !verifyPassword(currentPassword, dbUser.password_hash)) {
      return res.status(401).json({ error: 'Current password is incorrect' });
    }
    await store.update('users', { id: req.user.id }, { password_hash: hashPassword(newPassword) });
    await writeAuditLog(store, {
      actorUserId: req.user.id,
      actorEmail: req.user.email,
      actorRole: req.user.role,
      action: 'PASSWORD_CHANGED',
      targetType: 'user',
      targetId: req.user.email,
      details: 'User updated portal password'
    });
    res.json({ ok: true });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/customer/accounts/:accountId/cards', authenticate, async (req, res) => {
  try {
    const acc = await store.findOne('accounts', { id: Number(req.params.accountId), user_id: req.user.id, is_internal_gl: 0 });
    if (!acc) return res.status(404).json({ error: 'Account not found' });
    if (acc.status !== 'active') return res.status(400).json({ error: `Cannot issue card for a ${acc.status} account` });

    const existingCards = await store.findMany('cards', { account_id: acc.id });
    const activeCards = existingCards.filter((c) => c.status !== 'cancelled');
    if (activeCards.length >= 2) {
      return res.status(400).json({ error: 'Maximum 2 active/frozen cards allowed per account' });
    }

    const card = await withTransaction(async (tx) => {
      const created = await issueCardRecord(tx, { account: acc, user: req.user });
      await writeAuditLog(tx, {
        actorUserId: req.user.id,
        actorEmail: req.user.email,
        actorRole: req.user.role,
        action: 'CARD_ISSUED',
        targetType: 'account',
        targetId: acc.account_number,
        details: `Issued ${created.network} ending in ${created.card_number.slice(-4)}`
      });
      return created;
    });

    res.status(201).json({ card });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/customer/cards/:cardId/limit', authenticate, async (req, res) => {
  try {
    const card = await store.findOne('cards', { id: Number(req.params.cardId), user_id: req.user.id });
    if (!card) return res.status(404).json({ error: 'Card not found' });
    if (card.status === 'cancelled') return res.status(400).json({ error: 'Cancelled card cannot be modified' });

    const limitCents = Math.round(Number(req.body?.dailySpendLimitCents));
    if (!Number.isFinite(limitCents) || limitCents <= 0) {
      return res.status(400).json({ error: 'Valid positive card spend limit required' });
    }
    await store.update('cards', { id: card.id }, { daily_spend_limit_cents: limitCents });
    await writeAuditLog(store, {
      actorUserId: req.user.id,
      actorEmail: req.user.email,
      actorRole: req.user.role,
      action: 'CARD_LIMIT_UPDATED',
      targetType: 'card',
      targetId: `****${card.card_number.slice(-4)}`,
      details: `Updated card daily spend limit to ${limitCents} minor units`
    });
    res.json({ card: await store.findOne('cards', { id: card.id }) });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.get('/api/customer/transactions/:id/ledger', authenticate, async (req, res) => {
  try {
    const txnId = Number(req.params.id);
    const rawTxn = await store.findOne('transactions', { id: txnId });
    if (!rawTxn) return res.status(404).json({ error: 'Transaction not found' });

    if (req.user.role === 'customer') {
      const myAccounts = await store.findMany('accounts', { user_id: req.user.id });
      const myIds = new Set(myAccounts.map((a) => a.id));
      if (!myIds.has(rawTxn.from_account_id) && !myIds.has(rawTxn.to_account_id)) {
        return res.status(403).json({ error: 'Forbidden' });
      }
    }

    const [enriched] = await enrichTransactionsList([rawTxn]);
    const rawEntries = await store.findMany('ledger_entries', { transaction_id: txnId }, { orderBy: 'id', ascending: true });
    const allAccounts = await store.findMany('accounts', {});
    const accById = new Map(allAccounts.map((a) => [a.id, a]));

    const ledgerEntries = rawEntries.map((le) => {
      const a = accById.get(le.account_id);
      return {
        ...le,
        account_number: a?.account_number || '',
        account_name: a?.account_name || '',
        is_internal_gl: a?.is_internal_gl || 0
      };
    });

    res.json({ transaction: enriched, ledgerEntries });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// BANK OPERATIONS / TELLER / OFFICER ROUTES
// ==========================================

app.get('/api/bank/overview', authenticate, requireRole('bank_teller', 'bank_officer', 'branch_manager', 'auditor', 'admin'), async (req, res) => {
  try {
    const allAccounts = await store.findMany('accounts', {}, { orderBy: 'id', ascending: true });
    const glAccounts = allAccounts.filter((a) => a.is_internal_gl === 1);
    const custAccounts = allAccounts.filter((a) => a.is_internal_gl === 0);
    const { map: ratesToInr } = await getFxRatesMap(store);

    let totalDepositsInrPaise = 0;
    let activeAccounts = 0;
    let frozenAccounts = 0;
    for (const a of custAccounts) {
      if (a.status === 'active') activeAccounts++;
      if (a.status === 'frozen') frozenAccounts++;
      const rate = ratesToInr[a.currency] ?? 1;
      const factor = a.currency === 'JPY' ? 1 : 100;
      const rupees = (Number(a.balance_cents) / factor) * rate;
      totalDepositsInrPaise += Math.round(rupees * 100);
    }

    const allTxns = await store.findMany('transactions', {}, { orderBy: 'created_at', ascending: false, limit: 60 });
    const pendingRaw = await store.findMany('transactions', { status: 'pending_review' }, { orderBy: 'created_at', ascending: true });
    const pendingKycUsers = await store.findMany('users', { role: 'customer', kyc_status: 'pending' });

    res.json({
      glAccounts,
      ratesToInr,
      summary: {
        total_accounts: custAccounts.length,
        active_accounts: activeAccounts,
        frozen_accounts: frozenAccounts,
        total_customer_deposits_cents: totalDepositsInrPaise,
        pendingTransfersCount: pendingRaw.length,
        pendingKycCount: pendingKycUsers.length
      },
      pendingTransfers: await enrichTransactionsList(pendingRaw),
      recentTransactions: await enrichTransactionsList(allTxns.slice(0, 40))
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/bank/customers', authenticate, requireRole('bank_teller', 'bank_officer', 'branch_manager', 'compliance_officer', 'fraud_analyst', 'auditor', 'admin'), async (req, res) => {
  try {
    const q = String(req.query.q || '').trim().toLowerCase();
    const customers = await store.findMany('users', { role: 'customer' }, { orderBy: 'created_at', ascending: false });
    const accounts = await store.findMany('accounts', { is_internal_gl: 0 }, { orderBy: 'created_at', ascending: true });
    const cards = await store.findMany('cards', {}, { orderBy: 'created_at', ascending: true });
    const branches = await store.findMany('branches', {});
    const branchById = new Map(branches.map((b) => [b.id, b]));

    const accountsByUser = new Map();
    for (const acc of accounts) {
      const b = branchById.get(acc.branch_id);
      if (!accountsByUser.has(acc.user_id)) accountsByUser.set(acc.user_id, []);
      accountsByUser.get(acc.user_id).push({
        ...acc,
        branch_name: b?.name || '',
        branch_code: b?.code || '01',
        ifsc_code: b?.ifsc_code || 'MRID0000001'
      });
    }

    const cardsByUser = new Map();
    for (const card of cards) {
      cardsByUser.set(card.user_id, (cardsByUser.get(card.user_id) || 0) + 1);
    }

    let combined = customers.map((c) => {
      const b = branchById.get(c.branch_id);
      return {
        ...sanitizeUser(c),
        branch_name: b?.name || '',
        branch_ifsc: b?.ifsc_code || 'MRID0000001',
        cards_count: cardsByUser.get(c.id) || 0,
        accounts: accountsByUser.get(c.id) || []
      };
    });

    if (q) {
      const cleanNum = q.replace(/\s+/g, '');
      combined = combined.filter(
        (c) =>
          c.full_name.toLowerCase().includes(q) ||
          c.email.toLowerCase().includes(q) ||
          (c.pan_number || '').toLowerCase().includes(q) ||
          c.accounts.some((a) => a.account_number.includes(cleanNum))
      );
    }

    res.json({ customers: combined });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/bank/customers', authenticate, requireRole('bank_teller', 'bank_officer', 'admin'), async (req, res) => {
  try {
    const {
      fullName,
      email,
      password = 'Customer@123',
      phone = '',
      dob = '',
      nationalId = '',
      panNumber = '',
      address = '',
      branchId = 1,
      accountType = 'savings',
      accountName = '',
      currency = 'INR',
      kycStatus = 'verified',
      initialCashDepositCents = 0
    } = req.body || {};

    if (!fullName?.trim() || !email?.trim()) {
      return res.status(400).json({ error: 'Full name and email are required' });
    }
    const normalizedEmail = email.trim().toLowerCase();
    if (await store.findOne('users', { email: normalizedEmail })) {
      return res.status(409).json({ error: 'Customer email already exists' });
    }

    const validCurrency = getCurrencyMeta(currency).code;
    const settings = await getSettingsMap(store);
    const validKyc = ['pending', 'standard', 'verified'].includes(kycStatus) ? kycStatus : 'verified';
    const dailyLimit = validKyc === 'verified' ? settings.verifiedDailyLimitCents : settings.defaultDailyLimitCents;
    const now = new Date().toISOString();

    const { createdUser, createdAccount, createdCard } = await withTransaction(async (tx) => {
      const user = await tx.insert('users', {
        email: normalizedEmail,
        password_hash: hashPassword(password),
        full_name: fullName.trim(),
        phone,
        role: 'customer',
        status: 'active',
        kyc_status: validKyc,
        dob,
        national_id: nationalId,
        pan_number: panNumber.trim().toUpperCase(),
        address,
        preferred_currency: validCurrency,
        branch_id: Number(branchId) || 1,
        created_at: now
      });

      const accRes = await createCustomerAccountRecord(tx, {
        userId: user.id,
        branchId: Number(branchId) || 1,
        accountType,
        accountName: accountName.trim() || `Branch ${accountType} (${validCurrency})`,
        currency: validCurrency,
        dailyLimitCents: dailyLimit
      });

      await writeAuditLog(tx, {
        actorUserId: req.user.id,
        actorEmail: req.user.email,
        actorRole: req.user.role,
        action: 'BRANCH_CUSTOMER_ONBOARDED',
        targetType: 'account',
        targetId: accRes.account.account_number,
        details: `Onboarded ${fullName.trim()} (${validCurrency}) account ${accRes.account.account_number}`
      });

      return { createdUser: user, createdAccount: accRes.account, createdCard: accRes.card };
    });

    const cashInt = Math.round(Number(initialCashDepositCents) || 0);
    if (cashInt > 0) {
      await tellerCashOperation({
        actorUser: req.user,
        accountNumber: createdAccount.account_number,
        operation: 'deposit',
        amountCents: cashInt,
        description: 'Opening Branch Cash Deposit'
      });
    }

    const updatedAccount = await store.findOne('accounts', { id: createdAccount.id });
    res.status(201).json({
      customer: sanitizeUser(createdUser),
      account: updatedAccount,
      card: createdCard
    });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/bank/teller/transaction', authenticate, requireRole('bank_teller', 'bank_officer', 'admin'), async (req, res) => {
  try {
    const { accountNumber, operation, amountCents, description } = req.body || {};
    const txn = await tellerCashOperation({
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

app.post('/api/bank/accounts/:accountId/status', authenticate, requireRole('bank_officer', 'admin'), async (req, res) => {
  try {
    const { status, reason = '' } = req.body || {};
    if (!['active', 'frozen', 'closed'].includes(status)) {
      return res.status(400).json({ error: 'Invalid status' });
    }
    const acc = await store.findOne('accounts', { id: Number(req.params.accountId), is_internal_gl: 0 });
    if (!acc) return res.status(404).json({ error: 'Account not found' });

    if (status === 'closed' && (Number(acc.balance_cents) !== 0 || Number(acc.available_cents) !== 0)) {
      return res.status(400).json({
        error: 'Account balance and available balance must be zero before closing. Withdraw or transfer funds first.'
      });
    }

    await store.update('accounts', { id: acc.id }, { status });
    await writeAuditLog(store, {
      actorUserId: req.user.id,
      actorEmail: req.user.email,
      actorRole: req.user.role,
      action: `ACCOUNT_STATUS_${status.toUpperCase()}`,
      targetType: 'account',
      targetId: acc.account_number,
      details: reason || `Account status updated from ${acc.status} to ${status}`
    });

    res.json({ account: await store.findOne('accounts', { id: acc.id }) });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.get('/api/bank/customers/:userId', authenticate, requireRole('bank_teller', 'bank_officer', 'branch_manager', 'treasury_officer', 'compliance_officer', 'fraud_analyst', 'auditor', 'admin'), async (req, res) => {
  try {
    const userId = Number(req.params.userId);
    const customer = await store.findOne('users', { id: userId, role: 'customer' });
    if (!customer) return res.status(404).json({ error: 'Customer not found' });

    const branches = await store.findMany('branches', {});
    const branchById = new Map(branches.map((b) => [b.id, b]));
    const homeBranch = branchById.get(customer.branch_id);

    const rawAccounts = await store.findMany('accounts', { user_id: userId, is_internal_gl: 0 }, { orderBy: 'created_at', ascending: true });
    const accounts = [];
    for (const acc of rawAccounts) {
      const b = branchById.get(acc.branch_id);
      const upiUsed = await getTodayTransferTotalCents(store, acc.id, { rail: 'UPI' });
      const dailyUsed = await getTodayTransferTotalCents(store, acc.id);
      accounts.push({
        ...acc,
        branch_name: b?.name || '',
        branch_code: b?.code || '01',
        ifsc_code: b?.ifsc_code || 'MRID0000001',
        swift_code: b?.swift_code || 'MRIDINBBMUM',
        daily_used_cents: dailyUsed,
        upi_used_cents: upiUsed
      });
    }

    const rawCards = await store.findMany('cards', { user_id: userId }, { orderBy: 'created_at', ascending: true });
    const accById = new Map(accounts.map((a) => [a.id, a]));
    const cards = rawCards.map((c) => {
      const a = accById.get(c.account_id);
      return {
        ...c,
        account_number: a?.account_number || '',
        account_name: a?.account_name || '',
        currency: a?.currency || 'INR'
      };
    });

    const beneficiaries = await store.findMany('beneficiaries', { user_id: userId }, { orderBy: 'created_at', ascending: false });

    const myIds = new Set(accounts.map((a) => a.id));
    let transactions = [];
    if (myIds.size > 0) {
      const allTxns = await store.findMany('transactions', {}, { orderBy: 'created_at', ascending: false, limit: 250 });
      const mine = allTxns.filter((t) => myIds.has(t.from_account_id) || myIds.has(t.to_account_id)).slice(0, 60);
      transactions = await enrichTransactionsList(mine);
    }

    const accNumbers = new Set(accounts.map((a) => a.account_number));
    const allLogs = await store.findMany('audit_logs', {}, { orderBy: 'id', ascending: false, limit: 200 });
    const auditLogs = allLogs
      .filter(
        (l) =>
          l.actor_user_id === userId ||
          l.target_id === customer.email ||
          l.target_id === String(userId) ||
          accNumbers.has(l.target_id)
      )
      .slice(0, 40);

    const [
      loans,
      fixedDeposits,
      recurringDeposits,
      billPayments,
      cheques,
      upiProfile,
      merchants,
      fraudAlerts,
      complianceCases,
      supportTickets,
      security
    ] = await Promise.all([
      safeStore(() => store.findMany('loans', { user_id: userId }, { orderBy: 'id', ascending: false }), []),
      safeStore(() => store.findMany('fixed_deposits', { user_id: userId }, { orderBy: 'id', ascending: false }), []),
      safeStore(() => store.findMany('recurring_deposits', { user_id: userId }, { orderBy: 'id', ascending: false }), []),
      safeStore(() => store.findMany('bill_payments', { user_id: userId }, { orderBy: 'id', ascending: false, limit: 25 }), []),
      safeStore(() => store.findMany('cheques', { user_id: userId }, { orderBy: 'id', ascending: false }), []),
      safeStore(() => store.findOne('upi_profiles', { user_id: userId }), null),
      safeStore(() => store.findMany('merchants', { owner_user_id: userId }, { orderBy: 'id', ascending: false }), []),
      safeStore(() => store.findMany('fraud_alerts', { user_id: userId }, { orderBy: 'id', ascending: false }), []),
      safeStore(() => store.findMany('compliance_cases', { user_id: userId }, { orderBy: 'id', ascending: false }), []),
      safeStore(() => store.findMany('support_tickets', { user_id: userId }, { orderBy: 'id', ascending: false }), []),
      getOrCreateUserSecurity(store, userId)
    ]);

    res.json({
      customer: {
        ...sanitizeUser(customer),
        branch_name: homeBranch?.name || '',
        branch_ifsc: homeBranch?.ifsc_code || 'MRID0000001',
        branch_code: homeBranch?.code || '01',
        swift_code: homeBranch?.swift_code || 'MRIDINBBMUM'
      },
      accounts,
      cards,
      beneficiaries,
      transactions,
      auditLogs,
      loans,
      fixedDeposits,
      recurringDeposits,
      billPayments,
      cheques,
      upiProfile: upiProfile
        ? { upi_id: upiProfile.upi_id, linked_account_id: upiProfile.linked_account_id, status: upiProfile.status, has_pin: Boolean(upiProfile.upi_pin_hash) }
        : null,
      merchants,
      fraudAlerts,
      complianceCases,
      supportTickets,
      security: {
        credit_score: security?.credit_score || 765,
        mfa_enabled: Boolean(security?.mfa_enabled),
        has_txn_pin: Boolean(security?.txn_pin_hash),
        failed_pin_attempts: security?.failed_pin_attempts || 0
      }
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.patch('/api/bank/customers/:userId/profile', authenticate, requireRole('bank_teller', 'bank_officer', 'admin'), async (req, res) => {
  try {
    const userId = Number(req.params.userId);
    const customer = await store.findOne('users', { id: userId, role: 'customer' });
    if (!customer) return res.status(404).json({ error: 'Customer not found' });

    const { fullName, phone, dob, nationalId, panNumber, address, preferredCurrency, status } = req.body || {};
    const patch = {};
    if (fullName !== undefined && String(fullName).trim()) patch.full_name = String(fullName).trim();
    if (phone !== undefined) patch.phone = String(phone).trim();
    if (dob !== undefined) patch.dob = String(dob).trim();
    if (nationalId !== undefined) patch.national_id = String(nationalId).trim();
    if (panNumber !== undefined) patch.pan_number = String(panNumber).trim().toUpperCase();
    if (address !== undefined) patch.address = String(address).trim();
    if (preferredCurrency !== undefined) patch.preferred_currency = getCurrencyMeta(preferredCurrency).code;

    if (status !== undefined && status !== customer.status) {
      if (!['bank_officer', 'admin'].includes(req.user.role)) {
        return res.status(403).json({ error: 'Only a Bank Officer or Admin can suspend/activate customer login' });
      }
      if (!['active', 'suspended'].includes(status)) {
        return res.status(400).json({ error: 'Invalid user status' });
      }
      patch.status = status;
    }

    if (Object.keys(patch).length === 0) {
      return res.status(400).json({ error: 'No profile changes provided' });
    }

    await withTransaction(async (tx) => {
      await tx.update('users', { id: userId }, patch);
      if (patch.status === 'suspended') {
        await tx.delete('sessions', { user_id: userId });
      }
      await writeAuditLog(tx, {
        actorUserId: req.user.id,
        actorEmail: req.user.email,
        actorRole: req.user.role,
        action: 'CUSTOMER_PROFILE_UPDATED',
        targetType: 'user',
        targetId: customer.email,
        details: `Updated customer profile fields: ${Object.keys(patch).join(', ')}`
      });
    });

    res.json({ customer: sanitizeUser(await store.findOne('users', { id: userId })) });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/bank/customers/:userId/branch', authenticate, requireRole('bank_teller', 'bank_officer', 'admin'), async (req, res) => {
  try {
    const userId = Number(req.params.userId);
    const { branchId, applyToAccounts = true } = req.body || {};
    const customer = await store.findOne('users', { id: userId, role: 'customer' });
    if (!customer) return res.status(404).json({ error: 'Customer not found' });

    const branch = await store.findOne('branches', { id: Number(branchId) });
    if (!branch) return res.status(404).json({ error: 'Target branch not found' });

    await withTransaction(async (tx) => {
      await tx.update('users', { id: userId }, { branch_id: branch.id });
      if (applyToAccounts) {
        const accs = await tx.findMany('accounts', { user_id: userId, is_internal_gl: 0 });
        for (const a of accs) {
          if (a.status !== 'closed') {
            await tx.update('accounts', { id: a.id }, { branch_id: branch.id });
          }
        }
      }
      await writeAuditLog(tx, {
        actorUserId: req.user.id,
        actorEmail: req.user.email,
        actorRole: req.user.role,
        action: 'CUSTOMER_BRANCH_CHANGED',
        targetType: 'user',
        targetId: customer.email,
        details: `Changed home branch to ${branch.name} (${branch.ifsc_code})${applyToAccounts ? ' and migrated open accounts' : ''}`
      });
    });

    res.json({ ok: true, branch });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/bank/customers/:userId/accounts', authenticate, requireRole('bank_teller', 'bank_officer', 'admin'), async (req, res) => {
  try {
    const userId = Number(req.params.userId);
    const customer = await store.findOne('users', { id: userId, role: 'customer' });
    if (!customer) return res.status(404).json({ error: 'Customer not found' });

    const { accountType = 'savings', accountName = '', branchId, currency = 'INR', initialCashDepositCents = 0 } = req.body || {};
    if (!['savings', 'checking', 'business'].includes(accountType)) {
      return res.status(400).json({ error: 'Account type must be savings, checking, or business' });
    }
    const validCurrency = getCurrencyMeta(currency).code;
    const settings = await getSettingsMap(store);
    const limit = customer.kyc_status === 'verified' ? settings.verifiedDailyLimitCents : settings.defaultDailyLimitCents;

    const created = await withTransaction(async (tx) => {
      const resAcc = await createCustomerAccountRecord(tx, {
        userId,
        branchId: Number(branchId) || customer.branch_id || 1,
        accountType,
        accountName: accountName.trim() || `${accountType.charAt(0).toUpperCase() + accountType.slice(1)} (${validCurrency})`,
        currency: validCurrency,
        dailyLimitCents: limit
      });
      await writeAuditLog(tx, {
        actorUserId: req.user.id,
        actorEmail: req.user.email,
        actorRole: req.user.role,
        action: 'BRANCH_ACCOUNT_OPENED',
        targetType: 'account',
        targetId: resAcc.account.account_number,
        details: `Opened ${validCurrency} ${accountType} account for ${customer.email}`
      });
      return resAcc;
    });

    const cashInt = Math.round(Number(initialCashDepositCents) || 0);
    if (cashInt > 0) {
      await tellerCashOperation({
        actorUser: req.user,
        accountNumber: created.account.account_number,
        operation: 'deposit',
        amountCents: cashInt,
        description: 'Opening Branch Cash Deposit'
      });
    }

    res.status(201).json({
      account: await store.findOne('accounts', { id: created.account.id }),
      card: created.card
    });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/bank/customers/:userId/reset-password', authenticate, requireRole('bank_officer', 'admin'), async (req, res) => {
  try {
    const userId = Number(req.params.userId);
    const { newPassword } = req.body || {};
    if (!newPassword || String(newPassword).length < 6) {
      return res.status(400).json({ error: 'New password must be at least 6 characters' });
    }
    const customer = await store.findOne('users', { id: userId, role: 'customer' });
    if (!customer) return res.status(404).json({ error: 'Customer not found' });

    await withTransaction(async (tx) => {
      await tx.update('users', { id: userId }, { password_hash: hashPassword(String(newPassword)) });
      await tx.delete('sessions', { user_id: userId });
      await writeAuditLog(tx, {
        actorUserId: req.user.id,
        actorEmail: req.user.email,
        actorRole: req.user.role,
        action: 'CUSTOMER_PASSWORD_RESET',
        targetType: 'user',
        targetId: customer.email,
        details: 'Reset portal password and revoked active sessions'
      });
    });

    res.json({ ok: true });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/bank/accounts/:accountId/branch', authenticate, requireRole('bank_teller', 'bank_officer', 'admin'), async (req, res) => {
  try {
    const acc = await store.findOne('accounts', { id: Number(req.params.accountId), is_internal_gl: 0 });
    if (!acc) return res.status(404).json({ error: 'Account not found' });
    if (acc.status === 'closed') return res.status(400).json({ error: 'Cannot transfer branch of a closed account' });

    const branch = await store.findOne('branches', { id: Number(req.body?.branchId) });
    if (!branch) return res.status(404).json({ error: 'Target branch not found' });

    await store.update('accounts', { id: acc.id }, { branch_id: branch.id });
    await writeAuditLog(store, {
      actorUserId: req.user.id,
      actorEmail: req.user.email,
      actorRole: req.user.role,
      action: 'ACCOUNT_BRANCH_CHANGED',
      targetType: 'account',
      targetId: acc.account_number,
      details: `Transferred account branch to ${branch.name} (${branch.ifsc_code})`
    });

    res.json({ account: await store.findOne('accounts', { id: acc.id }), branch });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/bank/accounts/:accountId/limit', authenticate, requireRole('bank_officer', 'admin'), async (req, res) => {
  try {
    const acc = await store.findOne('accounts', { id: Number(req.params.accountId), is_internal_gl: 0 });
    if (!acc) return res.status(404).json({ error: 'Account not found' });

    const patch = {};
    if (req.body?.dailyLimitCents !== undefined) {
      const lim = Math.round(Number(req.body.dailyLimitCents));
      if (!Number.isFinite(lim) || lim <= 0) return res.status(400).json({ error: 'Valid positive limit required' });
      patch.daily_limit_cents = lim;
    }
    if (req.body?.accountName !== undefined && String(req.body.accountName).trim()) {
      patch.account_name = String(req.body.accountName).trim();
    }
    if (Object.keys(patch).length === 0) return res.status(400).json({ error: 'No account updates provided' });

    await store.update('accounts', { id: acc.id }, patch);
    await writeAuditLog(store, {
      actorUserId: req.user.id,
      actorEmail: req.user.email,
      actorRole: req.user.role,
      action: 'ACCOUNT_UPDATED',
      targetType: 'account',
      targetId: acc.account_number,
      details: `Updated ${Object.keys(patch).join(', ')}`
    });

    res.json({ account: await store.findOne('accounts', { id: acc.id }) });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/bank/accounts/:accountId/cards', authenticate, requireRole('bank_teller', 'bank_officer', 'admin'), async (req, res) => {
  try {
    const acc = await store.findOne('accounts', { id: Number(req.params.accountId), is_internal_gl: 0 });
    if (!acc) return res.status(404).json({ error: 'Account not found' });
    if (acc.status !== 'active') return res.status(400).json({ error: `Cannot issue card for a ${acc.status} account` });
    const owner = await store.findOne('users', { id: acc.user_id });
    if (!owner) return res.status(404).json({ error: 'Account owner not found' });

    const card = await withTransaction(async (tx) => {
      const created = await issueCardRecord(tx, { account: acc, user: owner });
      await writeAuditLog(tx, {
        actorUserId: req.user.id,
        actorEmail: req.user.email,
        actorRole: req.user.role,
        action: 'BRANCH_CARD_ISSUED',
        targetType: 'account',
        targetId: acc.account_number,
        details: `Issued ${created.network} ending in ${created.card_number.slice(-4)} for ${owner.email}`
      });
      return created;
    });

    res.status(201).json({ card });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/bank/cards/:cardId/status', authenticate, requireRole('bank_teller', 'bank_officer', 'admin'), async (req, res) => {
  try {
    const { status } = req.body || {};
    if (!['active', 'frozen', 'cancelled'].includes(status)) {
      return res.status(400).json({ error: 'Invalid card status' });
    }
    if (status === 'cancelled' && !['bank_officer', 'admin'].includes(req.user.role)) {
      return res.status(403).json({ error: 'Only a Bank Officer or Admin can permanently cancel a card' });
    }
    const card = await store.findOne('cards', { id: Number(req.params.cardId) });
    if (!card) return res.status(404).json({ error: 'Card not found' });
    if (card.status === 'cancelled') return res.status(400).json({ error: 'Cancelled cards cannot be reactivated' });

    await store.update('cards', { id: card.id }, { status });
    await writeAuditLog(store, {
      actorUserId: req.user.id,
      actorEmail: req.user.email,
      actorRole: req.user.role,
      action: `CARD_STATUS_${status.toUpperCase()}`,
      targetType: 'card',
      targetId: `****${card.card_number.slice(-4)}`,
      details: `Card status changed from ${card.status} to ${status}`
    });

    res.json({ card: await store.findOne('cards', { id: card.id }) });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/bank/cards/:cardId/limit', authenticate, requireRole('bank_officer', 'admin'), async (req, res) => {
  try {
    const card = await store.findOne('cards', { id: Number(req.params.cardId) });
    if (!card) return res.status(404).json({ error: 'Card not found' });
    if (card.status === 'cancelled') return res.status(400).json({ error: 'Cancelled card cannot be modified' });

    const limitCents = Math.round(Number(req.body?.dailySpendLimitCents));
    if (!Number.isFinite(limitCents) || limitCents <= 0) {
      return res.status(400).json({ error: 'Valid positive daily spend limit required' });
    }
    await store.update('cards', { id: card.id }, { daily_spend_limit_cents: limitCents });
    await writeAuditLog(store, {
      actorUserId: req.user.id,
      actorEmail: req.user.email,
      actorRole: req.user.role,
      action: 'CARD_LIMIT_UPDATED',
      targetType: 'card',
      targetId: `****${card.card_number.slice(-4)}`,
      details: `Updated card daily spend limit to ${limitCents} minor units`
    });
    res.json({ card: await store.findOne('cards', { id: card.id }) });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/bank/users/:userId/kyc', authenticate, requireRole('bank_officer', 'admin'), async (req, res) => {
  try {
    const { kycStatus } = req.body || {};
    if (!['pending', 'standard', 'verified', 'rejected'].includes(kycStatus)) {
      return res.status(400).json({ error: 'Invalid KYC status' });
    }
    const user = await store.findOne('users', { id: Number(req.params.userId), role: 'customer' });
    if (!user) return res.status(404).json({ error: 'Customer not found' });

    const settings = await getSettingsMap(store);
    const newLimit = kycStatus === 'verified' ? settings.verifiedDailyLimitCents : settings.defaultDailyLimitCents;

    await withTransaction(async (tx) => {
      await tx.update('users', { id: user.id }, { kyc_status: kycStatus });
      await tx.update('accounts', { user_id: user.id, is_internal_gl: 0 }, { daily_limit_cents: newLimit });
      await writeAuditLog(tx, {
        actorUserId: req.user.id,
        actorEmail: req.user.email,
        actorRole: req.user.role,
        action: 'KYC_TIER_UPDATED',
        targetType: 'user',
        targetId: user.email,
        details: `Updated KYC status to ${kycStatus}`
      });
    });

    res.json({ user: sanitizeUser(await store.findOne('users', { id: user.id })) });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/bank/transactions/:id/review', authenticate, requireRole('bank_officer', 'branch_manager', 'admin'), async (req, res) => {
  try {
    const { decision, note } = req.body || {};
    const txn = await reviewPendingTransaction({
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

app.post('/api/bank/transactions/:id/reverse', authenticate, requireRole('bank_officer', 'admin'), async (req, res) => {
  try {
    const txn = await reverseCompletedTransaction({
      actorUser: req.user,
      transactionId: Number(req.params.id),
      reason: req.body?.reason || ''
    });
    res.json({ transaction: txn });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// ==========================================
// SYSTEM ADMIN ROUTES
// ==========================================

app.get('/api/admin/overview', authenticate, requireRole('admin', 'auditor'), async (req, res) => {
  try {
    const integrity = await verifyAccountingIntegrity();
    const dbStatus = await getDbStatus();
    const glAccounts = await store.findMany('accounts', { is_internal_gl: 1 }, { orderBy: 'id', ascending: true });
    const custAccounts = await store.findMany('accounts', { is_internal_gl: 0 });
    const rawBranches = await store.findMany('branches', {}, { orderBy: 'code', ascending: true });
    const { rows: fxRates, map: ratesToInr } = await getFxRatesMap(store);

    const branches = rawBranches.map((b) => {
      const bAccs = custAccounts.filter((a) => a.branch_id === b.id);
      let depInr = 0;
      for (const a of bAccs) {
        const rate = ratesToInr[a.currency] ?? 1;
        const factor = a.currency === 'JPY' ? 1 : 100;
        depInr += Math.round((Number(a.balance_cents) / factor) * rate * 100);
      }
      return {
        ...b,
        account_count: bAccs.length,
        total_deposits_cents: depInr
      };
    });

    const allTxns = await store.findMany('transactions', {});
    let settledInr = 0;
    let pendingCount = 0;
    for (const t of allTxns) {
      if (t.status === 'pending_review') pendingCount++;
      if (t.status === 'completed') {
        const cur = t.currency || 'INR';
        const rate = ratesToInr[cur] ?? 1;
        const factor = cur === 'JPY' ? 1 : 100;
        settledInr += Math.round((Number(t.amount_cents) / factor) * rate * 100);
      }
    }

    const settings = await getSettingsMap(store);

    res.json({
      integrity,
      dbStatus,
      glAccounts,
      branches,
      fxRates,
      txnStats: {
        total_txns: allTxns.length,
        settled_volume_cents: settledInr,
        pending_count: pendingCount
      },
      settings: settings.rows
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/admin/supabase-schema', authenticate, requireRole('admin'), (_req, res) => {
  res.json({ schemaSql: getSchemaSqlText() });
});

app.get('/api/admin/users', authenticate, requireRole('admin', 'auditor'), async (req, res) => {
  try {
    const rawUsers = await store.findMany('users', {}, { orderBy: 'created_at', ascending: false });
    const branches = await store.findMany('branches', {});
    const accounts = await store.findMany('accounts', { is_internal_gl: 0 });
    const { map: ratesToInr } = await getFxRatesMap(store);

    const branchById = new Map(branches.map((b) => [b.id, b]));
    const users = rawUsers.map((u) => {
      const uAccs = accounts.filter((a) => a.user_id === u.id);
      let balInr = 0;
      for (const a of uAccs) {
        const rate = ratesToInr[a.currency] ?? 1;
        const factor = a.currency === 'JPY' ? 1 : 100;
        balInr += Math.round((Number(a.balance_cents) / factor) * rate * 100);
      }
      return {
        ...sanitizeUser(u),
        branch_name: branchById.get(u.branch_id)?.name || '',
        account_count: uAccs.length,
        total_balance_cents: balInr
      };
    });
    res.json({ users });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/admin/staff', authenticate, requireRole('admin'), async (req, res) => {
  try {
    const { fullName, email, password, role, branchId = 1, phone = '' } = req.body || {};
    if (!fullName?.trim() || !email?.trim() || !password) {
      return res.status(400).json({ error: 'Full name, email, and password are required' });
    }
    const allowedStaffRoles = [
      'bank_teller',
      'bank_officer',
      'admin',
      'branch_manager',
      'compliance_officer',
      'fraud_analyst',
      'treasury_officer',
      'auditor',
      'support_agent'
    ];
    if (!allowedStaffRoles.includes(role)) {
      return res.status(400).json({ error: 'Invalid employee role' });
    }
    const normalizedEmail = email.trim().toLowerCase();
    if (await store.findOne('users', { email: normalizedEmail })) {
      return res.status(409).json({ error: 'Email already exists' });
    }

    const created = await store.insert('users', {
      email: normalizedEmail,
      password_hash: hashPassword(password),
      full_name: fullName.trim(),
      phone,
      role,
      status: 'active',
      kyc_status: 'verified',
      preferred_currency: 'INR',
      branch_id: Number(branchId) || 1,
      created_at: new Date().toISOString()
    });

    await writeAuditLog(store, {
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

app.post('/api/admin/users/:id/status', authenticate, requireRole('admin'), async (req, res) => {
  try {
    const targetId = Number(req.params.id);
    const { status } = req.body || {};
    if (!['active', 'suspended'].includes(status)) {
      return res.status(400).json({ error: 'Status must be active or suspended' });
    }
    if (targetId === req.user.id && status === 'suspended') {
      return res.status(400).json({ error: 'Cannot suspend your own active admin session' });
    }

    const target = await store.findOne('users', { id: targetId });
    if (!target) return res.status(404).json({ error: 'User not found' });

    await store.update('users', { id: targetId }, { status });
    if (status === 'suspended') {
      await store.delete('sessions', { user_id: targetId });
    }

    await writeAuditLog(store, {
      actorUserId: req.user.id,
      actorEmail: req.user.email,
      actorRole: req.user.role,
      action: status === 'suspended' ? 'USER_SUSPENDED' : 'USER_ACTIVATED',
      targetType: 'user',
      targetId: target.email,
      details: `User login status changed to ${status}`
    });

    res.json({ user: sanitizeUser(await store.findOne('users', { id: targetId })) });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.get('/api/admin/users/:id', authenticate, requireRole('admin', 'auditor'), async (req, res) => {
  try {
    const targetId = Number(req.params.id);
    const target = await store.findOne('users', { id: targetId });
    if (!target) return res.status(404).json({ error: 'User not found' });

    const branches = await store.findMany('branches', {}, { orderBy: 'code', ascending: true });
    const branch = branches.find((b) => b.id === target.branch_id);
    const allLogs = await store.findMany('audit_logs', {}, { orderBy: 'id', ascending: false, limit: 250 });
    const activityLogs = allLogs
      .filter((l) => l.actor_user_id === targetId || l.target_id === target.email || l.target_id === String(targetId))
      .slice(0, 50);

    const allTxns = await store.findMany('transactions', {}, { orderBy: 'created_at', ascending: false, limit: 300 });
    const reviewedTxnsCount = allTxns.filter((t) => t.reviewed_by_user_id === targetId).length;
    const initiatedTxnsCount = allTxns.filter((t) => t.initiated_by_user_id === targetId).length;

    res.json({
      user: {
        ...sanitizeUser(target),
        branch_name: branch?.name || '',
        branch_ifsc: branch?.ifsc_code || 'MRID0000001'
      },
      branches,
      activityLogs,
      stats: {
        reviewedTxnsCount,
        initiatedTxnsCount,
        auditEventsCount: activityLogs.length
      }
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.patch('/api/admin/users/:id', authenticate, requireRole('admin'), async (req, res) => {
  try {
    const targetId = Number(req.params.id);
    const target = await store.findOne('users', { id: targetId });
    if (!target) return res.status(404).json({ error: 'User not found' });

    const { fullName, phone, role, branchId, status } = req.body || {};
    const patch = {};
    if (fullName !== undefined && String(fullName).trim()) patch.full_name = String(fullName).trim();
    if (phone !== undefined) patch.phone = String(phone).trim();
    if (branchId !== undefined) patch.branch_id = Number(branchId);
    if (role !== undefined && role !== target.role) {
      const validRoles = ['customer', 'bank_teller', 'bank_officer', 'admin', 'branch_manager', 'compliance_officer', 'fraud_analyst', 'treasury_officer', 'auditor', 'support_agent'];
      if (!validRoles.includes(role)) return res.status(400).json({ error: 'Invalid role' });
      patch.role = role;
    }
    if (status !== undefined && ['active', 'suspended'].includes(status)) {
      if (targetId === req.user.id && status === 'suspended') {
        return res.status(400).json({ error: 'Cannot suspend your own active admin session' });
      }
      patch.status = status;
    }

    if (Object.keys(patch).length === 0) return res.status(400).json({ error: 'No fields to update' });

    await store.update('users', { id: targetId }, patch);
    if (patch.status === 'suspended') await store.delete('sessions', { user_id: targetId });

    await writeAuditLog(store, {
      actorUserId: req.user.id,
      actorEmail: req.user.email,
      actorRole: req.user.role,
      action: 'ADMIN_USER_UPDATED',
      targetType: 'user',
      targetId: target.email,
      details: `Updated fields: ${Object.keys(patch).join(', ')}`
    });

    res.json({ user: sanitizeUser(await store.findOne('users', { id: targetId })) });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/admin/users/:id/reset-password', authenticate, requireRole('admin'), async (req, res) => {
  try {
    const targetId = Number(req.params.id);
    const { newPassword } = req.body || {};
    if (!newPassword || String(newPassword).length < 6) {
      return res.status(400).json({ error: 'New password must be at least 6 characters' });
    }
    const target = await store.findOne('users', { id: targetId });
    if (!target) return res.status(404).json({ error: 'User not found' });

    await withTransaction(async (tx) => {
      await tx.update('users', { id: targetId }, { password_hash: hashPassword(String(newPassword)) });
      await tx.delete('sessions', { user_id: targetId });
      await writeAuditLog(tx, {
        actorUserId: req.user.id,
        actorEmail: req.user.email,
        actorRole: req.user.role,
        action: 'ADMIN_PASSWORD_RESET',
        targetType: 'user',
        targetId: target.email,
        details: 'Admin reset password and revoked active sessions'
      });
    });

    res.json({ ok: true });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.put('/api/admin/settings', authenticate, requireRole('admin'), async (req, res) => {
  try {
    const updates = req.body?.settings;
    if (!updates || typeof updates !== 'object') {
      return res.status(400).json({ error: 'Settings payload required' });
    }
    const now = new Date().toISOString();
    await withTransaction(async (tx) => {
      for (const [key, val] of Object.entries(updates)) {
        await tx.update('bank_settings', { key }, { value: String(val), updated_at: now });
      }
      await writeAuditLog(tx, {
        actorUserId: req.user.id,
        actorEmail: req.user.email,
        actorRole: req.user.role,
        action: 'BANK_SETTINGS_UPDATED',
        targetType: 'settings',
        targetId: 'global',
        details: JSON.stringify(updates)
      });
    });
    res.json({ settings: (await getSettingsMap(store)).rows });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.put('/api/admin/fx-rates', authenticate, requireRole('admin'), async (req, res) => {
  try {
    const rates = req.body?.rates;
    if (!rates || typeof rates !== 'object') {
      return res.status(400).json({ error: 'FX rates object required' });
    }
    const now = new Date().toISOString();
    await withTransaction(async (tx) => {
      for (const [code, rateVal] of Object.entries(rates)) {
        if (code === 'INR') continue;
        const num = Number(rateVal);
        if (!Number.isFinite(num) || num <= 0) continue;
        await tx.update('fx_rates', { currency_code: code }, { rate_to_inr: num, updated_at: now });
      }
      await writeAuditLog(tx, {
        actorUserId: req.user.id,
        actorEmail: req.user.email,
        actorRole: req.user.role,
        action: 'FX_RATES_UPDATED',
        targetType: 'fx_rates',
        targetId: 'INR_BASE',
        details: JSON.stringify(rates)
      });
    });
    res.json({ ratesToInr: (await getFxRatesMap(store)).map });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/admin/branches', authenticate, requireRole('admin'), async (req, res) => {
  try {
    const { code, name, ifscCode, routingNumber, swiftCode, city } = req.body || {};
    if (!code?.trim() || !name?.trim() || !(ifscCode?.trim() || routingNumber?.trim()) || !city?.trim()) {
      return res.status(400).json({ error: 'Branch code, name, IFSC code, and city are required' });
    }
    const cleanCode = code.trim().padStart(2, '0').slice(0, 2);
    const ifsc = (ifscCode || routingNumber).trim().toUpperCase();
    const branch = await store.insert('branches', {
      code: cleanCode,
      name: name.trim(),
      ifsc_code: ifsc,
      routing_number: ifsc,
      swift_code: (swiftCode || 'MRIDINBBXXX').trim().toUpperCase(),
      city: city.trim(),
      created_at: new Date().toISOString()
    });
    await writeAuditLog(store, {
      actorUserId: req.user.id,
      actorEmail: req.user.email,
      actorRole: req.user.role,
      action: 'BRANCH_CREATED',
      targetType: 'branch',
      targetId: branch.code,
      details: `Created branch ${branch.name} (${branch.ifsc_code})`
    });
    res.status(201).json({ branch });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/admin/interest-batch', authenticate, requireRole('admin'), async (req, res) => {
  try {
    const result = await runMonthlyInterestBatch({ actorUser: req.user });
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.get('/api/admin/audit-logs', authenticate, requireRole('admin', 'auditor'), async (req, res) => {
  const limit = Math.min(200, Number(req.query.limit) || 100);
  const logs = await store.findMany('audit_logs', {}, { orderBy: 'id', ascending: false, limit });
  res.json({ logs });
});

// Modular Ecosystem Routers (UPI, FD/RD/Loans/BBPS/Cheques/ATM/Merchants, Risk/Compliance/Treasury/Support)
app.use('/api/upi', createUpiRouter({ authenticate }));
app.use('/api/products', createProductsRouter({ authenticate }));
app.use('/api', createOperationsRouter({ authenticate, requireRole, sanitizeUser }));

app.use('/api', (_req, res) => {
  res.status(404).json({ error: 'API endpoint not found' });
});

// Serve built frontend in local production (skip on Netlify where CDN serves dist/)
const isServerless = Boolean(process.env.NETLIFY || process.env.AWS_LAMBDA_FUNCTION_NAME);
const distPath = path.join(MODULE_DIR, '..', 'dist');
if (!isServerless && fs.existsSync(distPath)) {
  app.use(express.static(distPath));
  app.get('/{*splat}', (_req, res) => {
    res.sendFile(path.join(distPath, 'index.html'));
  });
}

app.use((err, _req, res, _next) => {
  console.error('Unhandled API error:', err);
  if (res.headersSent) return;
  res.status(500).json({ error: err?.message || 'Internal server error' });
});
