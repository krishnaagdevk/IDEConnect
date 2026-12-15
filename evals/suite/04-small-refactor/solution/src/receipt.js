import { formatPrice } from "./format.js";

export function receiptTotal(cents) {
  return `Total ${formatPrice(cents)}`;
}
