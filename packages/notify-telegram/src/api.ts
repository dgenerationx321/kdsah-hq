import { HqError } from "@kdsah-hq/shared";

/**
 * The Telegram Bot API, as HQ uses it (§1.18): only outbound HTTPS calls — long polling, no webhook and
 * no public URL. The Bot API puts the bot token in the URL path, so it must never reach an error, a log
 * line or an event: every message that leaves this module goes through `redact` first.
 */

/** Takes the token (and the `bot<token>` path segment) out of any text. */
export const redact = (text: string, token: string | undefined): string => {
  if (token === undefined || token === "") return text;
  return text.split(token).join("[redacted]");
};

export interface InlineButton {
  text: string;
  callback_data: string;
}

export interface SendMessage {
  chat_id: number;
  text: string;
  reply_markup?: { inline_keyboard: InlineButton[][] };
  disable_web_page_preview?: boolean;
}

export interface BotApi {
  /** The bot's own name (to show the user which bot to message). */
  getMe(signal?: AbortSignal): Promise<{ id: number; username?: string }>;
  /** Waits up to `timeout` seconds for updates after `offset` (long polling). */
  getUpdates(offset: number, timeout: number, signal?: AbortSignal): Promise<unknown[]>;
  sendMessage(message: SendMessage, signal?: AbortSignal): Promise<void>;
  answerCallbackQuery(id: string, text: string, signal?: AbortSignal): Promise<void>;
}

export interface BotApiOptions {
  token: string;
  /** The Bot API's address (a fake one in tests). */
  baseUrl?: string;
  fetch?: typeof fetch;
}

/** A Bot API client; errors are HqErrors with the token taken out of their message. */
export const createBotApi = (options: BotApiOptions): BotApi => {
  const { token } = options;
  const base = (options.baseUrl ?? "https://api.telegram.org").replace(/\/$/u, "");
  const doFetch = options.fetch ?? fetch;
  const call = async (method: string, body: unknown, signal?: AbortSignal): Promise<unknown> => {
    let res: Response;
    try {
      res = await doFetch(`${base}/bot${token}/${method}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
        ...(signal === undefined ? {} : { signal }),
      });
    } catch (error) {
      if (signal?.aborted === true) throw error;
      const message = error instanceof Error ? error.message : String(error);
      throw new HqError(
        "NOTIFY_FAILED",
        redact(`Telegram could not be reached: ${message}`, token),
        {
          fix: "Check this computer's internet connection; HQ tries again by itself.",
        },
      );
    }
    let json: { ok?: unknown; result?: unknown; description?: unknown; error_code?: unknown };
    try {
      json = (await res.json()) as typeof json;
    } catch {
      throw new HqError(
        "NOTIFY_FAILED",
        `Telegram answered ${method} with something that is not JSON`,
      );
    }
    if (json.ok !== true) {
      const description = typeof json.description === "string" ? json.description : res.statusText;
      const unauthorized = res.status === 401 || json.error_code === 401;
      throw new HqError(
        unauthorized ? "UNAUTHORIZED" : "NOTIFY_FAILED",
        redact(`Telegram refused ${method}: ${description}`, token),
        unauthorized
          ? {
              fix: "The bot token is not valid: paste the token BotFather gave you again in Settings.",
            }
          : {},
      );
    }
    return json.result;
  };
  return {
    async getMe(signal) {
      const r = (await call("getMe", {}, signal)) as { id?: unknown; username?: unknown };
      return {
        id: typeof r.id === "number" ? r.id : 0,
        ...(typeof r.username === "string" ? { username: r.username } : {}),
      };
    },
    async getUpdates(offset, timeout, signal) {
      const r = await call(
        "getUpdates",
        { offset, timeout, allowed_updates: ["message", "callback_query"] },
        signal,
      );
      return Array.isArray(r) ? (r as unknown[]) : [];
    },
    async sendMessage(message, signal) {
      await call("sendMessage", message, signal);
    },
    async answerCallbackQuery(id, text, signal) {
      await call("answerCallbackQuery", { callback_query_id: id, text }, signal);
    },
  };
};
