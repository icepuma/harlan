import * as acp from "@agentclientprotocol/sdk";
import type {
  QuotaStatusResponse,
  QuotaStatusUpdateNotification,
} from "@agentclientprotocol/sdk/unstable";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync } from "node:fs";
import { Readable, Writable } from "node:stream";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  acpBaseEnv,
  acpSetupInfo,
  hasCodexApiKeyEnv,
  hasProviderEnvKey,
  resolveAcpCommand,
  shellQuote,
  type AcpAccountConfig,
  type AcpPaths,
} from "../accounts";
import {
  TerminalAuthManager,
  type TerminalAuthEvent,
  type TerminalAuthSnapshot,
  type TerminalAuthStartResult,
} from "../auth-terminal";
import { isModelImageMime, isTextLikeMime } from "../attachments";
import { buildAcpPromptWithContext } from "../compaction";
import type { Account } from "../db";
import { mapAcpUpdate } from "./acp-events";
import {
  applyPromptResponse,
  applyUsageUpdate,
  normalizeQuotaStatus,
  quotaErrorMessage,
} from "./acp-metrics";
import type {
  AcpMetricsState,
  AcpModelOption,
  AcpModelState,
  AcpQuotaSnapshot,
  AcpUsageState,
  EventSink,
} from "./types";

const INIT_TIMEOUT_MS = 60_000;
const AUTH_CHECK_TIMEOUT_MS = 30_000;
const STDERR_LIMIT = 20;

const BUNX_NOISE = [
  /^Resolving dependencies$/i,
  /^Resolved, downloaded and extracted/i,
  /^Saved lockfile$/i,
  /^Installed \d+ packages?/i,
  /^Blocked \d+ packages?/i,
];

function filteredStderr(lines: string[]): string[] {
  return lines.filter(
    (line) => line.trim() && !BUNX_NOISE.some((pattern) => pattern.test(line)),
  );
}

function killChildTree(child: ChildProcess): void {
  if (child.exitCode !== null || child.signalCode !== null) return;
  if (process.platform !== "win32" && child.pid) {
    try {
      process.kill(-child.pid, "SIGTERM");
      return;
    } catch {
      // fall back to killing the direct child
    }
  }
  try {
    child.kill();
  } catch {
    // ignore
  }
}

export type AcpAuthAccountInfo = {
  label: string;
  description?: string | null;
  active?: boolean;
};

export type AcpAuthMethodInfo = {
  id: string;
  name: string;
  description?: string | null;
  type: "agent" | "terminal";
  args?: string[];
  env?: Record<string, string>;
  apiKeyProvider?: string | null;
  commandPreview?: string | null;
};

export type AcpAuthResult = {
  ok: boolean;
  state?: string;
  accounts?: AcpAuthAccountInfo[];
  methods?: AcpAuthMethodInfo[];
  agent?: { name: string; title?: string | null; version: string } | null;
  canLogout?: boolean;
  error?: string;
};

/**
 * Capabilities advertised on ACP connections used for sign-in checks and
 * authentication flows. Harlan can run terminal login TUIs in an embedded PTY
 * and can present URL elicitations (for example Codex's device-code login).
 */
export const ACP_AUTH_CLIENT_CAPABILITIES: acp.ClientCapabilities = {
  auth: { terminal: true },
  elicitation: { url: {} },
  _meta: { "terminal-auth": true },
};

export type AcpElicitationRequest = {
  elicitationId: string;
  url: string;
  message: string;
};

export type AcpElicitationAnswer = "accept" | "decline" | "cancel";

export function formatAcpError(
  err: unknown,
  opts: {
    loginCommand?: string | null;
    preset?: string;
    hasEnvKey?: boolean;
  } = {},
): string {
  const base = err instanceof Error ? err.message : String(err);
  let message = base.trim();
  const data = (err as { data?: unknown } | null)?.data;
  let details = "";
  if (typeof data === "string") {
    details = data;
  } else if (data && typeof data === "object") {
    const record = data as Record<string, unknown>;
    if (typeof record.details === "string") details = record.details;
    else if (typeof record.message === "string") details = record.message;
  }
  if (details && !message.includes(details)) {
    message =
      message && !/^(internal error|error)$/i.test(message)
        ? `${message}: ${details}`
        : details;
  }
  message = message.replace(/\n{3,}/g, "\n\n").trim();
  if (opts.loginCommand && !message.includes(opts.loginCommand)) {
    if (/authentication required/i.test(message)) {
      const hint = opts.hasEnvKey
        ? "Check the provider API key in Environment variables, or sign in from Harlan (Settings → account) or a terminal on the server:"
        : "Sign in from Harlan (Settings → account) or a terminal on the server:";
      message = `${message}\n\n${hint}\n${opts.loginCommand}`;
    } else if (/no model selected/i.test(message)) {
      message = `${message}\n\nSign in from Harlan (Settings → account) or a terminal on the server:\n${opts.loginCommand}\nOr add a provider API key under Environment variables when creating the account.`;
    }
  }
  return message;
}

function supportsAuthStatus(init: acp.InitializeResponse): boolean {
  return Boolean(init.agentCapabilities?.auth?.status);
}

async function queryAuthStatus(
  conn: acp.ClientConnection,
  init: acp.InitializeResponse,
): Promise<acp.AuthStatusResponse | null> {
  if (!supportsAuthStatus(init)) return null;
  try {
    return await conn.agent.request(acp.methods.agent.auth.status, {});
  } catch {
    return null;
  }
}

