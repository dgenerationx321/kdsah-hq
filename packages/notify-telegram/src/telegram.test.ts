import { afterEach, describe, expect, it } from "vitest";
import {
  DEFAULT_NOTIFICATIONS,
  HqError,
  type Logger,
  type Notification,
  type NotificationAction,
  type NotificationSettings,
} from "@kdsah-hq/shared";
import { createBotApi, redact } from "./api.js";
import { formatMessage, inQuietHours, shouldSend } from "./format.js";
import { createTelegramNotifier, type TelegramConfig } from "./notifier.js";
import { buttonData, readUpdate } from "./updates.js";
import { startFakeBotApi, type FakeBotApi } from "./testing/fake-bot-api.js";

/** Telegram behind the Notifier seam (§1.18; ADR 0062). Never the real Bot API. */

const CHAT = 5550001;
const STRANGER = 9990002;

const fakes: FakeBotApi[] = [];
afterEach(async () => {
  for (const f of fakes.splice(0)) await f.close();
});
const fake = async (): Promise<FakeBotApi> => {
  const f = await startFakeBotApi();
  fakes.push(f);
  return f;
};

/** Waits until `check` holds (the poller works in the background). */
const until = async (check: () => boolean, ms = 4000): Promise<void> => {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > ms) throw new Error("timed out waiting");
    await new Promise((r) => setTimeout(r, 20));
  }
};

const note = (over: Partial<Notification> = {}): Notification => ({
  projectId: "proj_shop",
  projectName: "Shop",
  kind: "action",
  event: "needsYou",
  title: "Merge PR #7: Cart API",
  body: "All gates passed.",
  actionId: "act_1",
  link: "/p/proj_shop/inbox",
  projectStatus: "active",
  ...over,
});

/** Log lines, as one string, to search for the token. */
const recordingLogger = (): Logger & { lines: string[] } => {
  const lines: string[] = [];
  const logger: Logger & { lines: string[] } = {
    lines,
    debug: (...a: unknown[]) => lines.push(JSON.stringify(a)),
    info: (...a: unknown[]) => lines.push(JSON.stringify(a)),
    warn: (...a: unknown[]) => lines.push(JSON.stringify(a)),
    error: (...a: unknown[]) => lines.push(JSON.stringify(a)),
    child: () => logger,
  };
  return logger;
};

describe("the Bot API client never shows its token", () => {
  it("redacts the token from refusals, unreachable servers and plain text", async () => {
    const f = await fake();
    expect(redact(`https://x/bot${f.token}/getMe failed`, f.token)).toBe(
      "https://x/bot[redacted]/getMe failed",
    );
    const wrong = createBotApi({ token: `${f.token}x`, baseUrl: f.url });
    const refused = await wrong.getMe().catch((e: unknown) => e);
    expect(refused).toBeInstanceOf(HqError);
    expect((refused as HqError).code).toBe("UNAUTHORIZED");
    expect((refused as HqError).message).not.toContain(f.token);
    // A fetch that fails with the URL (and so the token) in its message.
    const leaky = createBotApi({
      token: f.token,
      baseUrl: f.url,
      fetch: () => Promise.reject(new Error(`connect ECONNREFUSED ${f.url}/bot${f.token}/getMe`)),
    });
    const unreachable = await leaky.getMe().catch((e: unknown) => e);
    expect((unreachable as HqError).code).toBe("NOTIFY_FAILED");
    expect((unreachable as HqError).message).toContain("[redacted]");
    expect((unreachable as HqError).message).not.toContain(f.token);
  });
});

describe("reading updates", () => {
  it("drops another chat's update before reading it, except the pairing code while pairing", () => {
    const fromStranger = {
      update_id: 3,
      message: { chat: { id: STRANGER }, text: { evil: true } },
    };
    expect(readUpdate(fromStranger, CHAT, undefined)).toEqual({ kind: "skip", updateId: 3 });
    const code = { update_id: 4, message: { chat: { id: STRANGER }, text: "/start abc234" } };
    expect(readUpdate(code, undefined, "ABC234")).toEqual({
      kind: "pair",
      updateId: 4,
      chatId: STRANGER,
    });
    expect(readUpdate(code, undefined, "ZZZ999")).toEqual({ kind: "skip", updateId: 4 });
    expect(readUpdate({ nope: 1 }, CHAT, undefined)).toBeUndefined();
  });

  it("reads only its own two kinds of buttons from the paired chat", () => {
    const tap = (data: string) => ({
      update_id: 9,
      callback_query: { id: "cb", data, message: { chat: { id: CHAT } } },
    });
    for (const action of [
      { kind: "pause", projectId: "proj_shop" },
      { kind: "resume", projectId: "proj_shop" },
      { kind: "emergency-stop", projectId: "proj_shop" },
    ] as NotificationAction[]) {
      expect(readUpdate(tap(buttonData(action)), CHAT, undefined)).toEqual({
        kind: "action",
        updateId: 9,
        callbackId: "cb",
        action,
      });
    }
    // Anything else (an "approve", a forged project id) is skipped.
    expect(readUpdate(tap("hq|a|proj_shop"), CHAT, undefined)?.kind).toBe("skip");
    expect(readUpdate(tap("hq|p|../etc"), CHAT, undefined)?.kind).toBe("skip");
  });
});

