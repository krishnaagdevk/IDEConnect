import * as path from "node:path";
import * as esbuild from "esbuild";

const watch = process.argv.includes("--watch");

const extensionBuild = {
  entryPoints: ["src/extension.ts"],
  outfile: "dist/extension.js",
  bundle: true,
  minify: !watch,
  keepNames: true,
  external: ["vscode", "@ngrok/ngrok", "@ngrok/ngrok-*"],
  format: "cjs",
  platform: "node",
  target: "node18",
  sourcemap: true,
  logLevel: "info",
};

const uninstallBuild = {
  entryPoints: ["src/uninstall.ts"],
  outfile: "dist/uninstall.js",
  bundle: true,
  minify: !watch,
  keepNames: true,
  external: ["vscode", "@ngrok/ngrok", "@ngrok/ngrok-*"],
  format: "cjs",
  platform: "node",
  target: "node18",
  sourcemap: true,
  logLevel: "info",
};

const hubDaemonBuild = {
  entryPoints: ["src/hub/hubDaemon.ts"],
  outfile: "dist/hubDaemon.js",
  bundle: true,
  minify: !watch,
  keepNames: true,
  external: ["vscode", "@ngrok/ngrok", "@ngrok/ngrok-*"],
  format: "cjs",
  platform: "node",
  target: "node18",
  sourcemap: true,
  logLevel: "info",
};

const cliBuild = {
  entryPoints: ["src/cli/main.ts"],
  outfile: "dist/cli.js",
  bundle: true,
  minify: !watch,
  keepNames: true,
  alias: { vscode: path.resolve("src/cli/vscodeShim.ts") },
  external: ["@ngrok/ngrok", "@ngrok/ngrok-*"],
  banner: { js: "#!/usr/bin/env node" },
  format: "cjs",
  platform: "node",
  target: "node18",
  sourcemap: true,
  logLevel: "info",
};

if (watch) {
  const extCtx = await esbuild.context(extensionBuild);
  await extCtx.watch();
  console.log("Watching extension...");
} else {
  await esbuild.build(extensionBuild);
  await esbuild.build(uninstallBuild);
  await esbuild.build(hubDaemonBuild);
  await esbuild.build(cliBuild);
}
