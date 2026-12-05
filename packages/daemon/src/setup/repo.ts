import { randomBytes } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { gitAuthEnv, noCredentialHelper, runGit } from "@kdsah-hq/adapters-git";
import {
  HqError,
  parseProjectJson,
  PROJECT_JSON_PATH,
  type AccountSummary,
  type ProjectId,
  type SetupCloneBody,
  type SetupNewBody,
} from "@kdsah-hq/shared";
import type { AccountRepository } from "../accounts/repository.js";
import { accountFor, hostOf, httpsCloneUrl } from "../accounts/select.js";
import type { ProviderFactory } from "../git/providers.js";
import type { HqHome } from "../home.js";
import { mintProjectIdNamed, remoteKey } from "../projects/identity.js";
import type { ProjectRegistry, RegisterOutcome } from "../projects/registry.js";

/** A clone may take a while (a big repository over a slow line). */
const CLONE_TIMEOUT_MS = 10 * 60_000;

export interface RepoSetupDeps {
  home: HqHome;
  registry: ProjectRegistry;
  accounts: AccountRepository;
  providers: ProviderFactory;
  /**
   * Tests only: clone from a local path (a bare repository) instead of an https address. Never set by
   * `main.ts`.
   */
  allowLocalRemotes?: boolean;
}

/** The https host an account's token is for: github.com, or the GitLab instance's. */
const hostOfAccount = (account: AccountSummary): string | undefined =>
  account.provider === "github"
    ? "github.com"
    : account.provider === "gitlab"
      ? hostOf(account.baseUrl, "gitlab.com")
      : undefined;

/** A token never goes to a host it is not for. */
const requireHost = (account: AccountSummary, host: string): void => {
  if (hostOfAccount(account) !== host.toLowerCase()) {
    throw new HqError("VALIDATION_FAILED", `That token is not for ${host}`, {
      fix: `Pick a token connected for ${host}, or paste an address on the token's own host.`,
    });
  }
};

/** A GitHub or GitLab token connected for every project (a project's own token stays its own). */
const sharedToken = (all: AccountSummary[], accountId: string): AccountSummary => {
  const account = all.find((a) => a.id === accountId);
  if (
    account?.kind !== "pat" ||
    account.projectId !== undefined ||
    (account.provider !== "github" && account.provider !== "gitlab")
  ) {
    throw new HqError(
      "NOT_FOUND",
      "That account is not a GitHub or GitLab token for every project",
      {
        fix: "Pick a token connected for every project, or connect one in the wizard's repo step.",
      },
    );
  }
  return account;
};

/** The token environment for one host's account, or none (a public repository). */
const authFor = async (
  accounts: AccountRepository,
  account: AccountSummary | undefined,
  origin: string,
): Promise<Record<string, string>> => {
  if (account === undefined || (account.provider !== "github" && account.provider !== "gitlab")) {
    return {};
  }
  const token = await accounts.secretOf(account.id);
  return token === undefined ? {} : gitAuthEnv({ origin, provider: account.provider, token });
};

/** A local path allowed in tests only (never an address). */
const isLocal = (deps: RepoSetupDeps, url: string): boolean =>
  deps.allowLocalRemotes === true && !/^[a-z][a-z0-9+.-]*:\/\//iu.test(url);

/** The repository's name from its address: `https://github.com/acme/shop.git` → `shop`. */
const repoNameOf = (path: string): string =>
  path
    .replace(/\.git$/u, "")
    .split("/")
    .filter((p) => p !== "")
    .at(-1) ?? "project";

/** Windows may hold a fresh `.git` folder for a moment (antivirus, indexer): try the move again. */
const moveWithRetry = async (from: string, to: string): Promise<void> => {
  for (let attempt = 0; ; attempt += 1) {
    try {
      renameSync(from, to);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (attempt >= 5 || (code !== "EPERM" && code !== "EBUSY" && code !== "EACCES")) throw error;
      await new Promise((resolve) => setTimeout(resolve, 100 * 2 ** attempt));
    }
  }
};

/**
 * Clones a repository into HQ's home and registers it (§1.11 "Paste a URL: HQ clones it to
 * `~/.kdsah-hq/projects/<id>/main`", ADR 0064). The token goes to git through the environment only
 * (never the arguments, `.git/config` or a log line), only to its own host over https, and the clone's
 * `origin` stays the clean https address. A repository whose committed `project.json` or remote is
 * already a project here is the same conflict as registering a second local copy (§1.4); answering
 * "open the existing one" never leaves a second copy behind.
 */
