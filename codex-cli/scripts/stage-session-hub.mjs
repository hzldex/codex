// Stage a private, scoped marketplace with the same assets as codex-tree.
import { mkdirSync, copyFileSync, writeFileSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { options } from "../bin/codex-tree.js";
const [out, codex, ...args] = process.argv.slice(2);
if (!out || !codex || !args.length)
  throw Error("Expected MARKETPLACE CODEX_PATH and --id or --cwd scope");
const { ids, paths } = options(args);
const scope = [
  ...[...ids].flatMap((id) => ["--id", id]),
  ...[...paths].flatMap((p) => ["--cwd", p]),
];
const root = resolve(out);
const plugin = join(root, "plugins/session-hub");
const json = (path, data) =>
  writeFileSync(path, JSON.stringify(data, null, 2) + "\n", { mode: 0o600 });
mkdirSync(join(root, ".agents/plugins"), { recursive: true, mode: 0o700 });
mkdirSync(join(plugin, ".codex-plugin"), { recursive: true, mode: 0o700 });
for (const name of [
  "codex-tree.js",
  "session-hub.js",
  "hub-mcp.js",
  "tree.html",
])
  copyFileSync(new URL("../bin/" + name, import.meta.url), join(plugin, name));
json(join(plugin, "package.json"), { private: true, type: "module" });
json(join(plugin, ".codex-plugin/plugin.json"), {
  name: "session-hub",
  version: "0.2.1",
  description:
    "Organize local sessions in a tree without changing the original chats.",
  interface: {
    displayName: "Session Hub",
    shortDescription: "Group sessions and follow replies",
    category: "Productivity",
  },
});
json(join(plugin, ".mcp.json"), {
  mcpServers: {
    "session-hub": {
      command: process.execPath,
      cwd: ".",
      args: ["hub-mcp.js", ...scope],
      env: { SESSION_HUB_CODEX: realpathSync(codex) },
    },
  },
});
json(join(root, ".agents/plugins/marketplace.json"), {
  name: "session-hub-local",
  interface: { displayName: "Session Hub Local" },
  plugins: [
    {
      name: "session-hub",
      source: { source: "local", path: "./plugins/session-hub" },
      policy: { installation: "AVAILABLE", authentication: "ON_INSTALL" },
      category: "Productivity",
    },
  ],
});
