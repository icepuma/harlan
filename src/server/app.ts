import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { z } from "zod";
import {
  acpSetupInfo,
  commandExists,
  createAccountSchema,
  resolveAcpCommand,
  type AcpAccountConfig,
  type AcpPaths,
  type ApiAccountConfig,
} from "./accounts";
import {
  AttachmentService,
  MAX_ATTACHMENTS_PER_MESSAGE,
  MAX_ATTACHMENT_BYTES,
  attachmentKind,
  attachmentPart,
} from "./attachments";
import type { TerminalAuthEvent } from "./auth-terminal";
import {
  buildApiHistory,
  buildCompactionPrompt,
  buildCompactionTranscript,
  latestCompaction,
} from "./compaction";
import type {
  AcpElicitationAnswer,
  AcpPool,
  AcpPromptAttachment,
} from "./drivers/acp";
import { runApiCompaction, runApiTurn } from "./drivers/api";
import type { AgentEvent } from "./drivers/types";
import type {
  Account,
  Attachment,
  AttachmentPart,
  LinkPart,
  MessagePart,
  Store,
  ToolContentPart,
} from "./db";
import { listModels } from "./models";
import { Vault } from "./vault";
import type { Vault as VaultInstance } from "./vault";

export type AppDeps = {
  store: Store;
  vault: VaultInstance | null;
  acpPool: AcpPool;
  acpPaths: AcpPaths;
  vaultPath: string;
  uploadsDir?: string;
  allowedLogin?: string;
};

const messageSchema = z.object({
  text: z.string().max(100_000).optional(),
  attachmentIds: z
    .array(z.string().min(1))
    .max(MAX_ATTACHMENTS_PER_MESSAGE)
    .optional(),
});

const threadSchema = z.object({
  accountId: z.string().min(1),
  title: z.string().min(1).max(120).optional(),
});

const detectModelsSchema = z.object({
  provider: z.enum(["anthropic", "openai", "opencode", "opencode-go"]),
  apiKey: z.string().min(1),
  baseUrl: z.string().url().optional(),
});

const updateAccountSchema = z.object({
  label: z.string().min(1).max(80).optional(),
  model: z.string().min(1).optional(),
});

const switchAccountSchema = z.object({
  accountId: z.string().min(1),
});

const threadModelSchema = z.object({
  value: z.string().min(1).max(300),
});

const terminalAuthSchema = z.object({
  methodId: z.string().min(1),
  cols: z.number().int().min(20).max(240).optional(),
  rows: z.number().int().min(5).max(100).optional(),
});

const terminalInputSchema = z.object({
  data: z.string().max(4096),
});

const terminalResizeSchema = z.object({
  cols: z.number().int().min(20).max(240),
  rows: z.number().int().min(5).max(100),
});

const agentAuthSchema = z.object({
  methodId: z.string().min(1),
  apiKey: z.string().max(500).optional(),
});

const elicitationResponseSchema = z.object({
  action: z.enum(["accept", "decline", "cancel"]),
});

type AgentAuthFlow = {
  abort: AbortController;
  pending: Map<string, (action: AcpElicitationAnswer) => void>;
};

function serializeAccount(
  account: Account,
  vault: VaultInstance | null,
  acpPaths: AcpPaths,
) {
  if (account.kind === "acp") {
    const config = account.config as unknown as AcpAccountConfig;
    const { env: _env, ...safeConfig } = account.config as Record<
      string,
      unknown
    >;
    return {
      ...account,
      config: safeConfig,
      hasKey: vault ? vault.has(account.id) : false,
      setup: acpSetupInfo({ id: account.id, config }, acpPaths),
    };
  }
  return {
    ...account,
    hasKey: vault ? vault.has(account.id) : false,
  };
}

function createAccumulator() {
  const parts: MessagePart[] = [];

  const findTool = (toolCallId: string) =>
    [...parts]
      .reverse()
      .find(
        (p): p is Extract<MessagePart, { type: "tool_call" }> =>
          p.type === "tool_call" && p.toolCallId === toolCallId,
      );

  return {
    parts,
    handle(event: AgentEvent): void {
      switch (event.type) {
        case "text.delta": {
          const last = parts[parts.length - 1];
          if (last && last.type === "text") {
            last.text += event.text;
          } else {
            parts.push({ type: "text", text: event.text });
          }
          break;
        }
        case "thought.delta": {
          const last = parts[parts.length - 1];
          if (last && last.type === "thought") {
            last.text += event.text;
          } else {
            parts.push({ type: "thought", text: event.text });
          }
          break;
        }
        case "tool_call": {
          parts.push({
            type: "tool_call",
            toolCallId: event.toolCallId,
            title: event.title,
            name: event.name,
            kind: event.kind,
            status: event.status ?? "pending",
            input: event.input,
            content: Array.isArray(event.content)
              ? (event.content as ToolContentPart[])
              : undefined,
          });
          break;
        }
        case "tool_update": {
          const existing = findTool(event.toolCallId);
          if (existing) {
            if (event.status) existing.status = event.status;
            if (event.output !== undefined) existing.output = event.output;
            if (event.content !== undefined) {
              existing.content = event.content as ToolContentPart[];
            }
          }
          break;
        }
        case "tool_result": {
          const existing = findTool(event.toolCallId);
          if (existing) {
            existing.status = "completed";
            existing.output = event.output;
            if (existing.input === undefined && event.input !== undefined) {
              existing.input = event.input;
            }
            if (event.name) existing.name = event.name;
            if (event.content !== undefined) {
              existing.content = event.content as ToolContentPart[];
            }
          } else {
            parts.push({
              type: "tool_call",
              toolCallId: event.toolCallId,
              title: event.name,
              name: event.name,
              status: "completed",
              input: event.input,
              output: event.output,
              content: Array.isArray(event.content)
                ? (event.content as ToolContentPart[])
                : undefined,
            });
          }
          break;
        }
        case "attachment": {
          parts.push(event.attachment);
          break;
        }
        case "link": {
          parts.push(event.link);
          break;
        }
        case "error": {
          parts.push({ type: "error", message: event.message });
          break;
        }
        default:
          break;
      }
    },
  };
}

