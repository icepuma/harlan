import type {
  AcpCost,
  AcpModelTokenUsage,
  AcpQuotaMeter,
  AcpQuotaPool,
  AcpQuotaSnapshot,
  AcpTokenCount,
  AcpUsageState,
} from "./types";

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function finiteNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function nonEmptyText(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value : null;
}

function safeHttpUrl(value: unknown): string | null {
  const raw = nonEmptyText(value);
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (url.protocol === "http:" || url.protocol === "https:") {
      return url.toString();
    }
  } catch {
    // ignore invalid urls
  }
  return null;
}

function pickNumber(
  record: Record<string, unknown>,
  keys: string[],
): number | undefined {
  for (const key of keys) {
    const value = finiteNumber(record[key]);
    if (value !== null) return value;
  }
  return undefined;
}

export function normalizeTokenCount(raw: unknown): AcpTokenCount | null {
  if (!isRecord(raw)) return null;
  const tokens: AcpTokenCount = {};
  const total = pickNumber(raw, ["totalTokens", "total_tokens", "total"]);
  if (total !== undefined) tokens.totalTokens = total;
  const input = pickNumber(raw, ["inputTokens", "input_tokens", "input"]);
  if (input !== undefined) tokens.inputTokens = input;
  const cachedInput = pickNumber(raw, [
    "cachedInputTokens",
    "cached_input_tokens",
    "cacheReadInputTokens",
    "cache_read_input_tokens",
    "cachedReadTokens",
    "cached_read_tokens",
  ]);
  if (cachedInput !== undefined) tokens.cachedInputTokens = cachedInput;
  const cachedWrite = pickNumber(raw, [
    "cachedWriteTokens",
    "cached_write_tokens",
    "cacheWriteInputTokens",
    "cache_write_input_tokens",
    "cacheCreationInputTokens",
    "cache_creation_input_tokens",
  ]);
  if (cachedWrite !== undefined) tokens.cachedWriteTokens = cachedWrite;
  const output = pickNumber(raw, ["outputTokens", "output_tokens", "output"]);
  if (output !== undefined) tokens.outputTokens = output;
  const reasoning = pickNumber(raw, [
    "reasoningOutputTokens",
    "reasoning_output_tokens",
    "reasoningTokens",
    "reasoning_tokens",
    "thoughtTokens",
    "thought_tokens",
  ]);
  if (reasoning !== undefined) tokens.reasoningOutputTokens = reasoning;
  return Object.keys(tokens).length > 0 ? tokens : null;
}

export function parseQuotaMeta(meta: unknown): {
  tokens: AcpTokenCount | null;
  modelUsage: AcpModelTokenUsage[] | null;
} {
  if (!isRecord(meta) || !isRecord(meta.quota)) {
    return { tokens: null, modelUsage: null };
  }
  const quota = meta.quota;
  const tokens = normalizeTokenCount(quota.token_count ?? quota.tokenCount);
  const rawModels = Array.isArray(quota.model_usage)
    ? quota.model_usage
    : Array.isArray(quota.modelUsage)
      ? quota.modelUsage
      : [];
  const modelUsage: AcpModelTokenUsage[] = [];
  for (const entry of rawModels) {
    if (!isRecord(entry)) continue;
    const model = nonEmptyText(entry.model);
    if (!model) continue;
    const entryTokens = normalizeTokenCount(
      entry.token_count ?? entry.tokenCount ?? entry.tokens,
    );
    if (!entryTokens) continue;
    modelUsage.push({ model, tokens: entryTokens });
  }
  return {
    tokens,
    modelUsage: modelUsage.length > 0 ? modelUsage : null,
  };
}

function normalizeCost(raw: unknown): AcpCost | null {
  if (!isRecord(raw)) return null;
  const amount = finiteNumber(raw.amount);
  const currency = nonEmptyText(raw.currency);
  if (amount === null || !currency) return null;
  return { amount, currency: currency.trim() };
}

