import { runExtensionUninstallCleanup } from "./lifecycle/uninstallCleanup.js";

void runExtensionUninstallCleanup().catch((err) => {
  console.error("[IDEConnect] Uninstall cleanup failed:", err);
});
