/** A number typed by a person: '12.50' → 12.5, '' or nonsense → fallback. Never NaN. */
export function toNumber(text, fallback = 0) {
  const n = typeof text === 'number' ? text : parseFloat(String(text).replace(/,/g, ''));
  return Number.isFinite(n) ? n : fallback;
}
/** Division that never gives NaN or Infinity. */
export const divide = (a, b, fallback = 0) => (b ? a / b : fallback);
/** 42.5 → "42.50" */
export const money = (n) => toNumber(n).toFixed(2);
