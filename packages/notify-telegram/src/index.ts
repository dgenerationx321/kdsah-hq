/**
 * Telegram notifications (§1.18; docs/plans/p3-12-telegram.md, ADR 0062): HQ's Notifier for the user's own
 * bot, over long polling. It notifies and offers pause / resume and emergency stop; it never approves.
 */
export { createBotApi, redact, type BotApi, type BotApiOptions } from "./api.js";
export { formatMessage, inQuietHours, shouldSend } from "./format.js";
export {
  createTelegramNotifier,
  type Pairing,
  type TelegramConfig,
  type TelegramNotifier,
  type TelegramNotifierOptions,
} from "./notifier.js";
export { buttonData, readUpdate, type Update } from "./updates.js";