export const cloneRepository = async (
  deps: RepoSetupDeps,
  body: SetupCloneBody,
): Promise<RegisterOutcome> => {
  const { home, registry, accounts } = deps;
  const local = isLocal(deps, body.url);
  const target = local ? undefined : httpsCloneUrl(body.url);
  if (!local && target === undefined) {
    throw new HqError("VALIDATION_FAILED", "HQ clones https (or SSH) addresses only", {
      fix: "Paste the repository's https address, e.g. https://github.com/acme/shop",
    });
  }
  const url = target?.url ?? body.url;
  const name = repoNameOf(target?.path ?? body.url.replace(/\\/gu, "/"));

  // The same remote as a project here: the same question as a second local copy (§1.4), asked (or
  // answered with the existing project) before anything is cloned.
  if (body.onRemoteExists !== "create-new") {
    const key = remoteKey(url);
    const same = registry
      .list()
      .find((p) => p.remoteUrl !== undefined && remoteKey(p.remoteUrl) === key);
    if (same !== undefined) {
      return body.onRemoteExists === "open-existing"
        ? { kind: "existing", project: same }
        : { kind: "conflict", existing: same, reason: "same-remote" };
    }
  }

  let account: AccountSummary | undefined;
  if (target !== undefined) {
    const all = await accounts.list();
    if (body.accountId !== undefined) {
      account = sharedToken(all, body.accountId);
      requireHost(account, target.host);
    } else {
      account = accountFor(
        all.filter((a) => a.projectId === undefined),
        "",
        target.host,
      );
    }
  }

  const projectsDir = dirname(home.projectDir("x"));
  mkdirSync(projectsDir, { recursive: true });
  const staging = join(projectsDir, `.clone-${randomBytes(6).toString("hex")}`);
  const origin = target === undefined ? undefined : `https://${target.host}`;
  try {
    await runGit([...noCredentialHelper(origin), "clone", "--quiet", "--", url, staging], {
      cwd: projectsDir,
      env: origin === undefined ? {} : await authFor(accounts, account, origin),
      timeoutMs: CLONE_TIMEOUT_MS,
    });
    // Which project this is: its committed id when this machine has not seen it, else a new one.
    let committedId: ProjectId | undefined;
    let committedName: string | undefined;
    const file = join(staging, PROJECT_JSON_PATH);
    if (existsSync(file)) {
      try {
        const config = parseProjectJson(readFileSync(file, "utf8"));
        committedId = config.id;
        committedName = config.name;
      } catch {
        // Unreadable: registration treats it as absent and writes a fresh one.
      }
    }
    const known = registry.list().find((p) => p.id === committedId);
    if (known !== undefined) {
      if (body.onRemoteExists === undefined) {
        return { kind: "conflict", existing: known, reason: "same-id" };
      }
      if (body.onRemoteExists === "open-existing") return { kind: "existing", project: known };
    }
    const id =
      known === undefined && committedId !== undefined ? committedId : mintProjectIdNamed(name);
    const projectDir = home.projectDir(id);
    const dest = join(projectDir, "main");
    if (existsSync(dest)) {
      throw new HqError("CONFLICT", `HQ already keeps a clone at ${dest}`, {
        fix: "Register that folder instead (POST /api/projects with its path), or remove it first.",
      });
    }
    const madeProjectDir = !existsSync(projectDir);
    mkdirSync(projectDir, { recursive: true });
    const removeCopy = (): void => {
      rmSync(madeProjectDir ? projectDir : dest, { recursive: true, force: true });
    };
    await moveWithRetry(staging, dest);
    let outcome: RegisterOutcome;
    try {
      outcome = await registry.register(
        {
          path: dest,
          ...(body.onRemoteExists === undefined ? {} : { onRemoteExists: body.onRemoteExists }),
        },
        { name: committedName ?? name, id },
      );
    } catch (error) {
      removeCopy();
      throw error;
    }
    // Another registration of the same repository won meanwhile: this copy is not a project.
    if (outcome.kind !== "created") removeCopy();
    return outcome;
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
};

/** git's author identity for a first commit, or a plain refusal saying how to set it. */
const requireIdentity = async (cwd: string): Promise<void> => {
  const read = async (key: string): Promise<string> =>
    (await runGit(["config", "--get", key], { cwd }).catch(() => ({ stdout: "" }))).stdout.trim();
  if ((await read("user.name")) === "" || (await read("user.email")) === "") {
    throw new HqError("VALIDATION_FAILED", "git does not know who you are yet", {
      fix: 'Give your name and email for the first commit, or run: git config --global user.name "Your Name" and git config --global user.email you@example.com',
    });
  }
};

/**
 * A new repository (§1.11 "New project", ADR 0064): `<parentDir>/<name>` with a README and a first
 * commit; with `remote`, the repository is created on GitHub or GitLab through the account's API (not
 * `gh`/`glab`, ADR 0020/0021) and `main` is pushed with the token in the environment only. Then it is
 * registered like any local repository.
 */
export const newRepository = async (
  deps: RepoSetupDeps,
  body: SetupNewBody,
): Promise<RegisterOutcome> => {
  // One creation per folder at a time: two quick calls must not both pass the empty-folder check.
  const key = resolve(body.parentDir, body.name).toLowerCase();
  if (creating.has(key)) {
    throw new HqError("CONFLICT", "That repository is already being created", {
      fix: "Wait for it to finish.",
    });
  }
  creating.add(key);
  try {
    return await newRepositoryNow(deps, body);
  } finally {
    creating.delete(key);
  }
};

const creating = new Set<string>();

const newRepositoryNow = async (
  deps: RepoSetupDeps,
  body: SetupNewBody,
): Promise<RegisterOutcome> => {
  const { registry, accounts, providers } = deps;
  const dir = join(body.parentDir, body.name);
  if (existsSync(dir) && readdirSync(dir).length > 0) {
    throw new HqError("CONFLICT", `${dir} is not empty`, {
      fix: "Pick another name, or connect that folder as an existing repository.",
    });
  }
  if (!existsSync(body.parentDir)) {
    throw new HqError("NOT_FOUND", `${body.parentDir} does not exist`, {
      fix: "Pick a folder that exists.",
    });
  }
  let account: AccountSummary | undefined;
  if (body.remote !== undefined)
    account = sharedToken(await accounts.list(), body.remote.accountId);
  if (body.author === undefined) await requireIdentity(body.parentDir);
  const identity =
    body.author === undefined
      ? []
      : ["-c", `user.name=${body.author.name}`, "-c", `user.email=${body.author.email}`];
  const created = !existsSync(dir);
  mkdirSync(dir, { recursive: true });
  try {
    await runGit(["init", "--quiet", "--initial-branch", "main"], { cwd: dir });
    writeFileSync(join(dir, "README.md"), `# ${body.name}\n`);
    await runGit(["add", "README.md"], { cwd: dir });
    await runGit([...identity, "commit", "--quiet", "-m", "Start the project"], { cwd: dir });
    if (body.remote !== undefined) {
      const repo = await providers.createRepository(body.remote.accountId, {
        ...(body.remote.owner === undefined ? {} : { owner: body.remote.owner }),
        name: body.name,
        visibility: body.remote.visibility,
      });
      // The token goes only to the account's own host, over https, whatever the API answered.
      let pushOrigin: string | undefined;
      if (!isLocal(deps, repo.httpsUrl)) {
        const address = new URL(repo.httpsUrl);
        if (address.protocol !== "https:" || account === undefined) {
          throw new HqError(
            "GIT_FAILED",
            `The repository was created at ${repo.httpsUrl}, which is not https`,
            {
              fix: "Set the GitLab instance's external address to https, then clone the repository with “Paste a URL”.",
            },
          );
        }
        requireHost(account, address.host);
        pushOrigin = address.origin;
      }
      await runGit(["remote", "add", "origin", repo.httpsUrl], { cwd: dir });
      try {
        await runGit(
          [...noCredentialHelper(pushOrigin), "push", "--quiet", "-u", "origin", "main"],
          {
            cwd: dir,
            env: pushOrigin === undefined ? {} : await authFor(accounts, account, pushOrigin),
            timeoutMs: CLONE_TIMEOUT_MS,
          },
        );
      } catch (error) {
        throw new HqError(
          "GIT_FAILED",
          `The repository was created at ${repo.httpsUrl} but the first push failed`,
          {
            cause: error,
            fix: "Check the token may push, then clone that repository with “Paste a URL”.",
          },
        );
      }
    }
  } catch (error) {
    // Nothing half-made is left behind in a folder HQ created (a remote already created stays: it is
    // the user's, and the push error names it).
    if (created) rmSync(dir, { recursive: true, force: true });
    throw error;
  }
  return registry.register({ path: dir });
};
