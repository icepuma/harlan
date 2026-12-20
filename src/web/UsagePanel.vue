<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { css } from "../../styled-system/css";
import Icon from "./Icon.vue";
import type {
  AcpQuotaMeter,
  AcpQuotaPool,
  ThreadMetrics,
} from "./api";

const props = withDefaults(
  defineProps<{
    metrics: ThreadMetrics | null;
    loading?: boolean;
    refreshing?: boolean;
    error?: string;
  }>(),
  { loading: false, refreshing: false, error: "" },
);

defineEmits<{
  (e: "refresh"): void;
}>();

const now = ref(Date.now());
let timer: ReturnType<typeof setInterval> | null = null;

onMounted(() => {
  timer = setInterval(() => {
    now.value = Date.now();
  }, 30_000);
});

onBeforeUnmount(() => {
  if (timer) clearInterval(timer);
});

const usage = computed(() => props.metrics?.usage ?? null);
const quota = computed(() => props.metrics?.quota ?? null);
const quotaSupported = computed(() => props.metrics?.quotaSupported ?? false);
const quotaError = computed(() => props.metrics?.quotaError ?? "");

function finiteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function formatCount(value: number): string {
  if (!Number.isFinite(value)) return "0";
  return new Intl.NumberFormat().format(Math.round(value));
}

function formatNumber(value: number): string {
  if (!Number.isFinite(value)) return "0";
  return new Intl.NumberFormat(undefined, {
    maximumFractionDigits: 4,
  }).format(value);
}

function formatCurrency(amount: number, currency: string): string {
  const code = currency.trim();
  if (/^[A-Z]{3}$/.test(code)) {
    try {
      return new Intl.NumberFormat(undefined, {
        style: "currency",
        currency: code,
        minimumFractionDigits: 2,
        maximumFractionDigits: 4,
      }).format(amount);
    } catch {
      // fall through to plain formatting
    }
  }
  return `${formatNumber(amount)} ${code}`;
}

function formatUnit(value: number, unit?: string | null): string {
  if (!unit) return formatNumber(value);
  if (/^[A-Z]{3}$/.test(unit.trim())) {
    return formatCurrency(value, unit);
  }
  return `${formatNumber(value)} ${unit}`;
}

function percentLabel(value: number): string {
  if (!Number.isFinite(value)) return "";
  const rounded = Math.round(value * 10) / 10;
  return `${Number.isInteger(rounded) ? rounded : rounded.toFixed(1)}%`;
}

function clampPercent(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(100, Math.max(0, value));
}

const contextPercent = computed(() => {
  const value = usage.value;
  if (!value) return null;
  const used = finiteNumber(value.used);
  const size = finiteNumber(value.size);
  if (used === null || size === null || size <= 0) return null;
  return (used / size) * 100;
});

const contextToneClass = computed(() => {
  const percent = contextPercent.value;
  if (percent === null) return "";
  if (percent >= 90) return s.meterDanger;
  if (percent >= 75) return s.meterWarn;
  return "";
});

const tokenRows = computed(() => {
  const tokens = usage.value?.tokens;
  if (!tokens) return [];
  const rows: Array<{ label: string; value: number }> = [];
  const add = (label: string, value: number | undefined) => {
    if (typeof value === "number" && Number.isFinite(value)) {
      rows.push({ label, value });
    }
  };
  add("Total", tokens.totalTokens);
  add("Input", tokens.inputTokens);
  add("Cache read", tokens.cachedInputTokens);
  add("Cache write", tokens.cachedWriteTokens);
  add("Output", tokens.outputTokens);
  add("Reasoning", tokens.reasoningOutputTokens);
  return rows;
});

function modelTotal(tokens: {
  totalTokens?: number;
  inputTokens?: number;
  cachedInputTokens?: number;
  cachedWriteTokens?: number;
  outputTokens?: number;
  reasoningOutputTokens?: number;
}): number {
  if (typeof tokens.totalTokens === "number") return tokens.totalTokens;
  return (
    (tokens.inputTokens ?? 0) +
    (tokens.cachedInputTokens ?? 0) +
    (tokens.cachedWriteTokens ?? 0) +
    (tokens.outputTokens ?? 0) +
    (tokens.reasoningOutputTokens ?? 0)
  );
}

