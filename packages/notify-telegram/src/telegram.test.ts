import { afterEach, describe, expect, it } from "vitest";
import {
  DEFAULT_NOTIFICATIONS,
  HqError,
  type Logger,
  type Notification,
  type NotificationAction,
  type NotificationSettings,
} from "@kdsah-hq/shared";
import { createBotApi, redact, TelegramTokenSchema } from "./api.js";
import { formatMessage, inQuietHours, shouldSend } from "./format.js";
import { createTelegramNotifier, type TelegramConfig } from "./notifier.js";
import { buttonData, readUpdate } from "./updates.js";
import { startFakeBotApi, type FakeBotApi } from "./testing/fake-bot-api.js";

/** Telegram behind the Notifier seam (§1.18; ADR 0062). Never the real Bot API. */

const CHAT = 5550001;
const STRANGER = 9990002;
const SHOP = "shop-7f3a2c";

const fakes: FakeBotApi[] = [];
afterEach(async () => {
  for (const f of fakes.splice(0)) await f.close();
});
const fake = async (token?: string): Promise<FakeBotApi> => {
  const f = await startFakeBotApi(token);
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
const settle = (ms = 300): Promise<void> => new Promise((r) => setTimeout(r, ms));

const note = (over: Partial<Notification> = {}): Notification => ({
  projectId: SHOP,
  projectName: "Shop",
  kind: "action",
  event: "needsYou",
  title: "Merge PR #7: Cart API",
  body: "All gates passed.",
  actionId: "act_1",
  link: `/p/${SHOP}/inbox`,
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
  it("redacts the token from refusals and unreachable servers, and never answers 401", async () => {
    const f = await fake();
    expect(TelegramTokenSchema.safeParse(f.token).success).toBe(true);
    expect(TelegramTokenSchema.safeParse("123:short").success).toBe(false);
    expect(redact(`https://x/bot${f.token}/getMe failed`, f.token)).toBe(
      "https://x/bot[redacted]/getMe failed",
    );
    const wrong = createBotApi({ token: `${f.token}x`, baseUrl: f.url });
    const refused = await wrong.getMe().catch((e: unknown) => e);
    expect(refused).toBeInstanceOf(HqError);
    // Not UNAUTHORIZED: the daemon would answer 401 and the browser would sign itself out.
    expect((refused as HqError).code).toBe("NOTIFY_FAILED");
    expect((refused as HqError).fix).toContain("paste the token");
    expect((refused as HqError).message).not.toContain(f.token);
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
  const msg = (id: number, chat: number, text: unknown, type = "private") => ({
    update_id: id,
    message: { chat: { id: chat, type }, text },
  });

  it("drops another chat's update before reading it, except the pairing code while pairing", () => {
    expect(readUpdate(msg(3, STRANGER, { evil: true }), CHAT, undefined)).toEqual({
      kind: "skip",
      updateId: 3,
    });
    expect(readUpdate(msg(4, STRANGER, "/start abc234"), undefined, "ABC234")).toEqual({
      kind: "pair",
      updateId: 4,
      chatId: STRANGER,
    });
    expect(readUpdate(msg(4, STRANGER, "/start abc234"), undefined, "ZZZ999")?.kind).toBe("skip");
    // A group chat is never paired: its members would all hold the buttons.
    expect(readUpdate(msg(5, -100, "ABC234", "group"), undefined, "ABC234")?.kind).toBe("skip");
    // Odd updates still have their id read (so they are acknowledged).
    expect(readUpdate({ update_id: 6, message: { chat: "x" } }, CHAT, undefined)).toEqual({
      kind: "skip",
      updateId: 6,
    });
    expect(readUpdate({ nope: 1 }, CHAT, undefined)).toBeUndefined();
  });

  it("reads only HQ's own stop-and-go buttons from the paired chat", () => {
    const tap = (data: string) => ({
      update_id: 9,
      callback_query: { id: "cb", data, message: { chat: { id: CHAT, type: "private" } } },
    });
    for (const action of [
      { kind: "pause", projectId: SHOP },
      { kind: "resume", projectId: SHOP },
      { kind: "emergency-stop", projectId: SHOP },
      { kind: "emergency-stop-all" },
    ] as NotificationAction[]) {
      expect(readUpdate(tap(buttonData(action)), CHAT, undefined)).toEqual({
        kind: "action",
        updateId: 9,
        callbackId: "cb",
        action,
      });
    }
    // Anything else (an "approve", a forged project id) is skipped.
    expect(readUpdate(tap(`hq|a|${SHOP}`), CHAT, undefined)?.kind).toBe("skip");
    expect(readUpdate(tap("hq|p|../etc"), CHAT, undefined)?.kind).toBe("skip");
    expect(readUpdate(tap("hq|p|proj_shop"), CHAT, undefined)?.kind).toBe("skip");
  });
});

describe("messages", () => {
  it("names the project, links to the item without a token, and offers only stop-and-go buttons", () => {
    const { text, keyboard } = formatMessage(note(), "http://localhost:4317/");
    expect(text).toContain("Shop: Merge PR #7: Cart API");
    expect(text).toContain(`http://localhost:4317/p/${SHOP}/inbox`);
    expect(text).not.toContain("#t=");
    expect(keyboard.map((row) => row.map((b) => b.text))).toEqual([
      ["Pause project", "Emergency stop"],
      ["Stop every project"],
    ]);
    const paused = formatMessage(note({ projectStatus: "paused" }), "http://localhost:4317");
    expect(paused.keyboard[0]?.[0]?.text).toBe("Resume project");
    expect(JSON.stringify(keyboard)).not.toMatch(/approve|deny|"merge/iu);
  });

  it("leaves out a project button over Telegram's 64-byte limit, but still sends", () => {
    const long = `${"a".repeat(60)}-7f3a2c`;
    const { text, keyboard } = formatMessage(note({ projectId: long }), "http://localhost:4317");
    expect(text).toContain("Shop:");
    expect(keyboard).toEqual([[{ text: "Stop every project", callback_data: "hq|E" }]]);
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
  const setup = async (
    over: Partial<TelegramConfig> = {},
    now = new Date(2026, 11, 5, 12),
    f?: FakeBotApi,
  ) => {
    const api = f ?? (await fake());
    const logger = recordingLogger();
    const config: TelegramConfig = {
      token: api.token,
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
      baseUrl: api.url,
      pollSeconds: 1,
    });
    notifier.onAction((a) => {
      actions.push(a);
    });
    return { f: api, notifier, config, actions, logger };
  };

  it("pairs with the private chat that sends the one-time code, then hears only that chat", async () => {
    const { f, notifier, config, actions } = await setup();
    notifier.start();
    try {
      const pairing = await notifier.beginPairing();
      expect(pairing.code).toMatch(/^[A-Z2-9]{6}$/u);
      expect(pairing.botUsername).toBe("hq_test_bot");
      await settle();
      f.userWrites(-100777, pairing.code, "group");
      f.userWrites(STRANGER, "hello");
      f.userWrites(CHAT, pairing.code.toLowerCase());
      await until(() => config.chatId === CHAT);
      expect(notifier.pairing()).toBe(false);
      await until(() => f.sent.some((m) => m.chat_id === CHAT && m.text.includes("paired")));
      // A stranger's button does nothing; the paired chat's does.
      f.userTaps(STRANGER, buttonData({ kind: "emergency-stop", projectId: SHOP }));
      f.userTaps(CHAT, buttonData({ kind: "pause", projectId: SHOP }));
      await until(() => actions.length === 1);
      expect(actions).toEqual([{ kind: "pause", projectId: SHOP }]);
      await until(() => f.answered.length === 1);
    } finally {
      await notifier.stop();
    }
  });

  it("never replays taps made before it started, nor an odd update forever", async () => {
    const f = await fake();
    // While HQ was off: a tap waits at Telegram.
    f.userTaps(CHAT, buttonData({ kind: "resume", projectId: SHOP }));
    f.raw({ message: { chat: "odd" } });
    const { notifier, actions } = await setup({ chatId: CHAT }, undefined, f);
    notifier.start();
    try {
      await settle(600);
      expect(actions).toEqual([]);
      // A tap now is heard.
      f.userTaps(CHAT, buttonData({ kind: "pause", projectId: SHOP }));
      await until(() => actions.length === 1);
      expect(actions).toEqual([{ kind: "pause", projectId: SHOP }]);
    } finally {
      await notifier.stop();
    }
  });

  it("starting again while stopping runs one poller, not two", async () => {
    const { f, notifier, actions, logger } = await setup({ chatId: CHAT });
    notifier.start();
    void notifier.stop();
    notifier.start();
    notifier.start();
    try {
      await settle(500);
      f.userTaps(CHAT, buttonData({ kind: "emergency-stop-all" }));
      await until(() => actions.length === 1);
      await settle(300);
      expect(actions).toHaveLength(1);
      expect(logger.lines.join("\n")).not.toContain("Conflict");
    } finally {
      await notifier.stop();
    }
  });

  it("refuses to pair with a bot Telegram does not accept", async () => {
    const f = await fake();
    const { notifier } = await setup({ token: `${f.token}x` }, undefined, f);
    const refused = await notifier.beginPairing().catch((e: unknown) => e);
    expect((refused as HqError).code).toBe("NOTIFY_FAILED");
    expect(notifier.pairing()).toBe(false);
  });

  it("sends to the paired chat only what is turned on, and nothing in quiet hours", async () => {
    const quietNight = { ...DEFAULT_NOTIFICATIONS, quietHours: { from: "22:00", to: "07:00" } };
    const day = await setup({ chatId: CHAT, notifications: quietNight });
    await day.notifier.send(note());
    expect(day.f.sent).toHaveLength(1);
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
    notifier.start();
    try {
      await settle();
      f.failNext(1);
      f.userTaps(CHAT, buttonData({ kind: "resume", projectId: SHOP }));
      await until(() => actions.length === 1, 6000);
      expect(logger.lines.join("\n")).not.toContain(f.token);
    } finally {
      await notifier.stop();
    }
  });
});
