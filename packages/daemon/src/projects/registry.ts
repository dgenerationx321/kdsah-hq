import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { asc, desc, eq } from "drizzle-orm";
import { defaultBranch, originUrl, repoRoot } from "@kdsah-hq/adapters-git";
import {
  HqError,
  parseProjectJson,
  PROJECT_JSON_PATH,
  ProjectJsonSchema,
  type Clock,
  type Logger,
  type ProjectId,
  type ProjectJson,
  type ProjectSettings,
  type ProjectSummary,
  type RegisterProjectBody,
} from "@kdsah-hq/shared";
import type { HqHome } from "../home.js";
import type { GlobalDb } from "../storage/global/open-global-db.js";
import { projects } from "../storage/global/schema.js";
import {
  detectProvider,
  mintProjectId,
  mintProjectIdNamed,
  remoteKey,
  stripCredentials,
} from "./identity.js";
import { openProjectRuntime, type ProjectRuntime } from "./runtime.js";
import { ensureSettings } from "./settings.js";

type ProjectRow = typeof projects.$inferSelect;

export type RegisterOutcome =
  | { kind: "created"; project: ProjectSummary }
  | { kind: "existing"; project: ProjectSummary }
  | { kind: "conflict"; existing: ProjectSummary; reason: "same-id" | "same-remote" };

export interface RegisterAs {
  name: string;
  id?: ProjectId;
}

export interface ProjectRegistry {
  list(): ProjectSummary[];
  get(id: string): ProjectSummary;
  /**
   * The project's committed `project.json` (§2.6: checks, mode, limits), read from its folder on each
   * call so an edit takes effect; undefined when missing or invalid (callers use the defaults). Mode and
   * limits come from the project's settings in the event log once it has them (OQ-28, ADR 0043), also
   * while the file is broken: a damaged file never drops a budget.
   */
  config(id: string): ProjectJson | undefined;
  /** The project's settings (ADR 0043), seeded from its files on first use; undefined while unreadable. */
  settings(id: string): ProjectSettings | undefined;
  runtime(id: string): ProjectRuntime;
  /**
   * Registers a repository folder. `as` names a project whose folder name means nothing (a clone kept
   * in HQ's home at `projects/<id>/main`, ADR 0064): its name, and the id to use when the folder has no
   * committed `project.json`.
   */
  register(body: RegisterProjectBody, as?: RegisterAs): Promise<RegisterOutcome>;
  /** Pauses the project; `reason` is recorded with `project.paused` (default: the user). */
  pause(id: string, reason?: "user" | "emergency" | "budget"): ProjectSummary;
  resume(id: string): ProjectSummary;
  /**
   * Calls `fn` with each project's runtime as it opens (a new project opens as it is registered), so a
   * watcher misses none of its events. Returns the unsubscribe.
   */
  onOpen(fn: (projectId: string, runtime: ProjectRuntime) => void): () => void;
  closeAll(): void;
}

const summary = (row: ProjectRow): ProjectSummary => ({
  id: row.id,
  name: row.name,
  repoRoot: row.repoRoot,
  ...(row.remoteUrl === null ? {} : { remoteUrl: row.remoteUrl }),
  ...(row.provider === null ? {} : { provider: row.provider }),
  status: row.status,
  priority: row.priority,
  createdAt: row.createdAt,
});

