import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Account } from "../src/server/db";
import { AcpPool, formatAcpError } from "../src/server/drivers/acp";
import type { AgentEvent } from "../src/server/drivers/types";

const MOCK_AGENT = fileURLToPath(
  new URL("./fixtures/mock-acp-agent.ts", import.meta.url),
);

function mockAccount(env: Record<string, string> = {}): Account {
  return {
    id: "acct-auth",
    kind: "acp",
    provider: "custom",
    label: "Mock Auth ACP",
    config: {
      preset: "custom",
      command: process.execPath,
      args: [MOCK_AGENT],
      env,
    },
    createdAt: Date.now(),
  };
}

test("ACP driver drives a custom ACP agent end to end", async () => {
  const dir = mkdtempSync(join(tmpdir(), "harlan-acp-"));
  const pool = new AcpPool({
    accounts: join(dir, "accounts"),
    workspaces: join(dir, "workspaces"),
  });

  const account: Account = {
    id: "acct-1",
    kind: "acp",
    provider: "custom",
    label: "Mock ACP",
    config: {
      preset: "custom",
      command: process.execPath,
      args: [MOCK_AGENT],
    },
    createdAt: Date.now(),
  };

  const events: AgentEvent[] = [];
  let sessionId: string | undefined;

  try {
    await pool.sendTurn({
      account,
      threadId: "thread-1",
      text: "hello",
      emit: (event) => {
        events.push(event);
      },
      onSession: (id) => {
        sessionId = id;
      },
    });

    expect(sessionId).toBeTruthy();
    expect(events.map((e) => e.type)).toEqual([
      "text.delta",
      "permission",
      "tool_call",
      "tool_update",
      "text.delta",
      "done",
    ]);

    const text = events
      .filter(
        (e): e is Extract<AgentEvent, { type: "text.delta" }> =>
          e.type === "text.delta",
      )
      .map((e) => e.text)
      .join("");
    expect(text).toBe("Hello from mock ACP Allowed!");

    const permission = events.find(
      (e): e is Extract<AgentEvent, { type: "permission" }> =>
        e.type === "permission",
    );
    expect(permission?.decision).toBe("allow");

    const done = events.find(
      (e): e is Extract<AgentEvent, { type: "done" }> => e.type === "done",
    );
    expect(done?.stopReason).toBe("end_turn");
  } finally {
    await pool.closeAll();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("ACP checkAuth reports sign-in state and authenticates env API keys", async () => {
  const dir = mkdtempSync(join(tmpdir(), "harlan-acp-auth-"));
  const pool = new AcpPool({
    accounts: join(dir, "accounts"),
    workspaces: join(dir, "workspaces"),
  });

  try {
    const unauth = await pool.checkAuth(
      mockAccount({
        MOCK_AUTH_CAPABILITY: "1",
        MOCK_AUTH_STATE: "unauthenticated",
      }),
    );
    expect(unauth.ok).toBe(true);
    expect(unauth.state).toBe("unauthenticated");
    expect(unauth.agent?.name).toBe("mock-acp-agent");

    const authed = await pool.checkAuth(
      mockAccount({
        MOCK_AUTH_CAPABILITY: "1",
        MOCK_AUTH_STATE: "authenticated",
      }),
    );
    expect(authed.ok).toBe(true);
    expect(authed.state).toBe("authenticated");

    const envAuthed = await pool.checkAuth(
      mockAccount({
        MOCK_AUTH_CAPABILITY: "1",
        MOCK_AUTH_STATE: "unauthenticated",
        MOCK_AUTH_METHODS: "api-key",
        OPENAI_API_KEY: "sk-test",
      }),
    );
    expect(envAuthed.ok).toBe(true);
    expect(envAuthed.state).toBe("authenticated");
    expect(envAuthed.methods?.some((method) => method.id === "api-key")).toBe(
      true,
    );

    const unknown = await pool.checkAuth(mockAccount());
    expect(unknown.ok).toBe(true);
    expect(unknown.state).toBe("unknown");
  } finally {
    await pool.closeAll();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("ACP driver refuses an unauthenticated agent with a clear error", async () => {
  const dir = mkdtempSync(join(tmpdir(), "harlan-acp-unauth-"));
  const pool = new AcpPool({
    accounts: join(dir, "accounts"),
    workspaces: join(dir, "workspaces"),
  });

  try {
    await expect(
      pool.sendTurn({
        account: mockAccount({
          MOCK_AUTH_CAPABILITY: "1",
          MOCK_AUTH_STATE: "unauthenticated",
        }),
        threadId: "thread-unauth",
        text: "hello",
        emit: () => {},
      }),
    ).rejects.toThrow("Authentication required");
  } finally {
    await pool.closeAll();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("formatAcpError surfaces agent details and sign-in guidance", () => {
  const ompError = Object.assign(new Error("Internal error"), {
    data: { details: "No model selected.\n\nUse /login" },
  });
  const ompMessage = formatAcpError(ompError, {
    loginCommand: "HOME=/tmp/profile omp login",
  });
  expect(ompMessage).toContain("No model selected.");
  expect(ompMessage).toContain("HOME=/tmp/profile omp login");

  const codexMessage = formatAcpError(
    new Error("Authentication required"),
    {
      loginCommand: "CODEX_HOME=/tmp/profile codex login --device-auth",
      hasEnvKey: true,
    },
  );
  expect(codexMessage).toContain("Check the provider API key");
  expect(codexMessage).toContain("codex login --device-auth");
});