async function authenticateWithEnvKey(
  conn: acp.ClientConnection,
  init: acp.InitializeResponse,
  env: Record<string, string>,
): Promise<boolean> {
  if (!hasCodexApiKeyEnv(env)) return false;
  const methods = init.authMethods ?? [];
  if (!methods.some((method) => method.id === "api-key")) return false;
  try {
    await conn.agent.request(acp.methods.agent.authenticate, {
      methodId: "api-key",
    });
    return true;
  } catch {
    return false;
  }
}

function runCommand(
  command: string,
  args: string[],
  env: Record<string, string>,
  timeoutMs: number,
): Promise<string> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(command, args, {
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      killChildTree(child);
      reject(new Error("Command timed out"));
    }, timeoutMs);
    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr?.setEncoding("utf8");
    child.stderr?.on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.once("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.once("exit", (code) => {
      clearTimeout(timer);
      if (code === 0) resolvePromise(stdout);
      else reject(new Error(stderr.trim() || `Exited with code ${String(code)}`));
    });
  });
}

async function checkOmpAuth(
  command: string,
  env: Record<string, string>,
  configEnv: Record<string, string> | undefined,
): Promise<{ state: string; accounts?: AcpAuthAccountInfo[] }> {
  if (hasProviderEnvKey(configEnv)) {
    return {
      state: "authenticated",
      accounts: [
        {
          label: "Environment variables",
          description: "API key provided in the account environment",
          active: true,
        },
      ],
    };
  }
  try {
    const output = await runCommand(command, ["auth", "export"], env, 5000);
    const parsed = JSON.parse(output) as { credentials?: unknown[] };
    if (Array.isArray(parsed.credentials) && parsed.credentials.length > 0) {
      return {
        state: "authenticated",
        accounts: [
          {
            label: "omp profile credentials",
            description: "Stored in this account's isolated profile",
            active: true,
          },
        ],
      };
    }
    return { state: "unauthenticated" };
  } catch {
    return { state: "unknown" };
  }
}

const MCP_TOOLS_SCRIPT = fileURLToPath(
  new URL("../mcp/harlan-tools.ts", import.meta.url),
);

function mapAuthAccounts(
  accounts: acp.AuthAccount[] | undefined,
): AcpAuthAccountInfo[] | undefined {
  return accounts?.map((entry) => ({
    label: entry.label,
    description: entry.description ?? null,
    active: entry.active ?? undefined,
  }));
}

function mapAuthMethods(
  init: acp.InitializeResponse,
  config: AcpAccountConfig,
): AcpAuthMethodInfo[] {
  const resolved = resolveAcpCommand(config);
  const methods = init.authMethods ?? [];
  const hasDeviceCode = methods.some(
    (method) => method.id === "chat-gpt-device-code",
  );
  const result: AcpAuthMethodInfo[] = [];
  for (const method of methods) {
    const meta = (
      method as { _meta?: Record<string, unknown> | null }
    )._meta;
    const terminalMeta =
      meta &&
      typeof meta["terminal-auth"] === "object" &&
      meta["terminal-auth"] !== null
        ? (meta["terminal-auth"] as Record<string, unknown>)
        : null;
    const isTerminal =
      ("type" in method && method.type === "terminal") ||
      Boolean(terminalMeta);
    // Codex advertises both a local-browser OAuth flow and a remote-friendly
    // device-code flow. Harlan runs on a server, so prefer device code.
    if (
      config.preset === "codex" &&
      method.id === "chat-gpt" &&
      hasDeviceCode
    ) {
      continue;
    }
    // omp's "agent" method only reports existing local credentials and is a
    // no-op when signed out; the terminal setup flow is the actionable path.
    if (config.preset === "omp" && method.id === "agent") {
      continue;
    }
    if (isTerminal) {
      const terminal = method as acp.AuthMethodTerminal & {
        args?: string[];
        env?: Record<string, string>;
      };
      const args = Array.isArray(terminal.args) ? [...terminal.args] : [];
      const env =
        terminal.env && typeof terminal.env === "object"
          ? { ...terminal.env }
          : {};
      result.push({
        id: method.id,
        name: method.name,
        description: method.description ?? null,
        type: "terminal",
        args,
        env,
        commandPreview: [resolved.command, ...resolved.args, ...args]
          .map(shellQuote)
          .join(" "),
        apiKeyProvider: null,
      });
    } else {
      let apiKeyProvider: string | null = null;
      const metaKey = meta?.["api-key"];
      if (method.id === "api-key" || metaKey) {
        const provider =
          metaKey &&
          typeof metaKey === "object" &&
          typeof (metaKey as { provider?: unknown }).provider === "string"
            ? (metaKey as { provider: string }).provider
            : null;
        apiKeyProvider = provider ?? "openai";
      }
      result.push({
        id: method.id,
        name: method.name,
        description: method.description ?? null,
        type: "agent",
        apiKeyProvider,
      });
    }
  }
  return result;
}

async function readAuthState(
  conn: acp.ClientConnection,
  init: acp.InitializeResponse,
  config: AcpAccountConfig,
  env: Record<string, string>,
  resolved: ReturnType<typeof resolveAcpCommand>,
  autoEnvKey: boolean,
): Promise<{ state: string; accounts?: AcpAuthAccountInfo[] }> {
  if (supportsAuthStatus(init)) {
    let authStatus = await queryAuthStatus(conn, init);
    if (
      autoEnvKey &&
      authStatus?.state === "unauthenticated" &&
      hasCodexApiKeyEnv(env) &&
      (await authenticateWithEnvKey(conn, init, env))
    ) {
      authStatus = await queryAuthStatus(conn, init);
    }
    return {
      state: authStatus?.state ?? "unknown",
      accounts: mapAuthAccounts(authStatus?.accounts),
    };
  }
  if (config.preset === "omp") {
    return await checkOmpAuth(resolved.command, env, config.env);
  }
  return { state: "unknown" };
}

