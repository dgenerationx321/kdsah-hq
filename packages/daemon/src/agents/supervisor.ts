import { randomBytes } from "node:crypto";
import { passStaleQuestions } from "../actions/lead-questions.js";
import { AUTOPILOT_OFF, createAutoMerger, MERGE_REFUSED } from "./auto-merge.js";
import { basename, dirname, extname, join } from "node:path";
import {
  eventsForChecks,
  eventsForGates,
  planGates,
  planRecovery,
  reconcilePrs,
  requiredGates,
  ACTIVE_TASK_STATES,
  budgetDecisions,
  MAX_MODEL_ID,
  overBudget,
  ratesFor,
  resumePrompt,
  rateLimitPauses,
  rateLimitResumes,
  scanWatchdog,
  sumByModel,
  usdOf,
  sleptBetween,
  type GateDispatch,
  type ReviewGate,
  type WatchdogDecision,
  milestoneFinished,
} from "@kdsah-hq/core";
import {
  HqError,
  isHqError,
  WAKE_NUDGE,
  type ActionRow,
  type AgentView,
  type Agent,
  type AgentRow,
  type AgentId,
  type AgentStateReason,
  type AgentAdapter,
  type GateKind,
  type GateRunner,
  type GitProvider,
  type HqEvent,
  type SandboxAdapter,
  type IdGen,
  type Logger,
  type PullRequest,
  type PrDiff,
  type RoleId,
  type SessionHost,
  type TaskRow,
} from "@kdsah-hq/shared";
import { loadRole, V1_ROLES } from "@kdsah-hq/skills";
import type { HqHome } from "../home.js";
import type { ProjectRegistry } from "../projects/registry.js";
import type { SkillContext } from "../skills/context.js";
import { createPriceTable } from "../cost/prices.js";
import { allowedTranscript } from "../cost/transcripts.js";
import { lastTerminalLines } from "./terminal-text.js";
import { budgetStatus } from "../cost/status.js";
import type { ProjectRuntime } from "../projects/runtime.js";
import type { TerminalMirrors } from "../terminals/mirrors.js";
import { provisionWorkspace } from "../workspace/plain.js";
import { defaultMachineMax, scheduleProject } from "./scheduling.js";
import { validateSessionEnv } from "./session-env.js";
import { leadStartPrompt, milestoneReadyEvents } from "../actions/milestone.js";
import { hiringStep, SANDBOX_NEEDED } from "./hiring.js";
import { machineRunning } from "./scheduling.js";
import { mintAgentToken } from "./tokens.js";
import { toAgentView } from "./view.js";
import { newOpaqueId } from "../crypto.js";

/** How many PR diffs stay cached (each at most about 1 MB of patches, ADR 0051). */
const DIFF_CACHE_SIZE = 16;

/** What a project's agents run on: injected (fakes in tests, real CLIs and providers in Phase 1). */
export interface AgentRuntime {
  /** The adapter for an agent's CLI (`agent.cli`): each agent of a project may use another one. */
  adapterFor(agent: Agent): AgentAdapter;
  sessionHost: SessionHost;
  provider: GitProvider;
  /** URL or path agents clone from. */
  remote: string;
  gateRunner: GateRunner;
  /** Gates a PR must pass after the checks; none in Phase 0 (OQ-2). */
  requiredGates?: readonly GateKind[];
  /** Extra environment for agent sessions (never secrets; agents get an allowlisted env otherwise). */
  sessionEnv?: Record<string, string>;
  /**
   * Where an agent runs (`agent.sandboxMode`: the Lite proxy and credential helper, or sbx);
   * absent or undefined: a plain process (tests).
   */
  sandboxFor?(agent: Agent): SandboxAdapter | undefined;
  /** An agent's billing (ADR 0032 §3): `api` on an API-key account; absent: subscription. */
  billingOf?(agent: Agent): "api" | "subscription";
}

export interface AgentWiring {
  /** The runtime for a project, or undefined when its agents are not run by this daemon. */
  forProject(
    projectId: string,
    tokens: { tokenFor(agentId: string): string },
  ): AgentRuntime | undefined;
  /** How often PRs are reconciled with the provider (default 2 s). */
  pollMs?: number;
  /** Stops the wiring's own background work (timers); called when the supervisor stops. */
  close?(): void | Promise<void>;
  /** How many agents this machine runs at once (default: the §1.17 suggestion from CPUs and RAM). */
  machineMax?: number;
  /** How often the scheduler ticks (default 5 s, §2.5); local, so independent of the PR poll. */
  scheduleMs?: number;
  /** How often the watchdog runs (default 60 s, §2.5). */
  watchdogMs?: number;
  /** How often the clock is checked for sleep (default 15 s, ADR 0031). */
  clockMs?: number;
  /** How long an assigned agent may sit idle before HQ reaches it again (ADR 0047; default 30 s). */
  assignedRetryMs?: number;
  /** How long a new session may stay `provisioning` before HQ checks what holds it (ADR 0075; default 20 s). */
  startCheckMs?: number;
  /** How long a live idle lead's message may stay unread before HQ nudges it (ADR 0073; default 30 s). */
  leadMailRetryMs?: number;
  /** Each role's idle window in minutes (default: the role file's `watchdog.idle_minutes`; tests). */
  watchdogMinutes?: (role: string) => number;
  /** Where agent CLIs write transcripts (default: theirs for this user, ADR 0032; tests). */
  transcriptRoots?: readonly string[];
}

export interface AgentSupervisor {
  isWired(projectId: string): boolean;
  /**
   * Why the project is waiting (its last recovery error, e.g. no git token), while recovery keeps
   * failing; undefined once it runs (ADR 0070).
   */
  recoveryError(projectId: string): string | undefined;
  /** How many agents this machine runs at once (team proposals are checked against it, §1.9). */
  readonly machineMax: number;
  /** Starts (or restarts) an agent's session with a fresh token and an optional resume prompt. */
  startAgent(projectId: string, agentId: string, prompt?: string): Promise<void>;
  /**
   * Wakes an idle agent that has new messages with the one fixed nudge (§1.6); a busy agent gets
   * them through its Stop hook instead. Never throws; a failure is logged.
   */
  wake(projectId: string, agentId: string): void;
  /**
   * Makes sure the project's lead acts on a decision it was sent (ADR 0039): a live idle lead gets the
   * nudge; a lead whose session is gone is started with the prompt that fits where the project stands.
   * Runs in the project's queue; never throws (a failure is logged).
   */
  reachLead(projectId: string): Promise<void>;
  /** One pass: PRs from the provider, then checks and gates for tasks that are due. */
  reconcile(projectId: string): Promise<void>;
  /**
   * Daemon start (§2.5): reconcile, then restart or return work as the recovery plan says. If it
   * fails (e.g. the provider is briefly unavailable) the project stays pending and every poll retries
   * recovery instead of a plain reconcile, until it succeeds.
   */
  recover(projectId: string): Promise<void>;
  /** The user's merge decision (§1.9), atomic with respect to polls and other decisions. */
  resolveMerge(
    projectId: string,
    actionId: string,
    decision: "approve" | "deny",
    /** The head the user's passkey confirmed (ADR 0011); a different checked head is refused. */
    expectedHead?: string,
  ): Promise<ActionRow>;
  /**
   * The PR's diff at the head a merge approval binds to (`pullRequests[n].headSha`, ADR 0051), through
   * the user's rate reserve. Cached per head (a commit never changes).
   */
  prDiff(projectId: string, prNumber: number): Promise<PrDiff>;
  startPolling(): void;
  /** Stops polling and waits for work already running, so nothing writes after shutdown. */
  stop(): Promise<void>;
  /**
   * Passkey reset (ADR 0011): in each wired project's queue, ends every agent session, marks the
   * agent offline and replaces its token hash, so no old token works any more.
   */
  stopAll(): Promise<{ allStopped: boolean }>;
  /**
   * Emergency stop (§1.12, ADR 0031): records `emergency.stop`, pauses the project (or every wired
   * project when `projectId` is absent) and stops all its agents at once.
   */
  emergencyStop(projectId?: string): Promise<{ stopped: string[]; failed: string[] }>;
  /**
   * The user's pause (§1.4 "a paused project stops its sandboxes and frees RAM", §2.3, ADR 0073): the
   * project is paused first, synchronously, so nothing is scheduled; then every agent is revoked and its
   * session and sandbox ended, reason `project`, so resume brings back whoever has work. Throws when an
   * agent could not be stopped (the project stays paused; see the daemon log).
   */
  pause(projectId: string): Promise<void>;
  /**
   * After a resume (ADR 0073): the recovery pass runs at once, in the project's queue, so agents stopped
   * by the pause come back with their work now, without a watchdog strike. Never throws; a failure is
   * logged and retried by the poll, as at daemon start.
   */
  resumed(projectId: string): void;
  /** A Notification or Stop hook that may report a rate limit (ADR 0033). */
  detectRateLimit(
    projectId: string,
    agentId: string,
    hook: "Notification" | "Stop",
    payload: unknown,
  ): void;
  /**
   * The user stops one agent (§2.3, OQ-30, ADR 0044): it leaves the team for good, its assigned or
   * in-progress tasks go back to todo with their branches kept, and the lead is told. The lead itself is
   * refused (pause the project instead). Stopping a stopped agent returns it unchanged.
   */
  stopAgent(projectId: string, agentId: string): Promise<AgentView>;
  /** Reverts a done task: a revert PR is opened and the task goes back to todo (§1.12, ADR 0033). */
  revertTask(projectId: string, taskId: string): Promise<{ revertPrNumber: number }>;
  /** Records an agent's new usage from the transcript its Stop hook names (§1.14, ADR 0032). */
  recordUsage(projectId: string, agentId: string, transcriptPath: string, sessionId?: string): void;
  /**
   * Whether any agent session is alive, asked of the session hosts themselves. A project whose
   * host cannot answer counts as alive: the answer guards passkey registration, so it fails safe.
   */
  agentsAlive(): Promise<boolean>;
  /** The session host of a wired project (terminal streams, snapshot), or undefined. */
  sessionHostFor(projectId: string): SessionHost | undefined;
  /** The project's git provider, as its agents' wiring has it (`open_pr`, ADR 0066). */
  providerFor(projectId: string): GitProvider | undefined;
}

const opaqueIds: IdGen = { next: () => `hq_${randomBytes(9).toString("base64url")}` };

/**
 * Runs agents and the PR flow for every wired project. Each project's work is queued, so a poll, a
 * merge decision and recovery never interleave between reading state and appending events.
 */
