import { useState } from "react";
import type { ActionRow, EscalationPayload, PrDiff, PrDiffFile } from "@kdsah-hq/shared";
import { PasskeyButton } from "../../app/passkey.js";
import { useT } from "../../app/prefs.js";
import { TextArea } from "../../components/TextArea.js";
import type { ProjectState } from "../../data/selectors.js";
import type { MessageKey } from "../../i18n/en.js";
import { escalationPayload, isRevert, latestGateRuns, prOf } from "./model.js";
import {
  DecisionBar,
  Fact,
  GateReports,
  LongText,
  ReadState,
  useDecider,
  useRead,
} from "./parts.js";

const FILE_STATUS: Record<PrDiffFile["status"], MessageKey> = {
  added: "diff.added",
  modified: "diff.modified",
  removed: "diff.removed",
  renamed: "diff.renamed",
};

/** One hunk line, marked by its sign as well as its colour (never colour alone). */
const PatchLine = ({ line }: { line: string }) => {
  const kind = line.startsWith("+")
    ? "text-ok"
    : line.startsWith("-")
      ? "text-danger"
      : line.startsWith("@@")
        ? "text-info"
        : "text-text";
  return <span className={`block ${kind}`}>{line === "" ? " " : line}</span>;
};

/** The diff the merge approval confirms: files with counts, each patch folded until opened. */
export const DiffView = ({ diff }: { diff: PrDiff }) => {
  const t = useT();
  const additions = diff.files.reduce((n, f) => n + f.additions, 0);
  const deletions = diff.files.reduce((n, f) => n + f.deletions, 0);
  return (
    <section className="flex flex-col gap-2" data-testid="diff">
      <p className="num text-xs text-text-muted">
        {t("diff.summary", {
          files: diff.files.length,
          add: additions,
          del: deletions,
          head: diff.head.slice(0, 8),
        })}
      </p>
      {diff.truncated ? <p className="text-xs text-accent">{t("diff.truncated")}</p> : null}
      <ul className="flex flex-col gap-1">
        {diff.files.map((file) => (
          <li key={file.path}>
            <details className="rounded-sm border border-border">
              <summary className="flex cursor-pointer flex-wrap items-baseline gap-2 px-2 py-1.5 text-xs">
                <span className="num font-medium break-all">
                  {file.previousPath === undefined ? "" : `${file.previousPath} → `}
                  {file.path}
                </span>
                <span className="text-text-muted">{t(FILE_STATUS[file.status])}</span>
                <span className="num text-ok">+{file.additions}</span>
                <span className="num text-danger">−{file.deletions}</span>
              </summary>
              {file.patch === undefined ? (
                <p className="px-2 pb-2 text-xs text-text-muted">{t("diff.noPatch")}</p>
              ) : (
                <pre
                  className="num max-h-80 overflow-auto border-t border-border px-2 py-1.5 text-xs leading-5"
                  tabIndex={0}
                  aria-label={t("diff.patchOf", { path: file.path })}
                >
                  {file.patch.split("\n").map((line, i) => (
                    <PatchLine key={i} line={line} />
                  ))}
                </pre>
              )}
            </details>
          </li>
        ))}
      </ul>
    </section>
  );
};

/** The PR an item is about: number, title, branch and the head HQ checked. */
const PrFacts = ({ state, action }: { state: ProjectState; action: ActionRow }) => {
  const t = useT();
  const pr = prOf(state, action);
  if (action.prNumber === undefined) return null;
  return (
    <div className="flex flex-wrap gap-x-4 gap-y-1">
      <Fact label={t("inbox.pr")}>#{action.prNumber}</Fact>
      {pr === undefined ? null : (
        <>
          <Fact label={t("inbox.branch")}>
            <span className="num">{pr.branch}</span>
          </Fact>
          <Fact label={t("inbox.head")}>
            <span className="num">{pr.headSha.slice(0, 8)}</span>
          </Fact>
        </>
      )}
    </div>
  );
};

/**
 * Approval 3, a merge (§1.9): the PR, every gate's latest report and the diff at the head the passkey
 * binds to; a revert's item says so (OQ-23, ADR 0042). Approve merges, deny sends it back.
 */
