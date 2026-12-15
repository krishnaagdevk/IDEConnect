import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { loadIDEConnectLimits } from "../../config/limits.js";
import { SecurityEngine } from "../../security/securityEngine.js";
import { WorkspaceManager } from "../../security/workspaceManager.js";
import { Uri } from "../../testing/vscodeStub.js";
import { resolveAtMentions } from "./atMentions.js";

describe("resolveAtMentions", () => {
  it("attaches valid files, caps at 20k chars and 5 files, and notes denied, missing, or outside-root", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "ideconnect-at-"));
    try {
      fs.writeFileSync(path.join(root, "a.ts"), "export const a = 1;", "utf8");
      fs.writeFileSync(path.join(root, ".env"), "SECRET=123", "utf8");
      fs.writeFileSync(path.join(root, "big.txt"), "z".repeat(25_000), "utf8");
      for (let i = 1; i <= 6; i++) {
        fs.writeFileSync(path.join(root, `f${i}.txt`), `file ${i}`, "utf8");
      }

      const wm = await WorkspaceManager.create([
        { uri: Uri.file(root), name: "test", index: 0 } as never,
      ]);
      const security = new SecurityEngine(wm, loadIDEConnectLimits());

      const res1 = await resolveAtMentions(
        "Check @a.ts and @.env and @missing.ts and @../outside.txt",
        security,
      );
      assert.ok(res1.includes("export const a = 1;"));
      assert.ok(!res1.includes("SECRET=123"));
      assert.match(res1, /@\.env:.*denied/i);
      assert.match(res1, /@missing\.ts:.*missing|not found/i);
      assert.match(res1, /@\.\.\/outside\.txt:.*(outside|denied|invalid)/i);

      const res2 = await resolveAtMentions("Read @big.txt", security);
      assert.ok(res2.includes("z".repeat(20_000)));
      assert.ok(!res2.includes("z".repeat(20_001)));

      const res3 = await resolveAtMentions(
        "Read @f1.txt @f2.txt @f3.txt @f4.txt @f5.txt @f6.txt",
        security,
      );
      assert.ok(res3.includes("file 5"));
      assert.ok(!res3.includes("file 6"));
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
