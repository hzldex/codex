#!/usr/bin/env node
// Session navigation companion to the npm CLI. Never resume a thread in a second runtime.
import { createHub } from "./session-hub.js";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync, realpathSync } from "node:fs";
import { createServer } from "node:http";
import { basename, resolve } from "node:path";
import { createInterface } from "node:readline";
import { URL, pathToFileURL } from "node:url";

const help = `Usage: codex-tree [--cwd DIR ... | --id UUID ...] [--json | --html | --live]

Show independent sessions by creator. Defaults to this directory.
Repeat --cwd for related worktrees, or select up to 100 exact IDs.
--html writes a standalone snapshot to stdout. --live prints a private local URL.
No messages are sent and no threads are resumed.`;

const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const clean = (s) =>
  s.replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, " ").trim();

export function options(args) {
  const ids = new Set();
  const paths = new Set();
  let mode = "text";
  for (let i = 0; i < args.length; i++) {
    const flag = args[i];
    if (flag === "--id" && uuid.test(args[i + 1]))
      ids.add(args[++i].toLowerCase());
    else if (flag === "--cwd" && args[i + 1] && !args[i + 1].startsWith("--"))
      paths.add(resolve(args[++i]));
    else if (["--html", "--json", "--live"].includes(flag) && mode === "text")
      mode = flag.slice(2);
    else throw new Error(help);
  }
  if (ids.size > 100 || (ids.size && paths.size)) throw new Error(help);
  if (!ids.size && !paths.size) paths.add(process.cwd());
  return { ids, paths, mode };
}

// Only the first host-created delegation can establish a display relationship.
// Replies, pasted XML and inherited fork history do not grant parenthood.
export function source(item, name) {
  if (
    item?.type !== "functionCallOutput" ||
    !["codex_app", "codex_tui"].includes(item.namespace) ||
    item.name !== name ||
    typeof item.output !== "string"
  )
    return null;
  const id =
    /^<codex_delegation>\s*<source_thread_id>([^<]+)<\/source_thread_id>\s*<input>[\s\S]*<\/input>\s*<\/codex_delegation>$/.exec(
      item.output,
    )?.[1];
  return uuid.test(id) ? id.toLowerCase() : null;
}

export function forest(rows) {
  const byId = new Map(rows.map((r) => [r.id, { ...r, children: [] }]));
  const parents = new Map(rows.map((r) => [r.id, r.parent]));
  const roots = [];
  for (const row of byId.values()) {
    const parent = byId.get(row.parent);
    const seen = new Set([row.id]);
    let ancestor = parent;
    while (ancestor && !seen.has(ancestor.id)) {
      seen.add(ancestor.id);
      ancestor = byId.get(parents.get(ancestor.id));
    }
    if (parent && !ancestor) parent.children.push(row);
    else {
      row.parent = null;
      roots.push(row);
    }
    if (row.callback && !byId.has(row.callback)) row.callback = null;
  }
  return roots;
}

export function appServer() {
  const child = spawn(
    process.env.SESSION_HUB_CODEX || "codex",
    ["app-server", "--listen", "stdio://"],
    {
      stdio: ["pipe", "pipe", "ignore"],
    },
  );
  const lines = createInterface({ input: child.stdout })[
    Symbol.asyncIterator
  ]();
  let failure;
  child.on("error", (err) => {
    failure = err;
  });
  child.stdin.on("error", (err) => {
    failure = err;
  });
  let seq = 0;
  // Sequential reads keep large workspaces from flooding the local history store.
  async function request(method, params) {
    const id = ++seq;
    child.stdin.write(JSON.stringify({ id, method, params }) + "\n");
    const timeout = setTimeout(() => child.kill(), 30000);
    try {
      for (;;) {
        const line = await lines.next();
        if (line.done)
          throw (
            failure ?? new Error("App Server disconnected during " + method)
          );
        const result = JSON.parse(line.value);
        if (result.id !== id || result.method) continue;
        if (result.error) throw new Error(method + ": " + result.error.message);
        return result.result;
      }
    } finally {
      clearTimeout(timeout);
    }
  }
  return {
    async start() {
      await request("initialize", {
        clientInfo: {
          name: "codex_tree",
          title: "Session tree",
          version: "0.1",
        },
      });
      child.stdin.write('{"method":"initialized"}\n');
    },
    request,
    close() {
      child.stdin.end();
      child.kill();
    },
  };
}