function flattenSelectOptions(
  options: acp.SessionConfigSelectOptions,
): AcpModelOption[] {
  const result: AcpModelOption[] = [];
  for (const entry of options) {
    if ("group" in entry && Array.isArray(entry.options)) {
      for (const option of entry.options) {
        result.push({
          value: option.value,
          name: option.name,
          description: option.description ?? null,
        });
      }
    } else if ("value" in entry) {
      result.push({
        value: entry.value,
        name: entry.name,
        description: entry.description ?? null,
      });
    }
  }
  return result;
}

function modelFromConfigOptions(
  configOptions: acp.SessionConfigOption[] | null | undefined,
): AcpModelState | null {
  if (!configOptions || configOptions.length === 0) return null;
  const option =
    configOptions.find((entry) => entry.category === "model") ??
    configOptions.find((entry) => entry.id === "model");
  if (!option || option.type !== "select") return null;
  const currentValue =
    typeof option.currentValue === "string" ? option.currentValue : "";
  return {
    configId: option.id,
    name: option.name || "Model",
    currentValue,
    options: flattenSelectOptions(option.options),
  };
}

function modelFromSessionResponse(
  response: acp.NewSessionResponse,
): AcpModelState | null {
  const fromConfig = modelFromConfigOptions(response.configOptions);
  if (fromConfig) return fromConfig;
  // Older agents returned a top-level `models` field instead of configOptions.
  const legacy = (
    response as unknown as {
      models?: {
        currentModelId?: unknown;
        availableModels?: Array<{
          modelId?: unknown;
          name?: unknown;
          description?: unknown;
        }>;
      } | null;
    }
  ).models;
  if (!legacy || !Array.isArray(legacy.availableModels)) return null;
  const options: AcpModelOption[] = [];
  for (const entry of legacy.availableModels) {
    if (typeof entry.modelId !== "string" || !entry.modelId) continue;
    options.push({
      value: entry.modelId,
      name:
        typeof entry.name === "string" && entry.name
          ? entry.name
          : entry.modelId,
      description:
        typeof entry.description === "string" ? entry.description : null,
    });
  }
  if (options.length === 0) return null;
  const currentValue =
    typeof legacy.currentModelId === "string" && legacy.currentModelId
      ? legacy.currentModelId
      : (options[0]?.value ?? "");
  return {
    configId: "__legacy_model",
    name: "Model",
    currentValue,
    options,
  };
}

function withTimeout<T>(
  promise: Promise<T>,
  ms: number,
  message: string,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err: unknown) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

function waitForExit(
  child: ChildProcess,
  timeoutMs = 300,
): Promise<{ code: number | null; signal: NodeJS.Signals | null } | null> {
  if (child.exitCode !== null || child.signalCode !== null) {
    return Promise.resolve({ code: child.exitCode, signal: child.signalCode });
  }
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), timeoutMs);
    child.once("exit", (code, signal) => {
      clearTimeout(timer);
      resolve({ code, signal });
    });
  });
}

export type AcpPromptAttachment = {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  data: Uint8Array;
  path?: string;
};

type Runtime = {
  accountId: string;
  threadId: string;
  child: ChildProcess;
  conn: acp.ClientConnection;
  session: acp.ActiveSession;
  sessionId: string;
  model: AcpModelState | null;
  promptCapabilities: acp.PromptCapabilities | null | undefined;
  usage: AcpUsageState | null;
  quota: AcpQuotaSnapshot | null;
  quotaSupported: boolean;
  quotaError: string | null;
  quotaRefresh: Promise<void> | null;
  quotaAttemptedAt: number;
  emit: EventSink | null;
  stderr: string[];
};

function buildAcpPromptContent(
  text: string,
  attachments: AcpPromptAttachment[],
  capabilities: acp.PromptCapabilities | null | undefined,
): string | acp.ContentBlock[] {
  if (attachments.length === 0) return text;
  const blocks: acp.ContentBlock[] = [];
  for (const attachment of attachments) {
    const mimeType = attachment.mimeType || "application/octet-stream";
    const base64 = Buffer.from(attachment.data).toString("base64");
    if (isModelImageMime(mimeType) && capabilities?.image) {
      blocks.push({ type: "image", data: base64, mimeType });
    } else if (mimeType.startsWith("audio/") && capabilities?.audio) {
      blocks.push({ type: "audio", data: base64, mimeType });
    } else if (capabilities?.embeddedContext) {
      const uri = `harlan://attachments/${attachment.id}/${encodeURIComponent(attachment.name)}`;
      if (isTextLikeMime(mimeType)) {
        blocks.push({
          type: "resource",
          resource: {
            uri,
            mimeType,
            text: new TextDecoder().decode(attachment.data),
          },
        });
      } else {
        blocks.push({
          type: "resource",
          resource: { uri, mimeType, blob: base64 },
        });
      }
    } else if (attachment.path) {
      blocks.push({
        type: "resource_link",
        uri: pathToFileURL(attachment.path).href,
        name: attachment.name,
        mimeType,
        size: attachment.size,
      });
    } else if (isTextLikeMime(mimeType)) {
      blocks.push({
        type: "text",
        text: `File: ${attachment.name}\n\n${new TextDecoder().decode(attachment.data)}`,
      });
    } else {
      blocks.push({
        type: "text",
        text: `[Attached file: ${attachment.name} (${mimeType}, ${attachment.size} bytes)]`,
      });
    }
  }
  if (text) blocks.push({ type: "text", text });
  return blocks;
}

