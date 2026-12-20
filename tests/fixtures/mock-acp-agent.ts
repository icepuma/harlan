#!/usr/bin/env bun
/**
 * Tiny ACP agent used by tests. Speaks ACP v1 over stdio via the SDK.
 */
import * as acp from "@agentclientprotocol/sdk";
import { readFileSync, writeFileSync } from "node:fs";

const authFile = process.env.MOCK_AUTH_FILE;
function storeAuthState(next: string): void {
  if (!authFile) return;
  try {
    writeFileSync(authFile, next);
  } catch {
    // ignore
  }
}
function readStoredAuthState(): string | null {
  if (!authFile) return null;
  try {
    const value = readFileSync(authFile, "utf8").trim();
    return value || null;
  } catch {
    return null;
  }
}

if (process.argv.includes("--mock-login")) {
  if (process.env.MOCK_LOGIN_ENV !== "1") {
    process.stdout.write("Missing login environment\n");
    process.exit(1);
  }
  const expected = process.env.MOCK_LOGIN_CODE ?? "secret";
  process.stdout.write("Login code: ");
  process.stdin.setEncoding("utf8");
  let buffer = "";
  process.stdin.on("data", (chunk: string) => {
    buffer += chunk;
    if (!buffer.includes("\n") && !buffer.includes("\r")) return;
    const value = buffer.replace(/[\r\n]+/g, "").trim();
    if (value === expected) {
      storeAuthState("authenticated");
      process.stdout.write("\nSigned in!\n");
      process.exit(0);
    }
    process.stdout.write("\nDenied\n");
    process.exit(1);
  });
  process.stdin.on("end", () => process.exit(1));
  await new Promise(() => {});
}

let authState = readStoredAuthState() ?? process.env.MOCK_AUTH_STATE ?? "authenticated";
const modelEnabled = process.env.MOCK_MODELS === "1";
let mockModel = process.env.MOCK_MODEL ?? "mock-fast";
const mockModelOptions = [
  { value: "mock-fast", name: "Mock Fast", description: "Fast mock model" },
  { value: "mock-pro", name: "Mock Pro", description: "Pro mock model" },
];
function mockModelConfigOptions() {
  return [
    {
      id: "model",
      name: "Model",
      description: "Mock model",
      category: "model",
      type: "select" as const,
      currentValue: mockModel,
      options: mockModelOptions,
    },
  ];
}
const authCapability = process.env.MOCK_AUTH_CAPABILITY === "1";
const logoutCapability = process.env.MOCK_AUTH_LOGOUT === "1";
const terminalAuthEnabled = process.env.MOCK_TERMINAL_AUTH === "1";
const deviceAuthEnabled = process.env.MOCK_DEVICE_AUTH === "1";
const methodSet = process.env.MOCK_METHOD_SET;
const promptCapsEnv = process.env.MOCK_PROMPT_CAPS ?? "";
const promptCapabilities = {
  ...(promptCapsEnv.includes("image") ? { image: true } : {}),
  ...(promptCapsEnv.includes("audio") ? { audio: true } : {}),
  ...(promptCapsEnv.includes("embedded") ? { embeddedContext: true } : {}),
};
const hasPromptCapabilities = Object.keys(promptCapabilities).length > 0;
const richOutput = process.env.MOCK_RICH_OUTPUT === "1";
const echoPrompt = process.env.MOCK_ECHO_PROMPT === "1";
const usageEnabled = process.env.MOCK_USAGE === "1";
const usageUsed = Number(process.env.MOCK_USAGE_USED ?? 42000);
const usageSize = Number(process.env.MOCK_USAGE_SIZE ?? 200000);
const usageCost = process.env.MOCK_USAGE_COST;
const usageModel = process.env.MOCK_USAGE_MODEL ?? "claude-sonnet-4-5";
const turnUsageEnabled = process.env.MOCK_TURN_USAGE === "1";
const quotaEnabled = process.env.MOCK_QUOTA === "1";
const quotaError = process.env.MOCK_QUOTA_ERROR === "1";
const quotaPush = process.env.MOCK_QUOTA_PUSH === "1";
const quotaVary = process.env.MOCK_QUOTA_VARY === "1";
let quotaCallCount = 0;

