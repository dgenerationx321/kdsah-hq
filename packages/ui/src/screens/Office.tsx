import { useEffect, useMemo, useRef, useState } from "react";
import type { OfficeAgent, OfficeHandle } from "@kdsah-hq/office/render";
import type { RoomKind } from "@kdsah-hq/office";
import type { AgentStatus } from "@kdsah-hq/shared";
import {
  achievementsOf,
  cuesBetween,
  nightShade,
  sceneOf,
  type Achievement,
  type LifeInput,
} from "@kdsah-hq/office/life";
import PathWorker from "@kdsah-hq/office/path-worker?worker";
import { openAgent, useUi } from "../app/controls.js";
import { useNow } from "../app/format.js";
import { usePrefs } from "../app/prefs.js";
import { Link, navigate, projectPath, type Screen } from "../app/router.js";
import type { MessageKey } from "../i18n/en.js";
import { useThemeTokens } from "../app/theme-tokens.js";
import { useUnseenAgents } from "../components/attention.js";
import { Button } from "../components/Button.js";
import { Kbd } from "../components/Kbd.js";
import { DataPanel } from "../components/Panel.js";
import { useHqState } from "../data/react.js";
import { officeStatusOf } from "../shell/agent-status.js";
import { ChunkFailed } from "../shell/ChunkFailed.js";
import { budgets } from "./cost/model.js";
import { Home } from "./Home.js";
import { ACHIEVEMENT, reactToCues } from "./office/cues.js";
import { Marks, useMarks } from "./office/marks.js";
import { BottomCards } from "./office/BottomCards.js";
import { SidePanel } from "./office/SidePanel.js";
import { unlockSound } from "./office/sound.js";

const TOKENS = ["--bg", "--font-ui"] as const;

/** Where a room's label leads (R3b): the screen about what happens in that room. */
const ROOM_SCREEN: Readonly<Record<RoomKind, Screen>> = {
  warRoom: "plan",
  qaLab: "prs",
  securityRoom: "prs",
  reviewDesk: "prs",
  corridor: "prs",
  devFloor: "team",
  userDesk: "inbox",
  chaiLounge: "team",
};
const ROOM_LABEL: Readonly<Record<Exclude<RoomKind, "corridor">, MessageKey>> = {
  warRoom: "office.room.warRoom",
  qaLab: "office.room.qaLab",
  securityRoom: "office.room.securityRoom",
  reviewDesk: "office.room.reviewDesk",
  devFloor: "office.room.devFloor",
  userDesk: "office.room.userDesk",
  chaiLounge: "office.room.chaiLounge",
};

/** More events than this between two scenes is a catch-up (a reconnect), not live work. */
const CATCH_UP_EVENTS = 40;

/** A lazy chunk that could not be fetched (HQ was updated while the tab stayed open). */
const isChunkError = (error: unknown): boolean =>
  error instanceof TypeError && /dynamically imported module|import/iu.test(error.message);

/**
 * The living office, a project's main screen (§1.15; ADR 0059-0061): the office package draws it in its
 * own chunk while the dashboard shows (§1.16); the HUD floats over the canvas; the director's scene and
 * cues drive it; labels name agents and say when paused ones are back. Screen readers get the team as a
 * list and the moments as announcements. The shell keys this screen by project.
 */
