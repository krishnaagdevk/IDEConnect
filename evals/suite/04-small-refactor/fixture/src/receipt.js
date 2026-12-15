export function receiptTotal(cents) {
  return `Total $${(cents / 100).toFixed(2)}`;
}
