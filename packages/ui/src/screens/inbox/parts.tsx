import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import type { ActionRow, GateKind, GateRunRow, JsonValue, ResolveDecision } from "@kdsah-hq/shared";
import { errorText, type ErrorText } from "../../app/errors.js";
import { useFormat } from "../../app/format.js";
import {
  PasskeyStatus,
  usePasskeyAction,
  ErrorNote,
  type PasskeyAction,
} from "../../app/passkey.js";
import { useT } from "../../app/prefs.js";
import { Button } from "../../components/Button.js";
import { StatusBadge, type Status } from "../../components/StatusGlyph.js";
import { useHq } from "../../data/react.js";
import type { MessageKey } from "../../i18n/en.js";

/** Shared pieces of the Inbox cards (P3-05 part B). */

export interface Decider {
  passkey: PasskeyAction;
  /** Confirms this decision with the passkey and sends it (ADR 0011: bound to decision and payload). */
  decide(decision: ResolveDecision, payload?: JsonValue, head?: string): Promise<void>;
}

/**
 * Told when a decision on an item went through (the Inbox announces it and moves focus on, since a
 * decided item leaves the "Needs you" list with the focused button in it).
 */
export const DecidedContext = createContext<(action: ActionRow) => void>(() => undefined);

/** The passkey ceremony bound to one Inbox item. */
export const useDecider = (projectId: string, action: ActionRow): Decider => {
  const passkey = usePasskeyAction();
  const decided = useContext(DecidedContext);
  return {
    passkey,
    decide: async (decision, payload, head) => {
      const body = { decision, ...(payload === undefined ? {} : { payload }) };
      const answer = await passkey.run(
        // `head`: the PR head the card showed; HQ refuses the challenge if a newer push came (ADR 0051).
        { projectId, actionId: action.id, ...body, ...(head === undefined ? {} : { head }) },
        (api, approval) =>
          api.send(
            "POST",
            `/api/projects/${encodeURIComponent(projectId)}/actions/${encodeURIComponent(action.id)}`,
            { ...body, approval },
          ),
      );
      if (answer !== undefined) decided(action);
    },
  };
};

/** The decision buttons in a row, the passkey's status under them. */
export const DecisionBar = ({ decider, children }: { decider: Decider; children: ReactNode }) => (
  <div className="flex flex-col gap-2 border-t border-border pt-3">
    <div className="flex flex-wrap items-center gap-2">{children}</div>
    <PasskeyStatus action={decider.passkey} />
  </div>
);

const RESOLUTION: Record<NonNullable<ActionRow["resolution"]>, MessageKey> = {
  approved: "inbox.resolved.approved",
  edited: "inbox.resolved.edited",
  denied: "inbox.resolved.denied",
  answered: "inbox.resolved.answered",
};

/** How a resolved item ended, and when. */
export const ResolvedLine = ({ action }: { action: ActionRow }) => {
  const t = useT();
  const f = useFormat();
  if (action.status !== "resolved") return null;
  return (
    <p className="flex items-center gap-2 text-sm" data-testid="resolved">
      <StatusBadge status="passed" label={t(RESOLUTION[action.resolution ?? "approved"])} />
      {action.resolvedAt === undefined ? null : (
        <span className="num text-xs text-text-muted">{f.dateTime(action.resolvedAt)}</span>
      )}
    </p>
  );
};

/** Long text the lead or an agent wrote (Markdown shown as written, wrapped, scrollable). */
export const LongText = ({ text, label }: { text: string; label: string }) => (
  <div
    className="max-h-96 overflow-y-auto rounded-sm border border-border bg-surface p-3"
    tabIndex={0}
    role="region"
    aria-label={label}
  >
    <p className="text-sm break-words whitespace-pre-wrap">{text}</p>
  </div>
);

