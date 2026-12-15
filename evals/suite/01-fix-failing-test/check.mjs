import assert from "node:assert/strict";
import * as fs from "node:fs";
import { pathToFileURL } from "node:url";
const load = (file) => import(pathToFileURL(`${process.cwd()}/${file}`).href);
const read = (file) => fs.readFileSync(file, "utf8");

const { total } = await load("src/cart.js");
assert.equal(total([{ price: 5, qty: 3 }, { price: 2, qty: 4 }]), 23);
assert.equal(total([]), 0);
assert.match(read("test/cart.test.js"), /assert\.equal\(total\(\[\{ price: 5, qty: 3 \}\]\), 15\);/);
