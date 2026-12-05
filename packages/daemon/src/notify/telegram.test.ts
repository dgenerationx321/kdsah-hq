import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Writable } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import { startFakeBotApi, type FakeBotApi } from "@kdsah-hq/notify-telegram/testing";
import {
  parseEvent,
  type HqEvent,
  type ProjectSummary,
  type TelegramPairingView,
  type TelegramStatus,
} from "@kdsah-hq/shared";
import { EVENT_FIXTURES } from "@kdsah-hq/shared/testing";
import { createMemorySecretStore } from "../secrets/keychain.js";
import { createHarness } from "../testing/harness.js";

/** Telegram end to end in the daemon (§1.18; ADR 0063), against a fake Bot API only. */

let h = createHarness();
afterEach(async () => {
  await h.cleanup();
  h = createHarness();
});

const CHAT = 4242;

const start = async () => {
  const bot: FakeBotApi = await startFakeBotApi();
  h.defer(() => bot.close());
  const home = h.home();
  let logged = "";
  const daemon = await h.daemon(home, {
    telegram: { baseUrl: bot.url, pollSeconds: 1 },
    logLevel: "debug",
    logStream: new Writable({
      write(chunk: unknown, _encoding, done) {
        logged += String(chunk);
        done();
      },
    }),
  });
  const logs = (): string => logged;
  /** A call's status and body; each caller says what the body is. */
  const json = async (
    path: string,
    init: { method?: string; body?: unknown } = {},
  ): Promise<{ status: number; body: unknown }> => {
    const res = await h.api(daemon, path, init);
    return { status: res.status, body: (await res.json()) as unknown };
  };
  const status = async (): Promise<TelegramStatus> =>
    (await json("/api/telegram")).body as TelegramStatus;
  const connect = () =>
    json("/api/accounts", {
      body: { provider: "telegram", kind: "bot_token", label: "My bot", secret: bot.token },
    });
  const polls = (): number => bot.paths.filter((p) => p.endsWith("/getUpdates")).length;
  const pair = async (): Promise<void> => {
    const before = polls();
    const body = (await json("/api/telegram/pairing", { method: "POST" }))
      .body as TelegramPairingView;
    // The poller first skips what was already waiting, then listens: write once it listens.
    await vi.waitFor(() => {
      expect(polls()).toBeGreaterThanOrEqual(before + 2);
    }, 5_000);
    bot.userWrites(CHAT, `/start ${body.code}`);
    await vi.waitFor(async () => {
      expect((await status()).paired).toBe(true);
    }, 5_000);
  };
  const project = async (): Promise<ProjectSummary> => {
    const repo = await h.repo("shop");
    const res = await json("/api/projects", { body: { path: repo } });
    return (res.body as { project: ProjectSummary }).project;
  };

  return { bot, home, daemon, json, status, connect, pair, project, logs };
};

let n = 0;
/** A fresh Inbox item each time (the rescan may need a moment to watch a new project). */
const inboxItem = (): HqEvent => {
  n += 1;
  return parseEvent({
    ...EVENT_FIXTURES["action.created"],
    actionId: `act_tg${String(n)}`,
    title: "Merge PR #7",
  });
};

