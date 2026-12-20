import { createAnthropic } from "@ai-sdk/anthropic";
import { createOpenAI } from "@ai-sdk/openai";
import { createOpenCode } from "@opencode/ai-sdk-provider";
import {
  stepCountIs,
  streamText,
  tool,
  type FilePart,
  type ModelMessage,
  type TextPart,
} from "ai";
import { z } from "zod";
import type { ApiAccountConfig } from "../accounts";
import { isTextLikeMime, normalizeMimeType } from "../attachments";
import { webSearch, webSearchToolDescription } from "../tools/web-search";
import type {
  ChatHistoryAttachment,
  ChatHistoryItem,
  EventSink,
} from "./types";

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export const webSearchTool = tool({
  description: webSearchToolDescription,
  inputSchema: z.object({
    query: z.string().describe("The search query."),
    timeout: z
      .number()
      .int()
      .positive()
      .optional()
      .describe("Optional timeout in milliseconds."),
  }),
  execute: async ({ query, timeout }) => webSearch({ query, timeout }),
});

function resolveApiModel(
  config: ApiAccountConfig,
  apiKey: string,
  sessionId?: string,
) {
  if (config.provider === "anthropic") {
    return createAnthropic({ apiKey, baseURL: config.baseUrl })(config.model);
  }
  if (config.provider === "openai") {
    return createOpenAI({ apiKey, baseURL: config.baseUrl })(config.model);
  }
  if (config.provider === "opencode") {
    // OpenCode routes each model to its native API (Messages, Responses,
    // Chat Completions, or generateContent) automatically.
    return createOpenCode({
      apiKey,
      baseURL: config.baseUrl,
      sessionId,
    })(config.model);
  }
  // OpenCode Go models live under /inference/go and need a session id.
  return createOpenCode({
    apiKey,
    baseURL: config.baseUrl,
    sessionId,
  }).go(config.model);
}

export async function runApiCompaction(opts: {
  config: ApiAccountConfig;
  apiKey: string;
  prompt: string;
  sessionId?: string;
  signal?: AbortSignal;
}): Promise<string> {
  const { config, apiKey, prompt, sessionId, signal } = opts;
  const model = resolveApiModel(config, apiKey, sessionId);
  const result = streamText({
    model,
    messages: [{ role: "user", content: prompt }],
    abortSignal: signal,
  });
  let text = "";
  for await (const part of result.fullStream) {
    if (part.type === "text-delta") {
      if (part.text) text += part.text;
    } else if (part.type === "error") {
      throw part.error instanceof Error
        ? part.error
        : new Error(errorMessage(part.error));
    }
  }
  return text.trim();
}

async function buildApiMessages(
  history: ChatHistoryItem[],
  loadAttachment?: (
    attachment: ChatHistoryAttachment,
  ) => Promise<Uint8Array | null>,
): Promise<ModelMessage[]> {
  const messages: ModelMessage[] = [];
  for (const item of history) {
    if (item.role === "user") {
      const parts: Array<TextPart | FilePart> = [];
      for (const attachment of item.attachments ?? []) {
        const bytes = await loadAttachment?.(attachment);
        if (!bytes) continue;
        const mimeType = normalizeMimeType(
          attachment.mimeType,
          attachment.name,
        );
        if (isTextLikeMime(mimeType)) {
          parts.push({
            type: "text",
            text: `File: ${attachment.name}\n\n${new TextDecoder().decode(bytes)}`,
          });
        } else {
          parts.push({
            type: "file",
            mediaType: mimeType,
            filename: attachment.name,
            data: { type: "data", data: bytes },
          });
        }
      }
      if (item.text.trim()) parts.push({ type: "text", text: item.text });
      if (parts.length === 0) continue;
      const first = parts[0];
      if (parts.length === 1 && first?.type === "text") {
        messages.push({ role: "user", content: first.text });
      } else {
        messages.push({ role: "user", content: parts });
      }
    } else if (item.text.trim()) {
      messages.push({ role: "assistant", content: item.text });
    }
  }
  return messages;
}