function mockQuotaSnapshot() {
  quotaCallCount += 1;
  const resetAt =
    process.env.MOCK_QUOTA_RESET_AT ??
    new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString();
  const weeklyResetAt =
    process.env.MOCK_QUOTA_WEEKLY_RESET_AT ??
    new Date(Date.now() + 5 * 24 * 60 * 60 * 1000).toISOString();
  const fiveHourPercent =
    42.5 + (quotaVary ? (quotaCallCount - 1) * 5 : 0);
  return {
    pools: [
      {
        poolId: "plan",
        label: "Plan usage",
        description: "Mock plan windows",
        url: "https://example.com/usage",
        state: "available",
        meters: [
          {
            meterId: "five_hour",
            label: "5-hour limit",
            usedPercent: fiveHourPercent,
            window: "PT5H",
            resetsAt: resetAt,
            status: "ok",
          },
          {
            meterId: "seven_day",
            label: "Weekly limit",
            usedPercent: 17,
            window: "P7D",
            resetsAt: weeklyResetAt,
            status: "ok",
          },
        ],
      },
      {
        poolId: "credits",
        label: "Credits",
        state: "available",
        meters: [
          {
            meterId: "balance",
            label: "Balance",
            remaining: 12.5,
            unit: "USD",
          },
        ],
      },
    ],
  };
}
const TINY_PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
function tinyWavBase64(): string {
  const buffer = Buffer.alloc(44);
  buffer.write("RIFF", 0);
  buffer.writeUInt32LE(36, 4);
  buffer.write("WAVE", 8);
  buffer.write("fmt ", 12);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(8000, 24);
  buffer.writeUInt32LE(8000, 28);
  buffer.writeUInt16LE(1, 32);
  buffer.writeUInt16LE(8, 34);
  buffer.write("data", 36);
  buffer.writeUInt32LE(0, 40);
  return buffer.toString("base64");
}

const baseAuthMethods: acp.AuthMethod[] = [];
if (process.env.MOCK_AUTH_METHODS === "api-key" || methodSet === "codex") {
  baseAuthMethods.push({
    id: "api-key",
    name: "API Key",
    description: "Use an API key to authenticate",
    _meta: { "api-key": { provider: "openai" } },
  });
}
if (methodSet === "codex") {
  baseAuthMethods.push(
    { id: "chat-gpt", name: "ChatGPT", description: "Browser login" },
    {
      id: "chat-gpt-device-code",
      name: "ChatGPT (device code)",
      description: "Device code login",
    },
  );
}
if (methodSet === "omp") {
  baseAuthMethods.push({
    id: "agent",
    name: "Use existing local credentials",
    description: "Authenticate via local credentials",
  });
}

function advertisedAuthMethods(
  request: acp.InitializeRequest,
): acp.AuthMethod[] {
  const methods = [...baseAuthMethods];
  if (terminalAuthEnabled && request.clientCapabilities?.auth?.terminal) {
    methods.push({
      id: "terminal-login",
      name: "Terminal login",
      description: "Sign in from an interactive terminal",
      type: "terminal",
      args: ["--mock-login"],
      env: { MOCK_LOGIN_ENV: "1" },
    });
  }
  if (deviceAuthEnabled) {
    methods.push({
      id: "device",
      name: "Device login",
      description: "Sign in with a one-time code",
    });
  }
  return methods;
}