const modelRows = computed(() => {
  const list = usage.value?.modelUsage ?? [];
  return list.map((entry) => ({
    model: entry.model,
    value: modelTotal(entry.tokens),
  }));
});

function meterPercent(meter: AcpQuotaMeter): number | null {
  const usedPercent = finiteNumber(meter.usedPercent);
  if (usedPercent !== null) return usedPercent;
  const used = finiteNumber(meter.used);
  const limit = finiteNumber(meter.limit);
  const remaining = finiteNumber(meter.remaining);
  if (used !== null && limit !== null && limit > 0) {
    return (used / limit) * 100;
  }
  if (remaining !== null && limit !== null && limit > 0) {
    return ((limit - remaining) / limit) * 100;
  }
  if (used !== null && remaining !== null && used + remaining > 0) {
    return (used / (used + remaining)) * 100;
  }
  return null;
}

function meterToneClass(meter: AcpQuotaMeter): string {
  if (meter.status === "exceeded") return s.meterDanger;
  if (meter.status === "warning") return s.meterWarn;
  const percent = meterPercent(meter);
  if (percent !== null && percent >= 100) return s.meterDanger;
  return "";
}

function meterSummary(meter: AcpQuotaMeter): string {
  const parts: string[] = [];
  const percent = meterPercent(meter);
  if (percent !== null) {
    parts.push(`${percentLabel(percent)} used`);
    if (percent < 100) {
      parts.push(`${percentLabel(Math.max(0, 100 - percent))} left`);
    }
  }
  const used = finiteNumber(meter.used);
  const limit = finiteNumber(meter.limit);
  const remaining = finiteNumber(meter.remaining);
  if (used !== null && limit !== null) {
    parts.push(`${formatUnit(used, meter.unit)} / ${formatUnit(limit, meter.unit)}`);
  } else if (remaining !== null) {
    parts.push(`${formatUnit(remaining, meter.unit)} left`);
  } else if (used !== null) {
    parts.push(`${formatUnit(used, meter.unit)} used`);
  }
  return parts.length > 0 ? parts.join(" · ") : "No usage reported";
}

function poolStateLabel(state?: string | null): string {
  if (!state || state === "available") return "";
  if (state === "exhausted") return "Exhausted";
  return "Unavailable";
}

function formatWindow(value: string): string {
  const raw = value.trim();
  if (/^P1M$/i.test(raw)) return "1mo";
  if (/^P1Y$/i.test(raw)) return "1y";
  const match =
    /^P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?)?$/i.exec(
      raw,
    );
  if (!match) return raw;
  const parts: string[] = [];
  if (match[1]) parts.push(`${match[1]}w`);
  if (match[2]) parts.push(`${match[2]}d`);
  if (match[3]) parts.push(`${match[3]}h`);
  if (match[4]) parts.push(`${match[4]}m`);
  if (match[5]) parts.push(`${Math.round(Number(match[5]))}s`);
  return parts.length > 0 ? parts.join(" ") : raw;
}

