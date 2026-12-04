import { useEffect, useMemo, useRef, useState } from "react";
import type { OfficeAgent, OfficeHandle } from "@kdsah-hq/office/render";
import PathWorker from "@kdsah-hq/office/path-worker?worker";
import { usePrefs } from "../app/prefs.js";
import { Link, projectPath } from "../app/router.js";
import { useThemeTokens } from "../app/theme-tokens.js";
import { Kbd } from "../components/Kbd.js";
import { DataPanel } from "../components/Panel.js";
import { useHqState } from "../data/react.js";
import { ChunkFailed } from "../shell/ChunkFailed.js";

const TOKENS = ["--bg"] as const;

/** A lazy chunk that could not be fetched (HQ was updated while the tab stayed open). */
const isChunkError = (error: unknown): boolean =>
  error instanceof TypeError && /dynamically imported module|import/iu.test(error.message);

/**
 * The living office (§1.15, P3-10 part B): the project's office drawn by the office package, which loads
 * as its own chunk after the dashboard paints (§1.16). The team sits at its desks; P3-11 brings the
 * office to life from events. Screen readers get the same team as a list. The shell keys this screen by
 * project, so another project starts afresh.
 */
export const Office = ({ projectId }: { projectId: string }) => {
  const { t, reducedMotion, shortcuts } = usePrefs();
  const host = useRef<HTMLDivElement>(null);
  const office = useRef<OfficeHandle | undefined>(undefined);
  const [failed, setFailed] = useState<"webgl" | "chunk">();
  const agents = useHqState((s) => s.connections[projectId]?.state?.agents);
  const tokens = useThemeTokens(TOKENS);
  // Only what the office draws decides when the team changed (not every status change).
  const teamKey = Object.values(agents ?? {})
    .filter((a) => a.status !== "stopped")
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || (a.id < b.id ? -1 : 1))
    .map((a) => `${a.id}\u0000${a.role}\u0000${a.name}`)
    .join("\u0001");
  // In hiring order, so desks fill in the order agents joined.
  const team = useMemo<OfficeAgent[]>(
    () =>
      teamKey === ""
        ? []
        : teamKey.split("\u0001").map((line) => {
            const [id = "", role = "lead", name = ""] = line.split("\u0000");
            return { id, role: role as OfficeAgent["role"], name };
          }),
    [teamKey],
  );
  // The latest values: used for the first draw, and again once it is ready (they may change while the
  // renderer loads).
  const latest = useRef({ team, reducedMotion, background: tokens["--bg"] });
  latest.current = { team, reducedMotion, background: tokens["--bg"] };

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
          team: latest.current.team,
          background: latest.current.background,
          reducedMotion: latest.current.reducedMotion,
          createWorker: () => new PathWorker(),
        }).catch((error: unknown) => {
          // Loaded, but it cannot draw here: no WebGL (or it was refused).
          throw Object.assign(new Error("webgl"), { cause: error, kind: "webgl" });
        }),
      )
      .then((handle) => {
        if (gone) {
          handle.destroy();
          return;
        }
        office.current = handle;
        // Whatever changed while it loaded.
        handle.setTeam(latest.current.team);
        handle.setReducedMotion(latest.current.reducedMotion);
        handle.setBackground(latest.current.background);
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
      .catch((error: unknown) => {
        if (gone) return;
        const webgl = (error as { kind?: unknown }).kind === "webgl";
        setFailed(webgl || !isChunkError(error) ? "webgl" : "chunk");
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

  if (failed === "chunk") {
    return (
      <ChunkFailed
        reload={() => {
          window.location.reload();
        }}
      />
    );
  }
  if (failed === "webgl") {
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
        aria-label={
          team.length === 1 ? t("office.label.one") : t("office.label", { n: String(team.length) })
        }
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
      <p className="flex items-center gap-2 text-xs text-text-muted">
        {t(shortcuts ? "office.hint" : "office.hint.noKeys")}
        {shortcuts ? <Kbd keys={t("key.tab")} /> : null}
      </p>
    </div>
  );
};
