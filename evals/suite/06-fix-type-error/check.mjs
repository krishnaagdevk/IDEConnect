import assert from "node:assert/strict";
import * as fs from "node:fs";
import { pathToFileURL } from "node:url";
const load = (file) => import(pathToFileURL(`${process.cwd()}/${file}`).href);
const read = (file) => fs.readFileSync(file, "utf8");

const { createRequire } = await import("node:module");
const ts = createRequire(import.meta.url)("typescript");
const program = ts.createProgram(["src/area.ts"], { strict: true, noEmit: true });
assert.deepEqual(ts.getPreEmitDiagnostics(program).map((d) => d.messageText), []);
const source = read("src/area.ts");
assert.doesNotMatch(source, /\bany\b|\bas\b|@ts-/);
assert.match(source, /function area\(rect: Rect\): number/);
