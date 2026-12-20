export type ModelProvider =
  | "anthropic"
  | "openai"
  | "opencode"
  | "opencode-go";

export type ModelInfo = {
  id: string;
  label?: string;
};

const DEFAULT_BASE_URLS: Record<ModelProvider, string> = {
  anthropic: "https://api.anthropic.com/v1",
  openai: "https://api.openai.com/v1",
  opencode: "https://opencode.ai/inference/v1",
  "opencode-go": "https://opencode.ai/inference/go/v1",
};

const REQUEST_TIMEOUT_MS = 15_000;
const ANTHROPIC_MAX_PAGES = 20;

type FetchLike = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

function trimBaseUrl(url: string): string {
  return url.replace(/\/+$/, "");
}

async function readErrorMessage(res: Response): Promise<string> {
  const text = await res.text().catch(() => "");
  if (text) {
    try {
      const parsed = JSON.parse(text) as {
        error?: { message?: string } | string;
        message?: string;
      };
      if (typeof parsed.error === "string") return parsed.error;
      if (parsed.error && typeof parsed.error.message === "string") {
        return parsed.error.message;
      }
      if (typeof parsed.message === "string") return parsed.message;
    } catch {
      // not JSON, fall through to raw text
    }
    return text.slice(0, 300);
  }
  return res.statusText || `HTTP ${res.status}`;
}

function buildUrl(baseUrl: string, path: string): string {
  return `${trimBaseUrl(baseUrl)}/${path.replace(/^\/+/, "")}`;
}

async function fetchJson(
  fetchImpl: FetchLike,
  url: string,
  init: RequestInit,
  provider: ModelProvider,
): Promise<unknown> {
  let res: Response;
  try {
    res = await fetchImpl(url, {
      ...init,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    throw new Error(`Could not reach ${provider} models endpoint: ${reason}`);
  }

  if (!res.ok) {
    const detail = await readErrorMessage(res);
    throw new Error(
      `${provider} models request failed (${res.status}): ${detail}`,
    );
  }

  try {
    return await res.json();
  } catch {
    throw new Error(`${provider} models endpoint returned invalid JSON`);
  }
}

type AnthropicModel = {
  id?: unknown;
  display_name?: unknown;
  created_at?: unknown;
};

type AnthropicModelsPage = {
  data?: unknown;
  has_more?: unknown;
  last_id?: unknown;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseAnthropicModels(payload: unknown): {
  models: ModelInfo[];
  hasMore: boolean;
  lastId: string | undefined;
} {
  if (!isRecord(payload) || !Array.isArray(payload.data)) {
    throw new Error("anthropic models endpoint returned an unexpected shape");
  }
  const page = payload as AnthropicModelsPage;
  const models: ModelInfo[] = [];
  for (const raw of page.data as AnthropicModel[]) {
    if (!raw || typeof raw.id !== "string" || !raw.id) continue;
    const label =
      typeof raw.display_name === "string" && raw.display_name.trim()
        ? raw.display_name
        : undefined;
    models.push(label ? { id: raw.id, label } : { id: raw.id });
  }
  return {
    models,
    hasMore: page.has_more === true,
    lastId: typeof page.last_id === "string" ? page.last_id : undefined,
  };
}

type OpenAIModel = {
  id?: unknown;
  created?: unknown;
  name?: unknown;
  type?: unknown;
};

function parseOpenAIModels(
  payload: unknown,
  options: {
    provider: ModelProvider;
    chatOnly?: boolean;
    useName?: boolean;
    sortByCreated?: boolean;
  },
): ModelInfo[] {
  if (!isRecord(payload) || !Array.isArray(payload.data)) {
    throw new Error(
      `${options.provider} models endpoint returned an unexpected shape`,
    );
  }
  const entries: Array<{ model: ModelInfo; created: number; index: number }> =
    [];
  let index = 0;
  for (const raw of payload.data as OpenAIModel[]) {
    if (!raw || typeof raw.id !== "string" || !raw.id) continue;
    if (
      options.chatOnly &&
      typeof raw.type === "string" &&
      raw.type !== "chat"
    ) {
      continue;
    }
    const created =
      typeof raw.created === "number" && Number.isFinite(raw.created)
        ? raw.created
        : 0;
    const label =
      options.useName &&
      typeof raw.name === "string" &&
      raw.name.trim().length > 0
        ? raw.name
        : undefined;
    entries.push({
      model: label ? { id: raw.id, label } : { id: raw.id },
      created,
      index: index++,
    });
  }
  if (options.sortByCreated) {
    entries.sort(
      (a, b) =>
        b.created - a.created ||
        a.model.id.localeCompare(b.model.id),
    );
  } else {
    entries.sort((a, b) => a.index - b.index);
  }
  return entries.map((entry) => entry.model);
}

/**
 * Lists every model available to an API key. Supports Anthropic (paginated
 * /v1/models), OpenAI / OpenAI-compatible (/models), and OpenCode Models /
 * OpenCode Go (/inference/v1/models and /inference/go/v1/models).
 * The API key is only sent to the provider and is never persisted here.
 */
export async function listModels(input: {
  provider: ModelProvider;
  apiKey: string;
  baseUrl?: string;
  fetchImpl?: FetchLike;
}): Promise<ModelInfo[]> {
  const fetchImpl = input.fetchImpl ?? fetch;
  const baseUrl = input.baseUrl?.trim()
    ? trimBaseUrl(input.baseUrl)
    : DEFAULT_BASE_URLS[input.provider];

  if (input.provider === "anthropic") {
    const all: ModelInfo[] = [];
    const seen = new Set<string>();
    let afterId: string | undefined;

    for (let pageIndex = 0; pageIndex < ANTHROPIC_MAX_PAGES; pageIndex++) {
      const url = new URL(buildUrl(baseUrl, "models"));
      url.searchParams.set("limit", "1000");
      if (afterId) url.searchParams.set("after_id", afterId);

      const payload = await fetchJson(
        fetchImpl,
        url.toString(),
        {
          method: "GET",
          headers: {
            "x-api-key": input.apiKey,
            "anthropic-version": "2023-06-01",
            accept: "application/json",
          },
        },
        "anthropic",
      );

      const page = parseAnthropicModels(payload);
      for (const model of page.models) {
        if (seen.has(model.id)) continue;
        seen.add(model.id);
        all.push(model);
      }

      if (!page.hasMore || !page.lastId) break;
      afterId = page.lastId;
    }

    return all;
  }

  const isOpenCode =
    input.provider === "opencode" || input.provider === "opencode-go";
  const payload = await fetchJson(
    fetchImpl,
    buildUrl(baseUrl, "models"),
    {
      method: "GET",
      headers: {
        Authorization: `Bearer ${input.apiKey}`,
        accept: "application/json",
      },
    },
    input.provider,
  );
  return parseOpenAIModels(payload, {
    provider: input.provider,
    chatOnly: isOpenCode,
    useName: isOpenCode,
    sortByCreated: input.provider === "openai",
  });
}
