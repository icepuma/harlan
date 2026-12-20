import { afterAll, beforeAll, expect, test } from "bun:test";
import { listModels } from "../src/server/models";

let server: ReturnType<typeof Bun.serve>;
let baseUrl: string;
let anthropicKeyHeader = "";
let anthropicVersionHeader = "";
let openaiAuthHeader = "";

beforeAll(() => {
  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch(req) {
      const url = new URL(req.url);

      if (url.pathname === "/anthropic/v1/models") {
        anthropicKeyHeader = req.headers.get("x-api-key") ?? "";
        anthropicVersionHeader = req.headers.get("anthropic-version") ?? "";
        const after = url.searchParams.get("after_id");
        if (after === "m2") {
          return Response.json({
            data: [{ id: "m3", display_name: "Model 3" }],
            has_more: false,
          });
        }
        return Response.json({
          data: [
            { id: "m1", display_name: "Model 1" },
            { id: "m2", display_name: "Model 2" },
          ],
          has_more: true,
          last_id: "m2",
        });
      }

      if (url.pathname === "/openai/v1/models") {
        openaiAuthHeader = req.headers.get("authorization") ?? "";
        return Response.json({
          object: "list",
          data: [
            { id: "gpt-older", created: 1 },
            { id: "gpt-newer", created: 2 },
            { id: "text-embedding-3", created: 3 },
          ],
        });
      }

      if (url.pathname === "/bad/v1/models") {
        return Response.json(
          { error: { message: "Invalid API key" } },
          { status: 401 },
        );
      }

      if (url.pathname === "/weird/v1/models") {
        return Response.json({ unexpected: true });
      }

      return new Response("not found", { status: 404 });
    },
  });
  baseUrl = `http://127.0.0.1:${server.port}`;
});

afterAll(() => {
  server.stop(true);
});

test("lists all Anthropic models across pages", async () => {
  const models = await listModels({
    provider: "anthropic",
    apiKey: "sk-ant-test",
    baseUrl: `${baseUrl}/anthropic/v1`,
  });

  expect(models).toEqual([
    { id: "m1", label: "Model 1" },
    { id: "m2", label: "Model 2" },
    { id: "m3", label: "Model 3" },
  ]);
  expect(anthropicKeyHeader).toBe("sk-ant-test");
  expect(anthropicVersionHeader).toBe("2023-06-01");
});

test("lists OpenAI models sorted by created desc", async () => {
  const models = await listModels({
    provider: "openai",
    apiKey: "sk-openai-test",
    baseUrl: `${baseUrl}/openai/v1`,
  });

  expect(models.map((m) => m.id)).toEqual([
    "text-embedding-3",
    "gpt-newer",
    "gpt-older",
  ]);
  expect(openaiAuthHeader).toBe("Bearer sk-openai-test");
});

test("surfaces provider error messages", async () => {
  await expect(
    listModels({
      provider: "openai",
      apiKey: "bad",
      baseUrl: `${baseUrl}/bad/v1`,
    }),
  ).rejects.toThrow("openai models request failed (401): Invalid API key");
});

test("lists OpenCode chat models from the inference model list", async () => {
  let requestedUrl = "";
  let authHeader = "";
  const models = await listModels({
    provider: "opencode",
    apiKey: "oc_sk_test",
    fetchImpl: async (input, init) => {
      requestedUrl = typeof input === "string" ? input : input.toString();
      authHeader = new Headers(init?.headers).get("authorization") ?? "";
      return Response.json({
        object: "list",
        data: [
          { id: "glm-5.3", name: "GLM 5.3", type: "chat", created: 3 },
          {
            id: "qwen3-embedding-8b",
            name: "Qwen3 Embedding",
            type: "embedding",
            created: 4,
          },
          { id: "kimi-k3", name: "Kimi K3", type: "chat", created: 2 },
        ],
      });
    },
  });

  expect(requestedUrl).toBe("https://opencode.ai/inference/v1/models");
  expect(authHeader).toBe("Bearer oc_sk_test");
  expect(models).toEqual([
    { id: "glm-5.3", label: "GLM 5.3" },
    { id: "kimi-k3", label: "Kimi K3" },
  ]);
});

test("lists OpenCode Go models from the Go model list", async () => {
  let requestedUrl = "";
  const models = await listModels({
    provider: "opencode-go",
    apiKey: "oc_sk_go",
    fetchImpl: async (input) => {
      requestedUrl = typeof input === "string" ? input : input.toString();
      return Response.json({
        object: "list",
        data: [{ id: "glm-5.3", name: "GLM 5.3", type: "chat", created: 1 }],
      });
    },
  });

  expect(requestedUrl).toBe("https://opencode.ai/inference/go/v1/models");
  expect(models).toEqual([{ id: "glm-5.3", label: "GLM 5.3" }]);
});

test("rejects unexpected response shapes", async () => {
  await expect(
    listModels({
      provider: "anthropic",
      apiKey: "key",
      baseUrl: `${baseUrl}/weird/v1`,
    }),
  ).rejects.toThrow("unexpected shape");
});
