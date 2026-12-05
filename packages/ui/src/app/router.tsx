import { useSyncExternalStore, type AnchorHTMLAttributes, type MouseEvent } from "react";

/** The project screens (§1.15), in navigation order. The office is the main screen. */
export const SCREENS = [
  "office",
  "home",
  "inbox",
  "prd",
  "plan",
  "team",
  "prs",
  "timeline",
  "cost",
  "settings",
] as const;
export type Screen = (typeof SCREENS)[number];

export type Route =
  | { kind: "lobby" }
  | { kind: "passkeys" }
  | { kind: "setup" }
  | { kind: "project"; projectId: string; screen: Screen }
  | { kind: "notFound" };

const isScreen = (value: string): value is Screen => (SCREENS as readonly string[]).includes(value);

/**
 * Where a path leads (ADR 0049): `/` the Lobby, `/passkeys` the passkeys (ADR 0051), `/setup` the setup
 * wizard (ADR 0064), `/p/:id` the office,
 * `/p/:id/:screen` a screen.
 */
export const parseRoute = (pathname: string): Route => {
  const parts = pathname.split("/").filter((part) => part !== "");
  if (parts.length === 0) return { kind: "lobby" };
  if (parts.length === 1 && parts[0] === "passkeys") return { kind: "passkeys" };
  if (parts.length === 1 && parts[0] === "setup") return { kind: "setup" };
  if (parts[0] !== "p" || parts.length < 2 || parts.length > 3) return { kind: "notFound" };
  let projectId: string;
  try {
    projectId = decodeURIComponent(parts[1] ?? "");
  } catch {
    return { kind: "notFound" };
  }
  const screen = parts[2] ?? "office";
  return isScreen(screen) ? { kind: "project", projectId, screen } : { kind: "notFound" };
};

/** The path of a project screen (the office is the project's own path). */
export const projectPath = (projectId: string, screen: Screen = "office"): string => {
  const base = `/p/${encodeURIComponent(projectId)}`;
  return screen === "office" ? base : `${base}/${screen}`;
};

const listeners = new Set<() => void>();
const notify = (): void => {
  for (const listener of listeners) listener();
};
const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  window.addEventListener("popstate", listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("popstate", listener);
  };
};

/** Counts navigations, so a focus retry left from an earlier one gives up. */
let navigation = 0;

/** Goes to `path` in this tab, keeping the history (Back returns). */
export const navigate = (path: string, options: { replace?: boolean } = {}): void => {
  if (path === window.location.pathname) return;
  if (options.replace === true) window.history.replaceState(null, "", path);
  else window.history.pushState(null, "", path);
  notify();
  // A new page in place: start at its top, and move focus to its heading so a screen reader announces
  // it (the clicked link may be gone). Back and Forward keep the browser's own scroll restoration.
  window.scrollTo(0, 0);
  // A screen loaded as its own chunk renders its heading a little later: keep looking for up to a
  // second (60 frames), then give up quietly.
  const mine = ++navigation;
  const focusHeading = (tries: number): void => {
    // A newer navigation took over, or the user moved focus themselves: leave it.
    if (mine !== navigation) return;
    const active = document.activeElement;
    if (active !== null && active !== document.body && tries < 60) return;
    const heading = document.querySelector<HTMLElement>("[data-page-heading]");
    if (heading !== null) {
      heading.focus({ preventScroll: true });
      return;
    }
    if (tries > 0)
      requestAnimationFrame(() => {
        focusHeading(tries - 1);
      });
  };
  queueMicrotask(() => {
    requestAnimationFrame(() => {
      focusHeading(60);
    });
  });
};

/** The current route; re-renders on navigation and on Back / Forward. */
export const useRoute = (): Route =>
  parseRoute(useSyncExternalStore(subscribe, () => window.location.pathname));

/** The current path, for marking the active link. */
export const usePathname = (): string =>
  useSyncExternalStore(subscribe, () => window.location.pathname);

/**
 * A real link (opens in a new tab, copies as a URL) that navigates in place on a plain click. A new tab
 * gets the token from this one (ADR 0048).
 */
export const Link = ({
  href,
  onClick,
  ...rest
}: AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }) => (
  <a
    href={href}
    onClick={(event: MouseEvent<HTMLAnchorElement>) => {
      onClick?.(event);
      if (
        event.defaultPrevented ||
        event.button !== 0 ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey ||
        rest.target === "_blank"
      ) {
        return;
      }
      event.preventDefault();
      navigate(href);
    }}
    {...rest}
  />
);
