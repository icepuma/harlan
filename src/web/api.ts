export type AccountKind = "acp" | "api";

export type ApiProvider = "anthropic" | "openai" | "opencode" | "opencode-go";

export type AcpSetup = {
  presetLabel: string;
  profileDir: string;
  cwd: string;
  defaultCwd: string;
  loginCommand: string | null;
  loginHint: string | null;
  envKeys: string[];
};

export type AcpAuthAccount = {
  label: string;
  description?: string | null;
  active?: boolean;
};

export type AcpAuthMethod = {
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
  accounts?: AcpAuthAccount[];
  methods?: AcpAuthMethod[];
  agent?: { name: string; title?: string | null; version: string } | null;
  canLogout?: boolean;
  error?: string;
};

export type TerminalAuthEvent =
  | { type: "snapshot"; data: string; cols: number; rows: number }
  | { type: "data"; data: string }
  | { type: "exit"; code: number | null; signal: string | null }
  | { type: "ping" };

export type AgentAuthEvent =
  | { type: "starting"; methodId: string }
  | {
      type: "elicitation";
      elicitationId: string;
      url: string;
      message: string;
    }
  | { type: "elicitation_complete"; elicitationId: string }
  | { type: "done"; auth: AcpAuthResult }
  | { type: "error"; message: string }
  | { type: "ping" };

export type Account = {
  id: string;
  kind: AccountKind;
  provider: string | null;
  label: string;
  config: Record<string, unknown>;
  createdAt: number;
  hasKey: boolean;
  setup?: AcpSetup;
};

export type Thread = {
  id: string;
  accountId: string;
  title: string;
  acpSessionId: string | null;
  createdAt: number;
  updatedAt: number;
};

export type AttachmentKind = "image" | "audio" | "video" | "file";

export type AttachmentPart = {
  type: "attachment";
  attachmentId: string;
  name: string;
  mimeType: string;
  size: number;
  kind: AttachmentKind;
};

export type LinkPart = {
  type: "link";
  uri: string;
  name: string;
  mimeType?: string | null;
  description?: string | null;
  size?: number | null;
};

export type ToolContentPart =
  | { type: "text"; text: string }
  | AttachmentPart
  | LinkPart
  | { type: "diff"; path: string; oldText?: string | null; newText: string }
  | { type: "terminal"; terminalId: string }
  | { type: "session"; sessionId: string };

export type MessagePart =
  | { type: "text"; text: string }
  | { type: "thought"; text: string }
  | AttachmentPart
  | LinkPart
  | {
      type: "tool_call";
      toolCallId: string;
      title: string;
      name?: string;
      kind?: string;
      status?: string;
      input?: unknown;
      output?: unknown;
      content?: ToolContentPart[];
    }
  | { type: "error"; message: string }
  | { type: "stopped" }
  | {
      type: "compaction";
      text: string;
      fromAccountId?: string;
      fromLabel?: string;
      toAccountId?: string;
      toLabel?: string;
    };

export type AttachmentInfo = {
  id: string;
  threadId: string;
  messageId: string | null;
  name: string;
  mimeType: string;
  size: number;
  createdAt: number;
  kind: AttachmentKind;
};

export type Message = {
  id: string;
  threadId: string;
  role: "user" | "assistant";
  parts: MessagePart[];
  createdAt: number;
};

export type ThreadDetail = {
  thread: Thread;
  messages: Message[];
};

export type AcpCost = {
  amount: number;
  currency: string;
};

export type AcpTokenCount = {
  totalTokens?: number;
  inputTokens?: number;
  cachedInputTokens?: number;
  cachedWriteTokens?: number;
  outputTokens?: number;
  reasoningOutputTokens?: number;
};

export type AcpModelTokenUsage = {
  model: string;
  tokens: AcpTokenCount;
};

export type AcpUsageState = {
  used?: number;
  size?: number;
  cost?: AcpCost | null;
  model?: string | null;
  tokens?: AcpTokenCount | null;
  modelUsage?: AcpModelTokenUsage[] | null;
  updatedAt: number;
};

export type AcpQuotaMeter = {
  meterId: string;
  label?: string | null;
  usedPercent?: number | null;
  used?: number | null;
  limit?: number | null;
  remaining?: number | null;
  unit?: string | null;
  window?: string | null;
  resetsAt?: string | null;
  status?: string | null;
};

export type AcpQuotaPool = {
  poolId: string;
  label?: string | null;
  description?: string | null;
  url?: string | null;
  state?: string | null;
  meters: AcpQuotaMeter[];
};

