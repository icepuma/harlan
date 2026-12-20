import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";

const MCP_SERVER = fileURLToPath(
  new URL("../src/server/mcp/harlan-tools.ts", import.meta.url),
);

test("harlan-tools MCP server lists web_search", async () => {
  const child = Bun.spawn([process.execPath, MCP_SERVER], {
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
  });

  const writer = child.stdin;
  writer.write(
    `${JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "test", version: "0.1.0" },
      },
    })}\n`,
  );
  writer.write(
    `${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`,
  );
  writer.write(
    `${JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" })}\n`,
  );
  await writer.flush();

  const reader = child.stdout.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const messages: Array<Record<string, unknown>> = [];

  while (messages.length < 2) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let index: number;
    while ((index = buffer.indexOf("\n")) !== -1) {
      const line = buffer.slice(0, index).trim();
      buffer = buffer.slice(index + 1);
      if (line) messages.push(JSON.parse(line) as Record<string, unknown>);
    }
  }

  child.kill();
  await child.exited;

  const init = messages.find((m) => m.id === 1) as
    | { result?: { serverInfo?: { name?: string } } }
    | undefined;
  expect(init?.result?.serverInfo?.name).toBe("harlan-tools");

  const list = messages.find((m) => m.id === 2) as
    | { result?: { tools?: Array<{ name: string }> } }
    | undefined;
  expect(list?.result?.tools?.map((t) => t.name)).toContain("web_search");
});
