import assert from "node:assert/strict";
import { test } from "node:test";
import { slugify } from "../src/text.js";

test("slugify", () => assert.equal(slugify(" A  b! "), "a-b"));
