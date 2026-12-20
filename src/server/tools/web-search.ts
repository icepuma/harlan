import { Browser } from "@lightpanda/browser";

const MAX_OUTPUT_CHARS = 16_000;

let browserPromise: Promise<Browser> | null = null;

async function getBrowser(): Promise<Browser> {
  if (!browserPromise) {
    browserPromise = Browser.launch({ obeyRobots: true }).catch((err) => {
      browserPromise = null;
      throw err;
    });
  }
  return browserPromise;
}

export type WebSearchInput = {
  query: string;
  timeout?: number;
};

/**
 * Web search backed by Lightpanda, the low-memory headless browser built for
 * agents. Uses Lightpanda's `search` browser tool and returns markdown.
 */
export async function webSearch(input: WebSearchInput): Promise<string> {
  const query = input.query.trim();
  if (!query) throw new Error("web_search requires a non-empty query");

  const browser = await getBrowser();
  const session = await browser.newSession();
  try {
    const result = await session.search({
      query,
      timeout: input.timeout ?? 15_000,
    });
    const text = typeof result === "string" ? result : JSON.stringify(result);
    return text.length > MAX_OUTPUT_CHARS
      ? `${text.slice(0, MAX_OUTPUT_CHARS)}\n\n[truncated]`
      : text;
  } finally {
    await session.close().catch(() => {});
  }
}

export async function closeWebSearchBrowser(): Promise<void> {
  const pending = browserPromise;
  browserPromise = null;
  if (!pending) return;
  const browser = await pending.catch(() => null);
  if (browser) await browser.close().catch(() => {});
}

export const webSearchToolDescription =
  "Search the web and return ranked results (title, url, snippet) as markdown. " +
  "Use it for current events, facts you are unsure about, or to find pages to read.";
