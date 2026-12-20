import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createApp } from "../src/server/app";
import { Store } from "../src/server/db";
import { AcpPool } from "../src/server/drivers/acp";
import { runApiTurn } from "../src/server/drivers/api";
import type { AgentEvent } from "../src/server/drivers/types";

const MOCK_AGENT = fileURLToPath(
  new URL("./fixtures/mock-acp-agent.ts", import.meta.url),
);

const TINY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);

function makeApp() {
  const dir = mkdtempSync(join(tmpdir(), "harlan-attach-"));
  const store = new Store(":memory:");
  const acpPaths = {
    accounts: join(dir, "accounts"),
    workspaces: join(dir, "workspaces"),
  };
  const acpPool = new AcpPool(acpPaths);
  const app = createApp({
    store,
    vault: null,
    acpPool,
    acpPaths,
    vaultPath: join(dir, "vault.json"),
    uploadsDir: join(dir, "uploads"),
  });
  return { dir, store, acpPool, app };
}

async function* readSse(
  response: Response,
): AsyncGenerator<Record<string, unknown>> {
  if (!response.body) throw new Error("Missing response body");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let index: number;
    while ((index = buffer.indexOf("\n\n")) !== -1) {
      const raw = buffer.slice(0, index);
      buffer = buffer.slice(index + 2);
      const dataLines = raw
        .split("\n")
        .map((line) => line.replace(/\r$/, ""))
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).trimStart());
      for (const data of dataLines) {
        if (data) yield JSON.parse(data) as Record<string, unknown>;
      }
    }
  }
}

async function upload(
  app: {
    request: (input: string, init?: RequestInit) => Promise<Response> | Response;
  },
  threadId: string,
  name: string,
  mimeType: string,
  bytes: Uint8Array,
) {
  const form = new FormData();
  form.append("file", new File([new Uint8Array(bytes)], name, { type: mimeType }));
  const res = await app.request(`/api/threads/${threadId}/attachments`, {
    method: "POST",
    body: form,
  });
  return res;
}

