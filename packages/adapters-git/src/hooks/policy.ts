/**
 * What the git hooks in every agent clone allow (§1.11, §1.13, §2.6). Pure functions: the runner feeds
 * them git's input and facts it reads from the repository.
 */

const ZERO_SHA = /^0+$/u;
const TASK_BRANCH =
  /^(?<agent>[a-z][a-z0-9-]{1,31})\/(?<task>M\d+-T\d+)-(?<slug>[a-z0-9]+(?:-[a-z0-9]+)*)$/u;

export type BranchCheck = { ok: true; taskId: string } | { ok: false; reason: string };

/** The task an agent's branch belongs to: `<agent>/<task-id>-<slug>`, e.g. `meera/M1-T03-login-form`. */
export const parseBranch = (agentId: string, branch: string): BranchCheck => {
  const match = TASK_BRANCH.exec(branch);
  if (match?.groups === undefined) {
    return {
      ok: false,
      reason: `Branch "${branch}" is not a task branch; use ${agentId}/<task-id>-<slug>, e.g. ${agentId}/M1-T03-login-form`,
    };
  }
  if (match.groups.agent !== agentId) {
    return { ok: false, reason: `Branch "${branch}" belongs to another agent; use ${agentId}/…` };
  }
  return { ok: true, taskId: match.groups.task ?? "" };
};

export interface PushLine {
  localRef: string;
  localSha: string;
  remoteRef: string;
  remoteSha: string;
}

/** git's pre-push input: one `<local ref> <local sha> <remote ref> <remote sha>` per line. */
export const parsePushLines = (stdin: string): PushLine[] =>
  stdin
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line !== "")
    .map((line) => {
      const [localRef = "", localSha = "", remoteRef = "", remoteSha = ""] = line.split(/\s+/u);
      return { localRef, localSha, remoteRef, remoteSha };
    });

/** Refusals for one push; empty when it may go ahead. */
export const checkPush = (
  lines: PushLine[],
  facts: {
    defaultBranch: string;
    agentId: string;
    /** Whether `ancestor` is an ancestor of `sha`; undefined when `ancestor` is not known locally. */
    isAncestor: (ancestor: string, sha: string) => boolean | undefined;
  },
): string[] => {
  const refusals: string[] = [];
  for (const line of lines) {
    const ref = line.remoteRef;
    if (ref === `refs/heads/${facts.defaultBranch}`) {
      refusals.push(
        `Pushing to the default branch (${facts.defaultBranch}) is not allowed; open a pull request from your task branch.`,
      );
      continue;
    }
    if (ZERO_SHA.test(line.localSha)) {
      refusals.push(`Deleting ${ref} is not allowed.`);
      continue;
    }
    if (!ref.startsWith("refs/heads/")) {
      refusals.push(`Only task branches may be pushed, not ${ref}.`);
      continue;
    }
    const branch = parseBranch(facts.agentId, ref.slice("refs/heads/".length));
    if (!branch.ok) {
      refusals.push(branch.reason);
      continue;
    }
    if (!ZERO_SHA.test(line.remoteSha)) {
      const fastForward = facts.isAncestor(line.remoteSha, line.localSha);
      if (fastForward === undefined) {
        refusals.push(
          `${ref} has commits you do not have; run git fetch and merge it into your branch first (rewriting pushed commits is not allowed).`,
        );
      } else if (!fastForward) {
        refusals.push(`Force-pushing ${ref} is not allowed; add new commits instead of rewriting.`);
      }
    }
  }
  return refusals;
};

interface SecretPattern {
  name: string;
  pattern: RegExp;
}

/** High-confidence token shapes. Gitleaks proper runs in the Phase 2 Security gate. */
export const SECRET_PATTERNS: readonly SecretPattern[] = [
  { name: "private key", pattern: /-----BEGIN (?:[A-Z]+ )?PRIVATE KEY(?: BLOCK)?-----/u },
  { name: "AWS access key", pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/u },
  { name: "GitHub token", pattern: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{36}\b/u },
  { name: "GitHub fine-grained token", pattern: /\bgithub_pat_[A-Za-z0-9_]{60,}\b/u },
  { name: "GitLab token", pattern: /\bglpat-[A-Za-z0-9_-]{20,}\b/u },
  { name: "Slack token", pattern: /\b(?:xox[abposr]|xapp)-[A-Za-z0-9-]{10,}\b/u },
  { name: "Stripe live key", pattern: /\b(?:sk|rk)_live_[A-Za-z0-9]{20,}\b/u },
  { name: "Google API key", pattern: /\bAIza[0-9A-Za-z_-]{35}\b/u },
  { name: "Anthropic API key", pattern: /\bsk-ant-[A-Za-z0-9_-]{20,}\b/u },
  {
    name: "OpenAI API key",
    pattern:
      /\bsk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{20,}T3BlbkFJ[A-Za-z0-9_-]{20,}\b|\bsk-proj-[A-Za-z0-9_-]{40,}\b/u,
  },
];

/** Secret-looking findings in added lines: `{ name, line }` (the line number in `lines`). */
/** A line carrying this marker is a deliberate fake (e.g. test data) and is not reported. */
export const ALLOW_SECRET_MARKER = "kdsah-hq:allow-secret";

export const scanSecrets = (lines: readonly string[]): { name: string; line: number }[] => {
  const findings: { name: string; line: number }[] = [];
  lines.forEach((text, index) => {
    if (text.includes(ALLOW_SECRET_MARKER)) return;
    for (const { name, pattern } of SECRET_PATTERNS) {
      if (pattern.test(text)) findings.push({ name, line: index + 1 });
    }
  });
  return findings;
};

const SECRET_FILES: readonly RegExp[] = [
  /(?:^|\/)\.env(?:\.(?!example$|sample$|template$)[\w.-]+)?$/u,
  /(?:^|\/)\.envrc$/u,
  /\.(?:pem|key|p12|pfx|jks|keystore)$/u,
  /(?:^|\/)id_(?:rsa|dsa|ecdsa|ed25519)$/u,
  /(?:^|\/)credentials(?:\.json)?$/u,
  /(?:^|\/)\.(?:netrc|git-credentials)$/u,
];

/**
 * The lines a unified diff adds: hunk lines starting with "+", never the "+++" file headers —
 * tracked by state, so added content that itself starts with "++" is still seen.
 */
export const addedLines = (diff: string): string[] => {
  const added: string[] = [];
  let inHunk = false;
  for (const line of diff.split("\n")) {
    if (line.startsWith("diff --git ") || line.startsWith("diff --cc ")) inHunk = false;
    else if (line.startsWith("@@")) inHunk = true;
    else if (inHunk && line.startsWith("+")) added.push(line.slice(1));
  }
  return added;
};

/** Whether a staged path is a file that holds secrets by convention (`.env.example` is fine). */
export const secretFile = (path: string): boolean =>
  SECRET_FILES.some((pattern) => pattern.test(path.replaceAll("\\", "/")));