export function applyUsageUpdate(
  previous: AcpUsageState | null,
  rawUpdate: unknown,
): AcpUsageState | null {
  if (!isRecord(rawUpdate)) return previous;
  const used = finiteNumber(rawUpdate.used);
  const size = finiteNumber(rawUpdate.size);
  if (used === null && size === null) return previous;
  const meta = isRecord(rawUpdate._meta) ? rawUpdate._meta : null;
  const quotaMeta = parseQuotaMeta(meta);
  const cost = normalizeCost(rawUpdate.cost);
  const model =
    nonEmptyText(meta?.["_claude/model"]) ??
    nonEmptyText(meta?.model) ??
    previous?.model ??
    null;
  const next: AcpUsageState = {
    ...(previous ?? {}),
    ...(used !== null ? { used } : {}),
    ...(size !== null ? { size } : {}),
    ...(cost ? { cost } : {}),
    model,
    ...(quotaMeta.tokens ? { tokens: quotaMeta.tokens } : {}),
    ...(quotaMeta.modelUsage
      ? { modelUsage: quotaMeta.modelUsage }
      : {}),
    updatedAt: Date.now(),
  };
  return next;
}

export function applyPromptResponse(
  previous: AcpUsageState | null,
  rawResponse: unknown,
): AcpUsageState | null {
  if (!isRecord(rawResponse)) return previous;
  const meta = isRecord(rawResponse._meta) ? rawResponse._meta : null;
  const quotaMeta = parseQuotaMeta(meta);
  const responseTokens = normalizeTokenCount(rawResponse.usage);
  const tokens = quotaMeta.tokens ?? responseTokens ?? previous?.tokens ?? null;
  const modelUsage =
    quotaMeta.modelUsage ?? previous?.modelUsage ?? null;
  if (!tokens && !modelUsage) return previous;
  return {
    ...(previous ?? {}),
    tokens,
    modelUsage,
    updatedAt: Date.now(),
  };
}

export function normalizeQuotaStatus(raw: unknown): AcpQuotaSnapshot {
  const record = isRecord(raw) ? raw : {};
  const rawPools = Array.isArray(record.pools) ? record.pools : [];
  const pools: AcpQuotaPool[] = [];
  for (const rawPool of rawPools) {
    if (!isRecord(rawPool)) continue;
    const poolId =
      nonEmptyText(rawPool.poolId) ?? nonEmptyText(rawPool.pool_id);
    if (!poolId) continue;
    const rawMeters = Array.isArray(rawPool.meters) ? rawPool.meters : [];
    const meters: AcpQuotaMeter[] = [];
    for (const rawMeter of rawMeters) {
      if (!isRecord(rawMeter)) continue;
      const meterId =
        nonEmptyText(rawMeter.meterId) ?? nonEmptyText(rawMeter.meter_id);
      if (!meterId) continue;
      const meter: AcpQuotaMeter = { meterId };
      const label = nonEmptyText(rawMeter.label);
      if (label) meter.label = label;
      const usedPercent = finiteNumber(
        rawMeter.usedPercent ?? rawMeter.used_percent,
      );
      if (usedPercent !== null) meter.usedPercent = usedPercent;
      const used = finiteNumber(rawMeter.used);
      if (used !== null) meter.used = used;
      const limit = finiteNumber(rawMeter.limit);
      if (limit !== null) meter.limit = limit;
      const remaining = finiteNumber(rawMeter.remaining);
      if (remaining !== null) meter.remaining = remaining;
      const unit = nonEmptyText(rawMeter.unit);
      if (unit) meter.unit = unit;
      const window = nonEmptyText(rawMeter.window);
      if (window) meter.window = window;
      const resetsAt = nonEmptyText(
        rawMeter.resetsAt ?? rawMeter.resets_at,
      );
      if (resetsAt) meter.resetsAt = resetsAt;
      const status = nonEmptyText(rawMeter.status);
      if (status) meter.status = status;
      meters.push(meter);
    }
    const pool: AcpQuotaPool = { poolId, meters };
    const label = nonEmptyText(rawPool.label);
    if (label) pool.label = label;
    const description = nonEmptyText(rawPool.description);
    if (description) pool.description = description;
    const url = safeHttpUrl(rawPool.url);
    if (url) pool.url = url;
    const state = nonEmptyText(rawPool.state);
    if (state) pool.state = state;
    pools.push(pool);
  }
  return { pools, updatedAt: Date.now() };
}

export function quotaErrorMessage(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  const trimmed = message.trim();
  if (!trimmed) return "Could not read quota.";
  return trimmed.length > 300 ? `${trimmed.slice(0, 297)}…` : trimmed;
}