describe("messages", () => {
  it("names the project, links to the item without a token, and offers only pause/resume and stop", () => {
    const { text, keyboard } = formatMessage(note(), "http://localhost:4317/");
    expect(text).toContain("Shop: Merge PR #7: Cart API");
    expect(text).toContain("http://localhost:4317/p/proj_shop/inbox");
    expect(text).not.toContain("#t=");
    expect(keyboard.flat().map((b) => b.text)).toEqual(["Pause project", "Emergency stop"]);
    const paused = formatMessage(note({ projectStatus: "paused" }), "http://localhost:4317");
    expect(paused.keyboard.flat().map((b) => b.text)).toEqual(["Resume project", "Emergency stop"]);
    expect(JSON.stringify(keyboard)).not.toMatch(/\b(approve|deny|merge)\b/iu);
  });

  it("keeps quiet hours, across midnight too, and each kind's toggle", () => {
    const night = { from: "22:00", to: "07:00" };
    expect(inQuietHours(23 * 60, night)).toBe(true);
    expect(inQuietHours(6 * 60 + 59, night)).toBe(true);
    expect(inQuietHours(12 * 60, night)).toBe(false);
    expect(inQuietHours(13 * 60, { from: "12:00", to: "14:00" })).toBe(true);
    const off: NotificationSettings = {
      events: { ...DEFAULT_NOTIFICATIONS.events, needsYou: false },
    };
    expect(shouldSend({ event: "needsYou" }, off, new Date(2026, 11, 5, 12))).toBe(false);
    expect(shouldSend({ event: "budget" }, off, new Date(2026, 11, 5, 12))).toBe(true);
  });
});

describe("the notifier", () => {
  const setup = async (over: Partial<TelegramConfig> = {}, now = new Date(2026, 11, 5, 12)) => {
    const f = await fake();
    const logger = recordingLogger();
    const config: TelegramConfig = {
      token: f.token,
      chatId: undefined,
      notifications: DEFAULT_NOTIFICATIONS,
      ...over,
    };
    const actions: NotificationAction[] = [];
    const notifier = createTelegramNotifier({
      config: () => Promise.resolve(config),
      onPaired: (chatId) => {
        config.chatId = chatId;
        return Promise.resolve();
      },
      uiBase: "http://localhost:4317",
      clock: { now: () => now },
      logger,
      random: () => 0.5,
      baseUrl: f.url,
      pollSeconds: 1,
    });
    notifier.onAction((a) => actions.push(a));
    return { f, notifier, config, actions, logger };
  };

  it("pairs with the chat that sends the one-time code, then hears only that chat", async () => {
    const { f, notifier, config, actions } = await setup();
    notifier.start();
    try {
      const pairing = await notifier.beginPairing();
      expect(pairing.code).toMatch(/^[A-Z2-9]{6}$/u);
      expect(pairing.botUsername).toBe("hq_test_bot");
      f.userWrites(STRANGER, "hello");
      f.userWrites(CHAT, pairing.code.toLowerCase());
      await until(() => config.chatId === CHAT);
      expect(notifier.pairing()).toBe(false);
      await until(() => f.sent.some((m) => m.chat_id === CHAT && m.text.includes("paired")));
      // A stranger's button does nothing; the paired chat's does.
      f.userTaps(STRANGER, buttonData({ kind: "emergency-stop", projectId: "proj_shop" }));
      f.userTaps(CHAT, buttonData({ kind: "pause", projectId: "proj_shop" }));
      await until(() => actions.length === 1);
      expect(actions).toEqual([{ kind: "pause", projectId: "proj_shop" }]);
      await until(() => f.answered.length === 1);
    } finally {
      await notifier.stop();
    }
  });

  it("sends to the paired chat only what is turned on, and nothing in quiet hours", async () => {
    const quietNight = { ...DEFAULT_NOTIFICATIONS, quietHours: { from: "22:00", to: "07:00" } };
    const day = await setup({ chatId: CHAT, notifications: quietNight });
    await day.notifier.send(note());
    expect(day.f.sent).toHaveLength(1);
    expect(day.f.sent[0]?.reply_markup?.inline_keyboard.flat()).toHaveLength(2);
    const night = await setup(
      { chatId: CHAT, notifications: quietNight },
      new Date(2026, 11, 5, 23),
    );
    await night.notifier.send(note());
    expect(night.f.sent).toHaveLength(0);
    const unpaired = await setup();
    await unpaired.notifier.send(note());
    expect(unpaired.f.sent).toHaveLength(0);
  });

  it("keeps polling after Telegram fails, and its log never holds the token", async () => {
    const { f, notifier, actions, logger } = await setup({ chatId: CHAT });
    f.failNext(1);
    notifier.start();
    try {
      f.userTaps(CHAT, buttonData({ kind: "resume", projectId: "proj_shop" }));
      await until(() => actions.length === 1, 6000);
      expect(logger.lines.join("\n")).toContain("Telegram polling failed");
      expect(logger.lines.join("\n")).not.toContain(f.token);
    } finally {
      await notifier.stop();
    }
  });
});
