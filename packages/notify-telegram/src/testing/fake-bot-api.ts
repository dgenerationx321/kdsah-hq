import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

/** A message HQ sent, as the fake Bot API received it. */
export interface SentMessage {
  chat_id: number;
  text: string;
  reply_markup?: { inline_keyboard: { text: string; callback_data: string }[][] };
}

export interface FakeBotApi {
  /** The fake's address: pass it as the notifier's `baseUrl`. */
  url: string;
  token: string;
  sent: SentMessage[];
  answered: { callback_query_id: string; text: string }[];
  /** Every request path it saw (to check the token never shows up anywhere else). */
  paths: string[];
  /** A user writes in a chat (a private one unless said). */
  userWrites(chatId: number, text: string, chatType?: "private" | "group" | "supergroup"): void;
  /** Any update at all (to send odd ones). */
  raw(update: Record<string, unknown>): void;
  /** A user taps a button on one of HQ's messages. */
  userTaps(chatId: number, data: string): void;
  /** The next getUpdates calls fail (to test retries and redaction). */
  failNext(times: number, status?: number): void;
  close(): Promise<void>;
}

/**
 * A stand-in for the Telegram Bot API (tests never reach the real one, phase-3.md P3-12): getMe,
 * getUpdates with long polling, sendMessage and answerCallbackQuery, for one bot token.
 */
export const startFakeBotApi = async (
  token = "123456:TEST-token_abcdefghijklmnopqrstu",
): Promise<FakeBotApi> => {
  const updates: { update_id: number; [key: string]: unknown }[] = [];
  const waiters: (() => void)[] = [];
  const sent: SentMessage[] = [];
  const answered: FakeBotApi["answered"] = [];
  const paths: string[] = [];
  let nextId = 1;
  let messageId = 1;
  let failures = 0;
  let polling = 0;
  let failStatus = 500;
  const wake = (): void => {
    for (const w of waiters.splice(0)) w();
  };
  const push = (update: Record<string, unknown>): void => {
    updates.push({ update_id: nextId, ...update });
    nextId += 1;
    wake();
  };

  const body = async (req: IncomingMessage): Promise<Record<string, unknown>> => {
    let raw = "";
    for await (const chunk of req) raw += String(chunk);
    try {
      return raw === "" ? {} : (JSON.parse(raw) as Record<string, unknown>);
    } catch {
      return {};
    }
  };
  const reply = (res: ServerResponse, status: number, json: unknown): void => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(json));
  };

  const server = createServer((req, res) => {
    void (async () => {
      const path = req.url ?? "";
      paths.push(path);
      // Test-only controls, for browser tests in another process: a user writes, what HQ sent.
      if (path === "/test/write" && req.method === "POST") {
        const args = await body(req);
        if (typeof args.chatId !== "number" || typeof args.text !== "string") {
          reply(res, 400, { ok: false });
          return;
        }
        push({
          message: {
            message_id: messageId++,
            chat: { id: args.chatId, type: "private" },
            text: args.text,
          },
        });
        reply(res, 200, { ok: true });
        return;
      }
      if (path === "/test/sent" && req.method === "GET") {
        reply(res, 200, { ok: true, result: sent });
        return;
      }
      const match = /^\/bot([^/]+)\/(\w+)$/u.exec(path);
      if (match === null) {
        reply(res, 404, { ok: false, description: "Not Found" });
        return;
      }
      const [, sentToken, method] = match;
      if (sentToken !== token) {
        reply(res, 401, { ok: false, error_code: 401, description: "Unauthorized" });
        return;
      }
      const args = await body(req);
      switch (method) {
        case "getMe": {
          reply(res, 200, {
            ok: true,
            result: { id: 42, is_bot: true, username: "hq_test_bot" },
          });
          return;
        }
        case "getUpdates": {
          if (failures > 0) {
            failures -= 1;
            reply(res, failStatus, {
              ok: false,
              error_code: failStatus,
              description: "Bad Gateway",
            });
            return;
          }
          // Telegram allows one long poll per bot at a time.
          if (polling > 0) {
            reply(res, 409, {
              ok: false,
              error_code: 409,
              description: "Conflict: terminated by other getUpdates request",
            });
            return;
          }
          const offset = typeof args.offset === "number" ? args.offset : 0;
          const timeout = typeof args.timeout === "number" ? args.timeout : 0;
          if (offset < 0) {
            // Only the last updates; the ones before are forgotten (as Telegram does).
            const keep = updates.slice(offset);
            updates.splice(0, updates.length, ...keep);
            reply(res, 200, { ok: true, result: keep });
            return;
          }
          // Asking from an offset confirms (and forgets) every update before it.
          const confirmed = updates.filter((u) => u.update_id < offset).length;
          updates.splice(0, confirmed);
          const ready = (): typeof updates => updates.filter((u) => u.update_id >= offset);
          if (ready().length === 0 && timeout > 0) {
            polling += 1;
            await new Promise<void>((resolve) => {
              const timer = setTimeout(resolve, timeout * 1000);
              waiters.push(() => {
                clearTimeout(timer);
                resolve();
              });
              // The client went away (an aborted long poll).
              res.on("close", () => {
                clearTimeout(timer);
                resolve();
              });
            });
            polling -= 1;
          }
          if (!res.writableEnded && !res.destroyed) reply(res, 200, { ok: true, result: ready() });
          return;
        }
        case "sendMessage":
          sent.push(args as unknown as SentMessage);
          {
            reply(res, 200, { ok: true, result: { message_id: messageId++ } });
            return;
          }
        case "answerCallbackQuery":
          answered.push({
            callback_query_id: String(args.callback_query_id),
            text: typeof args.text === "string" ? args.text : "",
          });
          {
            reply(res, 200, { ok: true, result: true });
            return;
          }
        default: {
          reply(res, 404, { ok: false, description: `No method ${String(method)}` });
          return;
        }
      }
    })();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${String(port)}`,
    token,
    sent,
    answered,
    paths,
    userWrites(chatId, text, chatType = "private") {
      push({ message: { message_id: messageId++, chat: { id: chatId, type: chatType }, text } });
    },
    raw(update) {
      push(update);
    },
    userTaps(chatId, data) {
      push({
        callback_query: {
          id: `cb${String(nextId)}`,
          data,
          message: { message_id: 1, chat: { id: chatId, type: "private" } },
        },
      });
    },
    failNext(times, status = 502) {
      failures = times;
      failStatus = status;
    },
    async close() {
      wake();
      server.closeAllConnections();
      await new Promise<void>((resolve) =>
        server.close(() => {
          resolve();
        }),
      );
    },
  };
};
