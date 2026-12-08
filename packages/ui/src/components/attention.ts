import { useEffect, useSyncExternalStore } from "react";
import type { ActionRow } from "@kdsah-hq/shared";
import { usePrefs } from "../app/prefs.js";

/**
 * The waiting items the user has seen, per project: every item open while they had the Inbox open
 * (ADR 0074, the user's choice 2026-12-08). Kept by item id, outside the components: the HUD and the nav
 * agree, a remount changes nothing, and a count that reads 0 for a moment (figures still loading) cannot
 * make old items look new. A reload starts empty: items still waiting are pointed out again.
 */
const seen = new Map<string, ReadonlySet<string>>();
const listeners = new Set<() => void>();

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

/** The ids of a project's open Needs you items, joined (a stable value for hooks). */
export const openItemIds = (actions: Readonly<Record<string, ActionRow>> | undefined): string =>
  actions === undefined
    ? ""
    : Object.values(actions)
        .filter((a) => a.status === "open")
        .map((a) => a.id)
        .sort()
        .join(" ");

/** Whether any open item is one the user has not seen in the Inbox. */
export const attentionOn = (seenIds: ReadonlySet<string> | undefined, openIds: string): boolean =>
  openIds !== "" && openIds.split(" ").some((id) => seenIds?.has(id) !== true);

/**
 * The Inbox marks every open item as seen while it is open (a new item arriving there is seen at once):
 * the counters stop pulsing.
 */
export const useSeenInInbox = (projectId: string, openIds: string): void => {
  useEffect(() => {
    if (openIds === "") return;
    const before = seen.get(projectId);
    const ids = openIds.split(" ");
    if (ids.every((id) => before?.has(id) === true)) return;
    seen.set(projectId, new Set([...(before ?? []), ...ids]));
    for (const listener of listeners) listener();
  }, [projectId, openIds]);
};

/**
 * Draws the eye to items waiting for the user (OQ-35, ADR 0074): true from a new item until the user
 * opens the Inbox. The pulse (`.attention`) repeats slowly; opening the Inbox stops it (WCAG 2.2.2: a
 * way to stop anything that blinks longer than 5 s), and so does reduced motion, under which it never
 * starts.
 */
export const useAttention = (projectId: string, openIds: string): boolean => {
  const { reducedMotion } = usePrefs();
  const seenIds = useSyncExternalStore(subscribe, () => seen.get(projectId));
  return !reducedMotion && attentionOn(seenIds, openIds);
};

/**
 * The agents an open item waits on that the user has not seen in the Inbox (R4): they stand and wave in
 * the office until the Inbox shows the item. A stable, sorted list (joined) for hooks.
 */
export const unseenAgentsOf = (
  actions: Readonly<Record<string, ActionRow>> | undefined,
  seenIds: ReadonlySet<string> | undefined,
): string => {
  if (actions === undefined) return "";
  return [
    ...new Set(
      Object.values(actions)
        .filter(
          (a) => a.status === "open" && a.agentId !== undefined && seenIds?.has(a.id) !== true,
        )
        .map((a) => a.agentId as string),
    ),
  ]
    .sort()
    .join(" ");
};

export const useUnseenAgents = (
  projectId: string,
  actions: Readonly<Record<string, ActionRow>> | undefined,
): string =>
  unseenAgentsOf(
    actions,
    useSyncExternalStore(subscribe, () => seen.get(projectId)),
  );