function toolResultContent(output: unknown): unknown[] | undefined {
  if (!output || typeof output !== "object") return undefined;
  const record = output as { type?: unknown; value?: unknown };
  if (record.type !== "content" || !Array.isArray(record.value)) {
    return undefined;
  }
  const items: unknown[] = [];
  for (const raw of record.value) {
    if (!raw || typeof raw !== "object") continue;
    const item = raw as Record<string, unknown>;
    if (item.type === "text" && typeof item.text === "string") {
      items.push({ type: "text", text: item.text });
      continue;
    }
    if (item.type === "file") {
      const data = item.data as Record<string, unknown> | undefined;
      if (data && data.type === "data") {
        const value = data.data;
        let base64: string | null = null;
        if (typeof value === "string") base64 = value;
        else if (value instanceof Uint8Array) {
          base64 = Buffer.from(value).toString("base64");
        } else if (value instanceof ArrayBuffer) {
          base64 = Buffer.from(value).toString("base64");
        }
        if (base64) {
          items.push({
            type: "media",
            data: base64,
            mimeType:
              typeof item.mediaType === "string"
                ? item.mediaType
                : "application/octet-stream",
            name: typeof item.filename === "string" ? item.filename : undefined,
          });
        }
      } else if (data && data.type === "url" && typeof data.url === "string") {
        items.push({
          type: "link",
          uri: data.url,
          name:
            typeof item.filename === "string" ? item.filename : "file",
          mimeType:
            typeof item.mediaType === "string" ? item.mediaType : null,
        });
      } else if (
        data &&
        data.type === "text" &&
        typeof data.text === "string"
      ) {
        items.push({
          type: "text",
          text: `File: ${typeof item.filename === "string" ? item.filename : "file"}\n\n${data.text}`,
        });
      }
    }
  }
  return items.length > 0 ? items : undefined;
}

export async function runApiTurn(opts: {
  config: ApiAccountConfig;
  apiKey: string;
  history: ChatHistoryItem[];
  emit: EventSink;
  sessionId?: string;
  signal?: AbortSignal;
  loadAttachment?: (
    attachment: ChatHistoryAttachment,
  ) => Promise<Uint8Array | null>;
}): Promise<void> {
  const { config, apiKey, history, emit, sessionId, signal, loadAttachment } =
    opts;
  const model = resolveApiModel(config, apiKey, sessionId);
  const messages = await buildApiMessages(history, loadAttachment);

  const result = streamText({
    model,
    messages,
    tools: { web_search: webSearchTool },
    stopWhen: stepCountIs(6),
    abortSignal: signal,
  });

  for await (const part of result.fullStream) {
    switch (part.type) {
      case "text-delta": {
        if (part.text) await emit({ type: "text.delta", text: part.text });
        break;
      }
      case "reasoning-delta": {
        if (part.text) await emit({ type: "thought.delta", text: part.text });
        break;
      }
      case "file":
      case "reasoning-file": {
        await emit({
          type: "media",
          data: part.file.base64,
          mimeType: part.file.mediaType,
        });
        break;
      }
      case "source": {
        if (part.sourceType === "url" && part.url) {
          await emit({
            type: "link",
            link: {
              type: "link",
              uri: part.url,
              name: part.title || part.url,
              mimeType: "text/html",
              description: "Source",
            },
          });
        }
        break;
      }
      case "tool-call": {
        await emit({
          type: "tool_call",
          toolCallId: part.toolCallId,
          title: part.toolName,
          name: part.toolName,
          input: part.input,
        });
        break;
      }
      case "tool-result": {
        await emit({
          type: "tool_result",
          toolCallId: part.toolCallId,
          name: part.toolName,
          input: part.input,
          output: part.output,
          content: toolResultContent(part.output),
        });
        break;
      }
      case "tool-error": {
        await emit({
          type: "tool_result",
          toolCallId: part.toolCallId,
          name: part.toolName,
          input: part.input,
          output: `Error: ${errorMessage(part.error)}`,
        });
        break;
      }
      case "error": {
        throw part.error instanceof Error
          ? part.error
          : new Error(errorMessage(part.error));
      }
      default:
        break;
    }
  }

  let usage: unknown;
  try {
    usage = await result.usage;
  } catch {
    usage = undefined;
  }
  await emit({ type: "done", stopReason: "end_turn", usage });
}