type AuthConnection = {
  child: ChildProcess;
  conn: acp.ClientConnection;
  init: acp.InitializeResponse;
  env: Record<string, string>;
  setup: ReturnType<typeof acpSetupInfo>;
  config: AcpAccountConfig;
  resolved: ReturnType<typeof resolveAcpCommand>;
  close: () => Promise<void>;
};

export class AcpPool {
  private readonly runtimes = new Map<string, Runtime>();
  private readonly pending = new Map<string, Promise<Runtime>>();
  private readonly authTerminals = new TerminalAuthManager();

  constructor(private readonly paths: AcpPaths) {}

  async sendTurn(opts: {
    account: Account;
    threadId: string;
    text: string;
    attachments?: AcpPromptAttachment[];
    context?: string;
    emit: EventSink;
    onSession?: (sessionId: string) => void;
    signal?: AbortSignal;
  }): Promise<void> {
    const {
      account,
      threadId,
      text,
      attachments = [],
      context,
      emit,
      onSession,
      signal,
    } = opts;
    const hadRuntime =
      this.runtimes.has(threadId) || this.pending.has(threadId);
    const runtime = await this.getOrCreate(account, threadId, onSession);
    runtime.emit = emit;
    const config = account.config as AcpAccountConfig;
    const setup = acpSetupInfo({ id: account.id, config }, this.paths);
    const promptText =
      !hadRuntime && context?.trim()
        ? buildAcpPromptWithContext(context, text)
        : text;
    const prompt = buildAcpPromptContent(
      promptText,
      attachments,
      runtime.promptCapabilities,
    );
    try {
      const promptPromise = runtime.session.prompt(prompt, {
        cancellationSignal: signal,
      });
      // Avoid unhandled rejection if nextUpdate throws first.
      promptPromise.catch(() => {});

      for (;;) {
        const message = await runtime.session.nextUpdate();
        if (message.kind === "stop") {
          const response = await promptPromise;
          const nextUsage = applyPromptResponse(runtime.usage, response);
          if (nextUsage) {
            runtime.usage = nextUsage;
            await emit({ type: "usage", usage: nextUsage });
          }
          await emit({ type: "done", stopReason: message.stopReason });
          return;
        }
        if (message.update.sessionUpdate === "config_option_update") {
          const nextModel = modelFromConfigOptions(
            message.update.configOptions,
          );
          if (JSON.stringify(runtime.model) !== JSON.stringify(nextModel)) {
            runtime.model = nextModel;
            await emit({ type: "model", model: nextModel });
          }
        }
        if (message.update.sessionUpdate === "usage_update") {
          const nextUsage = applyUsageUpdate(runtime.usage, message.update);
          if (nextUsage) {
            runtime.usage = nextUsage;
            await emit({ type: "usage", usage: nextUsage });
          }
          continue;
        }
        await mapAcpUpdate(message.update, emit);
      }
    } catch (err) {
      if (err instanceof Error && err.name === "AbortError") throw err;
      throw new Error(
        formatAcpError(err, {
          preset: config.preset,
          loginCommand: setup.loginCommand,
          hasEnvKey: hasProviderEnvKey(config.env),
        }),
      );
    } finally {
      runtime.emit = null;
    }
  }

  async closeThread(threadId: string): Promise<void> {
    const runtime = this.runtimes.get(threadId);
    if (!runtime) return;
    this.runtimes.delete(threadId);
    try {
      runtime.conn.close();
    } catch {
      // ignore
    }
    killChildTree(runtime.child);
  }

  async closeAccount(accountId: string): Promise<void> {
    this.authTerminals.closeAccount(accountId);
    const threadIds = [...this.runtimes.entries()]
      .filter(([, runtime]) => runtime.accountId === accountId)
      .map(([threadId]) => threadId);
    for (const threadId of threadIds) {
      await this.closeThread(threadId);
    }
  }

  async closeAll(): Promise<void> {
    this.authTerminals.closeAll();
    for (const threadId of [...this.runtimes.keys()]) {
      await this.closeThread(threadId);
    }
  }

