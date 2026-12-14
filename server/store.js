import 'dotenv/config';
import { createClient } from '@supabase/supabase-js';
import pg from 'pg';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const MODULE_DIR = import.meta.url ? path.dirname(fileURLToPath(import.meta.url)) : null;
const ROOT_DIR = MODULE_DIR ? path.join(MODULE_DIR, '..') : process.cwd();
const IS_SERVERLESS = Boolean(process.env.NETLIFY || process.env.AWS_LAMBDA_FUNCTION_NAME);
const SQLITE_PATH = IS_SERVERLESS ? '/tmp/bank.sqlite' : path.join(ROOT_DIR, 'bank.sqlite');
const SCHEMA_SQL_PATH = fs.existsSync(path.join(ROOT_DIR, 'supabase', 'schema.sql'))
  ? path.join(ROOT_DIR, 'supabase', 'schema.sql')
  : path.join(process.cwd(), 'supabase', 'schema.sql');

const { Pool } = pg;

const SUPABASE_URL = process.env.SUPABASE_URL?.trim() || '';
const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim() || '';
const DATABASE_URL = process.env.DATABASE_URL?.trim() || '';

const isValidSupabaseUrl = SUPABASE_URL.startsWith('https://') && !SUPABASE_URL.includes('your-project-ref');
const isValidServiceKey = Boolean(SUPABASE_SERVICE_ROLE_KEY) && !SUPABASE_SERVICE_ROLE_KEY.includes('your-service-role-key');
const isValidDatabaseUrl = DATABASE_URL.startsWith('postgres');

let mode = 'local_sqlite';
if (isValidDatabaseUrl) {
  mode = 'supabase_postgres';
} else if (isValidSupabaseUrl && isValidServiceKey) {
  mode = 'supabase_client';
}

let sqliteDb = null;
let pgPool = null;
let supabaseClient = null;
let lastConnectionError = null;
let schemaReady = false;

const NUMERIC_COLUMNS = new Set([
  'id',
  'user_id',
  'branch_id',
  'account_id',
  'from_account_id',
  'to_account_id',
  'transaction_id',
  'actor_user_id',
  'initiated_by_user_id',
  'reviewed_by_user_id',
  'linked_account_id',
  'funding_account_id',
  'requester_user_id',
  'payer_user_id',
  'assigned_to_user_id',
  'related_txn_id',
  'ticket_id',
  'sender_user_id',
  'owner_user_id',
  'last_txn_id',
  'card_id',
  'balance_cents',
  'available_cents',
  'daily_limit_cents',
  'daily_spend_limit_cents',
  'atm_limit_cents',
  'amount_cents',
  'target_amount_cents',
  'fee_cents',
  'balance_after_cents',
  'principal_cents',
  'maturity_amount_cents',
  'monthly_installment_cents',
  'total_deposited_cents',
  'outstanding_cents',
  'emi_cents',
  'cash_available_cents',
  'total_volume_cents',
  'interest_rate_bps',
  'tenure_months',
  'installments_paid',
  'emis_paid',
  'credit_score_snapshot',
  'credit_score',
  'risk_score',
  'failed_pin_attempts',
  'fee_bps',
  'is_internal_gl',
  'is_senior_citizen',
  'auto_renew',
  'is_autopay',
  'allow_online',
  'allow_international',
  'allow_contactless',
  'pan_verified',
  'aadhaar_verified',
  'pep_match',
  'sanctions_match',
  'is_read',
  'is_internal',
  'mfa_enabled',
  'is_trusted',
  'fx_rate',
  'rate_to_inr'
]);

function normalizeRow(row) {
  if (!row) return null;
  const out = {};
  for (const [k, v] of Object.entries(row)) {
    if (v !== null && v !== undefined && NUMERIC_COLUMNS.has(k) && typeof v === 'string' && v !== '') {
      const n = Number(v);
      out[k] = Number.isNaN(n) ? v : n;
    } else {
      out[k] = v;
    }
  }
  return out;
}