function collectAttachmentIds(parts: MessagePart[]): string[] {
  const ids = new Set<string>();
  for (const part of parts) {
    if (part.type === "attachment") {
      ids.add(part.attachmentId);
    } else if (part.type === "tool_call" && Array.isArray(part.content)) {
      for (const content of part.content) {
        if (content.type === "attachment") ids.add(content.attachmentId);
      }
    }
  }
  return [...ids];
}

function resourceDisplayName(uri: string): string | undefined {
  try {
    const part = uri.split("/").filter(Boolean).pop();
    return part ? decodeURIComponent(part) : undefined;
  } catch {
    return undefined;
  }
}

async function saveMediaAttachment(
  attachments: AttachmentService,
  threadId: string,
  data: string,
  mimeType: string | null | undefined,
  name?: string,
): Promise<AttachmentPart> {
  const attachment = await attachments.saveBase64({
    threadId,
    data,
    mimeType,
    name,
  });
  return attachmentPart(attachment);
}

async function normalizeToolContent(
  raw: unknown,
  attachments: AttachmentService,
  threadId: string,
): Promise<ToolContentPart[]> {
  if (!Array.isArray(raw)) return [];
  const result: ToolContentPart[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const record = item as Record<string, unknown>;
    const type = record.type;
    try {
      if (type === "content" && record.content) {
        result.push(
          ...(await normalizeToolContent(
            [record.content],
            attachments,
            threadId,
          )),
        );
        continue;
      }
      if (type === "text" && typeof record.text === "string") {
        result.push({ type: "text", text: record.text });
        continue;
      }
      if (
        (type === "image" || type === "audio" || type === "media") &&
        typeof record.data === "string"
      ) {
        const mimeType =
          typeof record.mimeType === "string"
            ? record.mimeType
            : "application/octet-stream";
        const name =
          typeof record.name === "string"
            ? record.name
            : typeof record.uri === "string"
              ? resourceDisplayName(record.uri)
              : undefined;
        result.push(
          await saveMediaAttachment(
            attachments,
            threadId,
            record.data,
            mimeType,
            name,
          ),
        );
        continue;
      }
      if (type === "resource" && record.resource && typeof record.resource === "object") {
        const resource = record.resource as Record<string, unknown>;
        const uri = typeof resource.uri === "string" ? resource.uri : "resource";
        const mimeType =
          typeof resource.mimeType === "string"
            ? resource.mimeType
            : null;
        if (typeof resource.text === "string") {
          result.push({
            type: "text",
            text: `File: ${resourceDisplayName(uri) ?? uri}\n\n${resource.text}`,
          });
        } else if (typeof resource.blob === "string") {
          result.push(
            await saveMediaAttachment(
              attachments,
              threadId,
              resource.blob,
              mimeType,
              resourceDisplayName(uri),
            ),
          );
        }
        continue;
      }
      if (type === "resource_link" && typeof record.uri === "string") {
        result.push({
          type: "link",
          uri: record.uri,
          name:
            typeof record.name === "string"
              ? record.name
              : (resourceDisplayName(record.uri) ?? record.uri),
          mimeType:
            typeof record.mimeType === "string" ? record.mimeType : null,
          description:
            typeof record.description === "string"
              ? record.description
              : null,
          size: typeof record.size === "number" ? record.size : null,
        });
        continue;
      }
      if (type === "link" && typeof record.uri === "string") {
        result.push({
          type: "link",
          uri: record.uri,
          name:
            typeof record.name === "string"
              ? record.name
              : record.uri,
          mimeType:
            typeof record.mimeType === "string" ? record.mimeType : null,
          description:
            typeof record.description === "string"
              ? record.description
              : null,
          size: typeof record.size === "number" ? record.size : null,
        });
        continue;
      }
      if (
        type === "diff" &&
        typeof record.path === "string" &&
        typeof record.newText === "string"
      ) {
        result.push({
          type: "diff",
          path: record.path,
          oldText:
            typeof record.oldText === "string" ? record.oldText : null,
          newText: record.newText,
        });
        continue;
      }
      if (type === "terminal" && typeof record.terminalId === "string") {
        result.push({ type: "terminal", terminalId: record.terminalId });
        continue;
      }
      if (type === "session" && typeof record.sessionId === "string") {
        result.push({ type: "session", sessionId: record.sessionId });
        continue;
      }
      if (
        type === "attachment" &&
        typeof record.attachmentId === "string" &&
        typeof record.name === "string" &&
        typeof record.mimeType === "string" &&
        typeof record.size === "number"
      ) {
        result.push(record as unknown as AttachmentPart);
      }
    } catch (err) {
      result.push({
        type: "text",
        text: `[Could not store returned file: ${err instanceof Error ? err.message : String(err)}]`,
      });
    }
  }
  return result;
}