  async checkAuth(account: Account): Promise<AcpAuthResult> {
    try {
      const connection = await this.openAuthConnection(account);
      try {
        const { init, config, env, resolved, conn } = connection;
        const methods = mapAuthMethods(init, config);
        const agent = init.agentInfo
          ? {
              name: init.agentInfo.name,
              title: init.agentInfo.title ?? null,
              version: init.agentInfo.version,
            }
          : null;
        const canLogout = Boolean(init.agentCapabilities?.auth?.logout);
        const authState = await readAuthState(
          conn,
          init,
          config,
          env,
          resolved,
          true,
        );
        return {
          ok: true,
          state: authState.state,
          accounts: authState.accounts,
          methods,
          agent,
          canLogout,
        };
      } finally {
        await connection.close();
      }
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  async runAgentAuth(opts: {
    account: Account;
    methodId: string;
    apiKey?: string;
    onElicitation?: (
      request: AcpElicitationRequest,
    ) => Promise<AcpElicitationAnswer>;
    onElicitationComplete?: (elicitationId: string) => void;
    signal?: AbortSignal;
  }): Promise<AcpAuthResult> {
    const {
      account,
      methodId,
      apiKey,
      onElicitation,
      onElicitationComplete,
      signal,
    } = opts;
    const connection = await this.openAuthConnection(account, {
      onElicitation,
      onElicitationComplete,
    });
    try {
      const { init, config, env, resolved, conn, setup } = connection;
      const methods = mapAuthMethods(init, config);
      const method = methods.find((entry) => entry.id === methodId);
      if (!method) {
        throw new Error(
          "Sign-in method not found. Check the harness status and try again.",
        );
      }
      if (method.type !== "agent") {
        throw new Error("This sign-in method runs in a terminal.");
      }
      const params: acp.AuthenticateRequest = { methodId };
      const trimmedKey = apiKey?.trim();
      if (trimmedKey) {
        params._meta = { "api-key": { apiKey: trimmedKey } };
      }
      const requestController = new AbortController();
      const onAbort = () => requestController.abort(signal?.reason);
      if (signal) {
        if (signal.aborted) requestController.abort(signal.reason);
        else signal.addEventListener("abort", onAbort, { once: true });
      }
      try {
        await conn.agent.request(acp.methods.agent.authenticate, params, {
          cancellationSignal: requestController.signal,
          stopWaitingOnCancel: true,
        });
      } catch (err) {
        if (signal?.aborted) throw new Error("Sign-in was cancelled.");
        throw new Error(
          formatAcpError(err, {
            preset: config.preset,
            loginCommand: setup.loginCommand,
            hasEnvKey: hasProviderEnvKey(config.env),
          }),
        );
      } finally {
        signal?.removeEventListener("abort", onAbort);
      }
      const authState = await readAuthState(
        conn,
        init,
        config,
        env,
        resolved,
        false,
      );
      const agent = init.agentInfo
        ? {
            name: init.agentInfo.name,
            title: init.agentInfo.title ?? null,
            version: init.agentInfo.version,
          }
        : null;
      return {
        ok: true,
        state: authState.state,
        accounts: authState.accounts,
        methods,
        agent,
        canLogout: Boolean(init.agentCapabilities?.auth?.logout),
      };
    } finally {
      await connection.close();
    }
  }

  async logout(account: Account): Promise<AcpAuthResult> {
    const connection = await this.openAuthConnection(account);
    try {
      const { init, conn, setup, config } = connection;
      if (!init.agentCapabilities?.auth?.logout) {
        throw new Error("This harness does not support signing out.");
      }
      try {
        await conn.agent.request(acp.methods.agent.logout, {});
      } catch (err) {
        throw new Error(
          formatAcpError(err, {
            preset: config.preset,
            loginCommand: setup.loginCommand,
            hasEnvKey: hasProviderEnvKey(config.env),
          }),
        );
      }
    } finally {
      await connection.close();
    }
    await this.closeAccount(account.id);
    return await this.checkAuth(account);
  }

  async startTerminalAuth(
    account: Account,
    methodId: string,
    cols?: number,
    rows?: number,
  ): Promise<TerminalAuthStartResult> {
    if (this.authTerminals.hasActive(account.id)) {
      throw new Error(
        "A sign-in terminal is already running for this account.",
      );
    }
    const auth = await this.checkAuth(account);
    if (!auth.ok) throw new Error(auth.error ?? "Could not start this harness.");
    const method = auth.methods?.find((entry) => entry.id === methodId);
    if (!method) {
      throw new Error(
        "Sign-in method not found. Check the harness status and try again.",
      );
    }
    if (method.type !== "terminal") {
      throw new Error("This sign-in method does not use a terminal.");
    }
    return this.authTerminals.start({
      account,
      method,
      paths: this.paths,
      cols,
      rows,
    });
  }

  hasActiveTerminalAuth(accountId: string): boolean {
    return this.authTerminals.hasActive(accountId);
  }

  terminalSnapshot(sessionId: string): TerminalAuthSnapshot | null {
    return this.authTerminals.snapshot(sessionId);
  }

  subscribeTerminalAuth(
    sessionId: string,
    listener: (event: TerminalAuthEvent) => void,
  ): () => void {
    return this.authTerminals.subscribe(sessionId, listener);
  }

  snapshotAndSubscribeTerminalAuth(
    sessionId: string,
    listener: (event: TerminalAuthEvent) => void,
  ): { snapshot: TerminalAuthSnapshot; unsubscribe: () => void } | null {
    return this.authTerminals.snapshotAndSubscribe(sessionId, listener);
  }

  terminalAuthOwns(accountId: string, sessionId: string): boolean {
    return this.authTerminals.owns(sessionId, accountId);
  }

  writeTerminalAuth(sessionId: string, data: string): boolean {
    return this.authTerminals.write(sessionId, data);
  }

  resizeTerminalAuth(sessionId: string, cols: number, rows: number): boolean {
    return this.authTerminals.resize(sessionId, cols, rows);
  }

  stopTerminalAuth(sessionId: string): boolean {
    return this.authTerminals.stop(sessionId);
  }

  async getThreadModel(
    account: Account,
    threadId: string,
    onSession?: (sessionId: string) => void,
  ): Promise<AcpModelState | null> {
    const runtime = await this.getOrCreate(account, threadId, onSession);
    return runtime.model;
  }

  async setThreadModel(
    account: Account,
    threadId: string,
    value: string,
    onSession?: (sessionId: string) => void,
  ): Promise<AcpModelState> {
    const runtime = await this.getOrCreate(account, threadId, onSession);
    const current = runtime.model;
    if (!current) {
      throw new Error("This harness does not offer model selection for this chat.");
    }
    if (current.currentValue === value) return current;
    const config = account.config as AcpAccountConfig;
    const setup = acpSetupInfo({ id: account.id, config }, this.paths);
    if (current.configId === "__legacy_model") {
      try {
        await runtime.conn.agent.request<
          unknown,
          { sessionId: string; modelId: string }
        >("session/set_model", {
          sessionId: runtime.sessionId,
          modelId: value,
        });
      } catch (err) {
        throw new Error(
          formatAcpError(err, {
            preset: config.preset,
            loginCommand: setup.loginCommand,
            hasEnvKey: hasProviderEnvKey(config.env),
          }),
        );
      }
      runtime.model = { ...current, currentValue: value };
      return runtime.model;
    }
    try {
      const response = await runtime.conn.agent.request(
        acp.methods.agent.session.setConfigOption,
        {
          sessionId: runtime.sessionId,
          configId: current.configId,
          value,
        },
      );
      const next =
        modelFromConfigOptions(response.configOptions) ?? {
          ...current,
          currentValue: value,
        };
      runtime.model = next;
      return next;
    } catch (err) {
      throw new Error(
        formatAcpError(err, {
          preset: config.preset,
          loginCommand: setup.loginCommand,
          hasEnvKey: hasProviderEnvKey(config.env),
        }),
      );
    }
  }

  private async openAuthConnection(
    account: Account,
    handlers: {
      onElicitation?: (
        request: AcpElicitationRequest,
      ) => Promise<AcpElicitationAnswer>;
      onElicitationComplete?: (elicitationId: string) => void;
    } = {},
  ): Promise<AuthConnection> {
    const config = account.config as AcpAccountConfig;
    const resolved = resolveAcpCommand(config);
    const setup = acpSetupInfo({ id: account.id, config }, this.paths);
    mkdirSync(setup.profileDir, { recursive: true, mode: 0o700 });
    mkdirSync(setup.cwd, { recursive: true });
    const env: Record<string, string> = {
      ...acpBaseEnv(),
      ...resolved.profileEnv(setup.profileDir),
      ...(config.env ?? {}),
    };

    const child = spawn(resolved.command, resolved.args, {
      cwd: setup.cwd,
      env,
      stdio: ["pipe", "pipe", "pipe"],
      detached: process.platform !== "win32",
    });
    const stderr: string[] = [];
    child.stderr?.setEncoding("utf8");
    child.stderr?.on("data", (chunk: string) => {
      for (const line of chunk.split("\n")) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        stderr.push(trimmed);
        if (stderr.length > STDERR_LIMIT) stderr.shift();
      }
    });

    if (!child.stdin || !child.stdout) {
      killChildTree(child);
      throw new Error("Failed to open ACP agent stdio");
    }

    const input = Writable.toWeb(child.stdin);
    const output = Readable.toWeb(
      child.stdout,
    ) as unknown as ReadableStream<Uint8Array>;
    const onElicitation = handlers.onElicitation;
    const clientApp = acp
      .client({ name: "harlan" })
      .onRequest(acp.methods.client.elicitation.create, async (ctx) => {
        const raw = ctx.params as unknown as Record<string, unknown>;
        if (
          raw.mode !== "url" ||
          typeof raw.url !== "string" ||
          typeof raw.message !== "string" ||
          !onElicitation
        ) {
          return { action: "decline" as const };
        }
        let safeUrl: string;
        try {
          const parsed = new URL(raw.url);
          if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
            return { action: "decline" as const };
          }
          safeUrl = parsed.toString();
        } catch {
          return { action: "decline" as const };
        }
        if (ctx.signal.aborted) return { action: "cancel" as const };
        const elicitationId =
          typeof raw.elicitationId === "string" && raw.elicitationId
            ? raw.elicitationId
            : `elicit-${String(ctx.requestId)}`;
        const message = raw.message;
        const answer = await new Promise<AcpElicitationAnswer>((resolve) => {
          let settled = false;
          const finish = (value: AcpElicitationAnswer) => {
            if (settled) return;
            settled = true;
            ctx.signal.removeEventListener("abort", onAbort);
            resolve(value);
          };
          const onAbort = () => finish("cancel");
          ctx.signal.addEventListener("abort", onAbort, { once: true });
          Promise.resolve(
            onElicitation({
              elicitationId,
              url: safeUrl,
              message,
            }),
          ).then(finish, () => finish("decline"));
        });
        return { action: answer };
      })
      .onNotification(
        acp.methods.client.elicitation.complete,
        ({ params }) => {
          handlers.onElicitationComplete?.(params.elicitationId);
        },
      );
    const conn = clientApp.connect(acp.ndJsonStream(input, output));

    const spawnFailure = new Promise<never>((_, reject) => {
      child.once("error", (err) => {
        reject(new Error(`Failed to start ACP agent: ${err.message}`));
      });
    });
    spawnFailure.catch(() => {});

    let exitInfo: { code: number | null; signal: NodeJS.Signals | null } | null =
      null;
    child.once("exit", (code, signal) => {
      exitInfo = { code, signal };
      try {
        conn.close(
          new Error(
            `ACP agent exited (code=${String(code)}, signal=${String(signal)})`,
          ),
        );
      } catch {
        // ignore
      }
    });

    const close = async () => {
      try {
        conn.close();
      } catch {
        // ignore
      }
      if (child.exitCode === null && child.signalCode === null) killChildTree(child);
    };

    try {
      const init = await withTimeout(
        Promise.race([
          conn.agent.request(acp.methods.agent.initialize, {
            protocolVersion: acp.PROTOCOL_VERSION,
            clientCapabilities: ACP_AUTH_CLIENT_CAPABILITIES,
            clientInfo: { name: "harlan", version: "0.1.0" },
          }),
          spawnFailure,
        ]),
        AUTH_CHECK_TIMEOUT_MS,
        `ACP agent did not respond within ${AUTH_CHECK_TIMEOUT_MS}ms`,
      );
      return { child, conn, init, env, setup, config, resolved, close };
    } catch (err) {
      const errMessage = err instanceof Error ? err.message : "";
      let exited =
        (exitInfo as {
          code: number | null;
          signal: NodeJS.Signals | null;
        } | null) ??
        (child.exitCode !== null || child.signalCode !== null
          ? { code: child.exitCode, signal: child.signalCode }
          : null);
      if (!exited && /ACP connection closed/i.test(errMessage)) {
        exited = await waitForExit(child);
      }
      try {
        conn.close();
      } catch {
        // ignore
      }
      if (child.exitCode === null && child.signalCode === null) killChildTree(child);
      const source =
        exited && /ACP connection closed/i.test(errMessage)
          ? new Error(
              `ACP agent exited before it was ready (code=${String(exited.code)}, signal=${String(exited.signal)})`,
            )
          : err;
      const message = formatAcpError(source, {
        preset: config.preset,
        loginCommand: setup.loginCommand,
        hasEnvKey: hasProviderEnvKey(config.env),
      });
      const detail = filteredStderr(stderr);
      throw new Error(
        detail.length && !message.includes(detail[0]!)
          ? `${message}\n${detail.join("\n")}`
          : message,
      );
    }
  }

