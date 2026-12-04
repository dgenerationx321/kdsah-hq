import { useEffect, useMemo, useRef, useState } from "react";
import type { OfficeAgent, OfficeHandle } from "@kdsah-hq/office/render";
import { cuesBetween, sceneOf, type LifeInput } from "@kdsah-hq/office/life";
import PathWorker from "@kdsah-hq/office/path-worker?worker";
import { openAgent } from "../app/controls.js";
import { useNow } from "../app/format.js";
import { usePrefs } from "../app/prefs.js";
import { Link, projectPath } from "../app/router.js";
import { useThemeTokens } from "../app/theme-tokens.js";
import { Kbd } from "../components/Kbd.js";
import { DataPanel } from "../components/Panel.js";
import { useHqState } from "../data/react.js";
import { ChunkFailed } from "../shell/ChunkFailed.js";
import { budgets } from "./cost/model.js";

const TOKENS = ["--bg"] as const;

/** More events than this between two scenes is a catch-up (a reconnect), not live work. */
const CATCH_UP_EVENTS = 40;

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
  const state = useHqState((s) => s.connections[projectId]?.state);
  const agents = state?.agents;
  const now = useNow();
  // What the director reads (ADR 0060): the project's state, and whether spend is near a budget.
  const budgetHot =
    state === undefined
      ? false
      : (() => {
          const b = budgets(state, now);
          return [b.daily, b.project].some((x) => x !== undefined && x.level !== "ok");
        })();
  // Built from just the slices it reads, so messages, costs and the like do not replay the scene.
  const tasks = state?.tasks;
  const pullRequests = state?.pullRequests;
  const gateRuns = state?.gateRuns;
  const actions = state?.actions;
  const milestones = state?.milestones;
  const spec = state?.spec.current;
  const life = useMemo<LifeInput | undefined>(
    () =>
      agents === undefined ||
      tasks === undefined ||
      pullRequests === undefined ||
      gateRuns === undefined ||
      actions === undefined ||
      milestones === undefined
        ? undefined
        : { agents, tasks, pullRequests, gateRuns, actions, milestones, spec, budgetHot },
    [agents, tasks, pullRequests, gateRuns, actions, milestones, spec, budgetHot],
  );
  // A fresh snapshot (a resync) or a long catch-up after a reconnect shows the office as it is: its
  // moments are history, not news (ADR 0060 §1).
  const status = useHqState((s) => s.connections[projectId]?.status);
  const lastEventId = useHqState((s) => s.connections[projectId]?.lastEventId ?? 0);
  const playedAt = useRef(0);
  const sawLoading = useRef(false);
  if (status === "loading") sawLoading.current = true;
  /** The input last played, for the cues (undefined until the office is ready: no replayed moments). */
  const played = useRef<LifeInput | undefined>(undefined);
  const lastEventIdRef = useRef(lastEventId);
  lastEventIdRef.current = lastEventId;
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
  const latest = useRef({ team, reducedMotion, background: tokens["--bg"], life });
  latest.current = { team, reducedMotion, background: tokens["--bg"], life };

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
          // A click on an agent opens the same drawer as the Team screen (§1.15).
          onSelect: (agentId) => {
            openAgent(projectId, agentId);
          },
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
        const first = latest.current.life;
        if (first !== undefined) handle.apply(sceneOf(first), []);
        played.current = first;
        playedAt.current = lastEventIdRef.current;
        sawLoading.current = false;
        el.dataset.ready = "true";
        // The frame rate as the page sees it, for the performance budget checks (§1.16).
        timer = setInterval(() => {
          const s = handle.stats();
          el.dataset.fps = String(Math.round(s.fps));
          el.dataset.maxFps = String(s.maxFps);
          el.dataset.running = String(s.running);
          el.dataset.agents = String(s.agents);
          el.dataset.scene = JSON.stringify(s.scene);
          el.dataset.points = JSON.stringify(s.points);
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
      played.current = undefined;
    };
  }, [projectId]);

  useEffect(() => {
    office.current?.setTeam(team);
  }, [team]);
  // After the team (same commit, declared after it): the scene and what changed since the last one.
  useEffect(() => {
    const handle = office.current;
    if (handle === undefined || life === undefined) return;
    // More than a burst of events since the last scene, or a new snapshot: no cues this time.
    const catchUp = sawLoading.current || lastEventId - playedAt.current > CATCH_UP_EVENTS;
    handle.apply(sceneOf(life), catchUp ? [] : cuesBetween(played.current, life));
    played.current = life;
    playedAt.current = lastEventId;
    sawLoading.current = false;
  }, [life]);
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
