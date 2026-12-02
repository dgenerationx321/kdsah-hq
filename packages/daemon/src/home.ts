import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/** Paths under `~/.kdsah-hq` (§1.4). Machine and secret state lives here, never in the repo. */
export interface HqHome {
  root: string;
  daemonJson: string;
  daemonLock: string;
  globalDb: string;
  logsDir: string;
  projectsDir: string;
  projectDir(projectId: string): string;
  projectDb(projectId: string): string;
  projectLogsDir(projectId: string): string;
  agentsDir(projectId: string): string;
  /** Third-party skills, pinned by commit and shared by every project (§1.10.1). */
  skillsCacheDir: string;
}

/** `KDSAH_HQ_HOME` overrides the location (tests, multiple installs); default `~/.kdsah-hq`. */
export const resolveHome = (env: NodeJS.ProcessEnv = process.env): HqHome => {
  const root = env.KDSAH_HQ_HOME ?? join(homedir(), ".kdsah-hq");
  const projectsDir = join(root, "projects");
  const projectDir = (id: string): string => join(projectsDir, id);
  return {
    root,
    daemonJson: join(root, "daemon.json"),
    daemonLock: join(root, "daemon.lock"),
    globalDb: join(root, "global.db"),
    logsDir: join(root, "logs"),
    projectsDir,
    projectDir,
    projectDb: (id) => join(projectDir(id), "project.db"),
    projectLogsDir: (id) => join(projectDir(id), "logs"),
    agentsDir: (id) => join(projectDir(id), "agents"),
    skillsCacheDir: join(root, "skills-cache"),
  };
};

/** Creates the home folders; owner-only on POSIX because they hold tokens and databases. */
export const ensureHome = (home: HqHome): void => {
  for (const dir of [home.root, home.logsDir, home.projectsDir]) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
};