  private async getOrCreate(
    account: Account,
    threadId: string,
    onSession?: (sessionId: string) => void,
  ): Promise<Runtime> {
    const existing = this.runtimes.get(threadId);
    if (existing) return existing;

    const inflight = this.pending.get(threadId);
    if (inflight) return inflight;

    const creation = this.createRuntime(account, threadId)
      .then((runtime) => {
        this.runtimes.set(threadId, runtime);
        onSession?.(runtime.sessionId);
        return runtime;
      })
      .finally(() => {
        this.pending.delete(threadId);
      });

    this.pending.set(threadId, creation);
    return creation;
  }

  private async createRuntime(
    account: Account,
    threadId: string,
  ): Promise<Runtime> {
    const config = account.config as AcpAccountConfig;
    const resolved = resolveAcpCommand(config);
    const setup = acpSetupInfo({ id: account.id, config }, this.paths);

    mkdirSync(setup.profileDir, { recursive: true, mode: 0o700 });
    mkdirSync(setup.cwd, { recursive: true });

    const env: Record<string, string> = {
      ...acpBaseEnv(),
      ...resolved.profileEnv(setup.profileDir),
      ...(config.env ?? {}),
    };

    const child = spawn(resolved.command, resolved.args, {
      cwd: setup.cwd,
      env,
      stdio: ["pipe", "pipe", "pipe"],
      detached: process.platform !== "win32",
    });

    const stderr: string[] = [];
    child.stderr?.setEncoding("utf8");
    child.stderr?.on("data", (chunk: string) => {
      for (const line of chunk.split("\n")) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        stderr.push(trimmed);
        if (stderr.length > STDERR_LIMIT) stderr.shift();
        console.error(`[acp ${account.label}] ${trimmed}`);
      }
    });

