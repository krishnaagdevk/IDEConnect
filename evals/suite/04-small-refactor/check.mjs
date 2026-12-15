import assert from "node:assert/strict";
import * as fs from "node:fs";
import { pathToFileURL } from "node:url";
const load = (file) => import(pathToFileURL(`${process.cwd()}/${file}`).href);
const read = (file) => fs.readFileSync(file, "utf8");

const { formatPrice } = await load("src/format.js");
const { invoiceLine } = await load("src/invoice.js");
const { receiptTotal } = await load("src/receipt.js");
assert.equal(formatPrice(1234), "$12.34");
assert.equal(invoiceLine("Tea", 250), "Tea: $2.50");
assert.equal(receiptTotal(5), "Total $0.05");
for (const file of ["src/invoice.js", "src/receipt.js"]) {
  assert.match(read(file), /formatPrice/);
  assert.doesNotMatch(read(file), /toFixed/);
}
