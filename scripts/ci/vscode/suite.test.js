const assert = require("node:assert/strict");
const vscode = require("vscode");

/** @returns {Promise<void>} */
exports.run = async function run() {
  const ext = vscode.extensions.getExtension("krishnaagarwal.ideconnect");
  assert.ok(ext, "IDEConnect extension should be loaded in development host");
  await ext.activate();
  assert.equal(ext.isActive, true);

  const commands = await vscode.commands.getCommands(true);
  assert.ok(commands.includes("ideconnect.start"), "ideconnect.start command registered");
  assert.ok(commands.includes("ideconnect.stop"), "ideconnect.stop command registered");
  assert.ok(
    commands.includes("ideconnect.approveAllPending"),
    "ideconnect.approveAllPending command registered",
  );
  assert.ok(
    commands.includes("ideconnect.history.showForFile"),
    "ideconnect.history.showForFile command registered",
  );
  assert.ok(
    commands.includes("ideconnect.history.revertHunk"),
    "ideconnect.history.revertHunk command registered",
  );
};