export const MergeCard = ({
  projectId,
  action,
  state,
}: {
  projectId: string;
  action: ActionRow;
  state: ProjectState;
}) => {
  const t = useT();
  const decider = useDecider(projectId, action);
  const open = action.status === "open";
  const revert = isRevert(action);
  // Read again whenever the PR's head moves: the card always shows the push the passkey would bind.
  const head = prOf(state, action)?.headSha;
  const read = useRead<PrDiff>(
    open && action.prNumber !== undefined
      ? `/api/projects/${encodeURIComponent(projectId)}/prs/${String(action.prNumber)}/diff?at=${head ?? ""}`
      : undefined,
  );
  return (
    <div className="flex flex-col gap-4">
      {revert ? (
        <p className="text-sm font-medium" data-testid="revert-note">
          {t("inbox.merge.revert")}
        </p>
      ) : null}
      <PrFacts state={state} action={action} />
      {action.prNumber === undefined ? null : (
        <GateReports runs={latestGateRuns(state, action.prNumber)} />
      )}
      {open ? <ReadState read={read}>{(diff) => <DiffView diff={diff} />}</ReadState> : null}
      {open ? (
        <DecisionBar decider={decider}>
          <PasskeyButton
            action={decider.passkey}
            variant="primary"
            label={t(revert ? "inbox.merge.approveRevert" : "inbox.merge.approve")}
            // Only what the user has seen: approval waits for the diff, and binds its head.
            disabled={read.data === undefined}
            onConfirm={() => void decider.decide("approve", undefined, read.data?.head)}
          />
          <PasskeyButton
            action={decider.passkey}
            label={t(revert ? "inbox.merge.declineRevert" : "inbox.merge.deny")}
            onConfirm={() => void decider.decide("deny", undefined, read.data?.head)}
          />
        </DecisionBar>
      ) : null}
    </div>
  );
};

/**
 * An escalation (ADR 0041, OQ-22): a PR that keeps failing a gate. The three choices: send back with a
 * note, merge anyway (overrides this gate only), or abandon the task.
 */
export const EscalationCard = ({
  projectId,
  action,
  state,
}: {
  projectId: string;
  action: ActionRow;
  state: ProjectState;
}) => {
  const t = useT();
  const decider = useDecider(projectId, action);
  const [note, setNote] = useState("");
  const choose = (choice: EscalationPayload["choice"]) => {
    const payload = escalationPayload(choice, note);
    if (payload !== undefined) void decider.decide("answer", payload);
  };
  return (
    <div className="flex flex-col gap-4">
      {action.body === undefined ? null : (
        <LongText text={action.body} label={t("kind.escalation")} />
      )}
      <PrFacts state={state} action={action} />
      {action.prNumber === undefined ? null : (
        <GateReports runs={latestGateRuns(state, action.prNumber)} />
      )}
      {action.status === "open" ? (
        <DecisionBar decider={decider}>
          <div className="flex w-full flex-col gap-3">
            <TextArea
              label={t("inbox.escalation.note")}
              hint={t(
                note.trim() === "" ? "inbox.escalation.noteHint" : "inbox.escalation.noteNoMerge",
              )}
              value={note}
              maxLength={3000}
              onChange={(e) => {
                setNote(e.target.value);
              }}
            />
            <div className="flex flex-wrap gap-2">
              <PasskeyButton
                action={decider.passkey}
                variant="primary"
                label={t("inbox.escalation.sendBack")}
                disabled={note.trim() === ""}
                onConfirm={() => {
                  choose("send_back");
                }}
              />
              <PasskeyButton
                action={decider.passkey}
                label={t("inbox.escalation.mergeAnyway")}
                // Merge anyway carries no note: a typed one would be lost.
                disabled={note.trim() !== ""}
                onConfirm={() => {
                  choose("merge_anyway");
                }}
              />
              <PasskeyButton
                action={decider.passkey}
                variant="danger"
                label={t("inbox.escalation.abandon")}
                onConfirm={() => {
                  choose("abandon");
                }}
              />
            </div>
          </div>
        </DecisionBar>
      ) : null}
    </div>
  );
};
