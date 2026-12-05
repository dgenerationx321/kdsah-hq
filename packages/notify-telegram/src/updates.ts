import { z } from "zod";
import type { NotificationAction } from "@kdsah-hq/shared";

/**
 * Reading Telegram updates (§1.18, ADR 0062). Only the envelope is read first — the update id and the
 * chat it came from. An update from any chat but the paired one is dropped right there, its content
 * never parsed; the one exception is the pairing code while pairing is open.
 */

const Envelope = z.object({
  update_id: z.number().int(),
  message: z.object({ chat: z.object({ id: z.number().int() }) }).optional(),
  callback_query: z
    .object({ message: z.object({ chat: z.object({ id: z.number().int() }) }).optional() })
    .optional(),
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

/** A button's data: `hq|p|<project>` (pause), `hq|r|<project>` (resume), `hq|e|<project>` (stop). */
export const buttonData = (action: NotificationAction): string =>
  `hq|${action.kind === "pause" ? "p" : action.kind === "resume" ? "r" : "e"}|${action.projectId}`;

const PROJECT = /^[A-Za-z0-9_-]{1,48}$/u;

const actionOf = (data: string): NotificationAction | undefined => {
  const [tag, kind, projectId] = data.split("|");
  if (tag !== "hq" || projectId === undefined || !PROJECT.test(projectId)) return undefined;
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

/**
 * One update, given the paired chat (if any) and the open pairing code (if any). Returns undefined when
 * the update is not even an envelope (the poller then skips past nothing it can name).
 */
export const readUpdate = (
  raw: unknown,
  paired: number | undefined,
  pairingCode: string | undefined,
): Update | undefined => {
  const envelope = Envelope.safeParse(raw);
  if (!envelope.success) return undefined;
  const updateId = envelope.data.update_id;
  const chatId = envelope.data.message?.chat.id ?? envelope.data.callback_query?.message?.chat.id;
  if (chatId === undefined) return { kind: "skip", updateId };
  if (chatId !== paired) {
    // Not the paired chat: only a pairing code is read, and only while pairing is open.
    if (pairingCode === undefined || envelope.data.message === undefined) {
      return { kind: "skip", updateId };
    }
    const text = Text.safeParse(raw);
    if (text.success && sentCode(text.data.message.text) === pairingCode) {
      return { kind: "pair", updateId, chatId };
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
