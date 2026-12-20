import type { AttachmentPart, LinkPart } from "../db";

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

export type AcpMetricsState = {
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
      content?: unknown;
    }
  | {
      type: "tool_update";
      toolCallId: string;
      status?: string;
      output?: unknown;
      content?: unknown;
    }
  | {
      type: "tool_result";
      toolCallId: string;
      name: string;
      input?: unknown;
      output: unknown;
      content?: unknown;
    }
  | { type: "media"; data: string; mimeType: string; name?: string }
  | { type: "attachment"; attachment: AttachmentPart }
  | { type: "link"; link: LinkPart }
  | {
      type: "permission";
      toolCallId?: string;
      title: string;
      decision: "allow" | "deny";
    }
  | { type: "usage"; usage: AcpUsageState }
  | { type: "quota"; quota: AcpQuotaSnapshot }
  | { type: "model"; model: AcpModelState | null }
  | { type: "done"; stopReason?: string; usage?: unknown }
  | { type: "error"; message: string };

export type EventSink = (event: AgentEvent) => void | Promise<void>;

export type ChatHistoryAttachment = {
  id: string;
  name: string;
  mimeType: string;
  size: number;
};

export type ChatHistoryItem = {
  role: "user" | "assistant";
  text: string;
  attachments?: ChatHistoryAttachment[];
};
