<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from "vue";
import { skipToken, useMutation, useQuery, useQueryClient } from "@tanstack/vue-query";
import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import { css } from "../../styled-system/css";
import AttachmentCard from "./AttachmentCard.vue";
import Icon from "./Icon.vue";
import NewChatButton from "./NewChatButton.vue";
import UsagePanel from "./UsagePanel.vue";
import {
  api,
  streamAgentAuth,
  streamMessage,
  streamTerminalAuth,
  type Account,
  type AcpAuthMethod,
  type AcpAuthResult,
  type AcpModelState,
  type AgentAuthEvent,
  type AgentEvent,
  type ApiProvider,
  type AttachmentKind,
  type Message,
  type MessagePart,
  type ModelInfo,
  type Status,
  type TerminalAuthEvent,
  type Thread,
  type ThreadDetail,
  type ThreadMetrics,
  type ToolContentPart,
} from "./api";
import { renderMarkdown } from "./markdown";
import { queryKeys } from "./query";

const queryClient = useQueryClient();
const selectedAccountId = ref<string | null>(null);
const selectedThreadId = ref<string | null>(null);
const streaming = ref(false);
const error = ref("");
const draft = ref("");
const messagesEl = ref<HTMLElement | null>(null);
const textareaEl = ref<HTMLTextAreaElement | null>(null);
const sidebarOpen = ref(false);
const view = ref<"chat" | "settings">("chat");
const showJumpToLatest = ref(false);
const activeStreamController = ref<AbortController | null>(null);
const copiedMessageId = ref<string | null>(null);
const addAccountDialog = ref<HTMLDialogElement | null>(null);
const labelInputEl = ref<HTMLInputElement | null>(null);
const themeGridEl = ref<HTMLElement | null>(null);
let copyTimer: ReturnType<typeof setTimeout> | null = null;

type ThemePref = "system" | "light" | "dark";
const themeOptions = [
  { id: "system", label: "System", desc: "Follows your device", icon: "monitor" },
  { id: "light", label: "Light", desc: "Pale gate-room daylight", icon: "sun" },
  { id: "dark", label: "Dark", desc: "Deep-space console", icon: "moon" },
] as const;
const themePref = ref<ThemePref>("system");
let systemDarkQuery: MediaQueryList | null = null;
const themeLabel = computed(
  () =>
    themeOptions.find((option) => option.id === themePref.value)?.label ??
    "System",
);

const showAddAccount = ref(false);
const savingAccount = ref(false);
const formError = ref("");
const detecting = ref(false);
const detectError = ref("");
let detectTimer: ReturnType<typeof setTimeout> | null = null;
let detectSignature = "";

const setupDialog = ref<HTMLDialogElement | null>(null);
const showSetup = ref(false);
const setupAccountId = ref<string | null>(null);
const setupChecking = ref(false);
const setupAuth = ref<AcpAuthResult | null>(null);
const setupError = ref("");
const setupCopied = ref(false);
const setupCopyError = ref("");
let setupCopyTimer: ReturnType<typeof setTimeout> | null = null;

const setupTerminalView = ref(false);
const setupTerminalEl = ref<HTMLDivElement | null>(null);
const setupTerminalMethod = ref<AcpAuthMethod | null>(null);
const setupTerminalSessionId = ref<string | null>(null);
const setupTerminalStatus = ref<"starting" | "running" | "success" | "error">(
  "starting",
);
const setupTerminalError = ref("");
const setupTerminalCommand = ref("");
const setupTerminalExitCode = ref<number | null>(null);
let setupTerminal: Terminal | null = null;
let setupFitAddon: FitAddon | null = null;
let setupTerminalAbort: AbortController | null = null;
let setupTerminalStartController: AbortController | null = null;
let setupTerminalResizeObserver: ResizeObserver | null = null;
let setupTerminalInputQueue = "";
let setupTerminalFlushTimer: ReturnType<typeof setTimeout> | null = null;
let setupTerminalFlushing = false;

const setupKeyMethod = ref<AcpAuthMethod | null>(null);
const setupKeyValue = ref("");
const setupKeyError = ref("");
const setupKeyInputEl = ref<HTMLInputElement | null>(null);

const setupAgentMethod = ref<AcpAuthMethod | null>(null);
const setupAgentPhase = ref<
  "idle" | "starting" | "elicitation" | "waiting" | "error"
>("idle");
const setupAgentError = ref("");
const setupAgentElicitation = ref<{
  elicitationId: string;
  url: string;
  message: string;
} | null>(null);
const setupAgentCopied = ref(false);
let setupAgentCopyTimer: ReturnType<typeof setTimeout> | null = null;
let setupAgentAbort: AbortController | null = null;

const setupLogoutConfirm = ref(false);
const setupLogoutBusy = ref(false);
const setupLogoutError = ref("");

type PendingAttachment = {
  tempId: string;
  id?: string;
  name: string;
  mimeType: string;
  size: number;
  kind: AttachmentKind;
  previewUrl?: string;
  uploading: boolean;
  error?: string;
};
const pendingAttachments = ref<PendingAttachment[]>([]);
const attachmentInputEl = ref<HTMLInputElement | null>(null);
const dragActive = ref(false);
let pendingAttachmentCounter = 0;

const switchDialog = ref<HTMLDialogElement | null>(null);
const showSwitchAccount = ref(false);
const switchTargetId = ref<string | null>(null);
const switching = ref(false);
const switchError = ref("");

const updatingModel = ref(false);
const usageDialog = ref<HTMLDialogElement | null>(null);
const showUsageDialog = ref(false);
const pendingInitialThreadOpen = ref(true);

const form = reactive({
  kind: "acp" as "acp" | "api",
  label: "",
  preset: "claude",
  command: "",
  args: "",
  cwd: "",
  env: "",
  provider: "anthropic" as ApiProvider,
  model: "claude-sonnet-5-5",
  apiKey: "",
  baseUrl: "",
  models: [] as ModelInfo[],
});

const acpPresetChoices = [
  { id: "claude", name: "Claude Code", cmd: "claude-agent-acp" },
  { id: "codex", name: "Codex", cmd: "codex-acp" },
  { id: "omp", name: "omp", cmd: "omp acp" },
  { id: "custom", name: "Custom", cmd: "your command" },
];

function isCustomBaseProvider(provider: ApiProvider): boolean {
  return provider === "anthropic" || provider === "openai";
}

const errorMessage = (err: unknown): string =>
  err instanceof Error ? err.message : String(err);

const statusQuery = useQuery({
  queryKey: queryKeys.status,
  queryFn: () => api.status(),
});
const status = computed<Status>(
  () => statusQuery.data.value ?? { vaultUnlocked: false, vaultExists: false },
);

const accountsQuery = useQuery({
  queryKey: queryKeys.accounts,
  queryFn: () => api.listAccounts(),
});
const accounts = computed<Account[]>(() => accountsQuery.data.value ?? []);
const accountsLoading = computed(() => accountsQuery.isLoading.value);
const accountsError = computed(() =>
  accountsQuery.isError.value ? errorMessage(accountsQuery.error.value) : "",
);

const selectedAccount = computed(
  () => accounts.value.find((a) => a.id === selectedAccountId.value) ?? null,
);
const setupAccount = computed(
  () => accounts.value.find((a) => a.id === setupAccountId.value) ?? null,
);
const setupState = computed(() => setupAuth.value?.state ?? "unknown");
const setupReady = computed(
  () =>
    Boolean(setupAuth.value?.ok) &&
    (setupState.value === "authenticated" ||
      setupState.value === "not_required"),
);
const setupNeedsSignIn = computed(
  () =>
    Boolean(setupAuth.value?.ok) && setupState.value === "unauthenticated",
);
const setupUnknown = computed(
  () =>
    Boolean(setupAuth.value?.ok) &&
    !setupReady.value &&
    !setupNeedsSignIn.value,
);
const setupMethods = computed(() => setupAuth.value?.methods ?? []);
const setupAuthActive = computed(
  () =>
    setupTerminalView.value ||
    setupAgentMethod.value !== null ||
    setupKeyMethod.value !== null ||
    setupLogoutBusy.value,
);
const switchTargets = computed(() =>
  accounts.value.filter((account) => account.id !== selectedAccountId.value),
);
const switchTarget = computed(
  () =>
    accounts.value.find((account) => account.id === switchTargetId.value) ??
    null,
);

const threadsQuery = useQuery(() => {
  const accountId = selectedAccountId.value;
  return {
    queryKey: queryKeys.threads(accountId),
    queryFn: accountId ? () => api.listThreads(accountId) : skipToken,
  };
});
const threads = computed<Thread[]>(() => threadsQuery.data.value ?? []);
const threadsLoading = computed(
  () => Boolean(selectedAccountId.value) && threadsQuery.isLoading.value,
);
const threadsError = computed(() =>
  threadsQuery.isError.value ? errorMessage(threadsQuery.error.value) : "",
);

const threadQuery = useQuery(() => {
  const threadId = selectedThreadId.value;
  return {
    queryKey: queryKeys.thread(threadId),
    queryFn: threadId ? () => api.getThread(threadId) : skipToken,
    staleTime: 0,
  };
});
const messages = computed<Message[]>(() => {
  const data = threadQuery.data.value;
  if (!data || data.thread.id !== selectedThreadId.value) return [];
  return data.messages;
});
const threadLoading = computed(
  () => Boolean(selectedThreadId.value) && threadQuery.isLoading.value,
);
const threadError = computed(() =>
  threadQuery.isError.value && !threadQuery.data.value
    ? errorMessage(threadQuery.error.value)
    : "",
);
const threadFetching = computed(() => threadQuery.isFetching.value);
const threadReady = computed(
  () =>
    Boolean(selectedThreadId.value) &&
    threadQuery.data.value?.thread.id === selectedThreadId.value,
);

const selectedThread = computed<Thread | null>(() => {
  const id = selectedThreadId.value;
  if (!id) return null;
  const detail = threadQuery.data.value;
  if (detail && detail.thread.id === id) return detail.thread;
  return threads.value.find((t) => t.id === id) ?? null;
});

const accountModelsQuery = useQuery(() => {
  const account = selectedAccount.value;
  const accountId = account?.kind === "api" ? account.id : null;
  return {
    queryKey: queryKeys.accountModels(accountId),
    queryFn: accountId ? () => api.accountModels(accountId) : skipToken,
    staleTime: 60_000,
  };
});
const headerModels = computed<ModelInfo[]>(
  () => accountModelsQuery.data.value?.models ?? [],
);

const threadModelQuery = useQuery(() => {
  const account = selectedAccount.value;
  const threadId = account?.kind === "acp" ? selectedThreadId.value : null;
  return {
    queryKey: queryKeys.threadModel(threadId),
    queryFn: threadId ? () => api.getThreadModel(threadId) : skipToken,
  };
});
const acpModel = computed<AcpModelState | null>(() => {
  if (selectedAccount.value?.kind !== "acp" || !selectedThreadId.value) {
    return null;
  }
  return threadModelQuery.data.value?.model ?? null;
});
const acpModelLoading = computed(
  () => Boolean(selectedThreadId.value) && threadModelQuery.isLoading.value,
);

const threadMetricsQuery = useQuery(() => {
  const account = selectedAccount.value;
  const threadId = account?.kind === "acp" ? selectedThreadId.value : null;
  return {
    queryKey: queryKeys.threadMetrics(threadId),
    queryFn: threadId ? () => api.getThreadMetrics(threadId) : skipToken,
  };
});
const currentMetrics = computed<ThreadMetrics | null>(() => {
  if (selectedAccount.value?.kind !== "acp" || !selectedThreadId.value) {
    return null;
  }
  return threadMetricsQuery.data.value?.metrics ?? null;
});
const metricsLoading = computed(
  () => Boolean(selectedThreadId.value) && threadMetricsQuery.isLoading.value,
);
const metricsError = computed(() => {
  if (threadMetricsQuery.isError.value) {
    return errorMessage(threadMetricsQuery.error.value);
  }
  return threadMetricsQuery.data.value?.error ?? "";
});

const refreshMetricsMutation = useMutation({
  mutationFn: (threadId: string) => api.refreshThreadMetrics(threadId),
  onSuccess: (result, threadId) => {
    queryClient.setQueryData(queryKeys.threadMetrics(threadId), result);
  },
  onError: (err, threadId) => {
    queryClient.setQueryData<{ metrics: ThreadMetrics | null; error?: string }>(
      queryKeys.threadMetrics(threadId),
      (old) => ({
        metrics: old?.metrics ?? null,
        error: errorMessage(err),
      }),
    );
  },
});
const metricsRefreshing = computed(() => refreshMetricsMutation.isPending.value);

const switchNeedsCompaction = computed(() =>
  messages.value.some((message) =>
    message.parts.some(
      (part) =>
        (part.type === "text" && part.text.trim().length > 0) ||
        part.type === "tool_call" ||
        part.type === "compaction" ||
        part.type === "error" ||
        part.type === "stopped",
    ),
  ),
);
const setupSignedInLabel = computed(() => {
  const accounts = setupAuth.value?.accounts ?? [];
  const active = accounts.find((entry) => entry.active) ?? accounts[0];
  if (!active) return "";
  return active.description
    ? `${active.label} · ${active.description}`
    : active.label;
});
const envPlaceholder = computed(() => {
  if (form.preset === "codex") return "OPENAI_API_KEY=sk-…";
  if (form.preset === "omp") return "ANTHROPIC_API_KEY=sk-ant-…";
  if (form.preset === "custom") return "API_KEY=…";
  return "ANTHROPIC_API_KEY=sk-ant-…";
});
const accountThreads = computed(() =>
  threads.value.filter((t) => t.accountId === selectedAccountId.value),
);
const acpModelActive = computed(
  () =>
    selectedAccount.value?.kind === "acp" &&
    selectedThreadId.value !== null &&
    acpModel.value !== null,
);
const currentModel = computed(() => {
  if (selectedAccount.value?.kind === "api") {
    return String(selectedAccount.value.config.model ?? "");
  }
  if (acpModelActive.value) return acpModel.value?.currentValue ?? "";
  return "";
});
const headerModelOptions = computed(() => {
  if (selectedAccount.value?.kind === "acp") {
    if (!acpModelActive.value || !acpModel.value) return [];
    const state = acpModel.value;
    const counts = new Map<string, number>();
    for (const option of state.options) {
      const name = option.name || option.value;
      counts.set(name, (counts.get(name) ?? 0) + 1);
    }
    const list = state.options.map((option) => {
      const name = option.name || option.value;
      const duplicate = (counts.get(name) ?? 0) > 1;
      return {
        id: option.value,
        label: duplicate ? `${name} (${option.value})` : name,
        description: option.description ?? null,
      };
    });
    if (
      state.currentValue &&
      !list.some((item) => item.id === state.currentValue)
    ) {
      list.unshift({
        id: state.currentValue,
        label: state.currentValue,
        description: null,
      });
    }
    return list;
  }
  const list = headerModels.value.map((model) => ({
    id: model.id,
    label: model.id,
    description: model.description ?? null,
  }));
  const current = currentModel.value;
  if (current && !list.some((m) => m.id === current)) {
    list.unshift({ id: current, label: current, description: null });
  }
  return list;
});
const acpModelLoadingForCurrent = computed(
  () =>
    selectedAccount.value?.kind === "acp" &&
    selectedThreadId.value !== null &&
    acpModelLoading.value,
);
const modelPickerVisible = computed(
  () =>
    view.value !== "settings" &&
    Boolean(selectedThread.value) &&
    (selectedAccount.value?.kind === "api" ||
      acpModelActive.value ||
      acpModelLoadingForCurrent.value),
);
const metricsActive = computed(
  () =>
    selectedAccount.value?.kind === "acp" && Boolean(selectedThread.value),
);
const contextSummary = computed(() => {
  const usage = currentMetrics.value?.usage;
  if (
    usage &&
    typeof usage.used === "number" &&
    typeof usage.size === "number" &&
    usage.size > 0
  ) {
    const percent = Math.round((usage.used / usage.size) * 100);
    return `${percent}% context`;
  }
  return "Usage";
});
const readyAttachments = computed(() =>
  pendingAttachments.value.filter(
    (item) => Boolean(item.id) && !item.uploading && !item.error,
  ),
);
const uploadingAttachments = computed(() =>
  pendingAttachments.value.some((item) => item.uploading),
);
const canSend = computed(
  () =>
    !streaming.value &&
    !uploadingAttachments.value &&
    !threadLoading.value &&
    !threadError.value &&
    threadReady.value &&
    (draft.value.trim().length > 0 || readyAttachments.value.length > 0),
);
const starterPrompts = computed(() =>
  selectedAccount.value?.kind === "api"
    ? [
        "Search the web for a recent topic",
        "Draft a step-by-step plan",
        "Summarize this into bullet points",
      ]
    : [
        "Explain this codebase",
        "Find and fix a failing test",
        "Review my recent changes",
      ],
);
const vaultLabel = computed(() =>
  status.value.vaultUnlocked
    ? "Unlocked"
    : status.value.vaultExists
      ? "Locked"
      : "Not initialized",
);
const inspectorDetails = computed(() => {
  const rows: Array<{ label: string; value: string }> = [];
  if (selectedThread.value?.acpSessionId) {
    rows.push({ label: "ACP session", value: selectedThread.value.acpSessionId });
  }
  return rows;
});

function initials(label: string): string {
  const words = label.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return "H";
  if (words.length === 1) return words[0]!.slice(0, 2).toUpperCase();
  return `${words[0]![0] ?? ""}${words[1]![0] ?? ""}`.toUpperCase();
}

function formatTime(ts: number): string {
  return new Date(ts).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
  });
}

