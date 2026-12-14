const sseClients = new Map();
const idempotencyCache = new Map();

export function registerSseClient(userId, res) {
  if (!sseClients.has(userId)) sseClients.set(userId, new Set());
  sseClients.get(userId).add(res);
  return () => {
    const set = sseClients.get(userId);
    if (set) {
      set.delete(res);
      if (set.size === 0) sseClients.delete(userId);
    }
  };
}

export function emitBankEvent(userIds, eventType, payload = {}) {
  const targets = Array.isArray(userIds) ? userIds : [userIds];
  const msg = `event: ${eventType}\ndata: ${JSON.stringify({ ...payload, time: new Date().toISOString() })}\n\n`;
  for (const uid of targets) {
    const set = sseClients.get(uid);
    if (!set) continue;
    for (const res of set) {
      try {
        res.write(msg);
      } catch {
        // ignore closed sockets
      }
    }
  }
}

export async function safeStore(fn, fallback = null) {
  try {
    return await fn();
  } catch {
    return fallback;
  }
}

export function claimIdempotencyKey(scopeKey) {
  if (!scopeKey) return null;
  const now = Date.now();
  for (const [k, exp] of idempotencyCache.entries()) {
    if (exp < now) idempotencyCache.delete(k);
  }
  if (idempotencyCache.has(scopeKey)) {
    throw new Error('Duplicate request detected (idempotency protection). Please wait before retrying.');
  }
  idempotencyCache.set(scopeKey, now + 15_000);
  return () => idempotencyCache.delete(scopeKey);
}

export async function notifyUser(txStore, { userId, title, message, severity = 'info', channel = 'in_app' }) {
  if (!userId) return null;
  const record = await safeStore(async () => {
    return await txStore.insert('notifications', {
      user_id: userId,
      channel,
      title,
      message,
      severity,
      is_read: 0,
      created_at: new Date().toISOString()
    });
  }, null);
  emitBankEvent(userId, 'notification', { title, message, severity, id: record?.id || null });
  return record;
}

export async function assessTransactionRisk(txStore, { actorUser, fromAcc, toAcc, inrEquivCents, rail }) {
  let score = 5;
  const factors = [];

  if (inrEquivCents >= 50000000) {
    score += 40;
    factors.push('Very high single transfer (>= ₹5,00,000)');
  } else if (inrEquivCents >= 20000000) {
    score += 25;
    factors.push('High-value transfer (>= ₹2,00,000)');
  }

  if (actorUser.kyc_status !== 'verified' && inrEquivCents >= 10000000) {
    score += 20;
    factors.push(`Non-verified KYC (${actorUser.kyc_status}) initiating large transfer`);
  }

  const recentTxns = await safeStore(
    () => txStore.findMany('transactions', { from_account_id: fromAcc.id }, { orderBy: 'created_at', ascending: false, limit: 10 }),
    []
  );
  const twoMinsAgo = Date.now() - 120_000;
  const burstCount = recentTxns.filter((t) => new Date(t.created_at).getTime() >= twoMinsAgo).length;
  if (burstCount >= 3) {
    score += 30;
    factors.push(`High transfer velocity (${burstCount} transactions in 2 minutes)`);
  }

  if (toAcc && fromAcc.user_id !== toAcc.user_id) {
    const knownToThisRecipient = recentTxns.some((t) => t.to_account_id === toAcc.id);
    if (!knownToThisRecipient && inrEquivCents >= 15000000) {
      score += 18;
      factors.push('First-time high-value transfer to unfamiliar recipient');
    }
  }

  if (rail === 'SWIFT' || rail === 'SWIFT_FX') {
    score += 10;
    factors.push('Cross-border / FX settlement rail');
  }

  score = Math.min(100, score);
  let action = 'normal';
  if (score >= 81) action = 'block_investigate';
  else if (score >= 61) action = 'officer_review';
  else if (score >= 31) action = 'additional_verification';

  return { riskScore: score, factors, action };
}

export async function recordFraudAlertIfNeeded(txStore, { userId, transactionId, riskScore, factors, alertType = 'TRANSFER_RISK' }) {
  if (riskScore < 35) return null;
  const severity = riskScore >= 81 ? 'critical' : riskScore >= 61 ? 'high' : 'medium';
  const now = new Date().toISOString();
  return await safeStore(async () => {
    return await txStore.insert('fraud_alerts', {
      user_id: userId,
      transaction_id: transactionId || null,
      alert_type: alertType,
      risk_score: riskScore,
      severity,
      reason: factors.join(' • ') || 'Elevated risk score',
      status: 'open',
      created_at: now,
      updated_at: now
    });
  }, null);
}
