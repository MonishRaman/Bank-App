import {
  CURRENCY_LIST,
  CURRENCIES,
  getCurrencyMeta,
  getMinorFactor,
  toMinorUnits,
  toMajorUnits,
  convertMinor,
  formatMoney,
  formatIndianShort
} from '../shared/currencies.js';

export {
  CURRENCY_LIST,
  CURRENCIES,
  getCurrencyMeta,
  getMinorFactor,
  toMinorUnits,
  toMajorUnits,
  convertMinor,
  formatMoney,
  formatIndianShort
};

const TOKEN_KEY = 'meridian_bank_token';

export function getStoredToken() {
  return localStorage.getItem(TOKEN_KEY);
}

export function setStoredToken(token) {
  if (token) {
    localStorage.setItem(TOKEN_KEY, token);
  } else {
    localStorage.removeItem(TOKEN_KEY);
  }
}

export async function apiFetch(path, options = {}) {
  const token = getStoredToken();
  const headers = {
    'Content-Type': 'application/json',
    ...(options.headers || {})
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  const res = await fetch(path, {
    ...options,
    headers
  });

  const contentType = res.headers.get('content-type') || '';
  if (!contentType.includes('application/json')) {
    throw new Error(
      `API returned non-JSON response (${res.status}). Ensure the backend server is updated and running.`
    );
  }

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data;
}

export function formatCurrency(minorAmount, currencyCode = 'INR', numberSystem = 'indian') {
  return formatMoney(minorAmount, currencyCode, numberSystem);
}

export function formatAccountNumber(accNum) {
  if (!accNum) return '—';
  const clean = String(accNum);
  if (clean.startsWith('GL-')) return clean;
  return clean.replace(/(\d{4})(?=\d)/g, '$1 ');
}

export function formatCardNumber(cardNum, reveal = false) {
  if (!cardNum) return '';
  if (reveal) return cardNum.replace(/(\d{4})(?=\d)/g, '$1 ');
  return `•••• •••• •••• ${cardNum.slice(-4)}`;
}

export function formatDateTime(iso) {
  if (!iso) return '—';
  return new Date(iso).toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  });
}