async function normalizeAgentEvent(
  event: AgentEvent,
  attachments: AttachmentService,
  threadId: string,
): Promise<AgentEvent[]> {
  if (event.type === "media") {
    try {
      const attachment = await attachments.saveBase64({
        threadId,
        data: event.data,
        mimeType: event.mimeType,
        name: event.name,
      });
      return [{ type: "attachment", attachment: attachmentPart(attachment) }];
    } catch (err) {
      return [
        {
          type: "error",
          message: `Could not store returned file: ${err instanceof Error ? err.message : String(err)}`,
        },
      ];
    }
  }
  if (
    (event.type === "tool_call" ||
      event.type === "tool_update" ||
      event.type === "tool_result") &&
    event.content !== undefined
  ) {
    const content = await normalizeToolContent(
      event.content,
      attachments,
      threadId,
    );
    return [{ ...event, content }];
  }
  return [event];
}

export function createApp(deps: AppDeps) {
  const {
    store,
    vault,
    acpPool,
    acpPaths,
    vaultPath,
    uploadsDir,
    allowedLogin,
  } = deps;
  const attachments = new AttachmentService(
    store,
    uploadsDir ?? join(dirname(vaultPath), "uploads"),
  );
  const app = new Hono();
  const activeThreads = new Set<string>();
  const activeAgentAuths = new Map<string, AgentAuthFlow>();

  if (allowedLogin) {
    app.use("/api/*", async (c, next) => {
      const login = c.req.header("tailscale-user-login");
      if (login !== allowedLogin) {
        return c.json({ error: "Unauthorized" }, 401);
      }
      await next();
    });
  }

  app.get("/api/health", (c) => c.json({ ok: true }));

  app.get("/api/status", async (c) => {
    return c.json({
      vaultUnlocked: vault !== null,
      vaultExists: await Vault.exists(vaultPath),
    });
  });

  app.get("/api/accounts", (c) => {
    return c.json(
      store
        .listAccounts()
        .map((account) => serializeAccount(account, vault, acpPaths)),
    );
  });

  app.post("/api/accounts", async (c) => {
    const raw = await c.req.json().catch(() => null);
    const parsed = createAccountSchema.safeParse(raw);
    if (!parsed.success) {
      return c.json(
        { error: "Invalid account", details: parsed.error.issues },
        400,
      );
    }
    const input = parsed.data;

    if (input.kind === "api") {
      if (!vault) {
        return c.json(
          {
            error:
              "Vault is locked. Start the server with HARLAN_VAULT_PASSPHRASE or initialize the vault.",
          },
          409,
        );
      }
      const account = store.createAccount({
        kind: "api",
        provider: input.config.provider,
        label: input.label,
        config: input.config,
      });
      try {
        await vault.set(account.id, input.apiKey);
      } catch (err) {
        store.deleteAccount(account.id);
        throw err;
      }
      return c.json(serializeAccount(account, vault, acpPaths), 201);
    }

    if (input.config.preset === "custom" && !input.config.command) {
      return c.json(
        { error: "Custom ACP accounts require a command" },
        400,
      );
    }

    const resolved = resolveAcpCommand(input.config);
    if (!commandExists(resolved.command)) {
      return c.json(
        {
          error: `Command not found: ${resolved.command}. Install it or choose another harness.`,
        },
        400,
      );
    }

    const account = store.createAccount({
      kind: "acp",
      provider: input.config.preset,
      label: input.label,
      config: input.config,
    });
    const setup = acpSetupInfo(
      { id: account.id, config: input.config },
      acpPaths,
    );
    try {
      mkdirSync(setup.profileDir, { recursive: true, mode: 0o700 });
      mkdirSync(setup.cwd, { recursive: true });
    } catch (err) {
      store.deleteAccount(account.id);
      const message = err instanceof Error ? err.message : String(err);
      return c.json(
        { error: `Could not prepare ACP directories: ${message}` },
        400,
      );
    }
    return c.json(serializeAccount(account, vault, acpPaths), 201);
  });

  app.get("/api/accounts/:id/auth", async (c) => {
    const account = store.getAccount(c.req.param("id"));
    if (!account) return c.json({ error: "Account not found" }, 404);
    if (account.kind !== "acp") {
      return c.json({ error: "Only ACP accounts support sign-in checks" }, 400);
    }
    return c.json(await acpPool.checkAuth(account));
  });

  app.post("/api/accounts/:id/auth/terminal", async (c) => {
    const account = store.getAccount(c.req.param("id"));
    if (!account) return c.json({ error: "Account not found" }, 404);
    if (account.kind !== "acp") {
      return c.json({ error: "Only ACP accounts support sign-in" }, 400);
    }
    const parsed = terminalAuthSchema.safeParse(
      await c.req.json().catch(() => null),
    );
    if (!parsed.success) {
      return c.json({ error: "Invalid sign-in request" }, 400);
    }
    if (acpPool.hasActiveTerminalAuth(account.id)) {
      return c.json(
        { error: "A sign-in terminal is already running for this account." },
        409,
      );
    }
    try {
      const started = await acpPool.startTerminalAuth(
        account,
        parsed.data.methodId,
        parsed.data.cols,
        parsed.data.rows,
      );
      return c.json(
        {
          sessionId: started.sessionId,
          method: started.method,
          cols: started.cols,
          rows: started.rows,
          commandPreview: started.commandPreview,
        },
        201,
      );
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : String(err) },
        400,
      );
    }
  });

  app.get("/api/accounts/:id/auth/terminal/:sessionId/stream", async (c) => {
    const account = store.getAccount(c.req.param("id"));
    if (!account) return c.json({ error: "Account not found" }, 404);
    const sessionId = c.req.param("sessionId");
    if (!acpPool.terminalAuthOwns(account.id, sessionId)) {
      return c.json({ error: "Sign-in terminal not found" }, 404);
    }
    return streamSSE(c, async (stream) => {
      let aborted = false;
      let wake: (() => void) | null = null;
      const queue: TerminalAuthEvent[] = [];
      const attached = acpPool.snapshotAndSubscribeTerminalAuth(
        sessionId,
        (event) => {
          queue.push(event);
          wake?.();
        },
      );
      if (!attached) return;
      const { snapshot, unsubscribe } = attached;
      stream.onAbort(() => {
        aborted = true;
        unsubscribe();
        wake?.();
      });
      const keepalive = setInterval(() => {
        if (aborted) return;
        void stream
          .writeSSE({ data: JSON.stringify({ type: "ping" }) })
          .catch(() => {});
      }, 5000);
      try {
        await stream.writeSSE({
          data: JSON.stringify({
            type: "snapshot",
            data: snapshot.data,
            cols: snapshot.cols,
            rows: snapshot.rows,
          }),
        });
        if (snapshot.exit) {
          await stream.writeSSE({
            data: JSON.stringify({
              type: "exit",
              code: snapshot.exit.code,
              signal: snapshot.exit.signal,
            }),
          });
          return;
        }
        while (!aborted) {
          while (queue.length && !aborted) {
            const event = queue.shift();
            if (!event) break;
            await stream.writeSSE({ data: JSON.stringify(event) });
            if (event.type === "exit") return;
          }
          if (aborted) break;
          await new Promise<void>((resolve) => {
            wake = resolve;
          });
          wake = null;
        }
      } catch {
        // client disconnected
      } finally {
        clearInterval(keepalive);
        unsubscribe();
      }
    });
  });

  app.post(
    "/api/accounts/:id/auth/terminal/:sessionId/input",
    async (c) => {
      const account = store.getAccount(c.req.param("id"));
      if (!account) return c.json({ error: "Account not found" }, 404);
      if (account.kind !== "acp") {
        return c.json({ error: "Only ACP accounts support sign-in" }, 400);
      }
      const sessionId = c.req.param("sessionId");
      if (!acpPool.terminalAuthOwns(account.id, sessionId)) {
        return c.json({ error: "Sign-in terminal not found" }, 404);
      }
      const parsed = terminalInputSchema.safeParse(
        await c.req.json().catch(() => null),
      );
      if (!parsed.success) {
        return c.json({ error: "Invalid terminal input" }, 400);
      }
      const ok = acpPool.writeTerminalAuth(sessionId, parsed.data.data);
      if (!ok) {
        return c.json(
          { error: "The sign-in terminal is no longer running." },
          409,
        );
      }
      return c.json({ ok: true });
    },
  );

  app.post(
    "/api/accounts/:id/auth/terminal/:sessionId/resize",
    async (c) => {
      const account = store.getAccount(c.req.param("id"));
      if (!account) return c.json({ error: "Account not found" }, 404);
      if (account.kind !== "acp") {
        return c.json({ error: "Only ACP accounts support sign-in" }, 400);
      }
      const sessionId = c.req.param("sessionId");
      if (!acpPool.terminalAuthOwns(account.id, sessionId)) {
        return c.json({ error: "Sign-in terminal not found" }, 404);
      }
      const parsed = terminalResizeSchema.safeParse(
        await c.req.json().catch(() => null),
      );
      if (!parsed.success) {
        return c.json({ error: "Invalid terminal size" }, 400);
      }
      acpPool.resizeTerminalAuth(sessionId, parsed.data.cols, parsed.data.rows);
      return c.json({ ok: true });
    },
  );

  app.delete("/api/accounts/:id/auth/terminal/:sessionId", async (c) => {
    const account = store.getAccount(c.req.param("id"));
    if (!account) return c.json({ error: "Account not found" }, 404);
    if (account.kind !== "acp") {
      return c.json({ error: "Only ACP accounts support sign-in" }, 400);
    }
    const sessionId = c.req.param("sessionId");
    if (acpPool.terminalAuthOwns(account.id, sessionId)) {
      acpPool.stopTerminalAuth(sessionId);
    }
    return c.json({ ok: true });
  });

  app.post("/api/accounts/:id/auth/agent", async (c) => {
    const account = store.getAccount(c.req.param("id"));
    if (!account) return c.json({ error: "Account not found" }, 404);
    if (account.kind !== "acp") {
      return c.json({ error: "Only ACP accounts support sign-in" }, 400);
    }
    const parsed = agentAuthSchema.safeParse(
      await c.req.json().catch(() => null),
    );
    if (!parsed.success) {
      return c.json({ error: "Invalid sign-in request" }, 400);
    }
    if (activeAgentAuths.has(account.id)) {
      return c.json(
        { error: "A sign-in is already in progress for this account." },
        409,
      );
    }
    const flow: AgentAuthFlow = {
      abort: new AbortController(),
      pending: new Map(),
    };
    activeAgentAuths.set(account.id, flow);
    const { methodId, apiKey } = parsed.data;
    return streamSSE(c, async (stream) => {
      let aborted = false;
      const send = async (payload: unknown) => {
        if (aborted) return;
        try {
          await stream.writeSSE({ data: JSON.stringify(payload) });
        } catch {
          aborted = true;
        }
      };
      stream.onAbort(() => {
        aborted = true;
        flow.abort.abort();
        for (const resolve of flow.pending.values()) resolve("cancel");
        flow.pending.clear();
      });
      const keepalive = setInterval(() => {
        if (aborted) return;
        void stream
          .writeSSE({ data: JSON.stringify({ type: "ping" }) })
          .catch(() => {});
      }, 5000);
      try {
        await send({ type: "starting", methodId });
        const result = await acpPool.runAgentAuth({
          account,
          methodId,
          apiKey,
          signal: flow.abort.signal,
          onElicitation: async (request) => {
            if (aborted) return "cancel";
            await send({ type: "elicitation", ...request });
            if (aborted) return "cancel";
            return await new Promise<AcpElicitationAnswer>((resolve) => {
              const onAbort = () => {
                flow.pending.delete(request.elicitationId);
                resolve("cancel");
              };
              const entry = (action: AcpElicitationAnswer) => {
                flow.abort.signal.removeEventListener("abort", onAbort);
                flow.pending.delete(request.elicitationId);
                resolve(action);
              };
              flow.pending.set(request.elicitationId, entry);
              flow.abort.signal.addEventListener("abort", onAbort, {
                once: true,
              });
            });
          },
          onElicitationComplete: (elicitationId) => {
            const entry = flow.pending.get(elicitationId);
            if (entry) entry("cancel");
            void send({ type: "elicitation_complete", elicitationId });
          },
        });
        if (!aborted) await send({ type: "done", auth: result });
      } catch (err) {
        if (!aborted) {
          await send({
            type: "error",
            message: err instanceof Error ? err.message : String(err),
          });
        }
      } finally {
        clearInterval(keepalive);
        for (const resolve of flow.pending.values()) resolve("cancel");
        flow.pending.clear();
        if (activeAgentAuths.get(account.id) === flow) {
          activeAgentAuths.delete(account.id);
        }
      }
    });
  });

  app.post(
    "/api/accounts/:id/auth/elicitations/:elicitationId",
    async (c) => {
      const account = store.getAccount(c.req.param("id"));
      if (!account) return c.json({ error: "Account not found" }, 404);
      if (account.kind !== "acp") {
        return c.json({ error: "Only ACP accounts support sign-in" }, 400);
      }
      const parsed = elicitationResponseSchema.safeParse(
        await c.req.json().catch(() => null),
      );
      if (!parsed.success) {
        return c.json({ error: "Invalid elicitation response" }, 400);
      }
      const flow = activeAgentAuths.get(account.id);
      const entry = flow?.pending.get(c.req.param("elicitationId"));
      if (!flow || !entry) {
        return c.json(
          { error: "This sign-in prompt is no longer waiting for a response." },
          404,
        );
      }
      entry(parsed.data.action);
      return c.json({ ok: true });
    },
  );

  app.post("/api/accounts/:id/auth/logout", async (c) => {
    const account = store.getAccount(c.req.param("id"));
    if (!account) return c.json({ error: "Account not found" }, 404);
    if (account.kind !== "acp") {
      return c.json({ error: "Only ACP accounts support sign-out" }, 400);
    }
    try {
      return c.json(await acpPool.logout(account));
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : String(err) },
        400,
      );
    }
  });

  app.post("/api/providers/models", async (c) => {
    const raw = await c.req.json().catch(() => null);
    const parsed = detectModelsSchema.safeParse(raw);
    if (!parsed.success) {
      return c.json({ error: "Invalid model detection request" }, 400);
    }
    try {
      const models = await listModels(parsed.data);
      return c.json({ models });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return c.json({ error: message }, 400);
    }
  });

  app.patch("/api/accounts/:id", async (c) => {
    const id = c.req.param("id");
    const account = store.getAccount(id);
    if (!account) return c.json({ error: "Account not found" }, 404);
    const raw = await c.req.json().catch(() => null);
    const parsed = updateAccountSchema.safeParse(raw);
    if (!parsed.success) {
      return c.json({ error: "Invalid account update" }, 400);
    }
    if (parsed.data.model && account.kind !== "api") {
      return c.json({ error: "Only API accounts have a model" }, 400);
    }
    const nextConfig = parsed.data.model
      ? { ...account.config, model: parsed.data.model }
      : account.config;
    const updated = store.updateAccount(id, {
      label: parsed.data.label,
      config: nextConfig,
    });
    return c.json(serializeAccount(updated ?? account, vault, acpPaths));
  });

  app.get("/api/accounts/:id/models", async (c) => {
    const id = c.req.param("id");
    const account = store.getAccount(id);
    if (!account) return c.json({ error: "Account not found" }, 404);
    if (account.kind !== "api") {
      return c.json({ error: "Only API accounts support model detection" }, 400);
    }
    if (!vault) {
      return c.json(
        { error: "Vault is locked. Restart with HARLAN_VAULT_PASSPHRASE." },
        409,
      );
    }
    const apiKey = vault.get(id);
    if (!apiKey) {
      return c.json({ error: "No API key stored for this account" }, 409);
    }
    const config = account.config as unknown as ApiAccountConfig;
    try {
      const models = await listModels({
        provider: config.provider,
        apiKey,
        baseUrl: config.baseUrl,
      });
      return c.json({ models });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return c.json({ error: message }, 400);
    }
  });

  app.delete("/api/accounts/:id", async (c) => {
    const id = c.req.param("id");
    const account = store.getAccount(id);
    if (!account) return c.json({ error: "Account not found" }, 404);
    await attachments.removeForAccount(id);
    await acpPool.closeAccount(id);
    store.deleteAccount(id);
    if (vault) await vault.delete(id);
    return c.json({ ok: true });
  });

  app.get("/api/threads", (c) => {
    const accountId = c.req.query("accountId");
    return c.json(store.listThreads(accountId || undefined));
  });

  app.post("/api/threads", async (c) => {
    const raw = await c.req.json().catch(() => null);
    const parsed = threadSchema.safeParse(raw);
    if (!parsed.success) {
      return c.json({ error: "Invalid thread" }, 400);
    }
    const account = store.getAccount(parsed.data.accountId);
    if (!account) return c.json({ error: "Account not found" }, 404);
    const thread = store.createThread(
      account.id,
      parsed.data.title ?? "New chat",
    );
    return c.json(thread, 201);
  });

  app.get("/api/threads/:id", (c) => {
    const thread = store.getThread(c.req.param("id"));
    if (!thread) return c.json({ error: "Thread not found" }, 404);
    return c.json({
      thread,
      messages: store.listMessages(thread.id),
    });
  });

  app.get("/api/threads/:id/model", async (c) => {
    const thread = store.getThread(c.req.param("id"));
    if (!thread) return c.json({ error: "Thread not found" }, 404);
    const account = store.getAccount(thread.accountId);
    if (!account) return c.json({ error: "Account not found" }, 404);
    if (account.kind !== "acp") return c.json({ model: null });
    try {
      const model = await acpPool.getThreadModel(
        account,
        thread.id,
        (sessionId) => store.setAcpSessionId(thread.id, sessionId),
      );
      return c.json({ model });
    } catch (err) {
      return c.json({
        model: null,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });

  app.post("/api/threads/:id/model", async (c) => {
    const thread = store.getThread(c.req.param("id"));
    if (!thread) return c.json({ error: "Thread not found" }, 404);
    const account = store.getAccount(thread.accountId);
    if (!account) return c.json({ error: "Account not found" }, 404);
    if (account.kind !== "acp") {
      return c.json({ error: "Only ACP chats use session models" }, 400);
    }
    const parsed = threadModelSchema.safeParse(
      await c.req.json().catch(() => null),
    );
    if (!parsed.success) return c.json({ error: "Invalid model" }, 400);
    if (activeThreads.has(thread.id)) {
      return c.json(
        {
          error:
            "Wait for the current response to finish before changing models.",
        },
        409,
      );
    }
    try {
      const model = await acpPool.setThreadModel(
        account,
        thread.id,
        parsed.data.value,
        (sessionId) => store.setAcpSessionId(thread.id, sessionId),
      );
      return c.json({ model });
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : String(err) },
        400,
      );
    }
  });

  const threadMetricsHandler =
    (refresh: boolean) =>
    async (c: {
      req: { param: (name: string) => string };
      json: (data: unknown, status?: number) => Response;
    }) => {
      const thread = store.getThread(c.req.param("id"));
      if (!thread) return c.json({ error: "Thread not found" }, 404);
      const account = store.getAccount(thread.accountId);
      if (!account) return c.json({ error: "Account not found" }, 404);
      if (account.kind !== "acp") {
        return c.json({
          metrics: {
            usage: null,
            quota: null,
            quotaSupported: false,
            quotaError: null,
          },
        });
      }
      try {
        const metrics = await acpPool.getThreadMetrics(
          account,
          thread.id,
          (sessionId) => store.setAcpSessionId(thread.id, sessionId),
          { refresh },
        );
        return c.json({ metrics });
      } catch (err) {
        return c.json({
          metrics: null,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    };

  app.get("/api/threads/:id/metrics", threadMetricsHandler(false));
  app.post("/api/threads/:id/metrics/refresh", threadMetricsHandler(true));

  app.delete("/api/threads/:id", async (c) => {
    const id = c.req.param("id");
    const thread = store.getThread(id);
    if (!thread) return c.json({ error: "Thread not found" }, 404);
    await attachments.removeForThread(id);
    await acpPool.closeThread(id);
    store.deleteThread(id);
    return c.json({ ok: true });
  });

  app.post("/api/threads/:id/switch-account", async (c) => {
    const thread = store.getThread(c.req.param("id"));
    if (!thread) return c.json({ error: "Thread not found" }, 404);
    const raw = await c.req.json().catch(() => null);
    const parsed = switchAccountSchema.safeParse(raw);
    if (!parsed.success) return c.json({ error: "Invalid account" }, 400);
    const targetAccountId = parsed.data.accountId;
    if (targetAccountId === thread.accountId) {
      return c.json({ error: "This chat is already using that account." }, 400);
    }
    const fromAccount = store.getAccount(thread.accountId);
    if (!fromAccount) return c.json({ error: "Current account not found" }, 404);
    const toAccount = store.getAccount(targetAccountId);
    if (!toAccount) return c.json({ error: "Target account not found" }, 404);
    if (activeThreads.has(thread.id)) {
      return c.json(
        {
          error:
            "Wait for the current response to finish before switching accounts.",
        },
        409,
      );
    }

    activeThreads.add(thread.id);
    try {
      const messages = store.listMessages(thread.id);
      const transcript = buildCompactionTranscript(messages);
      let summary = "";
      if (transcript) {
        try {
          if (fromAccount.kind === "api") {
            if (!vault) {
              throw new Error(
                "Vault is locked. Unlock it to compact with an API account.",
              );
            }
            const apiKey = vault.get(fromAccount.id);
            if (!apiKey) {
              throw new Error(
                `No API key stored for account "${fromAccount.label}"`,
              );
            }
            summary = await runApiCompaction({
              config: fromAccount.config as unknown as ApiAccountConfig,
              apiKey,
              prompt: buildCompactionPrompt(transcript),
              sessionId: thread.id,
            });
          } else {
            let text = "";
            await acpPool.sendTurn({
              account: fromAccount,
              threadId: thread.id,
              text: buildCompactionPrompt(transcript),
              emit: (event) => {
                if (event.type === "text.delta") text += event.text;
              },
            });
            summary = text.trim();
          }
        } catch (err) {
          if (fromAccount.kind === "acp") {
            await acpPool.closeThread(thread.id);
          }
          const message = err instanceof Error ? err.message : String(err);
          return c.json({ error: `Compaction failed: ${message}` }, 502);
        }
        if (!summary) {
          if (fromAccount.kind === "acp") {
            await acpPool.closeThread(thread.id);
          }
          return c.json(
            {
              error:
                "Compaction failed: the current account returned an empty summary.",
            },
            502,
          );
        }
        await acpPool.closeThread(thread.id);
        store.addMessage(thread.id, "assistant", [
          {
            type: "compaction",
            text: summary,
            fromAccountId: fromAccount.id,
            fromLabel: fromAccount.label,
            toAccountId: toAccount.id,
            toLabel: toAccount.label,
          },
        ]);
      } else {
        await acpPool.closeThread(thread.id);
      }

      const updated = store.setThreadAccount(thread.id, toAccount.id);
      return c.json({
        thread:
          updated ?? { ...thread, accountId: toAccount.id, acpSessionId: null },
        messages: store.listMessages(thread.id),
        summary,
      });
    } finally {
      activeThreads.delete(thread.id);
    }
  });

  app.post("/api/threads/:id/attachments", async (c) => {
    const thread = store.getThread(c.req.param("id"));
    if (!thread) return c.json({ error: "Thread not found" }, 404);
    const pending = store
      .listAttachmentsForThread(thread.id)
      .filter((attachment) => attachment.messageId === null);
    if (pending.length >= MAX_ATTACHMENTS_PER_MESSAGE) {
      return c.json(
        {
          error: `You can attach up to ${MAX_ATTACHMENTS_PER_MESSAGE} files per message.`,
        },
        400,
      );
    }
    let form: FormData;
    try {
      form = await c.req.raw.formData();
    } catch {
      return c.json({ error: "Invalid file upload" }, 400);
    }
    const file = form.get("file");
    if (!(file instanceof File)) {
      return c.json({ error: "Choose a file to attach." }, 400);
    }
    if (file.size > MAX_ATTACHMENT_BYTES) {
      return c.json(
        {
          error: `File is too large. The maximum attachment size is ${Math.round(MAX_ATTACHMENT_BYTES / (1024 * 1024))} MB.`,
        },
        400,
      );
    }
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const attachment = await attachments.saveBytes({
        threadId: thread.id,
        name: file.name,
        mimeType: file.type,
        data: bytes,
      });
      return c.json(
        {
          attachment: {
            ...attachment,
            kind: attachmentKind(attachment.mimeType),
          },
        },
        201,
      );
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : String(err) },
        400,
      );
    }
  });

  app.get("/api/attachments/:id", async (c) => {
    const attachment = store.getAttachment(c.req.param("id"));
    if (!attachment) return c.json({ error: "Attachment not found" }, 404);
    const bytes = await attachments.readBytes(attachment.id);
    if (!bytes) return c.json({ error: "Attachment file not found" }, 404);
    const download = c.req.query("download") === "1";
    const disposition = download ? "attachment" : "inline";
    const encoded = encodeURIComponent(attachment.name);
    const body = bytes.buffer.slice(
      bytes.byteOffset,
      bytes.byteOffset + bytes.byteLength,
    ) as ArrayBuffer;
    return new Response(body, {
      headers: {
        "content-type": attachment.mimeType || "application/octet-stream",
        "content-length": String(bytes.byteLength),
        "content-disposition": `${disposition}; filename*=UTF-8''${encoded}`,
        "cache-control": "private, max-age=31536000, immutable",
        "x-content-type-options": "nosniff",
        "content-security-policy":
          "default-src 'none'; style-src 'unsafe-inline'; sandbox",
      },
    });
  });

  app.delete("/api/attachments/:id", async (c) => {
    const attachment = store.getAttachment(c.req.param("id"));
    if (!attachment) return c.json({ error: "Attachment not found" }, 404);
    if (attachment.messageId) {
      return c.json(
        { error: "Attached files can't be removed from a sent message." },
        409,
      );
    }
    store.deleteAttachment(attachment.id);
    await attachments.removeFile(attachment.id);
    return c.json({ ok: true });
  });

  app.post("/api/threads/:id/messages", async (c) => {
    const thread = store.getThread(c.req.param("id"));
    if (!thread) return c.json({ error: "Thread not found" }, 404);
    const account = store.getAccount(thread.accountId);
    if (!account) return c.json({ error: "Account not found" }, 404);

    const raw = await c.req.json().catch(() => null);
    const parsed = messageSchema.safeParse(raw);
    if (!parsed.success) {
      return c.json({ error: "Invalid message" }, 400);
    }
    const text = parsed.data.text?.trim() ?? "";
    const requestedIds = [...new Set(parsed.data.attachmentIds ?? [])];
    if (!text && requestedIds.length === 0) {
      return c.json({ error: "Message cannot be empty" }, 400);
    }
    if (activeThreads.has(thread.id)) {
      return c.json(
        { error: "A response is already in progress for this chat." },
        409,
      );
    }
    const userAttachments: Attachment[] = [];
    for (const id of requestedIds) {
      const attachment = store.getAttachment(id);
      if (!attachment || attachment.threadId !== thread.id) {
        return c.json(
          { error: "One or more attachments are missing." },
          400,
        );
      }
      if (attachment.messageId) {
        return c.json(
          { error: "One or more attachments were already sent." },
          400,
        );
      }
      userAttachments.push(attachment);
    }

    const compaction = latestCompaction(store.listMessages(thread.id));
    if (thread.title === "New chat") {
      const titleSource =
        text || userAttachments.map((attachment) => attachment.name).join(", ");
      store.setThreadTitle(thread.id, (titleSource || "Attachment").slice(0, 48));
    }
    const userParts: MessagePart[] = [
      ...userAttachments.map(attachmentPart),
      ...(text ? [{ type: "text" as const, text }] : []),
    ];
    const userMessage = store.addMessage(thread.id, "user", userParts);
    if (userAttachments.length > 0) {
      store.linkAttachmentsToMessage(
        userAttachments.map((attachment) => attachment.id),
        userMessage.id,
      );
    }
    store.touchThread(thread.id);

    const history = buildApiHistory(store.listMessages(thread.id));
    const promptAttachments: AcpPromptAttachment[] = [];
    if (account.kind === "acp" && userAttachments.length > 0) {
      for (const attachment of userAttachments) {
        const data = await attachments.readBytes(attachment.id);
        if (!data) continue;
        promptAttachments.push({
          id: attachment.id,
          name: attachment.name,
          mimeType: attachment.mimeType,
          size: attachment.size,
          data,
          path: attachments.pathFor(attachment.id) ?? undefined,
        });
      }
    }
    const accumulator = createAccumulator();
    activeThreads.add(thread.id);

    return streamSSE(c, async (stream) => {
      try {
        let aborted = false;
        const abortController = new AbortController();
        stream.onAbort(() => {
          aborted = true;
          abortController.abort();
        });

        const emit = async (event: AgentEvent) => {
          const normalized = await normalizeAgentEvent(
            event,
            attachments,
            thread.id,
          );
          for (const out of normalized) {
            accumulator.handle(out);
            if (aborted) continue;
            try {
              await stream.writeSSE({ data: JSON.stringify(out) });
            } catch {
              aborted = true;
              abortController.abort();
            }
          }
        };

        try {
          if (account.kind === "api") {
            if (!vault) throw new Error("Vault is locked");
            const apiKey = vault.get(account.id);
            if (!apiKey) {
              throw new Error(
                `No API key stored for account "${account.label}"`,
              );
            }
            await runApiTurn({
              config: account.config as unknown as ApiAccountConfig,
              apiKey,
              history,
              emit,
              sessionId: thread.id,
              signal: abortController.signal,
              loadAttachment: (attachment) =>
                attachments.readBytes(attachment.id),
            });
          } else {
            await acpPool.sendTurn({
              account,
              threadId: thread.id,
              text,
              attachments: promptAttachments,
              context: compaction?.part.text,
              emit,
              onSession: (sessionId) =>
                store.setAcpSessionId(thread.id, sessionId),
              signal: abortController.signal,
            });
          }
        } catch (err) {
          if (!aborted) {
            const message = err instanceof Error ? err.message : String(err);
            await emit({ type: "error", message });
          }
        }

        if (aborted) accumulator.parts.push({ type: "stopped" });
        const parts: MessagePart[] = accumulator.parts.length
          ? accumulator.parts
          : [{ type: "error", message: "No response" }];
        const assistantMessage = store.addMessage(
          thread.id,
          "assistant",
          parts,
        );
        const returnedAttachmentIds = collectAttachmentIds(parts);
        if (returnedAttachmentIds.length > 0) {
          store.linkAttachmentsToMessage(
            returnedAttachmentIds,
            assistantMessage.id,
          );
        }
        store.touchThread(thread.id);
      } finally {
        activeThreads.delete(thread.id);
      }
    });
  });

  app.notFound((c) => {
    if (c.req.path.startsWith("/api/")) {
      return c.json({ error: "Not found" }, 404);
    }
    return c.text("Not found", 404);
  });

  return app;
}
