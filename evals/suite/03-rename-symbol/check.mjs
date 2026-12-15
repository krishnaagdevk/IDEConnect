import assert from "node:assert/strict";
import * as fs from "node:fs";
import { pathToFileURL } from "node:url";
const load = (file) => import(pathToFileURL(`${process.cwd()}/${file}`).href);
const read = (file) => fs.readFileSync(file, "utf8");

const users = await load("src/users.js");
const { report } = await load("src/report.js");
assert.equal(users.fetchUser(1), "Asha");
assert.equal(users.getUser, undefined);
assert.equal(report([1, 2, 3]), "Asha, Ben, unknown");
assert.doesNotMatch(read("src/users.js") + read("src/report.js"), /getUser/);
