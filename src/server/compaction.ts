import type { ChatHistoryAttachment, ChatHistoryItem } from "./drivers/types";
import type { Message, MessagePart } from "./db";

export type CompactionPart = Extract<MessagePart, { type: "compaction" }>;

export function compactionPart(message: Message): CompactionPart | null {
  if (message.role !== "assistant" || message.parts.length !== 1) return null;
  const part = message.parts[0];
  return part && part.type === "compaction" ? part : null;
}

export function latestCompaction(
  messages: Message[],
): { part: CompactionPart; index: number } | null {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i];
    if (!message) continue;
    const part = compactionPart(message);
    if (part) return { part, index: i };
  }
  return null;
}

function describeMessage(message: Message): string | null {
  const lines: string[] = [];
  for (const part of message.parts) {
    switch (part.type) {
      case "text": {
        const text = part.text.trim();
        if (text) lines.push(text);
        break;
      }
      case "tool_call": {
        const name = part.name ?? part.kind ?? "tool";
        const title = part.title ? ` — ${part.title}` : "";
        const status = part.status ? ` (${part.status})` : "";
        lines.push(`[tool ${name}${title}${status}]`);
        break;
      }
      case "error":
        lines.push(`[error: ${part.message}]`);
        break;
      case "stopped":
        lines.push("[response stopped]");
        break;
      case "attachment":
        lines.push(
          `[attached ${part.kind}: ${part.name} (${part.mimeType})]`,
        );
        break;
      case "link":
        lines.push(`[link: ${part.name} — ${part.uri}]`);
        break;
      default:
        break;
    }
  }
  if (lines.length === 0) return null;
  const role = message.role === "user" ? "User" : "Assistant";
  return `${role}: ${lines.join("\n")}`;
}

export function buildCompactionTranscript(messages: Message[]): string {
  const latest = latestCompaction(messages);
  const parts: string[] = [];
  if (latest) {
    parts.push(`Previous handoff summary:\n${latest.part.text.trim()}`);
    const rest = messages
      .slice(latest.index + 1)
      .map(describeMessage)
      .filter((line): line is string => Boolean(line));
    if (rest.length > 0) parts.push(rest.join("\n\n"));
  } else {
    const all = messages
      .map(describeMessage)
      .filter((line): line is string => Boolean(line));
    if (all.length > 0) parts.push(all.join("\n\n"));
  }
  return parts.join("\n\n").trim();
}

export function buildCompactionPrompt(transcript: string): string {
  return [
    "You are compacting a conversation before handing it off to a different AI agent or model.",
    "Write a concise but complete handoff summary that preserves:",
    "- the user's goals, preferences, and constraints",
    "- decisions made and the current state of any work",
    "- important files, commands, tools, and results",
    "- open questions and the next step",
    "",
    "Do not continue or answer the conversation. Do not call tools. Return only the handoff summary as plain text.",
    "",
    "Conversation transcript:",
    transcript,
  ].join("\n");
}

export function buildApiHistory(messages: Message[]): ChatHistoryItem[] {
  const latest = latestCompaction(messages);
  const source = latest ? messages.slice(latest.index + 1) : messages;
  const items: ChatHistoryItem[] = [];
  if (latest) {
    items.push({
      role: "user",
      text: `Handoff summary from earlier in this conversation (compacted when switching accounts):\n\n${latest.part.text.trim()}`,
    });
  }
  for (const message of source) {
    let text = message.parts
      .filter(
        (part): part is Extract<MessagePart, { type: "text" }> =>
          part.type === "text",
      )
      .map((part) => part.text)
      .join("");
    const attachments: ChatHistoryAttachment[] = [];
    const notes: string[] = [];
    for (const part of message.parts) {
      if (part.type === "attachment") {
        if (message.role === "user") {
          attachments.push({
            id: part.attachmentId,
            name: part.name,
            mimeType: part.mimeType,
            size: part.size,
          });
        } else {
          notes.push(`[${part.kind}: ${part.name}]`);
        }
      } else if (part.type === "link") {
        notes.push(`[link: ${part.name} — ${part.uri}]`);
      }
    }
    if (notes.length > 0) {
      text = text.trim()
        ? `${text.trim()}\n\n${notes.join("\n")}`
        : notes.join("\n");
    }
    if (!text.trim() && attachments.length === 0) continue;
    items.push({
      role: message.role,
      text,
      attachments: attachments.length > 0 ? attachments : undefined,
    });
  }

  const merged: ChatHistoryItem[] = [];
  for (const item of items) {
    const last = merged[merged.length - 1];
    if (last && last.role === item.role) {
      last.text =
        last.text.trim() && item.text.trim()
          ? `${last.text}\n\n${item.text}`
          : last.text || item.text;
      if (item.attachments?.length) {
        last.attachments = [
          ...(last.attachments ?? []),
          ...item.attachments,
        ];
      }
    } else {
      merged.push({ ...item });
    }
  }
  return merged;
}

export function buildAcpPromptWithContext(
  summary: string,
  text: string,
): string {
  return [
    "This conversation was compacted when switching accounts. Use the handoff summary below as context for the user's new message.",
    "",
    "<handoff_summary>",
    summary.trim(),
    "</handoff_summary>",
    "",
    "User message:",
    text,
  ].join("\n");
}
