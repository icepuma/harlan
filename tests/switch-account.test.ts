import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createApp } from "../src/server/app";
import { Store } from "../src/server/db";
import { AcpPool } from "../src/server/drivers/acp";

const MOCK_AGENT = fileURLToPath(
  new URL("./fixtures/mock-acp-agent.ts", import.meta.url),
);

function makeApp() {
  const dir = mkdtempSync(join(tmpdir(), "harlan-switch-"));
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
  });
  return { dir, store, acpPool, app };
}

test("switching accounts mid-chat compacts once with the old account", async () => {
  const { dir, store, acpPool, app } = makeApp();
  try {
    const from = store.createAccount({
      kind: "acp",
      provider: "custom",
      label: "Mock A",
      config: {
        preset: "custom",
        command: process.execPath,
        args: [MOCK_AGENT],
      },
    });
    const to = store.createAccount({
      kind: "acp",
      provider: "custom",
      label: "Mock B",
      config: {
        preset: "custom",
        command: process.execPath,
        args: [MOCK_AGENT],
      },
    });
    const thread = store.createThread(from.id, "Switch test");
    store.addMessage(thread.id, "user", [
      { type: "text", text: "First question" },
    ]);
    store.addMessage(thread.id, "assistant", [
      { type: "text", text: "First answer" },
    ]);

    const res = await app.request(`/api/threads/${thread.id}/switch-account`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ accountId: to.id }),
    });
    expect(res.status).toBe(200);
    const data = (await res.json()) as {
      thread: { accountId: string; acpSessionId: string | null };
      messages: Array<{ role: string; parts: Array<Record<string, unknown>> }>;
      summary: string;
    };
    expect(data.thread.accountId).toBe(to.id);
    expect(data.thread.acpSessionId).toBeNull();
    expect(data.summary).toContain("Hello from mock ACP");
    expect(data.messages.length).toBe(3);
    const last = data.messages[2];
    expect(last?.role).toBe("assistant");
    expect(last?.parts[0]?.type).toBe("compaction");
    expect(last?.parts[0]?.fromLabel).toBe("Mock A");
    expect(last?.parts[0]?.toLabel).toBe("Mock B");
    expect(store.getThread(thread.id)?.accountId).toBe(to.id);
  } finally {
    await acpPool.closeAll();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("switching refuses invalid targets, the same account, and failures", async () => {
  const { dir, store, acpPool, app } = makeApp();
  try {
    const from = store.createAccount({
      kind: "acp",
      provider: "custom",
      label: "Mock A",
      config: {
        preset: "custom",
        command: process.execPath,
        args: [MOCK_AGENT],
      },
    });
    const broken = store.createAccount({
      kind: "acp",
      provider: "custom",
      label: "Broken ACP",
      config: {
        preset: "custom",
        command: process.execPath,
        args: ["-e", "process.exit(1)"],
      },
    });
    const thread = store.createThread(from.id, "Guarded");
    store.addMessage(thread.id, "user", [
      { type: "text", text: "Question" },
    ]);
    store.addMessage(thread.id, "assistant", [
      { type: "text", text: "Answer" },
    ]);

    const same = await app.request(
      `/api/threads/${thread.id}/switch-account`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ accountId: from.id }),
      },
    );
    expect(same.status).toBe(400);

    const missing = await app.request(
      `/api/threads/${thread.id}/switch-account`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ accountId: "nope" }),
      },
    );
    expect(missing.status).toBe(404);

    const brokenThread = store.createThread(broken.id, "Broken");
    store.addMessage(brokenThread.id, "user", [
      { type: "text", text: "Question" },
    ]);
    store.addMessage(brokenThread.id, "assistant", [
      { type: "text", text: "Answer" },
    ]);
    const failed = await app.request(
      `/api/threads/${brokenThread.id}/switch-account`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ accountId: from.id }),
      },
    );
    expect(failed.status).toBe(502);
    const failedBody = (await failed.json()) as { error: string };
    expect(failedBody.error).toContain("Compaction failed");
    expect(store.getThread(brokenThread.id)?.accountId).toBe(broken.id);
    expect(store.listMessages(brokenThread.id).length).toBe(2);
  } finally {
    await acpPool.closeAll();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a message is refused while a switch is compacting", async () => {
  const { dir, store, acpPool, app } = makeApp();
  try {
    const from = store.createAccount({
      kind: "acp",
      provider: "custom",
      label: "Slow A",
      config: {
        preset: "custom",
        command: process.execPath,
        args: [MOCK_AGENT],
        env: { MOCK_DELAY_MS: "700" },
      },
    });
    const to = store.createAccount({
      kind: "acp",
      provider: "custom",
      label: "Mock B",
      config: {
        preset: "custom",
        command: process.execPath,
        args: [MOCK_AGENT],
      },
    });
    const thread = store.createThread(from.id, "Busy");
    store.addMessage(thread.id, "user", [
      { type: "text", text: "Question" },
    ]);
    store.addMessage(thread.id, "assistant", [
      { type: "text", text: "Answer" },
    ]);

    const switching = app.request(
      `/api/threads/${thread.id}/switch-account`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ accountId: to.id }),
      },
    );
    await Bun.sleep(150);

    const message = await app.request(
      `/api/threads/${thread.id}/messages`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text: "Hello?" }),
      },
    );
    expect(message.status).toBe(409);
    expect(store.listMessages(thread.id).length).toBe(2);

    const secondSwitch = await app.request(
      `/api/threads/${thread.id}/switch-account`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ accountId: to.id }),
      },
    );
    expect(secondSwitch.status).toBe(409);

    const done = await switching;
    expect(done.status).toBe(200);
    expect(store.getThread(thread.id)?.accountId).toBe(to.id);
  } finally {
    await acpPool.closeAll();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("switching an empty chat moves it without a compaction run", async () => {
  const { dir, store, acpPool, app } = makeApp();
  try {
    const from = store.createAccount({
      kind: "acp",
      provider: "custom",
      label: "Mock A",
      config: {
        preset: "custom",
        command: process.execPath,
        args: [MOCK_AGENT],
      },
    });
    const to = store.createAccount({
      kind: "acp",
      provider: "custom",
      label: "Mock B",
      config: {
        preset: "custom",
        command: process.execPath,
        args: [MOCK_AGENT],
      },
    });
    const thread = store.createThread(from.id, "Empty");
    const res = await app.request(`/api/threads/${thread.id}/switch-account`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ accountId: to.id }),
    });
    expect(res.status).toBe(200);
    const data = (await res.json()) as {
      thread: { accountId: string };
      messages: unknown[];
      summary: string;
    };
    expect(data.thread.accountId).toBe(to.id);
    expect(data.messages.length).toBe(0);
    expect(data.summary).toBe("");
  } finally {
    await acpPool.closeAll();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