const writeProjectJson = (root: string, config: ProjectJson): void => {
  const path = join(root, PROJECT_JSON_PATH);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(ProjectJsonSchema.parse(config), null, 2)}\n`);
};

const readProjectJson = (root: string): ProjectJson | undefined => {
  const path = join(root, PROJECT_JSON_PATH);
  return existsSync(path) ? parseProjectJson(readFileSync(path, "utf8")) : undefined;
};

const samePath = (a: string, b: string): boolean =>
  process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;

/**
 * The project registry (§1.4): stable ids in a committed `project.json`, one row per project in
 * global.db, and one lazily opened runtime per project.
 */
export const createProjectRegistry = (deps: {
  home: HqHome;
  globalDb: GlobalDb;
  clock: Clock;
  logger: Logger;
  snapshotEvery?: number;
}): ProjectRegistry => {
  const { home, globalDb, clock, logger } = deps;
  const db = globalDb.db;
  const runtimes = new Map<string, ProjectRuntime>();
  const openListeners = new Set<(projectId: string, runtime: ProjectRuntime) => void>();
  /** `project.json` per project as last read: its text and what it parsed to (undefined: none/invalid). */
  const configs = new Map<string, { text: string | undefined; value: ProjectJson | undefined }>();

  const row = (id: string): ProjectRow | undefined =>
    db.select().from(projects).where(eq(projects.id, id)).get();

  const requireRow = (id: string): ProjectRow => {
    const found = row(id);
    if (found === undefined) {
      throw new HqError("NOT_FOUND", `No project with id ${id}`, {
        fix: "List projects with: npx kdsah-hq list",
      });
    }
    return found;
  };

  const runtime = (id: string): ProjectRuntime => {
    requireRow(id);
    let open = runtimes.get(id);
    if (open === undefined) {
      open = openProjectRuntime({
        home,
        projectId: id,
        clock,
        logger,
        ...(deps.snapshotEvery === undefined ? {} : { snapshotEvery: deps.snapshotEvery }),
      });
      runtimes.set(id, open);
      // A project registered before ADR 0043 gets its settings from its files once, when it opens; a
      // new one is seeded right after `project.created` (create()).
      if (open.lastEventId() > 0) ensureSettings(open, requireRow(id).repoRoot);
      for (const fn of openListeners) {
        try {
          fn(id, open);
        } catch (error) {
          logger.warn({ err: error, projectId: id }, "a project watcher failed");
        }
      }
    }
    return open;
  };

  /** The branch of the last valid `project.json` per project, for a config built while it is broken. */
  const lastBranch = new Map<string, string>();

  /** `project.json` as committed in the user's checkout, parsed once per content. */
  const fileConfig = (id: string): ProjectJson | undefined => {
    // Read on every scheduler tick: parsed once per file content, and a broken file warns once
    // (not on every tick) until it changes.
    const path = join(requireRow(id).repoRoot, PROJECT_JSON_PATH);
    let text: string | undefined;
    try {
      text = readFileSync(path, "utf8");
    } catch {
      text = undefined;
    }
    const hit = configs.get(id);
    if (hit !== undefined && hit.text === text) return hit.value;
    let value: ProjectJson | undefined;
    try {
      value = text === undefined ? undefined : parseProjectJson(text);
    } catch (error) {
      logger.warn(
        { err: error, projectId: id },
        "project.json is not valid; using defaults until it is fixed",
      );
      value = undefined;
    }
    if (value !== undefined) lastBranch.set(id, value.defaultBranch);
    configs.set(id, { text, value });
    return value;
  };

  const settingsOf = (id: string): ProjectSettings | undefined =>
    ensureSettings(runtime(id), requireRow(id).repoRoot)?.settings;

  const create = (input: {
    root: string;
    config: ProjectJson;
    remote: string | undefined;
    /** False when registering a committed project.json as-is: never dirty the user's tree. */
    writeFile: boolean;
  }): ProjectSummary => {
    const { root, config, remote } = input;
    if (input.writeFile) writeProjectJson(root, config);
    const createdAt = clock.now().toISOString();
    db.insert(projects)
      .values({
        id: config.id,
        name: config.name,
        repoRoot: root,
        remoteUrl: remote ?? null,
        provider: config.provider?.kind ?? null,
        createdAt,
      })
      .run();
    runtime(config.id).store.append(
      {
        type: "project.created",
        projectId: config.id,
        name: config.name,
        repoRoot: root,
        ...(remote === undefined ? {} : { remoteUrl: remote }),
        ...(config.provider === undefined ? {} : { provider: config.provider.kind }),
        defaultBranch: config.defaultBranch,
      },
      { actor: "user" },
    );
    ensureSettings(runtime(config.id), root);
    logger.info({ projectId: config.id, repoRoot: root }, "project registered");
    return summary(requireRow(config.id));
  };

  const newConfig = (
    root: string,
    id: string,
    remote: string | undefined,
    branch: string,
    name = basename(root),
  ): ProjectJson => {
    const provider = remote === undefined ? undefined : detectProvider(remote);
    return {
      version: 1,
      id: id as ProjectJson["id"],
      name,
      ...(provider === undefined ? {} : { provider }),
      defaultBranch: branch,
      checks: {},
      mode: "copilot",
      limits: { maxParallel: 3, maxGateRounds: 3, allowedOnDemandRoles: [] },
    };
  };

  let queue: Promise<unknown> = Promise.resolve();

  const registerNow = async (
    body: RegisterProjectBody,
    as: RegisterAs | undefined,
  ): Promise<RegisterOutcome> => {
    const mint = (root: string): ProjectId =>
      as === undefined ? mintProjectId(root) : mintProjectIdNamed(as.name);
    // All git reads first; everything after them is synchronous, so nothing can interleave.
    const root = await repoRoot(body.path);
    const rawRemote = await originUrl(root);
    const remote = rawRemote === undefined ? undefined : stripCredentials(rawRemote);
    const branch = await defaultBranch(root);

    const existingConfig = readProjectJson(root);
    const all = db.select().from(projects).all();

    // This folder is already a project on this machine: that wins over whatever the file says now
    // (deleted by git clean, never committed, or edited), so one folder never becomes two projects.
    const atRoot = all.find((p) => samePath(p.repoRoot, root));
    if (atRoot !== undefined) {
      if (existingConfig?.id !== atRoot.id) {
        const restored =
          existingConfig === undefined
            ? newConfig(root, atRoot.id, remote, branch)
            : { ...existingConfig, id: atRoot.id as ProjectJson["id"] };
        writeProjectJson(root, restored);
        logger.warn(
          { projectId: atRoot.id, repoRoot: root },
          "project.json restored for registered folder",
        );
      }
      return { kind: "existing", project: summary(atRoot) };
    }

    if (existingConfig !== undefined) {
      const known = row(existingConfig.id);
      if (known === undefined) {
        // A committed project.json this machine has not seen yet: register under the same id.
        return {
          kind: "created",
          project: create({ root, config: existingConfig, remote, writeFile: false }),
        };
      }
      // Second clone carrying the committed file (§1.4): ask unless the caller chose.
      if (body.onRemoteExists === "open-existing")
        return { kind: "existing", project: summary(known) };
      if (body.onRemoteExists !== "create-new") {
        return { kind: "conflict", existing: summary(known), reason: "same-id" };
      }
      const config = { ...existingConfig, id: as?.id ?? mint(root) };
      return { kind: "created", project: create({ root, config, remote, writeFile: true }) };
    }

    if (remote !== undefined) {
      const key = remoteKey(remote);
      const sameRemote = all.find((p) => p.remoteUrl !== null && remoteKey(p.remoteUrl) === key);
      if (sameRemote !== undefined && body.onRemoteExists === "open-existing") {
        return { kind: "existing", project: summary(sameRemote) };
      }
      if (sameRemote !== undefined && body.onRemoteExists !== "create-new") {
        return { kind: "conflict", existing: summary(sameRemote), reason: "same-remote" };
      }
    }

    const config = newConfig(root, as?.id ?? mint(root), remote, branch, as?.name);
    return { kind: "created", project: create({ root, config, remote, writeFile: true }) };
  };

  const setStatus = (
    id: string,
    status: "active" | "paused",
    reason: "user" | "emergency" | "budget" = "user",
  ): ProjectSummary => {
    const current = requireRow(id);
    if (current.status === status) return summary(current);
    runtime(id).store.append(
      status === "paused" ? { type: "project.paused", reason } : { type: "project.resumed" },
      { actor: "user" },
    );
    db.update(projects).set({ status }).where(eq(projects.id, id)).run();
    return summary(requireRow(id));
  };

  return {
    list: () =>
      db
        .select()
        .from(projects)
        .orderBy(desc(projects.priority), asc(projects.createdAt))
        .all()
        .map(summary),
    get: (id) => summary(requireRow(id)),
    config: (id) => {
      const file = fileConfig(id);
      const settings = settingsOf(id);
      if (settings === undefined) return file;
      if (file !== undefined) return { ...file, mode: settings.mode, limits: settings.limits };
      // The file is missing or broken: identity from the registry, the rest from the settings.
      const project = requireRow(id);
      return {
        version: 1,
        id: project.id as ProjectJson["id"],
        name: project.name,
        defaultBranch: lastBranch.get(id) ?? "main",
        checks: {},
        mode: settings.mode,
        limits: settings.limits,
      };
    },
    settings: settingsOf,
    runtime,

    register(body, as) {
      // One registration at a time: overlapping calls for the same folder (double click, CLI + UI)
      // must not both mint an id.
      const run = queue.then(() => registerNow(body, as));
      queue = run.catch(() => undefined);
      return run;
    },

    pause: (id, reason) => setStatus(id, "paused", reason),
    resume: (id) => setStatus(id, "active"),

    onOpen(fn) {
      openListeners.add(fn);
      return () => {
        openListeners.delete(fn);
      };
    },
    closeAll() {
      for (const open of runtimes.values()) open.close();
      runtimes.clear();
    },
  };
};
