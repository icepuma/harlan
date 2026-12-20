import { expect, test } from "bun:test";
import {
  buildAcpPromptWithContext,
  buildApiHistory,
  buildCompactionPrompt,
  buildCompactionTranscript,
  latestCompaction,
} from "../src/server/compaction";
import type { Message } from "../src/server/db";

function message(
  id: string,
  role: "user" | "assistant",
  parts: Message["parts"],
): Message {
  return { id, threadId: "thread-1", role, parts, createdAt: Number(id) };
}

test("compaction transcript summarizes only the latest segment", () => {
  const messages: Message[] = [
    message("1", "user", [{ type: "text", text: "Old question" }]),
    message("2", "assistant", [{ type: "text", text: "Old answer" }]),
    message("3", "assistant", [
      {
        type: "compaction",
        text: "Summary one",
        fromLabel: "Claude Work",
        toLabel: "Codex Work",
      },
    ]),
    message("4", "user", [{ type: "text", text: "New question" }]),
    message("5", "assistant", [
      { type: "text", text: "New answer" },
      {
        type: "tool_call",
        toolCallId: "tool-1",
        title: "Run tests",
        name: "bash",
        status: "completed",
      },
    ]),
  ];

  const latest = latestCompaction(messages);
  expect(latest?.index).toBe(2);
  expect(latest?.part.text).toBe("Summary one");

  const transcript = buildCompactionTranscript(messages);
  expect(transcript).toContain("Previous handoff summary:\nSummary one");
  expect(transcript).toContain("User: New question");
  expect(transcript).toContain("Assistant: New answer");
  expect(transcript).toContain("[tool bash — Run tests (completed)]");
  expect(transcript).not.toContain("Old question");
  expect(transcript).not.toContain("Old answer");
});

test("compaction prompt asks for a handoff summary without tools", () => {
  const prompt = buildCompactionPrompt("User: hello");
  expect(prompt).toContain("handoff summary");
  expect(prompt).toContain("Do not call tools");
  expect(prompt).toContain("User: hello");
});

test("API history after compaction starts with the handoff summary", () => {
  const messages: Message[] = [
    message("1", "user", [{ type: "text", text: "Old question" }]),
    message("2", "assistant", [{ type: "text", text: "Old answer" }]),
    message("3", "assistant", [
      { type: "compaction", text: "Summary one" },
    ]),
    message("4", "user", [{ type: "text", text: "New question" }]),
    message("5", "assistant", [{ type: "text", text: "New answer" }]),
  ];

  const history = buildApiHistory(messages);
  expect(history.length).toBe(2);
  expect(history[0]?.role).toBe("user");
  expect(history[0]?.text).toContain("Summary one");
  expect(history[0]?.text).toContain("New question");
  expect(history[0]?.text).not.toContain("Old question");
  expect(history[1]).toEqual({ role: "assistant", text: "New answer" });
});

test("ACP prompt carries the handoff summary and user message", () => {
  const prompt = buildAcpPromptWithContext("Summary one", "Next step");
  expect(prompt).toContain("<handoff_summary>\nSummary one\n</handoff_summary>");
  expect(prompt).toContain("User message:\nNext step");
});