export const Office = ({ projectId }: { projectId: string }) => {
  const { t, reducedMotion, shortcuts, sounds } = usePrefs();
  const [ready, setReady] = useState(false);
  const [pointed, setPointed] = useState<string | undefined>(undefined);
  const [hover, setHover] = useState<string>();
  const [news, setNews] = useState({ text: "", n: 0 });
  const selected = useUi((s) => s.selected[projectId]);
  const host = useRef<HTMLDivElement>(null);
  const office = useRef<OfficeHandle | undefined>(undefined);
  const said = useRef(new Set<Achievement>());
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
            const [id = "", role = "lead", agentName = ""] = line.split("\u0000");
            return { id, role: role as OfficeAgent["role"], name: agentName };
          }),
    [teamKey],
  );
  // The rooms' labels in the user's language, and each agent's status for its name tag (R3b).
  const roomLabels = useMemo(
    () =>
      Object.fromEntries(
        (Object.keys(ROOM_LABEL) as (keyof typeof ROOM_LABEL)[]).map((k) => [k, t(ROOM_LABEL[k])]),
      ) as Partial<Record<RoomKind, string>>,
    [t],
  );
  // Agents waiting on something the user has not seen in the Inbox wave until it is seen (R4).
  const unseen = useUnseenAgents(projectId, state?.actions);
  const statusKey = Object.values(agents ?? {})
    .map((a) => `${a.id}:${officeStatusOf(a)}`)
    .sort()
    .join(" ");
  const statuses = useMemo<Record<string, AgentStatus>>(
    () =>
      Object.fromEntries(
        statusKey === ""
          ? []
          : statusKey.split(" ").map((pair) => {
              const i = pair.lastIndexOf(":");
              return [pair.slice(0, i), pair.slice(i + 1) as AgentStatus];
            }),
      ),
    [statusKey],
  );
  // The latest values: used for the first draw, and again once it is ready (they may change while the
  // renderer loads).
  const latest = useRef({
    team,
    reducedMotion,
    background: tokens["--bg"],
    life,
    selected,
    sounds,
    roomLabels,
    statuses,
    unseen,
  });
  latest.current = {
    team,
    reducedMotion,
    background: tokens["--bg"],
    life,
    selected,
    sounds,
    roomLabels,
    statuses,
    unseen,
  };
  const earned = useMemo(() => (life === undefined ? [] : achievementsOf(life)), [life]);
  const marks = useMarks(office, ready, hover, selected, agents, state?.tasks);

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
          onHover: setHover,
          fontFamily: tokens["--font-ui"],
          roomLabels: latest.current.roomLabels,
          // A room's label opens the screen about it (the war room the plan, the gates the PRs...).
          onRoom: (kind) => {
            navigate(projectPath(projectId, ROOM_SCREEN[kind]));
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
        handle.select(latest.current.selected);
        handle.setStatuses(latest.current.statuses);
        handle.setWaving(latest.current.unseen === "" ? [] : latest.current.unseen.split(" "));
        handle.setRoomLabels(latest.current.roomLabels);
        const at = new Date();
        handle.setShade(nightShade(at.getHours(), at.getMinutes()));
        const first = latest.current.life;
        if (first !== undefined) handle.apply(sceneOf(first), []);
        played.current = first;
        playedAt.current = lastEventIdRef.current;
        sawLoading.current = false;
        // Focus that was in the dashboard shown while loading moves to the office.
        const focusWasInside = document.activeElement?.closest("[data-office-loading]") != null;
        setReady(true);
        el.dataset.ready = "true";
        if (focusWasInside) el.focus();
        // The frame rate and scene as the page sees them, for the budget checks (§1.16).
        timer = setInterval(() => {
          const s = handle.stats();
          el.dataset.fps = String(Math.round(s.fps));
          el.dataset.maxFps = String(s.maxFps);
          el.dataset.running = String(s.running);
          el.dataset.agents = String(s.agents);
          el.dataset.scene = JSON.stringify(s.scene);
          el.dataset.shade = String(s.shade);
          el.dataset.selected = s.selected ?? "";
          el.dataset.points = JSON.stringify(s.points);
          el.dataset.frames = JSON.stringify(s.frames);
          el.dataset.rooms = JSON.stringify(s.rooms);
          el.dataset.zoom = String(s.zoom);
          el.dataset.resolution = String(s.resolution);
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
    const scene = sceneOf(life);
    const cues = catchUp ? [] : cuesBetween(played.current, life);
    handle.apply(scene, cues);
    const words = reactToCues({
      cues,
      scene,
      before: played.current === undefined ? undefined : sceneOf(played.current),
      catchUp,
      sounds: latest.current.sounds,
      said: said.current,
      t,
    });
    // A new key each time, so the same sentence twice is said twice.
    if (words !== "") setNews((n) => ({ text: words, n: n.n + 1 }));
    played.current = life;
    playedAt.current = lastEventId;
    sawLoading.current = false;
  }, [life]);
  useEffect(() => {
    office.current?.setReducedMotion(reducedMotion);
  }, [reducedMotion]);
  useEffect(() => {
    office.current?.setStatuses(statuses);
  }, [statuses]);
  useEffect(() => {
    office.current?.setWaving(unseen === "" ? [] : unseen.split(" "));
  }, [unseen]);
  useEffect(() => {
    office.current?.setRoomLabels(roomLabels);
  }, [roomLabels]);
  // The ring: the agent a panel row points at, else the selected one.
  useEffect(() => {
    office.current?.select(pointed ?? selected);
  }, [pointed, selected]);
  useEffect(() => {
    office.current?.setBackground(tokens["--bg"]);
  }, [tokens]);
  // Day and night from the local time, checked each minute (switched at once, never faded).
  useEffect(() => {
    office.current?.setShade(nightShade(now.getHours(), now.getMinutes()));
  }, [now]);
  // Audio starts only after the user does something on the page (browsers' rule).
  useEffect(() => {
    if (!sounds) return;
    const unlock = (): void => {
      unlockSound();
    };
    window.addEventListener("pointerdown", unlock, { once: true });
    window.addEventListener("keydown", unlock, { once: true });
    return () => {
      window.removeEventListener("pointerdown", unlock);
      window.removeEventListener("keydown", unlock);
    };
  }, [sounds]);

  if (failed === "chunk") {
    return (
      <div className="flex flex-col gap-4">
        <ChunkFailed
          reload={() => {
            window.location.reload();
          }}
        />
      </div>
    );
  }
  if (failed === "webgl") {
    return (
      <div className="flex flex-col gap-4">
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
      </div>
    );
  }

  return (
    // The office and, beside it on wide windows (below it on narrow ones), the right panel (R5).
    <div className="flex flex-col gap-4 xl:flex-row xl:items-start">
      <div className="relative flex min-w-0 flex-1 flex-col gap-2">
        {ready ? null : (
          // The dashboard paints first while the office loads (§1.16).
          <div data-testid="office-loading" data-office-loading className="flex flex-col gap-4">
            <p className="text-xs text-text-muted" role="status">
              {t("office.loading")}
            </p>
            <Home projectId={projectId} />
          </div>
        )}
        <div
          ref={host}
          // The office canvas takes Space and Tab like the page body (ADR 0050).
          data-office-canvas
          data-testid="office"
          tabIndex={0}
          // With the office focused: + and - zoom, 0 shows the whole office, the arrows move the view.
          onKeyDown={(e) => {
            const handle = office.current;
            if (
              handle === undefined ||
              e.target !== e.currentTarget ||
              e.ctrlKey ||
              e.metaKey ||
              e.altKey
            )
              return;
            const step = 48;
            const moves: Record<string, [number, number]> = {
              ArrowLeft: [step, 0],
              ArrowRight: [-step, 0],
              ArrowUp: [0, step],
              ArrowDown: [0, -step],
            };
            const move = moves[e.key];
            if (e.key === "+" || e.key === "=") handle.zoomBy(1.25);
            else if (e.key === "-") handle.zoomBy(1 / 1.25);
            else if (e.key === "0") handle.resetView();
            else if (move !== undefined) handle.panBy(move[0], move[1]);
            else return;
            e.preventDefault();
          }}
          role="group"
          aria-label={
            team.length === 1
              ? t("office.label.one")
              : t("office.label", { n: String(team.length) })
          }
          className={[
            "h-[max(28rem,calc(100vh-15rem))] w-full overflow-hidden border-2 border-border bg-bg focus-visible:outline-2 focus-visible:outline-focus-ring",
            // Laid out at full size (so it has room to draw into) but out of the flow and out of sight
            // until it is ready.
            ready ? "relative" : "pointer-events-none invisible absolute inset-x-0 top-0",
          ].join(" ")}
        >
          <Marks marks={marks} />
          {ready ? (
            // Zoom and the whole office (R3b); the wheel and a drag do the same on the canvas.
            <div
              className="absolute bottom-2 right-2 z-10 flex gap-1"
              role="group"
              aria-label={t("office.view")}
            >
              <Button
                size="sm"
                aria-label={t("office.zoomOut")}
                onClick={() => office.current?.zoomBy(1 / 1.25)}
              >
                −
              </Button>
              <Button size="sm" onClick={() => office.current?.resetView()}>
                {t("office.zoomFit")}
              </Button>
              <Button
                size="sm"
                aria-label={t("office.zoomIn")}
                onClick={() => office.current?.zoomBy(1.25)}
              >
                +
              </Button>
            </div>
          ) : null}
          <ul className="sr-only">
            {team.map((a) => (
              <li key={a.id}>
                {a.name} <span lang="en">({a.role})</span>
              </li>
            ))}
          </ul>
        </div>
        {ready ? (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="flex items-center gap-2 text-xs text-text-muted">
              {t(shortcuts ? "office.hint" : "office.hint.noKeys")}
              {shortcuts ? <Kbd keys={t("key.tab")} /> : null}
            </p>
            {earned.length === 0 ? null : (
              <ul
                className="flex flex-wrap gap-2"
                aria-label={t("office.achievements")}
                data-testid="achievements"
              >
                {earned.map((a) => (
                  <li key={a} className="border-2 border-accent px-2 py-0.5 text-xs">
                    {t(ACHIEVEMENT[a])}
                  </li>
                ))}
              </ul>
            )}
          </div>
        ) : null}
        {ready && state !== undefined ? <BottomCards projectId={projectId} state={state} /> : null}
        <p className="sr-only" role="status" aria-live="polite">
          <span key={news.n}>{news.text}</span>
        </p>
      </div>
      {state === undefined ? null : (
        <SidePanel
          projectId={projectId}
          state={state}
          // A row pointed at marks its agent in the office; leaving it marks the selected one again.
          onPoint={setPointed}
        />
      )}
    </div>
  );
};
