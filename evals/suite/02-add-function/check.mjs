import assert from "node:assert/strict";
import * as fs from "node:fs";
import { pathToFileURL } from "node:url";
const load = (file) => import(pathToFileURL(`${process.cwd()}/${file}`).href);
const read = (file) => fs.readFileSync(file, "utf8");

const { slugify, capitalize } = await load("src/text.js");
assert.equal(slugify("  Hello, World!  "), "hello-world");
assert.equal(slugify("A -- B_2"), "a-b-2");
assert.equal(slugify("!!!"), "");
assert.equal(capitalize("ab"), "Ab");
assert.match(read("test/text.test.js"), /slugify/);
