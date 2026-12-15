import assert from "node:assert/strict";
import * as fs from "node:fs";
import { pathToFileURL } from "node:url";
const load = (file) => import(pathToFileURL(`${process.cwd()}/${file}`).href);
const read = (file) => fs.readFileSync(file, "utf8");

const { execFileSync } = await import("node:child_process");
const run = (...args) => execFileSync(process.execPath, ["src/cli.js", ...args], { encoding: "utf8" }).trim();
assert.equal(run("Asha"), "Hello, Asha");
assert.equal(run("Asha", "--upper"), "HELLO, ASHA");
assert.equal(run("--upper", "Asha"), "HELLO, ASHA");
assert.equal(run("--upper"), "HELLO, WORLD");
