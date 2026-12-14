import { formatDate, formatDateTime } from './dates.js';

export const currency = (value) => {
  const precision = typeof localStorage !== 'undefined'
    ? Number(localStorage.getItem('pims-currency-precision') ?? 2) : 2;
  // Whole amounts render without trailing zeros (RWF 2,000); amounts with
  // cents keep them up to the configured precision (RWF 2,000.50).
  const number = Number(value) || 0;
  const whole = Number.isInteger(Math.round(number * 100) / 100) ;
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'RWF',
    minimumFractionDigits: whole ? 0 : precision,
    maximumFractionDigits: Math.max(precision, whole ? 0 : 2)
  }).format(number);
};

// Input value for an amount: whole numbers without ".00", otherwise two decimals.
export const amountInput = (value) => {
  const number = Number(value) || 0;
  return Number.isInteger(number) ? String(number) : number.toFixed(2);
};

// Existing call sites use these names. They now render DD/MM/YYYY in the
// configured display timezone instead of the previous en-US/local behavior.
export const dateLabel = formatDate;
export const dateTimeLabel = formatDateTime;
export { formatDate, formatDateTime, formatLongDate } from './dates.js';
