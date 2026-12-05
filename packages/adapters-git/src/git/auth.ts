import { HqError } from "@kdsah-hq/shared";

/**
 * Git authentication for HQ's own clone and push (ADR 0064): the user's GitHub or GitLab token reaches
 * git only through environment-scoped config (`GIT_CONFIG_COUNT`, git 2.31+) as an HTTP header for that
 * one host. It is never in the arguments (visible to other processes), never written to `.git/config`,
 * and the user's own credential helpers are switched off for the call.
 */

/** Put before the subcommand: no credential helper of the user's answers for this call. */
export const NO_CREDENTIAL_HELPER = ["-c", "credential.helper="] as const;

export interface GitAuth {
  /**
   * The origin the token is for (`https://github.com`, `https://gitlab.example.com:8443`). Callers pass
   * https only; tests use a local http server.
   */
  origin: string;
  provider: "github" | "gitlab";
  token: string;
}

/** The user name each host expects beside a token (as the agents' credential helper uses, ADR 0018). */
const userFor = (provider: GitAuth["provider"]): string =>
  provider === "github" ? "x-access-token" : "oauth2";

/** The environment that authenticates git to `origin` (merged over `runGit`'s scrubbed base). */
export const gitAuthEnv = (auth: GitAuth): Record<string, string> => {
  let origin: string;
  try {
    const url = new URL(auth.origin);
    if ((url.protocol !== "https:" && url.protocol !== "http:") || url.username !== "")
      throw new Error();
    origin = url.origin;
  } catch {
    throw new HqError("VALIDATION_FAILED", "The repository address is not a valid https origin");
  }
  const basic = Buffer.from(`${userFor(auth.provider)}:${auth.token}`, "utf8").toString("base64");
  return {
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: `http.${origin}/.extraHeader`,
    GIT_CONFIG_VALUE_0: `Authorization: Basic ${basic}`,
  };
};
