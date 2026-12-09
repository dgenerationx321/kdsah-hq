import { mergeRisks, type MergeRisk } from "@kdsah-hq/core";
import type { ActionRow, Logger, PrDiff } from "@kdsah-hq/shared";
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

const REASON: Record<MergeRisk, string> = {
  secrets: "it changes secrets or keys",
  ci: "it changes CI, git hooks or git settings",
  "hq-config": "it changes HQ's own settings, budgets or roles",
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
        if (risks.length > 0) {
          const why = risks
            .map((r) => (r.path === undefined ? REASON[r.risk] : `${REASON[r.risk]} (${r.path})`))
            .join("; ");
          runtime.store.append(
            {
              type: "message.sent",
              messageId: newOpaqueId("msg"),
              threadId: newOpaqueId("thr"),
              fromId: "hq",
              toId: "user",
              kind: "info",
              body: `Autopilot left PR #${String(prNumber)} for you to merge: ${why}. It is in your Inbox.`.slice(
                0,
                4000,
              ),
            },
            { actor: "hq" },
          );
          continue;
        }
        try {
          await deps.merge(projectId, action.id, pr.headSha);
          logger.info({ projectId, prNumber, head: pr.headSha }, "Autopilot merged a pull request");
        } catch (error) {
          // The item stays open for the user (a conflict, the provider down, the PR moved).
          logger.warn(
            { err: error, projectId, prNumber },
            "Autopilot could not merge; left for the user",
          );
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