function initSqliteSchema(db) {
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS branches (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      code TEXT UNIQUE NOT NULL,
      name TEXT NOT NULL,
      ifsc_code TEXT NOT NULL,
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
      role TEXT NOT NULL CHECK(role IN ('customer', 'bank_teller', 'bank_officer', 'admin', 'branch_manager', 'compliance_officer', 'fraud_analyst', 'treasury_officer', 'auditor', 'support_agent')),
      status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'suspended')),
      kyc_status TEXT NOT NULL DEFAULT 'standard' CHECK(kyc_status IN ('pending', 'standard', 'verified', 'rejected')),
      dob TEXT,
      national_id TEXT,
      pan_number TEXT,
      address TEXT,
      preferred_currency TEXT NOT NULL DEFAULT 'INR',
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
      account_type TEXT NOT NULL CHECK(account_type IN ('savings', 'checking', 'business', 'gl_asset', 'gl_liability', 'gl_income', 'gl_expense')),
      account_name TEXT NOT NULL,
      currency TEXT NOT NULL DEFAULT 'INR',
      balance_cents INTEGER NOT NULL DEFAULT 0,
      available_cents INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'frozen', 'closed')),
      daily_limit_cents INTEGER NOT NULL DEFAULT 10000000,
      is_internal_gl INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS cards (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      account_id INTEGER NOT NULL REFERENCES accounts(id),
      user_id INTEGER NOT NULL REFERENCES users(id),
      card_number TEXT UNIQUE NOT NULL,
      cardholder_name TEXT NOT NULL,
      network TEXT NOT NULL DEFAULT 'RuPay Platinum',
      expiry TEXT NOT NULL,
      cvv TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'frozen', 'cancelled')),
      daily_spend_limit_cents INTEGER NOT NULL DEFAULT 10000000,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS transactions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      reference_id TEXT UNIQUE NOT NULL,
      type TEXT NOT NULL CHECK(type IN ('deposit', 'withdrawal', 'internal_transfer', 'wire_transfer', 'fx_transfer', 'fee', 'interest_payout', 'teller_deposit', 'teller_withdrawal', 'capital_injection', 'upi_transfer', 'bill_payment', 'fd_booking', 'fd_payout', 'rd_installment', 'loan_disbursement', 'loan_repayment', 'atm_withdrawal', 'cheque_clearing', 'merchant_payment', 'refund')),
      rail TEXT NOT NULL DEFAULT 'IMPS',
      from_account_id INTEGER REFERENCES accounts(id),
      to_account_id INTEGER REFERENCES accounts(id),
      currency TEXT NOT NULL DEFAULT 'INR',
      amount_cents INTEGER NOT NULL,
      target_currency TEXT,
      target_amount_cents INTEGER,
      fx_rate REAL DEFAULT 1.0,
      fee_cents INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL CHECK(status IN ('completed', 'pending_review', 'rejected', 'reversed', 'pending', 'processing', 'failed', 'expired')),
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
      currency TEXT NOT NULL DEFAULT 'INR',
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
      ifsc_code TEXT DEFAULT 'MRID0000001',
      bank_name TEXT NOT NULL DEFAULT 'Meridian India Core Bank',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS bank_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      description TEXT,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS fx_rates (
      currency_code TEXT PRIMARY KEY,
      rate_to_inr REAL NOT NULL,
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

    CREATE TABLE IF NOT EXISTS upi_profiles (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER UNIQUE NOT NULL REFERENCES users(id),
      upi_id TEXT UNIQUE NOT NULL,
      linked_account_id INTEGER NOT NULL REFERENCES accounts(id),
      upi_pin_hash TEXT,
      status TEXT NOT NULL DEFAULT 'active',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS upi_collect_requests (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      requester_user_id INTEGER NOT NULL REFERENCES users(id),
      requester_upi_id TEXT NOT NULL,
      payer_upi_id TEXT NOT NULL,
      payer_user_id INTEGER REFERENCES users(id),
      account_id INTEGER REFERENCES accounts(id),
      amount_cents INTEGER NOT NULL,
      note TEXT,
      status TEXT NOT NULL DEFAULT 'pending',
      transaction_id INTEGER REFERENCES transactions(id),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS fixed_deposits (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id),
      funding_account_id INTEGER NOT NULL REFERENCES accounts(id),
      td_number TEXT UNIQUE NOT NULL,
      principal_cents INTEGER NOT NULL,
      currency TEXT NOT NULL DEFAULT 'INR',
      interest_rate_bps INTEGER NOT NULL,
      tenure_months INTEGER NOT NULL,
      is_senior_citizen INTEGER NOT NULL DEFAULT 0,
      auto_renew INTEGER NOT NULL DEFAULT 0,
      maturity_action TEXT NOT NULL DEFAULT 'credit_account',
      maturity_amount_cents INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'active',
      starts_at TEXT NOT NULL,
      matures_at TEXT NOT NULL,
      closed_at TEXT
    );

    CREATE TABLE IF NOT EXISTS recurring_deposits (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id),
      funding_account_id INTEGER NOT NULL REFERENCES accounts(id),
      rd_number TEXT UNIQUE NOT NULL,
      monthly_installment_cents INTEGER NOT NULL,
      currency TEXT NOT NULL DEFAULT 'INR',
      interest_rate_bps INTEGER NOT NULL,
      tenure_months INTEGER NOT NULL,
      installments_paid INTEGER NOT NULL DEFAULT 1,
      total_deposited_cents INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'active',
      next_due_at TEXT NOT NULL,
      matures_at TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS loans (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id),
      account_id INTEGER NOT NULL REFERENCES accounts(id),
      loan_number TEXT UNIQUE NOT NULL,
      loan_type TEXT NOT NULL,
      principal_cents INTEGER NOT NULL,
      outstanding_cents INTEGER NOT NULL,
      interest_rate_bps INTEGER NOT NULL,
      tenure_months INTEGER NOT NULL,
      emi_cents INTEGER NOT NULL,
      emis_paid INTEGER NOT NULL DEFAULT 0,
      credit_score_snapshot INTEGER NOT NULL DEFAULT 750,
      status TEXT NOT NULL DEFAULT 'applied',
      purpose TEXT,
      reviewed_by_user_id INTEGER REFERENCES users(id),
      created_at TEXT NOT NULL,
      disbursed_at TEXT
    );

    CREATE TABLE IF NOT EXISTS bill_payments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id),
      account_id INTEGER NOT NULL REFERENCES accounts(id),
      category TEXT NOT NULL,
      biller_name TEXT NOT NULL,
      consumer_number TEXT NOT NULL,
      amount_cents INTEGER NOT NULL,
      is_autopay INTEGER NOT NULL DEFAULT 0,
      frequency TEXT NOT NULL DEFAULT 'once',
      next_run_at TEXT,
      status TEXT NOT NULL DEFAULT 'completed',
      transaction_id INTEGER REFERENCES transactions(id),
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS scheduled_transfers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id),
      from_account_id INTEGER NOT NULL REFERENCES accounts(id),
      to_account_number TEXT NOT NULL,
      amount_cents INTEGER NOT NULL,
      rail TEXT NOT NULL DEFAULT 'NEFT',
      description TEXT,
      frequency TEXT NOT NULL DEFAULT 'once',
      next_run_at TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'active',
      last_txn_id INTEGER REFERENCES transactions(id),
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS card_controls (
      card_id INTEGER PRIMARY KEY REFERENCES cards(id) ON DELETE CASCADE,
      allow_online INTEGER NOT NULL DEFAULT 1,
      allow_international INTEGER NOT NULL DEFAULT 0,
      allow_contactless INTEGER NOT NULL DEFAULT 1,
      atm_limit_cents INTEGER NOT NULL DEFAULT 5000000,
      blocked_mcc_categories TEXT DEFAULT '',
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS fraud_alerts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id),
      transaction_id INTEGER REFERENCES transactions(id),
      alert_type TEXT NOT NULL,
      risk_score INTEGER NOT NULL DEFAULT 0,
      severity TEXT NOT NULL DEFAULT 'medium',
      reason TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'open',
      assigned_to_user_id INTEGER REFERENCES users(id),
      resolution_note TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS compliance_cases (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id),
      case_type TEXT NOT NULL,
      risk_rating TEXT NOT NULL DEFAULT 'low',
      pan_verified INTEGER NOT NULL DEFAULT 0,
      aadhaar_verified INTEGER NOT NULL DEFAULT 0,
      pep_match INTEGER NOT NULL DEFAULT 0,
      sanctions_match INTEGER NOT NULL DEFAULT 0,
      notes TEXT,
      status TEXT NOT NULL DEFAULT 'open',
      assigned_to_user_id INTEGER REFERENCES users(id),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS support_tickets (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ticket_number TEXT UNIQUE NOT NULL,
      user_id INTEGER NOT NULL REFERENCES users(id),
      category TEXT NOT NULL,
      related_txn_id INTEGER REFERENCES transactions(id),
      subject TEXT NOT NULL,
      description TEXT NOT NULL,
      priority TEXT NOT NULL DEFAULT 'medium',
      status TEXT NOT NULL DEFAULT 'open',
      assigned_to_user_id INTEGER REFERENCES users(id),
      resolution_note TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS ticket_messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ticket_id INTEGER NOT NULL REFERENCES support_tickets(id) ON DELETE CASCADE,
      sender_user_id INTEGER NOT NULL REFERENCES users(id),
      sender_role TEXT NOT NULL,
      is_internal INTEGER NOT NULL DEFAULT 0,
      message TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS notifications (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id),
      channel TEXT NOT NULL DEFAULT 'in_app',
      title TEXT NOT NULL,
      message TEXT NOT NULL,
      severity TEXT NOT NULL DEFAULT 'info',
      is_read INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS cheques (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id),
      account_id INTEGER NOT NULL REFERENCES accounts(id),
      cheque_number TEXT UNIQUE NOT NULL,
      payee_name TEXT,
      payee_account_id INTEGER REFERENCES accounts(id),
      payee_account_number TEXT,
      payee_user_id INTEGER REFERENCES users(id),
      amount_cents INTEGER DEFAULT 0,
      cheque_date TEXT,
      remarks TEXT,
      transaction_id INTEGER REFERENCES transactions(id),
      status TEXT NOT NULL DEFAULT 'issued',
      issued_at TEXT NOT NULL,
      presented_at TEXT,
      cleared_at TEXT,
      reviewed_by_user_id INTEGER REFERENCES users(id),
      rejection_reason TEXT
    );

    CREATE TABLE IF NOT EXISTS atms (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      atm_code TEXT UNIQUE NOT NULL,
      branch_id INTEGER REFERENCES branches(id),
      location_name TEXT NOT NULL,
      cash_available_cents INTEGER NOT NULL DEFAULT 50000000,
      status TEXT NOT NULL DEFAULT 'online',
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS user_security (
      user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      txn_pin_hash TEXT,
      mfa_enabled INTEGER NOT NULL DEFAULT 0,
      failed_pin_attempts INTEGER NOT NULL DEFAULT 0,
      locked_until TEXT,
      credit_score INTEGER NOT NULL DEFAULT 765,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS trusted_devices (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      device_label TEXT NOT NULL,
      ip_address TEXT,
      user_agent TEXT,
      last_seen_at TEXT NOT NULL,
      is_trusted INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS merchants (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      owner_user_id INTEGER NOT NULL REFERENCES users(id),
      account_id INTEGER NOT NULL REFERENCES accounts(id),
      merchant_code TEXT UNIQUE NOT NULL,
      business_name TEXT NOT NULL,
      category TEXT NOT NULL DEFAULT 'Retail',
      qr_vpa TEXT UNIQUE NOT NULL,
      total_volume_cents INTEGER NOT NULL DEFAULT 0,
      fee_bps INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'active',
      created_at TEXT NOT NULL
    );
  `);

  upgradeSqliteCheckConstraints(db);
}

function upgradeSqliteCheckConstraints(db) {
  const userTbl = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='users'").get();
  if (userTbl?.sql && !userTbl.sql.includes('fraud_analyst')) {
    db.exec(`
      PRAGMA foreign_keys = OFF;
      BEGIN TRANSACTION;
      CREATE TABLE users_v2 (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        email TEXT UNIQUE NOT NULL,
        password_hash TEXT NOT NULL,
        full_name TEXT NOT NULL,
        phone TEXT,
        role TEXT NOT NULL CHECK(role IN ('customer', 'bank_teller', 'bank_officer', 'admin', 'branch_manager', 'compliance_officer', 'fraud_analyst', 'treasury_officer', 'auditor', 'support_agent')),
        status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'suspended')),
        kyc_status TEXT NOT NULL DEFAULT 'standard' CHECK(kyc_status IN ('pending', 'standard', 'verified', 'rejected')),
        dob TEXT,
        national_id TEXT,
        pan_number TEXT,
        address TEXT,
        preferred_currency TEXT NOT NULL DEFAULT 'INR',
        branch_id INTEGER REFERENCES branches(id),
        created_at TEXT NOT NULL
      );
      INSERT INTO users_v2 SELECT * FROM users;
      DROP TABLE users;
      ALTER TABLE users_v2 RENAME TO users;
      COMMIT;
      PRAGMA foreign_keys = ON;
    `);
  }

  const txnTbl = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='transactions'").get();
  if (txnTbl?.sql && !txnTbl.sql.includes('upi_transfer')) {
    db.exec(`
      PRAGMA foreign_keys = OFF;
      BEGIN TRANSACTION;
      CREATE TABLE transactions_v2 (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        reference_id TEXT UNIQUE NOT NULL,
        type TEXT NOT NULL CHECK(type IN ('deposit', 'withdrawal', 'internal_transfer', 'wire_transfer', 'fx_transfer', 'fee', 'interest_payout', 'teller_deposit', 'teller_withdrawal', 'capital_injection', 'upi_transfer', 'bill_payment', 'fd_booking', 'fd_payout', 'rd_installment', 'loan_disbursement', 'loan_repayment', 'atm_withdrawal', 'cheque_clearing', 'merchant_payment', 'refund')),
        rail TEXT NOT NULL DEFAULT 'IMPS',
        from_account_id INTEGER REFERENCES accounts(id),
        to_account_id INTEGER REFERENCES accounts(id),
        currency TEXT NOT NULL DEFAULT 'INR',
        amount_cents INTEGER NOT NULL,
        target_currency TEXT,
        target_amount_cents INTEGER,
        fx_rate REAL DEFAULT 1.0,
        fee_cents INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL CHECK(status IN ('completed', 'pending_review', 'rejected', 'reversed', 'pending', 'processing', 'failed', 'expired')),
        description TEXT,
        initiated_by_user_id INTEGER REFERENCES users(id),
        reviewed_by_user_id INTEGER REFERENCES users(id),
        review_note TEXT,
        created_at TEXT NOT NULL,
        settled_at TEXT
      );
      INSERT INTO transactions_v2 SELECT * FROM transactions;
      DROP TABLE transactions;
      ALTER TABLE transactions_v2 RENAME TO transactions;
      COMMIT;
      PRAGMA foreign_keys = ON;
    `);
  }

  const chequeCols = db.prepare("PRAGMA table_info('cheques')").all().map((c) => c.name);
  const chequeMigrations = [
    ['payee_account_id', 'INTEGER REFERENCES accounts(id)'],
    ['payee_account_number', 'TEXT'],
    ['payee_user_id', 'INTEGER REFERENCES users(id)'],
    ['cheque_date', 'TEXT'],
    ['remarks', 'TEXT'],
    ['transaction_id', 'INTEGER REFERENCES transactions(id)'],
    ['presented_at', 'TEXT'],
    ['reviewed_by_user_id', 'INTEGER REFERENCES users(id)'],
    ['rejection_reason', 'TEXT']
  ];
  for (const [col, def] of chequeMigrations) {
    if (!chequeCols.includes(col)) {
      db.exec(`ALTER TABLE cheques ADD COLUMN ${col} ${def};`);
    }
  }
}

function sqliteHasRequiredSchema(db) {
  const cols = db.prepare("PRAGMA table_info('branches')").all();
  return cols.some((c) => c.name === 'ifsc_code');
}

export async function initStore() {
  if (mode === 'supabase_postgres') {
    try {
      pgPool = new Pool({
        connectionString: DATABASE_URL,
        connectionTimeoutMillis: 4000,
        ssl: DATABASE_URL.includes('localhost') || DATABASE_URL.includes('127.0.0.1')
          ? false
          : { rejectUnauthorized: false }
      });
      const schemaSql = fs.readFileSync(SCHEMA_SQL_PATH, 'utf8');
      await pgPool.query(schemaSql);
      schemaReady = true;
      lastConnectionError = null;
      return;
    } catch (err) {
      lastConnectionError = `Postgres connection failed: ${err.message}`;
      console.error(lastConnectionError);
      // Fallback to supabase_client if configured, else sqlite
      if (isValidSupabaseUrl && isValidServiceKey) {
        mode = 'supabase_client';
      } else {
        mode = 'local_sqlite';
      }
    }
  }

  if (mode === 'supabase_client') {
    try {
      supabaseClient = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
        auth: { persistSession: false, autoRefreshToken: false }
      });
      const { error } = await supabaseClient
        .from('branches')
        .select('id')
        .limit(1)
        .abortSignal(AbortSignal.timeout(4000));
      if (error) {
        const msg = String(error.message || '');
        if (/fetch failed|ENOTFOUND|ECONNREFUSED|ETIMEDOUT|AbortError|TimeoutError|aborted|timeout/i.test(msg)) {
          lastConnectionError = `Supabase unreachable (${msg}). Using Local SQLite fallback.`;
          console.warn(lastConnectionError);
          schemaReady = false;
          mode = 'local_sqlite';
        } else {
          lastConnectionError = `Supabase schema check: ${msg}. Run supabase/schema.sql in Supabase SQL Editor.`;
          schemaReady = false;
          return;
        }
      } else {
        schemaReady = true;
        lastConnectionError = null;
        return;
      }
    } catch (err) {
      lastConnectionError = `Supabase client failed: ${err.message}. Using Local SQLite fallback.`;
      schemaReady = false;
      mode = 'local_sqlite';
    }
  }

  // Local SQLite fallback (load node:sqlite dynamically so esbuild cannot strip the node: prefix)
  let sqliteModule;
  try {
    const builtinSqlite = typeof process.getBuiltinModule === 'function' ? process.getBuiltinModule('node:sqlite') : null;
    if (builtinSqlite) {
      sqliteModule = builtinSqlite;
    } else {
      const sqliteSpecifier = ['node', 'sqlite'].join(':');
      sqliteModule = await import(sqliteSpecifier);
    }
  } catch (err) {
    throw new Error(
      `Local SQLite fallback requires Node.js 22+ with node:sqlite (current ${process.version}). ` +
        `Set AWS_LAMBDA_JS_RUNTIME=nodejs22.x or configure SUPABASE_URL & SUPABASE_SERVICE_ROLE_KEY in Netlify Environment Variables. (${err.message})`
    );
  }
  const { DatabaseSync } = sqliteModule;
  sqliteDb = new DatabaseSync(SQLITE_PATH);
  if (fs.existsSync(SQLITE_PATH)) {
    const tables = sqliteDb.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='branches'").get();
    if (tables && !sqliteHasRequiredSchema(sqliteDb)) {
      sqliteDb.close();
      if (!IS_SERVERLESS) {
        const backupPath = path.join(ROOT_DIR, `bank-legacy-${Date.now()}.sqlite`);
        fs.renameSync(SQLITE_PATH, backupPath);
      } else {
        fs.unlinkSync(SQLITE_PATH);
      }
      sqliteDb = new DatabaseSync(SQLITE_PATH);
    }
  }
  initSqliteSchema(sqliteDb);
  schemaReady = true;
}

export async function getDbStatus() {
  let liveOk = false;
  let liveError = lastConnectionError;

  if (mode === 'supabase_postgres' && pgPool) {
    try {
      await pgPool.query('SELECT 1');
      liveOk = true;
      liveError = null;
    } catch (e) {
      liveError = e.message;
    }
  } else if (mode === 'supabase_client' && supabaseClient) {
    try {
      const { error } = await supabaseClient.from('branches').select('id').limit(1);
      if (error) {
        liveOk = false;
        schemaReady = false;
        liveError = `${error.message} — Run supabase/schema.sql in your Supabase SQL Editor.`;
      } else {
        liveOk = true;
        schemaReady = true;
        liveError = null;
      }
    } catch (e) {
      liveError = e.message;
    }
  } else if (sqliteDb) {
    liveOk = true;
  }

  return {
    mode,
    modeLabel:
      mode === 'supabase_postgres'
        ? 'Supabase Cloud PostgreSQL (pg)'
        : mode === 'supabase_client'
        ? 'Supabase Cloud (@supabase/supabase-js)'
        : 'Local SQLite (Fallback)',
    connected: liveOk,
    schemaReady,
    supabaseUrlConfigured: isValidSupabaseUrl,
    serviceRoleConfigured: isValidServiceKey,
    databaseUrlConfigured: isValidDatabaseUrl,
    supabaseUrlPreview: isValidSupabaseUrl ? SUPABASE_URL : null,
    error: liveError
  };
}

export function getSchemaSqlText() {
  return fs.readFileSync(SCHEMA_SQL_PATH, 'utf8');
}

// ==========================================
// UNIFIED STORE OPERATIONS
// ==========================================

function buildSqliteWhere(where = {}) {
  const keys = Object.keys(where);
  if (keys.length === 0) return { clause: '', params: [] };
  const parts = [];
  const params = [];
  for (const k of keys) {
    const val = where[k];
    if (val === null) {
      parts.push(`${k} IS NULL`);
    } else {
      parts.push(`${k} = ?`);
      params.push(val);
    }
  }
  return { clause: `WHERE ${parts.join(' AND ')}`, params };
}

function buildPgWhere(where = {}, startIdx = 1) {
  const keys = Object.keys(where);
  if (keys.length === 0) return { clause: '', params: [], nextIdx: startIdx };
  const parts = [];
  const params = [];
  let idx = startIdx;
  for (const k of keys) {
    const val = where[k];
    if (val === null) {
      parts.push(`${k} IS NULL`);
    } else {
      parts.push(`${k} = $${idx++}`);
      params.push(val);
    }
  }
  return { clause: `WHERE ${parts.join(' AND ')}`, params, nextIdx: idx };
}

function applySupabaseFilters(query, where = {}) {
  let q = query;
  for (const [k, v] of Object.entries(where)) {
    if (v === null) {
      q = q.is(k, null);
    } else {
      q = q.eq(k, v);
    }
  }
  return q;
}

class StoreSession {
  constructor(pgClient = null) {
    this.pgClient = pgClient;
  }

  async findOne(table, where = {}) {
    if (mode === 'supabase_postgres') {
      const { clause, params } = buildPgWhere(where);
      const res = await this.pgClient.query(`SELECT * FROM ${table} ${clause} LIMIT 1`, params);
      return normalizeRow(res.rows[0] || null);
    }
    if (mode === 'supabase_client') {
      let q = supabaseClient.from(table).select('*');
      q = applySupabaseFilters(q, where).limit(1);
      const { data, error } = await q;
      if (error) throw new Error(error.message);
      return normalizeRow(data?.[0] || null);
    }
    const { clause, params } = buildSqliteWhere(where);
    return normalizeRow(sqliteDb.prepare(`SELECT * FROM ${table} ${clause} LIMIT 1`).get(...params) || null);
  }

  async findMany(table, where = {}, { orderBy = null, ascending = true, limit = null } = {}) {
    if (mode === 'supabase_postgres') {
      const { clause, params } = buildPgWhere(where);
      const orderSql = orderBy ? `ORDER BY ${orderBy} ${ascending ? 'ASC' : 'DESC'}` : '';
      const limitSql = limit ? `LIMIT ${Number(limit)}` : '';
      const res = await this.pgClient.query(`SELECT * FROM ${table} ${clause} ${orderSql} ${limitSql}`, params);
      return res.rows.map(normalizeRow);
    }
    if (mode === 'supabase_client') {
      let q = supabaseClient.from(table).select('*');
      q = applySupabaseFilters(q, where);
      if (orderBy) q = q.order(orderBy, { ascending });
      if (limit) q = q.limit(Number(limit));
      const { data, error } = await q;
      if (error) throw new Error(error.message);
      return (data || []).map(normalizeRow);
    }
    const { clause, params } = buildSqliteWhere(where);
    const orderSql = orderBy ? `ORDER BY ${orderBy} ${ascending ? 'ASC' : 'DESC'}` : '';
    const limitSql = limit ? `LIMIT ${Number(limit)}` : '';
    return sqliteDb.prepare(`SELECT * FROM ${table} ${clause} ${orderSql} ${limitSql}`).all(...params).map(normalizeRow);
  }

  async insert(table, data, { returning = true } = {}) {
    const keys = Object.keys(data);
    const vals = Object.values(data);

    if (mode === 'supabase_postgres') {
      const cols = keys.join(', ');
      const placeholders = keys.map((_, i) => `$${i + 1}`).join(', ');
      const sql = `INSERT INTO ${table} (${cols}) VALUES (${placeholders})${returning ? ' RETURNING *' : ''}`;
      const res = await this.pgClient.query(sql, vals);
      return normalizeRow(res.rows[0] || null);
    }

    if (mode === 'supabase_client') {
      const q = supabaseClient.from(table).insert(data);
      const { data: rows, error } = returning ? await q.select() : await q;
      if (error) throw new Error(error.message);
      return normalizeRow(rows?.[0] || null);
    }

    const cols = keys.join(', ');
    const placeholders = keys.map(() => '?').join(', ');
    const res = sqliteDb.prepare(`INSERT INTO ${table} (${cols}) VALUES (${placeholders})`).run(...vals);
    if (!returning) return null;
    if (res.lastInsertRowid && table !== 'bank_settings' && table !== 'fx_rates' && table !== 'sessions') {
      return normalizeRow(sqliteDb.prepare(`SELECT * FROM ${table} WHERE rowid = ?`).get(Number(res.lastInsertRowid)));
    }
    return normalizeRow(data);
  }

  async update(table, where, patch) {
    const pKeys = Object.keys(patch);
    const pVals = Object.values(patch);

    if (mode === 'supabase_postgres') {
      const setSql = pKeys.map((k, i) => `${k} = $${i + 1}`).join(', ');
      const { clause, params } = buildPgWhere(where, pKeys.length + 1);
      await this.pgClient.query(`UPDATE ${table} SET ${setSql} ${clause}`, [...pVals, ...params]);
      return;
    }

    if (mode === 'supabase_client') {
      let q = supabaseClient.from(table).update(patch);
      q = applySupabaseFilters(q, where);
      const { error } = await q;
      if (error) throw new Error(error.message);
      return;
    }

    const setSql = pKeys.map((k) => `${k} = ?`).join(', ');
    const { clause, params } = buildSqliteWhere(where);
    sqliteDb.prepare(`UPDATE ${table} SET ${setSql} ${clause}`).run(...pVals, ...params);
  }

  async delete(table, where) {
    if (mode === 'supabase_postgres') {
      const { clause, params } = buildPgWhere(where);
      await this.pgClient.query(`DELETE FROM ${table} ${clause}`, params);
      return;
    }
    if (mode === 'supabase_client') {
      let q = supabaseClient.from(table).delete();
      q = applySupabaseFilters(q, where);
      const { error } = await q;
      if (error) throw new Error(error.message);
      return;
    }
    const { clause, params } = buildSqliteWhere(where);
    sqliteDb.prepare(`DELETE FROM ${table} ${clause}`).run(...params);
  }

  async count(table, where = {}) {
    if (mode === 'supabase_postgres') {
      const { clause, params } = buildPgWhere(where);
      const res = await this.pgClient.query(`SELECT COUNT(*) AS cnt FROM ${table} ${clause}`, params);
      return Number(res.rows[0]?.cnt || 0);
    }
    if (mode === 'supabase_client') {
      let q = supabaseClient.from(table).select('*', { count: 'exact', head: true });
      q = applySupabaseFilters(q, where);
      const { count, error } = await q;
      if (error) throw new Error(error.message);
      return Number(count || 0);
    }
    const { clause, params } = buildSqliteWhere(where);
    const row = sqliteDb.prepare(`SELECT COUNT(*) AS cnt FROM ${table} ${clause}`).get(...params);
    return Number(row?.cnt || 0);
  }
}

export const store = new StoreSession(null);

export async function withTransaction(fn) {
  if (mode === 'supabase_postgres') {
    const client = await pgPool.connect();
    try {
      await client.query('BEGIN');
      const txStore = new StoreSession(client);
      const result = await fn(txStore);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  if (mode === 'supabase_client') {
    return await fn(store);
  }

  sqliteDb.exec('BEGIN IMMEDIATE');
  try {
    const result = await fn(store);
    sqliteDb.exec('COMMIT');
    return result;
  } catch (err) {
    sqliteDb.exec('ROLLBACK');
    throw err;
  }
}
