/**
 * The browser token (ADR 0024, ADR 0048). It arrives once in the URL fragment (`#t=…`), which no browser
 * sends to a server; the page removes it from the address bar at once and keeps it for this tab only.
 * A tab opened without it (a link from Telegram, a second tab) asks the open HQ tabs for it; with none,
 * the user runs `npx kdsah-hq`, which opens HQ with a fresh one.
 */

const KEY = "hq.token";
const CHANNEL = "hq-token";
const TOKEN = /^[A-Za-z0-9_-]{16,256}$/u;

const session = {
  get(): string | null {
    try {
      return sessionStorage.getItem(KEY);
    } catch {
      return null;
    }
  },
  set(value: string): void {
    try {
      sessionStorage.setItem(KEY, value);
    } catch {
      // This page keeps it in memory only.
    }
  },
  clear(): void {
    try {
      sessionStorage.removeItem(KEY);
    } catch {
      // Nothing stored.
    }
  },
};

let memory: string | undefined;

/** Takes the token from the fragment (and removes it from the address bar), else from this tab's storage. */
export const takeToken = (
  loc: Location = location,
  hist: History = history,
): string | undefined => {
  const match = /(?:^#|&)t=([^&]+)/u.exec(loc.hash);
  const fromHash = match?.[1] === undefined ? undefined : decodeURIComponent(match[1]);
  if (fromHash !== undefined) {
    // Gone from the address bar (and the history entry) before anything else runs.
    hist.replaceState(hist.state, "", `${loc.pathname}${loc.search}`);
    if (TOKEN.test(fromHash)) {
      memory = fromHash;
      session.set(fromHash);
      return fromHash;
    }
  }
  const stored = memory ?? session.get() ?? undefined;
  return stored !== undefined && TOKEN.test(stored) ? stored : undefined;
};

/** Forgets the token (the daemon refused it: it restarted, so the user opens HQ again). */
export const forgetToken = (): void => {
  memory = undefined;
  session.clear();
};

/**
 * Shares this tab's token with other HQ tabs of the same origin that ask for it, and asks them when this
 * tab has none. Resolves with a token, or undefined when no tab answered within `waitMs`.
 */
export const shareToken = (
  own: string | undefined,
  waitMs = 500,
): { token: Promise<string | undefined>; close: () => void } => {
  if (typeof BroadcastChannel === "undefined") {
    return { token: Promise.resolve(own), close: () => undefined };
  }
  const channel = new BroadcastChannel(CHANNEL);
  let current = own;
  let settle: ((value: string | undefined) => void) | undefined;
  const token = new Promise<string | undefined>((resolve) => {
    if (current !== undefined) {
      resolve(current);
      return;
    }
    settle = resolve;
    setTimeout(() => {
      settle = undefined;
      resolve(undefined);
    }, waitMs);
  });
  channel.onmessage = (message: MessageEvent<unknown>) => {
    const data = message.data as { kind?: unknown; token?: unknown } | null;
    if (data?.kind === "ask" && current !== undefined) {
      channel.postMessage({ kind: "token", token: current });
    } else if (data?.kind === "token" && typeof data.token === "string" && TOKEN.test(data.token)) {
      if (current === undefined) {
        current = data.token;
        memory = data.token;
        session.set(data.token);
        settle?.(data.token);
        settle = undefined;
      }
    }
  };
  if (current === undefined) channel.postMessage({ kind: "ask" });
  return {
    token,
    close: () => {
      channel.close();
    },
  };
};