describe("Telegram in the daemon", () => {
  it("nothing until a bot is connected; pairing is refused without one", async () => {
    const { json, status } = await start();
    expect(await status()).toEqual({ connected: false, paired: false, pairingOpen: false });
    const res = await json("/api/telegram/pairing", {
      method: "POST",
    });
    expect(res.status).toBe(502);
    expect((res.body as { code: string }).code).toBe("NOTIFY_FAILED");
  });

  it("a malformed bot token is refused before it is stored", async () => {
    const { json, status } = await start();
    const res = await json("/api/accounts", {
      body: { provider: "telegram", kind: "bot_token", label: "Bad", secret: "nope" },
    });
    expect(res.status).toBe(400);
    expect((await status()).connected).toBe(false);
  });

  it("pairs with the one-time code; the chat (never the token) goes to this machine's settings", async () => {
    const { bot, home, connect, pair, status } = await start();
    expect((await connect()).status).toBe(201);
    expect((await status()).connected).toBe(true);
    await pair();
    const file = readFileSync(join(home.root, "settings.json"), "utf8");
    expect(JSON.parse(file)).toMatchObject({
      telegram: { chatId: CHAT, botUsername: "hq_test_bot" },
    });
    expect(file).not.toContain(bot.token);
    expect(await status()).toMatchObject({ paired: true, pairingOpen: false });
  });

  it("an Inbox item reaches the paired chat with its buttons; Pause pauses the project", async () => {
    const { bot, daemon, connect, pair, project } = await start();
    await connect();
    await pair();
    const p = await project();
    // Watched from the moment it was registered: its very first events are sent.
    daemon.registry.runtime(p.id).store.append(inboxItem(), { actor: "hq" });
    await vi.waitFor(() => {
      expect(bot.sent.some((m) => m.text.includes("Merge PR #7"))).toBe(true);
    });
    const message = bot.sent.find((m) => m.text.includes("Merge PR #7"));
    expect(message?.chat_id).toBe(CHAT);
    expect(message?.text).toContain(
      `${daemon.url.replace("127.0.0.1", "localhost")}/p/${p.id}/inbox#act_tg`,
    );
    const pause = message?.reply_markup?.inline_keyboard
      .flat()
      .find((b) => b.callback_data === `hq|p|${p.id}`);
    expect(pause).toBeDefined();
    bot.userTaps(CHAT, `hq|p|${p.id}`);
    await vi.waitFor(() => {
      expect(daemon.registry.get(p.id).status).toBe("paused");
      expect(bot.answered.at(-1)?.text).toBe("Done");
    });
  });

  it("emergency stop from Telegram stops every project; another chat's taps do nothing", async () => {
    const { bot, daemon, connect, pair, project } = await start();
    await connect();
    await pair();
    const p = await project();
    bot.userTaps(9999, "hq|E");
    bot.userTaps(CHAT, "hq|E");
    await vi.waitFor(() => {
      expect(daemon.registry.get(p.id).status).toBe("paused");
      expect(bot.answered).toHaveLength(1);
    });
  });

  it("unpairing stops the messages and the old chat's buttons until the user pairs again", async () => {
    const { bot, daemon, connect, pair, project, json, status } = await start();
    await connect();
    await pair();
    const p = await project();
    // Watched and sent while paired.
    daemon.registry.runtime(p.id).store.append(inboxItem(), { actor: "hq" });
    await vi.waitFor(() => {
      expect(bot.sent.filter((m) => m.text.includes("Merge PR #7"))).toHaveLength(1);
    });
    const res = await json("/api/telegram/pairing", { method: "DELETE" });
    expect(res.body).toMatchObject({ connected: true, paired: false });
    daemon.registry.runtime(p.id).store.append(inboxItem(), { actor: "hq" });
    // A tap on the old message (a lost phone) does nothing.
    bot.userTaps(CHAT, `hq|p|${p.id}`);
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    expect(bot.sent.filter((m) => m.text.includes("Merge PR #7"))).toHaveLength(1);
    expect(daemon.registry.get(p.id).status).toBe("active");
    expect(bot.answered).toHaveLength(0);
    expect((await status()).paired).toBe(false);
  });

  it("a Telegram bot serves the machine: it cannot be connected for one project only", async () => {
    const { json, status, project } = await start();
    const p = await project();
    const res = await json("/api/accounts", {
      body: {
        provider: "telegram",
        kind: "bot_token",
        label: "Shop bot",
        secret: "123456:TEST-token_abcdefghijklmnopqrstu",
        projectId: p.id,
      },
    });
    expect(res.status).toBe(400);
    expect((await status()).connected).toBe(false);
  });

  it("the bot token is in no API answer and no log line", async () => {
    const { bot, daemon, connect, pair, project, json, logs } = await start();
    await connect();
    await pair();
    const p = await project();
    bot.userTaps(CHAT, `hq|p|${p.id}`);
    await vi.waitFor(() => {
      expect(daemon.registry.get(p.id).status).toBe("paused");
    });
    for (const path of ["/api/accounts", "/api/telegram", "/api/settings"]) {
      expect(JSON.stringify((await json(path)).body)).not.toContain(bot.token);
    }
    expect(logs()).toContain("Telegram chat paired");
    expect(logs()).not.toContain(bot.token);
  });

  it("a keychain that fails once is tried again later; the bot stays connected meanwhile", async () => {
    const bot = await startFakeBotApi();
    h.defer(() => bot.close());
    const memory = createMemorySecretStore();
    let failures = 1;
    let now = Date.parse("2026-12-05T10:00:00.000Z");
    const daemon = await h.daemon(h.home(), {
      telegram: { baseUrl: bot.url, pollSeconds: 1 },
      clock: { now: () => new Date(now) },
      secretStore: {
        ...memory,
        get(ref) {
          if (failures > 0) {
            failures -= 1;
            return Promise.reject(new Error("The keychain is locked"));
          }
          return memory.get(ref);
        },
      },
    });
    const call = (path: string, method = "GET", body?: unknown) =>
      h.api(daemon, path, { method, ...(body === undefined ? {} : { body }) });
    const connected = await call("/api/accounts", "POST", {
      provider: "telegram",
      kind: "bot_token",
      label: "My bot",
      secret: bot.token,
    });
    expect(connected.status).toBe(201);
    // The first read fails: no pairing yet, but the bot still shows as connected.
    expect((await call("/api/telegram/pairing", "POST")).status).toBe(502);
    expect(await (await call("/api/telegram")).json()).toMatchObject({ connected: true });
    // Half a minute on, it is read again and works.
    now += 31_000;
    expect((await call("/api/telegram/pairing", "POST")).status).toBe(200);
  });
});