function formatDuration(ms: number): string {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  const days = Math.floor(totalSeconds / 86400);
  const hours = Math.floor((totalSeconds % 86400) / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${minutes}m`;
  if (minutes > 0) return `${minutes}m`;
  return `${totalSeconds}s`;
}

function resetLabel(iso: string): string {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return "";
  const diff = ts - now.value;
  if (diff <= 0) return "reset due";
  return `resets in ${formatDuration(diff)}`;
}

function resetTitle(iso: string): string {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return iso;
  return `Resets ${new Date(ts).toLocaleString()}`;
}

function safeUrl(value?: string | null): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    if (url.protocol === "http:" || url.protocol === "https:") {
      return url.toString();
    }
  } catch {
    // ignore invalid urls
  }
  return null;
}

const updatedLabel = computed(() => {
  const updatedAt = quota.value?.updatedAt;
  if (!updatedAt) return "";
  const diff = Math.max(0, now.value - updatedAt);
  if (diff < 5000) return "Updated just now";
  const seconds = Math.floor(diff / 1000);
  if (seconds < 60) return `Updated ${seconds}s ago`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `Updated ${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  return `Updated ${hours}h ago`;
});

function poolMeters(pool: AcpQuotaPool): AcpQuotaMeter[] {
  return pool.meters;
}

const s = {
  panel: css({
    display: "flex",
    flexDirection: "column",
    gap: "16px",
    minWidth: 0,
  }),
  block: css({
    display: "flex",
    flexDirection: "column",
    gap: "8px",
    minWidth: 0,
  }),
  blockHead: css({
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: "8px",
    minHeight: "20px",
  }),
  blockTitle: css({
    fontFamily: "mono",
    fontSize: "12px",
    letterSpacing: "0.14em",
    textTransform: "uppercase",
    color: "ink.muted",
  }),
  contextValue: css({
    fontFamily: "mono",
    fontSize: "11px",
    color: "ink.secondary",
    whiteSpace: "nowrap",
    overflow: "hidden",
    textOverflow: "ellipsis",
    minWidth: 0,
  }),
  meterTrack: css({
    height: "6px",
    borderRadius: "full",
    bg: "surface.raised",
    overflow: "hidden",
    border: "1px solid token(colors.line.subtle)",
  }),
  meterFill: css({
    height: "100%",
    borderRadius: "full",
    bg: "accent.solid",
    transition: "width 0.2s ease",
  }),
  meterWarn: css({ bg: "lab.solid" }),
  meterDanger: css({ bg: "danger.fg" }),
  contextMeta: css({
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: "8px",
    fontFamily: "mono",
    fontSize: "11px",
    color: "ink.tertiary",
    lineHeight: "1.4",
  }),
  row: css({
    display: "flex",
    alignItems: "baseline",
    justifyContent: "space-between",
    gap: "8px",
    fontSize: "12px",
    lineHeight: "1.45",
  }),
  rowKey: css({ color: "ink.muted", flexShrink: 0 }),
  rowVal: css({
    color: "ink.primary",
    fontFamily: "mono",
    fontSize: "11px",
    textAlign: "right",
    overflowWrap: "anywhere",
    minWidth: 0,
  }),
  tokens: css({
    border: "1px solid token(colors.line.subtle)",
    borderRadius: "8px",
    bg: "surface.canvas",
    px: "8px",
    py: "6px",
  }),
  tokensSummary: css({
    cursor: "pointer",
    fontFamily: "mono",
    fontSize: "11px",
    letterSpacing: "0.04em",
    color: "ink.secondary",
    userSelect: "none",
    minHeight: { base: "44px", md: "auto" },
    display: "flex",
    alignItems: "center",
    _hover: { color: "accent.fg" },
  }),
  tokensBody: css({
    display: "flex",
    flexDirection: "column",
    gap: "4px",
    mt: "4px",
  }),
  tokenRow: css({
    display: "flex",
    justifyContent: "space-between",
    gap: "8px",
    fontFamily: "mono",
    fontSize: "11px",
    color: "ink.tertiary",
  }),
  tokenVal: css({ color: "ink.primary", flexShrink: 0 }),
  tokenSection: css({
    fontFamily: "mono",
    fontSize: "10px",
    letterSpacing: "0.1em",
    textTransform: "uppercase",
    color: "ink.muted",
    mt: "4px",
  }),
  muted: css({
    fontSize: "12px",
    lineHeight: "1.5",
    color: "ink.tertiary",
  }),
  error: css({
    fontSize: "12px",
    lineHeight: "1.5",
    color: "danger.fg",
    overflowWrap: "anywhere",
  }),
  refreshBtn: css({
    display: "inline-grid",
    placeItems: "center",
    width: { base: "44px", md: "26px" },
    height: { base: "44px", md: "26px" },
    border: "1px solid token(colors.line.subtle)",
    borderRadius: "8px",
    bg: "surface.panel",
    color: "ink.muted",
    cursor: "pointer",
    transition: "border-color 0.15s, color 0.15s",
    _hover: { borderColor: "accent.lineStrong", color: "accent.fg" },
    _disabled: { opacity: 0.5, cursor: "not-allowed" },
  }),
  spinning: css({ animation: "harlan-spin 0.8s linear infinite" }),
  pool: css({
    display: "flex",
    flexDirection: "column",
    gap: "8px",
    pb: "12px",
    borderBottom: "1px solid token(colors.line.subtle)",
    _last: { pb: 0, borderBottom: "none" },
  }),
  poolHead: css({
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: "8px",
  }),
  poolLabel: css({
    fontSize: "12.5px",
    fontWeight: "600",
    color: "ink.strong",
    minWidth: 0,
    overflowWrap: "anywhere",
  }),
  poolDesc: css({
    fontSize: "11px",
    lineHeight: "1.45",
    color: "ink.muted",
  }),
  statePill: css({
    flexShrink: 0,
    px: "6px",
    py: "1px",
    borderRadius: "full",
    border: "1px solid token(colors.line.medium)",
    fontFamily: "mono",
    fontSize: "10px",
    letterSpacing: "0.06em",
    textTransform: "uppercase",
  }),
  stateExhausted: css({
    borderColor: "token(colors.danger.line)",
    bg: "danger.tint",
    color: "danger.fg",
  }),
  stateWarn: css({
    borderColor: "token(colors.lab.line)",
    bg: "lab.tint",
    color: "lab.fg",
  }),
  stateMuted: css({ color: "ink.muted" }),
  meter: css({
    display: "flex",
    flexDirection: "column",
    gap: "4px",
  }),
  meterHead: css({
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: "8px",
  }),
  meterLabel: css({
    fontSize: "12px",
    color: "ink.secondary",
    minWidth: 0,
    overflowWrap: "anywhere",
  }),
  meterWindow: css({
    fontFamily: "mono",
    fontSize: "10.5px",
    color: "ink.muted",
  }),
  meterMeta: css({
    display: "flex",
    alignItems: "baseline",
    justifyContent: "space-between",
    gap: "4px 8px",
    flexWrap: "wrap",
    fontFamily: "mono",
    fontSize: "11px",
    color: "ink.tertiary",
    lineHeight: "1.4",
  }),
  reset: css({ color: "ink.muted", whiteSpace: "nowrap" }),
  poolLink: css({
    display: "inline-flex",
    alignItems: "center",
    gap: "4px",
    width: "fit-content",
    fontSize: "11px",
    fontFamily: "mono",
    color: "accent.fg",
    textDecoration: "none",
    _hover: { textDecoration: "underline" },
  }),
  updated: css({
    fontFamily: "mono",
    fontSize: "10.5px",
    color: "ink.muted",
  }),
};
</script>

<template>
  <div :class="s.panel">
    <div :class="s.block">
      <div :class="s.blockHead">
        <span :class="s.blockTitle">Context</span>
        <span
          v-if="
            usage &&
            usage.used != null &&
            usage.size != null &&
            usage.size > 0
          "
          :class="s.contextValue"
          :title="`${formatCount(usage.used)} / ${formatCount(usage.size)} tokens`"
        >
          {{ formatCount(usage.used) }} / {{ formatCount(usage.size) }}
        </span>
      </div>

      <template v-if="usage">
        <template v-if="contextPercent !== null">
          <div
            :class="s.meterTrack"
            role="progressbar"
            aria-label="Context window used"
            aria-valuemin="0"
            aria-valuemax="100"
            :aria-valuenow="Math.round(clampPercent(contextPercent))"
          >
            <div
              :class="[s.meterFill, contextToneClass]"
              :style="{ width: `${clampPercent(contextPercent)}%` }"
            ></div>
          </div>
          <div :class="s.contextMeta">
            <span>{{ percentLabel(contextPercent) }} used</span>
            <span>
              {{
                formatCount(
                  Math.max(0, (usage.size ?? 0) - (usage.used ?? 0)),
                )
              }}
              left
            </span>
          </div>
        </template>

        <div v-if="usage.model" :class="s.row">
          <span :class="s.rowKey">Model</span>
          <span :class="s.rowVal" :title="usage.model">{{ usage.model }}</span>
        </div>
        <div v-if="usage.cost" :class="s.row">
          <span :class="s.rowKey">Session cost</span>
          <span :class="s.rowVal">
            {{ formatCurrency(usage.cost.amount, usage.cost.currency) }}
          </span>
        </div>

        <details
          v-if="tokenRows.length > 0 || modelRows.length > 0"
          :class="s.tokens"
        >
          <summary :class="s.tokensSummary">Last turn tokens</summary>
          <div :class="s.tokensBody">
            <div
              v-for="row in tokenRows"
              :key="row.label"
              :class="s.tokenRow"
            >
              <span>{{ row.label }}</span>
              <span :class="s.tokenVal">{{ formatCount(row.value) }}</span>
            </div>
            <template v-if="modelRows.length > 0">
              <div :class="s.tokenSection">By model</div>
              <div
                v-for="row in modelRows"
                :key="row.model"
                :class="s.tokenRow"
              >
                <span :title="row.model">{{ row.model }}</span>
                <span :class="s.tokenVal">{{ formatCount(row.value) }}</span>
              </div>
            </template>
          </div>
        </details>

        <div
          v-if="
            contextPercent === null &&
            tokenRows.length === 0 &&
            modelRows.length === 0 &&
            !usage.cost &&
            !usage.model
          "
          :class="s.muted"
        >
          No context usage reported yet.
        </div>
      </template>
      <div v-else-if="loading" :class="s.muted">Loading usage…</div>
      <div v-else :class="s.muted">
        No context usage reported yet. Send a message to get metrics.
      </div>
      <div v-if="error" :class="s.error" role="alert">{{ error }}</div>
    </div>

    <div :class="s.block">
      <div :class="s.blockHead">
        <span :class="s.blockTitle">Quota</span>
        <button
          v-if="quotaSupported"
          type="button"
          :class="s.refreshBtn"
          :disabled="refreshing"
          aria-label="Refresh quota"
          :title="refreshing ? 'Refreshing quota…' : 'Refresh quota'"
          @click="$emit('refresh')"
        >
          <Icon
            name="refresh"
            :size="13"
            :class="refreshing ? s.spinning : ''"
          />
        </button>
      </div>

      <template v-if="quota && quota.pools.length > 0">
        <div
          v-for="pool in quota.pools"
          :key="pool.poolId"
          :class="s.pool"
        >
          <div :class="s.poolHead">
            <span :class="s.poolLabel">{{ pool.label || pool.poolId }}</span>
            <span
              v-if="poolStateLabel(pool.state)"
              :class="[
                s.statePill,
                pool.state === 'exhausted' ? s.stateExhausted : s.stateMuted,
              ]"
            >
              {{ poolStateLabel(pool.state) }}
            </span>
          </div>
          <div v-if="pool.description" :class="s.poolDesc">
            {{ pool.description }}
          </div>
          <div v-if="poolMeters(pool).length === 0" :class="s.muted">
            No limits reported.
          </div>
          <div
            v-for="meter in poolMeters(pool)"
            :key="meter.meterId"
            :class="s.meter"
          >
            <div :class="s.meterHead">
              <span :class="s.meterLabel">
                {{ meter.label || meter.meterId }}
                <span v-if="meter.window" :class="s.meterWindow">
                  · {{ formatWindow(meter.window) }}
                </span>
              </span>
              <span
                v-if="meter.status === 'exceeded'"
                :class="[s.statePill, s.stateExhausted]"
              >
                Exceeded
              </span>
              <span
                v-else-if="meter.status === 'warning'"
                :class="[s.statePill, s.stateWarn]"
              >
                Warning
              </span>
            </div>
            <div
              v-if="meterPercent(meter) !== null"
              :class="s.meterTrack"
              role="progressbar"
              :aria-label="`${meter.label || meter.meterId} used`"
              aria-valuemin="0"
              aria-valuemax="100"
              :aria-valuenow="Math.round(clampPercent(meterPercent(meter) ?? 0))"
            >
              <div
                :class="[s.meterFill, meterToneClass(meter)]"
                :style="{
                  width: `${clampPercent(meterPercent(meter) ?? 0)}%`,
                }"
              ></div>
            </div>
            <div :class="s.meterMeta">
              <span>{{ meterSummary(meter) }}</span>
              <span
                v-if="meter.resetsAt"
                :class="s.reset"
                :title="resetTitle(meter.resetsAt)"
              >
                {{ resetLabel(meter.resetsAt) }}
              </span>
            </div>
          </div>
          <a
            v-if="safeUrl(pool.url)"
            :href="safeUrl(pool.url) ?? undefined"
            target="_blank"
            rel="noopener noreferrer"
            :class="s.poolLink"
          >
            Usage page
            <Icon name="external" :size="11" />
          </a>
        </div>
        <div :class="s.updated">{{ updatedLabel }}</div>
      </template>
      <div v-else-if="!quotaSupported" :class="s.muted">
        This harness does not report quota.
      </div>
      <div v-else-if="quotaError" :class="s.error" role="alert">
        {{ quotaError }}
      </div>
      <div v-else-if="loading || refreshing" :class="s.muted">
        Checking quota…
      </div>
      <div v-else :class="s.muted">No quota reported yet.</div>
    </div>
  </div>
</template>
