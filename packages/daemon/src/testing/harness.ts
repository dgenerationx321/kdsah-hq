import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { Writable } from "node:stream";
import { runGit } from "@kdsah-hq/adapters-git";
import { resolveHome, type HqHome } from "../home.js";
import { startDaemon, type RunningDaemon, type StartDaemonOptions } from "../lifecycle/daemon.js";
import { createMemorySecretStore } from "../secrets/keychain.js";
import { makeTempDir } from "../storage/sqlite/test-helpers.js";

/** Test harness: temp homes, real git repos and running daemons, all cleaned up by `cleanup()`. */
export const createHarness = () => {
  const cleanups: (() => void | Promise<void>)[] = [];
  const temp = makeTempDir();
  let counter = 0;
  const next = (prefix: string): string => {
    counter += 1;
    return join(temp.dir, `${prefix}-${String(counter)}`);
  };

  const silent = (): Writable =>
    new Writable({
      write(_chunk: unknown, _encoding, done) {
        done();
      },
    });

  return {
    home(): HqHome {
      return resolveHome({ KDSAH_HQ_HOME: next("home") });
    },

    /** A git repo with one commit; `name` becomes the folder name (and the id's slug). */
    async repo(name: string, remote?: string): Promise<string> {
      const dir = join(next("repos"), name);
      mkdirSync(dir, { recursive: true });
      const git = (args: string[]) => runGit(args, { cwd: dir });
      await git(["init", "--initial-branch", "main"]);
      await git([
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@example.com",
        "commit",
        "--allow-empty",
        "-m",
        "init",
      ]);
      if (remote !== undefined) await git(["remote", "add", "origin", remote]);
      return dir;
    },

    async daemon(home: HqHome, options: Partial<StartDaemonOptions> = {}): Promise<RunningDaemon> {
      const daemon = await startDaemon({
        home,
        version: "0.1.0",
        port: 0,
        logStream: silent(),
        // Tests never touch the OS keychain unless they opt in.
        secretStore: createMemorySecretStore(),
        ...options,
      });
      cleanups.push(() => daemon.stop("test cleanup"));
      return daemon;
    },

    api(
      daemon: RunningDaemon,
      path: string,
      init: { method?: string; body?: unknown; token?: string } = {},
    ) {
      return fetch(`${daemon.url}${path}`, {
        method: init.method ?? (init.body === undefined ? "GET" : "POST"),
        headers: {
          authorization: `Bearer ${init.token ?? daemon.localToken}`,
          ...(init.body === undefined ? {} : { "content-type": "application/json" }),
        },
        ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
      });
    },

    defer(step: () => void | Promise<void>): void {
      cleanups.push(step);
    },

    async cleanup(): Promise<void> {
      for (const step of cleanups.splice(0).reverse()) await step();
      temp.cleanup();
    },
  };
};

export type Harness = ReturnType<typeof createHarness>;
