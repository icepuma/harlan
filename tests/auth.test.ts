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
  const dir = mkdtempSync(join(tmpdir(), "harlan-auth-"));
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

function withTimeout<T>(
  promise: Promise<T>,
  ms: number,
  label: string,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`Timed out waiting for ${label}`)),
      ms,
    );
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

function mockAccount(
  store: Store,
  env: Record<string, string>,
) {
  return store.createAccount({
    kind: "acp",
    provider: "custom",
    label: "Mock Auth",
    config: {
      preset: "custom",
      command: process.execPath,
      args: [MOCK_AGENT],
      env,
    },
  });
}

test("ACP checkAuth exposes sign-in methods with terminal metadata and logout", async () => {
  const { dir, store, acpPool, app } = makeApp();
  try {
    const account = mockAccount(store, {
      MOCK_AUTH_CAPABILITY: "1",
      MOCK_AUTH_STATE: "unauthenticated",
      MOCK_TERMINAL_AUTH: "1",
      MOCK_DEVICE_AUTH: "1",
      MOCK_AUTH_LOGOUT: "1",
      MOCK_AUTH_METHODS: "api-key",
    });
    const res = await app.request(`/api/accounts/${account.id}/auth`);
    expect(res.status).toBe(200);
    const data = (await res.json()) as {
      ok: boolean;
      state: string;
      canLogout: boolean;
      methods: Array<{
        id: string;
        type: string;
        args?: string[];
        env?: Record<string, string>;
        apiKeyProvider?: string | null;
        commandPreview?: string | null;
      }>;
    };
    expect(data.ok).toBe(true);
    expect(data.state).toBe("unauthenticated");
    expect(data.canLogout).toBe(true);
    const apiKey = data.methods.find((m) => m.id === "api-key");
    expect(apiKey?.type).toBe("agent");
    expect(apiKey?.apiKeyProvider).toBe("openai");
    const terminal = data.methods.find((m) => m.id === "terminal-login");
    expect(terminal?.type).toBe("terminal");
    expect(terminal?.args).toEqual(["--mock-login"]);
    expect(terminal?.env).toEqual({ MOCK_LOGIN_ENV: "1" });
    expect(terminal?.commandPreview).toContain("--mock-login");
    const device = data.methods.find((m) => m.id === "device");
    expect(device?.type).toBe("agent");
    expect(device?.apiKeyProvider ?? null).toBeNull();
  } finally {
    await acpPool.closeAll();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("ACP checkAuth filters unusable preset auth methods", async () => {
  const { dir, store, acpPool, app } = makeApp();
  try {
    const codex = store.createAccount({
      kind: "acp",
      provider: "codex",
      label: "Codex Mock",
      config: {
        preset: "codex",
        command: process.execPath,
        args: [MOCK_AGENT],
        env: {
          MOCK_AUTH_CAPABILITY: "1",
          MOCK_AUTH_STATE: "unauthenticated",
          MOCK_METHOD_SET: "codex",
        },
      },
    });
    const codexRes = await app.request(`/api/accounts/${codex.id}/auth`);
    const codexData = (await codexRes.json()) as {
      ok: boolean;
      methods: Array<{ id: string; type: string }>;
    };
    expect(codexData.ok).toBe(true);
    const codexIds = codexData.methods.map((method) => method.id);
    expect(codexIds).toContain("api-key");
    expect(codexIds).toContain("chat-gpt-device-code");
    expect(codexIds).not.toContain("chat-gpt");

    const omp = store.createAccount({
      kind: "acp",
      provider: "omp",
      label: "omp Mock",
      config: {
        preset: "omp",
        command: process.execPath,
        args: [MOCK_AGENT],
        env: {
          MOCK_AUTH_CAPABILITY: "1",
          MOCK_AUTH_STATE: "unauthenticated",
          MOCK_METHOD_SET: "omp",
          MOCK_TERMINAL_AUTH: "1",
        },
      },
    });
    const ompRes = await app.request(`/api/accounts/${omp.id}/auth`);
    const ompData = (await ompRes.json()) as {
      ok: boolean;
      methods: Array<{ id: string; type: string }>;
    };
    expect(ompData.ok).toBe(true);
    const ompIds = ompData.methods.map((method) => method.id);
    expect(ompIds).toContain("terminal-login");
    expect(ompIds).not.toContain("agent");
  } finally {
    await acpPool.closeAll();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("agent auth handles URL elicitations for device-code sign-in", async () => {
  const { dir, store, acpPool, app } = makeApp();
  try {
    const authFile = join(dir, "device-auth");
    const account = mockAccount(store, {
      MOCK_AUTH_CAPABILITY: "1",
      MOCK_AUTH_STATE: "unauthenticated",
      MOCK_DEVICE_AUTH: "1",
      MOCK_AUTH_FILE: authFile,
    });
    const res = await app.request(`/api/accounts/${account.id}/auth/agent`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ methodId: "device" }),
    });
    expect(res.status).toBe(200);
    const events = readSse(res);
    const seen: string[] = [];
    let sawElicitation = false;
    for (;;) {
      const event = await withTimeout(events.next(), 8000, "agent auth event");
      if (event.done) break;
      const value = event.value;
      seen.push(String(value.type));
      if (value.type === "elicitation") {
        sawElicitation = true;
        expect(value.url).toBe("https://example.com/device");
        expect(value.message).toContain("ABCD-1234");
        const busy = await app.request(`/api/accounts/${account.id}/auth/agent`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ methodId: "device" }),
        });
        expect(busy.status).toBe(409);
        const respond = await app.request(
          `/api/accounts/${account.id}/auth/elicitations/${String(value.elicitationId)}`,
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ action: "accept" }),
          },
        );
        expect(respond.status).toBe(200);
      }
      if (value.type === "done") {
        const auth = value.auth as { ok: boolean; state: string };
        expect(auth.ok).toBe(true);
        expect(auth.state).toBe("authenticated");
        break;
      }
    }
    expect(sawElicitation).toBe(true);
    expect(seen).toContain("elicitation_complete");
    const check = await app.request(`/api/accounts/${account.id}/auth`);
    const checkData = (await check.json()) as { state: string };
    expect(checkData.state).toBe("authenticated");
  } finally {
    await acpPool.closeAll();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("agent auth passes an API key to the agent", async () => {
  const { dir, store, acpPool, app } = makeApp();
  try {
    const account = mockAccount(store, {
      MOCK_AUTH_CAPABILITY: "1",
      MOCK_AUTH_STATE: "unauthenticated",
      MOCK_AUTH_METHODS: "api-key",
      MOCK_AUTH_FILE: join(dir, "key-auth"),
    });
    const res = await app.request(`/api/accounts/${account.id}/auth/agent`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ methodId: "api-key", apiKey: "sk-ui-test" }),
    });
    expect(res.status).toBe(200);
    const events = readSse(res);
    let finalState = "";
    for (;;) {
      const event = await withTimeout(events.next(), 8000, "api key auth");
      if (event.done) break;
      if (event.value.type === "done") {
        const auth = event.value.auth as { ok: boolean; state: string };
        expect(auth.ok).toBe(true);
        finalState = auth.state;
      }
      if (event.value.type === "error") {
        throw new Error(String(event.value.message));
      }
    }
    expect(finalState).toBe("authenticated");
  } finally {
    await acpPool.closeAll();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("terminal auth streams an embedded PTY session and supports input and exit", async () => {
  const { dir, store, acpPool, app } = makeApp();
  try {
    const account = mockAccount(store, {
      MOCK_AUTH_CAPABILITY: "1",
      MOCK_AUTH_STATE: "unauthenticated",
      MOCK_TERMINAL_AUTH: "1",
      MOCK_AUTH_LOGOUT: "1",
      MOCK_AUTH_FILE: join(dir, "terminal-auth"),
    });
    const started = await app.request(
      `/api/accounts/${account.id}/auth/terminal`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ methodId: "terminal-login", cols: 80, rows: 24 }),
      },
    );
    expect(started.status).toBe(201);
    const startData = (await started.json()) as {
      sessionId: string;
      commandPreview: string;
      method: { id: string; type: string };
    };
    expect(startData.commandPreview).toContain("--mock-login");
    expect(startData.method.type).toBe("terminal");

    const conflict = await app.request(
      `/api/accounts/${account.id}/auth/terminal`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ methodId: "terminal-login" }),
      },
    );
    expect(conflict.status).toBe(409);

    const resize = await app.request(
      `/api/accounts/${account.id}/auth/terminal/${startData.sessionId}/resize`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ cols: 100, rows: 30 }),
      },
    );
    expect(resize.status).toBe(200);

    const streamRes = await app.request(
      `/api/accounts/${account.id}/auth/terminal/${startData.sessionId}/stream`,
    );
    expect(streamRes.status).toBe(200);
    const events = readSse(streamRes);
    let output = "";
    let sent = false;
    let exitCode: number | null = null;
    for (;;) {
      const event = await withTimeout(events.next(), 8000, "terminal event");
      if (event.done) break;
      const value = event.value;
      if (value.type === "snapshot" || value.type === "data") {
        output += Buffer.from(String(value.data), "base64").toString("utf8");
        if (!sent && output.includes("Login code:")) {
          sent = true;
          const input = await app.request(
            `/api/accounts/${account.id}/auth/terminal/${startData.sessionId}/input`,
            {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ data: "secret\r" }),
            },
          );
          expect(input.status).toBe(200);
        }
      }
      if (value.type === "exit") {
        exitCode = value.code as number | null;
        break;
      }
    }
    expect(sent).toBe(true);
    expect(exitCode).toBe(0);
    expect(output).toContain("Signed in!");

    const check = await app.request(`/api/accounts/${account.id}/auth`);
    const checkData = (await check.json()) as { state: string };
    expect(checkData.state).toBe("authenticated");

    const logout = await app.request(
      `/api/accounts/${account.id}/auth/logout`,
      { method: "POST" },
    );
    expect(logout.status).toBe(200);
    const logoutData = (await logout.json()) as { state: string };
    expect(logoutData.state).toBe("unauthenticated");

    const removed = await app.request(
      `/api/accounts/${account.id}/auth/terminal/${startData.sessionId}`,
      { method: "DELETE" },
    );
    expect(removed.status).toBe(200);
  } finally {
    await acpPool.closeAll();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