export type AcpQuotaSnapshot = {
  pools: AcpQuotaPool[];
  updatedAt: number;
};

export type ThreadMetrics = {
  usage: AcpUsageState | null;
  quota: AcpQuotaSnapshot | null;
  quotaSupported: boolean;
  quotaError?: string | null;
};

export type AgentEvent =
  | { type: "text.delta"; text: string }
  | { type: "thought.delta"; text: string }
  | {
      type: "tool_call";
      toolCallId: string;
      title: string;
      name?: string;
      kind?: string;
      status?: string;
      input?: unknown;
      content?: ToolContentPart[];
    }
  | {
      type: "tool_update";
      toolCallId: string;
      status?: string;
      output?: unknown;
      content?: ToolContentPart[];
    }
  | {
      type: "tool_result";
      toolCallId: string;
      name: string;
      input?: unknown;
      output: unknown;
      content?: ToolContentPart[];
    }
  | {
      type: "permission";
      toolCallId?: string;
      title: string;
      decision: "allow" | "deny";
    }
  | { type: "usage"; usage: AcpUsageState }
  | { type: "quota"; quota: AcpQuotaSnapshot }
  | { type: "model"; model: AcpModelState | null }
  | { type: "attachment"; attachment: AttachmentPart }
  | { type: "link"; link: LinkPart }
  | { type: "done"; stopReason?: string; usage?: unknown }
  | { type: "error"; message: string };

export type Status = {
  vaultUnlocked: boolean;
  vaultExists: boolean;
};

export type ModelInfo = {
  id: string;
  label?: string;
  description?: string | null;
};

export type AcpModelOption = {
  value: string;
  name: string;
  description?: string | null;
};

export type AcpModelState = {
  configId: string;
  name: string;
  currentValue: string;
  options: AcpModelOption[];
};

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  if (!res.ok) {
    let message = res.statusText;
    try {
      const data = (await res.json()) as { error?: string };
      if (data.error) message = data.error;
    } catch {
      // ignore
    }
    throw new Error(message || `Request failed (${res.status})`);
  }
  return (await res.json()) as T;
}

function jsonInit(method: string, body: unknown): RequestInit {
  return {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  };
}

export const api = {
  status: () => request<Status>("/api/status"),
  listAccounts: () => request<Account[]>("/api/accounts"),
  createAccount: (payload: unknown) =>
    request<Account>("/api/accounts", jsonInit("POST", payload)),
  deleteAccount: (id: string) =>
    request<{ ok: true }>(`/api/accounts/${id}`, { method: "DELETE" }),
  updateAccount: (id: string, patch: { model?: string; label?: string }) =>
    request<Account>(`/api/accounts/${id}`, jsonInit("PATCH", patch)),
  detectModels: (payload: {
    provider: ApiProvider;
    apiKey: string;
    baseUrl?: string;
  }) =>
    request<{ models: ModelInfo[] }>(
      "/api/providers/models",
      jsonInit("POST", payload),
    ),
  accountModels: (id: string) =>
    request<{ models: ModelInfo[] }>(`/api/accounts/${id}/models`),
  checkAcpAuth: (id: string) =>
    request<AcpAuthResult>(`/api/accounts/${id}/auth`),
  startTerminalAuth: (
    id: string,
    methodId: string,
    cols: number,
    rows: number,
    signal?: AbortSignal,
  ) =>
    request<{
      sessionId: string;
      method: AcpAuthMethod;
      cols: number;
      rows: number;
      commandPreview: string;
    }>(
      `/api/accounts/${id}/auth/terminal`,
      { ...jsonInit("POST", { methodId, cols, rows }), signal },
    ),
  sendTerminalInput: (id: string, sessionId: string, data: string) =>
    request<{ ok: true }>(
      `/api/accounts/${id}/auth/terminal/${sessionId}/input`,
      jsonInit("POST", { data }),
    ),
  resizeTerminalAuth: (id: string, sessionId: string, cols: number, rows: number) =>
    request<{ ok: true }>(
      `/api/accounts/${id}/auth/terminal/${sessionId}/resize`,
      jsonInit("POST", { cols, rows }),
    ),
  stopTerminalAuth: (id: string, sessionId: string) =>
    request<{ ok: true }>(
      `/api/accounts/${id}/auth/terminal/${sessionId}`,
      { method: "DELETE" },
    ),
  respondElicitation: (
    id: string,
    elicitationId: string,
    action: "accept" | "decline" | "cancel",
  ) =>
    request<{ ok: true }>(
      `/api/accounts/${id}/auth/elicitations/${encodeURIComponent(elicitationId)}`,
      jsonInit("POST", { action }),
    ),
  logoutAcpAuth: (id: string) =>
    request<AcpAuthResult>(`/api/accounts/${id}/auth/logout`, {
      method: "POST",
    }),
  listThreads: (accountId?: string) =>
    request<Thread[]>(
      accountId
        ? `/api/threads?accountId=${encodeURIComponent(accountId)}`
        : "/api/threads",
    ),
  createThread: (accountId: string) =>
    request<Thread>("/api/threads", jsonInit("POST", { accountId })),
  getThread: (id: string) => request<ThreadDetail>(`/api/threads/${id}`),
  uploadAttachment: async (threadId: string, file: File) => {
    const form = new FormData();
    form.append("file", file);
    const res = await fetch(`/api/threads/${threadId}/attachments`, {
      method: "POST",
      body: form,
    });
    await ensureOk(res);
    const data = (await res.json()) as { attachment: AttachmentInfo };
    return data.attachment;
  },
  deleteAttachment: (id: string) =>
    request<{ ok: true }>(`/api/attachments/${id}`, { method: "DELETE" }),
  getThreadModel: (id: string) =>
    request<{ model: AcpModelState | null; error?: string }>(
      `/api/threads/${id}/model`,
    ),
  setThreadModel: (id: string, value: string) =>
    request<{ model: AcpModelState }>(
      `/api/threads/${id}/model`,
      jsonInit("POST", { value }),
    ),
  getThreadMetrics: (id: string) =>
    request<{ metrics: ThreadMetrics | null; error?: string }>(
      `/api/threads/${id}/metrics`,
    ),
  refreshThreadMetrics: (id: string) =>
    request<{ metrics: ThreadMetrics | null; error?: string }>(
      `/api/threads/${id}/metrics/refresh`,
      { method: "POST" },
    ),
  deleteThread: (id: string) =>
    request<{ ok: true }>(`/api/threads/${id}`, { method: "DELETE" }),
  switchThreadAccount: (threadId: string, accountId: string) =>
    request<{ thread: Thread; messages: Message[]; summary: string }>(
      `/api/threads/${threadId}/switch-account`,
      jsonInit("POST", { accountId }),
    ),
};

