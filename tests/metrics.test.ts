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
  const dir = mkdtempSync(join(tmpdir(), "harlan-metrics-"));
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

function createMockAccount(
  store: Store,
  env: Record<string, string>,
  label = "Metrics Mock",
) {
  return store.createAccount({
    kind: "acp",
    provider: "custom",
    label,
    config: {
      preset: "custom",
      command: process.execPath,
      args: [MOCK_AGENT],
      env,
    },
  });
}

async function getMetrics(
  app: { request: (input: string, init?: RequestInit) => Promise<Response> | Response },
  threadId: string,
  refresh = false,
) {
  const res = await app.request(
    refresh
      ? `/api/threads/${threadId}/metrics/refresh`
      : `/api/threads/${threadId}/metrics`,
    refresh ? { method: "POST" } : undefined,
  );
  expect(res.status).toBe(200);
  return (await res.json()) as {
    metrics: {
      usage: Record<string, any> | null;
      quota: {
        pools: Array<Record<string, any>>;
        updatedAt: number;
      } | null;
      quotaSupported: boolean;
      quotaError?: string | null;
    } | null;
    error?: string;
  };
}

test("ACP usage and quota metrics are exposed and refreshable", async () => {
  const { dir, store, acpPool, app } = makeApp();
  try {
    const account = createMockAccount(store, {
      MOCK_QUOTA: "1",
      MOCK_QUOTA_VARY: "1",
      MOCK_USAGE: "1",
      MOCK_USAGE_USED: "42000",
      MOCK_USAGE_SIZE: "200000",
      MOCK_USAGE_COST: "0.0123",
      MOCK_USAGE_MODEL: "claude-sonnet-4-5",
      MOCK_TURN_USAGE: "1",
    });
    const thread = store.createThread(account.id, "Metrics");

    const initial = await getMetrics(app, thread.id);
    expect(initial.error).toBeUndefined();
    expect(initial.metrics?.quotaSupported).toBe(true);
    expect(initial.metrics?.usage).toBeNull();
    expect(initial.metrics?.quota?.pools.length).toBe(2);
    const plan = initial.metrics?.quota?.pools[0];
    expect(plan?.poolId).toBe("plan");
    expect(plan?.label).toBe("Plan usage");
    expect(plan?.url).toBe("https://example.com/usage");
    expect(plan?.meters[0]?.meterId).toBe("five_hour");
    expect(plan?.meters[0]?.usedPercent).toBe(42.5);
    expect(plan?.meters[0]?.window).toBe("PT5H");
    expect(typeof plan?.meters[0]?.resetsAt).toBe("string");
    const credits = initial.metrics?.quota?.pools[1];
    expect(credits?.meters[0]).toMatchObject({
      meterId: "balance",
      remaining: 12.5,
      unit: "USD",
    });

    const streamRes = await app.request(
      `/api/threads/${thread.id}/messages`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text: "Hello" }),
      },
    );
    expect(streamRes.status).toBe(200);
    const events: Array<Record<string, any>> = [];
    for await (const event of readSse(streamRes)) {
      events.push(event);
    }
    const usageEvents = events.filter((event) => event.type === "usage");
    expect(usageEvents.length).toBeGreaterThanOrEqual(2);
    expect(usageEvents[0]?.usage).toMatchObject({
      used: 42000,
      size: 200000,
      cost: { amount: 0.0123, currency: "USD" },
      model: "claude-sonnet-4-5",
    });
    const finalUsage = usageEvents[usageEvents.length - 1]?.usage;
    expect(finalUsage?.tokens).toMatchObject({
      totalTokens: 1234,
      inputTokens: 900,
      cachedInputTokens: 100,
      cachedWriteTokens: 20,
      outputTokens: 334,
      reasoningOutputTokens: 12,
    });
    expect(finalUsage?.modelUsage?.[0]).toMatchObject({
      model: "claude-sonnet-4-5",
      tokens: { totalTokens: 1234 },
    });
    expect(events.some((event) => event.type === "done")).toBe(true);

    const afterTurn = await getMetrics(app, thread.id);
    expect(afterTurn.metrics?.usage?.used).toBe(42000);
    expect(afterTurn.metrics?.usage?.tokens?.totalTokens).toBe(1234);
    expect(afterTurn.metrics?.quota?.pools[0]?.meters[0]?.usedPercent).toBe(
      42.5,
    );

    const refreshed = await getMetrics(app, thread.id, true);
    expect(
      refreshed.metrics?.quota?.pools[0]?.meters[0]?.usedPercent,
    ).toBe(47.5);
  } finally {
    await acpPool.closeAll();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("quota/status_update pushes quota snapshots during a turn", async () => {
  const { dir, store, acpPool, app } = makeApp();
  try {
    const account = createMockAccount(store, {
      MOCK_QUOTA: "1",
      MOCK_QUOTA_PUSH: "1",
    });
    const thread = store.createThread(account.id, "Quota push");
    const streamRes = await app.request(
      `/api/threads/${thread.id}/messages`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text: "Hello" }),
      },
    );
    const events: Array<Record<string, any>> = [];
    for await (const event of readSse(streamRes)) {
      events.push(event);
    }
    const quotaEvent = events.find((event) => event.type === "quota");
    expect(quotaEvent).toBeTruthy();
    expect(quotaEvent?.quota?.pools?.length).toBe(2);
    expect(quotaEvent?.quota?.pools[0]?.meters[0]?.usedPercent).toBe(42.5);

    const metrics = await getMetrics(app, thread.id);
    expect(metrics.metrics?.quota?.pools[0]?.label).toBe("Plan usage");
  } finally {
    await acpPool.closeAll();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("quota errors are reported without breaking usage metrics", async () => {
  const { dir, store, acpPool, app } = makeApp();
  try {
    const account = createMockAccount(store, {
      MOCK_QUOTA: "1",
      MOCK_QUOTA_ERROR: "1",
      MOCK_USAGE: "1",
    });
    const thread = store.createThread(account.id, "Quota error");
    const initial = await getMetrics(app, thread.id);
    expect(initial.metrics?.quotaSupported).toBe(true);
    expect(initial.metrics?.quota).toBeNull();
    expect(initial.metrics?.quotaError).toContain("Quota unavailable");

    const streamRes = await app.request(
      `/api/threads/${thread.id}/messages`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text: "Hello" }),
      },
    );
    const events: Array<Record<string, any>> = [];
    for await (const event of readSse(streamRes)) {
      events.push(event);
    }
    expect(events.some((event) => event.type === "usage")).toBe(true);
    const after = await getMetrics(app, thread.id);
    expect(after.metrics?.usage?.used).toBe(42000);
    expect(after.metrics?.quota).toBeNull();
    expect(after.metrics?.quotaError).toContain("Quota unavailable");
  } finally {
    await acpPool.closeAll();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("agents without quota capability report quota as unsupported", async () => {
  const { dir, store, acpPool, app } = makeApp();
  try {
    const account = createMockAccount(store, { MOCK_USAGE: "1" });
    const thread = store.createThread(account.id, "No quota");
    const initial = await getMetrics(app, thread.id);
    expect(initial.metrics?.quotaSupported).toBe(false);
    expect(initial.metrics?.quota).toBeNull();
    expect(initial.metrics?.quotaError).toBeNull();

    const streamRes = await app.request(
      `/api/threads/${thread.id}/messages`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text: "Hello" }),
      },
    );
    const events: Array<Record<string, any>> = [];
    for await (const event of readSse(streamRes)) {
      events.push(event);
    }
    const usageEvent = events.find((event) => event.type === "usage");
    expect(usageEvent?.usage?.used).toBe(42000);
  } finally {
    await acpPool.closeAll();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
