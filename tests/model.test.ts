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
  const dir = mkdtempSync(join(tmpdir(), "harlan-model-"));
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

test("ACP threads expose and update the session model", async () => {
  const { dir, store, acpPool, app } = makeApp();
  try {
    const account = store.createAccount({
      kind: "acp",
      provider: "custom",
      label: "Mock Models",
      config: {
        preset: "custom",
        command: process.execPath,
        args: [MOCK_AGENT],
        env: { MOCK_MODELS: "1" },
      },
    });
    const thread = store.createThread(account.id, "Models");

    const initial = await app.request(`/api/threads/${thread.id}/model`);
    expect(initial.status).toBe(200);
    const initialData = (await initial.json()) as {
      model: {
        configId: string;
        currentValue: string;
        options: Array<{ value: string; name: string }>;
      };
    };
    expect(initialData.model.configId).toBe("model");
    expect(initialData.model.currentValue).toBe("mock-fast");
    expect(initialData.model.options.map((o) => o.value)).toEqual([
      "mock-fast",
      "mock-pro",
    ]);
    expect(initialData.model.options.map((o) => o.name)).toEqual([
      "Mock Fast",
      "Mock Pro",
    ]);

    const changed = await app.request(`/api/threads/${thread.id}/model`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ value: "mock-pro" }),
    });
    expect(changed.status).toBe(200);
    const changedData = (await changed.json()) as {
      model: { currentValue: string };
    };
    expect(changedData.model.currentValue).toBe("mock-pro");

    const after = await app.request(`/api/threads/${thread.id}/model`);
    const afterData = (await after.json()) as {
      model: { currentValue: string };
    };
    expect(afterData.model.currentValue).toBe("mock-pro");

    const invalid = await app.request(`/api/threads/${thread.id}/model`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ value: "not-a-model" }),
    });
    expect(invalid.status).toBe(400);

    const streamRes = await app.request(
      `/api/threads/${thread.id}/messages`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text: "Which model?" }),
      },
    );
    expect(streamRes.status).toBe(200);
    let text = "";
    for await (const event of readSse(streamRes)) {
      if (event.type === "text.delta") text += String(event.text);
      if (event.type === "done") break;
    }
    expect(text).toContain("[mock-pro]");
  } finally {
    await acpPool.closeAll();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("ACP config_option_update events update the thread model", async () => {
  const { dir, store, acpPool, app } = makeApp();
  try {
    const account = store.createAccount({
      kind: "acp",
      provider: "custom",
      label: "Mock Model Update",
      config: {
        preset: "custom",
        command: process.execPath,
        args: [MOCK_AGENT],
        env: { MOCK_MODELS: "1", MOCK_MODEL_UPDATE: "1" },
      },
    });
    const thread = store.createThread(account.id, "Model update");
    const streamRes = await app.request(
      `/api/threads/${thread.id}/messages`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text: "Switch model mid-turn" }),
      },
    );
    expect(streamRes.status).toBe(200);
    let modelValue: string | null = null;
    let text = "";
    for await (const event of readSse(streamRes)) {
      if (event.type === "model") {
        const model = event.model as { currentValue: string } | null;
        modelValue = model?.currentValue ?? null;
      }
      if (event.type === "text.delta") text += String(event.text);
      if (event.type === "done") break;
    }
    expect(modelValue).toBe("mock-pro");
    expect(text).toContain("[mock-pro]");

    const after = await app.request(`/api/threads/${thread.id}/model`);
    const afterData = (await after.json()) as {
      model: { currentValue: string };
    };
    expect(afterData.model.currentValue).toBe("mock-pro");
  } finally {
    await acpPool.closeAll();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
