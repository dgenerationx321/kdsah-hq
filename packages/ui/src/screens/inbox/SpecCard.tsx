import { useState } from "react";
import type { ActionRow, SpecRow } from "@kdsah-hq/shared";
import { PasskeyButton } from "../../app/passkey.js";
import { useT } from "../../app/prefs.js";
import { Field } from "../../components/Field.js";
import { TextArea } from "../../components/TextArea.js";
import type { ProjectState } from "../../data/selectors.js";
import { milestoneReviewOf, sendBack, specAnswers } from "./model.js";
import { DecisionBar, LongText, ReadState, useDecider, useRead } from "./parts.js";

/** The send-back field and button, shared by the spec and the milestone review. */
const SendBack = ({
  decider,
  label,
}: {
  decider: ReturnType<typeof useDecider>;
  label: string;
}) => {
  const t = useT();
  const [comment, setComment] = useState("");
  const payload = sendBack(comment);
  return (
    <div className="flex flex-col gap-2">
      <TextArea
        label={label}
        hint={t("inbox.sendBackHint")}
        value={comment}
        maxLength={4000}
        onChange={(e) => {
          setComment(e.target.value);
        }}
      />
      <div>
        <PasskeyButton
          action={decider.passkey}
          label={t("inbox.sendBack")}
          disabled={payload === undefined}
          onConfirm={() => void decider.decide("deny", payload)}
        />
      </div>
    </div>
  );
};

/**
 * Approval 1, the spec (ADR 0039): the spec in full, each open question with its suggested default as
 * the answer, approve with the answers or send back with a comment.
 */
export const SpecCard = ({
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
  const current = state.spec.current;
  // Only the spec this item asks about: an older item shows its own summary.
  const isCurrent = current?.actionId === action.id;
  const read = useRead<SpecRow & { markdown?: string }>(
    isCurrent ? `/api/projects/${encodeURIComponent(projectId)}/spec` : undefined,
  );
  const questions = isCurrent ? current.questions : [];
  const [typed, setTyped] = useState<Record<string, string>>({});
  const open = action.status === "open";

  return (
    <div className="flex flex-col gap-4">
      {isCurrent ? (
        <ReadState read={read}>
          {(spec) =>
            spec.markdown === undefined ? null : (
              <LongText text={spec.markdown} label={t("inbox.spec.text")} />
            )
          }
        </ReadState>
      ) : action.body === undefined ? null : (
        <LongText text={action.body} label={t("inbox.spec.text")} />
      )}
      {questions.length === 0 ? null : (
        <fieldset className="flex flex-col gap-3" disabled={!open}>
          <legend className="mb-2 text-sm font-medium">{t("inbox.spec.questions")}</legend>
          {questions.map((q) => (
            <Field
              key={q.id}
              label={t("inbox.spec.question", { id: q.id, question: q.question })}
              hint={t("inbox.spec.default", { value: q.suggestedDefault })}
              value={typed[q.id] ?? q.suggestedDefault}
              maxLength={2000}
              onChange={(e) => {
                setTyped({ ...typed, [q.id]: e.target.value });
              }}
            />
          ))}
        </fieldset>
      )}
      {open ? (
        <DecisionBar decider={decider}>
          <div className="flex w-full flex-col gap-4">
            <div>
              <PasskeyButton
                action={decider.passkey}
                variant="primary"
                label={t("inbox.spec.approve")}
                onConfirm={() => void decider.decide("approve", specAnswers(questions, typed))}
              />
            </div>
            <SendBack decider={decider} label={t("inbox.sendBackWhy")} />
          </div>
        </DecisionBar>
      ) : null}
    </div>
  );
};

/** Approval 4, a milestone review (ADR 0040): the review in full; approve or send back. */
export const MilestoneCard = ({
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
  const review = milestoneReviewOf(state, action);
  const read = useRead<{ markdown: string }>(
    review?.path === undefined
      ? undefined
      : `/api/projects/${encodeURIComponent(projectId)}/milestones/${encodeURIComponent(review.milestoneId)}/review`,
  );
  const milestone = review === undefined ? undefined : state.milestones[review.milestoneId];
  return (
    <div className="flex flex-col gap-4">
      {milestone === undefined || milestone.acceptance.length === 0 ? null : (
        <div className="flex flex-col gap-1 text-sm">
          <p className="font-medium">{t("inbox.milestone.acceptance")}</p>
          <ul className="list-disc pl-5">
            {milestone.acceptance.map((line) => (
              <li key={line} lang="en">
                {line}
              </li>
            ))}
          </ul>
        </div>
      )}
      {review?.path === undefined ? (
        action.body === undefined ? null : (
          <LongText text={action.body} label={t("inbox.milestone.text")} />
        )
      ) : (
        <ReadState read={read}>
          {(r) => <LongText text={r.markdown} label={t("inbox.milestone.text")} />}
        </ReadState>
      )}
      {action.status === "open" ? (
        <DecisionBar decider={decider}>
          <div className="flex w-full flex-col gap-4">
            <div>
              <PasskeyButton
                action={decider.passkey}
                variant="primary"
                label={t("inbox.milestone.approve")}
                onConfirm={() => void decider.decide("approve")}
              />
            </div>
            <SendBack decider={decider} label={t("inbox.sendBackWhy")} />
          </div>
        </DecisionBar>
      ) : null}
    </div>
  );
};
