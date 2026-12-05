import { readFileSync } from "node:fs";
import { join } from "node:path";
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
  const daemon = await h.daemon(home, {
    telegram: { baseUrl: bot.url, pollSeconds: 1, rescanMs: 50 },
  });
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

  return { bot, home, daemon, json, status, connect, pair, project };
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
    // The new project is picked up by the rescan, then its live events are sent.
    await vi.waitFor(() => {
      daemon.registry.runtime(p.id).store.append(inboxItem(), { actor: "hq" });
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

  it("unpairing stops the messages until the user pairs again", async () => {
    const { bot, daemon, connect, pair, project, json, status } = await start();
    await connect();
    await pair();
    const p = await project();
    const res = await json("/api/telegram/pairing", { method: "DELETE" });
    expect(res.body).toMatchObject({ connected: true, paired: false });
    // Give the rescan time to watch the project, then nothing is sent.
    await new Promise((resolve) => setTimeout(resolve, 200));
    daemon.registry.runtime(p.id).store.append(inboxItem(), { actor: "hq" });
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(bot.sent.filter((m) => m.text.includes("Merge PR #7"))).toHaveLength(0);
    expect((await status()).paired).toBe(false);
  });

  it("the bot token never reaches a request path other than the Bot API's own", async () => {
    const { bot, connect, pair, json } = await start();
    await connect();
    await pair();
    const res = await json("/api/accounts");
    expect(JSON.stringify(res.body)).not.toContain(bot.token);
  });
});
