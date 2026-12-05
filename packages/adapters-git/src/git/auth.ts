import { HqError } from "@kdsah-hq/shared";

/**
 * Git authentication for HQ's own clone and push (ADR 0064): the user's GitHub or GitLab token reaches
 * git only through environment-scoped config (`GIT_CONFIG_COUNT`, git 2.31+) as an HTTP header for that
 * one origin, over https only. It is never in the arguments (visible to other processes), never written
 * to `.git/config`, and the user's own credential helpers are switched off for the call.
 */

/**
 * Put before the subcommand: no credential helper of the user's answers for this call — neither the
 * general one nor one scoped to the host (what `gh auth setup-git` writes) — and no redirect is followed,
 * so the header goes nowhere but the address given (a moved repository fails with git's own message).
 */
export const noCredentialHelper = (origin?: string): string[] => [
  "-c",
  "credential.helper=",
  ...(origin === undefined ? [] : ["-c", `credential.${origin}.helper=`]),
  "-c",
  "http.followRedirects=false",
];

/** The same with no host-scoped entry (a clone without a token, a local test remote). */
export const NO_CREDENTIAL_HELPER: readonly string[] = noCredentialHelper();

export interface GitAuth {
  /** The https origin the token is for (`https://github.com`, `https://gitlab.example.com:8443`). */
  origin: string;
  provider: "github" | "gitlab";
  token: string;
  /** Tests only: allow a local `http://` server. Otherwise a token is never sent unencrypted. */
  insecureForTests?: boolean;
}

/** The user name each host expects beside a token (as the agents' credential helper uses, ADR 0018). */
const userFor = (provider: GitAuth["provider"]): string =>
  provider === "github" ? "x-access-token" : "oauth2";

/** The environment that authenticates git to `origin` (merged over `runGit`'s scrubbed base). */
export const gitAuthEnv = (auth: GitAuth): Record<string, string> => {
  let url: URL;
  try {
    url = new URL(auth.origin);
  } catch {
    throw new HqError("VALIDATION_FAILED", "The repository address is not a valid https address");
  }
  const allowed =
    url.protocol === "https:" || (url.protocol === "http:" && auth.insecureForTests === true);
  if (!allowed || url.username !== "" || url.password !== "") {
    throw new HqError("VALIDATION_FAILED", "A token is only ever sent to an https address", {
      fix: "Use the repository's https address.",
    });
  }
  const basic = Buffer.from(`${userFor(auth.provider)}:${auth.token}`, "utf8").toString("base64");
  return {
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: `http.${url.origin}/.extraHeader`,
    GIT_CONFIG_VALUE_0: `Authorization: Basic ${basic}`,
  };
};
