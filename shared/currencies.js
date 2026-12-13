export const CURRENCIES = {
  INR: { code: 'INR', name: 'Indian Rupee', symbol: '₹', decimals: 2, locale: 'en-IN', defaultRateToInr: 1.0, flag: 'IN', primary: true },
  USD: { code: 'USD', name: 'US Dollar', symbol: '$', decimals: 2, locale: 'en-US', defaultRateToInr: 84.5, flag: 'US' },
  EUR: { code: 'EUR', name: 'Euro', symbol: '€', decimals: 2, locale: 'en-IE', defaultRateToInr: 91.2, flag: 'EU' },
  GBP: { code: 'GBP', name: 'British Pound', symbol: '£', decimals: 2, locale: 'en-GB', defaultRateToInr: 107.4, flag: 'GB' },
  AED: { code: 'AED', name: 'UAE Dirham', symbol: 'AED', decimals: 2, locale: 'en-AE', defaultRateToInr: 23.01, flag: 'AE' },
  SGD: { code: 'SGD', name: 'Singapore Dollar', symbol: 'S$', decimals: 2, locale: 'en-SG', defaultRateToInr: 63.1, flag: 'SG' },
  JPY: { code: 'JPY', name: 'Japanese Yen', symbol: '¥', decimals: 0, locale: 'ja-JP', defaultRateToInr: 0.56, flag: 'JP' },
  AUD: { code: 'AUD', name: 'Australian Dollar', symbol: 'A$', decimals: 2, locale: 'en-AU', defaultRateToInr: 55.2, flag: 'AU' },
  CAD: { code: 'CAD', name: 'Canadian Dollar', symbol: 'C$', decimals: 2, locale: 'en-CA', defaultRateToInr: 60.4, flag: 'CA' },
  CHF: { code: 'CHF', name: 'Swiss Franc', symbol: 'CHF', decimals: 2, locale: 'de-CH', defaultRateToInr: 95.8, flag: 'CH' },
  SAR: { code: 'SAR', name: 'Saudi Riyal', symbol: 'SAR', decimals: 2, locale: 'en-SA', defaultRateToInr: 22.52, flag: 'SA' }
};

export const CURRENCY_LIST = Object.values(CURRENCIES);

export function getCurrencyMeta(code = 'INR') {
  return CURRENCIES[String(code || 'INR').toUpperCase()] || CURRENCIES.INR;
}

export function getMinorFactor(code = 'INR') {
  return Math.pow(10, getCurrencyMeta(code).decimals);
}

export function toMinorUnits(majorAmount, code = 'INR') {
  const num = Number(majorAmount);
  if (!Number.isFinite(num)) return 0;
  return Math.round(num * getMinorFactor(code));
}

export function toMajorUnits(minorAmount, code = 'INR') {
  return (Number(minorAmount) || 0) / getMinorFactor(code);
}

export function getRateToInr(code, fxRatesMap = {}) {
  const upper = String(code || 'INR').toUpperCase();
  if (upper === 'INR') return 1.0;
  if (fxRatesMap && fxRatesMap[upper] != null) return Number(fxRatesMap[upper]);
  return getCurrencyMeta(upper).defaultRateToInr;
}

export function convertMinor(amountMinor, fromCode = 'INR', toCode = 'INR', fxRatesMap = {}) {
  const from = String(fromCode || 'INR').toUpperCase();
  const to = String(toCode || 'INR').toUpperCase();
  if (from === to) return Math.round(Number(amountMinor) || 0);

  const majorFrom = toMajorUnits(amountMinor, from);
  const inrValue = majorFrom * getRateToInr(from, fxRatesMap);
  const majorTo = inrValue / getRateToInr(to, fxRatesMap);
  return toMinorUnits(majorTo, to);
}

export function formatMoney(minorAmount, code = 'INR', numberSystem = 'indian') {
  const meta = getCurrencyMeta(code);
  const major = toMajorUnits(minorAmount, meta.code);
  const locale = numberSystem === 'indian' ? 'en-IN' : meta.locale;

  try {
    return new Intl.NumberFormat(locale, {
      style: 'currency',
      currency: meta.code,
      minimumFractionDigits: meta.decimals,
      maximumFractionDigits: meta.decimals
    }).format(major);
  } catch {
    return `${meta.symbol} ${major.toFixed(meta.decimals)}`;
  }
}

/**
 * Formats an amount in INR using Indian numbering words for large figures (Lakhs / Crores) as helper caption
 */
export function formatIndianShort(minorAmount, code = 'INR') {
  if (code !== 'INR') return '';
  const rupees = toMajorUnits(minorAmount, 'INR');
  const abs = Math.abs(rupees);
  if (abs >= 10000000) return `${(rupees / 10000000).toFixed(2)} Cr`;
  if (abs >= 100000) return `${(rupees / 100000).toFixed(2)} L`;
  return '';
}
