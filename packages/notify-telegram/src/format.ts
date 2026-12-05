import type { Notification, NotificationSettings } from "@kdsah-hq/shared";
import type { InlineButton } from "./api.js";
import { BUTTON_DATA_MAX, buttonData } from "./updates.js";

/** Whether a local time (minutes since midnight) falls in quiet hours, which may cross midnight. */
export const inQuietHours = (
  minutes: number,
  quiet: NotificationSettings["quietHours"],
): boolean => {
  if (quiet === undefined) return false;
  const toMin = (clock: string): number => {
    const [h = "0", m = "0"] = clock.split(":");
    return Number(h) * 60 + Number(m);
  };
  const from = toMin(quiet.from);
  const to = toMin(quiet.to);
  return from < to ? minutes >= from && minutes < to : minutes >= from || minutes < to;
};

/** Whether a notification goes out now: its kind is on and it is not quiet hours (§1.18). */
export const shouldSend = (
  n: Pick<Notification, "event">,
  settings: NotificationSettings,
  now: Date,
): boolean =>
  settings.events[n.event] &&
  !inQuietHours(now.getHours() * 60 + now.getMinutes(), settings.quietHours);

/**
 * A notification as a Telegram message (§1.18): the project, what happened, the link to the item in the
 * local UI (a plain path on this computer; the page asks for its token, so no token is ever in it), and
 * only stop-and-go buttons — pause or resume the project, stop its agents, stop every project's agents.
 * Never an approval. A project button whose data would pass Telegram's 64-byte limit is left out (the
 * message still goes).
 */
export const formatMessage = (
  n: Notification,
  uiBase: string,
): { text: string; keyboard: InlineButton[][] } => {
  const lines = [`${n.projectName.slice(0, 80)}: ${n.title.slice(0, 200)}`];
  if (n.body.trim() !== "") lines.push("", n.body.trim().slice(0, 1500));
  if (n.link !== undefined) {
    lines.push("", `Open in HQ (on this computer): ${uiBase.replace(/\/$/u, "")}${n.link}`);
    if (n.kind === "action") lines.push("Decisions are made there, with your passkey.");
  }
  const fits = (b: InlineButton): boolean =>
    new TextEncoder().encode(b.callback_data).length <= BUTTON_DATA_MAX;
  const project: InlineButton[] = [
    n.projectStatus === "paused"
      ? {
          text: "Resume project",
          callback_data: buttonData({ kind: "resume", projectId: n.projectId }),
        }
      : {
          text: "Pause project",
          callback_data: buttonData({ kind: "pause", projectId: n.projectId }),
        },
    {
      text: "Emergency stop",
      callback_data: buttonData({ kind: "emergency-stop", projectId: n.projectId }),
    },
  ].filter(fits);
  const all: InlineButton = {
    text: "Stop every project",
    callback_data: buttonData({ kind: "emergency-stop-all" }),
  };
  // Telegram's limit on a whole message is 4096 characters.
  return {
    text: lines.join("\n").slice(0, 4000),
    keyboard: project.length === 0 ? [[all]] : [project, [all]],
  };
};