const agent = acp
  .agent({ name: "mock-acp-agent" })
  .onRequest(acp.methods.agent.initialize, ({ params }) => ({
    protocolVersion: acp.PROTOCOL_VERSION,
    agentCapabilities: {
      loadSession: false,
      ...(hasPromptCapabilities ? { promptCapabilities } : {}),
      ...(quotaEnabled ? { quota: {} } : {}),
      ...(authCapability
        ? { auth: { status: {}, ...(logoutCapability ? { logout: {} } : {}) } }
        : {}),
    },
    authMethods: advertisedAuthMethods(params),
    agentInfo: { name: "mock-acp-agent", version: "0.1.0" },
  }))
  .onRequest(acp.methods.agent.auth.status, () => ({ state: authState }))
  .onRequest(acp.methods.agent.logout, () => {
    authState = "unauthenticated";
    storeAuthState("unauthenticated");
    return {};
  })
  .onRequest(acp.methods.agent.authenticate, async (ctx) => {
    const { params, client, requestId } = ctx;
    if (params.methodId === "api-key") {
      const meta = (
        params as {
          _meta?: { "api-key"?: { apiKey?: unknown } } | null;
        }
      )._meta;
      const supplied =
        typeof meta?.["api-key"]?.apiKey === "string"
          ? meta["api-key"].apiKey
          : undefined;
      const key =
        supplied ??
        process.env.OPENAI_API_KEY ??
        process.env.CODEX_API_KEY ??
        process.env.ANTHROPIC_API_KEY;
      if (!key) throw acp.RequestError.authRequired();
      authState = "authenticated";
      storeAuthState("authenticated");
      return {};
    }
    if (params.methodId === "device") {
      const response = await client.request(
        acp.methods.client.elicitation.create,
        {
          mode: "url",
          requestId,
          elicitationId: "login-1",
          url: "https://example.com/device",
          message: "Sign in and enter this code: ABCD-1234",
        },
      );
      await client.notify(acp.methods.client.elicitation.complete, {
        elicitationId: "login-1",
      });
      if (response.action === "accept") {
        authState = "authenticated";
        storeAuthState("authenticated");
        return {};
      }
      throw acp.RequestError.authRequired({ methodId: "device" });
    }
    throw acp.RequestError.authRequired({ methodId: params.methodId });
  })
  .onRequest(
    "quota/status",
    { parse: (raw: unknown) => raw ?? {} },
    () => {
      if (quotaError) {
        throw new acp.RequestError(-32603, "Quota unavailable");
      }
      return mockQuotaSnapshot();
    },
  )
  .onRequest(acp.methods.agent.session.new, () => {
    if (authState === "unauthenticated") {
      throw acp.RequestError.authRequired();
    }
    return {
      sessionId: crypto.randomUUID(),
      ...(modelEnabled ? { configOptions: mockModelConfigOptions() } : {}),
    };
  })
  .onRequest(acp.methods.agent.session.setConfigOption, ({ params }) => {
    if (!modelEnabled || params.configId !== "model") {
      throw acp.RequestError.invalidParams();
    }
    if (
      typeof params.value !== "string" ||
      !mockModelOptions.some((option) => option.value === params.value)
    ) {
      throw acp.RequestError.invalidParams();
    }
    mockModel = params.value;
    return { configOptions: mockModelConfigOptions() };
  })
  .onRequest(acp.methods.agent.session.prompt, async ({ params, client }) => {
    const sessionId = params.sessionId;
    const delay = Number(process.env.MOCK_DELAY_MS ?? 0);
    if (delay > 0) await Bun.sleep(delay);
    if (modelEnabled && process.env.MOCK_MODEL_UPDATE === "1") {
      mockModel = mockModel === "mock-pro" ? "mock-fast" : "mock-pro";
      await client.notify(acp.methods.client.session.update, {
        sessionId,
        update: {
          sessionUpdate: "config_option_update",
          configOptions: mockModelConfigOptions(),
        },
      });
    }
    const modelSuffix = modelEnabled ? ` [${mockModel}]` : "";
    if (echoPrompt) {
      const blocks = (params.prompt ?? []) as Array<Record<string, unknown>>;
      const summary = blocks
        .map((block) => {
          if (block.type === "text") return `text:${String(block.text)}`;
          if (block.type === "image" || block.type === "audio") {
            return `${String(block.type)}:${String(block.mimeType)}:${String(block.data).length}`;
          }
          if (block.type === "resource_link") {
            return `resource_link:${String(block.name)}:${String(block.uri)}`;
          }
          if (block.type === "resource") {
            const resource = block.resource as Record<string, unknown>;
            return `resource:${String(resource.mimeType ?? "")}:${"text" in resource ? "text" : "blob"}`;
          }
          return String(block.type);
        })
        .join("|");
      await client.notify(acp.methods.client.session.update, {
        sessionId,
        update: {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: `PROMPT [${summary}] ` },
        },
      });
    }

    if (usageEnabled) {
      await client.notify(acp.methods.client.session.update, {
        sessionId,
        update: {
          sessionUpdate: "usage_update",
          used: usageUsed,
          size: usageSize,
          ...(usageCost !== undefined && Number.isFinite(Number(usageCost))
            ? { cost: { amount: Number(usageCost), currency: "USD" } }
            : {}),
          _meta: { "_claude/model": usageModel },
        },
      });
    }

    if (quotaPush) {
      await client.notify("quota/status_update", mockQuotaSnapshot());
    }

    await client.notify(acp.methods.client.session.update, {
      sessionId,
      update: {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: `Hello from mock ACP${modelSuffix}` },
      },
    });

    const permission = await client.request(
      acp.methods.client.session.requestPermission,
      {
        sessionId,
        toolCall: { toolCallId: "tool-1", title: "Run tests" },
        options: [
          { optionId: "allow", name: "Allow once", kind: "allow_once" },
        ],
      },
    );
    const allowed = permission.outcome.outcome === "selected";

    await client.notify(acp.methods.client.session.update, {
      sessionId,
      update: {
        sessionUpdate: "tool_call",
        toolCallId: "tool-1",
        title: "Run tests",
        status: "in_progress",
        rawInput: { cmd: "bun test" },
      },
    });

    await client.notify(acp.methods.client.session.update, {
      sessionId,
      update: {
        sessionUpdate: "tool_call_update",
        toolCallId: "tool-1",
        status: allowed ? "completed" : "failed",
        rawOutput: allowed ? "ok" : "denied",
      },
    });

    await client.notify(acp.methods.client.session.update, {
      sessionId,
      update: {
        sessionUpdate: "agent_message_chunk",
        content: {
          type: "text",
          text: allowed
            ? ` Allowed!${modelSuffix}`
            : ` Denied!${modelSuffix}`,
        },
      },
    });

    if (richOutput) {
      await client.notify(acp.methods.client.session.update, {
        sessionId,
        update: {
          sessionUpdate: "agent_message_chunk",
          content: { type: "image", data: TINY_PNG, mimeType: "image/png" },
        },
      });
      await client.notify(acp.methods.client.session.update, {
        sessionId,
        update: {
          sessionUpdate: "agent_message_chunk",
          content: { type: "audio", data: tinyWavBase64(), mimeType: "audio/wav" },
        },
      });
      await client.notify(acp.methods.client.session.update, {
        sessionId,
        update: {
          sessionUpdate: "agent_message_chunk",
          content: {
            type: "resource_link",
            uri: "https://example.com/report",
            name: "Report",
            mimeType: "text/html",
            description: "Generated report",
          },
        },
      });
      await client.notify(acp.methods.client.session.update, {
        sessionId,
        update: {
          sessionUpdate: "tool_call",
          toolCallId: "tool-rich",
          title: "Write report",
          name: "write_file",
          status: "in_progress",
          content: [
            {
              type: "diff",
              path: "report.md",
              oldText: "# Old",
              newText: "# New",
            },
            {
              type: "content",
              content: { type: "image", data: TINY_PNG, mimeType: "image/png" },
            },
          ],
        },
      });
      await client.notify(acp.methods.client.session.update, {
        sessionId,
        update: {
          sessionUpdate: "tool_call_update",
          toolCallId: "tool-rich",
          status: "completed",
        },
      });
    }

    if (turnUsageEnabled) {
      const tokenCount = {
        totalTokens: 1234,
        inputTokens: 900,
        cachedInputTokens: 100,
        cachedWriteTokens: 20,
        outputTokens: 334,
        reasoningOutputTokens: 12,
      };
      return {
        stopReason: "end_turn",
        usage: {
          totalTokens: 1234,
          inputTokens: 900,
          outputTokens: 334,
          thoughtTokens: 12,
          cachedReadTokens: 100,
          cachedWriteTokens: 20,
        },
        _meta: {
          quota: {
            token_count: tokenCount,
            model_usage: [{ model: usageModel, token_count: tokenCount }],
          },
        },
      } as unknown as acp.PromptResponse;
    }
    return { stopReason: "end_turn" };
  });

const input = new ReadableStream<Uint8Array>({
  start(controller) {
    process.stdin.on("data", (chunk: Uint8Array) => controller.enqueue(chunk));
    process.stdin.on("end", () => controller.close());
    process.stdin.on("error", (err) => controller.error(err));
  },
});

const output = new WritableStream<Uint8Array>({
  write(chunk) {
    process.stdout.write(chunk);
  },
});

const stream = acp.ndJsonStream(output, input);
await agent.connect(stream);
