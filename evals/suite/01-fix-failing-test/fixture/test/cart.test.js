import assert from "node:assert/strict";
import { test } from "node:test";
import { total } from "../src/cart.js";

test("total multiplies price by quantity", () => {
  assert.equal(total([{ price: 5, qty: 3 }]), 15);
});
