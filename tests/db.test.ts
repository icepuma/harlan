import { expect, test } from "bun:test";
import { Store } from "../src/server/db";

test("store persists accounts, threads, and messages", () => {
  const store = new Store(":memory:");
  const account = store.createAccount({
    kind: "api",
    provider: "anthropic",
    label: "Claude work",
    config: { provider: "anthropic", model: "claude-sonnet-5-5" },
  });
  expect(store.listAccounts()).toHaveLength(1);
  expect(store.getAccount(account.id)?.label).toBe("Claude work");

  const thread = store.createThread(account.id);
  expect(thread.title).toBe("New chat");

  store.setThreadTitle(thread.id, "Hello");
  store.setAcpSessionId(thread.id, "sess-1");
  store.addMessage(thread.id, "user", [{ type: "text", text: "hi" }]);
  store.addMessage(thread.id, "assistant", [{ type: "text", text: "hello" }]);

  const loaded = store.getThread(thread.id);
  expect(loaded?.title).toBe("Hello");
  expect(loaded?.acpSessionId).toBe("sess-1");

  const messages = store.listMessages(thread.id);
  expect(messages).toHaveLength(2);
  expect(messages[0]?.parts).toEqual([{ type: "text", text: "hi" }]);

  store.deleteAccount(account.id);
  expect(store.listAccounts()).toHaveLength(0);
  expect(store.listThreads()).toHaveLength(0);
  expect(store.listMessages(thread.id)).toHaveLength(0);
  store.close();
});
