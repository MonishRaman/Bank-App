-- Meridian Core Bank (India & Multi-Currency) — Supabase PostgreSQL Schema
-- Run this in your Supabase Dashboard -> SQL Editor (or auto-applied if DATABASE_URL is set).

CREATE TABLE IF NOT EXISTS branches (
  id BIGSERIAL PRIMARY KEY,
  code TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  ifsc_code TEXT NOT NULL,
  routing_number TEXT NOT NULL,
  swift_code TEXT NOT NULL,
  city TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS users (
  id BIGSERIAL PRIMARY KEY,
  email TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  full_name TEXT NOT NULL,
  phone TEXT,
  role TEXT NOT NULL CHECK (role IN ('customer', 'bank_teller', 'bank_officer', 'admin', 'branch_manager', 'compliance_officer', 'fraud_analyst', 'treasury_officer', 'auditor', 'support_agent')),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended')),
  kyc_status TEXT NOT NULL DEFAULT 'standard' CHECK (kyc_status IN ('pending', 'standard', 'verified', 'rejected')),
  dob TEXT,
  national_id TEXT,
  pan_number TEXT,
  address TEXT,
  preferred_currency TEXT NOT NULL DEFAULT 'INR',
  branch_id BIGINT REFERENCES branches(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS accounts (
  id BIGSERIAL PRIMARY KEY,
  user_id BIGINT REFERENCES users(id),
  branch_id BIGINT REFERENCES branches(id),
  account_number TEXT UNIQUE NOT NULL,
  account_type TEXT NOT NULL CHECK (account_type IN ('savings', 'checking', 'business', 'gl_asset', 'gl_liability', 'gl_income', 'gl_expense')),
  account_name TEXT NOT NULL,
  currency TEXT NOT NULL DEFAULT 'INR',
  balance_cents BIGINT NOT NULL DEFAULT 0,
  available_cents BIGINT NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'frozen', 'closed')),
  daily_limit_cents BIGINT NOT NULL DEFAULT 10000000,
  is_internal_gl SMALLINT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS cards (
  id BIGSERIAL PRIMARY KEY,
  account_id BIGINT NOT NULL REFERENCES accounts(id),
  user_id BIGINT NOT NULL REFERENCES users(id),
  card_number TEXT UNIQUE NOT NULL,
  cardholder_name TEXT NOT NULL,
  network TEXT NOT NULL DEFAULT 'RuPay Platinum',
  expiry TEXT NOT NULL,
  cvv TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'frozen', 'cancelled')),
  daily_spend_limit_cents BIGINT NOT NULL DEFAULT 10000000,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS transactions (
  id BIGSERIAL PRIMARY KEY,
  reference_id TEXT UNIQUE NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('deposit', 'withdrawal', 'internal_transfer', 'wire_transfer', 'fx_transfer', 'fee', 'interest_payout', 'teller_deposit', 'teller_withdrawal', 'capital_injection', 'upi_transfer', 'bill_payment', 'fd_booking', 'fd_payout', 'rd_installment', 'loan_disbursement', 'loan_repayment', 'atm_withdrawal', 'cheque_clearing', 'merchant_payment', 'refund')),
  rail TEXT NOT NULL DEFAULT 'IMPS',
  from_account_id BIGINT REFERENCES accounts(id),
  to_account_id BIGINT REFERENCES accounts(id),
  currency TEXT NOT NULL DEFAULT 'INR',
  amount_cents BIGINT NOT NULL,
  target_currency TEXT,
  target_amount_cents BIGINT,
  fx_rate DOUBLE PRECISION DEFAULT 1.0,
  fee_cents BIGINT NOT NULL DEFAULT 0,
  status TEXT NOT NULL CHECK (status IN ('completed', 'pending_review', 'rejected', 'reversed', 'pending', 'processing', 'failed', 'expired')),
  description TEXT,
  initiated_by_user_id BIGINT REFERENCES users(id),
  reviewed_by_user_id BIGINT REFERENCES users(id),
  review_note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  settled_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS ledger_entries (
  id BIGSERIAL PRIMARY KEY,
  transaction_id BIGINT NOT NULL REFERENCES transactions(id),
  account_id BIGINT NOT NULL REFERENCES accounts(id),
  currency TEXT NOT NULL DEFAULT 'INR',
  entry_type TEXT NOT NULL CHECK (entry_type IN ('debit', 'credit')),
  amount_cents BIGINT NOT NULL,
  balance_after_cents BIGINT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS beneficiaries (
  id BIGSERIAL PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES users(id),
  nickname TEXT NOT NULL,
  recipient_name TEXT NOT NULL,
  account_number TEXT NOT NULL,
  ifsc_code TEXT DEFAULT 'MRID0000001',
  bank_name TEXT NOT NULL DEFAULT 'Meridian India Core Bank',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS bank_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  description TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS fx_rates (
  currency_code TEXT PRIMARY KEY,
  rate_to_inr DOUBLE PRECISION NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id BIGSERIAL PRIMARY KEY,
  actor_user_id BIGINT REFERENCES users(id),
  actor_email TEXT,
  actor_role TEXT,
  action TEXT NOT NULL,
  target_type TEXT,
  target_id TEXT,
  details TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_accounts_user ON accounts(user_id);
CREATE INDEX IF NOT EXISTS idx_accounts_number ON accounts(account_number);
CREATE INDEX IF NOT EXISTS idx_transactions_from ON transactions(from_account_id);
CREATE INDEX IF NOT EXISTS idx_transactions_to ON transactions(to_account_id);
CREATE INDEX IF NOT EXISTS idx_ledger_txn ON ledger_entries(transaction_id);
CREATE INDEX IF NOT EXISTS idx_audit_created ON audit_logs(created_at DESC);

-- Meridian Core Banking 2.0 Ecosystem Tables
CREATE TABLE IF NOT EXISTS upi_profiles (
  id BIGSERIAL PRIMARY KEY,
  user_id BIGINT UNIQUE NOT NULL REFERENCES users(id),
  upi_id TEXT UNIQUE NOT NULL,
  linked_account_id BIGINT NOT NULL REFERENCES accounts(id),
  upi_pin_hash TEXT,
  status TEXT NOT NULL DEFAULT 'active',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS upi_collect_requests (
  id BIGSERIAL PRIMARY KEY,
  requester_user_id BIGINT NOT NULL REFERENCES users(id),
  requester_upi_id TEXT NOT NULL,
  payer_upi_id TEXT NOT NULL,
  payer_user_id BIGINT REFERENCES users(id),
  account_id BIGINT REFERENCES accounts(id),
  amount_cents BIGINT NOT NULL,
  note TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  transaction_id BIGINT REFERENCES transactions(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS fixed_deposits (
  id BIGSERIAL PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES users(id),
  funding_account_id BIGINT NOT NULL REFERENCES accounts(id),
  td_number TEXT UNIQUE NOT NULL,
  principal_cents BIGINT NOT NULL,
  currency TEXT NOT NULL DEFAULT 'INR',
  interest_rate_bps BIGINT NOT NULL,
  tenure_months BIGINT NOT NULL,
  is_senior_citizen SMALLINT NOT NULL DEFAULT 0,
  auto_renew SMALLINT NOT NULL DEFAULT 0,
  maturity_action TEXT NOT NULL DEFAULT 'credit_account',
  maturity_amount_cents BIGINT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  starts_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  matures_at TIMESTAMPTZ NOT NULL,
  closed_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS recurring_deposits (
  id BIGSERIAL PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES users(id),
  funding_account_id BIGINT NOT NULL REFERENCES accounts(id),
  rd_number TEXT UNIQUE NOT NULL,
  monthly_installment_cents BIGINT NOT NULL,
  currency TEXT NOT NULL DEFAULT 'INR',
  interest_rate_bps BIGINT NOT NULL,
  tenure_months BIGINT NOT NULL,
  installments_paid BIGINT NOT NULL DEFAULT 1,
  total_deposited_cents BIGINT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  next_due_at TIMESTAMPTZ NOT NULL,
  matures_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS loans (
  id BIGSERIAL PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES users(id),
  account_id BIGINT NOT NULL REFERENCES accounts(id),
  loan_number TEXT UNIQUE NOT NULL,
  loan_type TEXT NOT NULL,
  principal_cents BIGINT NOT NULL,
  outstanding_cents BIGINT NOT NULL,
  interest_rate_bps BIGINT NOT NULL,
  tenure_months BIGINT NOT NULL,
  emi_cents BIGINT NOT NULL,
  emis_paid BIGINT NOT NULL DEFAULT 0,
  credit_score_snapshot BIGINT NOT NULL DEFAULT 750,
  status TEXT NOT NULL DEFAULT 'applied',
  purpose TEXT,
  reviewed_by_user_id BIGINT REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  disbursed_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS bill_payments (
  id BIGSERIAL PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES users(id),
  account_id BIGINT NOT NULL REFERENCES accounts(id),
  category TEXT NOT NULL,
  biller_name TEXT NOT NULL,
  consumer_number TEXT NOT NULL,
  amount_cents BIGINT NOT NULL,
  is_autopay SMALLINT NOT NULL DEFAULT 0,
  frequency TEXT NOT NULL DEFAULT 'once',
  next_run_at TIMESTAMPTZ,
  status TEXT NOT NULL DEFAULT 'completed',
  transaction_id BIGINT REFERENCES transactions(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS scheduled_transfers (
  id BIGSERIAL PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES users(id),
  from_account_id BIGINT NOT NULL REFERENCES accounts(id),
  to_account_number TEXT NOT NULL,
  amount_cents BIGINT NOT NULL,
  rail TEXT NOT NULL DEFAULT 'NEFT',
  description TEXT,
  frequency TEXT NOT NULL DEFAULT 'once',
  next_run_at TIMESTAMPTZ NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  last_txn_id BIGINT REFERENCES transactions(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS card_controls (
  card_id BIGINT PRIMARY KEY REFERENCES cards(id) ON DELETE CASCADE,
  allow_online SMALLINT NOT NULL DEFAULT 1,
  allow_international SMALLINT NOT NULL DEFAULT 0,
  allow_contactless SMALLINT NOT NULL DEFAULT 1,
  atm_limit_cents BIGINT NOT NULL DEFAULT 5000000,
  blocked_mcc_categories TEXT DEFAULT '',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS fraud_alerts (
  id BIGSERIAL PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES users(id),
  transaction_id BIGINT REFERENCES transactions(id),
  alert_type TEXT NOT NULL,
  risk_score BIGINT NOT NULL DEFAULT 0,
  severity TEXT NOT NULL DEFAULT 'medium',
  reason TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open',
  assigned_to_user_id BIGINT REFERENCES users(id),
  resolution_note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS compliance_cases (
  id BIGSERIAL PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES users(id),
  case_type TEXT NOT NULL,
  risk_rating TEXT NOT NULL DEFAULT 'low',
  pan_verified SMALLINT NOT NULL DEFAULT 0,
  aadhaar_verified SMALLINT NOT NULL DEFAULT 0,
  pep_match SMALLINT NOT NULL DEFAULT 0,
  sanctions_match SMALLINT NOT NULL DEFAULT 0,
  notes TEXT,
  status TEXT NOT NULL DEFAULT 'open',
  assigned_to_user_id BIGINT REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS support_tickets (
  id BIGSERIAL PRIMARY KEY,
  ticket_number TEXT UNIQUE NOT NULL,
  user_id BIGINT NOT NULL REFERENCES users(id),
  category TEXT NOT NULL,
  related_txn_id BIGINT REFERENCES transactions(id),
  subject TEXT NOT NULL,
  description TEXT NOT NULL,
  priority TEXT NOT NULL DEFAULT 'medium',
  status TEXT NOT NULL DEFAULT 'open',
  assigned_to_user_id BIGINT REFERENCES users(id),
  resolution_note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS ticket_messages (
  id BIGSERIAL PRIMARY KEY,
  ticket_id BIGINT NOT NULL REFERENCES support_tickets(id) ON DELETE CASCADE,
  sender_user_id BIGINT NOT NULL REFERENCES users(id),
  sender_role TEXT NOT NULL,
  is_internal SMALLINT NOT NULL DEFAULT 0,
  message TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS notifications (
  id BIGSERIAL PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES users(id),
  channel TEXT NOT NULL DEFAULT 'in_app',
  title TEXT NOT NULL,
  message TEXT NOT NULL,
  severity TEXT NOT NULL DEFAULT 'info',
  is_read SMALLINT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS cheques (
  id BIGSERIAL PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES users(id),
  account_id BIGINT NOT NULL REFERENCES accounts(id),
  cheque_number TEXT UNIQUE NOT NULL,
  payee_name TEXT,
  payee_account_id BIGINT REFERENCES accounts(id),
  payee_account_number TEXT,
  payee_user_id BIGINT REFERENCES users(id),
  amount_cents BIGINT DEFAULT 0,
  cheque_date TEXT,
  remarks TEXT,
  transaction_id BIGINT REFERENCES transactions(id),
  status TEXT NOT NULL DEFAULT 'issued',
  issued_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  presented_at TIMESTAMPTZ,
  cleared_at TIMESTAMPTZ,
  reviewed_by_user_id BIGINT REFERENCES users(id),
  rejection_reason TEXT
);

CREATE TABLE IF NOT EXISTS atms (
  id BIGSERIAL PRIMARY KEY,
  atm_code TEXT UNIQUE NOT NULL,
  branch_id BIGINT REFERENCES branches(id),
  location_name TEXT NOT NULL,
  cash_available_cents BIGINT NOT NULL DEFAULT 50000000,
  status TEXT NOT NULL DEFAULT 'online',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS user_security (
  user_id BIGINT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  txn_pin_hash TEXT,
  mfa_enabled SMALLINT NOT NULL DEFAULT 0,
  failed_pin_attempts BIGINT NOT NULL DEFAULT 0,
  locked_until TIMESTAMPTZ,
  credit_score BIGINT NOT NULL DEFAULT 765,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS trusted_devices (
  id BIGSERIAL PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  device_label TEXT NOT NULL,
  ip_address TEXT,
  user_agent TEXT,
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  is_trusted SMALLINT NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS merchants (
  id BIGSERIAL PRIMARY KEY,
  owner_user_id BIGINT NOT NULL REFERENCES users(id),
  account_id BIGINT NOT NULL REFERENCES accounts(id),
  merchant_code TEXT UNIQUE NOT NULL,
  business_name TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'Retail',
  qr_vpa TEXT UNIQUE NOT NULL,
  total_volume_cents BIGINT NOT NULL DEFAULT 0,
  fee_bps BIGINT NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'active',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Ensure Supabase API service_role can access all tables and sequences
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    GRANT USAGE ON SCHEMA public TO service_role;
    GRANT ALL PRIVILEGES ON ALL TABLES IN SCHEMA public TO service_role;
    GRANT ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA public TO service_role;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO service_role;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON SEQUENCES TO service_role;
  END IF;
END $$;
