import type * as acp from "@agentclientprotocol/sdk";
import type { EventSink } from "./types";

function resourceName(uri: string): string | undefined {
  try {
    const part = uri.split("/").filter(Boolean).pop();
    return part ? decodeURIComponent(part) : undefined;
  } catch {
    return undefined;
  }
}

async function emitContentBlock(
  content: acp.ContentBlock,
  emit: EventSink,
): Promise<void> {
  switch (content.type) {
    case "text": {
      if (content.text) await emit({ type: "text.delta", text: content.text });
      return;
    }
    case "image":
    case "audio": {
      await emit({
        type: "media",
        data: content.data,
        mimeType: content.mimeType,
        name:
          "uri" in content && content.uri
            ? resourceName(content.uri)
            : undefined,
      });
      return;
    }
    case "resource_link": {
      await emit({
        type: "link",
        link: {
          type: "link",
          uri: content.uri,
          name: content.name,
          mimeType: content.mimeType ?? null,
          description: content.description ?? null,
          size: content.size ?? null,
        },
      });
      return;
    }
    case "resource": {
      const resource = content.resource;
      if ("text" in resource) {
        const name = resourceName(resource.uri) ?? "resource";
        await emit({
          type: "text.delta",
          text: `\n\nFile: ${name}\n\n${resource.text}\n\n`,
        });
      } else {
        await emit({
          type: "media",
          data: resource.blob,
          mimeType: resource.mimeType ?? "application/octet-stream",
          name: resourceName(resource.uri),
        });
      }
      return;
    }
  }
}

/**
 * Maps an ACP session/update notification into Harlan's normalized events.
 */
export async function mapAcpUpdate(
  update: acp.SessionUpdate,
  emit: EventSink,
): Promise<void> {
  switch (update.sessionUpdate) {
    case "agent_message_chunk": {
      await emitContentBlock(update.content, emit);
      return;
    }
    case "agent_thought_chunk": {
      if (update.content.type === "text") {
        await emit({ type: "thought.delta", text: update.content.text });
      } else {
        await emitContentBlock(update.content, emit);
      }
      return;
    }
    case "tool_call": {
      await emit({
        type: "tool_call",
        toolCallId: update.toolCallId,
        title: update.title,
        name: update.name ?? undefined,
        kind: update.kind ?? undefined,
        status: update.status ?? undefined,
        input: update.rawInput ?? undefined,
        content: update.content ?? undefined,
      });
      return;
    }
    case "tool_call_update": {
      await emit({
        type: "tool_update",
        toolCallId: update.toolCallId,
        status: update.status ?? undefined,
        output: update.rawOutput ?? undefined,
        content: update.content ?? undefined,
      });
      return;
    }
    default:
      return;
  }
}