    if (!child.stdin || !child.stdout) {
      killChildTree(child);
      throw new Error("Failed to open ACP agent stdio");
    }

    const input = Writable.toWeb(child.stdin);
    const output = Readable.toWeb(
      child.stdout,
    ) as unknown as ReadableStream<Uint8Array>;
    const stream = acp.ndJsonStream(input, output);

    const state: {
      runtime: Runtime | null;
      pendingQuota: AcpQuotaSnapshot | null;
    } = { runtime: null, pendingQuota: null };

    const conn = acp
      .client({ name: "harlan" })
      .onNotification(
        "quota/status_update",
        (params) => params as QuotaStatusUpdateNotification,
        ({ params }) => {
          const snapshot = normalizeQuotaStatus(params);
          const runtime = state.runtime;
          if (!runtime) {
            state.pendingQuota = snapshot;
            return;
          }
          runtime.quota = snapshot;
          runtime.quotaError = null;
          runtime.quotaAttemptedAt = Date.now();
          void runtime.emit?.({ type: "quota", quota: snapshot });
        },
      )
      .onRequest(acp.methods.client.session.requestPermission, ({ params }) => {
        const options = params.options;
        const allow =
          options.find((o) => o.kind === "allow_once") ??
          options.find((o) => o.kind === "allow_always") ??
          options[0];
        const decision: "allow" | "deny" =
          allow && allow.kind.startsWith("allow") ? "allow" : "deny";
        void state.runtime?.emit?.({
          type: "permission",
          toolCallId: params.toolCall.toolCallId,
          title: params.toolCall.title ?? "Permission request",
          decision,
        });
        if (!allow) {
          return { outcome: { outcome: "cancelled" } };
        }
        return {
          outcome: { outcome: "selected", optionId: allow.optionId },
        };
      })
      .connect(stream);

    const spawnFailure = new Promise<never>((_, reject) => {
      child.once("error", (err) => {
        reject(new Error(`Failed to start ACP agent: ${err.message}`));
      });
    });
    spawnFailure.catch(() => {});

    let exitInfo: { code: number | null; signal: NodeJS.Signals | null } | null =
      null;
    child.once("exit", (code, signal) => {
      exitInfo = { code, signal };
      const runtime = state.runtime;
      if (runtime && this.runtimes.get(threadId) === runtime) {
        this.runtimes.delete(threadId);
      }
      try {
        conn.close(
          new Error(
            `ACP agent exited (code=${String(code)}, signal=${String(signal)})`,
          ),
        );
      } catch {
        // ignore
      }
    });

