import { useEffect, useMemo, useRef, useState } from "react";
import type { OfficeAgent, OfficeHandle } from "@kdsah-hq/office/render";
import PathWorker from "@kdsah-hq/office/path-worker?worker";
import { usePrefs } from "../app/prefs.js";
import { Link, projectPath } from "../app/router.js";
import { useThemeTokens } from "../app/theme-tokens.js";
import { DataPanel } from "../components/Panel.js";
import { useHqState } from "../data/react.js";

const TOKENS = ["--bg"] as const;

/**
 * The living office (§1.15, P3-10 part B): the project's office drawn by the office package, which loads
 * as its own chunk after the dashboard paints (§1.16). The team sits at its desks; P3-11 brings the
 * office to life from events. Screen readers get the same team as a list.
 */
export const Office = ({ projectId }: { projectId: string }) => {
  const { t, reducedMotion } = usePrefs();
  const host = useRef<HTMLDivElement>(null);
  const office = useRef<OfficeHandle | undefined>(undefined);
  const [failed, setFailed] = useState(false);
  const agents = useHqState((s) => s.connections[projectId]?.state?.agents);
  const tokens = useThemeTokens(TOKENS);
  // In hiring order, so desks fill in the order agents joined.
  const team = useMemo<OfficeAgent[]>(
    () =>
      Object.values(agents ?? {})
        .filter((a) => a.status !== "stopped")
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || (a.id < b.id ? -1 : 1))
        .map((a) => ({ id: a.id, role: a.role, name: a.name })),
    [agents],
  );
  // The latest values for the first draw, which happens once the office chunk has loaded.
  const first = useRef({ team, reducedMotion, background: tokens["--bg"] });
  first.current = { team, reducedMotion, background: tokens["--bg"] };

  useEffect(() => {
    const el = host.current;
    if (el === null) return;
    let gone = false;
    let timer: ReturnType<typeof setInterval> | undefined;
    void import("@kdsah-hq/office/render")
      .then(({ createOffice }) =>
        createOffice({
          host: el,
          seed: projectId,
          team: first.current.team,
          background: first.current.background,
          reducedMotion: first.current.reducedMotion,
          createWorker: () => new PathWorker(),
        }),
      )
      .then((handle) => {
        if (gone) {
          handle.destroy();
          return;
        }
        office.current = handle;
        el.dataset.ready = "true";
        // The frame rate as the page sees it, for the performance budget checks (§1.16).
        timer = setInterval(() => {
          const s = handle.stats();
          el.dataset.fps = String(Math.round(s.fps));
          el.dataset.maxFps = String(s.maxFps);
          el.dataset.running = String(s.running);
          el.dataset.agents = String(s.agents);
        }, 500);
      })
      .catch(() => {
        // No WebGL (or it was refused): the dashboard has everything the office shows.
        if (!gone) setFailed(true);
      });
    return () => {
      gone = true;
      if (timer !== undefined) clearInterval(timer);
      office.current?.destroy();
      office.current = undefined;
    };
  }, [projectId]);

  useEffect(() => {
    office.current?.setTeam(team);
  }, [team]);
  useEffect(() => {
    office.current?.setReducedMotion(reducedMotion);
  }, [reducedMotion]);
  useEffect(() => {
    office.current?.setBackground(tokens["--bg"]);
  }, [tokens]);

  if (failed) {
    return (
      <DataPanel title={t("office.unavailable")}>
        <div className="flex max-w-prose flex-col items-start gap-3" data-testid="office-failed">
          <p className="text-sm text-text-muted">{t("office.unavailable.body")}</p>
          <Link
            href={projectPath(projectId, "home")}
            className="inline-flex h-10 items-center rounded-sm bg-accent px-4 text-sm font-medium text-on-accent"
          >
            {t("office.toHome")}
          </Link>
        </div>
      </DataPanel>
    );
  }

  return (
    <div className="flex flex-col gap-2">
      <div
        ref={host}
        // The office canvas takes Space and Tab like the page body (ADR 0050).
        data-office-canvas
        data-testid="office"
        tabIndex={0}
        role="group"
        aria-label={t("office.label", { n: String(team.length) })}
        className="relative h-[min(70vh,720px)] min-h-72 w-full overflow-hidden border-2 border-border bg-bg focus-visible:outline-2 focus-visible:outline-focus-ring"
      >
        <ul className="sr-only">
          {team.map((a) => (
            <li key={a.id}>
              {a.name} <span lang="en">({a.role})</span>
            </li>
          ))}
        </ul>
      </div>
      <p className="text-xs text-text-muted">{t("office.hint")}</p>
    </div>
  );
};
