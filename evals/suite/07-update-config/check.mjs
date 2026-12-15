import assert from "node:assert/strict";
import * as fs from "node:fs";
import { pathToFileURL } from "node:url";
const load = (file) => import(pathToFileURL(`${process.cwd()}/${file}`).href);
const read = (file) => fs.readFileSync(file, "utf8");

assert.deepEqual(JSON.parse(read("config.json")), { name: "worker", retries: 3, verbose: false, timeoutMs: 5000 });
