#!/usr/bin/env bun
/**
 * Minimal stdio MCP server exposing Harlan's tools to ACP agents.
 * Speaks newline-delimited JSON-RPC 2.0 (MCP stdio transport).
 */
import { webSearch, webSearchToolDescription } from "../tools/web-search";

type JsonRpcId = string | number | null;

type JsonRpcRequest = {
  jsonrpc: "2.0";
  id?: JsonRpcId;
  method: string;
  params?: Record<string, unknown>;
};

const SERVER_INFO = { name: "harlan-tools", version: "0.1.0" };
const DEFAULT_PROTOCOL_VERSION = "2025-06-18";

const TOOLS = [
  {
    name: "web_search",
    description: webSearchToolDescription,
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "The search query." },
        timeout: {
          type: "integer",
          description: "Optional timeout in milliseconds.",
        },
      },
      required: ["query"],
    },
  },
];

function send(message: Record<string, unknown>): void {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

function sendResult(id: JsonRpcId, result: unknown): void {
  send({ jsonrpc: "2.0", id, result });
}

function sendError(id: JsonRpcId, code: number, message: string): void {
  send({ jsonrpc: "2.0", id, error: { code, message } });
}

async function handleRequest(req: JsonRpcRequest): Promise<void> {
  const { id, method, params } = req;

  // Notifications have no id and never get a response.
  if (id === undefined) return;

  try {
    switch (method) {
      case "initialize": {
        const requested = params?.protocolVersion;
        sendResult(id, {
          protocolVersion:
            typeof requested === "string" ? requested : DEFAULT_PROTOCOL_VERSION,
          capabilities: { tools: {} },
          serverInfo: SERVER_INFO,
        });
        return;
      }
      case "ping": {
        sendResult(id, {});
        return;
      }
      case "tools/list": {
        sendResult(id, { tools: TOOLS });
        return;
      }
      case "tools/call": {
        const name = params?.name;
        const args = (params?.arguments ?? {}) as Record<string, unknown>;
        if (name !== "web_search") {
          sendError(id, -32602, `Unknown tool: ${String(name)}`);
          return;
        }
        const query = typeof args.query === "string" ? args.query : "";
        if (!query.trim()) {
          sendResult(id, {
            isError: true,
            content: [{ type: "text", text: "web_search requires a query" }],
          });
          return;
        }
        const timeout =
          typeof args.timeout === "number" ? args.timeout : undefined;
        const text = await webSearch({ query, timeout });
        sendResult(id, {
          content: [{ type: "text", text }],
        });
        return;
      }
      default: {
        sendError(id, -32601, `Method not found: ${method}`);
      }
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (method === "tools/call") {
      sendResult(id, {
        isError: true,
        content: [{ type: "text", text: `Tool failed: ${message}` }],
      });
    } else {
      sendError(id, -32603, message);
    }
  }
}

let buffer = "";
let pending = 0;
let ended = false;
const decoder = new TextDecoder();

function maybeExit() {
  if (ended && pending === 0) process.exit(0);
}

process.stdin.on("data", (chunk: Uint8Array) => {
  buffer += decoder.decode(chunk, { stream: true });
  let newlineIndex: number;
  while ((newlineIndex = buffer.indexOf("\n")) !== -1) {
    const line = buffer.slice(0, newlineIndex).trim();
    buffer = buffer.slice(newlineIndex + 1);
    if (!line) continue;
    let parsed: JsonRpcRequest;
    try {
      parsed = JSON.parse(line) as JsonRpcRequest;
    } catch {
      continue;
    }
    pending += 1;
    void handleRequest(parsed).finally(() => {
      pending -= 1;
      maybeExit();
    });
  }
});

process.stdin.on("end", () => {
  ended = true;
  maybeExit();
});