test("attachments upload, serve, and render rich ACP output", async () => {
  const { dir, store, acpPool, app } = makeApp();
  try {
    const account = store.createAccount({
      kind: "acp",
      provider: "custom",
      label: "Rich Mock",
      config: {
        preset: "custom",
        command: process.execPath,
        args: [MOCK_AGENT],
        env: {
          MOCK_PROMPT_CAPS: "image,embedded",
          MOCK_ECHO_PROMPT: "1",
          MOCK_RICH_OUTPUT: "1",
        },
      },
    });
    const thread = store.createThread(account.id, "Attachments");

    const imageRes = await upload(
      app,
      thread.id,
      "pixel.png",
      "image/png",
      TINY_PNG,
    );
    expect(imageRes.status).toBe(201);
    const imageData = (await imageRes.json()) as {
      attachment: {
        id: string;
        name: string;
        mimeType: string;
        size: number;
        kind: string;
      };
    };
    expect(imageData.attachment.kind).toBe("image");
    expect(imageData.attachment.name).toBe("pixel.png");
    expect(imageData.attachment.size).toBe(TINY_PNG.length);

    const textRes = await upload(
      app,
      thread.id,
      "notes.txt",
      "text/plain",
      new TextEncoder().encode("hello notes"),
    );
    expect(textRes.status).toBe(201);
    const textData = (await textRes.json()) as {
      attachment: { id: string; kind: string };
    };
    expect(textData.attachment.kind).toBe("file");

    const served = await app.request(
      `/api/attachments/${imageData.attachment.id}`,
    );
    expect(served.status).toBe(200);
    expect(served.headers.get("content-type")).toBe("image/png");
    expect(served.headers.get("x-content-type-options")).toBe("nosniff");
    expect(new Uint8Array(await served.arrayBuffer())).toEqual(
      new Uint8Array(TINY_PNG),
    );

    const streamRes = await app.request(
      `/api/threads/${thread.id}/messages`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          text: "Analyze these",
          attachmentIds: [imageData.attachment.id, textData.attachment.id],
        }),
      },
    );
    expect(streamRes.status).toBe(200);
    const events: Array<Record<string, unknown>> = [];
    let text = "";
    for await (const event of readSse(streamRes)) {
      events.push(event);
      if (event.type === "text.delta") text += String(event.text);
    }
    expect(text).toContain("PROMPT [");
    expect(text).toContain("image:image/png:");
    expect(text).toContain("resource:text/plain:text");
    expect(text).toContain("text:Analyze these");

    const attachmentEvents = events.filter(
      (event) => event.type === "attachment",
    );
    expect(
      attachmentEvents.some(
        (event) =>
          (event.attachment as { kind: string }).kind === "image",
      ),
    ).toBe(true);
    expect(
      attachmentEvents.some(
        (event) =>
          (event.attachment as { kind: string }).kind === "audio",
      ),
    ).toBe(true);
    const linkEvent = events.find((event) => event.type === "link");
    expect((linkEvent?.link as { name: string }).name).toBe("Report");

    const richTool = events.find(
      (event) => event.type === "tool_call" && event.toolCallId === "tool-rich",
    );
    const richContent = richTool?.content as Array<Record<string, unknown>>;
    expect(
      richContent.some(
        (item) => item.type === "diff" && item.path === "report.md",
      ),
    ).toBe(true);
    expect(
      richContent.some(
        (item) =>
          item.type === "attachment" &&
          (item as { kind: string }).kind === "image",
      ),
    ).toBe(true);

    const threadRes = await app.request(`/api/threads/${thread.id}`);
    const threadData = (await threadRes.json()) as {
      messages: Array<{
        role: string;
        parts: Array<Record<string, unknown>>;
      }>;
    };
    const userMessage = threadData.messages[0];
    expect(userMessage?.role).toBe("user");
    expect(userMessage?.parts[0]?.type).toBe("attachment");
    expect(userMessage?.parts[1]?.type).toBe("attachment");
    expect(userMessage?.parts[2]).toEqual({
      type: "text",
      text: "Analyze these",
    });
    const linked = store.getAttachment(imageData.attachment.id);
    expect(linked?.messageId).toBeTruthy();
    expect(
      store.getAttachment(textData.attachment.id)?.messageId,
    ).toBeTruthy();

    const assistant = threadData.messages[1];
    expect(
      assistant?.parts.some((part) => part.type === "attachment"),
    ).toBe(true);
    expect(
      assistant?.parts.some((part) => part.type === "link"),
    ).toBe(true);
    const assistantTool = assistant?.parts.find(
      (part) => part.type === "tool_call" && part.toolCallId === "tool-rich",
    );
    expect(
      (assistantTool?.content as Array<Record<string, unknown>>).some(
        (item) => item.type === "diff",
      ),
    ).toBe(true);

    const assistantAttachment = assistant?.parts.find(
      (part) => part.type === "attachment",
    ) as { attachmentId: string } | undefined;
    const assistantFile = await app.request(
      `/api/attachments/${assistantAttachment?.attachmentId}`,
    );
    expect(assistantFile.status).toBe(200);
    expect(assistantFile.headers.get("content-type")).toBe("image/png");

    const linkedDelete = await app.request(
      `/api/attachments/${imageData.attachment.id}`,
      { method: "DELETE" },
    );
    expect(linkedDelete.status).toBe(409);
  } finally {
    await acpPool.closeAll();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("SVG attachments are sent as text resources, not image blocks", async () => {
  const { dir, store, acpPool, app } = makeApp();
  try {
    const account = store.createAccount({
      kind: "acp",
      provider: "custom",
      label: "Image Mock",
      config: {
        preset: "custom",
        command: process.execPath,
        args: [MOCK_AGENT],
        env: {
          MOCK_PROMPT_CAPS: "image,embedded",
          MOCK_ECHO_PROMPT: "1",
        },
      },
    });
    const thread = store.createThread(account.id, "SVG");
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"></svg>';
    const uploadRes = await upload(
      app,
      thread.id,
      "logo.svg",
      "image/svg+xml",
      new TextEncoder().encode(svg),
    );
    expect(uploadRes.status).toBe(201);
    const uploaded = (await uploadRes.json()) as {
      attachment: { id: string; kind: string };
    };
    expect(uploaded.attachment.kind).toBe("image");

    const streamRes = await app.request(
      `/api/threads/${thread.id}/messages`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          text: "Describe this logo",
          attachmentIds: [uploaded.attachment.id],
        }),
      },
    );
    let text = "";
    for await (const event of readSse(streamRes)) {
      if (event.type === "text.delta") text += String(event.text);
    }
    expect(text).toContain("resource:image/svg+xml:text");
    expect(text).not.toContain("image:image/svg+xml");
  } finally {
    await acpPool.closeAll();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("ACP prompts fall back to resource links when capabilities are absent", async () => {
  const { dir, store, acpPool, app } = makeApp();
  try {
    const account = store.createAccount({
      kind: "acp",
      provider: "custom",
      label: "Plain Mock",
      config: {
        preset: "custom",
        command: process.execPath,
        args: [MOCK_AGENT],
        env: { MOCK_ECHO_PROMPT: "1" },
      },
    });
    const thread = store.createThread(account.id, "Fallback");
    const uploadRes = await upload(
      app,
      thread.id,
      "pixel.png",
      "image/png",
      TINY_PNG,
    );
    const uploaded = (await uploadRes.json()) as {
      attachment: { id: string };
    };
    const streamRes = await app.request(
      `/api/threads/${thread.id}/messages`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          text: "Look",
          attachmentIds: [uploaded.attachment.id],
        }),
      },
    );
    let text = "";
    for await (const event of readSse(streamRes)) {
      if (event.type === "text.delta") text += String(event.text);
      if (event.type === "done") break;
    }
    expect(text).toContain("resource_link:pixel.png:file://");
    expect(text).toContain("text:Look");
  } finally {
    await acpPool.closeAll();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("attachment validation and pending deletion", async () => {
  const { dir, store, acpPool, app } = makeApp();
  try {
    const account = store.createAccount({
      kind: "acp",
      provider: "custom",
      label: "Mock",
      config: {
        preset: "custom",
        command: process.execPath,
        args: [MOCK_AGENT],
      },
    });
    const thread = store.createThread(account.id, "Validation");
    const other = store.createThread(account.id, "Other");

    const uploadRes = await upload(
      app,
      thread.id,
      "note.txt",
      "text/plain",
      new TextEncoder().encode("hello"),
    );
    const uploaded = (await uploadRes.json()) as {
      attachment: { id: string };
    };

    const wrongThread = await app.request(
      `/api/threads/${other.id}/messages`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ attachmentIds: [uploaded.attachment.id] }),
      },
    );
    expect(wrongThread.status).toBe(400);

    const removed = await app.request(
      `/api/attachments/${uploaded.attachment.id}`,
      { method: "DELETE" },
    );
    expect(removed.status).toBe(200);
    expect(store.getAttachment(uploaded.attachment.id)).toBeNull();
  } finally {
    await acpPool.closeAll();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("API history sends image and text attachments to the model", async () => {
  const captured: Array<Record<string, unknown>> = [];
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const body = (await req.json()) as Record<string, unknown>;
      captured.push(body);
      const encoder = new TextEncoder();
      const events = [
        {
          type: "response.created",
          response: {
            id: "resp_1",
            object: "response",
            created_at: 1,
            status: "in_progress",
            model: "mock",
            output: [],
            usage: null,
          },
        },
        {
          type: "response.output_item.added",
          output_index: 0,
          item: {
            id: "item_1",
            type: "message",
            status: "in_progress",
            role: "assistant",
            content: [],
          },
        },
        {
          type: "response.content_part.added",
          item_id: "item_1",
          output_index: 0,
          content_index: 0,
          part: { type: "output_text", text: "", annotations: [] },
        },
        {
          type: "response.output_text.delta",
          item_id: "item_1",
          output_index: 0,
          content_index: 0,
          delta: "done",
        },
        {
          type: "response.completed",
          response: {
            id: "resp_1",
            object: "response",
            created_at: 1,
            status: "completed",
            model: "mock",
            output: [
              {
                id: "item_1",
                type: "message",
                status: "completed",
                role: "assistant",
                content: [
                  { type: "output_text", text: "done", annotations: [] },
                ],
              },
            ],
            usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
          },
        },
      ];
      const stream = new ReadableStream({
        start(controller) {
          for (const event of events) {
            controller.enqueue(
              encoder.encode(`data: ${JSON.stringify(event)}\n\n`),
            );
          }
          controller.close();
        },
      });
      return new Response(stream, {
        headers: { "content-type": "text/event-stream" },
      });
    },
  });
  try {
    const events: AgentEvent[] = [];
    await runApiTurn({
      config: {
        provider: "openai",
        model: "mock",
        baseUrl: `http://127.0.0.1:${server.port}/v1`,
      },
      apiKey: "test-key",
      history: [
        {
          role: "user",
          text: "Inspect these",
          attachments: [
            {
              id: "img-1",
              name: "pixel.png",
              mimeType: "image/png",
              size: TINY_PNG.length,
            },
            {
              id: "txt-1",
              name: "notes.txt",
              mimeType: "text/plain",
              size: 11,
            },
          ],
        },
      ],
      emit: (event) => {
        events.push(event);
      },
      loadAttachment: async (attachment) => {
        if (attachment.id === "img-1") return new Uint8Array(TINY_PNG);
        return new TextEncoder().encode("hello notes");
      },
    });
    expect(captured.length).toBe(1);
    const input = JSON.stringify(captured[0]?.input ?? "");
    expect(input).toContain("Inspect these");
    expect(input).toContain("image/png");
    expect(input).toContain("File: notes.txt");
    expect(input).toContain("hello notes");
    expect(
      events.some(
        (event) => event.type === "text.delta" && event.text === "done",
      ),
    ).toBe(true);
  } finally {
    server.stop();
  }
});