function timeAgo(ts: number): string {
  const minutes = Math.floor((Date.now() - ts) / 60_000);
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d`;
  return new Date(ts).toLocaleDateString([], { month: "short", day: "numeric" });
}

function toolLedClass(statusValue?: string): string {
  const value = (statusValue ?? "").toLowerCase();
  if (value === "completed" || value === "done" || value === "success") {
    return s.traceLedDone;
  }
  if (
    value === "failed" ||
    value === "error" ||
    value === "denied" ||
    value === "cancelled"
  ) {
    return s.traceLedError;
  }
  if (value === "pending" || value === "in_progress" || value === "running") {
    return s.traceLedRunning;
  }
  return "";
}

function isRunningStatus(statusValue?: string): boolean {
  const value = (statusValue ?? "").toLowerCase();
  return (
    value === "" ||
    value === "pending" ||
    value === "in_progress" ||
    value === "running"
  );
}

const createAccountMutation = useMutation({
  mutationFn: (payload: unknown) => api.createAccount(payload),
  onSuccess: (account) => {
    queryClient.setQueryData<Account[]>(queryKeys.accounts, (old) => [
      ...(old ?? []),
      account,
    ]);
    void queryClient.invalidateQueries({ queryKey: queryKeys.accounts });
  },
});

const deleteAccountMutation = useMutation({
  mutationFn: (id: string) => api.deleteAccount(id),
  onSuccess: (_result, id) => {
    const cachedThreads =
      queryClient.getQueryData<Thread[]>(queryKeys.threads(id)) ?? [];
    for (const thread of cachedThreads) {
      queryClient.removeQueries({ queryKey: queryKeys.thread(thread.id) });
      queryClient.removeQueries({
        queryKey: queryKeys.threadModel(thread.id),
      });
      queryClient.removeQueries({
        queryKey: queryKeys.threadMetrics(thread.id),
      });
    }
    queryClient.removeQueries({ queryKey: queryKeys.threads(id) });
    queryClient.removeQueries({ queryKey: queryKeys.accountModels(id) });
    queryClient.setQueryData<Account[]>(queryKeys.accounts, (old) =>
      old?.filter((account) => account.id !== id) ?? old,
    );
    void queryClient.invalidateQueries({ queryKey: queryKeys.accounts });
    if (selectedAccountId.value === id) {
      selectedAccountId.value = null;
      selectedThreadId.value = null;
    }
  },
});

const updateAccountMutation = useMutation({
  mutationFn: (vars: {
    id: string;
    patch: { model?: string; label?: string };
  }) => api.updateAccount(vars.id, vars.patch),
  onSuccess: (updated) => {
    queryClient.setQueryData<Account[]>(queryKeys.accounts, (old) =>
      old?.map((account) =>
        account.id === updated.id ? updated : account,
      ) ?? old,
    );
    void queryClient.invalidateQueries({ queryKey: queryKeys.accounts });
  },
});

const createThreadMutation = useMutation({
  mutationFn: (accountId: string) => api.createThread(accountId),
  onSuccess: (thread, accountId) => {
    queryClient.setQueryData<Thread[]>(queryKeys.threads(accountId), (old) => [
      thread,
      ...(old ?? []),
    ]);
    queryClient.setQueryData<ThreadDetail>(queryKeys.thread(thread.id), {
      thread,
      messages: [],
    });
    void queryClient.invalidateQueries({
      queryKey: queryKeys.threads(accountId),
    });
  },
});

const deleteThreadMutation = useMutation({
  mutationFn: (vars: { id: string; accountId: string }) =>
    api.deleteThread(vars.id),
  onSuccess: (_result, vars) => {
    queryClient.setQueryData<Thread[]>(
      queryKeys.threads(vars.accountId),
      (old) => old?.filter((thread) => thread.id !== vars.id) ?? old,
    );
    queryClient.removeQueries({ queryKey: queryKeys.thread(vars.id) });
    queryClient.removeQueries({ queryKey: queryKeys.threadModel(vars.id) });
    queryClient.removeQueries({ queryKey: queryKeys.threadMetrics(vars.id) });
    if (selectedThreadId.value === vars.id) selectedThreadId.value = null;
    void queryClient.invalidateQueries({
      queryKey: queryKeys.threads(vars.accountId),
    });
  },
});

const switchThreadAccountMutation = useMutation({
  mutationFn: (vars: {
    threadId: string;
    accountId: string;
    fromAccountId: string;
  }) => api.switchThreadAccount(vars.threadId, vars.accountId),
  onSuccess: (result, vars) => {
    const threadId = result.thread.id;
    queryClient.setQueryData<ThreadDetail>(queryKeys.thread(threadId), {
      thread: result.thread,
      messages: result.messages,
    });
    queryClient.removeQueries({ queryKey: queryKeys.threadModel(threadId) });
    queryClient.removeQueries({ queryKey: queryKeys.threadMetrics(threadId) });
    void queryClient.invalidateQueries({
      queryKey: queryKeys.threads(vars.fromAccountId),
    });
    void queryClient.invalidateQueries({
      queryKey: queryKeys.threads(vars.accountId),
    });
  },
});

const setThreadModelMutation = useMutation({
  mutationFn: (vars: { threadId: string; value: string }) =>
    api.setThreadModel(vars.threadId, vars.value),
  onSuccess: (result, vars) => {
    queryClient.setQueryData(queryKeys.threadModel(vars.threadId), {
      model: result.model,
    });
  },
});

function retryAccounts() {
  void accountsQuery.refetch();
}

function retryThreads() {
  void threadsQuery.refetch();
}

function retryThread() {
  void threadQuery.refetch();
}

function selectAccount(id: string) {
  selectedAccountId.value = id;
  selectedThreadId.value = null;
  error.value = "";
  sidebarOpen.value = false;
}

function selectFromSettings(id: string) {
  if (id !== selectedAccountId.value) selectAccount(id);
  view.value = "chat";
}

function openThread(id: string) {
  selectedThreadId.value = id;
  error.value = "";
  view.value = "chat";
  sidebarOpen.value = false;
  showJumpToLatest.value = false;
  if (threadQuery.data.value?.thread.id === id) {
    void scrollToBottom();
  }
}

async function newThread(accountId?: string) {
  const targetId = accountId ?? selectedAccountId.value;
  if (!targetId) return;
  if (streaming.value && targetId !== selectedAccountId.value) {
    return;
  }
  try {
    if (targetId !== selectedAccountId.value) {
      selectAccount(targetId);
    }
    const thread = await createThreadMutation.mutateAsync(targetId);
    if (selectedAccountId.value !== targetId) return;
    selectedThreadId.value = thread.id;
    error.value = "";
    showJumpToLatest.value = false;
    view.value = "chat";
    sidebarOpen.value = false;
    await nextTick();
    textareaEl.value?.focus();
  } catch (err) {
    error.value = errorMessage(err);
  }
}

async function removeThread(id: string) {
  const thread =
    threads.value.find((t) => t.id === id) ??
    (selectedThread.value?.id === id ? selectedThread.value : null);
  if (
    !confirm(
      `Delete chat "${thread?.title ?? "this chat"}"? This cannot be undone.`,
    )
  ) {
    return;
  }
  const accountId = thread?.accountId ?? selectedAccountId.value;
  if (!accountId) return;
  try {
    await deleteThreadMutation.mutateAsync({ id, accountId });
  } catch (err) {
    error.value = errorMessage(err);
  }
}

async function removeAccount(id: string) {
  const account = accounts.value.find((a) => a.id === id);
  if (
    !confirm(
      `Delete "${account?.label ?? "this account"}" and all of its chats? This cannot be undone.`,
    )
  ) {
    return;
  }
  try {
    await deleteAccountMutation.mutateAsync(id);
  } catch (err) {
    error.value = errorMessage(err);
  }
}

watch(
  () => accountsQuery.data.value,
  (list) => {
    if (!list) return;
    if (list.length === 0) {
      selectedAccountId.value = null;
      selectedThreadId.value = null;
      pendingInitialThreadOpen.value = false;
      return;
    }
    if (
      !selectedAccountId.value ||
      !list.some((account) => account.id === selectedAccountId.value)
    ) {
      selectedAccountId.value = list[0]!.id;
      selectedThreadId.value = null;
    }
  },
  { immediate: true },
);

watch(
  () =>
    [
      threadsQuery.data.value,
      threadsQuery.isError.value,
      selectedAccountId.value,
    ] as const,
  ([list, isError]) => {
    if (!pendingInitialThreadOpen.value || !selectedAccountId.value) return;
    if (isError) {
      pendingInitialThreadOpen.value = false;
      return;
    }
    if (!list) return;
    pendingInitialThreadOpen.value = false;
    if (!selectedThreadId.value && list.length > 0) {
      selectedThreadId.value = list[0]!.id;
    }
  },
  { immediate: true },
);

const initializing = computed(
  () =>
    accountsLoading.value ||
    (pendingInitialThreadOpen.value && !accountsError.value),
);

watch(
  [() => selectedThreadId.value, () => threadQuery.data.value?.thread.id],
  ([id, dataThreadId]) => {
    if (id && dataThreadId === id) {
      showJumpToLatest.value = false;
      void nextTick(() => scrollToBottom());
    }
  },
  { immediate: true },
);

function openAddAccount(kind: "acp" | "api" = "acp") {
  formError.value = "";
  form.kind = kind;
  form.label = "";
  form.preset = "claude";
  form.command = "";
  form.args = "";
  form.cwd = "";
  form.env = "";
  form.provider = "anthropic";
  form.model = "claude-sonnet-5-5";
  form.apiKey = "";
  form.baseUrl = "";
  form.models = [];
  detectError.value = "";
  detecting.value = false;
  detectSignature = "";
  if (detectTimer) clearTimeout(detectTimer);
  showAddAccount.value = true;
  sidebarOpen.value = false;
}

function closeAddAccount() {
  if (savingAccount.value) return;
  showAddAccount.value = false;
}

watch(showAddAccount, async (open) => {
  await nextTick();
  const dialog = addAccountDialog.value;
  if (!dialog) return;
  if (open) {
    if (!dialog.open) dialog.showModal();
    labelInputEl.value?.focus();
  } else if (dialog.open) {
    dialog.close();
  }
});

function onAddAccountDialogClose() {
  if (showAddAccount.value) showAddAccount.value = false;
}

function onAddAccountDialogCancel(event: Event) {
  if (savingAccount.value) event.preventDefault();
}

function onAddAccountBackdropClick(event: MouseEvent) {
  const dialog = addAccountDialog.value;
  if (!dialog || event.target !== dialog) return;
  const rect = dialog.getBoundingClientRect();
  const inside =
    event.clientX >= rect.left &&
    event.clientX <= rect.right &&
    event.clientY >= rect.top &&
    event.clientY <= rect.bottom;
  if (!inside) closeAddAccount();
}

function openAcpSetup(account: Account) {
  if (account.kind !== "acp") return;
  resetSetupAuthUi();
  setupAccountId.value = account.id;
  setupAuth.value = null;
  setupError.value = "";
  setupCopied.value = false;
  setupCopyError.value = "";
  showSetup.value = true;
  sidebarOpen.value = false;
  void checkSetupAuth();
}

function closeAcpSetup() {
  resetSetupAuthUi();
  showSetup.value = false;
}

function onSetupDialogCancel(event: Event) {
  if (setupAuthActive.value) event.preventDefault();
}

function onSetupDialogKeydown(event: KeyboardEvent) {
  if (event.key === "Escape" && setupAuthActive.value) {
    event.preventDefault();
  }
}

watch(showSetup, async (open) => {
  await nextTick();
  const dialog = setupDialog.value;
  if (!dialog) return;
  if (open) {
    if (!dialog.open) dialog.showModal();
  } else if (dialog.open) {
    dialog.close();
  }
});

function onSetupDialogClose() {
  if (showSetup.value) showSetup.value = false;
  resetSetupAuthUi();
  setupAccountId.value = null;
  setupAuth.value = null;
  setupError.value = "";
  setupCopyError.value = "";
}

function onSetupBackdropClick(event: MouseEvent) {
  const dialog = setupDialog.value;
  if (!dialog || event.target !== dialog) return;
  const rect = dialog.getBoundingClientRect();
  const inside =
    event.clientX >= rect.left &&
    event.clientX <= rect.right &&
    event.clientY >= rect.top &&
    event.clientY <= rect.bottom;
  if (!inside) closeAcpSetup();
}

async function checkSetupAuth() {
  const id = setupAccountId.value;
  if (!id) return;
  setupChecking.value = true;
  setupError.value = "";
  try {
    const result = await api.checkAcpAuth(id);
    if (setupAccountId.value !== id) return;
    setupAuth.value = result;
    if (!result.ok) {
      setupError.value = result.error ?? "Could not check this harness.";
    }
  } catch (err) {
    if (setupAccountId.value !== id) return;
    setupAuth.value = null;
    setupError.value = err instanceof Error ? err.message : String(err);
  } finally {
    if (setupAccountId.value === id) setupChecking.value = false;
  }
}

async function copySetupCommand() {
  const command = setupAccount.value?.setup?.loginCommand;
  if (!command) return;
  setupCopyError.value = "";
  try {
    await writeClipboard(command);
    setupCopied.value = true;
    if (setupCopyTimer) clearTimeout(setupCopyTimer);
    setupCopyTimer = setTimeout(() => {
      setupCopied.value = false;
    }, 1800);
  } catch {
    setupCopyError.value =
      "Could not copy automatically — select the command and copy it.";
  }
}

function isDarkThemeActive(): boolean {
  return (
    themePref.value === "dark" ||
    (themePref.value === "system" && Boolean(systemDarkQuery?.matches))
  );
}

function setupTerminalTheme() {
  return isDarkThemeActive()
    ? {
        background: "#070b10",
        foreground: "#eef3f6",
        cursor: "#52d6e6",
        cursorAccent: "#070b10",
        selectionBackground: "#152230",
        black: "#0b1219",
        red: "#ff8b7c",
        green: "#86e0b4",
        yellow: "#f6c98a",
        blue: "#8cc8ff",
        magenta: "#d6a8ff",
        cyan: "#52d6e6",
        white: "#eef3f6",
        brightBlack: "#526a7a",
        brightRed: "#ffb0a6",
        brightGreen: "#b4f0d0",
        brightYellow: "#ffe0b0",
        brightBlue: "#b6dcff",
        brightMagenta: "#e6c8ff",
        brightCyan: "#8ceaf5",
        brightWhite: "#ffffff",
      }
    : {
        background: "#ffffff",
        foreground: "#0b1a24",
        cursor: "#0a6e80",
        cursorAccent: "#ffffff",
        selectionBackground: "#d7e9f2",
        black: "#0b1a24",
        red: "#b3261e",
        green: "#0f7a4a",
        yellow: "#8a5214",
        blue: "#1d5f9e",
        magenta: "#6b3fa0",
        cyan: "#0a6e80",
        white: "#e6eff5",
        brightBlack: "#526a7a",
        brightRed: "#d94a40",
        brightGreen: "#1c9a62",
        brightYellow: "#c9781f",
        brightBlue: "#2e7bc4",
        brightMagenta: "#8a5cc4",
        brightCyan: "#22b3c7",
        brightWhite: "#ffffff",
      };
}

function base64ToBytes(data: string): Uint8Array {
  if (!data) return new Uint8Array();
  const binary = atob(data);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function disposeSetupTerminal() {
  if (setupTerminalFlushTimer) {
    clearTimeout(setupTerminalFlushTimer);
    setupTerminalFlushTimer = null;
  }
  setupTerminalInputQueue = "";
  setupTerminalFlushing = false;
  setupTerminalAbort?.abort();
  setupTerminalAbort = null;
  setupTerminalStartController?.abort();
  setupTerminalStartController = null;
  setupTerminalResizeObserver?.disconnect();
  setupTerminalResizeObserver = null;
  try {
    setupFitAddon?.dispose();
  } catch {
    // ignore
  }
  setupFitAddon = null;
  try {
    setupTerminal?.dispose();
  } catch {
    // ignore
  }
  setupTerminal = null;
  const sessionId = setupTerminalSessionId.value;
  const accountId = setupAccountId.value;
  if (sessionId && accountId) {
    void api.stopTerminalAuth(accountId, sessionId).catch(() => {});
  }
  setupTerminalSessionId.value = null;
}

function cancelAgentAuth() {
  setupAgentAbort?.abort();
  setupAgentAbort = null;
  const accountId = setupAccountId.value;
  const elicitation = setupAgentElicitation.value;
  if (accountId && elicitation) {
    void api
      .respondElicitation(accountId, elicitation.elicitationId, "cancel")
      .catch(() => {});
  }
  if (setupAgentCopyTimer) {
    clearTimeout(setupAgentCopyTimer);
    setupAgentCopyTimer = null;
  }
  setupAgentElicitation.value = null;
  setupAgentMethod.value = null;
  setupAgentPhase.value = "idle";
  setupAgentError.value = "";
  setupAgentCopied.value = false;
}

function resetSetupAuthUi() {
  disposeSetupTerminal();
  cancelAgentAuth();
  setupTerminalView.value = false;
  setupTerminalMethod.value = null;
  setupTerminalStatus.value = "starting";
  setupTerminalError.value = "";
  setupTerminalCommand.value = "";
  setupTerminalExitCode.value = null;
  setupKeyMethod.value = null;
  setupKeyValue.value = "";
  setupKeyError.value = "";
  setupLogoutConfirm.value = false;
  setupLogoutBusy.value = false;
  setupLogoutError.value = "";
}

function queueTerminalInput(data: string) {
  setupTerminalInputQueue += data;
  if (setupTerminalFlushTimer) return;
  setupTerminalFlushTimer = setTimeout(() => {
    setupTerminalFlushTimer = null;
    void flushTerminalInput();
  }, 20);
}

async function flushTerminalInput() {
  if (setupTerminalFlushing) return;
  setupTerminalFlushing = true;
  try {
    while (setupTerminalInputQueue) {
      const accountId = setupAccountId.value;
      const sessionId = setupTerminalSessionId.value;
      if (!accountId || !sessionId) {
        setupTerminalInputQueue = "";
        break;
      }
      const chunk = setupTerminalInputQueue;
      setupTerminalInputQueue = "";
      try {
        await api.sendTerminalInput(accountId, sessionId, chunk);
      } catch {
        // The exit status will surface the failure.
      }
    }
  } finally {
    setupTerminalFlushing = false;
  }
}

async function mountSetupTerminal() {
  await nextTick();
  const host = setupTerminalEl.value;
  if (!host || setupTerminal) return;
  const terminal = new Terminal({
    cursorBlink: true,
    fontFamily:
      '"Geist Mono Variable", ui-monospace, SFMono-Regular, Menlo, monospace',
    fontSize: 13,
    lineHeight: 1.25,
    scrollback: 2000,
    theme: setupTerminalTheme(),
  });
  const fit = new FitAddon();
  terminal.loadAddon(fit);
  terminal.open(host);
  setupTerminal = terminal;
  setupFitAddon = fit;
  fit.fit();
  terminal.focus();
  terminal.onData((data) => queueTerminalInput(data));
  setupTerminalResizeObserver = new ResizeObserver(() => {
    if (!setupTerminal || !setupFitAddon) return;
    try {
      setupFitAddon.fit();
    } catch {
      return;
    }
    const sessionId = setupTerminalSessionId.value;
    const accountId = setupAccountId.value;
    if (sessionId && accountId) {
      void api
        .resizeTerminalAuth(
          accountId,
          sessionId,
          setupTerminal.cols,
          setupTerminal.rows,
        )
        .catch(() => {});
    }
  });
  setupTerminalResizeObserver.observe(host);
}

async function refreshSetupAuthAfterAuth() {
  const id = setupAccountId.value;
  if (!id) return;
  try {
    const result = await api.checkAcpAuth(id);
    if (setupAccountId.value !== id) return;
    setupAuth.value = result;
    setupError.value = result.ok
      ? ""
      : (result.error ?? "Could not check this harness.");
  } catch {
    // Leave the existing status in place; Check again retries.
  }
}

function handleTerminalExit(code: number | null, signal: string | null) {
  setupTerminalExitCode.value = code;
  if (code === 0) {
    setupTerminalStatus.value = "success";
    setupTerminalError.value = "";
    void refreshSetupAuthAfterAuth();
  } else {
    setupTerminalStatus.value = "error";
    setupTerminalError.value = signal
      ? `Sign-in process stopped by ${signal}.`
      : `Sign-in process exited with code ${code ?? "unknown"}.`;
  }
}

async function startTerminalAuth(method: AcpAuthMethod) {
  const accountId = setupAccountId.value;
  if (!accountId) return;
  resetSetupAuthUi();
  setupTerminalMethod.value = method;
  setupTerminalView.value = true;
  setupTerminalStatus.value = "starting";
  setupTerminalError.value = "";
  setupTerminalCommand.value = method.commandPreview ?? "";
  await mountSetupTerminal();
  const terminal = setupTerminal;
  const cols = terminal?.cols ?? 80;
  const rows = terminal?.rows ?? 24;
  const controller = new AbortController();
  setupTerminalStartController = controller;
  try {
    const started = await api.startTerminalAuth(
      accountId,
      method.id,
      cols,
      rows,
      controller.signal,
    );
    if (
      setupTerminalStartController !== controller ||
      setupAccountId.value !== accountId ||
      !setupTerminalView.value
    ) {
      void api.stopTerminalAuth(accountId, started.sessionId).catch(() => {});
      return;
    }
    setupTerminalStartController = null;
    setupTerminalSessionId.value = started.sessionId;
    setupTerminalCommand.value = started.commandPreview;
    setupTerminalStatus.value = "running";
    if (terminal && (terminal.cols !== started.cols || terminal.rows !== started.rows)) {
      void api
        .resizeTerminalAuth(accountId, started.sessionId, terminal.cols, terminal.rows)
        .catch(() => {});
    }
    terminal?.focus();
    const abort = new AbortController();
    setupTerminalAbort = abort;
    try {
      await streamTerminalAuth(
        accountId,
        started.sessionId,
        (event: TerminalAuthEvent) => {
          if (event.type === "snapshot") {
            const bytes = base64ToBytes(event.data);
            if (bytes.length) setupTerminal?.write(bytes);
          } else if (event.type === "data") {
            setupTerminal?.write(base64ToBytes(event.data));
          } else if (event.type === "exit") {
            handleTerminalExit(event.code, event.signal);
          }
        },
        abort.signal,
      );
      if (!abort.signal.aborted && setupTerminalStatus.value === "running") {
        setupTerminalStatus.value = "error";
        setupTerminalError.value =
          "The connection to the sign-in terminal ended unexpectedly.";
      }
    } catch (err) {
      if (!abort.signal.aborted) {
        setupTerminalStatus.value = "error";
        setupTerminalError.value =
          err instanceof Error ? err.message : String(err);
      }
    }
  } catch (err) {
    if (controller.signal.aborted) return;
    setupTerminalStartController = null;
    setupTerminalStatus.value = "error";
    setupTerminalError.value =
      err instanceof Error ? err.message : String(err);
  }
}

function cancelTerminalAuth() {
  disposeSetupTerminal();
  setupTerminalView.value = false;
  setupTerminalMethod.value = null;
  setupTerminalStatus.value = "starting";
  setupTerminalError.value = "";
  setupTerminalCommand.value = "";
  setupTerminalExitCode.value = null;
}

function retryTerminalAuth() {
  const method = setupTerminalMethod.value;
  if (!method) {
    cancelTerminalAuth();
    return;
  }
  void startTerminalAuth(method);
}

async function finishTerminalAuth() {
  const accountId = setupAccountId.value;
  disposeSetupTerminal();
  setupTerminalView.value = false;
  setupTerminalMethod.value = null;
  setupTerminalStatus.value = "starting";
  setupTerminalError.value = "";
  setupTerminalCommand.value = "";
  setupTerminalExitCode.value = null;
  if (!accountId) return;
  await refreshSetupAuthAfterAuth();
}

function startAgentAuth(method: AcpAuthMethod, apiKey?: string) {
  const accountId = setupAccountId.value;
  if (!accountId) return;
  cancelAgentAuth();
  setupKeyMethod.value = null;
  setupKeyValue.value = "";
  setupKeyError.value = "";
  setupAgentMethod.value = method;
  setupAgentPhase.value = "starting";
  setupAgentError.value = "";
  setupAgentElicitation.value = null;
  setupAgentCopied.value = false;
  const controller = new AbortController();
  setupAgentAbort = controller;
  void (async () => {
    try {
      await streamAgentAuth(
        accountId,
        apiKey ? { methodId: method.id, apiKey } : { methodId: method.id },
        (event: AgentAuthEvent) => {
          if (setupAgentAbort !== controller) return;
          if (event.type === "elicitation") {
            setupAgentElicitation.value = {
              elicitationId: event.elicitationId,
              url: event.url,
              message: event.message,
            };
            setupAgentPhase.value = "elicitation";
          } else if (event.type === "elicitation_complete") {
            if (
              setupAgentElicitation.value?.elicitationId ===
              event.elicitationId
            ) {
              setupAgentElicitation.value = null;
              if (
                setupAgentPhase.value === "elicitation" ||
                setupAgentPhase.value === "waiting"
              ) {
                setupAgentPhase.value = "waiting";
              }
            }
          } else if (event.type === "done") {
            setupAuth.value = event.auth;
            setupError.value = event.auth.ok
              ? ""
              : (event.auth.error ?? "Sign-in did not complete.");
            setupAgentMethod.value = null;
            setupAgentPhase.value = "idle";
            setupAgentElicitation.value = null;
            setupAgentError.value = "";
            setupAgentAbort = null;
          } else if (event.type === "error") {
            setupAgentPhase.value = "error";
            setupAgentError.value = event.message;
            setupAgentElicitation.value = null;
          }
        },
        controller.signal,
      );
      if (
        setupAgentAbort === controller &&
        setupAgentPhase.value !== "idle" &&
        setupAgentPhase.value !== "error"
      ) {
        setupAgentPhase.value = "error";
        setupAgentError.value = "Sign-in ended unexpectedly. Try again.";
      }
    } catch (err) {
      if (controller.signal.aborted) return;
      if (setupAgentAbort === controller) {
        setupAgentPhase.value = "error";
        setupAgentError.value =
          err instanceof Error ? err.message : String(err);
        setupAgentElicitation.value = null;
      }
    }
  })();
}

function openExternalUrl(url: string) {
  window.open(url, "_blank", "noopener,noreferrer");
}

async function acceptAgentElicitation() {
  const accountId = setupAccountId.value;
  const elicitation = setupAgentElicitation.value;
  if (!accountId || !elicitation) return;
  openExternalUrl(elicitation.url);
  setupAgentPhase.value = "waiting";
  try {
    await api.respondElicitation(
      accountId,
      elicitation.elicitationId,
      "accept",
    );
  } catch (err) {
    setupAgentPhase.value = "error";
    setupAgentError.value =
      err instanceof Error ? err.message : String(err);
  }
}

async function copyAgentLink() {
  const url = setupAgentElicitation.value?.url;
  if (!url) return;
  try {
    await writeClipboard(url);
    setupAgentCopied.value = true;
    if (setupAgentCopyTimer) clearTimeout(setupAgentCopyTimer);
    setupAgentCopyTimer = setTimeout(() => {
      setupAgentCopied.value = false;
    }, 1800);
  } catch {
    // The URL is visible and selectable.
  }
}

function openApiKeyForm(method: AcpAuthMethod) {
  setupKeyMethod.value = method;
  setupKeyValue.value = "";
  setupKeyError.value = "";
  void nextTick(() => setupKeyInputEl.value?.focus());
}

function cancelKeyForm() {
  setupKeyMethod.value = null;
  setupKeyValue.value = "";
  setupKeyError.value = "";
}

function submitApiKey() {
  const method = setupKeyMethod.value;
  if (!method) return;
  const key = setupKeyValue.value.trim();
  if (!key) {
    setupKeyError.value = "Enter an API key to continue.";
    setupKeyInputEl.value?.focus();
    return;
  }
  setupKeyError.value = "";
  startAgentAuth(method, key);
}

function chooseAuthMethod(method: AcpAuthMethod) {
  if (method.type === "terminal") {
    void startTerminalAuth(method);
    return;
  }
  if (method.apiKeyProvider || method.id === "api-key") {
    openApiKeyForm(method);
    return;
  }
  startAgentAuth(method);
}

function methodBadge(method: AcpAuthMethod): string {
  if (method.type === "terminal") return "Terminal";
  if (method.apiKeyProvider || method.id === "api-key") return "API key";
  return "In Harlan";
}

function methodIcon(method: AcpAuthMethod): string {
  if (method.type === "terminal") return "terminal";
  if (method.apiKeyProvider || method.id === "api-key") return "key";
  return "spark";
}

function formatMethodEnv(method: AcpAuthMethod | null): string {
  if (!method?.env) return "";
  return Object.entries(method.env)
    .map(([key, value]) => `${key}=${value}`)
    .join(" ");
}

async function confirmSetupLogout() {
  const accountId = setupAccountId.value;
  if (!accountId) return;
  setupLogoutBusy.value = true;
  setupLogoutError.value = "";
  try {
    const result = await api.logoutAcpAuth(accountId);
    if (setupAccountId.value !== accountId) return;
    setupAuth.value = result;
    setupError.value = result.ok
      ? ""
      : (result.error ?? "Could not sign out.");
    setupLogoutConfirm.value = false;
  } catch (err) {
    if (setupAccountId.value === accountId) {
      setupLogoutError.value =
        err instanceof Error ? err.message : String(err);
    }
  } finally {
    if (setupAccountId.value === accountId) setupLogoutBusy.value = false;
  }
}

function openSwitchAccount() {
  if (
    !selectedThread.value ||
    !selectedAccount.value ||
    streaming.value ||
    threadLoading.value ||
    !threadReady.value
  ) {
    return;
  }
  switchTargetId.value = null;
  switchError.value = "";
  switching.value = false;
  showSwitchAccount.value = true;
  sidebarOpen.value = false;
}

function closeSwitchAccount() {
  if (switching.value) return;
  showSwitchAccount.value = false;
}

watch(showSwitchAccount, async (open) => {
  await nextTick();
  const dialog = switchDialog.value;
  if (!dialog) return;
  if (open) {
    if (!dialog.open) dialog.showModal();
  } else if (dialog.open) {
    dialog.close();
  }
});

function onSwitchDialogClose() {
  if (showSwitchAccount.value) showSwitchAccount.value = false;
  if (!switching.value) switchError.value = "";
}

function onSwitchDialogCancel(event: Event) {
  if (switching.value) event.preventDefault();
}

function onSwitchDialogKeydown(event: KeyboardEvent) {
  if (event.key === "Escape" && switching.value) {
    event.preventDefault();
    event.stopPropagation();
  }
}

function onSwitchBackdropClick(event: MouseEvent) {
  if (switching.value) return;
  const dialog = switchDialog.value;
  if (!dialog || event.target !== dialog) return;
  const rect = dialog.getBoundingClientRect();
  const inside =
    event.clientX >= rect.left &&
    event.clientX <= rect.right &&
    event.clientY >= rect.top &&
    event.clientY <= rect.bottom;
  if (!inside) closeSwitchAccount();
}

function openUsageDialog() {
  showUsageDialog.value = true;
}

function closeUsageDialog() {
  showUsageDialog.value = false;
}

watch(showUsageDialog, async (open) => {
  await nextTick();
  const dialog = usageDialog.value;
  if (!dialog) return;
  if (open) {
    if (!dialog.open) dialog.showModal();
  } else if (dialog.open) {
    dialog.close();
  }
});

function onUsageDialogClose() {
  showUsageDialog.value = false;
}

function onUsageDialogBackdropClick(event: MouseEvent) {
  const dialog = usageDialog.value;
  if (!dialog || event.target !== dialog) return;
  const rect = dialog.getBoundingClientRect();
  const inside =
    event.clientX >= rect.left &&
    event.clientX <= rect.right &&
    event.clientY >= rect.top &&
    event.clientY <= rect.bottom;
  if (!inside) closeUsageDialog();
}

async function confirmSwitchAccount() {
  const thread = selectedThread.value;
  const target = switchTarget.value;
  if (!thread || !target || switching.value) return;
  switching.value = true;
  switchError.value = "";
  try {
    const result = await switchThreadAccountMutation.mutateAsync({
      threadId: thread.id,
      accountId: target.id,
      fromAccountId: thread.accountId,
    });
    selectedAccountId.value = target.id;
    selectedThreadId.value = result.thread.id;
    error.value = "";
    showJumpToLatest.value = false;
    view.value = "chat";
    sidebarOpen.value = false;
    showSwitchAccount.value = false;
    await nextTick();
    await scrollToBottom();
  } catch (err) {
    switchError.value = errorMessage(err);
  } finally {
    switching.value = false;
  }
}

function splitArgs(input: string): string[] | null {
  const args: string[] = [];
  let current = "";
  let quote: '"' | "'" | null = null;
  let escaped = false;
  let hasToken = false;
  for (const ch of input.trim()) {
    if (escaped) {
      current += ch;
      escaped = false;
      hasToken = true;
      continue;
    }
    if (quote) {
      if (ch === quote) {
        quote = null;
        continue;
      }
      if (ch === "\\" && quote === '"') {
        escaped = true;
        continue;
      }
      current += ch;
      hasToken = true;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      hasToken = true;
      continue;
    }
    if (ch === "\\") {
      escaped = true;
      hasToken = true;
      continue;
    }
    if (/\s/.test(ch)) {
      if (hasToken) {
        args.push(current);
        current = "";
        hasToken = false;
      }
      continue;
    }
    current += ch;
    hasToken = true;
  }
  if (quote || escaped) return null;
  if (hasToken) args.push(current);
  return args;
}

function parseEnv(
  input: string,
): { env: Record<string, string> } | { error: string } {
  const env: Record<string, string> = {};
  for (const rawLine of input.split("\n")) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const index = line.indexOf("=");
    if (index <= 0) {
      return {
        error: `Invalid environment line "${line.slice(0, 40)}" — use KEY=VALUE.`,
      };
    }
    const key = line.slice(0, index).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) {
      return {
        error: `Invalid environment variable name "${key.slice(0, 30)}".`,
      };
    }
    let value = line.slice(index + 1).trim();
    if (
      value.length >= 2 &&
      ((value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'")))
    ) {
      value = value.slice(1, -1);
    }
    env[key] = value;
  }
  return { env };
}

function pickDefaultModel(models: ModelInfo[], provider: ApiProvider): string {
  const ids = models.map((m) => m.id);
  if (provider === "anthropic") {
    return ids.find((id) => id.includes("sonnet")) ?? ids[0] ?? "";
  }
  const nonChat =
    /embed|tts|whisper|dall-e|moderation|audio|realtime|image|transcribe|search|davinci|babbage/i;
  return ids.find((id) => !nonChat.test(id)) ?? ids[0] ?? "";
}

async function detectModels(force = false) {
  if (form.kind !== "api") return;
  const apiKey = form.apiKey.trim();
  if (!apiKey) {
    form.models = [];
    detectError.value = "";
    detectSignature = "";
    detecting.value = false;
    return;
  }
  const baseUrl = isCustomBaseProvider(form.provider) ? form.baseUrl.trim() : "";
  const signature = `${form.provider}|${baseUrl}|${apiKey}`;
  if (!force && signature === detectSignature) return;
  detectSignature = signature;
  detecting.value = true;
  detectError.value = "";
  try {
    const { models } = await api.detectModels({
      provider: form.provider,
      apiKey,
      baseUrl: baseUrl || undefined,
    });
    if (signature !== detectSignature) return;
    form.models = models;
    if (models.length > 0 && !models.some((m) => m.id === form.model)) {
      form.model = pickDefaultModel(models, form.provider);
    }
  } catch (err) {
    if (signature !== detectSignature) return;
    form.models = [];
    detectError.value = err instanceof Error ? err.message : String(err);
  } finally {
    if (signature === detectSignature) detecting.value = false;
  }
}

watch(
  () => [form.kind, form.provider, form.apiKey, form.baseUrl],
  () => {
    if (!showAddAccount.value || form.kind !== "api") return;
    if (detectTimer) clearTimeout(detectTimer);
    detectTimer = setTimeout(() => {
      void detectModels();
    }, 500);
  },
);

function refreshThreadMetrics() {
  const threadId = selectedThreadId.value;
  if (!threadId) return;
  refreshMetricsMutation.mutate(threadId);
}

function applyLiveMetrics(
  threadId: string,
  patch: Partial<ThreadMetrics>,
): void {
  void queryClient.cancelQueries({
    queryKey: queryKeys.threadMetrics(threadId),
  });
  queryClient.setQueryData<{ metrics: ThreadMetrics | null; error?: string }>(
    queryKeys.threadMetrics(threadId),
    (old) => {
      const base: ThreadMetrics = old?.metrics ?? {
        usage: null,
        quota: null,
        quotaSupported: false,
        quotaError: null,
      };
      return { metrics: { ...base, ...patch }, error: "" };
    },
  );
}

async function onModelChange(event: Event) {
  const select = event.target as HTMLSelectElement;
  const account = selectedAccount.value;
  if (!account) return;
  const model = select.value;
  if (account.kind === "api") {
    if (!model || model === currentModel.value) return;
    updatingModel.value = true;
    error.value = "";
    try {
      await updateAccountMutation.mutateAsync({
        id: account.id,
        patch: { model },
      });
    } catch (err) {
      error.value = errorMessage(err);
      select.value = currentModel.value;
    } finally {
      updatingModel.value = false;
    }
    return;
  }
  const thread = selectedThread.value;
  if (
    !thread ||
    !acpModelActive.value ||
    !model ||
    model === acpModel.value?.currentValue
  ) {
    select.value = currentModel.value;
    return;
  }
  updatingModel.value = true;
  error.value = "";
  try {
    await setThreadModelMutation.mutateAsync({
      threadId: thread.id,
      value: model,
    });
  } catch (err) {
    error.value = errorMessage(err);
    select.value = acpModel.value?.currentValue ?? "";
  } finally {
    updatingModel.value = false;
  }
}

async function submitAccount() {
  formError.value = "";
  if (!form.label.trim()) {
    formError.value = "Label is required";
    return;
  }
  let payload: Record<string, unknown>;
  if (form.kind === "acp") {
    const config: Record<string, unknown> = { preset: form.preset };
    if (form.preset === "custom") {
      if (!form.command.trim()) {
        formError.value = "Command is required for a custom ACP account";
        return;
      }
      const args = splitArgs(form.args);
      if (args === null) {
        formError.value = "Arguments have an unmatched quote";
        return;
      }
      config.command = form.command.trim();
      config.args = args;
    }
    if (form.cwd.trim()) config.cwd = form.cwd.trim();
    const parsedEnv = parseEnv(form.env);
    if ("error" in parsedEnv) {
      formError.value = parsedEnv.error;
      return;
    }
    if (Object.keys(parsedEnv.env).length > 0) {
      config.env = parsedEnv.env;
    }
    payload = { kind: "acp", label: form.label.trim(), config };
  } else {
    if (!form.model.trim()) {
      formError.value = "Model is required";
      return;
    }
    if (!form.apiKey.trim()) {
      formError.value = "API key is required";
      return;
    }
    const config: Record<string, unknown> = {
      provider: form.provider,
      model: form.model.trim(),
    };
    if (isCustomBaseProvider(form.provider) && form.baseUrl.trim()) {
      config.baseUrl = form.baseUrl.trim();
    }
    payload = {
      kind: "api",
      label: form.label.trim(),
      config,
      apiKey: form.apiKey.trim(),
    };
  }

  savingAccount.value = true;
  try {
    const account = await createAccountMutation.mutateAsync(payload);
    showAddAccount.value = false;
    selectAccount(account.id);
    view.value = "chat";
    if (account.kind === "acp") {
      await nextTick();
      openAcpSetup(account);
    }
  } catch (err) {
    formError.value = errorMessage(err);
  } finally {
    savingAccount.value = false;
  }
}

function pretty(value: unknown): string {
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

function findTool(parts: MessagePart[], toolCallId: string) {
  for (let i = parts.length - 1; i >= 0; i--) {
    const part = parts[i];
    if (part && part.type === "tool_call" && part.toolCallId === toolCallId) {
      return part;
    }
  }
  return undefined;
}

function applyEvent(parts: MessagePart[], event: AgentEvent) {
  switch (event.type) {
    case "text.delta": {
      const last = parts[parts.length - 1];
      if (last && last.type === "text") last.text += event.text;
      else parts.push({ type: "text", text: event.text });
      break;
    }
    case "thought.delta": {
      const last = parts[parts.length - 1];
      if (last && last.type === "thought") last.text += event.text;
      else parts.push({ type: "thought", text: event.text });
      break;
    }
    case "tool_call": {
      parts.push({
        type: "tool_call",
        toolCallId: event.toolCallId,
        title: event.title,
        name: event.name,
        kind: event.kind,
        status: event.status ?? "pending",
        input: event.input,
        content: Array.isArray(event.content)
          ? (event.content as ToolContentPart[])
          : undefined,
      });
      break;
    }
    case "tool_update": {
      const tool = findTool(parts, event.toolCallId);
      if (tool) {
        if (event.status) tool.status = event.status;
        if (event.output !== undefined) tool.output = event.output;
        if (event.content !== undefined) {
          tool.content = event.content as ToolContentPart[];
        }
      }
      break;
    }
    case "tool_result": {
      const tool = findTool(parts, event.toolCallId);
      if (tool) {
        tool.status = "completed";
        tool.output = event.output;
        if (tool.input === undefined && event.input !== undefined) {
          tool.input = event.input;
        }
        if (event.name) tool.name = event.name;
        if (event.content !== undefined) {
          tool.content = event.content as ToolContentPart[];
        }
      } else {
        parts.push({
          type: "tool_call",
          toolCallId: event.toolCallId,
          title: event.name,
          name: event.name,
          status: "completed",
          input: event.input,
          output: event.output,
          content: Array.isArray(event.content)
            ? (event.content as ToolContentPart[])
            : undefined,
        });
      }
      break;
    }
    case "attachment": {
      parts.push(event.attachment);
      break;
    }
    case "link": {
      parts.push(event.link);
      break;
    }
    case "error": {
      parts.push({ type: "error", message: event.message });
      break;
    }
    default:
      break;
  }
}

function formatBytes(size: number): string {
  if (!Number.isFinite(size) || size < 0) return "";
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
}

function kindForFile(file: File): AttachmentKind {
  const mime = (file.type || "").toLowerCase();
  if (mime.startsWith("image/")) return "image";
  if (mime.startsWith("audio/")) return "audio";
  if (mime.startsWith("video/")) return "video";
  if (!mime) {
    const ext = file.name.toLowerCase().split(".").pop() ?? "";
    if (["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "avif"].includes(ext)) {
      return "image";
    }
    if (["mp3", "wav", "ogg", "m4a", "flac"].includes(ext)) return "audio";
    if (["mp4", "webm", "mov"].includes(ext)) return "video";
  }
  return "file";
}

function openAttachmentPicker() {
  if (!selectedThreadId.value) return;
  attachmentInputEl.value?.click();
}

function onAttachmentInputChange(event: Event) {
  const input = event.target as HTMLInputElement;
  const files = input.files ? [...input.files] : [];
  input.value = "";
  if (files.length > 0) void addAttachmentFiles(files);
}

function onComposerPaste(event: ClipboardEvent) {
  const files = event.clipboardData?.files;
  if (files && files.length > 0) {
    event.preventDefault();
    void addAttachmentFiles([...files]);
  }
}

function onComposerDrop(event: DragEvent) {
  dragActive.value = false;
  const files = event.dataTransfer?.files;
  if (files && files.length > 0) {
    void addAttachmentFiles([...files]);
  }
}

async function addAttachmentFiles(files: File[]) {
  const threadId = selectedThreadId.value;
  if (!threadId) return;
  for (const file of files) {
    const tempId = `pending-${Date.now()}-${++pendingAttachmentCounter}`;
    const kind = kindForFile(file);
    const previewUrl =
      kind === "image" ? URL.createObjectURL(file) : undefined;
    pendingAttachments.value.push({
      tempId,
      name: file.name || "pasted-file",
      mimeType: file.type || "application/octet-stream",
      size: file.size,
      kind,
      previewUrl,
      uploading: true,
    });
    try {
      const attachment = await api.uploadAttachment(threadId, file);
      if (selectedThreadId.value !== threadId) {
        void api.deleteAttachment(attachment.id).catch(() => {});
        if (previewUrl) URL.revokeObjectURL(previewUrl);
        pendingAttachments.value = pendingAttachments.value.filter(
          (item) => item.tempId !== tempId,
        );
        continue;
      }
      const item = pendingAttachments.value.find(
        (entry) => entry.tempId === tempId,
      );
      if (!item) {
        void api.deleteAttachment(attachment.id).catch(() => {});
        if (previewUrl) URL.revokeObjectURL(previewUrl);
        continue;
      }
      item.id = attachment.id;
      item.name = attachment.name;
      item.mimeType = attachment.mimeType;
      item.size = attachment.size;
      item.kind = attachment.kind;
      item.uploading = false;
      item.error = undefined;
    } catch (err) {
      const item = pendingAttachments.value.find(
        (entry) => entry.tempId === tempId,
      );
      if (item) {
        item.uploading = false;
        item.error = err instanceof Error ? err.message : String(err);
      }
    }
  }
}

function removePendingAttachment(tempId: string) {
  const item = pendingAttachments.value.find(
    (entry) => entry.tempId === tempId,
  );
  if (!item) return;
  if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
  if (item.id) void api.deleteAttachment(item.id).catch(() => {});
  pendingAttachments.value = pendingAttachments.value.filter(
    (entry) => entry.tempId !== tempId,
  );
}

function clearPendingAttachments(deleteOnServer = false) {
  for (const item of pendingAttachments.value) {
    if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
    if (deleteOnServer && item.id) {
      void api.deleteAttachment(item.id).catch(() => {});
    }
  }
  pendingAttachments.value = [];
}

watch(
  () => selectedThreadId.value,
  () => {
    if (pendingAttachments.value.length > 0) {
      clearPendingAttachments(true);
    }
  },
);

function isNearBottom(): boolean {
  const el = messagesEl.value;
  if (!el) return true;
  return el.scrollHeight - el.scrollTop - el.clientHeight < 100;
}

async function scrollToBottom(smooth = false) {
  await nextTick();
  const el = messagesEl.value;
  if (!el) return;
  const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  if (smooth && !reduce) {
    el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
  } else {
    el.scrollTop = el.scrollHeight;
  }
  showJumpToLatest.value = false;
}

function onMessagesScroll() {
  showJumpToLatest.value = messages.value.length > 0 && !isNearBottom();
}

function jumpToLatest() {
  void scrollToBottom(true);
}

function compactionPart(message: Message) {
  if (message.role !== "assistant" || message.parts.length !== 1) return null;
  const part = message.parts[0];
  return part && part.type === "compaction" ? part : null;
}

function messageText(message: Message): string {
  return message.parts
    .filter(
      (part): part is Extract<MessagePart, { type: "text" }> =>
        part.type === "text",
    )
    .map((part) => part.text)
    .join("\n\n");
}

async function writeClipboard(text: string) {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return;
    } catch {
      // Fall back to execCommand when clipboard access is unavailable.
    }
  }
  const textarea = document.createElement("textarea");
  textarea.value = text;
  textarea.setAttribute("readonly", "");
  textarea.style.position = "fixed";
  textarea.style.opacity = "0";
  document.body.appendChild(textarea);
  textarea.select();
  const copied = document.execCommand("copy");
  textarea.remove();
  if (!copied) throw new Error("copy failed");
}

async function copyMessage(message: Message) {
  const text = messageText(message);
  if (!text) return;
  try {
    await writeClipboard(text);
    copiedMessageId.value = message.id;
    if (copyTimer) clearTimeout(copyTimer);
    copyTimer = setTimeout(() => {
      copiedMessageId.value = null;
    }, 1800);
  } catch {
    error.value = "Could not copy the response to the clipboard.";
  }
}

function usePrompt(prompt: string) {
  draft.value = prompt;
  void nextTick(() => textareaEl.value?.focus());
}

function stopStreaming() {
  activeStreamController.value?.abort();
  void nextTick(() => textareaEl.value?.focus());
}

function onComposerEnter(event: KeyboardEvent) {
  if (streaming.value) return;
  event.preventDefault();
  void send();
}

function autoGrow() {
  const el = textareaEl.value;
  if (!el) return;
  el.style.height = "auto";
  el.style.height = `${Math.min(el.scrollHeight, 180)}px`;
}

watch(draft, () => {
  void nextTick(autoGrow);
});

function isAbortError(err: unknown): boolean {
  return (
    (err instanceof DOMException || err instanceof Error) &&
    err.name === "AbortError"
  );
}

async function send() {
  const text = draft.value.trim();
  const threadId = selectedThreadId.value;
  const accountId = selectedAccountId.value;
  const sentAttachments = readyAttachments.value
    .filter(
      (item): item is PendingAttachment & { id: string } =>
        Boolean(item.id) && !item.uploading && !item.error,
    )
    .map((item) => ({
      attachmentId: item.id,
      name: item.name,
      mimeType: item.mimeType,
      size: item.size,
      kind: item.kind,
    }));
  if (
    (!text && sentAttachments.length === 0) ||
    !threadId ||
    !accountId ||
    streaming.value ||
    uploadingAttachments.value ||
    threadLoading.value ||
    threadError.value ||
    !threadReady.value
  ) {
    return;
  }
  const detail = queryClient.getQueryData<ThreadDetail>(
    queryKeys.thread(threadId),
  );
  if (!detail) return;

  error.value = "";
  draft.value = "";
  streaming.value = true;
  showJumpToLatest.value = false;
  const controller = new AbortController();
  activeStreamController.value = controller;

  const now = Date.now();
  const titleSource =
    text || sentAttachments.map((item) => item.name).join(", ");
  const optimisticTitle =
    detail.thread.title === "New chat"
      ? (titleSource || "Attachment").slice(0, 48)
      : detail.thread.title;

  const optimisticParts: MessagePart[] = [
    ...sentAttachments.map((item) => ({
      type: "attachment" as const,
      ...item,
    })),
    ...(text ? [{ type: "text" as const, text }] : []),
  ];
  const userMessage: Message = {
    id: `local-user-${now}`,
    threadId,
    role: "user",
    parts: optimisticParts,
    createdAt: now,
  };
  const assistant: Message = {
    id: `local-assistant-${now}`,
    threadId,
    role: "assistant",
    parts: [],
    createdAt: now,
  };
  queryClient.setQueryData<ThreadDetail>(
    queryKeys.thread(threadId),
    (old) => {
      const base = old ?? detail;
      return {
        thread:
          base.thread.title === "New chat"
            ? { ...base.thread, title: optimisticTitle, updatedAt: now }
            : base.thread,
        messages: [...base.messages, userMessage, assistant],
      };
    },
  );
  if (detail.thread.title === "New chat") {
    queryClient.setQueryData<Thread[]>(
      queryKeys.threads(accountId),
      (old) =>
        old?.map((thread) =>
          thread.id === threadId
            ? { ...thread, title: optimisticTitle, updatedAt: now }
            : thread,
        ) ?? old,
    );
  }
  clearPendingAttachments();

  const assistantParts: MessagePart[] = [];
  const publishAssistant = () => {
    queryClient.setQueryData<ThreadDetail>(
      queryKeys.thread(threadId),
      (old) => {
        if (!old) return old;
        const index = old.messages.findIndex(
          (message) => message.id === assistant.id,
        );
        if (index === -1) return old;
        const nextMessages = old.messages.slice();
        const existing = old.messages[index]!;
        nextMessages[index] = { ...existing, parts: [...assistantParts] };
        return { ...old, messages: nextMessages };
      },
    );
  };
  await scrollToBottom();

  let stopped = false;
  try {
    await streamMessage(
      threadId,
      {
        text,
        attachmentIds: sentAttachments.map((item) => item.attachmentId),
      },
      (event) => {
        if (event.type === "model") {
          queryClient.setQueryData(queryKeys.threadModel(threadId), {
            model: event.model,
          });
          return;
        }
        if (event.type === "usage") {
          applyLiveMetrics(threadId, { usage: event.usage });
          return;
        }
        if (event.type === "quota") {
          applyLiveMetrics(threadId, {
            quota: event.quota,
            quotaSupported: true,
            quotaError: null,
          });
          return;
        }
        const stick = isNearBottom();
        applyEvent(assistantParts, event);
        publishAssistant();
        if (stick) void scrollToBottom();
        else showJumpToLatest.value = true;
      },
      controller.signal,
    );
  } catch (err) {
    if (isAbortError(err) || controller.signal.aborted) {
      stopped = true;
      if (!assistantParts.some((part) => part.type === "stopped")) {
        assistantParts.push({ type: "stopped" });
      }
    } else {
      const message = errorMessage(err);
      assistantParts.push({ type: "error", message });
    }
    publishAssistant();
  } finally {
    activeStreamController.value = null;
    streaming.value = false;
    if (!stopped) {
      const stick = isNearBottom();
      try {
        const data = await queryClient.fetchQuery({
          queryKey: queryKeys.thread(threadId),
          queryFn: () => api.getThread(threadId),
          staleTime: 0,
        });
        queryClient.setQueryData<Thread[]>(
          queryKeys.threads(accountId),
          (old) =>
            old?.map((thread) =>
              thread.id === threadId ? data.thread : thread,
            ) ?? old,
        );
        if (selectedThreadId.value === threadId) {
          if (stick) await scrollToBottom();
          else showJumpToLatest.value = true;
        }
      } catch {
        // keep optimistic state if reload fails
      }
    }
    const threadAccount = accounts.value.find((a) => a.id === accountId);
    if (threadAccount?.kind === "acp") {
      void queryClient.invalidateQueries({
        queryKey: queryKeys.threadModel(threadId),
      });
      void queryClient.invalidateQueries({
        queryKey: queryKeys.threadMetrics(threadId),
      });
      setTimeout(() => {
        if (
          selectedThreadId.value === threadId &&
          selectedAccountId.value === accountId
        ) {
          void queryClient.invalidateQueries({
            queryKey: queryKeys.threadMetrics(threadId),
          });
        }
      }, 1500);
    }
  }
}

function isThemePref(value: string | null): value is ThemePref {
  return value === "system" || value === "light" || value === "dark";
}

function applyTheme() {
  const dark =
    themePref.value === "dark" ||
    (themePref.value === "system" && Boolean(systemDarkQuery?.matches));
  const root = document.documentElement;
  root.classList.toggle("dark", dark);
  root.classList.toggle("light", !dark);
  root.dataset.theme = dark ? "dark" : "light";
}

function setTheme(pref: ThemePref) {
  themePref.value = pref;
  try {
    localStorage.setItem("harlan.theme", pref);
  } catch {
    // Storage can be unavailable; the choice still applies for this session.
  }
  applyTheme();
}

function onSystemThemeChange() {
  if (themePref.value === "system") applyTheme();
}

function openSettings() {
  view.value = "settings";
  sidebarOpen.value = false;
}

function closeSettings() {
  view.value = "chat";
}

function onThemeKeydown(event: KeyboardEvent) {
  const keys = ["ArrowRight", "ArrowDown", "ArrowLeft", "ArrowUp", "Home", "End"];
  if (!keys.includes(event.key)) return;
  event.preventDefault();
  const current = themeOptions.findIndex(
    (option) => option.id === themePref.value,
  );
  let next;
  if (event.key === "Home") {
    next = themeOptions[0];
  } else if (event.key === "End") {
    next = themeOptions[themeOptions.length - 1];
  } else {
    const delta =
      event.key === "ArrowRight" || event.key === "ArrowDown" ? 1 : -1;
    next =
      themeOptions[
        (current + delta + themeOptions.length) % themeOptions.length
      ];
  }
  if (!next) return;
  setTheme(next.id);
  void nextTick(() => {
    themeGridEl.value
      ?.querySelector<HTMLButtonElement>(`[data-theme-id="${next.id}"]`)
      ?.focus();
  });
}

watch(
  [view, selectedThread, selectedAccount],
  () => {
    document.title =
      view.value === "settings"
        ? "Settings · Harlan"
        : selectedThread.value
          ? `${selectedThread.value.title} · Harlan`
          : selectedAccount.value
            ? "Chats · Harlan"
            : "Harlan";
  },
  { immediate: true },
);

function onKeydown(event: KeyboardEvent) {
  if (event.key === "Escape" && showSetup.value && setupAuthActive.value) {
    // Keep the dialog open while an auth flow is active, but let the key
    // reach the embedded terminal so TUIs can use Escape.
    event.preventDefault();
    return;
  }
  if (event.key === "Escape" && showSwitchAccount.value && switching.value) {
    event.preventDefault();
    event.stopPropagation();
    return;
  }
  if (event.key === "Escape" && sidebarOpen.value) {
    sidebarOpen.value = false;
  }
}

onMounted(() => {
  window.addEventListener("keydown", onKeydown, true);
  try {
    const stored = localStorage.getItem("harlan.theme");
    if (isThemePref(stored)) themePref.value = stored;
  } catch {
    // ignore storage errors
  }
  systemDarkQuery = window.matchMedia("(prefers-color-scheme: dark)");
  systemDarkQuery.addEventListener("change", onSystemThemeChange);
  applyTheme();
});

onBeforeUnmount(() => {
  window.removeEventListener("keydown", onKeydown, true);
  systemDarkQuery?.removeEventListener("change", onSystemThemeChange);
  activeStreamController.value?.abort();
  if (detectTimer) clearTimeout(detectTimer);
  if (copyTimer) clearTimeout(copyTimer);
  if (setupCopyTimer) clearTimeout(setupCopyTimer);
  if (setupAgentCopyTimer) clearTimeout(setupAgentCopyTimer);
  resetSetupAuthUi();
});

const s = {
  app: css({
    display: "grid",
    gridTemplateColumns: {
      base: "minmax(0, 1fr)",
      md: "292px minmax(0, 1fr)",
      xl: "292px minmax(0, 1fr) 264px",
    },
    height: "100dvh",
    overflow: "hidden",
    bg: "surface.canvas",
    color: "ink.strong",
    position: "relative",
    "&[data-view='settings']": {
      gridTemplateColumns: {
        base: "minmax(0, 1fr)",
        md: "292px minmax(0, 1fr)",
        xl: "292px minmax(0, 1fr)",
      },
    },
  }),
  backdrop: css({
    position: "fixed",
    inset: 0,
    bg: "overlay.backdrop",
    zIndex: 40,
    display: { base: "block", md: "none" },
  }),
  sidebar: css({
    display: "flex",
    flexDirection: "column",
    bg: "surface.panel",
    borderRight: "1px solid token(colors.line.subtle)",
    height: "100dvh",
    width: "292px",
    position: { base: "fixed", md: "static" },
    top: 0,
    left: 0,
    zIndex: { base: 50, md: "auto" },
    transform: { base: "translateX(-100%)", md: "none" },
    visibility: { base: "hidden", md: "visible" },
    transition:
      "transform 0.28s cubic-bezier(0.2, 0.8, 0.2, 1), visibility 0.28s",
    boxShadow: { base: "drawer", md: "none" },
  }),
  sidebarOpen: css({
    transform: { base: "translateX(0)", md: "none" },
    visibility: { base: "visible", md: "visible" },
  }),
  brandRow: css({
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: "8px",
    px: "16px",
    pt: "16px",
    pb: "16px",
    borderBottom: "1px solid token(colors.line.subtle)",
  }),
  brandLeft: css({
    display: "flex",
    alignItems: "center",
    gap: "12px",
    minWidth: 0,
  }),
  brandMark: css({
    width: "32px",
    height: "32px",
    borderRadius: "8px",
    bg: "accent.solid",
    color: "accent.ink",
    display: "grid",
    placeItems: "center",
    flexShrink: 0,
    boxShadow: "mark",
  }),
  brandName: css({
    fontSize: "15px",
    fontWeight: "700",
    letterSpacing: "-0.02em",
    lineHeight: "1.1",
  }),
  brandSub: css({
    fontFamily: "mono",
    fontSize: "12px",
    letterSpacing: "0.14em",
    textTransform: "uppercase",
    color: "ink.muted",
    mt: "2px",
  }),
  vaultPill: css({
    display: "inline-flex",
    alignItems: "center",
    gap: "6px",
    flexShrink: 0,
    fontFamily: "mono",
    fontSize: "12px",
    letterSpacing: "0.08em",
    textTransform: "uppercase",
    color: "ink.secondary",
    px: "8px",
    py: "4px",
    borderRadius: "full",
    border: "1px solid token(colors.line.base)",
    bg: "surface.raised",
  }),
  vaultDot: css({
    width: "6px",
    height: "6px",
    borderRadius: "full",
    bg: "ok.fg",
  }),
  vaultDotOff: css({ bg: "ink.muted" }),
  sectionHead: css({
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: "8px",
    px: "16px",
    pt: "16px",
    pb: "8px",
  }),
  sectionLabel: css({
    fontFamily: "mono",
    fontSize: "12px",
    letterSpacing: "0.16em",
    textTransform: "uppercase",
    color: "ink.muted",
  }),
  accountIcon: css({
    width: "30px",
    height: "30px",
    borderRadius: "8px",
    display: "grid",
    placeItems: "center",
    flexShrink: 0,
    bg: "surface.raised",
    border: "1px solid token(colors.line.subtle)",
    color: "accent.fg",
    fontFamily: "mono",
    fontSize: "12px",
    fontWeight: "600",
  }),
  accountText: css({ flex: 1, minWidth: 0 }),
  accountLabel: css({
    display: "block",
    fontSize: "13px",
    fontWeight: "500",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    lineHeight: "1.3",
  }),
  accountMeta: css({
    display: "block",
    fontFamily: "mono",
    fontSize: "12px",
    letterSpacing: "0.1em",
    textTransform: "uppercase",
    color: "ink.muted",
    mt: "2px",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  }),
  rowAction: css({
    width: { base: "44px", md: "28px" },
    height: { base: "44px", md: "28px" },
    display: "inline-grid",
    placeItems: "center",
    flexShrink: 0,
    border: "none",
    borderRadius: "6px",
    bg: "transparent",
    color: "ink.muted",
    cursor: "pointer",
    opacity: { base: 1, md: 0.55 },
    transition: "opacity 0.15s, color 0.15s, background 0.15s",
    _hover: {
      opacity: 1,
      color: "danger.fg",
      bg: "danger.tintHover",
    },
  }),
  threadsBlock: css({
    display: "flex",
    flexDirection: "column",
    minHeight: 0,
    flex: 1,
  }),
  threadList: css({
    display: "flex",
    flexDirection: "column",
    gap: "4px",
    px: "8px",
    pb: "12px",
    overflowY: "auto",
    flex: 1,
  }),
  threadItem: css({
    display: "flex",
    alignItems: "center",
    gap: "8px",
    px: "8px",
    py: { base: "0px", md: "8px" },
    minHeight: { base: "44px", md: "auto" },
    borderRadius: "8px",
    cursor: "pointer",
    color: "ink.secondary",
    transition: "background 0.15s, color 0.15s",
    _hover: { bg: "surface.raised", color: "ink.strong" },
  }),
  threadItemActive: css({ bg: "surface.active", color: "ink.strong" }),
  threadOpen: css({
    display: "flex",
    alignItems: "center",
    gap: "8px",
    flex: 1,
    alignSelf: "stretch",
    minWidth: 0,
    minHeight: { base: "44px", md: "auto" },
    p: "0",
    border: "none",
    bg: "transparent",
    color: "inherit",
    fontFamily: "inherit",
    textAlign: "left",
    cursor: "pointer",
  }),
  threadTitle: css({
    flex: 1,
    minWidth: 0,
    fontSize: "12.5px",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  }),
  threadTime: css({
    fontFamily: "mono",
    fontSize: "12px",
    color: "ink.muted",
    flexShrink: 0,
  }),
  listEmpty: css({
    px: "8px",
    py: "4px",
    fontSize: "12px",
    color: "ink.muted",
    lineHeight: "1.55",
  }),
  sidebarFooter: css({
    mt: "auto",
    px: "16px",
    py: "16px",
    borderTop: "1px solid token(colors.line.subtle)",
    display: "flex",
    flexDirection: "column",
    gap: "8px",
  }),
  footerRow: css({
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: "8px",
    px: "8px",
    fontFamily: "mono",
    fontSize: "12px",
    letterSpacing: "0.1em",
    textTransform: "uppercase",
    color: "ink.muted",
  }),
  footerValue: css({
    display: "inline-flex",
    alignItems: "center",
    gap: "6px",
    color: "ink.secondary",
  }),
  main: css({
    display: "flex",
    flexDirection: "column",
    minWidth: 0,
    minHeight: 0,
    height: "100dvh",
    bg: "surface.canvas",
  }),
  header: css({
    height: "64px",
    flexShrink: 0,
    display: "flex",
    alignItems: "center",
    gap: "12px",
    px: { base: "16px", md: "24px" },
    borderBottom: "1px solid token(colors.line.subtle)",
    bg: "surface.canvas",
  }),
  menuBtn: css({
    width: { base: "44px", md: "34px" },
    height: { base: "44px", md: "34px" },
    display: { base: "inline-grid", md: "none" },
    placeItems: "center",
    flexShrink: 0,
    border: "1px solid token(colors.line.base)",
    borderRadius: "8px",
    bg: "surface.panel",
    color: "ink.primary",
    cursor: "pointer",
  }),
  backBtn: css({
    width: { base: "44px", md: "34px" },
    height: { base: "44px", md: "34px" },
    display: "inline-grid",
    placeItems: "center",
    flexShrink: 0,
    border: "1px solid token(colors.line.base)",
    borderRadius: "8px",
    bg: "surface.panel",
    color: "ink.primary",
    cursor: "pointer",
    transition: "border-color 0.15s, color 0.15s, background 0.15s",
    _hover: {
      bg: "surface.raised",
      borderColor: "accent.lineStrong",
      color: "accent.fg",
    },
  }),
  headerText: css({ flex: 1, minWidth: 0 }),
  headerTitle: css({
    fontSize: "14px",
    fontWeight: "600",
    letterSpacing: "-0.01em",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  }),
  headerSub: css({
    fontFamily: "mono",
    fontSize: "12px",
    letterSpacing: "0.12em",
    textTransform: "uppercase",
    color: "ink.muted",
    mt: "2px",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  }),
  headerSubApi: css({
    display: { base: "none", md: "block" },
  }),
  headerRight: css({
    display: "flex",
    alignItems: "center",
    gap: "8px",
    flexShrink: 0,
  }),
  switchAccountBtn: css({
    display: "inline-flex",
    alignItems: "center",
    gap: "6px",
    flexShrink: 0,
    minHeight: { base: "44px", md: "34px" },
    px: "10px",
    border: "1px solid token(colors.line.base)",
    borderRadius: "8px",
    bg: "surface.panel",
    color: "ink.secondary",
    fontSize: "12px",
    fontFamily: "mono",
    letterSpacing: "0.04em",
    cursor: "pointer",
    transition: "border-color 0.15s, color 0.15s, background 0.15s",
    _hover: { borderColor: "accent.lineStrong", color: "accent.fg" },
    _disabled: { opacity: 0.5, cursor: "not-allowed" },
  }),
  switchAccountLabel: css({
    display: { base: "none", lg: "inline" },
    maxWidth: "140px",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  }),
  switchChevron: css({ color: "ink.muted", flexShrink: 0 }),
  streamPill: css({
    display: { base: "none", md: "inline-flex" },
    alignItems: "center",
    gap: "6px",
    px: "8px",
    py: "4px",
    borderRadius: "full",
    border: "1px solid token(colors.lab.line)",
    bg: "lab.tint",
    fontFamily: "mono",
    fontSize: "12px",
    letterSpacing: "0.1em",
    textTransform: "uppercase",
    color: "lab.fg",
  }),
  streamDot: css({
    width: "6px",
    height: "6px",
    borderRadius: "full",
    bg: "lab.solid",
    animation: "harlan-pulse 1.4s ease-in-out infinite",
  }),
  modelPicker: css({
    display: "flex",
    alignItems: "center",
    gap: "8px",
  }),
  pickerLabel: css({
    display: { base: "none", lg: "inline" },
    fontFamily: "mono",
    fontSize: "12px",
    letterSpacing: "0.12em",
    textTransform: "uppercase",
    color: "ink.muted",
  }),
  selectWrap: css({ position: "relative", display: "inline-flex", alignItems: "center" }),
  selectChevron: css({
    position: "absolute",
    right: "10px",
    top: "50%",
    transform: "translateY(-50%)",
    color: "ink.muted",
    pointerEvents: "none",
  }),
  selectSm: css({
    appearance: "none",
    bg: "surface.panel",
    border: "1px solid token(colors.line.medium)",
    borderRadius: "8px",
    color: "ink.primary",
    fontFamily: "mono",
    fontSize: "12px",
    pl: "12px",
    pr: "32px",
    py: "8px",
    minHeight: { base: "44px", md: "auto" },
    maxWidth: { base: "132px", md: "230px" },
    cursor: "pointer",
    outline: "none",
    _hover: { borderColor: "line.hover" },
    _focus: { borderColor: "accent.ring" },
    _disabled: { opacity: 0.5, cursor: "not-allowed" },
  }),
  messagesWrap: css({
    position: "relative",
    flex: 1,
    minHeight: 0,
    display: "flex",
    flexDirection: "column",
  }),
  messages: css({
    flex: 1,
    minHeight: 0,
    overflowY: "auto",
    px: { base: "16px", md: "24px" },
    pt: "24px",
    pb: "8px",
  }),
  messagesInner: css({
    maxWidth: "820px",
    mx: "auto",
    display: "flex",
    flexDirection: "column",
    gap: "24px",
    width: "100%",
  }),
  jumpBtn: css({
    position: "absolute",
    bottom: "16px",
    left: "50%",
    transform: "translateX(-50%)",
    zIndex: 5,
    display: "inline-flex",
    alignItems: "center",
    gap: "6px",
    px: "12px",
    py: "8px",
    minHeight: { base: "44px", md: "auto" },
    border: "1px solid token(colors.accent.line)",
    borderRadius: "full",
    bg: "surface.panel",
    color: "ink.primary",
    fontSize: "12px",
    fontWeight: "500",
    cursor: "pointer",
    boxShadow: "button",
    animation: "harlan-rise 0.18s ease-out",
    _hover: { borderColor: "accent.ring", color: "accent.fg" },
  }),
  chatEmpty: css({
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    textAlign: "center",
    gap: "8px",
    maxWidth: "480px",
    mx: "auto",
    mt: { base: "24px", md: "64px" },
    px: "8px",
  }),
  chatEmptyHead: css({
    display: "inline-flex",
    alignItems: "center",
    gap: "10px",
  }),
  chatEmptyIcon: css({
    width: "32px",
    height: "32px",
    borderRadius: "8px",
    display: "grid",
    placeItems: "center",
    bg: "surface.panel",
    border: "1px solid token(colors.line.subtle)",
    color: "accent.fg",
    flexShrink: 0,
  }),
  chatEmptyTitle: css({
    fontSize: "16px",
    fontWeight: "600",
    letterSpacing: "-0.01em",
    color: "ink.strong",
  }),
  chatEmptyText: css({
    fontSize: "13px",
    color: "ink.tertiary",
    lineHeight: "1.55",
    m: 0,
  }),
  promptChips: css({
    display: "flex",
    flexWrap: "wrap",
    justifyContent: "center",
    gap: "8px",
    mt: "12px",
  }),
  promptChip: css({
    px: "12px",
    py: "8px",
    minHeight: { base: "44px", md: "auto" },
    border: "1px solid token(colors.line.medium)",
    borderRadius: "full",
    bg: "surface.panel",
    color: "ink.secondary",
    fontSize: "12.5px",
    lineHeight: "1.3",
    cursor: "pointer",
    transition: "border-color 0.15s, color 0.15s, background 0.15s",
    _hover: {
      borderColor: "accent.lineStrong",
      color: "accent.fg",
      bg: "surface.raised",
    },
  }),
  message: css({
    display: "flex",
    flexDirection: "column",
    animation: "harlan-rise 0.22s ease-out",
  }),
  userMessage: css({ alignItems: "flex-end", gap: "4px" }),
  userMeta: css({
    fontFamily: "mono",
    fontSize: "12px",
    letterSpacing: "0.1em",
    textTransform: "uppercase",
    color: "ink.muted",
    pr: "2px",
  }),
  userBubble: css({
    maxWidth: { base: "88%", md: "78%" },
    bg: "surface.active",
    border: "1px solid token(colors.line.subtle)",
    color: "ink.strong",
    px: "12px",
    py: "8px",
    borderRadius: "12px 12px 4px 12px",
    fontSize: "13.5px",
    lineHeight: "1.6",
    whiteSpace: "pre-wrap",
    wordBreak: "break-word",
    display: "flex",
    flexDirection: "column",
    alignItems: "stretch",
    gap: "8px",
  }),
  assistantMessage: css({ alignItems: "flex-start" }),
  assistantMeta: css({
    display: "flex",
    alignItems: "center",
    gap: "8px",
    mb: "8px",
  }),
  assistantAvatar: css({
    width: "24px",
    height: "24px",
    borderRadius: "8px",
    display: "grid",
    placeItems: "center",
    flexShrink: 0,
    bg: "surface.raised",
    border: "1px solid token(colors.line.subtle)",
    color: "accent.fg",
  }),
  assistantName: css({
    fontSize: "12px",
    fontWeight: "600",
    color: "ink.primary",
  }),
  assistantTime: css({
    fontFamily: "mono",
    fontSize: "12px",
    color: "ink.muted",
    ml: "auto",
  }),
  assistantBody: css({
    display: "flex",
    flexDirection: "column",
    gap: "8px",
    width: "100%",
    pl: { base: "0", md: "32px" },
    minWidth: 0,
  }),
  messageActions: css({
    display: "flex",
    alignItems: "center",
    gap: "6px",
    pl: { base: "0", md: "32px" },
    mt: "4px",
  }),
  messageActionBtn: css({
    display: "inline-flex",
    alignItems: "center",
    gap: "6px",
    px: { base: "10px", md: "6px" },
    py: "4px",
    ml: { base: "-10px", md: "0" },
    minHeight: { base: "44px", md: "auto" },
    border: "none",
    borderRadius: "6px",
    bg: "transparent",
    color: "ink.muted",
    fontSize: "12px",
    fontFamily: "mono",
    letterSpacing: "0.04em",
    cursor: "pointer",
    transition: "color 0.15s, background 0.15s",
    _hover: { color: "accent.fg", bg: "surface.raised" },
  }),
  stoppedNote: css({
    width: "fit-content",
    px: "12px",
    py: "8px",
    border: "1px dashed token(colors.line.medium)",
    borderRadius: "8px",
    fontFamily: "mono",
    fontSize: "12px",
    letterSpacing: "0.08em",
    textTransform: "uppercase",
    color: "ink.muted",
  }),
  compactionRow: css({
    display: "flex",
    justifyContent: "center",
    width: "100%",
  }),
  compactionCard: css({
    display: "flex",
    flexDirection: "column",
    gap: "8px",
    width: "100%",
    maxWidth: "72ch",
    px: "12px",
    py: "10px",
    borderRadius: "12px",
    border: "1px dashed token(colors.lab.line)",
    bg: "lab.tint",
  }),
  compactionHead: css({
    display: "flex",
    alignItems: "center",
    gap: "10px",
  }),
  compactionIcon: css({
    width: "28px",
    height: "28px",
    borderRadius: "8px",
    display: "grid",
    placeItems: "center",
    flexShrink: 0,
    bg: "surface.panel",
    border: "1px solid token(colors.lab.line)",
    color: "lab.fg",
  }),
  compactionHeading: css({ minWidth: 0 }),
  compactionTitle: css({
    fontSize: "13px",
    fontWeight: "600",
    color: "ink.strong",
  }),
  compactionMeta: css({
    fontFamily: "mono",
    fontSize: "12px",
    color: "ink.muted",
    mt: "2px",
    overflowWrap: "anywhere",
  }),
  compactionDetails: css({
    "& summary": {
      cursor: "pointer",
      fontFamily: "mono",
      fontSize: "12px",
      letterSpacing: "0.06em",
      textTransform: "uppercase",
      color: "ink.secondary",
      userSelect: "none",
    },
    "&[open] summary": { color: "ink.strong" },
  }),
  compactionText: css({
    mt: "8px",
    fontSize: "13px",
    lineHeight: "1.65",
    color: "ink.primary",
    whiteSpace: "pre-wrap",
    overflowWrap: "anywhere",
  }),
  typing: css({
    display: "inline-flex",
    alignItems: "center",
    gap: "8px",
    py: "4px",
    fontFamily: "mono",
    fontSize: "12px",
    letterSpacing: "0.08em",
    textTransform: "uppercase",
    color: "ink.muted",
  }),
  typingDots: css({
    display: "inline-flex",
    alignItems: "center",
    gap: "4px",
  }),
  typingDot: css({
    width: "5px",
    height: "5px",
    borderRadius: "full",
    bg: "accent.fg",
    animation: "harlan-pulse 1.2s ease-in-out infinite",
  }),
  typingDot2: css({ animationDelay: "0.15s" }),
  typingDot3: css({ animationDelay: "0.3s" }),
  markdown: css({
    fontSize: "14px",
    lineHeight: "1.7",
    color: "ink.primary",
    maxWidth: "72ch",
    wordBreak: "break-word",
    "& p": { marginTop: "0", marginBottom: "8px" },
    "& p:last-child": { marginBottom: "0" },
    "& h1, & h2, & h3, & h4": {
      color: "ink.strong",
      fontWeight: "600",
      letterSpacing: "-0.02em",
      lineHeight: "1.3",
      marginTop: "16px",
      marginBottom: "8px",
    },
    "& h1": { fontSize: "20px" },
    "& h2": { fontSize: "17px" },
    "& h3": { fontSize: "15px" },
    "& ul": { margin: "8px 0", paddingLeft: "20px", listStyleType: "disc" },
    "& ol": { margin: "8px 0", paddingLeft: "20px", listStyleType: "decimal" },
    "& li": { marginBottom: "4px", paddingLeft: "2px" },
    "& li::marker": { color: "accent.fg" },
    "& a": {
      color: "accent.fg",
      textDecoration: "underline",
      textUnderlineOffset: "2px",
    },
    "& code": {
      fontFamily: "mono",
      fontSize: "0.86em",
      bg: "surface.raised",
      border: "1px solid token(colors.line.subtle)",
      px: "4px",
      py: "2px",
      borderRadius: "6px",
      color: "ink.strong",
    },
    "& pre": {
      bg: "surface.panel",
      border: "1px solid token(colors.line.base)",
      borderRadius: "12px",
      p: "12px 16px",
      overflowX: "auto",
      margin: "8px 0",
      fontSize: "12px",
      lineHeight: "1.65",
    },
    "& pre code": {
      bg: "transparent",
      border: "none",
      p: "0",
      fontSize: "inherit",
    },
    "& blockquote": {
      margin: "8px 0",
      px: "12px",
      py: "8px",
      border: "1px solid token(colors.line.subtle)",
      borderRadius: "12px",
      bg: "surface.panel",
      color: "ink.secondary",
    },
    "& table": {
      borderCollapse: "collapse",
      fontSize: "12.5px",
      margin: "8px 0",
      width: "100%",
    },
    "& th, & td": {
      border: "1px solid token(colors.line.base)",
      px: "8px",
      py: "6px",
      textAlign: "left",
    },
    "& th": { bg: "surface.panel", fontWeight: "600" },
    "& hr": {
      border: "none",
      borderTop: "1px solid token(colors.line.base)",
      my: "16px",
    },
    "& img": { maxWidth: "100%", borderRadius: "8px" },
  }),
  thought: css({
    maxWidth: "72ch",
    "& summary svg": { transition: "transform 0.15s ease" },
    "&[open] summary svg": { transform: "rotate(180deg)" },
    "& summary": {
      cursor: "pointer",
      listStyle: "none",
      display: "inline-flex",
      alignItems: "center",
      gap: "6px",
      fontFamily: "mono",
      fontSize: "12px",
      letterSpacing: "0.12em",
      textTransform: "uppercase",
      color: "ink.muted",
      userSelect: "none",
      _hover: { color: "ink.secondary" },
    },
    "& summary::-webkit-details-marker": { display: "none" },
  }),
  thoughtBody: css({
    mt: "8px",
    px: "12px",
    py: "8px",
    bg: "surface.panel",
    border: "1px solid token(colors.line.subtle)",
    borderRadius: "12px",
    fontFamily: "mono",
    fontSize: "12px",
    lineHeight: "1.65",
    color: "ink.tertiary",
    whiteSpace: "pre-wrap",
    wordBreak: "break-word",
  }),
  trace: css({
    border: "1px solid token(colors.line.base)",
    borderRadius: "12px",
    bg: "surface.panel",
    overflow: "hidden",
    maxWidth: "72ch",
    transition: "border-color 0.15s",
    "&[open]": { borderColor: "accent.line" },
    "& summary svg": { transition: "transform 0.15s ease" },
    "&[open] summary svg": { transform: "rotate(180deg)" },
  }),
  traceSummary: css({
    listStyle: "none",
    cursor: "pointer",
    display: "flex",
    alignItems: "center",
    gap: "8px",
    px: "12px",
    py: "8px",
    userSelect: "none",
    transition: "background 0.15s",
    _hover: { bg: "surface.raised" },
    "&::-webkit-details-marker": { display: "none" },
  }),
  traceLed: css({
    width: "7px",
    height: "7px",
    borderRadius: "full",
    bg: "ink.muted",
    flexShrink: 0,
  }),
  traceLedRunning: css({
    bg: "lab.solid",
    animation: "harlan-pulse 1.3s ease-in-out infinite",
  }),
  traceLedDone: css({ bg: "ok.fg" }),
  traceLedError: css({ bg: "danger.fg" }),
  traceName: css({
    fontFamily: "mono",
    fontSize: "12px",
    letterSpacing: "0.1em",
    textTransform: "uppercase",
    color: "lab.fg",
    flexShrink: 0,
  }),
  traceTitle: css({
    flex: 1,
    minWidth: 0,
    fontSize: "12.5px",
    fontWeight: "500",
    color: "ink.primary",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  }),
  traceStatus: css({
    fontFamily: "mono",
    fontSize: "12px",
    letterSpacing: "0.08em",
    textTransform: "uppercase",
    color: "ink.muted",
    flexShrink: 0,
  }),
  traceChevron: css({ color: "ink.muted", flexShrink: 0 }),
  traceContent: css({
    display: "flex",
    flexDirection: "column",
    gap: "8px",
  }),
  traceChip: css({
    alignSelf: "flex-start",
    px: "8px",
    py: "4px",
    borderRadius: "6px",
    border: "1px solid token(colors.line.subtle)",
    bg: "surface.panel",
    fontFamily: "mono",
    fontSize: "12px",
    color: "ink.secondary",
  }),
  diffBlock: css({
    border: "1px solid token(colors.line.subtle)",
    borderRadius: "8px",
    overflow: "hidden",
    bg: "surface.panel",
  }),
  diffPath: css({
    px: "10px",
    py: "6px",
    borderBottom: "1px solid token(colors.line.subtle)",
    fontFamily: "mono",
    fontSize: "12px",
    color: "ink.secondary",
    overflowWrap: "anywhere",
  }),
  diffPre: css({
    m: 0,
    p: "10px",
    fontFamily: "mono",
    fontSize: "12px",
    lineHeight: "1.55",
    whiteSpace: "pre-wrap",
    overflowWrap: "anywhere",
    maxHeight: "320px",
    overflowY: "auto",
  }),
  diffRemoved: css({
    display: "block",
    color: "danger.fg",
  }),
  diffAdded: css({
    display: "block",
    color: "ok.fg",
  }),
  traceBody: css({
    display: "flex",
    flexDirection: "column",
    gap: "8px",
    px: "12px",
    pt: "8px",
    pb: "12px",
    borderTop: "1px solid token(colors.line.subtle)",
  }),
  traceSectionLabel: css({
    fontFamily: "mono",
    fontSize: "12px",
    letterSpacing: "0.12em",
    textTransform: "uppercase",
    color: "ink.muted",
    mb: "4px",
  }),
  tracePre: css({
    bg: "surface.canvas",
    border: "1px solid token(colors.line.subtle)",
    borderRadius: "8px",
    p: "8px 12px",
    fontFamily: "mono",
    fontSize: "12px",
    lineHeight: "1.6",
    color: "ink.secondary",
    whiteSpace: "pre-wrap",
    wordBreak: "break-word",
    maxHeight: "280px",
    overflow: "auto",
  }),
  errorCallout: css({
    display: "flex",
    alignItems: "flex-start",
    gap: "8px",
    px: "12px",
    py: "8px",
    borderRadius: "8px",
    border: "1px solid token(colors.danger.line)",
    bg: "danger.tint",
    color: "ink.primary",
    fontSize: "12.5px",
    lineHeight: "1.55",
    maxWidth: "72ch",
    whiteSpace: "pre-wrap",
    overflowWrap: "anywhere",
  }),
  errorIcon: css({ color: "danger.fg", flexShrink: 0, mt: "2px" }),
  composerArea: css({
    flexShrink: 0,
    px: { base: "16px", md: "24px" },
    pt: "8px",
    pb: { base: "16px", md: "20px" },
    bg: "surface.canvas",
  }),
  composerInner: css({ maxWidth: "820px", mx: "auto", width: "100%" }),
  composerError: css({ mb: "8px" }),
  pendingAttachments: css({
    display: "flex",
    flexWrap: "wrap",
    gap: "8px",
    mb: "8px",
  }),
  pendingItem: css({
    display: "flex",
    alignItems: "center",
    gap: "8px",
    maxWidth: "100%",
    minWidth: 0,
    pr: "2px",
    border: "1px solid token(colors.line.subtle)",
    borderRadius: "10px",
    bg: "surface.panel",
  }),
  pendingThumb: css({
    width: "44px",
    height: "44px",
    objectFit: "cover",
    borderRadius: "9px 0 0 9px",
    borderRight: "1px solid token(colors.line.subtle)",
    flexShrink: 0,
  }),
  pendingIcon: css({
    width: "44px",
    height: "44px",
    display: "grid",
    placeItems: "center",
    color: "accent.fg",
    flexShrink: 0,
  }),
  pendingText: css({
    display: "flex",
    flexDirection: "column",
    gap: "2px",
    minWidth: 0,
    maxWidth: "200px",
    py: "4px",
  }),
  pendingName: css({
    fontSize: "12.5px",
    fontWeight: "500",
    color: "ink.strong",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  }),
  pendingMeta: css({
    fontFamily: "mono",
    fontSize: "12px",
    color: "ink.muted",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  }),
  pendingError: css({ color: "danger.fg" }),
  pendingRemove: css({
    width: { base: "44px", md: "28px" },
    height: { base: "44px", md: "28px" },
    flexShrink: 0,
    display: "grid",
    placeItems: "center",
    border: "none",
    borderRadius: "8px",
    bg: "transparent",
    color: "ink.muted",
    cursor: "pointer",
    _hover: { color: "danger.fg", bg: "surface.raised" },
  }),
  composerBox: css({
    display: "flex",
    alignItems: "flex-end",
    gap: "6px",
    bg: "surface.panel",
    border: "1px solid token(colors.line.medium)",
    borderRadius: "16px",
    pl: "8px",
    pr: "8px",
    py: "8px",
    transition: "border-color 0.15s, box-shadow 0.15s",
    _focusWithin: {
      borderColor: "accent.ring",
      boxShadow: "focus",
    },
  }),
  composerBoxDrag: css({
    borderColor: "accent.ring",
    boxShadow: "focus",
    bg: "surface.raised",
  }),
  attachBtn: css({
    width: { base: "44px", md: "36px" },
    height: { base: "44px", md: "36px" },
    flexShrink: 0,
    display: "grid",
    placeItems: "center",
    border: "none",
    borderRadius: "8px",
    bg: "transparent",
    color: "ink.secondary",
    cursor: "pointer",
    transition: "background 0.15s, color 0.15s",
    _hover: { bg: "surface.raised", color: "accent.fg" },
    _disabled: { opacity: 0.45, cursor: "not-allowed" },
  }),
  textarea: css({
    flex: 1,
    minWidth: 0,
    bg: "transparent",
    border: "none",
    outline: "none",
    resize: "none",
    color: "ink.strong",
    fontSize: "14px",
    lineHeight: "1.6",
    py: "4px",
    minHeight: "24px",
    maxHeight: "180px",
    fontFamily: "sans",
    _disabled: { opacity: 0.6 },
  }),
  sendBtn: css({
    width: { base: "44px", md: "36px" },
    height: { base: "44px", md: "36px" },
    flexShrink: 0,
    display: "grid",
    placeItems: "center",
    border: "none",
    borderRadius: "8px",
    bg: "accent.solid",
    color: "accent.ink",
    cursor: "pointer",
    transition: "background 0.15s, transform 0.12s",
    _hover: { bg: "accent.hover" },
    _active: { transform: "translateY(1px)" },
    _disabled: { opacity: 0.35, cursor: "not-allowed" },
  }),
  stopBtn: css({
    display: "inline-flex",
    alignItems: "center",
    gap: "6px",
    height: { base: "44px", md: "36px" },
    px: "12px",
    flexShrink: 0,
    border: "1px solid token(colors.line.medium)",
    borderRadius: "8px",
    bg: "surface.raised",
    color: "ink.primary",
    fontSize: "12px",
    fontWeight: "600",
    cursor: "pointer",
    transition: "border-color 0.15s, color 0.15s, background 0.15s",
    _hover: {
      borderColor: "accent.lineStrong",
      color: "accent.fg",
      bg: "surface.active",
    },
  }),
  srOnly: css({
    position: "absolute",
    width: "1px",
    height: "1px",
    p: "0",
    m: "-1px",
    overflow: "hidden",
    clip: "rect(0, 0, 0, 0)",
    whiteSpace: "nowrap",
    border: "0",
  }),
  composerMeta: css({
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: "8px",
    mt: "8px",
    px: "4px",
    fontFamily: "mono",
    fontSize: "12px",
    letterSpacing: "0.08em",
    textTransform: "uppercase",
    color: "ink.muted",
  }),
  composerHint: css({
    display: { base: "none", sm: "inline" },
  }),
  composerMetaRight: css({
    display: "inline-flex",
    alignItems: "center",
    gap: "8px",
    marginLeft: "auto",
  }),
  usageMetaBtn: css({
    display: "inline-flex",
    alignItems: "center",
    gap: "4px",
    minHeight: { base: "44px", md: "auto" },
    px: "4px",
    py: "2px",
    border: "none",
    borderRadius: "6px",
    bg: "transparent",
    color: "ink.tertiary",
    fontFamily: "inherit",
    fontSize: "inherit",
    letterSpacing: "inherit",
    textTransform: "inherit",
    cursor: "pointer",
    transition: "color 0.15s, background 0.15s",
    _hover: { color: "accent.fg", bg: "surface.raised" },
  }),
  landing: css({
    flex: 1,
    overflowY: "auto",
    display: "flex",
    flexDirection: "column",
    justifyContent: "center",
    gap: "24px",
    width: "100%",
    maxWidth: "680px",
    mx: "auto",
    px: "24px",
    py: "32px",
  }),
  loadingSpinner: css({
    width: "18px",
    height: "18px",
    borderRadius: "full",
    border: "2px solid currentColor",
    borderTopColor: "transparent",
    opacity: 0.75,
    animation: "harlan-spin 0.8s linear infinite",
  }),
  inlineRetryBtn: css({
    ml: "4px",
    px: "6px",
    py: "2px",
    border: "1px solid token(colors.line.medium)",
    borderRadius: "6px",
    bg: "surface.panel",
    color: "ink.secondary",
    fontFamily: "inherit",
    fontSize: "inherit",
    cursor: "pointer",
    _hover: { borderColor: "accent.lineStrong", color: "accent.fg" },
  }),
  landingMark: css({
    width: "44px",
    height: "44px",
    borderRadius: "12px",
    bg: "accent.solid",
    color: "accent.ink",
    display: "grid",
    placeItems: "center",
    boxShadow: "lift",
  }),
  landingTitle: css({
    fontSize: { base: "28px", md: "36px" },
    fontWeight: "600",
    letterSpacing: "-0.035em",
    lineHeight: "1.12",
    maxWidth: "18ch",
    color: "ink.strong",
  }),
  landingText: css({
    fontSize: "14px",
    lineHeight: "1.65",
    color: "ink.tertiary",
    maxWidth: "52ch",
    mt: "8px",
  }),
  landingActions: css({
    display: "flex",
    flexDirection: "column",
    gap: "12px",
    maxWidth: "520px",
  }),
  actionRow: css({
    display: "flex",
    alignItems: "center",
    gap: "12px",
    width: "100%",
    px: "16px",
    py: "16px",
    textAlign: "left",
    border: "1px solid token(colors.line.base)",
    borderRadius: "12px",
    bg: "surface.panel",
    color: "inherit",
    cursor: "pointer",
    transition: "border-color 0.15s, background 0.15s, transform 0.12s",
    _hover: { borderColor: "accent.lineStrong", bg: "surface.raised" },
    _active: { transform: "translateY(1px)" },
  }),
  actionIcon: css({
    width: "32px",
    height: "32px",
    borderRadius: "8px",
    display: "grid",
    placeItems: "center",
    flexShrink: 0,
    bg: "surface.raised",
    border: "1px solid token(colors.line.subtle)",
    color: "accent.fg",
  }),
  actionText: css({ flex: 1, minWidth: 0 }),
  actionTitle: css({ fontSize: "13.5px", fontWeight: "600", color: "ink.strong" }),
  actionDesc: css({ fontSize: "12px", color: "ink.tertiary", mt: "2px", lineHeight: "1.5" }),
  actionArrow: css({ color: "ink.muted", flexShrink: 0 }),
  overview: css({
    flex: 1,
    overflowY: "auto",
    width: "100%",
    maxWidth: "740px",
    mx: "auto",
    px: "24px",
    py: { base: "32px", md: "48px" },
    display: "flex",
    flexDirection: "column",
    gap: "24px",
  }),
  overviewTitle: css({
    fontSize: { base: "26px", md: "32px" },
    fontWeight: "600",
    letterSpacing: "-0.035em",
    lineHeight: "1.15",
  }),
  overviewSub: css({
    fontSize: "13.5px",
    color: "ink.tertiary",
    mt: "8px",
    lineHeight: "1.6",
  }),
  overviewSection: css({ display: "flex", flexDirection: "column", gap: "8px" }),
  overviewSectionLabel: css({
    fontFamily: "mono",
    fontSize: "12px",
    letterSpacing: "0.14em",
    textTransform: "uppercase",
    color: "ink.muted",
  }),
  recentList: css({ display: "flex", flexDirection: "column", gap: "4px" }),
  recentItem: css({
    display: "flex",
    alignItems: "center",
    gap: "8px",
    width: "100%",
    px: "12px",
    py: "8px",
    border: "1px solid transparent",
    borderRadius: "8px",
    bg: "transparent",
    color: "ink.primary",
    fontSize: "13px",
    textAlign: "left",
    cursor: "pointer",
    transition: "background 0.15s",
    _hover: { bg: "surface.panel" },
  }),
  recentTitle: css({
    flex: 1,
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  }),
  recentTime: css({
    fontFamily: "mono",
    fontSize: "12px",
    color: "ink.muted",
    flexShrink: 0,
  }),
  tipsGrid: css({
    display: "grid",
    gridTemplateColumns: { base: "1fr", md: "1fr 1fr" },
    gap: "12px",
  }),
  tip: css({
    px: "16px",
    py: "12px",
    border: "1px solid token(colors.line.subtle)",
    borderRadius: "12px",
    bg: "surface.panel",
  }),
  tipLabel: css({
    fontFamily: "mono",
    fontSize: "12px",
    letterSpacing: "0.12em",
    textTransform: "uppercase",
    color: "accent.fg",
  }),
  tipText: css({
    fontSize: "12px",
    color: "ink.tertiary",
    mt: "4px",
    lineHeight: "1.55",
  }),
  inspector: css({
    display: { base: "none", xl: "flex" },
    flexDirection: "column",
    gap: "24px",
    height: "100dvh",
    overflowY: "auto",
    bg: "surface.panel",
    borderLeft: "1px solid token(colors.line.subtle)",
    px: "16px",
    py: "20px",
  }),
  inspSection: css({ display: "flex", flexDirection: "column", gap: "8px" }),
  inspTitle: css({
    fontFamily: "mono",
    fontSize: "12px",
    letterSpacing: "0.16em",
    textTransform: "uppercase",
    color: "ink.muted",
  }),
  inspRow: css({
    display: "flex",
    alignItems: "baseline",
    justifyContent: "space-between",
    gap: "12px",
  }),
  inspKey: css({ fontSize: "12px", color: "ink.muted", flexShrink: 0 }),
  inspValue: css({
    fontFamily: "mono",
    fontSize: "12px",
    color: "ink.primary",
    textAlign: "right",
    wordBreak: "break-all",
    lineHeight: "1.5",
  }),
  inspValueTitle: css({
    fontFamily: "mono",
    fontSize: "12px",
    color: "ink.primary",
    textAlign: "right",
    lineHeight: "1.5",
    wordBreak: "normal",
    overflowWrap: "anywhere",
    display: "-webkit-box",
    WebkitBoxOrient: "vertical",
    WebkitLineClamp: 2,
    overflow: "hidden",
  }),
  toolCard: css({
    border: "1px solid token(colors.line.subtle)",
    borderRadius: "12px",
    bg: "surface.raised",
    px: "12px",
    py: "12px",
  }),
  toolHead: css({
    display: "flex",
    alignItems: "center",
    gap: "6px",
    fontFamily: "mono",
    fontSize: "12px",
    color: "ink.primary",
  }),
  toolDesc: css({
    fontSize: "12px",
    color: "ink.tertiary",
    mt: "4px",
    lineHeight: "1.5",
  }),
  shortcutRow: css({
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: "8px",
    fontSize: "12px",
    color: "ink.tertiary",
  }),
  kbd: css({
    fontFamily: "mono",
    fontSize: "12px",
    color: "ink.primary",
    px: "6px",
    py: "2px",
    border: "1px solid token(colors.line.medium)",
    borderRadius: "6px",
    bg: "surface.raised",
  }),
  modal: css({
    width: "calc(100% - 32px)",
    maxWidth: "520px",
    m: "auto",
    bg: "surface.panel",
    color: "ink.strong",
    border: "1px solid token(colors.line.strong)",
    borderRadius: "16px",
    p: { base: "16px", sm: "24px" },
    maxHeight: "calc(100dvh - 32px)",
    overflowY: "auto",
    boxShadow: "modal",
    animation: "harlan-modal 0.2s cubic-bezier(0.2, 0.8, 0.2, 1)",
    "&::backdrop": {
      background: "token(colors.overlay.modal)",
      animation: "harlan-fade 0.15s ease-out",
    },
  }),
  modalHead: css({
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: "12px",
    mb: "16px",
  }),
  modalTitle: css({
    m: 0,
    fontSize: "17px",
    fontWeight: "600",
    letterSpacing: "-0.02em",
  }),
  modalClose: css({
    width: { base: "44px", md: "30px" },
    height: { base: "44px", md: "30px" },
    display: "inline-grid",
    placeItems: "center",
    border: "none",
    borderRadius: "8px",
    bg: "transparent",
    color: "ink.tertiary",
    cursor: "pointer",
    _hover: { bg: "surface.active", color: "ink.strong" },
  }),
  tabs: css({
    display: "grid",
    gridTemplateColumns: "1fr 1fr",
    gap: "4px",
    p: "4px",
    mb: "16px",
    bg: "surface.canvas",
    border: "1px solid token(colors.line.subtle)",
    borderRadius: "8px",
  }),
  tab: css({
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    gap: "6px",
    border: "none",
    borderRadius: "6px",
    bg: "transparent",
    color: "ink.tertiary",
    fontSize: { base: "12px", sm: "12.5px" },
    fontWeight: "500",
    px: { base: "8px", sm: "12px" },
    py: "8px",
    whiteSpace: "nowrap",
    cursor: "pointer",
    transition: "background 0.15s, color 0.15s",
    _hover: { color: "ink.primary" },
  }),
  tabActive: css({
    bg: "surface.active",
    color: "ink.strong",
    boxShadow: "tab",
  }),
  form: css({ display: "flex", flexDirection: "column", gap: "16px" }),
  field: css({ display: "flex", flexDirection: "column", gap: "6px" }),
  fieldLabel: css({
    fontSize: "12px",
    fontWeight: "500",
    color: "ink.secondary",
    letterSpacing: "0.01em",
  }),
  input: css({
    width: "100%",
    bg: "surface.canvas",
    border: "1px solid token(colors.line.strong)",
    borderRadius: "8px",
    color: "ink.strong",
    fontSize: "13px",
    px: "12px",
    py: "8px",
    outline: "none",
    transition: "border-color 0.15s",
    _hover: { borderColor: "line.hover" },
    _focus: { borderColor: "accent.ring" },
  }),
  selectWrapFull: css({ position: "relative", display: "flex", alignItems: "center", width: "100%" }),
  selectInput: css({
    appearance: "none",
    width: "100%",
    bg: "surface.canvas",
    border: "1px solid token(colors.line.strong)",
    borderRadius: "8px",
    color: "ink.strong",
    fontSize: "13px",
    pl: "12px",
    pr: "32px",
    py: "8px",
    cursor: "pointer",
    outline: "none",
    _hover: { borderColor: "line.hover" },
    _focus: { borderColor: "accent.ring" },
  }),
  modelRow: css({ display: "flex", alignItems: "center", gap: "8px" }),
  modelInput: css({ flex: 1, minWidth: 0 }),
  detectBtn: css({
    display: "inline-flex",
    alignItems: "center",
    gap: "6px",
    flexShrink: 0,
    px: "12px",
    py: "8px",
    border: "1px solid token(colors.line.medium)",
    borderRadius: "8px",
    bg: "surface.raised",
    color: "ink.primary",
    fontSize: "12px",
    fontWeight: "500",
    cursor: "pointer",
    transition: "background 0.15s, border-color 0.15s",
    _hover: { bg: "surface.active", borderColor: "accent.lineStrong" },
    _disabled: { opacity: 0.45, cursor: "not-allowed" },
  }),
  detectOk: css({
    display: "inline-flex",
    alignItems: "center",
    gap: "6px",
    fontSize: "12px",
    color: "ok.fg",
    mt: "2px",
  }),
  detectErr: css({
    fontSize: "12px",
    color: "danger.fg",
    lineHeight: "1.45",
    wordBreak: "break-word",
  }),
  presetGrid: css({
    display: "grid",
    gridTemplateColumns: "1fr 1fr",
    gap: "8px",
  }),
  presetTile: css({
    display: "flex",
    flexDirection: "column",
    gap: "2px",
    textAlign: "left",
    px: { base: "8px", sm: "12px" },
    py: "8px",
    minWidth: 0,
    border: "1px solid token(colors.line.medium)",
    borderRadius: "8px",
    bg: "surface.canvas",
    color: "ink.secondary",
    cursor: "pointer",
    transition: "border-color 0.15s, background 0.15s",
    _hover: { borderColor: "line.hover" },
  }),
  presetTileActive: css({
    borderColor: "accent.ring",
    bg: "surface.active",
    color: "ink.strong",
  }),
  presetName: css({ fontSize: "12.5px", fontWeight: "600" }),
  presetCmd: css({
    fontFamily: "mono",
    fontSize: { base: "10px", sm: "12px" },
    letterSpacing: { base: "-0.02em", sm: "normal" },
    color: "ink.muted",
    overflowWrap: "anywhere",
  }),
  formHint: css({
    fontSize: "12px",
    color: "ink.tertiary",
    lineHeight: "1.55",
    m: 0,
  }),
  fieldHint: css({
    fontSize: "12px",
    color: "ink.muted",
    lineHeight: "1.5",
  }),
  envInput: css({
    fontFamily: "mono",
    fontSize: "12px",
    lineHeight: "1.5",
    resize: "vertical",
    minHeight: "56px",
  }),
  setupBody: css({
    display: "flex",
    flexDirection: "column",
    gap: "16px",
  }),
  setupCallout: css({
    display: "flex",
    alignItems: "flex-start",
    gap: "10px",
    px: "12px",
    py: "10px",
    borderRadius: "8px",
    border: "1px solid token(colors.line.base)",
    bg: "surface.canvas",
    fontSize: "12.5px",
    lineHeight: "1.5",
  }),
  setupCalloutReady: css({
    borderColor: "token(colors.ok.line)",
    bg: "ok.tint",
  }),
  setupCalloutWarn: css({
    borderColor: "token(colors.lab.line)",
    bg: "lab.tint",
  }),
  setupCalloutError: css({
    borderColor: "token(colors.danger.line)",
    bg: "danger.tint",
  }),
  setupCalloutNeutral: css({
    borderColor: "token(colors.line.medium)",
    bg: "surface.canvas",
  }),
  setupCalloutTitle: css({
    fontSize: "13px",
    fontWeight: "600",
    color: "ink.strong",
  }),
  setupCalloutText: css({
    mt: "2px",
    color: "ink.secondary",
    whiteSpace: "pre-wrap",
    overflowWrap: "anywhere",
  }),
  setupPulse: css({
    width: "8px",
    height: "8px",
    mt: "5px",
    borderRadius: "full",
    bg: "accent.fg",
    flexShrink: 0,
    animation: "harlan-pulse 1.2s ease-in-out infinite",
  }),
  setupReadyIcon: css({ color: "ok.fg", flexShrink: 0, mt: "2px" }),
  setupWarnIcon: css({ color: "lab.fg", flexShrink: 0, mt: "2px" }),
  setupCommandCard: css({
    display: "flex",
    flexDirection: "column",
    gap: "8px",
    px: "12px",
    py: "12px",
    borderRadius: "8px",
    border: "1px solid token(colors.line.medium)",
    bg: "surface.canvas",
  }),
  setupCommandLabel: css({
    fontFamily: "mono",
    fontSize: "12px",
    letterSpacing: "0.1em",
    textTransform: "uppercase",
    color: "ink.muted",
  }),
  setupCommandRow: css({
    display: "flex",
    flexDirection: { base: "column", sm: "row" },
    alignItems: { base: "flex-start", sm: "flex-start" },
    gap: "8px",
  }),
  setupCommand: css({
    flex: 1,
    minWidth: 0,
    px: "8px",
    py: "8px",
    borderRadius: "6px",
    border: "1px solid token(colors.line.subtle)",
    bg: "surface.panel",
    color: "ink.strong",
    fontFamily: "mono",
    fontSize: "12px",
    lineHeight: "1.5",
    whiteSpace: "pre-wrap",
    overflowWrap: "anywhere",
  }),
  setupCopyBtn: css({
    display: "inline-flex",
    alignItems: "center",
    gap: "6px",
    flexShrink: 0,
    minHeight: { base: "44px", md: "auto" },
    px: "10px",
    py: "6px",
    border: "1px solid token(colors.line.medium)",
    borderRadius: "6px",
    bg: "surface.raised",
    color: "ink.primary",
    fontSize: "12px",
    fontWeight: "500",
    cursor: "pointer",
    transition: "border-color 0.15s, color 0.15s, background 0.15s",
    _hover: { borderColor: "accent.lineStrong", color: "accent.fg" },
  }),
  setupHint: css({
    fontSize: "12px",
    color: "ink.tertiary",
    lineHeight: "1.55",
    m: 0,
  }),
  setupCopyError: css({
    fontSize: "12px",
    color: "danger.fg",
    lineHeight: "1.5",
    m: 0,
  }),
  setupMeta: css({
    display: "flex",
    flexDirection: "column",
    gap: "8px",
    px: "12px",
    py: "10px",
    borderRadius: "8px",
    border: "1px solid token(colors.line.subtle)",
    bg: "surface.canvas",
  }),
  setupMetaRow: css({
    display: "flex",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: "12px",
  }),
  setupMetaKey: css({
    flexShrink: 0,
    fontFamily: "mono",
    fontSize: "12px",
    letterSpacing: "0.08em",
    textTransform: "uppercase",
    color: "ink.muted",
  }),
  setupMetaValue: css({
    fontSize: "12px",
    color: "ink.primary",
    textAlign: "right",
    overflowWrap: "anywhere",
  }),
  setupMetaPath: css({
    fontFamily: "mono",
    fontSize: "12px",
    color: "ink.primary",
    textAlign: "right",
    overflowWrap: "anywhere",
    minWidth: 0,
  }),
  setupAuthHead: css({
    display: "flex",
    alignItems: "flex-start",
    gap: "10px",
  }),
  setupAuthHeadTerminal: css({
    display: { base: "none", sm: "flex" },
    alignItems: "flex-start",
    gap: "10px",
  }),
  setupAuthHeadText: css({ minWidth: 0 }),
  setupAuthTitle: css({
    fontSize: "13.5px",
    fontWeight: "600",
    color: "ink.strong",
  }),
  setupAuthDesc: css({
    mt: "2px",
    fontSize: "12px",
    lineHeight: "1.5",
    color: "ink.secondary",
    overflowWrap: "anywhere",
  }),
  setupAuthCard: css({
    display: "flex",
    flexDirection: "column",
    gap: "12px",
    p: "12px",
    borderRadius: "12px",
    border: "1px solid token(colors.line.medium)",
    bg: "surface.canvas",
  }),
  setupEnvList: css({
    fontFamily: "mono",
    fontSize: "12px",
    color: "ink.primary",
    overflowWrap: "anywhere",
  }),
  setupTerminalShell: css({
    borderRadius: "12px",
    border: "1px solid token(colors.line.strong)",
    bg: "surface.canvas",
    p: "8px",
    overflow: "hidden",
  }),
  setupTerminalHost: css({
    width: "100%",
    height: { base: "200px", sm: "320px" },
    "& .xterm": { height: "100%" },
    "& .xterm-viewport": { borderRadius: "6px" },
  }),
  setupMethodsCard: css({
    display: "flex",
    flexDirection: "column",
    gap: "12px",
    p: "12px",
    borderRadius: "12px",
    border: "1px solid token(colors.line.medium)",
    bg: "surface.canvas",
  }),
  setupMethodsHead: css({
    display: "flex",
    flexDirection: "column",
    gap: "2px",
  }),
  setupMethodList: css({
    display: "flex",
    flexDirection: "column",
    gap: "8px",
  }),
  setupMethodRow: css({
    display: "flex",
    alignItems: "center",
    gap: "8px",
    width: "100%",
    px: "10px",
    py: "8px",
    minHeight: { base: "44px", md: "auto" },
    border: "1px solid token(colors.line.subtle)",
    borderRadius: "8px",
    bg: "surface.panel",
    color: "inherit",
    textAlign: "left",
    fontFamily: "inherit",
    cursor: "pointer",
    transition: "border-color 0.15s, background 0.15s",
    _hover: { borderColor: "accent.lineStrong", bg: "surface.raised" },
  }),
  setupMethodName: css({
    display: "block",
    fontSize: "13px",
    fontWeight: "500",
    color: "ink.strong",
  }),
  setupMethodDesc: css({
    display: "block",
    mt: "2px",
    fontSize: "12px",
    lineHeight: "1.5",
    color: "ink.secondary",
    overflowWrap: "anywhere",
  }),
  setupMethodBadge: css({
    flexShrink: 0,
    px: "8px",
    py: "2px",
    borderRadius: "full",
    border: "1px solid token(colors.line.medium)",
    bg: "surface.canvas",
    fontFamily: "mono",
    fontSize: "12px",
    letterSpacing: "0.04em",
    color: "ink.secondary",
    whiteSpace: "nowrap",
  }),
  setupDetails: css({
    display: "flex",
    flexDirection: "column",
    gap: "8px",
    px: "12px",
    py: "10px",
    borderRadius: "10px",
    border: "1px solid token(colors.line.subtle)",
    bg: "surface.canvas",
    "&[open]": { gap: "10px" },
  }),
  setupDetailsPlain: css({
    display: "flex",
    flexDirection: "column",
    gap: "8px",
    "&[open]": { gap: "10px" },
  }),
  setupDetailsSummary: css({
    display: "flex",
    alignItems: "center",
    minHeight: { base: "44px", md: "auto" },
    cursor: "pointer",
    fontFamily: "mono",
    fontSize: "12px",
    letterSpacing: "0.04em",
    color: "ink.secondary",
    userSelect: "none",
    _hover: { color: "accent.fg" },
  }),
  setupLogoutRow: css({
    display: "flex",
    justifyContent: "flex-start",
  }),
  setupInlineActions: css({
    display: "flex",
    justifyContent: "flex-end",
    gap: "8px",
    mt: "10px",
  }),
  switchBody: css({
    display: "flex",
    flexDirection: "column",
    gap: "16px",
  }),
  switchCurrent: css({
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: "12px",
    px: "12px",
    py: "8px",
    borderRadius: "8px",
    border: "1px solid token(colors.line.subtle)",
    bg: "surface.canvas",
  }),
  switchLabel: css({
    fontFamily: "mono",
    fontSize: "12px",
    letterSpacing: "0.08em",
    textTransform: "uppercase",
    color: "ink.muted",
  }),
  switchValue: css({
    fontSize: "13px",
    fontWeight: "500",
    color: "ink.strong",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    minWidth: 0,
  }),
  switchList: css({
    display: "flex",
    flexDirection: "column",
    gap: "8px",
    maxHeight: "220px",
    overflowY: "auto",
  }),
  switchOption: css({
    width: "100%",
    px: "12px",
    py: "8px",
    textAlign: "left",
    color: "inherit",
    fontFamily: "inherit",
    cursor: "pointer",
    _disabled: { opacity: 0.6, cursor: "not-allowed" },
  }),
  switchCheck: css({
    display: "inline-grid",
    placeItems: "center",
    flexShrink: 0,
    color: "accent.fg",
  }),
  switchSpinner: css({
    width: "12px",
    height: "12px",
    borderRadius: "full",
    border: "2px solid currentColor",
    borderTopColor: "transparent",
    animation: "harlan-spin 0.7s linear infinite",
  }),
  formError: css({
    display: "flex",
    alignItems: "flex-start",
    gap: "8px",
    px: "12px",
    py: "8px",
    borderRadius: "8px",
    border: "1px solid token(colors.danger.line)",
    bg: "danger.tint",
    color: "ink.primary",
    fontSize: "12px",
    lineHeight: "1.5",
  }),
  modalActions: css({
    display: "flex",
    justifyContent: "flex-end",
    gap: "8px",
    mt: "4px",
  }),
  primaryBtn: css({
    display: "inline-flex",
    alignItems: "center",
    gap: "6px",
    px: "16px",
    py: "8px",
    minHeight: { base: "44px", md: "auto" },
    border: "none",
    borderRadius: "8px",
    bg: "accent.solid",
    color: "accent.ink",
    fontSize: "12.5px",
    fontWeight: "600",
    cursor: "pointer",
    transition: "background 0.15s",
    _hover: { bg: "accent.hover" },
    _disabled: { opacity: 0.5, cursor: "not-allowed" },
  }),
  ghostBtn: css({
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    gap: "6px",
    px: "16px",
    py: "8px",
    minHeight: { base: "44px", md: "auto" },
    border: "1px solid token(colors.line.medium)",
    borderRadius: "8px",
    bg: "transparent",
    color: "ink.secondary",
    fontSize: "12.5px",
    cursor: "pointer",
    transition: "background 0.15s",
    _hover: { bg: "surface.raised" },
    _disabled: { opacity: 0.55, cursor: "not-allowed" },
  }),
  settingsRow: css({
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: "8px",
    width: "100%",
    px: "8px",
    py: "8px",
    minHeight: { base: "44px", md: "auto" },
    mb: "0px",
    border: "1px solid token(colors.line.subtle)",
    borderRadius: "8px",
    bg: "surface.raised",
    color: "ink.secondary",
    fontFamily: "mono",
    fontSize: "12px",
    letterSpacing: "0.08em",
    textTransform: "uppercase",
    cursor: "pointer",
    transition: "border-color 0.15s, color 0.15s, background 0.15s",
    _hover: { borderColor: "accent.lineStrong", color: "accent.fg" },
  }),
  settingsRowActive: css({
    borderColor: "accent.line",
    bg: "surface.active",
    color: "accent.fg",
  }),
  settingsRowLabel: css({
    display: "inline-flex",
    alignItems: "center",
    gap: "6px",
  }),
  settingsRowValue: css({ color: "ink.primary" }),
  settingsPage: css({
    flex: 1,
    overflowY: "auto",
    width: "100%",
    maxWidth: "760px",
    mx: "auto",
    px: "24px",
    py: { base: "32px", md: "48px" },
    display: "flex",
    flexDirection: "column",
    gap: "24px",
  }),
  settingsPageTitle: css({
    fontSize: { base: "26px", md: "32px" },
    fontWeight: "600",
    letterSpacing: "-0.035em",
    lineHeight: "1.15",
  }),
  settingsPageSub: css({
    fontSize: "13.5px",
    color: "ink.tertiary",
    mt: "8px",
    lineHeight: "1.6",
  }),
  settingsCard: css({
    px: { base: "16px", md: "20px" },
    py: "16px",
    border: "1px solid token(colors.line.subtle)",
    borderRadius: "12px",
    bg: "surface.panel",
  }),
  settingsSection: css({
    display: "flex",
    flexDirection: "column",
    gap: "12px",
  }),
  settingsSectionHead: css({
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: "12px",
  }),
  addAccountBtn: css({
    display: "inline-flex",
    alignItems: "center",
    gap: "6px",
    px: "8px",
    py: "4px",
    minHeight: { base: "44px", md: "auto" },
    border: "1px solid token(colors.line.base)",
    borderRadius: "8px",
    bg: "surface.raised",
    color: "ink.primary",
    fontSize: "12px",
    fontWeight: "500",
    cursor: "pointer",
    transition: "border-color 0.15s, color 0.15s",
    _hover: { borderColor: "accent.lineStrong", color: "accent.fg" },
  }),
  settingsAccounts: css({
    display: "flex",
    flexDirection: "column",
    gap: "8px",
  }),
  settingsAccount: css({
    display: "flex",
    alignItems: "center",
    gap: "4px",
    pr: "8px",
    border: "1px solid token(colors.line.subtle)",
    borderRadius: "8px",
    bg: "surface.canvas",
    transition: "border-color 0.15s, background 0.15s",
    _hover: { borderColor: "line.hover" },
  }),
  settingsAccountActive: css({
    borderColor: "accent.line",
    bg: "surface.active",
  }),
  settingsAccountMain: css({
    display: "flex",
    alignItems: "center",
    gap: "8px",
    flex: 1,
    minWidth: 0,
    px: "12px",
    py: "8px",
    border: "none",
    borderRadius: "8px",
    bg: "transparent",
    color: "inherit",
    textAlign: "left",
    cursor: "pointer",
  }),
  activePill: css({
    display: { base: "none", sm: "inline-flex" },
    flexShrink: 0,
    px: "8px",
    py: "2px",
    borderRadius: "full",
    border: "1px solid token(colors.accent.line)",
    bg: "surface.panel",
    fontFamily: "mono",
    fontSize: "12px",
    letterSpacing: "0.06em",
    textTransform: "uppercase",
    color: "accent.fg",
  }),
  settingsEmpty: css({
    px: "12px",
    py: "16px",
    border: "1px dashed token(colors.line.medium)",
    borderRadius: "8px",
    fontSize: "12.5px",
    lineHeight: "1.5",
    color: "ink.tertiary",
    textAlign: "center",
  }),
  settingsLabel: css({
    fontFamily: "mono",
    fontSize: "12px",
    letterSpacing: "0.14em",
    textTransform: "uppercase",
    color: "ink.muted",
  }),
  settingsHint: css({
    fontSize: "12.5px",
    color: "ink.tertiary",
    lineHeight: "1.55",
    m: 0,
  }),
  themeGrid: css({
    display: "grid",
    gridTemplateColumns: { base: "1fr", sm: "repeat(3, minmax(0, 1fr))" },
    gap: "8px",
  }),
  themeTile: css({
    position: "relative",
    display: "flex",
    alignItems: "center",
    gap: "8px",
    pl: "12px",
    pr: "16px",
    py: "8px",
    border: "1px solid token(colors.line.medium)",
    borderRadius: "8px",
    bg: "surface.canvas",
    color: "ink.secondary",
    textAlign: "left",
    cursor: "pointer",
    transition: "border-color 0.15s, background 0.15s, color 0.15s",
    _hover: { borderColor: "line.hover", color: "ink.primary" },
  }),
  themeTileActive: css({
    borderColor: "accent.ring",
    bg: "surface.active",
    color: "ink.strong",
  }),
  themeTileIcon: css({
    width: "24px",
    height: "24px",
    display: "grid",
    placeItems: "center",
    flexShrink: 0,
    borderRadius: "6px",
    border: "1px solid token(colors.line.subtle)",
    bg: "surface.panel",
    color: "accent.fg",
  }),
  themeTileText: css({
    display: "flex",
    flexDirection: "column",
    gap: "2px",
    minWidth: 0,
  }),
  themeTileName: css({
    fontSize: "12.5px",
    fontWeight: "600",
    lineHeight: "1.25",
  }),
  themeTileDesc: css({
    fontSize: "12px",
    color: "ink.tertiary",
    lineHeight: "1.35",
  }),
  themeCheck: css({
    position: "absolute",
    top: "8px",
    right: "8px",
    color: "accent.fg",
  }),
  settingsFoot: css({
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: "12px",
    px: "0px",
    fontFamily: "mono",
    fontSize: "12px",
    letterSpacing: "0.08em",
    textTransform: "uppercase",
    color: "ink.muted",
  }),
};
</script>

<template>
  <div :class="s.app" :data-view="view">
    <div
      v-if="sidebarOpen"
      :class="s.backdrop"
      @click="sidebarOpen = false"
    ></div>

    <aside
      id="app-sidebar"
      :class="[s.sidebar, sidebarOpen ? s.sidebarOpen : '']"
    >
      <div :class="s.brandRow">
        <div :class="s.brandLeft">
          <div :class="s.brandMark">
            <Icon name="gate" :size="19" />
          </div>
          <div>
            <div :class="s.brandName">Harlan</div>
            <div :class="s.brandSub">agent gateway</div>
          </div>
        </div>
        <div :class="s.vaultPill">
          <span
            :class="[s.vaultDot, status.vaultUnlocked ? '' : s.vaultDotOff]"
          ></span>
          {{ status.vaultUnlocked ? "Vault" : "Locked" }}
        </div>
      </div>

      <div :class="s.threadsBlock">
        <div :class="s.sectionHead">
          <span :class="s.sectionLabel">Chats</span>
          <NewChatButton
            v-if="selectedAccount"
            variant="sidebar"
            :accounts="accounts"
            :selected-account-id="selectedAccountId"
            :lock-other-accounts="streaming"
            @start="newThread"
          />
        </div>
        <div v-if="selectedAccount" :class="s.threadList">
          <div
            v-if="threadsLoading"
            :class="s.listEmpty"
            role="status"
            aria-live="polite"
          >
            Loading chats…
          </div>
          <div
            v-else-if="threadsError"
            :class="s.listEmpty"
            role="alert"
            :title="threadsError"
          >
            Could not load chats.
            <button
              type="button"
              :class="s.inlineRetryBtn"
              @click="retryThreads"
            >
              Retry
            </button>
          </div>
          <template v-else>
            <div
              v-for="thread in accountThreads"
              :key="thread.id"
              :class="[
                s.threadItem,
                thread.id === selectedThreadId ? s.threadItemActive : '',
              ]"
            >
              <button
                type="button"
                :class="s.threadOpen"
                :aria-current="
                  thread.id === selectedThreadId ? 'true' : undefined
                "
                @click="openThread(thread.id)"
              >
                <span :class="s.threadTitle">{{ thread.title }}</span>
                <span :class="s.threadTime">{{ timeAgo(thread.updatedAt) }}</span>
              </button>
              <button
                type="button"
                :class="s.rowAction"
                title="Delete chat"
                aria-label="Delete chat"
                @click.stop="removeThread(thread.id)"
              >
                <Icon name="trash" :size="12" />
              </button>
            </div>
            <div v-if="accountThreads.length === 0" :class="s.listEmpty">
              No chats yet.
            </div>
          </template>
        </div>
        <div v-else :class="s.listEmpty">
          Choose an account in Settings to start chatting.
        </div>
      </div>

      <div :class="s.sidebarFooter">
        <button
          type="button"
          :class="[s.settingsRow, view === 'settings' ? s.settingsRowActive : '']"
          aria-label="Open settings"
          :aria-current="view === 'settings' ? 'page' : undefined"
          @click="openSettings"
        >
          <span :class="s.settingsRowLabel">
            <Icon name="settings" :size="14" />
            Settings
          </span>
          <span :class="s.settingsRowValue">{{ themeLabel }}</span>
        </button>
        <div :class="s.footerRow">
          <span>Vault</span>
          <span :class="s.footerValue">
            <Icon
              :name="status.vaultUnlocked ? 'unlock' : 'lock'"
              :size="11"
            />
            {{ vaultLabel }}
          </span>
        </div>
        <div :class="s.footerRow">
          <span>Transport</span>
          <span :class="s.footerValue">Tailscale · local</span>
        </div>
      </div>
    </aside>

    <main :class="s.main">
      <header :class="s.header">
        <button
          v-if="view === 'settings'"
          :class="s.backBtn"
          aria-label="Back to chat"
          @click="closeSettings"
        >
          <Icon name="arrow-left" :size="17" />
        </button>
        <button
          v-else
          :class="s.menuBtn"
          aria-label="Open sidebar"
          aria-controls="app-sidebar"
          :aria-expanded="sidebarOpen"
          @click="sidebarOpen = true"
        >
          <Icon name="menu" :size="17" />
        </button>
        <div :class="s.headerText">
          <div :class="s.headerTitle">
            {{
              view === "settings"
                ? "Settings"
                : selectedThread
                  ? selectedThread.title
                  : selectedAccount
                    ? "Chats"
                    : "Harlan"
            }}
          </div>
          <div
            :class="[
              s.headerSub,
              view !== 'settings' &&
              selectedThread &&
              selectedAccount?.kind === 'api'
                ? s.headerSubApi
                : '',
            ]"
          >
            <template v-if="view === 'settings'">
              Appearance and accounts
            </template>
            <template v-else-if="selectedThread && selectedAccount">
              Conversation
            </template>
            <template v-else-if="selectedAccount">
              Recent conversations
            </template>
            <template v-else>
              Private agent console
            </template>
          </div>
        </div>
        <div :class="s.headerRight">
          <div v-if="streaming" :class="s.streamPill">
            <span :class="s.streamDot"></span>
            Working
          </div>
          <div v-if="modelPickerVisible" :class="s.modelPicker">
            <span :class="s.pickerLabel">Model</span>
            <div :class="s.selectWrap">
              <select
                :class="s.selectSm"
                :value="currentModel"
                :disabled="
                  updatingModel ||
                  acpModelLoading ||
                  (selectedAccount?.kind === 'acp' && streaming)
                "
                aria-label="Model"
                @change="onModelChange"
              >
                <option
                  v-if="acpModelLoading && headerModelOptions.length === 0"
                  value=""
                >
                  Loading model…
                </option>
                <option
                  v-for="m in headerModelOptions"
                  :key="m.id"
                  :value="m.id"
                  :title="m.description ?? undefined"
                >
                  {{ m.label ?? m.id }}
                </option>
              </select>
              <Icon name="chevron" :size="12" :class="s.selectChevron" />
            </div>
          </div>
          <button
            v-if="view !== 'settings' && selectedThread && selectedAccount"
            type="button"
            :class="s.switchAccountBtn"
            :disabled="streaming || threadLoading || !threadReady"
            aria-label="Switch account"
            :title="`Switch account (currently ${selectedAccount.label})`"
            @click="openSwitchAccount"
          >
            <Icon
              :name="selectedAccount.kind === 'acp' ? 'terminal' : 'key'"
              :size="14"
            />
            <span :class="s.switchAccountLabel">
              {{ selectedAccount.label }}
            </span>
            <Icon name="chevron" :size="11" :class="s.switchChevron" />
          </button>
        </div>
      </header>

      <template v-if="initializing">
        <section :class="s.landing" role="status" aria-live="polite">
          <div :class="s.landingMark">
            <span :class="s.loadingSpinner"></span>
          </div>
          <div>
            <h1 :class="s.landingTitle">Opening your console.</h1>
            <p :class="s.landingText">
              Loading accounts and recent chats…
            </p>
          </div>
        </section>
      </template>

      <template v-else-if="accountsError">
        <section :class="s.landing" role="alert">
          <div :class="s.landingMark">
            <Icon name="alert" :size="25" />
          </div>
          <div>
            <h1 :class="s.landingTitle">Could not reach Harlan.</h1>
            <p :class="s.landingText">{{ accountsError }}</p>
          </div>
          <button type="button" :class="s.primaryBtn" @click="retryAccounts">
            Try again
          </button>
        </section>
      </template>

      <template v-else-if="view === 'settings'">
        <section :class="s.settingsPage">
          <div>
            <h1 :class="s.settingsPageTitle">Console settings.</h1>
            <p :class="s.settingsPageSub">
              Choose how Harlan looks and manage the accounts it can use from
              this device.
            </p>
          </div>

          <div :class="s.settingsCard">
            <div :class="s.settingsSection">
              <div :class="s.settingsLabel">Appearance</div>
              <p :class="s.settingsHint">
                Choose how Harlan looks on this device. The preference is
                stored in this browser.
              </p>
              <div
                ref="themeGridEl"
                :class="s.themeGrid"
                role="radiogroup"
                aria-label="Theme"
                @keydown="onThemeKeydown"
              >
                <button
                  v-for="option in themeOptions"
                  :key="option.id"
                  type="button"
                  role="radio"
                  :aria-checked="themePref === option.id"
                  :tabindex="themePref === option.id ? 0 : -1"
                  :data-theme-id="option.id"
                  :class="[
                    s.themeTile,
                    themePref === option.id ? s.themeTileActive : '',
                  ]"
                  @click="setTheme(option.id)"
                >
                  <span :class="s.themeTileIcon">
                    <Icon :name="option.icon" :size="14" />
                  </span>
                  <span :class="s.themeTileText">
                    <span :class="s.themeTileName">{{ option.label }}</span>
                    <span :class="s.themeTileDesc">{{ option.desc }}</span>
                  </span>
                  <span v-if="themePref === option.id" :class="s.themeCheck">
                    <Icon name="check" :size="13" />
                  </span>
                </button>
              </div>
            </div>
          </div>

          <div :class="s.settingsCard">
            <div :class="s.settingsSection">
              <div :class="s.settingsSectionHead">
                <div :class="s.settingsLabel">Accounts</div>
                <button
                  type="button"
                  :class="s.addAccountBtn"
                  @click="openAddAccount('acp')"
                >
                  <Icon name="plus" :size="13" />
                  Add account
                </button>
              </div>
              <p :class="s.settingsHint">
                Pick the account chats use, or remove an account and its chats.
              </p>
              <div :class="s.settingsAccounts">
                <div
                  v-for="account in accounts"
                  :key="account.id"
                  :class="[
                    s.settingsAccount,
                    account.id === selectedAccountId
                      ? s.settingsAccountActive
                      : '',
                  ]"
                >
                  <button
                    type="button"
                    :class="s.settingsAccountMain"
                    :aria-pressed="account.id === selectedAccountId"
                    @click="selectFromSettings(account.id)"
                  >
                    <span :class="s.accountIcon">
                      <Icon
                        :name="account.kind === 'acp' ? 'terminal' : 'key'"
                        :size="15"
                      />
                    </span>
                    <span :class="s.accountText">
                      <span :class="s.accountLabel">{{ account.label }}</span>
                      <span :class="s.accountMeta">
                        {{ account.kind === "acp" ? "ACP" : "API" }} ·
                        {{
                          account.kind === "acp"
                            ? (account.provider ?? "custom")
                            : (account.provider ?? "api")
                        }}
                      </span>
                    </span>
                    <span
                      v-if="account.id === selectedAccountId"
                      :class="s.activePill"
                    >
                      Active
                    </span>
                  </button>
                  <button
                    v-if="account.kind === 'acp'"
                    type="button"
                    :class="s.rowAction"
                    title="Set up sign-in and directories"
                    :aria-label="`Set up ${account.label}`"
                    @click="openAcpSetup(account)"
                  >
                    <Icon name="terminal" :size="13" />
                  </button>
                  <button
                    type="button"
                    :class="s.rowAction"
                    title="Delete account and chats"
                    :aria-label="`Delete ${account.label}`"
                    @click="removeAccount(account.id)"
                  >
                    <Icon name="trash" :size="13" />
                  </button>
                </div>
                <div v-if="accounts.length === 0" :class="s.settingsEmpty">
                  No accounts yet. Add an ACP harness or an API key to start
                  chatting.
                </div>
              </div>
            </div>
          </div>

          <div :class="s.settingsFoot">
            <span>
              {{ accounts.length }}
              {{ accounts.length === 1 ? "account" : "accounts" }} · Theme ·
              {{ themeLabel }}
            </span>
            <button :class="s.primaryBtn" @click="closeSettings">
              Done
            </button>
          </div>
        </section>
      </template>

      <template v-else-if="selectedThread && selectedAccount">
        <div :class="s.messagesWrap">
          <section
            ref="messagesEl"
            :class="s.messages"
            aria-label="Conversation"
            :aria-busy="streaming || threadFetching"
            @scroll="onMessagesScroll"
          >
            <div
              :class="s.messagesInner"
              role="log"
              aria-live="polite"
              aria-relevant="additions text"
            >
              <div
                v-if="threadLoading"
                :class="s.chatEmpty"
                role="status"
                aria-live="polite"
              >
                <div :class="s.chatEmptyHead">
                  <span :class="s.loadingSpinner"></span>
                  <div :class="s.chatEmptyTitle">
                    Loading conversation…
                  </div>
                </div>
                <p :class="s.chatEmptyText">
                  Fetching the latest messages.
                </p>
              </div>
              <div
                v-else-if="threadError"
                :class="s.chatEmpty"
                role="alert"
              >
                <div :class="s.chatEmptyHead">
                  <span :class="s.chatEmptyIcon">
                    <Icon name="alert" :size="17" />
                  </span>
                  <div :class="s.chatEmptyTitle">
                    Could not load this chat
                  </div>
                </div>
                <p :class="s.chatEmptyText">{{ threadError }}</p>
                <button
                  type="button"
                  :class="s.primaryBtn"
                  @click="retryThread"
                >
                  Try again
                </button>
              </div>
              <div v-else-if="messages.length === 0" :class="s.chatEmpty">
                <div :class="s.chatEmptyHead">
                  <span :class="s.chatEmptyIcon">
                    <Icon name="chat" :size="17" />
                  </span>
                  <div :class="s.chatEmptyTitle">
                    Start a conversation
                  </div>
                </div>
                <p :class="s.chatEmptyText">
                  Ask a question, describe a task, or pick a starter prompt.
                </p>
                <div :class="s.promptChips">
                  <button
                    v-for="prompt in starterPrompts"
                    :key="prompt"
                    type="button"
                    :class="s.promptChip"
                    @click="usePrompt(prompt)"
                  >
                    {{ prompt }}
                  </button>
                </div>
              </div>
              <template v-for="message in messages" :key="message.id">
              <div
                v-if="message.role === 'user'"
                :class="[s.message, s.userMessage]"
              >
                <div :class="s.userMeta">{{ formatTime(message.createdAt) }}</div>
                <div :class="s.userBubble">
                  <template v-for="(part, index) in message.parts" :key="index">
                    <span v-if="part.type === 'text'">{{ part.text }}</span>
                    <AttachmentCard
                      v-else-if="
                        part.type === 'attachment' || part.type === 'link'
                      "
                      :part="part"
                    />
                  </template>
                </div>
              </div>

              <template v-else>
              <div
                v-if="compactionPart(message)"
                :class="s.compactionRow"
              >
                <div :class="s.compactionCard">
                  <div :class="s.compactionHead">
                    <span :class="s.compactionIcon">
                      <Icon name="spark" :size="14" />
                    </span>
                    <div :class="s.compactionHeading">
                      <div :class="s.compactionTitle">
                        Conversation compacted
                      </div>
                      <div :class="s.compactionMeta">
                        {{
                          compactionPart(message)?.fromLabel ??
                          "Previous account"
                        }}
                        <template v-if="compactionPart(message)?.toLabel">
                          → {{ compactionPart(message)?.toLabel }}
                        </template>
                        · {{ formatTime(message.createdAt) }}
                      </div>
                    </div>
                  </div>
                  <details :class="s.compactionDetails">
                    <summary>View handoff summary</summary>
                    <div :class="s.compactionText">
                      {{ compactionPart(message)?.text }}
                    </div>
                  </details>
                </div>
              </div>
              <div v-else :class="[s.message, s.assistantMessage]">
                <div :class="s.assistantMeta">
                  <div :class="s.assistantAvatar">
                    <Icon name="gate" :size="13" />
                  </div>
                  <span :class="s.assistantName">Assistant</span>
                  <span :class="s.assistantTime">
                    {{ formatTime(message.createdAt) }}
                  </span>
                </div>
                <div :class="s.assistantBody">
                  <div
                    v-if="
                      streaming &&
                      message.parts.length === 0 &&
                      message.id === messages[messages.length - 1]?.id
                    "
                    :class="s.typing"
                    aria-hidden="true"
                  >
                    <span :class="s.typingDots">
                      <span :class="s.typingDot"></span>
                      <span :class="[s.typingDot, s.typingDot2]"></span>
                      <span :class="[s.typingDot, s.typingDot3]"></span>
                    </span>
                    Thinking
                  </div>
                  <template v-for="(part, index) in message.parts" :key="index">
                    <div
                      v-if="part.type === 'text'"
                      :class="s.markdown"
                      v-html="renderMarkdown(part.text)"
                    ></div>

                    <details
                      v-else-if="part.type === 'thought'"
                      :class="s.thought"
                    >
                      <summary>
                        <Icon name="chevron" :size="11" />
                        Reasoning
                      </summary>
                      <div :class="s.thoughtBody">{{ part.text }}</div>
                    </details>

                    <AttachmentCard
                      v-else-if="
                        part.type === 'attachment' || part.type === 'link'
                      "
                      :part="part"
                    />

                    <details
                      v-else-if="part.type === 'tool_call'"
                      :class="s.trace"
                      :open="isRunningStatus(part.status)"
                    >
                      <summary :class="s.traceSummary">
                        <span
                          :class="[s.traceLed, toolLedClass(part.status)]"
                        ></span>
                        <span :class="s.traceName">
                          {{ part.name ?? "tool" }}
                        </span>
                        <span :class="s.traceTitle">{{ part.title }}</span>
                        <span :class="s.traceStatus">
                          {{ part.status ?? "pending" }}
                        </span>
                        <Icon
                          name="chevron"
                          :size="13"
                          :class="s.traceChevron"
                        />
                      </summary>
                      <div :class="s.traceBody">
                        <div v-if="part.input !== undefined">
                          <div :class="s.traceSectionLabel">Input</div>
                          <pre :class="s.tracePre">{{ pretty(part.input) }}</pre>
                        </div>
                        <div
                          v-if="part.content && part.content.length"
                          :class="s.traceContent"
                        >
                          <div :class="s.traceSectionLabel">Result</div>
                          <template
                            v-for="(content, contentIndex) in part.content"
                            :key="contentIndex"
                          >
                            <pre
                              v-if="content.type === 'text'"
                              :class="s.tracePre"
                              >{{ content.text }}</pre
                            >
                            <AttachmentCard
                              v-else-if="
                                content.type === 'attachment' ||
                                content.type === 'link'
                              "
                              :part="content"
                            />
                            <div
                              v-else-if="content.type === 'diff'"
                              :class="s.diffBlock"
                            >
                              <div :class="s.diffPath">{{ content.path }}</div>
                              <pre :class="s.diffPre"
                                ><span
                                  v-if="content.oldText"
                                  :class="s.diffRemoved"
                                  >{{ content.oldText }}</span
                                ><span :class="s.diffAdded">{{
                                  content.newText
                                }}</span></pre
                              >
                            </div>
                            <div
                              v-else-if="content.type === 'terminal'"
                              :class="s.traceChip"
                            >
                              Terminal · {{ content.terminalId }}
                            </div>
                            <div
                              v-else-if="content.type === 'session'"
                              :class="s.traceChip"
                            >
                              Session · {{ content.sessionId }}
                            </div>
                          </template>
                        </div>
                        <div
                          v-if="
                            part.output !== undefined &&
                            !(part.content && part.content.length)
                          "
                        >
                          <div :class="s.traceSectionLabel">Output</div>
                          <pre :class="s.tracePre">{{ pretty(part.output) }}</pre>
                        </div>
                      </div>
                    </details>

                    <div
                      v-else-if="part.type === 'error'"
                      :class="s.errorCallout"
                      role="alert"
                    >
                      <Icon name="alert" :size="15" :class="s.errorIcon" />
                      <span>{{ part.message }}</span>
                    </div>

                    <div
                      v-else-if="part.type === 'stopped'"
                      :class="s.stoppedNote"
                    >
                      Response stopped
                    </div>
                  </template>
                </div>
                <div v-if="messageText(message)" :class="s.messageActions">
                  <button
                    type="button"
                    :class="s.messageActionBtn"
                    :aria-label="
                      copiedMessageId === message.id
                        ? 'Response copied'
                        : 'Copy response'
                    "
                    @click="copyMessage(message)"
                  >
                    <Icon
                      :name="copiedMessageId === message.id ? 'check' : 'copy'"
                      :size="13"
                    />
                    {{ copiedMessageId === message.id ? "Copied" : "Copy" }}
                  </button>
                </div>
              </div>
              </template>
            </template>
            </div>
          </section>
          <button
            v-if="showJumpToLatest"
            type="button"
            :class="s.jumpBtn"
            @click="jumpToLatest"
          >
            <Icon name="arrow-down" :size="14" />
            Jump to latest
          </button>
        </div>

        <footer :class="s.composerArea">
          <div :class="s.composerInner">
            <span :class="s.srOnly" role="status" aria-live="polite">
              {{ streaming ? "Assistant is responding" : "" }}
            </span>
            <div
              v-if="error"
              :class="[s.composerError, s.errorCallout]"
              role="alert"
            >
              <Icon name="alert" :size="15" :class="s.errorIcon" />
              <span>{{ error }}</span>
            </div>
            <div
              v-if="pendingAttachments.length"
              :class="s.pendingAttachments"
            >
              <div
                v-for="item in pendingAttachments"
                :key="item.tempId"
                :class="s.pendingItem"
              >
                <img
                  v-if="item.kind === 'image' && item.previewUrl"
                  :src="item.previewUrl"
                  alt=""
                  :class="s.pendingThumb"
                />
                <span v-else :class="s.pendingIcon">
                  <Icon name="file" :size="14" />
                </span>
                <span :class="s.pendingText">
                  <span :class="s.pendingName">{{ item.name }}</span>
                  <span
                    :class="[
                      s.pendingMeta,
                      item.error ? s.pendingError : '',
                    ]"
                  >
                    {{
                      item.uploading
                        ? "Uploading…"
                        : (item.error ?? formatBytes(item.size))
                    }}
                  </span>
                </span>
                <button
                  type="button"
                  :class="s.pendingRemove"
                  :aria-label="`Remove ${item.name}`"
                  @click="removePendingAttachment(item.tempId)"
                >
                  <Icon name="close" :size="12" />
                </button>
              </div>
            </div>
            <div
              :class="[s.composerBox, dragActive ? s.composerBoxDrag : '']"
              @dragover.prevent="dragActive = true"
              @dragleave.prevent="dragActive = false"
              @drop.prevent="onComposerDrop"
            >
              <input
                ref="attachmentInputEl"
                type="file"
                multiple
                :class="s.srOnly"
                tabindex="-1"
                aria-hidden="true"
                @change="onAttachmentInputChange"
              />
              <button
                type="button"
                :class="s.attachBtn"
                :disabled="
                  !selectedThread ||
                  uploadingAttachments ||
                  threadLoading ||
                  Boolean(threadError) ||
                  !threadReady
                "
                aria-label="Attach files"
                title="Attach files"
                @click="openAttachmentPicker"
              >
                <Icon name="paperclip" :size="16" />
              </button>
              <textarea
                ref="textareaEl"
                v-model="draft"
                :class="s.textarea"
                placeholder="Message your agent…"
                aria-label="Message"
                aria-describedby="composer-hint"
                rows="1"
                @keydown.enter.exact="onComposerEnter"
                @paste="onComposerPaste"
              ></textarea>
              <button
                v-if="streaming"
                type="button"
                :class="s.stopBtn"
                aria-label="Stop generating"
                @click="stopStreaming"
              >
                <Icon name="stop" :size="13" />
                Stop
              </button>
              <button
                v-else
                type="button"
                :class="s.sendBtn"
                :disabled="!canSend"
                aria-label="Send message"
                @click="send"
              >
                <Icon name="send" :size="16" />
              </button>
            </div>
            <div :class="s.composerMeta">
              <span id="composer-hint" :class="s.composerHint">
                {{
                  streaming
                    ? "Draft your next message while this runs"
                    : "Enter to send · Shift + Enter for a new line"
                }}
              </span>
              <div :class="s.composerMetaRight">
                <button
                  v-if="metricsActive"
                  type="button"
                  :class="s.usageMetaBtn"
                  :aria-label="`Open usage and quota details (${contextSummary})`"
                  @click="openUsageDialog"
                >
                  <Icon name="gauge" :size="12" />
                  <span>{{ contextSummary }}</span>
                </button>
                <span v-if="streaming">Receiving response…</span>
                <span v-else-if="threadLoading">Loading chat…</span>
                <span v-else>Ready</span>
              </div>
            </div>
          </div>
        </footer>
      </template>

      <template v-else-if="selectedAccount">
        <section :class="s.overview">
          <div>
            <h1 :class="s.overviewTitle">Ready when you are.</h1>
            <p :class="s.overviewSub">
              Start a new chat or pick up one of your recent conversations.
            </p>
          </div>

          <NewChatButton
            variant="overview"
            :accounts="accounts"
            :selected-account-id="selectedAccountId"
            :lock-other-accounts="streaming"
            @start="newThread"
          />

          <div
            v-if="threadsLoading"
            :class="s.listEmpty"
            role="status"
            aria-live="polite"
          >
            Loading chats…
          </div>
          <div
            v-else-if="threadsError"
            :class="s.listEmpty"
            role="alert"
            :title="threadsError"
          >
            Could not load chats.
            <button
              type="button"
              :class="s.inlineRetryBtn"
              @click="retryThreads"
            >
              Retry
            </button>
          </div>
          <div
            v-else-if="accountThreads.length > 0"
            :class="s.overviewSection"
          >
            <div :class="s.overviewSectionLabel">Recent chats</div>
            <div :class="s.recentList">
              <button
                v-for="thread in accountThreads.slice(0, 6)"
                :key="thread.id"
                :class="s.recentItem"
                @click="openThread(thread.id)"
              >
                <Icon name="chat" :size="13" />
                <span :class="s.recentTitle">{{ thread.title }}</span>
                <span :class="s.recentTime">
                  {{ timeAgo(thread.updatedAt) }}
                </span>
              </button>
            </div>
          </div>

          <div :class="s.tipsGrid">
            <div :class="s.tip">
              <div :class="s.tipLabel">Tool</div>
              <div :class="s.tipText">
                web_search runs on Lightpanda, a low-memory headless browser
                built for agents.
              </div>
            </div>
            <div :class="s.tip">
              <div :class="s.tipLabel">Privacy</div>
              <div :class="s.tipText">
                API keys stay encrypted in the local vault. Nothing leaves
                your tailnet except model requests.
              </div>
            </div>
          </div>
        </section>
      </template>

      <template v-else>
        <section :class="s.landing">
          <div :class="s.landingMark">
            <Icon name="gate" :size="25" />
          </div>
          <div>
            <h1 :class="s.landingTitle">Your agents, one quiet console.</h1>
            <p :class="s.landingText">
              Connect Claude Code, Codex, omp, or API-key models behind one
              private chat running on your own machine.
            </p>
          </div>
          <div :class="s.landingActions">
            <button :class="s.actionRow" @click="openAddAccount('acp')">
              <div :class="s.actionIcon">
                <Icon name="terminal" :size="17" />
              </div>
              <div :class="s.actionText">
                <div :class="s.actionTitle">Add an ACP harness</div>
                <div :class="s.actionDesc">
                  Claude Code, Codex, omp, or any ACP-compatible command, each
                  in its own profile.
                </div>
              </div>
              <Icon name="chevron" :size="16" :class="s.actionArrow" />
            </button>
            <button :class="s.actionRow" @click="openAddAccount('api')">
              <div :class="s.actionIcon">
                <Icon name="key" :size="17" />
              </div>
              <div :class="s.actionText">
                <div :class="s.actionTitle">Add an API key</div>
                <div :class="s.actionDesc">
                  Anthropic, OpenAI, OpenCode, or a compatible endpoint. Keys
                  are encrypted in Harlan's vault.
                </div>
              </div>
              <Icon name="chevron" :size="16" :class="s.actionArrow" />
            </button>
          </div>
        </section>
      </template>
    </main>

    <aside v-if="view !== 'settings'" :class="s.inspector">
      <div
        v-if="selectedThread || inspectorDetails.length"
        :class="s.inspSection"
      >
        <div :class="s.inspTitle">Session</div>
        <div v-if="selectedThread" :class="s.inspRow">
          <span :class="s.inspKey">Thread</span>
          <span :class="s.inspValueTitle" :title="selectedThread.title">
            {{ selectedThread.title }}
          </span>
        </div>
        <div v-for="row in inspectorDetails" :key="row.label" :class="s.inspRow">
          <span :class="s.inspKey">{{ row.label }}</span>
          <span :class="s.inspValue">{{ row.value }}</span>
        </div>
      </div>

      <div v-if="metricsActive" :class="s.inspSection">
        <div :class="s.inspTitle">Usage</div>
        <UsagePanel
          :metrics="currentMetrics"
          :loading="metricsLoading"
          :refreshing="metricsRefreshing"
          :error="metricsError"
          @refresh="refreshThreadMetrics"
        />
      </div>

      <div :class="s.inspSection">
        <div :class="s.inspTitle">Tools</div>
        <div :class="s.toolCard">
          <div :class="s.toolHead">
            <Icon name="globe" :size="13" />
            web_search
          </div>
          <div :class="s.toolDesc">
            Web search through Lightpanda. Available to API accounts and
            attached to ACP sessions over MCP.
          </div>
        </div>
      </div>

      <div :class="s.inspSection">
        <div :class="s.inspTitle">Vault</div>
        <div :class="s.inspRow">
          <span :class="s.inspKey">State</span>
          <span :class="s.inspValue">{{ vaultLabel }}</span>
        </div>
        <div :class="s.inspRow">
          <span :class="s.inspKey">Cipher</span>
          <span :class="s.inspValue">AES-256-GCM · scrypt</span>
        </div>
      </div>

      <div :class="s.inspSection">
        <div :class="s.inspTitle">Shortcuts</div>
        <div :class="s.shortcutRow">
          <span>Send message</span>
          <span :class="s.kbd">Enter</span>
        </div>
        <div :class="s.shortcutRow">
          <span>New line</span>
          <span :class="s.kbd">Shift + Enter</span>
        </div>
        <div :class="s.shortcutRow">
          <span>Close dialog</span>
          <span :class="s.kbd">Esc</span>
        </div>
      </div>
    </aside>

    <dialog
      ref="addAccountDialog"
      :class="s.modal"
      aria-labelledby="add-account-title"
      @close="onAddAccountDialogClose"
      @cancel="onAddAccountDialogCancel"
      @click="onAddAccountBackdropClick"
    >
      <div :class="s.modalHead">
        <h2 id="add-account-title" :class="s.modalTitle">Add account</h2>
        <button
          type="button"
          :class="s.modalClose"
          aria-label="Close dialog"
          @click="closeAddAccount"
        >
          <Icon name="close" :size="16" />
        </button>
      </div>

      <div :class="s.tabs">
        <button
          type="button"
          :class="[s.tab, form.kind === 'acp' ? s.tabActive : '']"
          @click="form.kind = 'acp'"
        >
          <Icon name="terminal" :size="14" />
          ACP harness
        </button>
        <button
          type="button"
          :class="[s.tab, form.kind === 'api' ? s.tabActive : '']"
          @click="form.kind = 'api'"
        >
          <Icon name="key" :size="14" />
          API key
        </button>
      </div>

      <form :class="s.form" @submit.prevent="submitAccount">
        <label :class="s.field">
          <span :class="s.fieldLabel">Label</span>
          <input
            ref="labelInputEl"
            v-model="form.label"
            :class="s.input"
            placeholder="e.g. Claude work"
            autofocus
          />
        </label>

          <template v-if="form.kind === 'acp'">
            <div :class="s.field">
              <span :class="s.fieldLabel">Harness</span>
              <div :class="s.presetGrid">
                <button
                  v-for="choice in acpPresetChoices"
                  :key="choice.id"
                  type="button"
                  :class="[
                    s.presetTile,
                    form.preset === choice.id ? s.presetTileActive : '',
                  ]"
                  @click="form.preset = choice.id"
                >
                  <span :class="s.presetName">{{ choice.name }}</span>
                  <span :class="s.presetCmd">{{ choice.cmd }}</span>
                </button>
              </div>
            </div>
            <template v-if="form.preset === 'custom'">
              <label :class="s.field">
                <span :class="s.fieldLabel">Command</span>
                <input
                  v-model="form.command"
                  :class="s.input"
                  placeholder="my-agent-acp"
                />
              </label>
              <label :class="s.field">
                <span :class="s.fieldLabel">Arguments</span>
                <input
                  v-model="form.args"
                  :class="s.input"
                  placeholder="acp --flag"
                />
              </label>
            </template>
            <label :class="s.field">
              <span :class="s.fieldLabel">Working directory (optional)</span>
              <input
                v-model="form.cwd"
                :class="s.input"
                placeholder="defaults to the account workspace; ~ is expanded"
              />
            </label>
            <label :class="s.field">
              <span :class="s.fieldLabel">Environment variables (optional)</span>
              <textarea
                v-model="form.env"
                :class="[s.input, s.envInput]"
                rows="2"
                :placeholder="envPlaceholder"
                spellcheck="false"
                autocapitalize="off"
                autocomplete="off"
              ></textarea>
              <span :class="s.fieldHint">
                One KEY=VALUE per line, stored in Harlan's local database.
                Leave empty to sign in with the harness CLI after creating the
                account.
              </span>
            </label>
            <p :class="s.formHint">
              Each ACP account gets an isolated profile directory. After
              creating it, Harlan shows the exact sign-in command to run once
              and checks whether the harness is ready.
            </p>
          </template>

          <template v-else>
            <label :class="s.field">
              <span :class="s.fieldLabel">Provider</span>
              <div :class="s.selectWrapFull">
                <select v-model="form.provider" :class="s.selectInput">
                  <option value="anthropic">Anthropic</option>
                  <option value="openai">OpenAI / compatible</option>
                  <option value="opencode">OpenCode (Console / Zen)</option>
                  <option value="opencode-go">OpenCode Go</option>
                </select>
                <Icon
                  name="chevron"
                  :size="13"
                  :class="s.selectChevron"
                />
              </div>
            </label>
            <label :class="s.field">
              <span :class="s.fieldLabel">API key</span>
              <input
                v-model="form.apiKey"
                type="password"
                :class="s.input"
                placeholder="sk-…"
                autocomplete="off"
              />
            </label>
            <label v-if="isCustomBaseProvider(form.provider)" :class="s.field">
              <span :class="s.fieldLabel">Base URL (optional)</span>
              <input
                v-model="form.baseUrl"
                :class="s.input"
                placeholder="https://api.example.com/v1"
              />
            </label>
            <label :class="s.field">
              <span :class="s.fieldLabel">Model</span>
              <div :class="s.modelRow">
                <input
                  v-model="form.model"
                  :class="[s.input, s.modelInput]"
                  list="detected-models"
                  placeholder="Detected from your key, or type a model id"
                />
                <button
                  type="button"
                  :class="s.detectBtn"
                  :disabled="detecting || !form.apiKey.trim()"
                  @click.prevent="detectModels(true)"
                >
                  <Icon name="refresh" :size="13" />
                  {{ detecting ? "Detecting…" : "Detect" }}
                </button>
              </div>
              <datalist id="detected-models">
                <option
                  v-for="m in form.models"
                  :key="m.id"
                  :value="m.id"
                >
                  {{ m.label ?? m.id }}
                </option>
              </datalist>
              <span v-if="form.models.length" :class="s.detectOk">
                <Icon name="check" :size="12" />
                {{ form.models.length }} models detected
              </span>
              <span v-else-if="detectError" :class="s.detectErr">
                {{ detectError }}
              </span>
            </label>
            <p
              v-if="
                form.provider === 'opencode' ||
                form.provider === 'opencode-go'
              "
              :class="s.formHint"
            >
              OpenCode routes each model to its native API automatically.
              Free-tier models only work from inside OpenCode; from here use
              paid OpenCode Models or Go models.
            </p>
            <p :class="s.formHint">
              The key is encrypted at rest in Harlan's vault (AES-256-GCM) and
              never returned to the browser. API accounts get the web_search
              tool powered by Lightpanda.
            </p>
          </template>

          <div v-if="formError" :class="s.formError" role="alert">
            <Icon name="alert" :size="14" :class="s.errorIcon" />
            <span>{{ formError }}</span>
          </div>

          <div :class="s.modalActions">
            <button
              type="button"
              :class="s.ghostBtn"
              @click="closeAddAccount"
            >
              Cancel
            </button>
            <button
              type="submit"
              :class="s.primaryBtn"
              :disabled="savingAccount"
            >
              {{ savingAccount ? "Saving…" : "Add account" }}
            </button>
          </div>
        </form>
      </dialog>

    <dialog
      ref="switchDialog"
      :class="s.modal"
      aria-labelledby="switch-account-title"
      @close="onSwitchDialogClose"
      @cancel="onSwitchDialogCancel"
      @keydown="onSwitchDialogKeydown"
      @click="onSwitchBackdropClick"
    >
      <div :class="s.modalHead">
        <h2 id="switch-account-title" :class="s.modalTitle">
          Switch account
        </h2>
        <button
          type="button"
          :class="s.modalClose"
          aria-label="Close dialog"
          :disabled="switching"
          @click="closeSwitchAccount"
        >
          <Icon name="close" :size="16" />
        </button>
      </div>

      <div v-if="selectedAccount && selectedThread" :class="s.switchBody">
        <div :class="s.switchCurrent">
          <span :class="s.switchLabel">Current account</span>
          <span :class="s.switchValue">{{ selectedAccount.label }}</span>
        </div>

        <div :class="[s.setupCallout, s.setupCalloutWarn]">
          <Icon name="alert" :size="15" :class="s.setupWarnIcon" />
          <div>
            <div :class="s.setupCalloutTitle">
              {{
                switchNeedsCompaction
                  ? "This chat will be compacted once"
                  : "Move this empty chat"
              }}
            </div>
            <div :class="s.setupCalloutText">
              <template v-if="switchNeedsCompaction">
                Switching runs one compaction pass with
                {{ selectedAccount.label }} (one model call) before the new
                account takes over. Earlier messages stay visible in this
                chat, but the new model only receives the compact summary plus
                messages sent after the switch.
              </template>
              <template v-else>
                This chat has no conversation content yet, so it will move to
                the new account without a compaction run.
              </template>
            </div>
          </div>
        </div>

        <div :class="s.field">
          <span :class="s.fieldLabel">Switch to</span>
          <div
            v-if="switchTargets.length"
            :class="s.switchList"
            role="radiogroup"
            aria-label="Target account"
          >
            <button
              v-for="account in switchTargets"
              :key="account.id"
              type="button"
              role="radio"
              :aria-checked="switchTargetId === account.id"
              :disabled="switching"
              :class="[
                s.settingsAccount,
                s.switchOption,
                switchTargetId === account.id ? s.settingsAccountActive : '',
              ]"
              @click="switchTargetId = account.id"
            >
              <span :class="s.accountIcon">
                <Icon
                  :name="account.kind === 'acp' ? 'terminal' : 'key'"
                  :size="15"
                />
              </span>
              <span :class="s.accountText">
                <span :class="s.accountLabel">{{ account.label }}</span>
                <span :class="s.accountMeta">
                  {{ account.kind === "acp" ? "ACP" : "API" }} ·
                  {{
                    account.kind === "acp"
                      ? (account.provider ?? "custom")
                      : (account.provider ?? "api")
                  }}
                </span>
              </span>
              <span
                v-if="switchTargetId === account.id"
                :class="s.switchCheck"
              >
                <Icon name="check" :size="14" />
              </span>
            </button>
          </div>
          <div v-else :class="s.settingsEmpty">
            No other accounts yet. Add one in Settings first.
          </div>
        </div>

        <div v-if="switchError" :class="s.formError" role="alert">
          <Icon name="alert" :size="14" :class="s.errorIcon" />
          <span>{{ switchError }}</span>
        </div>

        <div :class="s.modalActions">
          <button
            type="button"
            :class="s.ghostBtn"
            :disabled="switching"
            @click="closeSwitchAccount"
          >
            Cancel
          </button>
          <button
            type="button"
            :class="s.primaryBtn"
            :disabled="switching || !switchTarget"
            @click="confirmSwitchAccount"
          >
            <span v-if="switching" :class="s.switchSpinner"></span>
            {{
              switching
                ? "Compacting…"
                : switchNeedsCompaction
                  ? "Compact & switch"
                  : "Switch account"
            }}
          </button>
        </div>
      </div>
    </dialog>

    <dialog
      ref="usageDialog"
      :class="s.modal"
      aria-labelledby="usage-dialog-title"
      @close="onUsageDialogClose"
      @click="onUsageDialogBackdropClick"
    >
      <div :class="s.modalHead">
        <h2 id="usage-dialog-title" :class="s.modalTitle">Usage & quota</h2>
        <button
          type="button"
          :class="s.modalClose"
          aria-label="Close dialog"
          @click="closeUsageDialog"
        >
          <Icon name="close" :size="16" />
        </button>
      </div>
      <UsagePanel
        :metrics="currentMetrics"
        :loading="metricsLoading"
        :refreshing="metricsRefreshing"
        :error="metricsError"
        @refresh="refreshThreadMetrics"
      />
    </dialog>

    <dialog
      ref="setupDialog"
      :class="s.modal"
      aria-labelledby="setup-account-title"
      @close="onSetupDialogClose"
      @cancel="onSetupDialogCancel"
      @keydown="onSetupDialogKeydown"
      @click="onSetupBackdropClick"
    >
      <div :class="s.modalHead">
        <h2 id="setup-account-title" :class="s.modalTitle">
          {{
            setupTerminalView
              ? `Sign in · ${setupTerminalMethod?.name ?? "Terminal"}`
              : setupAgentMethod
                ? `Sign in · ${setupAgentMethod.name}`
                : setupKeyMethod
                  ? `Sign in · ${setupKeyMethod.name}`
                  : `Set up ${setupAccount?.label ?? "ACP account"}`
          }}
        </h2>
        <button
          type="button"
          :class="s.modalClose"
          aria-label="Close setup"
          @click="closeAcpSetup"
        >
          <Icon name="close" :size="16" />
        </button>
      </div>

      <div v-if="setupAccount" :class="s.setupBody">
        <template v-if="setupTerminalView">
          <div :class="s.setupAuthHeadTerminal">
            <span :class="s.accountIcon">
              <Icon name="terminal" :size="15" />
            </span>
            <div :class="s.setupAuthHeadText">
              <div :class="s.setupAuthTitle">
                {{ setupTerminalMethod?.name ?? "Terminal sign-in" }}
              </div>
              <div :class="s.setupAuthDesc">
                {{
                  setupTerminalMethod?.description ||
                  "Interactive sign-in running on the Harlan host."
                }}
              </div>
            </div>
          </div>

          <div :class="[s.setupCallout, s.setupCalloutNeutral]">
            <Icon name="terminal" :size="15" :class="s.setupReadyIcon" />
            <div>
              <div :class="s.setupCalloutTitle">
                Finish sign-in in this terminal
              </div>
              <div :class="s.setupCalloutText">
                This terminal runs on the machine hosting Harlan. Type or paste
                any codes it asks for; the process exits when sign-in finishes.
              </div>
            </div>
          </div>

          <div
            v-if="
              setupTerminalCommand ||
              formatMethodEnv(setupTerminalMethod)
            "
            :class="s.setupCommandCard"
          >
            <div :class="s.setupCommandLabel">Command</div>
            <code v-if="setupTerminalCommand" :class="s.setupCommand">{{
              setupTerminalCommand
            }}</code>
            <p
              v-if="formatMethodEnv(setupTerminalMethod)"
              :class="s.setupHint"
            >
              Environment:
              <span :class="s.setupEnvList">{{
                formatMethodEnv(setupTerminalMethod)
              }}</span>
            </p>
          </div>

          <div :class="s.setupTerminalShell">
            <div ref="setupTerminalEl" :class="s.setupTerminalHost"></div>
          </div>

          <div
            v-if="setupTerminalStatus === 'starting'"
            :class="[s.setupCallout, s.setupCalloutNeutral]"
          >
            <span :class="s.setupPulse"></span>
            <div>
              <div :class="s.setupCalloutTitle">Starting sign-in…</div>
              <div :class="s.setupCalloutText">
                Launching the sign-in process.
              </div>
            </div>
          </div>
          <div
            v-else-if="setupTerminalStatus === 'running'"
            :class="[s.setupCallout, s.setupCalloutNeutral]"
          >
            <span :class="s.setupPulse"></span>
            <div>
              <div :class="s.setupCalloutTitle">Waiting for sign-in…</div>
              <div :class="s.setupCalloutText">
                Complete the steps in the terminal above.
              </div>
            </div>
          </div>
          <div
            v-else-if="setupTerminalStatus === 'success'"
            :class="[s.setupCallout, s.setupCalloutReady]"
          >
            <Icon name="check" :size="15" :class="s.setupReadyIcon" />
            <div>
              <div :class="s.setupCalloutTitle">Signed in</div>
              <div :class="s.setupCalloutText">
                The harness finished signing in. Continue to refresh its
                status.
              </div>
            </div>
          </div>
          <div
            v-else-if="setupTerminalStatus === 'error'"
            :class="[s.setupCallout, s.setupCalloutError]"
            role="alert"
          >
            <Icon name="alert" :size="15" :class="s.errorIcon" />
            <div>
              <div :class="s.setupCalloutTitle">Sign-in did not finish</div>
              <div :class="s.setupCalloutText">
                {{
                  setupTerminalError ||
                  "The sign-in process exited before completing."
                }}
              </div>
            </div>
          </div>

          <div :class="s.modalActions">
            <template v-if="setupTerminalStatus === 'success'">
              <button
                type="button"
                :class="s.primaryBtn"
                @click="finishTerminalAuth"
              >
                Done
              </button>
            </template>
            <template v-else-if="setupTerminalStatus === 'error'">
              <button
                type="button"
                :class="s.ghostBtn"
                @click="cancelTerminalAuth"
              >
                Back
              </button>
              <button
                type="button"
                :class="s.primaryBtn"
                @click="retryTerminalAuth"
              >
                Try again
              </button>
            </template>
            <template v-else>
              <button
                type="button"
                :class="s.ghostBtn"
                @click="cancelTerminalAuth"
              >
                Cancel sign-in
              </button>
            </template>
          </div>
        </template>

        <template v-else>
          <div
            v-if="setupChecking"
            :class="[s.setupCallout, s.setupCalloutNeutral]"
          >
            <span :class="s.setupPulse"></span>
            <div>
              <div :class="s.setupCalloutTitle">Checking the harness…</div>
              <div :class="s.setupCalloutText">
                Starting the ACP agent to read its sign-in status.
              </div>
            </div>
          </div>
          <div
            v-else-if="setupError"
            :class="[s.setupCallout, s.setupCalloutError]"
            role="alert"
          >
            <Icon name="alert" :size="15" :class="s.errorIcon" />
            <div>
              <div :class="s.setupCalloutTitle">
                Could not start the harness
              </div>
              <div :class="s.setupCalloutText">{{ setupError }}</div>
            </div>
          </div>
          <div
            v-else-if="setupReady"
            :class="[s.setupCallout, s.setupCalloutReady]"
          >
            <Icon name="check" :size="15" :class="s.setupReadyIcon" />
            <div>
              <div :class="s.setupCalloutTitle">Ready to chat</div>
              <div :class="s.setupCalloutText">
                {{
                  setupSignedInLabel ||
                  "The harness reports that no sign-in is required."
                }}
              </div>
            </div>
          </div>
          <div
            v-else-if="
              setupNeedsSignIn && !setupAgentMethod && !setupKeyMethod
            "
            :class="[s.setupCallout, s.setupCalloutWarn]"
          >
            <Icon name="key" :size="15" :class="s.setupWarnIcon" />
            <div>
              <div :class="s.setupCalloutTitle">Sign-in required</div>
              <div :class="s.setupCalloutText">
                <template v-if="setupMethods.length">
                  Choose a sign-in method below to finish inside Harlan.
                </template>
                <template v-else>
                  Run the command below once in a terminal on the machine
                  running Harlan, then check again.
                </template>
              </div>
            </div>
          </div>
          <div
            v-else-if="setupUnknown"
            :class="[s.setupCallout, s.setupCalloutNeutral]"
          >
            <Icon name="check" :size="15" :class="s.setupReadyIcon" />
            <div>
              <div :class="s.setupCalloutTitle">Harness responded</div>
              <div :class="s.setupCalloutText">
                <template v-if="setupMethods.length">
                  This agent does not report sign-in status, but it offers
                  sign-in methods below.
                </template>
                <template v-else>
                  {{
                    setupAuth?.agent
                      ? `${setupAuth.agent.title || setupAuth.agent.name} ${setupAuth.agent.version} started, but it does not report sign-in status.`
                      : "This agent does not report sign-in status. If it needs credentials, configure them in its own CLI or environment variables."
                  }}
                </template>
              </div>
            </div>
          </div>

          <div v-if="setupAgentMethod" :class="s.setupAuthCard">
            <div :class="s.setupAuthHead">
              <span :class="s.accountIcon">
                <Icon :name="methodIcon(setupAgentMethod)" :size="15" />
              </span>
              <div :class="s.setupAuthHeadText">
                <div :class="s.setupAuthTitle">
                  {{ setupAgentMethod.name }}
                </div>
                <div v-if="setupAgentMethod.description" :class="s.setupAuthDesc">
                  {{ setupAgentMethod.description }}
                </div>
              </div>
            </div>

            <template v-if="setupAgentPhase === 'error'">
              <div
                :class="[s.setupCallout, s.setupCalloutError]"
                role="alert"
              >
                <Icon name="alert" :size="15" :class="s.errorIcon" />
                <div>
                  <div :class="s.setupCalloutTitle">Sign-in failed</div>
                  <div :class="s.setupCalloutText">
                    {{
                      setupAgentError ||
                      "The harness could not complete sign-in."
                    }}
                  </div>
                </div>
              </div>
              <div :class="s.modalActions">
                <button
                  type="button"
                  :class="s.ghostBtn"
                  @click="cancelAgentAuth"
                >
                  Back
                </button>
                <button
                  type="button"
                  :class="s.primaryBtn"
                  @click="chooseAuthMethod(setupAgentMethod)"
                >
                  Try again
                </button>
              </div>
            </template>

            <template v-else-if="setupAgentElicitation">
              <div :class="[s.setupCallout, s.setupCalloutWarn]">
                <Icon name="globe" :size="15" :class="s.setupWarnIcon" />
                <div>
                  <div :class="s.setupCalloutTitle">
                    {{
                      setupAgentPhase === "waiting"
                        ? "Waiting for sign-in to finish"
                        : "Complete sign-in in your browser"
                    }}
                  </div>
                  <div :class="s.setupCalloutText">
                    {{ setupAgentElicitation.message }}
                  </div>
                </div>
              </div>
              <div :class="s.setupCommandCard">
                <div :class="s.setupCommandLabel">Sign-in link</div>
                <div :class="s.setupCommandRow">
                  <code :class="s.setupCommand">{{
                    setupAgentElicitation.url
                  }}</code>
                  <button
                    type="button"
                    :class="s.setupCopyBtn"
                    :aria-label="
                      setupAgentCopied
                        ? 'Sign-in link copied'
                        : 'Copy sign-in link'
                    "
                    @click="copyAgentLink"
                  >
                    <Icon :name="setupAgentCopied ? 'check' : 'copy'" :size="13" />
                    {{ setupAgentCopied ? "Copied" : "Copy" }}
                  </button>
                </div>
              </div>
              <div
                v-if="setupAgentPhase === 'waiting'"
                :class="[s.setupCallout, s.setupCalloutNeutral]"
              >
                <span :class="s.setupPulse"></span>
                <div>
                  <div :class="s.setupCalloutTitle">Waiting for sign-in…</div>
                  <div :class="s.setupCalloutText">
                    Finish signing in on the service's page. This dialog updates
                    automatically.
                  </div>
                </div>
              </div>
              <div :class="s.modalActions">
                <button
                  type="button"
                  :class="s.ghostBtn"
                  @click="cancelAgentAuth"
                >
                  Cancel
                </button>
                <button
                  v-if="setupAgentPhase === 'elicitation'"
                  type="button"
                  :class="s.primaryBtn"
                  @click="acceptAgentElicitation"
                >
                  <Icon name="globe" :size="14" />
                  Open sign-in page
                </button>
                <button
                  v-else
                  type="button"
                  :class="s.ghostBtn"
                  @click="openExternalUrl(setupAgentElicitation.url)"
                >
                  Open sign-in page again
                </button>
              </div>
            </template>

            <template v-else>
              <div :class="[s.setupCallout, s.setupCalloutNeutral]">
                <span :class="s.setupPulse"></span>
                <div>
                  <div :class="s.setupCalloutTitle">Signing in…</div>
                  <div :class="s.setupCalloutText">
                    Waiting for {{ setupAgentMethod.name }} to start.
                  </div>
                </div>
              </div>
              <div :class="s.modalActions">
                <button
                  type="button"
                  :class="s.ghostBtn"
                  @click="cancelAgentAuth"
                >
                  Cancel
                </button>
              </div>
            </template>
          </div>

          <form
            v-else-if="setupKeyMethod"
            :class="s.setupAuthCard"
            @submit.prevent="submitApiKey"
          >
            <div :class="s.setupAuthHead">
              <span :class="s.accountIcon">
                <Icon name="key" :size="15" />
              </span>
              <div :class="s.setupAuthHeadText">
                <div :class="s.setupAuthTitle">{{ setupKeyMethod.name }}</div>
                <div :class="s.setupAuthDesc">
                  {{
                    setupKeyMethod.description ||
                    "Enter an API key. It is saved in the harness profile, not in Harlan."
                  }}
                </div>
              </div>
            </div>
            <label :class="s.field">
              <span :class="s.fieldLabel">API key</span>
              <input
                ref="setupKeyInputEl"
                v-model="setupKeyValue"
                type="password"
                :class="s.input"
                autocomplete="off"
                spellcheck="false"
                placeholder="sk-…"
              />
            </label>
            <div v-if="setupKeyError" :class="s.formError" role="alert">
              <Icon name="alert" :size="14" :class="s.errorIcon" />
              <span>{{ setupKeyError }}</span>
            </div>
            <div :class="s.modalActions">
              <button type="button" :class="s.ghostBtn" @click="cancelKeyForm">
                Cancel
              </button>
              <button type="submit" :class="s.primaryBtn">
                Sign in with key
              </button>
            </div>
          </form>

          <template v-else>
            <div
              v-if="setupAuth?.ok && setupMethods.length"
              :class="s.setupMethodsCard"
            >
              <template v-if="setupReady">
                <details :class="s.setupDetailsPlain">
                  <summary :class="s.setupDetailsSummary">
                    Sign in with another account or method
                  </summary>
                  <div :class="s.setupMethodList">
                    <button
                      v-for="method in setupMethods"
                      :key="method.id"
                      type="button"
                      :class="s.setupMethodRow"
                      @click="chooseAuthMethod(method)"
                    >
                      <span :class="s.accountIcon">
                        <Icon :name="methodIcon(method)" :size="15" />
                      </span>
                      <span :class="s.accountText">
                        <span :class="s.setupMethodName">{{
                          method.name
                        }}</span>
                        <span
                          v-if="method.description"
                          :class="s.setupMethodDesc"
                        >
                          {{ method.description }}
                        </span>
                      </span>
                      <span :class="s.setupMethodBadge">
                        {{ methodBadge(method) }}
                      </span>
                    </button>
                  </div>
                </details>
              </template>
              <template v-else>
                <div :class="s.setupMethodsHead">
                  <div :class="s.setupCalloutTitle">
                    Sign in without leaving Harlan
                  </div>
                  <div :class="s.setupCalloutText">
                    Choose a method offered by this harness. Credentials stay in
                    its isolated profile.
                  </div>
                </div>
                <div :class="s.setupMethodList">
                  <button
                    v-for="method in setupMethods"
                    :key="method.id"
                    type="button"
                    :class="s.setupMethodRow"
                    @click="chooseAuthMethod(method)"
                  >
                    <span :class="s.accountIcon">
                      <Icon :name="methodIcon(method)" :size="15" />
                    </span>
                    <span :class="s.accountText">
                      <span :class="s.setupMethodName">{{
                        method.name
                      }}</span>
                      <span
                        v-if="method.description"
                        :class="s.setupMethodDesc"
                      >
                        {{ method.description }}
                      </span>
                    </span>
                    <span :class="s.setupMethodBadge">
                      {{ methodBadge(method) }}
                    </span>
                  </button>
                </div>
              </template>
            </div>

            <div
              v-if="
                !setupChecking &&
                !setupReady &&
                setupMethods.length === 0 &&
                setupAccount.setup?.loginCommand
              "
              :class="s.setupCommandCard"
            >
              <div :class="s.setupCommandLabel">Terminal sign-in</div>
              <div :class="s.setupCommandRow">
                <code :class="s.setupCommand">{{
                  setupAccount.setup.loginCommand
                }}</code>
                <button
                  type="button"
                  :class="s.setupCopyBtn"
                  :aria-label="
                    setupCopied
                      ? 'Sign-in command copied'
                      : 'Copy sign-in command'
                  "
                  @click="copySetupCommand"
                >
                  <Icon :name="setupCopied ? 'check' : 'copy'" :size="13" />
                  {{ setupCopied ? "Copied" : "Copy" }}
                </button>
              </div>
              <p v-if="setupCopyError" :class="s.setupCopyError" role="alert">
                {{ setupCopyError }}
              </p>
              <p v-if="setupAccount.setup.loginHint" :class="s.setupHint">
                {{ setupAccount.setup.loginHint }}
              </p>
              <p :class="s.setupHint">
                Run this on the machine running Harlan (for example over SSH).
                You can also recreate the account with a provider API key under
                Environment variables instead of signing in.
              </p>
            </div>

            <details
              v-else-if="
                !setupChecking &&
                setupAccount.setup?.loginCommand &&
                setupMethods.length > 0
              "
              :class="s.setupDetails"
            >
              <summary :class="s.setupDetailsSummary">
                Prefer a terminal command on the host?
              </summary>
              <div :class="s.setupCommandCard">
                <div :class="s.setupCommandLabel">Terminal sign-in</div>
                <div :class="s.setupCommandRow">
                  <code :class="s.setupCommand">{{
                    setupAccount.setup.loginCommand
                  }}</code>
                  <button
                    type="button"
                    :class="s.setupCopyBtn"
                    :aria-label="
                      setupCopied
                        ? 'Sign-in command copied'
                        : 'Copy sign-in command'
                    "
                    @click="copySetupCommand"
                  >
                    <Icon :name="setupCopied ? 'check' : 'copy'" :size="13" />
                    {{ setupCopied ? "Copied" : "Copy" }}
                  </button>
                </div>
                <p v-if="setupCopyError" :class="s.setupCopyError" role="alert">
                  {{ setupCopyError }}
                </p>
                <p v-if="setupAccount.setup.loginHint" :class="s.setupHint">
                  {{ setupAccount.setup.loginHint }}
                </p>
              </div>
            </details>

            <div
              v-if="setupReady && setupAuth?.canLogout"
              :class="s.setupLogoutRow"
            >
              <template v-if="!setupLogoutConfirm">
                <button
                  type="button"
                  :class="s.ghostBtn"
                  :disabled="setupLogoutBusy"
                  @click="
                    setupLogoutConfirm = true;
                    setupLogoutError = '';
                  "
                >
                  Sign out
                </button>
              </template>
              <div
                v-else
                :class="[s.setupCallout, s.setupCalloutWarn]"
              >
                <Icon name="alert" :size="15" :class="s.setupWarnIcon" />
                <div>
                  <div :class="s.setupCalloutTitle">
                    Sign out of this harness profile?
                  </div>
                  <div :class="s.setupCalloutText">
                    You can sign in again from here. Existing chats stay in
                    Harlan.
                  </div>
                  <p
                    v-if="setupLogoutError"
                    :class="s.setupCopyError"
                    role="alert"
                  >
                    {{ setupLogoutError }}
                  </p>
                  <div :class="s.setupInlineActions">
                    <button
                      type="button"
                      :class="s.ghostBtn"
                      :disabled="setupLogoutBusy"
                      @click="setupLogoutConfirm = false"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      :class="s.primaryBtn"
                      :disabled="setupLogoutBusy"
                      @click="confirmSetupLogout"
                    >
                      {{ setupLogoutBusy ? "Signing out…" : "Sign out" }}
                    </button>
                  </div>
                </div>
              </div>
            </div>

            <div v-if="setupAccount.setup" :class="s.setupMeta">
              <div :class="s.setupMetaRow">
                <span :class="s.setupMetaKey">Harness</span>
                <span :class="s.setupMetaValue">
                  {{ setupAccount.setup.presetLabel }}
                </span>
              </div>
              <div :class="s.setupMetaRow">
                <span :class="s.setupMetaKey">Profile</span>
                <code :class="s.setupMetaPath">{{
                  setupAccount.setup.profileDir
                }}</code>
              </div>
              <div :class="s.setupMetaRow">
                <span :class="s.setupMetaKey">Workspace</span>
                <code :class="s.setupMetaPath">{{
                  setupAccount.setup.cwd
                }}</code>
              </div>
              <div
                v-if="setupAccount.setup.envKeys.length"
                :class="s.setupMetaRow"
              >
                <span :class="s.setupMetaKey">Environment</span>
                <span :class="s.setupMetaValue">
                  {{ setupAccount.setup.envKeys.join(", ") }}
                </span>
              </div>
              <div v-if="setupAuth?.agent" :class="s.setupMetaRow">
                <span :class="s.setupMetaKey">Agent</span>
                <span :class="s.setupMetaValue">
                  {{ setupAuth.agent.title || setupAuth.agent.name }}
                  {{ setupAuth.agent.version }}
                </span>
              </div>
            </div>

            <div :class="s.modalActions">
              <button
                type="button"
                :class="s.ghostBtn"
                :disabled="setupChecking"
                @click="checkSetupAuth"
              >
                <Icon name="refresh" :size="13" />
                {{ setupChecking ? "Checking…" : "Check again" }}
              </button>
              <button type="button" :class="s.primaryBtn" @click="closeAcpSetup">
                Done
              </button>
            </div>
          </template>
        </template>
      </div>
    </dialog>
  </div>
</template>