async function readSse<T>(
  res: Response,
  onEvent: (event: T) => void,
): Promise<void> {
  if (!res.body) throw new Error("Streaming response has no body");

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  const flushEvent = (raw: string) => {
    const dataLines = raw
      .split("\n")
      .map((line) => line.replace(/\r$/, ""))
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trimStart());
    for (const data of dataLines) {
      if (!data) continue;
      try {
        onEvent(JSON.parse(data) as T);
      } catch {
        // ignore malformed frames
      }
    }
  };

  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let index: number;
    while ((index = buffer.indexOf("\n\n")) !== -1) {
      const raw = buffer.slice(0, index);
      buffer = buffer.slice(index + 2);
      flushEvent(raw);
    }
  }
  if (buffer.trim()) flushEvent(buffer);
}

async function ensureOk(res: Response): Promise<void> {
  if (res.ok) return;
  let message = res.statusText;
  try {
    const data = (await res.json()) as { error?: string };
    if (data.error) message = data.error;
  } catch {
    // ignore
  }
  throw new Error(message || `Request failed (${res.status})`);
}

export function attachmentUrl(id: string, download = false): string {
  return `/api/attachments/${encodeURIComponent(id)}${download ? "?download=1" : ""}`;
}

export async function streamMessage(
  threadId: string,
  payload: { text: string; attachmentIds?: string[] },
  onEvent: (event: AgentEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  const res = await fetch(`/api/threads/${threadId}/messages`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    signal,
  });
  await ensureOk(res);
  await readSse(res, onEvent);
}

export async function streamTerminalAuth(
  accountId: string,
  sessionId: string,
  onEvent: (event: TerminalAuthEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  const res = await fetch(
    `/api/accounts/${accountId}/auth/terminal/${sessionId}/stream`,
    { signal },
  );
  await ensureOk(res);
  await readSse(res, onEvent);
}

export async function streamAgentAuth(
  accountId: string,
  payload: { methodId: string; apiKey?: string },
  onEvent: (event: AgentAuthEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  const res = await fetch(`/api/accounts/${accountId}/auth/agent`, {
    ...jsonInit("POST", payload),
    signal,
  });
  await ensureOk(res);
  await readSse(res, onEvent);
}
