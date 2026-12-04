import { useState } from "react";
import type { ActionRow } from "@kdsah-hq/shared";
import { PasskeyButton } from "../../app/passkey.js";
import { useT } from "../../app/prefs.js";
import { Link, projectPath } from "../../app/router.js";
import { Segmented } from "../../components/Segmented.js";
import { TextArea } from "../../components/TextArea.js";
import type { ProjectState } from "../../data/selectors.js";
import type { MessageKey } from "../../i18n/en.js";
import { isExfilRisk } from "@kdsah-hq/core";
import { accessPayload, accessRequestOf, type AccessScope } from "./model.js";
import { DecisionBar, Fact, LongText, useDecider } from "./parts.js";

interface CardProps {
  projectId: string;
  action: ActionRow;
  state: ProjectState;
}

/** An agent's question (`ask_user`, §1.8): the question in full and the answer the agent gets. */
export const QuestionCard = ({ projectId, action }: CardProps) => {
  const t = useT();
  const decider = useDecider(projectId, action);
  const [answer, setAnswer] = useState("");
  const text = answer.trim();
  return (
    <div className="flex flex-col gap-4">
      <LongText text={action.body ?? action.title} label={t("kind.question")} />
      {action.status === "open" ? (
        <DecisionBar decider={decider}>
          <div className="flex w-full flex-col gap-2">
            <TextArea
              label={t("inbox.question.answer")}
              hint={t("inbox.question.hint")}
              value={answer}
              maxLength={4000}
              onChange={(e) => {
                setAnswer(e.target.value);
              }}
            />
            <div>
              <PasskeyButton
                action={decider.passkey}
                variant="primary"
                label={t("inbox.question.send")}
                disabled={text === ""}
                onConfirm={() => void decider.decide("answer", { text })}
              />
            </div>
          </div>
        </DecisionBar>
      ) : null}
    </div>
  );
};

const KIND_LABEL: Record<string, MessageKey | undefined> = {
  domain: "inbox.access.domain",
  secret: "inbox.access.secret",
  account: "inbox.access.account",
};

/**
 * An access request (§1.7): who asks, for which task, what and why; allow for one hour, for this agent
 * or for the project, or deny. Network grants are never given from Telegram — only here.
 */
export const AccessCard = ({ projectId, action, state }: CardProps) => {
  const t = useT();
  const decider = useDecider(projectId, action);
  const request = accessRequestOf(state, action);
  const [scope, setScope] = useState<AccessScope>("hour");
  const agent =
    action.agentId === undefined
      ? undefined
      : (state.agents[action.agentId]?.name ?? action.agentId);
  const kind = request === undefined ? undefined : KIND_LABEL[request.kind];
  // HQ grants websites today; secrets and accounts arrive with their wiring (the daemon refuses them).
  const grantable = request === undefined || request.kind === "domain";
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap gap-x-4 gap-y-1">
        {agent === undefined ? null : <Fact label={t("inbox.agent")}>{agent}</Fact>}
        {action.taskId === undefined ? null : (
          <Fact label={t("inbox.task")}>
            <span className="num">{action.taskId}</span>
          </Fact>
        )}
        {request === undefined ? null : (
          <Fact label={kind === undefined ? request.kind : t(kind)}>
            <span className="num break-all">{request.value}</span>
          </Fact>
        )}
      </div>
      {request?.kind === "domain" && isExfilRisk(request.value) ? (
        // §1.7: sites that let data out easily are flagged before approval.
        <p
          className="max-w-prose border-l-4 border-danger pl-3 text-sm"
          data-testid="exfil-warning"
        >
          {t("network.exfil")}
        </p>
      ) : null}
      {(request?.reason ?? action.body) === undefined ? null : (
        <p className="max-w-prose text-sm" lang="en">
          {request?.reason ?? action.body}
        </p>
      )}
      {action.status === "open" ? (
        <DecisionBar decider={decider}>
          <div className="flex w-full flex-col gap-3">
            {grantable ? null : (
              <p className="text-sm text-text-muted">{t("inbox.access.notYet")}</p>
            )}
            {!grantable ? null : (
              <Segmented<AccessScope>
                label={t("inbox.access.howLong")}
                value={scope}
                onChange={setScope}
                options={[
                  { value: "hour", label: t("inbox.access.hour") },
                  { value: "agent", label: t("inbox.access.agent") },
                  { value: "project", label: t("inbox.access.project") },
                ]}
              />
            )}
            <div className="flex flex-wrap gap-2">
              <PasskeyButton
                action={decider.passkey}
                variant="primary"
                disabled={!grantable}
                label={t("inbox.access.allow")}
                onConfirm={() => void decider.decide("approve", accessPayload(scope))}
              />
              <PasskeyButton
                action={decider.passkey}
                label={t("inbox.access.deny")}
                onConfirm={() => void decider.decide("deny")}
              />
            </div>
          </div>
        </DecisionBar>
      ) : null}
    </div>
  );
};

/**
 * An item that only informs (ADR 0051): a budget warning, a sign-in needed, an agent the watchdog gave up
 * on. Where to act, and Done to clear it once handled.
 */
export const NoticeCard = ({ projectId, action }: CardProps) => {
  const t = useT();
  const decider = useDecider(projectId, action);
  const where =
    action.kind === "budget"
      ? { screen: "settings" as const, label: t("inbox.notice.toSettings") }
      : { screen: "team" as const, label: t("inbox.notice.toTeam") };
  return (
    <div className="flex flex-col gap-4">
      {action.body === undefined ? null : (
        <p className="max-w-prose text-sm" lang="en">
          {action.body}
        </p>
      )}
      <p className="text-sm text-text-muted">
        {t(
          action.kind === "budget"
            ? "inbox.notice.budget"
            : action.kind === "auth"
              ? "inbox.notice.auth"
              : "inbox.notice.stuck",
        )}{" "}
        <Link
          href={projectPath(projectId, where.screen)}
          className="text-text underline underline-offset-4"
        >
          {where.label}
        </Link>
      </p>
      {action.status === "open" ? (
        <DecisionBar decider={decider}>
          <PasskeyButton
            action={decider.passkey}
            label={t("inbox.notice.done")}
            onConfirm={() => void decider.decide("approve")}
          />
        </DecisionBar>
      ) : null}
    </div>
  );
};