export async function snapshot(
  request,
  { ids, paths },
  cache = new Map(),
  extra = [],
) {
  const filter = ids.size
    ? { includedThreadIds: [...ids] }
    : { cwd: [...paths] };
  const threads = new Map();
  const queries = [filter];
  if (extra.length) queries.push({ includedThreadIds: extra });
  for (const query of queries) {
    let cursor = null;
    do {
      const page = await request("thread/list", {
        ...query,
        cursor,
        currentAccountOnly: true,
        useStateDbOnly: true,
        limit: 100,
        sortKey: "updated_at",
      });
      for (const t of page.data) {
        if (
          !uuid.test(t.id) ||
          !(query.includedThreadIds
            ? query.includedThreadIds.includes(t.id)
            : paths.has(t.cwd))
        )
          continue;
        threads.set(t.id, t);
      }
      cursor = page.nextCursor;
    } while (cursor);
  }

  if (!extra.length && ids.size && ids.size !== threads.size)
    throw new Error(
      "One or more requested threads are unavailable to the current account.",
    );
  const rows = [];
  const first = async (threadId, turnId) =>
    (
      await request("thread/items/list", {
        threadId,
        turnId,
        limit: 1,
        sortDirection: "asc",
      })
    ).data[0]?.item;
  for (const t of threads.values()) {
    const previous = cache.get(t.id);
    const row = {
      id: t.id,
      title: clean(t.name || "") || "Untitled · " + t.id.slice(-6),
      folder: clean(basename(t.cwd)),
      updated: t.updatedAt,
    };
    try {
      // Reuse immutable completed turns between live refreshes. Recheck rows
      // changed in the same second as the previous refresh on the next pass.
      if (previous?.settled && previous.row.updated === t.updatedAt) {
        rows.push({ ...previous.row, ...row });
        continue;
      }
      const last = (
        await request("thread/turns/list", {
          threadId: t.id,
          itemsView: "notLoaded",
          sortDirection: "desc",
          limit: 1,
        })
      ).data[0];
      if (last) {
        if (t.parentThreadId) row.parent = t.parentThreadId;
        else if (!t.forkedFromId)
          row.parent = previous
            ? previous.row.parent
            : source(await first(t.id), "create_thread");
        row.turn = last.id;
        row.rootTurn = last.rootTurnId ?? null;
        // A separate App Server may reconstruct Desktop's active turn as interrupted.
        row.status = last.status === "interrupted" ? "unknown" : last.status;
        row.callback =
          previous?.row.turn === last.id
            ? previous.row.callback
            : t.forkedFromId
              ? null
              : source(await first(t.id, last.id), "send_message_to_thread");
        cache.set(t.id, {
          row,
          settled:
            ["completed", "failed"].includes(row.status) &&
            Date.now() / 1000 - row.updated > 2,
        });
      } else row.status = "empty";
    } catch (error) {
      console.error("History unavailable for " + t.id + ": " + error.message);
      row.status = "unknown";
    }
    rows.push(row);
  }
  for (const id of cache.keys()) if (!threads.has(id)) cache.delete(id);
  return forest(rows);
}

export function outline(rows, prefix = "") {
  return rows
    .map((r, i) => {
      const end = i === rows.length - 1;
      const branch = prefix ? (end ? "└─ " : "├─ ") : "";
      const next = prefix ? prefix + (end ? "   " : "│  ") : "  ";
      const receipt = r.callback ? " ← " + r.callback : "";
      return [
        prefix + branch + r.title + " [" + r.status + "] " + r.id + receipt,
        outline(r.children, next),
      ]
        .filter(Boolean)
        .join("\n");
    })
    .join("\n")
    .trimEnd();
}

export function html(rows, live = false, extra = {}) {
  const data = JSON.stringify({ rows, live, ...extra }).replaceAll(
    "<",
    "\\u003c",
  );
  return readFileSync(new URL("./tree.html", import.meta.url), "utf8").replace(
    /{\s*"TREE_DATA"\s*:\s*true\s*}/,
    () => data,
  );
}

function serve(hub, close) {
  const key = "/" + randomBytes(24).toString("hex");

  const server = createServer(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("X-Frame-Options", "DENY");
    if (
      !(
        req.method === "GET" ||
        (req.method === "POST" &&
          req.url === key + "/tree" &&
          req.headers.origin === "http://" + address &&
          req.headers["content-type"] === "application/json")
      ) ||
      req.headers.host !== address ||
      ![key, key + "/tree"].includes(req.url)
    )
      return res.writeHead(404).end();
    try {
      let action;
      if (req.method === "POST") {
        let body = "";
        for await (const chunk of req.setEncoding("utf8")) {
          body += chunk;
          if (body.length > 65536) return res.writeHead(413).end();
        }
        action = JSON.parse(body);
      }
      const view = await hub(action);
      const page = req.url === key;
      res.setHeader(
        "Content-Type",
        page ? "text/html; charset=utf-8" : "application/json",
      );
      res.end(page ? html(view.rows, true, view) : JSON.stringify(view));
    } catch (e) {
      console.error(e.message);
      res.writeHead(409).end("Refresh and retry");
    }
  });
  let address;
  server.listen(0, "127.0.0.1", () => {
    address = "127.0.0.1:" + server.address().port;
    console.log("http://" + address + key);
  });
  for (const signal of ["SIGINT", "SIGTERM"])
    process.once(signal, () => {
      server.close();
      close();
    });
}

async function main() {
  if (process.argv.includes("--help")) return console.log(help);
  const args = options(process.argv.slice(2));
  const api = appServer();
  const cache = new Map();
  const refresh = () => snapshot(api.request, args, cache);
  let serving = false;
  try {
    await api.start();
    if (args.mode === "live") {
      serve(
        createHub(
          args,
          (extra) => snapshot(api.request, args, cache, extra),
          forest,
        ),
        api.close,
      );
      serving = true;
      return;
    }
    const rows = await refresh();
    console.log(
      args.mode === "html"
        ? html(rows)
        : args.mode === "json"
          ? JSON.stringify(rows)
          : outline(rows),
    );
  } finally {
    if (!serving) api.close();
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href
) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