    let session: acp.ActiveSession;
    let promptCapabilities: acp.PromptCapabilities | null | undefined;
    let quotaSupported = false;
    try {
      session = await withTimeout(
        Promise.race([
          (async () => {
            const init = await conn.agent.request(
              acp.methods.agent.initialize,
              {
                protocolVersion: acp.PROTOCOL_VERSION,
                clientCapabilities: {},
                clientInfo: { name: "harlan", version: "0.1.0" },
              },
            );
            promptCapabilities = init.agentCapabilities?.promptCapabilities;
            const capabilities = init.agentCapabilities as
              | (typeof init.agentCapabilities & { quota?: unknown })
              | undefined;
            quotaSupported = Boolean(capabilities?.quota);
            const authStatus = await queryAuthStatus(conn, init);
            if (authStatus?.state === "unauthenticated") {
              const authed =
                hasCodexApiKeyEnv(env) &&
                (await authenticateWithEnvKey(conn, init, env));
              const after = authed
                ? await queryAuthStatus(conn, init)
                : authStatus;
              if (!after || after.state === "unauthenticated") {
                throw new Error(
                  formatAcpError(new Error("Authentication required"), {
                    preset: config.preset,
                    loginCommand: setup.loginCommand,
                    hasEnvKey: hasProviderEnvKey(config.env),
                  }),
                );
              }
            }
            return conn.agent
              .buildSession({
                cwd: setup.cwd,
                mcpServers: [
                  {
                    name: "harlan",
                    command: process.execPath,
                    args: [MCP_TOOLS_SCRIPT],
                    env: [],
                  },
                ],
              })
              .start();
          })(),
          spawnFailure,
        ]),
        INIT_TIMEOUT_MS,
        `ACP agent did not initialize within ${INIT_TIMEOUT_MS}ms`,
      );
    } catch (err) {
      const errMessage = err instanceof Error ? err.message : "";
      let exited =
        (exitInfo as {
          code: number | null;
          signal: NodeJS.Signals | null;
        } | null) ??
        (child.exitCode !== null || child.signalCode !== null
          ? { code: child.exitCode, signal: child.signalCode }
          : null);
      if (!exited && /ACP connection closed/i.test(errMessage)) {
        exited = await waitForExit(child);
      }
      try {
        conn.close();
      } catch {
        // ignore
      }
      if (child.exitCode === null && child.signalCode === null) killChildTree(child);
      const source =
        exited && /ACP connection closed/i.test(errMessage)
          ? new Error(
              `ACP agent exited before it was ready (code=${String(exited.code)}, signal=${String(exited.signal)})`,
            )
          : err;
      const baseError = formatAcpError(source, {
        preset: config.preset,
        loginCommand: setup.loginCommand,
        hasEnvKey: hasProviderEnvKey(config.env),
      });
      const detailLines = filteredStderr(stderr);
      const detail =
        detailLines.length && !baseError.includes(detailLines[0]!)
          ? `\n${detailLines.join("\n")}`
          : "";
      throw new Error(`${baseError}${detail}`);
    }

    const runtime: Runtime = {
      accountId: account.id,
      threadId,
      child,
      conn,
      session,
      sessionId: session.sessionId,
      model: modelFromSessionResponse(session.newSessionResponse),
      promptCapabilities,
      usage: null,
      quota: state.pendingQuota,
      quotaSupported,
      quotaError: null,
      quotaRefresh: null,
      quotaAttemptedAt: state.pendingQuota ? Date.now() : 0,
      emit: null,
      stderr,
    };
    state.runtime = runtime;
    if (runtime.quotaSupported && !runtime.quota) {
      void this.refreshQuota(runtime, true);
    }
    return runtime;
  }

  private refreshQuota(runtime: Runtime, force: boolean): Promise<void> {
    if (!runtime.quotaSupported) return Promise.resolve();
    if (runtime.quotaRefresh) return runtime.quotaRefresh;
    if (
      !force &&
      runtime.quota &&
      Date.now() - runtime.quotaAttemptedAt < 15_000
    ) {
      return Promise.resolve();
    }
    const task = (async () => {
      runtime.quotaAttemptedAt = Date.now();
      try {
        const response = await withTimeout(
          runtime.conn.agent.request<QuotaStatusResponse>("quota/status", {}),
          10_000,
          "Quota status timed out",
        );
        const snapshot = normalizeQuotaStatus(response);
        runtime.quota = snapshot;
        runtime.quotaError = null;
        await runtime.emit?.({ type: "quota", quota: snapshot });
      } catch (err) {
        runtime.quotaError = quotaErrorMessage(err);
      } finally {
        runtime.quotaRefresh = null;
      }
    })();
    runtime.quotaRefresh = task;
    return task;
  }

  private metricsSnapshot(runtime: Runtime): AcpMetricsState {
    return {
      usage: runtime.usage,
      quota: runtime.quota,
      quotaSupported: runtime.quotaSupported,
      quotaError: runtime.quotaError,
    };
  }

  async getThreadMetrics(
    account: Account,
    threadId: string,
    onSession?: (sessionId: string) => void,
    opts: { refresh?: boolean } = {},
  ): Promise<AcpMetricsState> {
    const runtime = await this.getOrCreate(account, threadId, onSession);
    if (runtime.quotaSupported) {
      if (opts.refresh) {
        await this.refreshQuota(runtime, true);
      } else if (runtime.quotaRefresh) {
        await runtime.quotaRefresh;
      } else if (
        !runtime.quota &&
        Date.now() - runtime.quotaAttemptedAt > 15_000
      ) {
        await this.refreshQuota(runtime, false);
      }
    }
    return this.metricsSnapshot(runtime);
  }
}