/** A read the card needs from the daemon (the spec, a review, a diff): loading, its answer or why not. */
export const useRead = <T,>(path: string | undefined): Read<T> => {
  const hq = useHq();
  const t = useT();
  const [state, setState] = useState<{ data?: T; error?: ErrorText }>({});
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (path === undefined) return;
    const api = hq.api();
    if (api === undefined) return;
    let live = true;
    setState({});
    api.get<T>(path).then(
      (data) => {
        if (live) setState({ data });
      },
      (e: unknown) => {
        if (live) setState({ error: errorText(t, e) });
      },
    );
    return () => {
      live = false;
    };
  }, [hq, path, t, attempt]);
  return {
    ...state,
    reload: () => {
      setAttempt((n) => n + 1);
    },
  };
};

export interface Read<T> {
  data?: T;
  error?: ErrorText;
  /** Asks again (after a failure: a provider hiccup, HQ restarting). */
  reload?: () => void;
}

/** What a read shows while loading or after failing; the children once it has data. */
export const ReadState = <T,>({
  read,
  children,
}: {
  read: Read<T>;
  children: (data: T) => ReactNode;
}) => {
  const t = useT();
  if (read.error !== undefined) {
    return (
      <div className="flex flex-col items-start gap-2">
        <ErrorNote error={read.error} />
        {read.reload === undefined ? null : (
          <Button size="sm" onClick={read.reload}>
            {t("conn.retry")}
          </Button>
        )}
      </div>
    );
  }
  if (read.data === undefined) return <p className="text-sm text-text-muted">{t("app.loading")}</p>;
  return <>{children(read.data)}</>;
};

const GATE_LABEL: Record<GateKind, MessageKey> = {
  checks: "gate.checks",
  qa: "gate.qa",
  security: "gate.security",
  review: "gate.review",
};

const RUN_STATUS: Record<GateRunRow["status"], Status> = {
  running: "working",
  passed: "passed",
  failed: "failed",
  cancelled: "stopped",
};

const RUN_LABEL: Record<GateRunRow["status"], MessageKey> = {
  running: "gate.running",
  passed: "gate.passed",
  failed: "gate.failed",
  cancelled: "gate.cancelled",
};

/** Each gate's latest run with its findings (checks and the review gates, §1.12, ADR 0030). */
export const GateReports = ({ runs }: { runs: readonly GateRunRow[] }) => {
  const t = useT();
  if (runs.length === 0) return <p className="text-sm text-text-muted">{t("inbox.noGates")}</p>;
  return (
    <ul className="flex flex-col gap-3" data-testid="gates">
      {runs.map((run) => (
        <li key={run.runId} className="flex flex-col gap-1.5">
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <span className="font-medium">{t(GATE_LABEL[run.gate])}</span>
            <StatusBadge status={RUN_STATUS[run.status]} label={t(RUN_LABEL[run.status])} />
            <span className="num text-xs text-text-muted">
              {t("inbox.round", { n: run.round })}
            </span>
            {run.reset === true ? (
              <span className="text-xs text-text-muted">{t("inbox.runReset")}</span>
            ) : null}
          </div>
          {run.report === undefined || run.report.findings.length === 0 ? null : (
            <ul className="flex flex-col gap-1 border-l-2 border-border pl-3 text-xs">
              {run.report.findings.map((finding, i) => (
                <li key={`${run.runId}-${String(i)}`} className="flex flex-col">
                  <span>
                    <span className="font-medium">{t(`severity.${finding.severity}`)}</span>
                    {finding.file === undefined ? null : (
                      <span className="num text-text-muted">
                        {" "}
                        {finding.file}
                        {finding.line === undefined ? "" : `:${String(finding.line)}`}
                      </span>
                    )}
                  </span>
                  <span lang="en">{finding.message}</span>
                  {finding.fix === undefined ? null : (
                    <span className="text-text-muted" lang="en">
                      {finding.fix}
                    </span>
                  )}
                </li>
              ))}
            </ul>
          )}
        </li>
      ))}
    </ul>
  );
};

/** A small labelled fact (agent, task, PR) in a card's header row. */
export const Fact = ({ label, children }: { label: string; children: ReactNode }) => (
  <span className="inline-flex items-baseline gap-1.5 text-xs">
    <span className="text-text-muted">{label}</span>
    <span className="font-medium">{children}</span>
  </span>
);