export const createAgentSupervisor = (deps: {
  home: HqHome;
  registry: ProjectRegistry;
  wiring: AgentWiring;
  logger: Logger;
  /**
   * Agents start only once a passkey exists (ADR 0011): otherwise an agent could register its own
   * and approve its own work. Absent: no such check (tests of the supervisor alone).
   */
  canStartAgents?: () => boolean;
  /** Terminal mirrors fed from every session this supervisor starts (ADR 0012). */
  mirrors?: TerminalMirrors;
  /** Skill delivery (§1.10.1); absent: workspaces get the role file only (tests of other parts). */
  skills?: SkillContext;
  /** Connected AI accounts by CLI, for hiring (ADR 0037); absent: hires get no account. */
  aiAccounts?: () => readonly { id: string; cli: "claude-code" | "codex" }[];
}): AgentSupervisor => {
  const { home, registry, wiring, logger } = deps;
  const priceTable = createPriceTable(home.root, logger);
  const tokens = new Map<string, string>();
  const runtimes = new Map<string, AgentRuntime>();
  const queues = new Map<string, Promise<unknown>>();
  let poller: NodeJS.Timeout | undefined;
  let scheduler: NodeJS.Timeout | undefined;
  let watchdogTimer: NodeJS.Timeout | undefined;
  let clockTimer: NodeJS.Timeout | undefined;
  /** When the machine last woke (or HQ started): the watchdog never counts idleness before it. */
  let awakeSince = Date.now();
  let lastClock = Date.now();
  /**
   * Sleep (§1.12): a wall-clock gap well past the check interval means the machine slept; idleness then
   * restarts from the wake and every project runs its recovery pass. Called by the clock timer and before
   * each watchdog pass, so neither can act on a sleep it has not seen.
   */
  const checkClock = (): void => {
    const now = Date.now();
    const slept = sleptBetween(lastClock, now, wiring.clockMs ?? 15_000);
    const gapMs = now - lastClock;
    lastClock = now;
    if (!slept || stopping) return;
    awakeSince = now;
    logger.info({ gapMs }, "woke from sleep; checking every project");
    for (const projectId of wiredProjects()) {
      void queued(projectId, () => runRecovery(projectId)).catch((error: unknown) => {
        logger.warn({ err: error, projectId }, "recovery after sleep failed; will retry");
      });
    }
  };
  /**
   * Timer jobs already waiting in a project's queue, by kind ("poll", "tick"): a timer never queues a
   * second one of the same kind, so a slow git host cannot grow the queue or bury the scheduler behind
   * a run of reconciles.
   */
  const timerJobs = new Set<string>();
  /** Checks runs in flight, by project, task and PR head (ADR 0029). */
  const checking = new Set<string>();
  /** When each gate request was last brought to its agent (ADR 0030). */
  const gateReached = new Map<string, number>();
  /** Gates whose lack of an available agent the lead was told about, per project, task and gate. */
  const gateUnavailableTold = new Set<string>();
  /** The live checks run per project and task (a newer head aborts it). */
  const checksRuns = new Map<string, { controller: AbortController; done: Promise<unknown> }>();
  /** HQ-side checks failures per task head: attempts and when to try again. */
  const checksRetry = new Map<string, { attempts: number; nextAt: number }>();
  const onceQueued = (
    projectId: string,
    kind: "poll" | "tick" | "watchdog",
    job: () => Promise<void>,
  ): Promise<void> | undefined => {
    const id = `${kind}:${projectId}`;
    if (timerJobs.has(id)) return undefined;
    timerJobs.add(id);
    return queued(projectId, job).finally(() => timerJobs.delete(id));
  };
  let stopping = false;
  /**
   * Projects whose recovery failed, with the attempt count and when the next retry is due. Retries back
   * off exponentially (poll interval doubling, at most a minute), so a lasting fault neither floods the
   * log nor appends a restart event on every poll.
   */
  const pendingRecovery = new Map<string, { attempts: number; nextAt: number; error: string }>();
  const pollMs = wiring.pollMs ?? 2_000;
  const recoveryFailed = (projectId: string, error: unknown): void => {
    const attempts = (pendingRecovery.get(projectId)?.attempts ?? 0) + 1;
    const delay = Math.min(pollMs * 2 ** (attempts - 1), 60_000);
    // Only HQ's own plain messages are shown to the user; anything else is named, not quoted.
    const message = isHqError(error) ? error.message : "HQ could not reach the git host";
    pendingRecovery.set(projectId, { attempts, nextAt: Date.now() + delay, error: message });
  };
  const runRecovery = async (projectId: string): Promise<void> => {
    try {
      await recoverNow(projectId);
    } catch (error) {
      recoveryFailed(projectId, error);
      throw error;
    }
    pendingRecovery.delete(projectId);
  };

  const key = (projectId: string, agentId: string): string => `${projectId}/${agentId}`;

  /**
   * The project's runtime, built once it can be. An unwired project is asked again each time, so a
   * remote or account fixed later is picked up without a restart.
   */
  const lookup = (projectId: string): AgentRuntime | undefined => {
    const known = runtimes.get(projectId);
    if (known !== undefined) return known;
    const runtime = wiring.forProject(projectId, {
      tokenFor: (agentId) => {
        const token = tokens.get(key(projectId, agentId));
        if (token === undefined) throw new HqError("INTERNAL", `Agent ${agentId} has no token yet`);
        return token;
      },
    });
    if (runtime !== undefined) runtimes.set(projectId, runtime);
    return runtime;
  };

  /** PR diffs by project, PR and head (ADR 0051): a head never changes, so neither does its diff. */
  // The promise is cached, so two requests at once make one provider call; a failure is not kept.
  const diffCache = new Map<string, Promise<PrDiff>>();

  const runtimeFor = (projectId: string): AgentRuntime => {
    const runtime = lookup(projectId);
    if (runtime === undefined) {
      throw new HqError("NOT_FOUND", `Agents of project ${projectId} are not run by this daemon`);
    }
    if (runtime.sessionEnv !== undefined) validateSessionEnv(runtime.sessionEnv);
    return runtime;
  };

  const queued = <T>(projectId: string, work: () => Promise<T>): Promise<T> => {
    const next = (queues.get(projectId) ?? Promise.resolve()).then(() => {
      if (stopping) throw new HqError("CONFLICT", "The daemon is shutting down");
      return work();
    });
    queues.set(
      projectId,
      next.catch(() => undefined),
    );
    return next;
  };

  const append = (project: ProjectRuntime, events: HqEvent[]): void => {
    if (events.length > 0) project.store.appendMany(events, { actor: "hq" });
  };

  /** Marks an agent offline under a fresh hash nobody holds, so its token stops working (§1.6). */
  const revoke = (
    project: ProjectRuntime,
    projectId: string,
    agentId: string,
    reason: AgentStateReason = "user",
  ): void => {
    tokens.delete(key(projectId, agentId));
    project.store.append(
      {
        type: "agent.state",
        agentId: agentId as never,
        status: "offline",
        reason,
        tokenHash: mintAgentToken().tokenHash,
      },
      { actor: "hq" },
    );
  };

  const startAgentNow = async (
    projectId: string,
    agentId: string,
    prompt?: string,
  ): Promise<void> => {
    if (deps.canStartAgents?.() === false) {
      throw new HqError("APPROVAL_REQUIRED", "Agents start only after you add a passkey", {
        fix: "Open HQ in your browser and add a passkey (Windows Hello, Touch ID or a security key).",
      });
    }
    if (registry.get(projectId).status !== "active") {
      throw new HqError("CONFLICT", "The project is paused; resume it before starting agents");
    }
    const project = registry.runtime(projectId);
    const runtime = runtimeFor(projectId);
    if (project.engine.state("agents")[agentId] === undefined) {
      throw new HqError("NOT_FOUND", `No agent ${agentId} in project ${projectId}`);
    }
    // A new token on every start (§1.6): the previous session's token stops working at once.
    const { token, tokenHash } = mintAgentToken();
    tokens.set(key(projectId, agentId), token);
    project.store.append(
      {
        type: "agent.state",
        agentId: agentId as never,
        status: "provisioning",
        tokenHash,
        restarted: true,
      },
      { actor: "hq" },
    );
    const row = project.engine.state("agents")[agentId];
    if (row === undefined) throw new HqError("INTERNAL", `Agent ${agentId} vanished`);
    const agent: Agent = { ...row };
    try {
      const summary = registry.get(projectId);
      const workspace = await provisionWorkspace({
        home,
        projectId,
        agent,
        remote: runtime.remote,
        adapter: runtime.adapterFor(agent),
        repoRoot: summary.repoRoot,
        projectName: summary.name,
        logger,
        ...(deps.skills === undefined ? {} : { skills: deps.skills }),
      });
      await runtime.sessionHost.kill(agentId);
      // Again right before the session starts: a passkey reset may have run while provisioning.
      if (deps.canStartAgents?.() === false) {
        throw new HqError("APPROVAL_REQUIRED", "Agents start only after you add a passkey", {
          fix: "Open HQ in your browser and add a passkey (Windows Hello, Touch ID or a security key).",
        });
      }
      const sandbox = runtime.sandboxFor?.(agent);
      const handle = await sandbox?.create(agent, workspace);
      const env = {
        ...runtime.sessionEnv,
        ...(prompt === undefined ? {} : { HQ_RESUME_PROMPT: prompt }),
        // Last: a runtime's variables must never replace the sandbox's proxy settings.
        ...handle?.env,
      };
      const launch = runtime.adapterFor(agent).launchCommand(agent);
      if (handle?.wrap === undefined) {
        await runtime.sessionHost.start(agent, launch, workspace, env);
      } else {
        // sbx runs the agent itself: its environment goes into the sandbox, never the host command
        // line. Codex reaches Team MCP over HTTP with the agent's own token (the VM cannot start HQ's
        // stdio proxy); Claude reads it from its MCP config, so only Codex gets it (ADR 0019).
        const command = handle.wrap(
          launch,
          agent.cli === "codex" ? { ...env, HQ_AGENT_TOKEN: token } : env,
        );
        await runtime.sessionHost.start(agent, command, workspace, {});
      }
      deps.mirrors?.attach(projectId, agentId, runtime.sessionHost);
      watchOutput(projectId, agent);
      started.set(key(projectId, agentId), { at: Date.now(), prompt });
    } catch (error: unknown) {
      unwatchOutput(projectId, agentId);
      // No session: its sandbox (a Lite proxy) goes too, and the token minted for it must not stay
      // valid (it may already be on disk).
      await runtime
        .sandboxFor?.(agent)
        ?.stop(agent)
        .catch(() => undefined);
      revoke(project, projectId, agentId, "session_lost");
      throw error;
    }
    logger.info({ projectId, agentId }, "agent session started");
  };

  const machineMax = wiring.machineMax ?? defaultMachineMax();

  /** Each session's start (project/agent): when, and the prompt it was given, for a repair restart. */
  const started = new Map<string, { at: number; prompt: string | undefined }>();
  /** Repair restarts per agent (project/agent): when the last one ran and how many so far. */
  const repairs = new Map<string, { at: number; count: number }>();
  const MAX_REPAIRS = 3;

  /**
   * A session that never reported in (still `provisioning` after `startCheckMs`) because something its
   * adapter set up outside the workspace was undone since — Claude Code's folder trust, lost to another
   * Claude Code session rewriting its config, leaves the session waiting at the trust question
   * (ADR 0075). HQ restarts it, which writes the config again: at most every minute and three times per
   * agent, then it is left to the watchdog (and logged once).
   */
  const startCheckNow = async (projectId: string): Promise<void> => {
    if (registry.get(projectId).status !== "active") return;
    const project = registry.runtime(projectId);
    const runtime = runtimeFor(projectId);
    const stillHeld = (agentId: string): boolean =>
      project.engine.state("agents")[agentId]?.status === "provisioning";
    for (const agent of Object.values(project.engine.state("agents"))) {
      const k = key(projectId, agent.id);
      // A session that reported in ends the agent's repairs: a later loss gets its three tries again.
      if (agent.status !== "provisioning") {
        repairs.delete(k);
        continue;
      }
      const start = started.get(k);
      if (start === undefined || Date.now() - start.at < (wiring.startCheckMs ?? 20_000)) continue;
      // The cheap limits first: reading Claude Code's config (often megabytes) only when a repair may run.
      const done = repairs.get(k) ?? { at: 0, count: 0 };
      if (done.count > MAX_REPAIRS || Date.now() - done.at < 60_000) continue;
      const adapter = runtime.adapterFor(agent);
      const workspace = join(home.agentsDir(projectId), agent.id);
      if (adapter.startBlocked?.({ ...agent }, workspace) !== true) continue;
      if (!(await runtime.sessionHost.isAlive(agent.id))) continue; // recovery and the watchdog own it
      // Hooks are not queued: the session may have reported in during the awaits. Never kill a healthy one.
      if (!stillHeld(agent.id)) continue;
      if (done.count === MAX_REPAIRS) {
        repairs.set(k, { at: done.at, count: done.count + 1 });
        logger.warn(
          { projectId, agentId: agent.id },
          "agent still waits at Claude Code's trust question after 3 restarts: close other Claude Code windows, then restart HQ",
        );
        continue;
      }
      repairs.set(k, { at: Date.now(), count: done.count + 1 });
      logger.warn(
        { projectId, agentId: agent.id, attempt: done.count + 1 },
        "agent waits at its CLI's first-run question (its folder trust was lost); restarting it",
      );
      // One agent's failed restart (a passkey reset, a pause) must not stop the others' checks.
      await startAgentNow(projectId, agent.id, start.prompt).catch((error: unknown) => {
        logger.warn({ err: error, projectId, agentId: agent.id }, "could not restart a held agent");
      });
    }
  };

  /** When each milestone review was last asked for (project/milestone): reminders at most every 10 min. */
  const reviewAskedAt = new Map<string, number>();
  const REVIEW_REMINDER_MS = 10 * 60_000;

  /**
   * Milestone reviews (ADR 0040), in an active project: a milestone whose work is finished gets
   * `milestone.ready` and the lead is asked; while a review is due and not sent, an idle lead (or one
   * without a session) is asked again at most every 10 minutes, within the machine's free agents.
   */
  const reviewsNow = async (projectId: string): Promise<void> => {
    if (registry.get(projectId).status !== "active") return;
    const project = registry.runtime(projectId);
    const ready = milestoneReadyEvents(project);
    if (ready.length > 0) append(project, ready);
    const engine = project.engine;
    const due = Object.values(engine.state("milestoneReviews")).filter(
      (r) =>
        r.status === "ready" ||
        (r.status === "sent_back" &&
          milestoneFinished(
            {
              milestones: engine.state("milestones"),
              tasks: engine.state("tasks"),
              draftTasks: engine.state("draftTasks"),
              planChanges: engine.state("planChanges"),
              milestoneReviews: engine.state("milestoneReviews"),
            },
            r.milestoneId,
          )),
    );
    const lead = Object.values(engine.state("agents")).find(
      (a) => a.role === "lead" && a.status !== "stopped",
    );
    if (lead === undefined) return;
    const now = Date.now();
    const toAsk = due.filter(
      (r) => now - (reviewAskedAt.get(`${projectId}/${r.milestoneId}`) ?? 0) >= REVIEW_REMINDER_MS,
    );
    if (toAsk.length === 0) return;
    const runtime = runtimeFor(projectId);
    const alive = await runtime.sessionHost.isAlive(lead.id);
    if (alive && lead.status !== "idle") return; // busy: it reads its inbox at its next stop
    for (const r of toAsk) reviewAskedAt.set(`${projectId}/${r.milestoneId}`, now);
    if (ready.length === 0) {
      append(project, [
        {
          type: "message.sent",
          messageId: newOpaqueId("msg"),
          threadId: newOpaqueId("thr"),
          fromId: "hq",
          toId: "lead",
          kind: "info",
          body: `The review of milestone ${toAsk.map((r) => r.milestoneId).join(", ")} is still due: send it with submit_milestone_review.`,
        },
      ]);
    }
    if (alive) {
      runtime.sessionHost.write(lead.id, WAKE_NUDGE);
      return;
    }
    if (machineMax - machineRunning(registry, wiredProjects()) <= 0) return;
    await startAgentNow(
      projectId,
      lead.id,
      "Call check_inbox: HQ asked you for a milestone review.",
    ).catch((error: unknown) => {
      logger.warn(
        { err: error, projectId, agentId: lead.id },
        "could not start the lead for a review",
      );
    });
  };

  /** When a lead was last started for its unread messages (project): at most every 2 minutes. */
  const leadMailAt = new Map<string, number>();

  /**
   * A lead with messages it has not read and no session (its CLI exited or crashed) is started, in an
   * active project and within the machine's free agents, at most every 2 minutes (ADR 0039): a decision
   * sent to the lead is never left unread. A live lead sitting idle with them (its nudge was skipped, e.g.
   * while the project was paused) gets the one fixed nudge, on the same 2-minute limit (ADR 0073).
   */
  const leadMailNow = async (projectId: string): Promise<void> => {
    if (registry.get(projectId).status !== "active") return;
    const project = registry.runtime(projectId);
    const lead = Object.values(project.engine.state("agents")).find(
      (a) => a.role === "lead" && a.status !== "stopped",
    );
    if (lead === undefined || lead.status === "provisioning" || lead.status === "paused") return;
    const unread = Object.values(project.engine.state("messages")).filter(
      (m) => m.deliveredAt === undefined && (m.toId === "lead" || m.toId === lead.id),
    );
    if (unread.length === 0) return;
    if (Date.now() - (leadMailAt.get(projectId) ?? 0) < 2 * 60_000) return;
    const runtime = runtimeFor(projectId);
    if (await runtime.sessionHost.isAlive(lead.id)) {
      // A busy lead reads its messages at its next stop; only an idle one needs the nudge, and only once
      // the nudge sent with the message itself has had time to be read.
      const oldest = Math.min(...unread.map((m) => Date.parse(m.at)));
      if (lead.status !== "idle" || Date.now() - oldest < (wiring.leadMailRetryMs ?? 30_000))
        return;
      leadMailAt.set(projectId, Date.now());
      runtime.sessionHost.write(lead.id, WAKE_NUDGE);
      return;
    }
    if (machineMax - machineRunning(registry, wiredProjects()) <= 0) return;
    leadMailAt.set(projectId, Date.now());
    await startAgentNow(projectId, lead.id, leadStartPrompt(project));
  };

  /** When an assigned agent was last reached again (project/agent): at most every 2 minutes. */
  const assignedReachedAt = new Map<string, number>();

  /**
   * An assigned task whose agent sits idle (ADR 0047): the assignment's nudge reached a session that was
   * ending (its script or CLI exiting), or no start followed. After 30 s without a change to the task or
   * any activity of the agent, it is reached again — the nudge for a live session, a start with its task
   * for one without — at most every 2 minutes per agent (four times the wait). The start needs no free
   * machine slot: the agent already holds one for its assigned task. A start that fails gives the task back
   * to todo, as the scheduler does. A task is never left assigned to an agent that is not working on it.
   */
  const assignedIdleNow = async (projectId: string): Promise<void> => {
    if (registry.get(projectId).status !== "active") return;
    const project = registry.runtime(projectId);
    const agents = project.engine.state("agents");
    const watchdog = project.engine.state("watchdog");
    const now = Date.now();
    const wait = wiring.assignedRetryMs ?? 30_000;
    const host = runtimeFor(projectId).sessionHost;
    const stranded = new Set<string>();
    for (const task of Object.values(project.engine.state("tasks"))) {
      if (task.status !== "assigned" || task.assignee === undefined) continue;
      const agent = agents[task.assignee];
      if (agent?.status !== "idle") continue;
      const key = `${projectId}/${agent.id}`;
      stranded.add(key);
      // From the later of the assignment and the agent's own last activity (a start in progress).
      const activity = watchdog[agent.id]?.lastActivityAt;
      const since = Math.max(
        Date.parse(task.updatedAt),
        activity === undefined ? 0 : Date.parse(activity),
      );
      if (now - since < wait) continue;
      if (now - (assignedReachedAt.get(key) ?? 0) < 4 * wait) continue;
      assignedReachedAt.set(key, now);
      try {
        if (await host.isAlive(agent.id)) {
          host.write(agent.id, WAKE_NUDGE);
          continue;
        }
        await startAgentNow(
          projectId,
          agent.id,
          `You have been assigned task ${task.id}. Call get_my_task to start; your branch is ${task.branch ?? ""}.`,
        );
      } catch (error) {
        logger.warn(
          { err: error, projectId, agentId: agent.id },
          "could not start an idle assigned agent; the task goes back to the queue",
        );
        if (project.engine.state("tasks")[task.id]?.status === "assigned") {
          append(project, [
            {
              type: "task.status",
              taskId: task.id,
              from: "assigned",
              to: "todo",
              reason: "its agent could not start",
            },
          ]);
        }
      }
    }
    // Forget agents no longer stranded in this project.
    for (const key of assignedReachedAt.keys()) {
      if (key.startsWith(`${projectId}/`) && !stranded.has(key)) assignedReachedAt.delete(key);
    }
  };

  /** Projects whose user was told hiring waits for a sandbox mode (once per daemon run). */
  const sandboxTold = new Set<string>();
  /** When a team agent whose start failed may be tried again, and how many tries so far. */
  const restartAt = new Map<string, { at: number; tries: number }>();

  /**
   * Hiring (P2-09, ADR 0037): the agents of the last approved team that are missing are hired and
   * started; idle agents the team no longer needs are retired. Runs in the project's queue before the
   * scheduler, so a new agent can take a task in the same pass once it is idle.
   */
  const hireNow = async (projectId: string): Promise<void> => {
    if (registry.get(projectId).status !== "active") return;
    const project = registry.runtime(projectId);
    const step = hiringStep(project, home, deps.aiAccounts?.() ?? []);
    if (step.unsupported.length > 0) {
      logger.warn({ projectId, roles: step.unsupported }, "approved roles HQ cannot hire yet");
    }
    if (step.needsSandbox === true && !sandboxTold.has(projectId)) {
      sandboxTold.add(projectId);
      step.events.push({
        type: "message.sent",
        messageId: newOpaqueId("msg"),
        threadId: newOpaqueId("thr"),
        fromId: "hq",
        toId: "user",
        kind: "info",
        body:
          step.settingsError === undefined
            ? SANDBOX_NEEDED
            : `HQ cannot hire the approved team: ~/.kdsah-hq/settings.json is not valid (${step.settingsError.slice(0, 300)}). Fix or delete that file, then choose where agents run in Settings (or with \`kdsah-hq sandbox sbx|lite\`).`,
      });
    }
    // Team agents whose start failed are started again, with back-off (1, 2, 4 … 30 minutes).
    const now = Date.now();
    const due = step.restart.filter(
      (agentId) => (restartAt.get(`${projectId}/${agentId}`)?.at ?? 0) <= now,
    );
    // Starts stay within the machine's free agents (§1.4): only as many hires are recorded as can start
    // now (the rest are hired by a later pass), and restarts take what is left.
    let free = Math.max(0, machineMax - machineRunning(registry, wiredProjects()));
    const hires = step.hires.slice(0, free);
    const skipped = new Set(step.hires.slice(free).map((h) => h.agentId));
    const events = step.events.filter((e) => e.type !== "agent.hired" || !skipped.has(e.agentId));
    if (events.length === 0 && due.length === 0) return;
    if (events.length > 0) append(project, events);
    const runtime = runtimeFor(projectId);
    for (const agentId of step.retire) {
      unwatchOutput(projectId, agentId);
      tokens.delete(key(projectId, agentId));
      const row = project.engine.state("agents")[agentId];
      if (row !== undefined)
        await runtime
          .sandboxFor?.({ ...row })
          ?.stop({ ...row })
          .catch(() => undefined);
      await runtime.sessionHost.kill(agentId).catch((error: unknown) => {
        logger.warn({ err: error, projectId, agentId }, "could not end a retired agent's session");
      });
      logger.info({ projectId, agentId }, "agent retired");
    }
    const starts = [
      ...hires.map((h) => ({ agentId: h.agentId, role: h.role })),
      ...due.map((agentId) => ({
        agentId,
        role: project.engine.state("agents")[agentId]?.role ?? "agent",
      })),
    ];
    for (const start of starts) {
      if (free <= 0) break;
      free -= 1;
      const backoffKey = `${projectId}/${start.agentId}`;
      try {
        await startAgentNow(
          projectId,
          start.agentId,
          start.role === "lead"
            ? leadStartPrompt(project)
            : `You joined the team as ${start.role}. Call check_inbox, then get_my_task; HQ assigns your tasks.`,
        );
        restartAt.delete(backoffKey);
        logger.info({ projectId, agentId: start.agentId, role: start.role }, "team agent started");
      } catch (error) {
        const tries = (restartAt.get(backoffKey)?.tries ?? 0) + 1;
        const waitMs = Math.min(30, 2 ** (tries - 1)) * 60_000;
        restartAt.set(backoffKey, { at: Date.now() + waitMs, tries });
        logger.warn(
          { err: error, projectId, agentId: start.agentId, retryInMs: waitMs },
          "could not start a team agent; trying again later",
        );
      }
    }
  };

  /**
   * The scheduler (§2.5, ADR 0027): ready tasks to free agents, recorded with a message to each; an agent
   * whose session runs gets the wake nudge, one without a session is started with its task.
   */
  const assignNow = async (projectId: string): Promise<void> => {
    // Without a passkey no agent may start (ADR 0011): assigning now would only strand the task.
    if (deps.canStartAgents?.() === false) return;
    // Hiring can never stop assignment: a failure is logged and the next pass tries again.
    await hireNow(projectId).catch((error: unknown) => {
      logger.warn({ err: error, projectId }, "hiring pass failed");
    });
    await reviewsNow(projectId).catch((error: unknown) => {
      logger.warn({ err: error, projectId }, "milestone review pass failed");
    });
    await leadMailNow(projectId).catch((error: unknown) => {
      logger.warn({ err: error, projectId }, "could not start the lead for its messages");
    });
    await assignedIdleNow(projectId).catch((error: unknown) => {
      logger.warn({ err: error, projectId }, "could not reach an idle assigned agent");
    });
    await startCheckNow(projectId).catch((error: unknown) => {
      logger.warn({ err: error, projectId }, "could not check an agent's start");
    });
    const { assignments, events } = scheduleProject(projectId, {
      registry,
      machineMax,
      projects: wiredProjects,
    });
    if (events.length === 0) return;
    append(registry.runtime(projectId), events);
    const runtime = runtimeFor(projectId);
    for (const a of assignments) {
      try {
        if (await runtime.sessionHost.isAlive(a.agentId)) {
          runtime.sessionHost.write(a.agentId, WAKE_NUDGE);
        } else {
          await startAgentNow(
            projectId,
            a.agentId,
            `You have been assigned task ${a.taskId}. Call get_my_task to start; your branch is ${a.branch}.`,
          );
        }
      } catch (error) {
        logger.warn(
          { err: error, projectId, agentId: a.agentId },
          "could not start assigned agent; the task goes back to the queue",
        );
        // Give the task back (branch kept, as recovery does) so it neither holds a slot and its paths
        // nor waits for an agent that did not start; the next tick may pick another agent.
        const project = registry.runtime(projectId);
        if (project.engine.state("tasks")[a.taskId]?.status === "assigned") {
          append(project, [
            {
              type: "task.status",
              taskId: a.taskId,
              from: "assigned",
              to: "todo",
              reason: "its agent could not start",
            },
          ]);
        }
      }
    }
  };

  /** PRs Autopilot merged whose merge is not recorded yet, per project (ADR 0086). */
  const autoMerged = new Map<string, Set<number>>();
  const reconcileNow = async (projectId: string): Promise<void> => {
    const project = registry.runtime(projectId);
    const runtime = runtimeFor(projectId);
    const prs = await runtime.provider.listPullRequests();
    const mine = autoMerged.get(projectId) ?? new Set<number>();
    append(
      project,
      reconcilePrs(
        {
          tasks: project.engine.state("tasks"),
          pullRequests: project.engine.state("pullRequests"),
          actions: project.engine.state("actions"),
        },
        prs,
        mine,
      ),
    );
    for (const n of [...mine]) {
      if (project.engine.state("pullRequests")[String(n)]?.state === "merged") mine.delete(n);
    }

    for (const task of Object.values(project.engine.state("tasks"))) {
      if (task.prNumber === undefined) continue;
      // Checks and gates only for a PR that is still open on the provider.
      const pr = prs.find((p) => p.number === task.prNumber);
      if (pr?.state !== "open") continue;
      if (task.status === "checks") startChecks(projectId, task.id, pr);
      else advanceGates(projectId, task.id);
    }
  };

  /** Moves a task through the gate stage once its checks are green (§2.5). */
  const advanceGates = (projectId: string, taskId: string): void => {
    const project = registry.runtime(projectId);
    const task = project.engine.state("tasks")[taskId];
    if (task?.status !== "gates" && task?.status !== "ready_to_merge") return;
    const runtime = runtimeFor(projectId);
    // The team's gate roles (ADR 0030 §1); a wiring may fix them (tests).
    const gates =
      runtime.requiredGates?.filter((g): g is ReviewGate => g !== "checks") ??
      requiredGates(
        project.engine.state("agents"),
        project.engine.state("approvedTeam").current?.approvedAt,
      );
    if (task.status === "gates" && gates.length > 0) {
      const pr =
        task.prNumber === undefined
          ? undefined
          : project.engine.state("pullRequests")[String(task.prNumber)];
      if (pr === undefined) return;
      const plan = planGates({
        task,
        pr,
        agents: project.engine.state("agents"),
        runs: project.engine.state("gateRuns"),
        gates,
        handoff: () => latestHandoff(project, task.id),
        ids: opaqueIds,
      });
      append(project, plan.events);
      const reach = (d: GateDispatch, startOnly: boolean): void => {
        // In the project's queue, after this job: starting an agent records events of its own.
        void queued(projectId, () => reachAgent(projectId, d.agentId, d.message, startOnly)).catch(
          (error: unknown) => {
            logger.warn(
              { err: error, projectId, agentId: d.agentId },
              "could not reach gate agent",
            );
          },
        );
      };
      for (const d of plan.dispatch) {
        gateReached.set(d.runId, Date.now());
        gateUnavailableTold.delete(`${projectId}:${task.id}:${d.gate}`);
        reach(d, false);
      }
      // A request whose agent has no session (a restart, a crash, a start that had to wait for the
      // passkey) is not forgotten: the agent is started with it again, at most once a minute.
      for (const d of plan.waiting) {
        gateUnavailableTold.delete(`${projectId}:${task.id}:${d.gate}`);
        if (Date.now() - (gateReached.get(d.runId) ?? 0) < 60_000) continue;
        gateReached.set(d.runId, Date.now());
        // An idle agent with a session gets the nudge again (a first one may have been missed).
        const idle = project.engine.state("agents")[d.agentId]?.status === "idle";
        reach(d, !idle);
      }
      // A required gate no agent can take: the lead hears it once (it can re-propose the team).
      for (const gate of plan.unavailable) {
        const key = `${projectId}:${task.id}:${gate}`;
        if (gateUnavailableTold.has(key)) continue;
        gateUnavailableTold.add(key);
        append(project, [
          {
            type: "message.sent",
            messageId: opaqueIds.next(),
            threadId: opaqueIds.next(),
            fromId: "hq",
            toId: "lead",
            kind: "blocker",
            body: `PR #${String(pr.number)} (task ${task.id}) waits for the ${gate} gate, but no agent of that role can review it now (offline, paused or stuck). Restart one, or change the team.`,
          },
        ]);
      }
      if (!plan.allPassed) return;
    }
    // No gates, or every gate passed at this head: ready to merge, with exactly one merge item.
    const fresh = project.engine.state("tasks")[taskId];
    if (fresh === undefined) return;
    append(project, eventsForGates(fresh, [], project.engine.state("actions"), opaqueIds));
  };

  /** The author's latest handoff summary for a task (attached to gate requests, §1.12). */
  const latestHandoff = (project: ProjectRuntime, taskId: string): string | undefined => {
    let summary: string | undefined;
    for (const event of project.store.since(0, { types: ["handoff.written"], taskId })) {
      if (event.type === "handoff.written" && event.taskId === taskId) summary = event.summary;
    }
    return summary;
  };

  /** Gets an agent to read HQ's message: the wake nudge into its live session, or a start with it. */
  const reachAgent = async (
    projectId: string,
    agentId: string,
    prompt: string,
    startOnly = false,
  ): Promise<void> => {
    const runtime = runtimeFor(projectId);
    if (await runtime.sessionHost.isAlive(agentId)) {
      if (!startOnly) runtime.sessionHost.write(agentId, WAKE_NUDGE);
      return;
    }
    if (deps.canStartAgents?.() === false) return; // it reads the message once agents may start
    await startAgentNow(projectId, agentId, prompt);
  };

  /**
   * HQ's checks for a task's PR head (ADR 0029 §4): they may take minutes, so they run outside the
   * project's queue; the result is applied in the queue only to the same task, still in `checks`, at the
   * same PR head — a newer push gets its own run. One run per task and head.
   */
  const startChecks = (projectId: string, taskId: string, pr: PullRequest): void => {
    const key = `${projectId}:${taskId}@${pr.headSha}`;
    if (checking.has(key)) return;
    const retry = checksRetry.get(key);
    if (retry !== undefined && Date.now() < retry.nextAt) return; // HQ's own failure: backing off
    // A newer head replaces the run for the task's older one (its result would be dropped anyway).
    const taskKey = `${projectId}:${taskId}`;
    checksRuns.get(taskKey)?.controller.abort();
    for (const old of checksRetry.keys()) {
      if (old.startsWith(`${taskKey}@`) && old !== key) checksRetry.delete(old);
    }
    const controller = new AbortController();
    checking.add(key);
    const done = Promise.resolve()
      .then(() => runtimeFor(projectId).gateRunner.runChecks(pr, controller.signal))
      .then((result) => {
        if (result.error !== undefined) {
          if (controller.signal.aborted) return undefined; // replaced or stopping: no retry owed
          // HQ could not run them: not the PR's fault — nothing is recorded, retried with back-off.
          const attempts = (retry?.attempts ?? 0) + 1;
          checksRetry.set(key, {
            attempts,
            nextAt: Date.now() + Math.min(pollMs * 2 ** attempts, 10 * 60_000),
          });
          if (!stopping) {
            logger.warn(
              { projectId, taskId, prNumber: pr.number, attempts, reason: result.error },
              "HQ could not run the checks; will retry",
            );
          }
          return undefined;
        }
        checksRetry.delete(key);
        return queued(projectId, () => {
          const project = registry.runtime(projectId);
          const task = project.engine.state("tasks")[taskId];
          const head = project.engine.state("pullRequests")[String(pr.number)]?.headSha;
          if (task?.status !== "checks" || task.prNumber !== pr.number || head !== pr.headSha) {
            return Promise.resolve(); // moved on meanwhile: a newer head is checked on its own
          }
          append(project, eventsForChecks(task, pr.number, result, opaqueIds));
          advanceGates(projectId, taskId);
          return Promise.resolve();
        });
      })
      .catch((error: unknown) => {
        if (!stopping)
          logger.warn({ err: error, projectId, taskId }, "checks could not run; will retry");
      })
      .finally(() => {
        checking.delete(key);
        if (checksRuns.get(taskKey)?.controller === controller) checksRuns.delete(taskKey);
      });
    checksRuns.set(taskKey, { controller, done });
  };

  const recoverNow = async (projectId: string): Promise<void> => {
    const project = registry.runtime(projectId);
    const runtime = runtimeFor(projectId);
    await reconcileNow(projectId);
    const agents = project.engine.state("agents");
    const alive = new Map<string, boolean>();
    for (const agent of Object.values(agents)) {
      let isAlive = await runtime.sessionHost.isAlive(agent.id);
      // A stopped agent whose session outlived its stop (a failed kill, a crash between the stop and
      // the kill) is ended now; its token was already revoked (ADR 0044).
      if (isAlive && agent.status === "stopped") {
        await runtime.sessionHost.kill(agent.id).catch((error: unknown) => {
          logger.warn(
            { err: error, projectId, agentId: agent.id },
            "could not end a stopped agent",
          );
        });
        alive.set(agent.id, false);
        continue;
      }
      // A session that outlived the daemon needs its sandbox back as it was (a Lite agent still points
      // at its old proxy port); if that cannot be, it restarts with a new one (ADR 0018).
      const sandbox = runtime.sandboxFor?.(agent);
      if (isAlive && sandbox?.reattach !== undefined) {
        const workspace = join(home.agentsDir(projectId), agent.id);
        if (!(await sandbox.reattach(agent, workspace))) {
          await runtime.sessionHost.kill(agent.id);
          isAlive = false;
        }
      }
      alive.set(agent.id, isAlive);
    }
    const handoffs = new Map<string, string>();
    for (const event of project.store.since(0, { types: ["handoff.written"] })) {
      if (event.type === "handoff.written") handoffs.set(event.taskId, event.summary);
    }
    for (const action of planRecovery(
      { agents, tasks: project.engine.state("tasks") },
      alive,
      handoffs,
    )) {
      if (action.kind === "restart") {
        // A paused (or emergency-stopped) project keeps its agents stopped until it is resumed.
        if (registry.get(projectId).status !== "active") continue;
        await startAgentNow(projectId, action.agentId, action.prompt);
      } else {
        append(project, [
          {
            type: "task.status",
            taskId: action.taskId,
            from: action.from,
            to: "todo",
            reason: "agent lost",
          },
        ]);
      }
    }
    // §2.5: rate-limited agents whose reset time has passed resume now, not a watchdog pass later.
    await resumeRateLimitedNow(projectId);
  };

  const resolveMergeNow = async (
    projectId: string,
    actionId: string,
    decision: "approve" | "deny",
    expectedHead: string | undefined,
    /** Who decided: the user (approval 3), or Autopilot by the user's standing choice (ADR 0086). */
    by: "user" | "autopilot" = "user",
  ): Promise<ActionRow> => {
    const project = registry.runtime(projectId);
    const action = project.engine.state("actions")[actionId];
    if (action === undefined) throw new HqError("NOT_FOUND", `No Inbox item ${actionId}`);
    if (action.status !== "open")
      throw new HqError("CONFLICT", `Inbox item ${actionId} is already resolved`);
    if (action.kind !== "merge" || action.taskId === undefined || action.prNumber === undefined) {
      throw new HqError("CONFLICT", `Inbox items of kind ${action.kind} are not handled yet`);
    }
    if (action.ref?.startsWith("revert:") === true) {
      return resolveRevertMergeNow(projectId, action, decision, expectedHead);
    }
    const task = project.engine.state("tasks")[action.taskId];
    if (task?.status !== "ready_to_merge") {
      throw new HqError("CONFLICT", `Task ${action.taskId} is not ready to merge any more`, {
        fix: "It changed after this item was created; a new merge item appears once it is ready again.",
      });
    }
    // Never merge a head HQ's checks did not run on (ADR 0029 §4), whatever path led here.
    const checked = project.engine.state("pullRequests")[String(action.prNumber)];
    if (checked !== undefined && checked.checkedSha !== checked.headSha) {
      throw new HqError(
        "CONFLICT",
        `PR #${String(action.prNumber)}'s newest push has not been checked`,
        {
          fix: "Wait for HQ's checks on it; the merge item is ready again after they pass.",
        },
      );
    }
    const resolve = (resolution: "approved" | "denied"): void => {
      if (project.engine.state("actions")[actionId]?.status === "open") {
        project.store.append(
          { type: "action.resolved", actionId: actionId, resolution, by },
          { actor: by === "user" ? "user" : "hq" },
        );
      }
    };

    if (decision === "deny") {
      project.store.append(
        {
          type: "task.status",
          taskId: action.taskId,
          from: "ready_to_merge",
          to: "in_progress",
          reason: "merge denied",
        },
        { actor: "user" },
      );
      resolve("denied");
    } else {
      const runtime = runtimeFor(projectId);
      // Merge only the head HQ checked: if the provider now shows a different one, refuse.
      const checked = project.engine.state("pullRequests")[String(action.prNumber)]?.headSha;
      if (expectedHead !== undefined && checked !== expectedHead) {
        throw new HqError(
          "CONFLICT",
          `Pull request #${String(action.prNumber)} changed after you confirmed it`,
          { fix: "Confirm the merge again; your passkey covers only the head you saw." },
        );
      }
      // The user is waiting on this merge: every provider call counts as theirs (ADR 0020).
      const provider = runtime.provider.forUserAction?.() ?? runtime.provider;
      const live = (await provider.listPullRequests()).find((p) => p.number === action.prNumber);
      if (live?.state === "open" && live.headSha !== checked) {
        throw new HqError(
          "CONFLICT",
          `Pull request #${String(action.prNumber)} changed after it was checked`,
          {
            fix: "Its new commits are checked automatically; approve the new merge item when it appears.",
          },
        );
      }
      const mine = autoMerged.get(projectId) ?? new Set<number>();
      if (by === "autopilot") {
        // Checked again right before the merge: a pause, an emergency stop or the user turning
        // Autopilot merge off while the diff was read stops it (ADR 0086).
        const config = registry.config(projectId);
        if (
          registry.get(projectId).status !== "active" ||
          config?.mode !== "autopilot" ||
          config.limits.autoMerge !== true
        ) {
          throw new HqError("CONFLICT", AUTOPILOT_OFF);
        }
        mine.add(action.prNumber);
        autoMerged.set(projectId, mine);
      } else {
        // The user's own merge is theirs, even after an Autopilot try that timed out.
        mine.delete(action.prNumber);
      }
      try {
        await provider.merge(action.prNumber, checked);
      } catch (error) {
        // Not merged for sure only when the provider refused it; after a timeout it may have merged,
        // so the mark stays and the next reconcile records whose merge it was.
        if (error instanceof HqError && MERGE_REFUSED.has(error.code)) mine.delete(action.prNumber);
        throw error;
      }
      try {
        await reconcileNow(projectId); // records pr.merged, done, and resolves the item
      } finally {
        resolve("approved"); // the merge happened even if recording the rest failed
      }
    }
    const resolved = project.engine.state("actions")[actionId];
    if (resolved === undefined) throw new HqError("INTERNAL", `Inbox item ${actionId} vanished`);
    return resolved;
  };

  /**
   * A revert's merge item (ADR 0042, OQ-23): approve merges the revert PR at the head the user confirmed
   * as it was opened (it restores code that was already checked and merged, so HQ's checks do not run on
   * it; commits pushed since are refused) and the task's hold ends with `pr.merged`; decline leaves the
   * revert PR open and the task held, and the lead is told to change or cancel it with the user (OQ-26).
   */
  const resolveRevertMergeNow = async (
    projectId: string,
    action: ActionRow,
    decision: "approve" | "deny",
    expectedHead: string | undefined,
  ): Promise<ActionRow> => {
    const project = registry.runtime(projectId);
    const prNumber = action.prNumber;
    const taskId = action.taskId;
    if (prNumber === undefined || taskId === undefined) {
      throw new HqError("INTERNAL", `Revert item ${action.id} has no PR or task`);
    }
    if (decision === "deny") {
      // The task stays held: rebuilding it now would duplicate a change still on the default branch.
      // The lead changes it through a plan change (which ends the hold) or cancels it (OQ-26).
      project.store.appendMany(
        [
          { type: "action.resolved", actionId: action.id, resolution: "denied", by: "user" },
          {
            type: "message.sent",
            messageId: newOpaqueId("msg"),
            threadId: newOpaqueId("thr"),
            fromId: "user",
            toId: "lead",
            kind: "decision",
            body: `The user did not merge the revert of ${taskId} (PR #${String(prNumber)}); its change stays on the default branch and the task stays held. Agree with the user (ask_user) whether to change the task (update_task, then propose_team: an approved change ends the hold) or cancel it.`,
          },
        ],
        { actor: "user" },
      );
      const lead = Object.values(project.engine.state("agents")).find(
        (a) => a.role === "lead" && a.status === "idle",
      );
      const host = runtimeFor(projectId).sessionHost;
      if (lead !== undefined && (await host.isAlive(lead.id))) host.write(lead.id, WAKE_NUDGE);
    } else {
      // Only the head the revert was opened with: it restores checked code; anything pushed since was
      // never checked (ADR 0029 §4, ADR 0042).
      const original = action.ref?.split(":")[2];
      const head = project.engine.state("pullRequests")[String(prNumber)]?.headSha;
      const pushedAfter = new HqError(
        "CONFLICT",
        `The revert PR #${String(prNumber)} has commits pushed after HQ opened it`,
        {
          fix: "Those commits were never checked: decline this item and revert again, or merge it on the provider yourself.",
        },
      );
      if (original === undefined || (expectedHead !== undefined && expectedHead !== original)) {
        throw pushedAfter;
      }
      if (expectedHead !== undefined && head !== expectedHead) {
        throw new HqError(
          "CONFLICT",
          `Pull request #${String(prNumber)} changed after you confirmed it`,
          { fix: "Confirm the merge again; your passkey covers only the head you saw." },
        );
      }
      const runtime = runtimeFor(projectId);
      const provider = runtime.provider.forUserAction?.() ?? runtime.provider;
      const live = (await provider.listPullRequests()).find((p) => p.number === prNumber);
      if (live?.state === "closed") {
        throw new HqError(
          "CONFLICT",
          `The revert PR #${String(prNumber)} was closed on the provider`,
          {
            fix: "Decline this item; the lead then changes or cancels the task with you.",
          },
        );
      }
      if (head !== original || (live?.state === "open" && live.headSha !== original)) {
        throw pushedAfter;
      }
      if (live?.state !== "merged") await provider.merge(prNumber, original);
      try {
        await reconcileNow(projectId); // records pr.merged, which ends the task's hold
      } finally {
        if (project.engine.state("actions")[action.id]?.status === "open") {
          project.store.append(
            { type: "action.resolved", actionId: action.id, resolution: "approved", by: "user" },
            { actor: "user" },
          );
        }
      }
    }
    const row = project.engine.state("actions")[action.id];
    if (row === undefined) throw new HqError("INTERNAL", `Inbox item ${action.id} vanished`);
    return row;
  };

  const stopProjectNow = async (projectId: string): Promise<void> => {
    flushUsage(projectId);
    const project = registry.runtime(projectId);
    const runtime = runtimeFor(projectId);
    const runs = [...checksRuns].filter(([taskKey]) => taskKey.startsWith(`${projectId}:`));
    for (const [, run] of runs) run.controller.abort();
    await Promise.allSettled(runs.map(([, run]) => run.done));
    const failed: string[] = [];
    for (const agent of Object.values(project.engine.state("agents"))) {
      // Revoked first, so the agent cannot act while its session is being ended.
      // Stopped with its project (pause, emergency, passkey reset): reason `project`, so the watchdog
      // brings it back once the project runs again. Already revoked by an emergency stop: not twice.
      const alreadyRevoked = agent.status === "offline" && agent.reason === "project";
      if (agent.status !== "stopped" && !alreadyRevoked) {
        revoke(project, projectId, agent.id, "project");
      }
      await runtime
        .sandboxFor?.(agent)
        ?.stop(agent)
        .catch(() => undefined);
      unwatchOutput(projectId, agent.id);
      await runtime.sessionHost.kill(agent.id).catch((error: unknown) => {
        failed.push(agent.id);
        logger.warn({ err: error, projectId, agentId: agent.id }, "could not stop agent");
      });
    }
    if (failed.length > 0) {
      throw new HqError("INTERNAL", `Could not stop ${failed.join(", ")} in ${projectId}`);
    }
  };

  /** Each role's idle window (role file `watchdog.idle_minutes`; 20 minutes for a role without one). */
  const windowCache = new Map<string, number>();
  const windowMinutes = (role: string): number => {
    let minutes = windowCache.get(role);
    if (minutes === undefined) {
      minutes = (V1_ROLES as readonly string[]).includes(role)
        ? loadRole(role as RoleId).watchdog.idle_minutes
        : 20;
      windowCache.set(role, minutes);
    }
    return minutes;
  };

  /**
   * One watchdog pass (§2.5, ADR 0031): nudge, restart or escalate each silent agent; an offline agent
   * with work is restarted, and on escalation its task goes back to the queue.
   */
  const watchdogNow = async (projectId: string): Promise<void> => {
    checkClock(); // a pass right after a sleep must see the wake first
    if (registry.get(projectId).status !== "active") return; // paused or emergency-stopped
    if (deps.canStartAgents?.() === false) return; // nothing could be restarted: no strikes
    const project = registry.runtime(projectId);
    const runtime = runtimeFor(projectId);
    const tasks = project.engine.state("tasks");
    const decisions = scanWatchdog({
      agents: project.engine.state("agents"),
      tasks,
      watchdog: project.engine.state("watchdog"),
      now: Date.now(),
      awakeSince,
      windowMinutes: wiring.watchdogMinutes ?? windowMinutes,
    });
    for (const d of decisions) {
      const task = d.taskId === undefined ? undefined : tasks[d.taskId];
      append(project, [
        {
          type: "watchdog.stuck",
          agentId: d.agentId as AgentId,
          ...(task === undefined ? {} : { taskId: task.id }),
          strike: d.strike,
          action: d.kind,
          idleMinutes: d.idleMinutes,
        },
      ]);
      try {
        if (d.kind === "nudge") {
          if (await runtime.sessionHost.isAlive(d.agentId)) {
            runtime.sessionHost.write(d.agentId, WAKE_NUDGE);
          }
        } else if (d.kind === "restart") {
          const prompt =
            task === undefined
              ? "HQ restarted your session after a long silence. Call get_my_task and check_inbox, then continue."
              : resumePrompt(task, latestHandoff(project, task.id));
          await startAgentNow(projectId, d.agentId, prompt);
        } else {
          escalateStuck(projectId, d, task);
        }
      } catch (error) {
        logger.warn({ err: error, projectId, agentId: d.agentId }, `watchdog ${d.kind} failed`);
      }
    }
  };

  /** Strike 3: the lead and the user hear of it; an offline agent's task goes back to the queue. */
  const escalateStuck = (
    projectId: string,
    d: WatchdogDecision,
    seen: TaskRow | undefined,
  ): void => {
    const project = registry.runtime(projectId);
    const task = seen === undefined ? undefined : project.engine.state("tasks")[seen.id];
    const requeue = d.offline && (task?.status === "assigned" || task?.status === "in_progress");
    const what = task === undefined ? "" : ` on task ${task.id}`;
    const events: HqEvent[] = [];
    if (!d.offline) {
      events.push({
        type: "agent.state",
        agentId: d.agentId as AgentId,
        status: "stuck",
        reason: "watchdog",
      });
    }
    const tried = d.offline ? "restarted it twice" : "nudged it and restarted it";
    const body = `${d.agentId}${what} has shown no activity for ${String(d.idleMinutes)} minutes; HQ ${tried} without result.`;
    const next = requeue ? "Its task goes back to the queue." : "Help it, or change the plan.";
    const isLead = project.engine.state("agents")[d.agentId]?.role === "lead";
    if (!isLead)
      events.push({
        type: "message.sent",
        messageId: opaqueIds.next(),
        threadId: opaqueIds.next(),
        fromId: "hq",
        toId: "lead",
        kind: "blocker",
        body: `${body} ${next}`,
      });
    const ref = `watchdog:${d.agentId}:${task?.id ?? "-"}`;
    const open = Object.values(project.engine.state("actions")).some(
      (a) => a.ref === ref && a.status === "open",
    );
    if (!open) {
      events.push({
        type: "action.created",
        actionId: opaqueIds.next(),
        kind: "escalation",
        title: `${d.agentId} is stuck${what}`,
        body,
        agentId: d.agentId as AgentId,
        ...(task === undefined ? {} : { taskId: task.id }),
        ref,
      });
    }
    if (requeue && (task.status === "assigned" || task.status === "in_progress")) {
      events.push({
        type: "task.status",
        taskId: task.id,
        from: task.status,
        to: "todo",
        reason: "its agent stayed offline",
      });
    }
    append(project, events);
  };

  /** Transcript offsets read without new usage yet (not recorded), by canonical path. */
  const unrecordedOffsets = new Map<string, number>();

  /**
   * Usage from an agent's transcript after a Stop (§1.14, ADR 0032 §2–5). The path must be the agent's own
   * session transcript: inside the CLI's folder, named after the session, and not claimed by another
   * agent; each path keeps its own offset, so naming another file never re-counts anything.
   */
  const recordUsageNow = async (
    projectId: string,
    agentId: string,
    transcriptPath: string,
    sessionId: string | undefined,
  ): Promise<void> => {
    const project = registry.runtime(projectId);
    const agent = project.engine.state("agents")[agentId];
    if (agent === undefined || agent.sandboxMode === "sbx") return; // an sbx transcript is in its VM
    const path = allowedTranscript(transcriptPath, wiring.transcriptRoots);
    // The Stop's session must be the one the agent started (SessionStart), when HQ knows it.
    const sameSession =
      sessionId === undefined || agent.sessionId === undefined || sessionId === agent.sessionId;
    const session = (sessionId ?? agent.sessionId)?.toLowerCase();
    const name = path === undefined ? "" : basename(path, extname(path)).toLowerCase();
    const workspace = join(home.agentsDir(projectId), agent.id);
    const own =
      sameSession &&
      session !== undefined &&
      session !== "" &&
      path !== undefined &&
      (agent.cli === "codex"
        ? name.endsWith(`-${session}`)
        : // Claude Code keeps a session as <projects>/<cwd with every non-alphanumeric as ->/<session>.jsonl.
          name === session &&
          basename(dirname(path)).toLowerCase() ===
            workspace.replaceAll(/[^a-zA-Z0-9]/gu, "-").toLowerCase());
    const claimedBy =
      path === undefined ? undefined : project.engine.state("usageOffsets")[path]?.agentId;
    if (path === undefined || !own || (claimedBy !== undefined && claimedBy !== agent.id)) {
      logger.warn({ projectId, agentId }, "ignored a transcript that is not this agent's session");
      return;
    }
    readUsage(projectId, agent, path);
    if (runtimeFor(projectId).billingOf?.(agent) === "api") await enforceBudgets(projectId);
  };

  /** Reads one transcript after its offset and records the usage per model (no budget check). */
  const readUsage = (projectId: string, agent: AgentRow, path: string): void => {
    const project = registry.runtime(projectId);
    const runtime = runtimeFor(projectId);
    const offset =
      unrecordedOffsets.get(path) ?? project.engine.state("usageOffsets")[path]?.offset ?? 0;
    const { usage, nextOffset } = runtime.adapterFor(agent).parseUsage(path, offset);
    // A model id longer than any real one is not recorded (it would not fit the event either).
    const sums = sumByModel(usage.filter((u) => u.model.length <= MAX_MODEL_ID));
    if (sums.length === 0) {
      unrecordedOffsets.set(path, nextOffset);
      return;
    }
    unrecordedOffsets.delete(path);
    const prices = priceTable();
    const mode = runtime.billingOf?.(agent) ?? "subscription";
    const task = Object.values(project.engine.state("tasks")).find(
      (t) => t.assignee === agent.id && ACTIVE_TASK_STATES.includes(t.status),
    );
    append(
      project,
      sums.map((sum, i): HqEvent => {
        const usd = usdOf(sum, ratesFor(prices, sum.model));
        return {
          type: "usage.recorded",
          agentId: agent.id,
          ...(task === undefined ? {} : { taskId: task.id }),
          usage: { ...sum, ...(usd === undefined ? {} : { usdEstimate: usd }) },
          mode,
          // The offset goes with the last one: a crash between them only re-reads, never skips.
          ...(i === sums.length - 1 ? { transcriptPath: path, nextOffset } : {}),
        };
      }),
    );
  };

  /**
   * Before a project's agents are stopped (pause, emergency, budget, passkey reset), whatever their
   * transcripts hold since the last Stop is recorded: a stopped session's last Stop never arrives.
   */
  const flushUsage = (projectId: string): void => {
    const project = registry.runtime(projectId);
    const agents = project.engine.state("agents");
    for (const row of Object.values(project.engine.state("usageOffsets"))) {
      const agent = agents[row.agentId];
      if (agent === undefined || agent.status === "stopped") continue;
      // Checked again: the file may have been swapped since it was claimed.
      const path = allowedTranscript(row.transcriptPath, wiring.transcriptRoots);
      if (path !== row.transcriptPath) continue;
      try {
        readUsage(projectId, agent, path);
      } catch (error) {
        logger.warn(
          { err: error, projectId, agentId: row.agentId },
          "could not read the last usage",
        );
      }
    }
  };

  /**
   * §1.14 budgets (ADR 0032 §5): warnings and Inbox items once per scope, level and limit; the pause is
   * decided from the spend itself on every check, so a raised limit, a resume or an earlier pause never
   * switches it off.
   */
  const enforceBudgets = async (projectId: string): Promise<void> => {
    const project = registry.runtime(projectId);
    const status = budgetStatus(project, registry.config(projectId));
    const decisions = budgetDecisions({ ...status, actions: project.engine.state("actions") });
    for (const d of decisions) {
      const what = d.scope === "daily" ? "today's budget (UTC day)" : "the project budget";
      const spent = `$${d.spentUsd.toFixed(2)} of $${d.limitUsd.toFixed(2)}`;
      append(project, [
        {
          type: "budget.warning",
          scope: d.scope,
          level: d.level,
          spentUsd: d.spentUsd,
          limitUsd: d.limitUsd,
        },
        {
          type: "action.created",
          actionId: opaqueIds.next(),
          kind: "budget",
          title: d.level === 100 ? `${what} is spent: agents paused` : `80 % of ${what} is spent`,
          body:
            d.level === 100
              ? `${spent} spent. The project is paused and its agents stopped. Raise the limit in Settings (PUT /api/projects/:id/settings), then resume the project.`
              : `${spent} spent. Agents pause at 100 %.`,
          ref: d.ref,
        },
      ]);
    }
    if (overBudget(status) === undefined || registry.get(projectId).status !== "active") return;
    registry.pause(projectId, "budget");
    for (const agent of Object.values(project.engine.state("agents"))) {
      if (agent.status !== "stopped") revoke(project, projectId, agent.id, "project");
    }
    await stopProjectNow(projectId);
  };

  /** Each agent's terminal output since its last Stop (scanned for rate limits, then cleared). */
  const outputSinceStop = new Map<string, string>();
  /** The output subscription per agent (one at a time; ended with the session). */
  const outputFeeds = new Map<string, () => void>();
  const OUTPUT_KEEP = 8 * 1024;

  /** Stops keeping an agent's output (its session ended or is replaced). */
  const unwatchOutput = (projectId: string, agentId: string): void => {
    const key = `${projectId}/${agentId}`;
    outputFeeds.get(key)?.();
    outputFeeds.delete(key);
    outputSinceStop.delete(key);
  };

  /**
   * Keeps an agent's terminal output for the rate-limit check, for CLIs that report limits only there
   * (ADR 0033 §1); one subscription per agent, replaced on every start.
   */
  const watchOutput = (projectId: string, agent: Agent): void => {
    unwatchOutput(projectId, agent.id);
    const runtime = runtimeFor(projectId);
    if (runtime.adapterFor(agent).limitsInOutput !== true) return;
    const key = `${projectId}/${agent.id}`;
    outputFeeds.set(
      key,
      runtime.sessionHost.onOutput(agent.id, (chunk) => {
        const text = (outputSinceStop.get(key) ?? "") + chunk;
        outputSinceStop.set(key, text.length > OUTPUT_KEEP ? text.slice(-OUTPUT_KEEP) : text);
      }),
    );
  };

  /**
   * A hook that may report a rate limit (§1.8 Notification; Stop with the turn's output; ADR 0033): the
   * agent's adapter decides, and the agent and its account's other agents pause until the reset.
   */
  const detectRateLimitNow = (
    projectId: string,
    agentId: string,
    hook: "Notification" | "Stop",
    payload: unknown,
  ): void => {
    const project = registry.runtime(projectId);
    const agent = project.engine.state("agents")[agentId];
    if (agent === undefined) return;
    const adapter = runtimeFor(projectId).adapterFor(agent);
    const key = `${projectId}/${agentId}`;
    let info = adapter.isRateLimited({ hook, agentId: agent.id, payload });
    if (info === null && hook === "Stop") {
      const output = outputSinceStop.get(key) ?? "";
      if (output !== "" && adapter.limitsInOutput === true) {
        info = adapter.isRateLimited(lastTerminalLines(output));
      }
    }
    if (hook === "Stop") outputSinceStop.delete(key); // each turn's output is checked once
    if (info === null) return;
    const pauses = rateLimitPauses({
      agents: project.engine.state("agents"),
      agentId: agent.id,
      resetAt: info.resetAt,
      now: Date.now(),
    });
    // A limit counts once: whatever the paused agents printed so far is never read again.
    for (const p of pauses) outputSinceStop.delete(`${projectId}/${p.agentId}`);
    append(
      project,
      pauses.flatMap((p): HqEvent[] => [
        {
          type: "ratelimit.paused",
          agentId: p.agentId as AgentId,
          ...(p.accountId === undefined ? {} : { accountId: p.accountId }),
          resetAt: p.resetAt,
        },
        {
          type: "agent.state",
          agentId: p.agentId as AgentId,
          status: "paused",
          reason: "rate_limit",
          resetAt: p.resetAt,
        },
      ]),
    );
  };

  /**
   * Agents paused for a rate limit whose reset time has passed go back to work (ADR 0033 §3): idle again,
   * the wake nudge into a live session, or a start with the resume prompt when it has work and no session.
   */
  const resumeRateLimitedNow = async (projectId: string): Promise<void> => {
    if (registry.get(projectId).status !== "active") return;
    const project = registry.runtime(projectId);
    const runtime = runtimeFor(projectId);
    for (const agentId of rateLimitResumes(project.engine.state("agents"), Date.now())) {
      outputSinceStop.delete(`${projectId}/${agentId}`); // a fresh turn after the reset
      append(project, [
        { type: "ratelimit.resumed", agentId: agentId as AgentId },
        { type: "agent.state", agentId: agentId as AgentId, status: "idle" },
      ]);
      try {
        if (await runtime.sessionHost.isAlive(agentId)) {
          runtime.sessionHost.write(agentId, WAKE_NUDGE);
          continue;
        }
        const task = Object.values(project.engine.state("tasks")).find(
          (t) => t.assignee === agentId && ACTIVE_TASK_STATES.includes(t.status),
        );
        if (task !== undefined && deps.canStartAgents?.() !== false) {
          await startAgentNow(
            projectId,
            agentId,
            resumePrompt(task, latestHandoff(project, task.id)),
          );
        }
      } catch (error) {
        logger.warn({ err: error, projectId, agentId }, "could not resume a rate-limited agent");
      }
    }
  };

  /** Stopping one agent (ADR 0044); see `AgentSupervisor.stopAgent`. */
  const stopAgentNow = async (projectId: string, agentId: string): Promise<AgentView> => {
    const project = registry.runtime(projectId);
    const agents = project.engine.state("agents");
    const agent = Object.hasOwn(agents, agentId) ? agents[agentId] : undefined;
    if (agent === undefined) {
      throw new HqError("NOT_FOUND", `No agent ${agentId} in this project`);
    }
    if (agent.status === "stopped") return toAgentView(agent);
    if (agent.role === "lead") {
      throw new HqError("CONFLICT", "The lead runs the project and cannot be stopped on its own", {
        fix: "Pause the project instead; resuming it starts the lead again.",
      });
    }
    // Recorded first, with a fresh token hash: from here on the agent's token is refused everywhere.
    tokens.delete(key(projectId, agentId));
    const returned = Object.values(project.engine.state("tasks")).filter(
      (t) => t.assignee === agentId && (t.status === "assigned" || t.status === "in_progress"),
    );
    append(project, [
      {
        type: "agent.state",
        agentId: agent.id,
        status: "stopped",
        reason: "user",
        tokenHash: mintAgentToken().tokenHash,
      },
      ...returned.map((t): HqEvent => ({
        type: "task.status",
        taskId: t.id,
        from: t.status,
        to: "todo",
        reason: "agent stopped by the user",
      })),
      {
        type: "message.sent",
        messageId: newOpaqueId("msg"),
        threadId: newOpaqueId("thr"),
        fromId: "hq",
        toId: "lead",
        kind: "info",
        body: `The user stopped ${agent.name} (${agent.role}); it has left the team and HQ will not hire a replacement on its own.${
          returned.length === 0
            ? ""
            : ` Back to todo with their branches kept: ${returned.map((t) => t.id).join(", ")}.`
        } If the plan still needs the role, propose the team again (propose_team) for the user to approve.`,
      },
    ]);
    unwatchOutput(projectId, agentId);
    const runtime = runtimeFor(projectId);
    await runtime
      .sandboxFor?.({ ...agent })
      ?.stop({ ...agent })
      .catch((error: unknown) => {
        logger.warn({ err: error, projectId, agentId }, "could not stop a stopped agent's sandbox");
      });
    await runtime.sessionHost.kill(agentId).catch((error: unknown) => {
      logger.warn({ err: error, projectId, agentId }, "could not end a stopped agent's session");
    });
    logger.info({ projectId, agentId }, "agent stopped by the user");
    const row = project.engine.state("agents")[agentId];
    if (row === undefined) throw new HqError("INTERNAL", `Agent ${agentId} vanished`);
    return toAgentView(row);
  };

  /** `reachLead` (ADR 0039), queued; never throws (a failure is logged). */
  const reachLeadQueued = (projectId: string): Promise<void> =>
    queued(projectId, async () => {
      if (stopping || lookup(projectId) === undefined) return;
      if (registry.get(projectId).status !== "active") return;
      const project = registry.runtime(projectId);
      const lead = Object.values(project.engine.state("agents")).find(
        (a) => a.role === "lead" && a.status !== "stopped",
      );
      if (lead === undefined) return;
      const runtime = runtimeFor(projectId);
      if (await runtime.sessionHost.isAlive(lead.id)) {
        // A busy lead reads its messages at its next stop.
        if (lead.status === "idle") runtime.sessionHost.write(lead.id, WAKE_NUDGE);
        return;
      }
      if (deps.canStartAgents?.() === false) return;
      if (machineMax - machineRunning(registry, wiredProjects()) <= 0) return;
      await startAgentNow(projectId, lead.id, leadStartPrompt(project));
    }).catch((error: unknown) => {
      logger.warn({ err: error, projectId }, "could not reach the lead");
    });

  /**
   * Reverts a done task (§1.12 "Revert task", ADR 0033 §4): the provider opens a revert PR for its merged
   * PR (with the user's rate reserve), and the task goes back to `todo`.
   */
  const revertTaskNow = async (
    projectId: string,
    taskId: string,
  ): Promise<{ revertPrNumber: number }> => {
    const project = registry.runtime(projectId);
    const task = project.engine.state("tasks")[taskId];
    if (task === undefined)
      throw new HqError("NOT_FOUND", `No task ${taskId} in project ${projectId}`);
    if (task.status !== "done" || task.prNumber === undefined) {
      throw new HqError(
        "CONFLICT",
        `Task ${taskId} is ${task.status}; only a done task with a merged PR can be reverted`,
      );
    }
    if (task.origin === "setup-test-run") {
      // Reverting would send the lead to add the line again (ADR 0067).
      throw new HqError("CONFLICT", "The setup test run is not reverted", {
        fix: "Remove the line from README.md yourself if you do not want it.",
      });
    }
    const provider = runtimeFor(projectId).provider;
    const revert = await (provider.forUserAction?.() ?? provider).revert(task.prNumber);
    const current = project.engine.state("tasks")[taskId];
    if (current?.status !== "done") {
      throw new HqError(
        "CONFLICT",
        `Task ${taskId} changed while the revert was opened (PR #${String(revert.number)})`,
      );
    }
    append(project, [
      {
        type: "task.reverted",
        taskId: current.id,
        prNumber: task.prNumber,
        revertPrNumber: revert.number,
      },
      {
        type: "task.status",
        taskId: current.id,
        from: "reverted",
        to: "todo",
        reason: "reverted by the user",
      },
      // The revert PR reaches the default branch like any other: the user merges it (approval 3), and
      // the task is not assigned again until then (ADR 0042, OQ-23).
      {
        type: "pr.opened",
        prNumber: revert.number,
        branch: revert.branch,
        title: revert.title,
        headSha: revert.headSha,
      },
      {
        type: "action.created",
        actionId: newOpaqueId("act"),
        kind: "merge",
        title: `Merge the revert of [${current.id}] ${current.title}`.slice(0, 200),
        taskId: current.id,
        prNumber: revert.number,
        // The head the revert was opened with: only that is merged (ADR 0042).
        ref: `revert:${current.id}:${revert.headSha}`,
      },
    ]);
    return { revertPrNumber: revert.number };
  };

  const wiredProjects = (): string[] =>
    registry.list().flatMap((project) => (lookup(project.id) === undefined ? [] : [project.id]));

  // Autopilot merge (OQ-37, ADR 0086): after each poll's reconcile, inside the project's queue.
  const autoMerger = createAutoMerger({
    registry,
    logger,
    prDiff: (projectId, prNumber) => supervisor.prDiff(projectId, prNumber),
    merge: (projectId, actionId, head) =>
      resolveMergeNow(projectId, actionId, "approve", head, "autopilot"),
  });

  const supervisor: AgentSupervisor = {
    isWired: (projectId) => lookup(projectId) !== undefined,
    recoveryError: (projectId) => pendingRecovery.get(projectId)?.error,
    machineMax,
    startAgent: (projectId, agentId, prompt) =>
      queued(projectId, () => startAgentNow(projectId, agentId, prompt)),
    wake: (projectId, agentId) => {
      const runtime = lookup(projectId);
      if (runtime === undefined || stopping) return;
      // A paused project's agents stay still (§1.4); its messages wait for the resume (ADR 0073).
      if (registry.get(projectId).status !== "active") return;
      const agent = registry.runtime(projectId).engine.state("agents")[agentId];
      if (agent?.status !== "idle") return;
      runtime.sessionHost
        .isAlive(agentId)
        .then((alive) => {
          if (alive) runtime.sessionHost.write(agentId, WAKE_NUDGE);
        })
        .catch((error: unknown) => {
          logger.warn({ err: error, projectId, agentId }, "could not wake agent");
        });
    },
    reachLead: (projectId) => reachLeadQueued(projectId),
    stopAgent: async (projectId, agentId) => {
      const view = await queued(projectId, () => stopAgentNow(projectId, agentId));
      await reachLeadQueued(projectId);
      return view;
    },
    reconcile: (projectId) => queued(projectId, () => reconcileNow(projectId)),
    recover: (projectId) => queued(projectId, () => runRecovery(projectId)),
    resolveMerge: (projectId, actionId, decision, expectedHead) =>
      queued(projectId, () => resolveMergeNow(projectId, actionId, decision, expectedHead)),
    async prDiff(projectId, prNumber) {
      if (lookup(projectId) === undefined) {
        throw new HqError("CONFLICT", "No agents or git provider are connected for this project", {
          fix: "Start the project's agents (npx kdsah-hq start) so HQ can read its pull requests.",
        });
      }
      const row = registry.runtime(projectId).engine.state("pullRequests")[String(prNumber)];
      if (row === undefined) {
        throw new HqError("NOT_FOUND", `HQ knows no pull request #${String(prNumber)} here`);
      }
      const key = `${projectId}/${String(prNumber)}/${row.headSha}`;
      const cached = diffCache.get(key);
      if (cached !== undefined) {
        // Most recently used last.
        diffCache.delete(key);
        diffCache.set(key, cached);
        return cached;
      }
      const runtime = runtimeFor(projectId);
      const provider = runtime.provider.forUserAction?.() ?? runtime.provider;
      const diff = provider.diff(prNumber, row.headSha);
      diffCache.set(key, diff);
      while (diffCache.size > DIFF_CACHE_SIZE) {
        const oldest = diffCache.keys().next().value;
        if (oldest === undefined) break;
        diffCache.delete(oldest);
      }
      diff.catch(() => {
        if (diffCache.get(key) === diff) diffCache.delete(key);
      });
      return diff;
    },
    startPolling() {
      // A start that finishes after shutdown began (recovery still running) must not arm timers.
      if (stopping) return;
      poller ??= setInterval(() => {
        for (const projectId of wiredProjects()) {
          const recovering = pendingRecovery.has(projectId);
          void onceQueued(projectId, "poll", async () => {
            const pending = pendingRecovery.get(projectId);
            if (pending === undefined) {
              await reconcileNow(projectId);
              await autoMerger.run(projectId);
              return;
            }
            if (Date.now() < pending.nextAt) return; // backing off
            await runRecovery(projectId);
            logger.info({ projectId }, "recovery completed on retry");
          })?.catch((error: unknown) => {
            if (!stopping) {
              const what = recovering ? "recovery" : "PR reconcile";
              logger.warn({ err: error, projectId }, `${what} failed; will retry`);
            }
          });
        }
      }, pollMs);
      poller.unref();
      // The scheduler is local: it ticks on its own (§2.5 "every 5 s"), so a failing git host never stops
      // assignment and a slow one delays it by at most the reconcile already queued. Projects still
      // recovering wait for their recovery.
      scheduler ??= setInterval(() => {
        for (const projectId of wiredProjects()) {
          if (pendingRecovery.has(projectId)) continue;
          void onceQueued(projectId, "tick", async () => {
            // Questions the lead let wait too long go to the user (ADR 0087), even when assigning fails.
            const runtime = registry.runtime(projectId);
            const woken = passStaleQuestions(
              runtime,
              runtime.clock.now(),
              (body) => (body.length <= 200 ? body : `${body.slice(0, 199)}…`),
              (error, agentId) => {
                logger.warn({ err: error, projectId, agentId }, "could not pass a question on");
              },
            );
            for (const agentId of woken) supervisor.wake(projectId, agentId);
            await assignNow(projectId);
          })?.catch((error: unknown) => {
            if (!stopping) logger.warn({ err: error, projectId }, "scheduling failed; will retry");
          });
        }
      }, wiring.scheduleMs ?? 5_000);
      scheduler.unref();
      // The watchdog (§2.5 "every 60 s").
      watchdogTimer ??= setInterval(() => {
        for (const projectId of wiredProjects()) {
          if (pendingRecovery.has(projectId)) continue;
          void onceQueued(projectId, "watchdog", async () => {
            await resumeRateLimitedNow(projectId);
            await watchdogNow(projectId);
          })?.catch((error: unknown) => {
            if (!stopping) logger.warn({ err: error, projectId }, "watchdog pass failed");
          });
        }
      }, wiring.watchdogMs ?? 60_000);
      watchdogTimer.unref();
      // Sleep (§1.12): a clock gap means the machine slept; every project runs its recovery pass.
      lastClock = Date.now();
      clockTimer ??= setInterval(checkClock, wiring.clockMs ?? 15_000);
      clockTimer.unref();
    },
    detectRateLimit(projectId, agentId, hook, payload) {
      if (lookup(projectId) === undefined || stopping) return;
      void queued(projectId, () => {
        detectRateLimitNow(projectId, agentId, hook, payload);
        return Promise.resolve();
      }).catch((error: unknown) => {
        logger.warn({ err: error, projectId, agentId }, "could not check for a rate limit");
      });
    },
    revertTask: (projectId, taskId) => queued(projectId, () => revertTaskNow(projectId, taskId)),
    recordUsage(projectId, agentId, transcriptPath, sessionId) {
      if (lookup(projectId) === undefined || stopping) return;
      void queued(projectId, () =>
        recordUsageNow(projectId, agentId, transcriptPath, sessionId),
      ).catch((error: unknown) => {
        logger.warn({ err: error, projectId, agentId }, "could not record usage");
      });
    },
    async emergencyStop(projectId) {
      const targets = projectId === undefined ? wiredProjects() : [projectId];
      const stopped: string[] = [];
      const failed: string[] = [];
      for (const id of targets) {
        // Recorded and paused first, synchronously: nothing is scheduled from here on.
        registry
          .runtime(id)
          .store.append(
            { type: "emergency.stop", scope: projectId === undefined ? "all" : "project" },
            { actor: "user" },
          );
        registry.pause(id, "emergency");
        const project = registry.runtime(id);
        for (const agent of Object.values(project.engine.state("agents"))) {
          if (agent.status !== "stopped") revoke(project, id, agent.id, "project");
        }
      }
      const results = await Promise.allSettled(
        targets.map((id) => queued(id, () => stopProjectNow(id))),
      );
      results.forEach((r, i) => {
        const id = targets[i] ?? "";
        if (r.status === "fulfilled") stopped.push(id);
        else {
          failed.push(id);
          logger.warn({ err: r.reason as unknown, projectId: id }, "emergency stop incomplete");
        }
      });
      return { stopped, failed };
    },

    async pause(projectId) {
      const { id } = registry.get(projectId);
      // Paused again: the pause and its reason stay as they are, but whatever still runs is stopped.
      if (registry.get(id).status === "active") registry.pause(id);
      const project = registry.runtime(id);
      for (const agent of Object.values(project.engine.state("agents"))) {
        const alreadyRevoked = agent.status === "offline" && agent.reason === "project";
        if (agent.status !== "stopped" && !alreadyRevoked) revoke(project, id, agent.id, "project");
      }
      await queued(id, () => stopProjectNow(id));
    },

    resumed(projectId) {
      if (lookup(projectId) === undefined || stopping) return;
      void queued(projectId, () => runRecovery(projectId)).catch((error: unknown) => {
        if (!stopping)
          logger.warn({ err: error, projectId }, "recovery after resume failed; will retry");
      });
    },

    async stopAll() {
      const results = await Promise.allSettled(
        wiredProjects().map((projectId) => queued(projectId, () => stopProjectNow(projectId))),
      );
      let allStopped = true;
      for (const r of results) {
        if (r.status === "rejected") {
          allStopped = false;
          logger.warn({ err: r.reason as unknown }, "could not stop a project's agents");
        }
      }
      return { allStopped };
    },
    async agentsAlive() {
      for (const projectId of wiredProjects()) {
        try {
          const runtime = runtimeFor(projectId);
          for (const agent of Object.values(registry.runtime(projectId).engine.state("agents"))) {
            if (await runtime.sessionHost.isAlive(agent.id)) return true;
          }
        } catch (error: unknown) {
          logger.warn(
            { err: error, projectId },
            "could not tell whether agents run; assuming they do",
          );
          return true;
        }
      }
      return false;
    },
    providerFor: (projectId) => {
      try {
        return lookup(projectId)?.provider;
      } catch (error: unknown) {
        logger.warn({ err: error, projectId }, "could not set up the project's agents");
        return undefined;
      }
    },
    sessionHostFor: (projectId) => {
      try {
        return lookup(projectId)?.sessionHost;
      } catch (error: unknown) {
        logger.warn({ err: error, projectId }, "could not set up the project's agents");
        return undefined;
      }
    },
    async stop() {
      stopping = true;
      // Timers first, synchronously: nothing may tick once shutdown has begun.
      if (poller !== undefined) clearInterval(poller);
      poller = undefined;
      if (scheduler !== undefined) clearInterval(scheduler);
      scheduler = undefined;
      if (watchdogTimer !== undefined) clearInterval(watchdogTimer);
      watchdogTimer = undefined;
      if (clockTimer !== undefined) clearInterval(clockTimer);
      clockTimer = undefined;
      for (const dispose of outputFeeds.values()) dispose();
      outputFeeds.clear();
      outputSinceStop.clear();
      // Running checks end with HQ: none may outlive it and race the next run in the same clone.
      const runs = [...checksRuns.values()];
      for (const run of runs) run.controller.abort();
      for (const runtime of runtimes.values()) runtime.gateRunner.close?.();
      await Promise.allSettled(runs.map((run) => run.done));
      checksRetry.clear();
      await Promise.allSettled([...queues.values()]);
      await Promise.resolve(wiring.close?.()).catch((error: unknown) => {
        logger.warn({ err: error }, "agent wiring did not close cleanly");
      });
      // Hosts whose sessions live in this process (node-pty) end them now, and say so (§1.6).
      await Promise.allSettled(
        wiredProjects().map(async (projectId) => {
          const runtime = lookup(projectId);
          if (runtime === undefined || runtime.sessionHost.survivesRestart) return;
          const project = registry.runtime(projectId);
          // In parallel: each kill may take seconds, and shutdown should not add them up.
          await Promise.allSettled(
            Object.values(project.engine.state("agents")).map(async (agent) => {
              if (!(await runtime.sessionHost.isAlive(agent.id))) return;
              await runtime.sessionHost.kill(agent.id).catch((error: unknown) => {
                logger.warn({ err: error, projectId, agentId: agent.id }, "could not stop agent");
              });
              revoke(project, projectId, agent.id, "session_lost");
            }),
          );
        }),
      );
    },
  };
  return supervisor;
};
