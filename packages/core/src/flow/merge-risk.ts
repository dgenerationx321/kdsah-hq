/**
 * Whether Autopilot may merge a PR by itself (OQ-37, ADR 0086): a PR that passed every check and gate
 * is merged without the user unless it touches what only the user should let in. That means secrets and
 * keys, CI and git hooks (they run code with the repo's power), and HQ's own settings, budgets and roles
 * (`.kdsah-hq/`). A diff HQ could not see whole is held too. Pure: the daemon passes the PR's files.
 */

export type MergeRisk = "secrets" | "ci" | "hq-config" | "incomplete";

const base = (path: string): string => path.slice(path.lastIndexOf("/") + 1).toLowerCase();

const RULES: readonly {
  risk: Exclude<MergeRisk, "incomplete">;
  test: (path: string) => boolean;
}[] = [
  {
    risk: "secrets",
    test: (p) => {
      const b = base(p);
      return (
        /^\.env(\..*)?$/u.test(b) ||
        /\.(pem|key|p12|pfx|jks|keystore)$/u.test(b) ||
        /^id_(rsa|dsa|ecdsa|ed25519)(\.pub)?$/u.test(b) ||
        /^\.?(credentials|secrets?)(\..*)?$/u.test(b) ||
        /^\.(npmrc|pypirc|netrc)$/u.test(b)
      );
    },
  },
  {
    risk: "ci",
    test: (p) => {
      const l = p.toLowerCase();
      return (
        l.startsWith(".github/") ||
        l.startsWith(".gitlab/") ||
        l === ".gitlab-ci.yml" ||
        l.startsWith(".circleci/") ||
        l === "azure-pipelines.yml" ||
        l === "jenkinsfile" ||
        l.startsWith(".husky/") ||
        l.startsWith(".githooks/") ||
        l === ".gitattributes" ||
        l === ".gitmodules"
      );
    },
  },
  { risk: "hq-config", test: (p) => p.toLowerCase().startsWith(".kdsah-hq/") },
];

/**
 * Why Autopilot must leave this PR to the user, with the first path that showed each reason; empty when
 * it may merge. Renames count by both their old and new path.
 */
export const mergeRisks = (
  files: readonly { path: string; previousPath?: string }[],
  truncated: boolean,
): { risk: MergeRisk; path?: string }[] => {
  const out: { risk: MergeRisk; path?: string }[] = [];
  for (const rule of RULES) {
    const hit = files
      .flatMap((f) => (f.previousPath === undefined ? [f.path] : [f.path, f.previousPath]))
      .find((p) => rule.test(p));
    if (hit !== undefined) out.push({ risk: rule.risk, path: hit });
  }
  if (truncated) out.push({ risk: "incomplete" });
  return out;
};
