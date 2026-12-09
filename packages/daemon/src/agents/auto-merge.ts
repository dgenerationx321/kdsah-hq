import { mergeRisks, type MergeRisk } from "@kdsah-hq/core";
import { HqError, type ActionRow, type Logger, type PrDiff } from "@kdsah-hq/shared";
import { newOpaqueId } from "../crypto.js";
import type { ProjectRegistry } from "../projects/registry.js";

/**
 * Autopilot merge (OQ-37, ADR 0086). In a project in Autopilot with `limits.autoMerge` on, HQ itself
 * merges each PR whose merge item is open: the item opens only after the PR's checks and every required
 * gate passed (approval 3's own condition), and HQ merges exactly the head those checks ran on. A PR
 * that touches secrets, CI or HQ's own settings, or whose diff HQ cannot see whole, is left to the user
 * with a note saying why; so is a revert, and everything while the project is paused. The lead never
 * merges: HQ does, by the user's standing choice, and every merge is recorded as Autopilot's.
 */

export interface AutoMerger {
  /** Merges what Autopilot may in a project; call after a reconcile, inside the project's queue. */
  run(projectId: string): Promise<void>;
}

/**
 * Provider answers that say a merge did not happen and will not by trying again (anything else may have
 * merged, or may work at the next poll).
 */
export const MERGE_REFUSED: ReadonlySet<string> = new Set([
  "CONFLICT",
  "PR_NOT_OPEN",
  "VALIDATION_FAILED",
  "FORBIDDEN",
  "UNAUTHORIZED",
]);

/** The re-check right before a merge stopped it (paused, mode or setting changed): tried again later. */
export const AUTOPILOT_OFF = "Autopilot may not merge in this project now";

/** How every note Autopilot leaves the user starts (the notifier knows it by this). */
export const AUTOPILOT_HOLD = "Autopilot left PR #";

const REASON: Record<MergeRisk, string> = {
  secrets: "it changes secrets or keys",
  "agent-config": "it changes agent settings (Claude Code, Codex, MCP)",
  "hq-config": "it changes HQ's own settings, budgets or roles",
  ci: "it changes CI, git hooks or files that run by themselves",
  install: "it changes dependencies (a manifest or lockfile runs code at install)",
  incomplete: "HQ could not see its whole diff",
};

export const createAutoMerger = (deps: {
  registry: ProjectRegistry;
  prDiff: (projectId: string, prNumber: number) => Promise<PrDiff>;
  /** The merge itself, as the user's merge does it, recorded as Autopilot's. */
  merge: (projectId: string, actionId: string, head: string) => Promise<ActionRow>;
  logger: Logger;
}): AutoMerger => {
  const { registry, logger } = deps;
  /** Items already decided for a head (held or failed): not looked at again until the head moves. */
  const seen = new Map<string, string>();

  return {
    async run(projectId) {
      const project = registry.get(projectId);
      const config = registry.config(projectId);
      if (project.status !== "active") return; // paused or emergency-stopped: nothing merges
      if (config?.mode !== "autopilot" || config.limits.autoMerge !== true) return;
      const runtime = registry.runtime(projectId);
      const actions = Object.values(runtime.engine.state("actions")).filter(
        (a) =>
          a.kind === "merge" &&
          a.status === "open" &&
          a.prNumber !== undefined &&
          a.ref?.startsWith("revert:") !== true,
      );
      for (const action of actions) {
        const prNumber = action.prNumber;
        if (prNumber === undefined) continue;
        const pr = runtime.engine.state("pullRequests")[String(prNumber)];
        // Only a head HQ's checks ran on (ADR 0029 §4); a newer push waits for its own checks.
        if (pr === undefined || pr.checkedSha !== pr.headSha) continue;
        const key = `${projectId}/${action.id}`;
        if (seen.get(key) === pr.headSha) continue;
        seen.set(key, pr.headSha);
        let risks: { risk: MergeRisk; path?: string }[];
        try {
          const diff = await deps.prDiff(projectId, prNumber);
          risks =
            diff.head === pr.headSha
              ? mergeRisks(diff.files, diff.truncated)
              : [{ risk: "incomplete" }];
        } catch (error) {
          logger.warn({ err: error, projectId, prNumber }, "Autopilot could not read a PR's diff");
          seen.delete(key); // tried again at the next poll
          continue;
        }
        /** Tells the user once per PR head, also across restarts (the note names the head). */
        const note = (why: string): void => {
          const body =
            `${AUTOPILOT_HOLD}${String(prNumber)} (at ${pr.headSha.slice(0, 7)}) for you to merge: ${why}. It is in your Inbox.`.slice(
              0,
              4000,
            );
          const said = Object.values(runtime.engine.state("messages")).some(
            (m) => m.fromId === "hq" && m.toId === "user" && m.body === body,
          );
          if (said) return;
          runtime.store.append(
            {
              type: "message.sent",
              messageId: newOpaqueId("msg"),
              threadId: newOpaqueId("thr"),
              fromId: "hq",
              toId: "user",
              kind: "info",
              body,
            },
            { actor: "hq" },
          );
        };
        if (risks.length > 0) {
          note(
            risks
              .map((r) => (r.path === undefined ? REASON[r.risk] : `${REASON[r.risk]} (${r.path})`))
              .join("; "),
          );
          continue;
        }
        try {
          await deps.merge(projectId, action.id, pr.headSha);
          logger.info({ projectId, prNumber, head: pr.headSha }, "Autopilot merged a pull request");
        } catch (error) {
          // A refusal (paused meanwhile, a conflict, the PR moved) stays the user's, with the reason; a
          // provider that is briefly down is tried again at the next poll.
          const message = error instanceof Error ? error.message : String(error);
          if (error instanceof HqError && error.message === AUTOPILOT_OFF) {
            // Paused, or Autopilot merge turned off while the diff was read: no note, looked at again.
            seen.delete(key);
          } else if (error instanceof HqError && MERGE_REFUSED.has(error.code)) {
            note(`the merge was refused (${message.slice(0, 300)})`);
          } else {
            seen.delete(key);
          }
          logger.warn({ err: error, projectId, prNumber }, "Autopilot could not merge");
        }
      }
      // Forget items that are no longer open.
      for (const key of [...seen.keys()]) {
        if (!key.startsWith(`${projectId}/`)) continue;
        const id = key.slice(projectId.length + 1);
        if (runtime.engine.state("actions")[id]?.status !== "open") seen.delete(key);
      }
    },
  };
};
