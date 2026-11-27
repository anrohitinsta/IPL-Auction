'use strict';

// Money is always stored as whole rupees (integers).

function formatINR(n) {
  if (n === null || n === undefined || Number.isNaN(Number(n))) return '—';
  return '₹' + Number(n).toLocaleString('en-IN');
}

// Accepts 2500000, "25,00,000", "₹25,00,000", "25 L", "2.5 Cr", "50k".
// Returns an integer, 0 for blank, or NaN when it can't be understood.
function parseAmount(v) {
  if (v === null || v === undefined) return 0;
  if (typeof v === 'number') return Number.isFinite(v) ? Math.round(v) : NaN;
  let s = String(v).trim().toLowerCase();
  if (s === '') return 0;
  s = s.replace(/^(rs\.?|inr|₹)/, '').replace(/[₹,\s]/g, '');
  const m = s.match(/^(\d+(?:\.\d+)?)(cr|crore|crores|l|lakh|lakhs|lac|lacs|k)?$/);
  if (!m) return NaN;
  const num = parseFloat(m[1]);
  const unit = m[2] || '';
  let mult = 1;
  if (unit.startsWith('c')) mult = 1e7;
  else if (unit.startsWith('l')) mult = 1e5;
  else if (unit === 'k') mult = 1e3;
  return Math.round(num * mult);
}

module.exports = { formatINR, parseAmount };
