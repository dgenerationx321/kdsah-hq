import { z } from "zod";
import { ProjectIdSchema, type NotificationAction } from "@kdsah-hq/shared";

/**
 * Reading Telegram updates (§1.18, ADR 0062). Only the envelope is read first — the update id and the
 * private chat it came from. An update from any chat but the paired one is dropped right there, its
 * content never parsed; the one exception is the pairing code while pairing is open. Group chats never
 * count: only the user's own private chat with the bot is paired or heard.
 */

/** Just the update id, read loosely, so even an odd update is acknowledged and never comes back. */
const Id = z.object({ update_id: z.number().int() });

const Chat = z.object({ id: z.number().int(), type: z.string() });

const Envelope = z.object({
  message: z.object({ chat: Chat }).optional(),
  callback_query: z.object({ message: z.object({ chat: Chat }).optional() }).optional(),
});

const Text = z.object({ message: z.object({ text: z.string().max(200) }) });

const Callback = z.object({
  callback_query: z.object({
    id: z.string().min(1).max(200),
    data: z.string().max(64),
  }),
});

/** What an update means to HQ. */
export type Update =
  | { kind: "pair"; updateId: number; chatId: number }
  | { kind: "action"; updateId: number; callbackId: string; action: NotificationAction }
  /** Read and done with (another chat, an unknown button, a plain message): only its id matters. */
  | { kind: "skip"; updateId: number };

/** Telegram's limit on a button's data, in bytes. */
export const BUTTON_DATA_MAX = 64;

/**
 * A button's data: `hq|p|<project>` (pause), `hq|r|<project>` (resume), `hq|e|<project>` (stop that
 * project), `hq|E` (stop every project).
 */
export const buttonData = (action: NotificationAction): string =>
  action.kind === "emergency-stop-all"
    ? "hq|E"
    : `hq|${action.kind === "pause" ? "p" : action.kind === "resume" ? "r" : "e"}|${action.projectId}`;

const actionOf = (data: string): NotificationAction | undefined => {
  if (data === "hq|E") return { kind: "emergency-stop-all" };
  const [tag, kind, raw] = data.split("|");
  const project = ProjectIdSchema.safeParse(raw);
  if (tag !== "hq" || !project.success) return undefined;
  const projectId = project.data;
  if (kind === "p") return { kind: "pause", projectId };
  if (kind === "r") return { kind: "resume", projectId };
  if (kind === "e") return { kind: "emergency-stop", projectId };
  return undefined;
};

/** The pairing code as a user may send it: the code alone, or `/start <code>`. */
const sentCode = (text: string): string =>
  text
    .trim()
    .replace(/^\/start\s+/iu, "")
    .toUpperCase();

/** The update's id, if it has one (every update the poller saw is acknowledged by it). */
export const updateIdOf = (raw: unknown): number | undefined => {
  const id = Id.safeParse(raw);
  return id.success ? id.data.update_id : undefined;
};

/**
 * One update, given the paired chat (if any) and the open pairing code (if any). Returns undefined when
 * it has no update id at all.
 */
export const readUpdate = (
  raw: unknown,
  paired: number | undefined,
  pairingCode: string | undefined,
): Update | undefined => {
  const updateId = updateIdOf(raw);
  if (updateId === undefined) return undefined;
  const envelope = Envelope.safeParse(raw);
  if (!envelope.success) return { kind: "skip", updateId };
  const chat = envelope.data.message?.chat ?? envelope.data.callback_query?.message?.chat;
  // Only the user's private chat with the bot: a group's members are never heard.
  if (chat?.type !== "private") return { kind: "skip", updateId };
  if (chat.id !== paired) {
    // Not the paired chat: only a pairing code is read, and only while pairing is open.
    if (pairingCode === undefined || envelope.data.message === undefined) {
      return { kind: "skip", updateId };
    }
    const text = Text.safeParse(raw);
    if (text.success && sentCode(text.data.message.text) === pairingCode) {
      return { kind: "pair", updateId, chatId: chat.id };
    }
    return { kind: "skip", updateId };
  }
  const callback = Callback.safeParse(raw);
  if (!callback.success) return { kind: "skip", updateId };
  const action = actionOf(callback.data.callback_query.data);
  return action === undefined
    ? { kind: "skip", updateId }
    : { kind: "action", updateId, callbackId: callback.data.callback_query.id, action };
};
