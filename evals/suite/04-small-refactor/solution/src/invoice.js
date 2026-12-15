import { formatPrice } from "./format.js";

export function invoiceLine(name, cents) {
  return `${name}: ${formatPrice(cents)}`;
}
