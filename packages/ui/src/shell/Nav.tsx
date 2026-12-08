import { usePrefs } from "../app/prefs.js";
import { openItemIds, useAttention } from "../components/attention.js";
import { Kbd } from "../components/Kbd.js";
import { Link, projectPath, SCREENS, type Screen } from "../app/router.js";
import { useHqState } from "../data/react.js";
import type { MessageKey } from "../i18n/en.js";

const LABEL: Record<Screen, MessageKey> = {
  office: "screen.office",
  home: "screen.home",
  inbox: "screen.inbox",
  prd: "screen.prd",
  plan: "screen.plan",
  team: "screen.team",
  prs: "screen.prs",
  timeline: "screen.timeline",
  cost: "screen.cost",
  settings: "screen.settings",
};

export const screenLabel = (screen: Screen): MessageKey => LABEL[screen];

/**
 * Every project screen (§1.15): a rail on wide windows, a scrolling strip on narrow ones. The active one
 * is marked like a selected unit (an accent bar) and announced with `aria-current`.
 */
export const Nav = ({ projectId, current }: { projectId: string; current: Screen }) => {
  const { t, shortcuts } = usePrefs();
  const open = useHqState((s) => {
    const actions = s.connections[projectId]?.state?.actions;
    return actions === undefined
      ? 0
      : Object.values(actions).filter((a) => a.status === "open").length;
  });
  const openIds = useHqState((s) => openItemIds(s.connections[projectId]?.state?.actions));
  const attention = useAttention(projectId, openIds);
  return (
    <nav aria-label={t("nav.label")} className="md:w-44 md:shrink-0">
      <ul className="-mx-4 flex gap-1 overflow-x-auto px-4 pb-1 md:mx-0 md:flex-col md:overflow-visible md:px-0">
        {SCREENS.map((screen) => {
          const active = screen === current;
          // `Tab` switches office and dashboard, `N` jumps to the Inbox (§1.15): shown as key caps.
          const keys =
            screen === "inbox" ? "N" : screen === "office" || screen === "home" ? "Tab" : undefined;
          return (
            <li key={screen} className="shrink-0">
              <Link
                href={projectPath(projectId, screen)}
                aria-current={active ? "page" : undefined}
                // A focused link keeps Tab, so only N is a shortcut from here (ADR 0050).
                aria-keyshortcuts={keys === "N" && shortcuts ? "N" : undefined}
                className={[
                  "flex items-center justify-between gap-3 rounded-sm border-l-[3px] px-3 py-2 text-sm",
                  active
                    ? "border-accent bg-raised font-medium text-text"
                    : "border-transparent text-text-muted hover:bg-raised hover:text-text",
                ].join(" ")}
              >
                <span>{t(LABEL[screen])}</span>
                <span className="flex items-center gap-1.5">
                  {screen === "inbox" && open > 0 ? (
                    <span
                      data-testid="nav-inbox-count"
                      data-attention={attention ? "on" : undefined}
                      className={`num rounded-sm bg-accent px-1.5 text-xs text-on-accent ${attention ? "attention" : ""}`}
                    >
                      {open}
                    </span>
                  ) : null}
                  {keys === undefined || !shortcuts ? null : (
                    <span className="hidden md:inline-flex">
                      <Kbd keys={keys === "Tab" ? t("key.tab") : keys} hidden />
                    </span>
                  )}
                </span>
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
};
