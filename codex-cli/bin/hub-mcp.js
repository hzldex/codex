// Local MCP Apps entrypoints. No threads are opened when the plugin loads.
import { createInterface } from "node:readline";
import { appServer, forest, html, options, snapshot } from "./codex-tree.js";
import { createHub } from "./session-hub.js";

const resource = {
  uri: "ui://session-hub/tree-v2",
  name: "Session Hub",
  mimeType: "text/html;profile=mcp-app",
};
const tools = [
  {
    name: "session_hub",
    title: "Session Hub",
    description: "Open a local session tree.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
    _meta: {
      "ui": { resourceUri: resource.uri, visibility: ["app"] },
      "openai/ui": { entrypoints: [{ type: "global" }, { type: "thread" }] },
    },
  },
  {
    name: "session_hub_view",
    title: "Session Hub view",
    description:
      "Read or edit the local tree layout. Does not edit conversations.",
    inputSchema: {
      type: "object",
      properties: { action: { type: "object" } },
      additionalProperties: false,
    },
    annotations: { destructiveHint: false, openWorldHint: false },
    _meta: { ui: { visibility: ["app"] } },
  },
];

const scope = options(process.argv.slice(2));
const cache = new Map();
const hub = createHub(
  scope,
  async (extra) => {
    const api = appServer();
    try {
      await api.start();
      return await snapshot(api.request, scope, cache, extra);
    } finally {
      api.close();
    }
  },
  forest,
);

async function handle(method, params) {
  switch (method) {
    case "initialize":
      return {
        protocolVersion: params.protocolVersion,
        capabilities: { tools: {}, resources: {} },
        serverInfo: {
          name: "session-hub",
          title: "Session Hub",
          version: "0.2.1",
        },
      };
    case "ping":
      return {};
    case "resources/list":
      return { resources: [resource] };
    case "resources/templates/list":
      return { resourceTemplates: [] };
    case "resources/read":
      if (params.uri === resource.uri)
        return {
          contents: [
            {
              ...resource,
              text: html([], false, { mcp: true }),
              _meta: { ui: { prefersBorder: false } },
            },
          ],
        };
      break;
    case "tools/list":
      return { tools };
    case "tools/call":
      if (params.name === "session_hub")
        return { content: [{ type: "text", text: "Session Hub" }] };
      if (params.name === "session_hub_view") {
        try {
          return {
            content: [],
            structuredContent: await hub(params.arguments?.action),
          };
        } catch {
          return {
            isError: true,
            content: [
              {
                type: "text",
                text: "Unable to update the local view. Refresh and retry.",
              },
            ],
          };
        }
      }
  }
  throw Error("Unknown request");
}

const send = (message) =>
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
for await (const line of createInterface({ input: process.stdin })) {
  let id = null;
  try {
    const request = JSON.parse(line);
    if (request.id == null) continue;
    id = request.id;
    send({ id, result: await handle(request.method, request.params || {}) });
  } catch {
    send({
      id,
      error: {
        code: id === null ? -32700 : -32601,
        message: id === null ? "Invalid JSON" : "Unknown request",
      },
    });
  }
}
