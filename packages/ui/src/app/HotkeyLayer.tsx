import { useEffect, useRef } from "react";
import { useHq } from "../data/react.js";
import { teamOrder } from "../data/selectors.js";
import type { Hq } from "../data/store.js";
import { openEmergency, openPalette, selectAgent, toggleAll, toggleRunning } from "./controls.js";
import { decideHotkey, focusPlace, type HotkeyAction } from "./hotkeys.js";
import { usePrefs } from "./prefs.js";
import { navigate, projectPath, type Route } from "./router.js";

/** Open Inbox items of a project: live once open, the list's figure until then. */
const needsYou = (hq: Hq, projectId: string): number => {
  const s = hq.store.getState();
  const actions = s.connections[projectId]?.state?.actions;
  if (actions === undefined)
    return s.projects.find((p) => p.id === projectId)?.lobby?.needsYou ?? 0;
  return Object.values(actions).filter((a) => a.status === "open").length;
};

/** Does what a hotkey means where the user is; false leaves the key to the browser. */
const act = (hq: Hq, route: Route, action: HotkeyAction): boolean => {
  switch (action.kind) {
    case "palette":
      openPalette();
      return true;
    case "emergency":
      openEmergency();
      return true;
    case "inbox": {
      if (route.kind === "project") {
        navigate(projectPath(route.projectId, "inbox"));
        return true;
      }
      // The Lobby: the first project that needs the user.
      const waiting = hq.store.getState().projects.find((p) => needsYou(hq, p.id) > 0);
      if (waiting === undefined) return false;
      navigate(projectPath(waiting.id, "inbox"));
      return true;
    }
    case "toggleView":
      if (route.kind !== "project") return false;
      navigate(projectPath(route.projectId, route.screen === "office" ? "home" : "office"));
      return true;
    case "pause":
      if (route.kind === "project") void toggleRunning(hq, route.projectId);
      else if (route.kind === "lobby") void toggleAll(hq);
      else return false;
      return true;
    case "agent": {
      if (route.kind !== "project") return false;
      const state = hq.store.getState().connections[route.projectId]?.state;
      const agent = state === undefined ? undefined : teamOrder(state)[action.position - 1];
      if (agent === undefined) return false;
      selectAgent(route.projectId, agent.id);
      if (route.screen !== "home") navigate(projectPath(route.projectId, "home"));
      return true;
    }
  }
};

/** The §1.15 hotkeys for the whole page, by the WCAG 2.1.4 rules of `decideHotkey` (ADR 0050). */
export const HotkeyLayer = ({ route }: { route: Route }) => {
  const hq = useHq();
  const { shortcuts } = usePrefs();
  // The listener reads the latest route and preference without re-subscribing on every render.
  const latest = useRef({ route, shortcuts });
  latest.current = { route, shortcuts };
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      const target = event.target instanceof Element ? event.target : null;
      const action = decideHotkey(event, focusPlace(target), latest.current.shortcuts);
      if (action === undefined) return;
      // A dismissable layer (a tooltip) may have taken Escape first; the emergency stop still opens.
      if (event.defaultPrevented && action.kind !== "emergency") return;
      if (act(hq, latest.current.route, action)) event.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
    };
  }, [hq]);
  return null;
};
