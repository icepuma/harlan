import { QueryClient } from "@tanstack/vue-query";

export const queryKeys = {
  status: ["status"] as const,
  accounts: ["accounts"] as const,
  threads: (accountId: string | null) => ["threads", accountId] as const,
  thread: (threadId: string | null) => ["thread", threadId] as const,
  threadModel: (threadId: string | null) =>
    ["thread-model", threadId] as const,
  threadMetrics: (threadId: string | null) =>
    ["thread-metrics", threadId] as const,
  accountModels: (accountId: string | null) =>
    ["account-models", accountId] as const,
};

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 15_000,
      refetchOnWindowFocus: false,
      retry: false,
    },
    mutations: {
      retry: 0,
    },
  },
});
