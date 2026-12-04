import { useId, useState } from "react";
import type { ActionRow, DraftTask } from "@kdsah-hq/shared";
import { PasskeyButton } from "../../app/passkey.js";
import { useT } from "../../app/prefs.js";
import { Button } from "../../components/Button.js";
import { TextArea } from "../../components/TextArea.js";
import type { ProjectState } from "../../data/selectors.js";
import {
  incompleteNames,
  sendBack,
  teamEdited,
  teamEditPayload,
  teamEditRows,
  teamProposalOf,
  type TeamRoleEdit,
} from "./model.js";
import { DecisionBar, LongText, useDecider } from "./parts.js";

const selectClass =
  "h-9 rounded-sm border-2 border-border-input bg-surface px-2 text-sm text-text disabled:opacity-50";

/** A labelled native select (keyboard and screen readers know it). */
const Select = <T extends string>({
  label,
  value,
  options,
  onChange,
  disabled = false,
}: {
  label: string;
  value: T;
  options: readonly { value: T; label: string }[];
  onChange: (value: T) => void;
  disabled?: boolean;
}) => {
  const id = useId();
  return (
    <span className="flex flex-col gap-1">
      <label htmlFor={id} className="text-xs text-text-muted">
        {label}
      </label>
      <select
        id={id}
        className={selectClass}
        value={value}
        disabled={disabled}
        onChange={(e) => {
          onChange(e.target.value as T);
        }}
      >
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </span>
  );
};

/** One role's edit row: keep it, how many, which CLI and tier, names. */
const RoleEditor = ({
  row,
  onChange,
}: {
  row: TeamRoleEdit;
  onChange: (row: TeamRoleEdit) => void;
}) => {
  const t = useT();
  const keepId = useId();
  return (
    <li className="flex flex-col gap-2 border-b border-border py-3 last:border-b-0">
      <span className="flex items-center gap-2">
        <input
          id={keepId}
          type="checkbox"
          checked={row.keep}
          className="size-4 accent-[var(--accent)]"
          onChange={(e) => {
            onChange({ ...row, keep: e.target.checked });
          }}
        />
        <label htmlFor={keepId} className="text-sm font-medium">
          {t("inbox.team.keepRole", { role: row.role })}
        </label>
      </span>
      <div className="flex flex-wrap items-end gap-3">
        <Select
          label={t("inbox.team.count")}
          value={String(row.count) as "1" | "2" | "3" | "4"}
          disabled={!row.keep}
          options={(["1", "2", "3", "4"] as const).map((n) => ({ value: n, label: n }))}
          onChange={(v) => {
            onChange({ ...row, count: Number(v) });
          }}
        />
        <Select
          label={t("inbox.team.cli")}
          value={row.cli}
          disabled={!row.keep}
          options={[
            { value: "claude", label: "Claude Code" },
            { value: "codex", label: "Codex" },
          ]}
          onChange={(v) => {
            onChange({ ...row, cli: v });
          }}
        />
        <Select
          label={t("inbox.team.tier")}
          value={row.modelTier ?? "default"}
          disabled={!row.keep}
          options={[
            { value: "default", label: t("inbox.team.tier.default") },
            { value: "small", label: t("inbox.team.tier.small") },
            { value: "medium", label: t("inbox.team.tier.medium") },
            { value: "large", label: t("inbox.team.tier.large") },
          ]}
          onChange={(v) => {
            const next: TeamRoleEdit = { ...row };
            if (v === "default") delete next.modelTier;
            else next.modelTier = v;
            onChange(next);
          }}
        />
      </div>
      {row.keep ? (
        <div className="flex flex-wrap gap-2">
          {Array.from({ length: row.count }, (_, i) => (
            <span key={i} className="flex flex-col gap-1">
              <label className="text-xs text-text-muted" htmlFor={`${keepId}-n${String(i)}`}>
                {t("inbox.team.name", { n: i + 1 })}
              </label>
              <input
                id={`${keepId}-n${String(i)}`}
                className="h-9 w-36 rounded-sm border-2 border-border-input bg-surface px-2 text-sm"
                maxLength={40}
                value={row.names[i] ?? ""}
                onChange={(e) => {
                  const names = [...row.names];
                  names[i] = e.target.value;
                  onChange({ ...row, names });
                }}
              />
            </span>
          ))}
        </div>
      ) : null}
    </li>
  );
};

/** The draft plan the team is for: milestones in order, each with its tasks. */
const DraftPlan = ({ state }: { state: ProjectState }) => {
  const t = useT();
  const milestones = Object.values(state.draftMilestones).sort((a, b) => a.position - b.position);
  if (milestones.length === 0) return null;
  const tasksOf = (id: string): DraftTask[] =>
    Object.values(state.draftTasks)
      .filter((task) => task.milestoneId === id)
      .sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true }));
  return (
    <section className="flex flex-col gap-2" data-testid="draft-plan">
      <h4 className="text-sm font-medium">{t("inbox.team.plan")}</h4>
      <ol className="flex flex-col gap-3">
        {milestones.map((m) => (
          <li key={m.id} className="flex flex-col gap-1">
            <span className="text-sm">
              <span className="num text-text-muted">{m.id}</span>{" "}
              <span className="font-medium" lang="en">
                {m.title}
              </span>
            </span>
            <ul className="flex flex-col gap-0.5 pl-4 text-xs">
              {tasksOf(m.id).map((task) => (
                <li key={task.id} className="flex flex-wrap gap-2">
                  <span className="num text-text-muted">{task.id}</span>
                  <span lang="en">{task.title}</span>
                  <span className="text-text-muted">
                    {task.role} · {task.size}
                  </span>
                </li>
              ))}
            </ul>
          </li>
        ))}
      </ol>
    </section>
  );
};

/** Pending changes to tasks already approved (ADR 0036). */
const PlanChanges = ({ state }: { state: ProjectState }) => {
  const t = useT();
  const changes = Object.values(state.planChanges);
  if (changes.length === 0) return null;
  return (
    <section className="flex flex-col gap-2">
      <h4 className="text-sm font-medium">{t("inbox.team.changes")}</h4>
      <ul className="flex flex-col gap-1 text-xs">
        {changes.map((c) => (
          <li key={c.taskId} className="flex flex-col">
            <span>
              <span className="num">{c.taskId}</span>{" "}
              {c.cancel === true ? t("inbox.team.cancelTask") : Object.keys(c.changes).join(", ")}
            </span>
            <span className="text-text-muted" lang="en">
              {c.reason}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
};

/**
 * Approval 2, the team and plan (§1.9, ADR 0035): who the lead proposes and why, the estimate, the
 * draft plan and changes to approved tasks; approve, edit (count, CLI, tier, names, remove a role) or
 * send back.
 */
export const TeamCard = ({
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
  const proposal = teamProposalOf(state, action);
  const [editing, setEditing] = useState(false);
  const [rows, setRows] = useState<TeamRoleEdit[]>(() =>
    proposal === undefined ? [] : teamEditRows(proposal),
  );
  const [comment, setComment] = useState("");
  if (proposal === undefined) {
    return action.body === undefined ? null : (
      <LongText text={action.body} label={t("kind.team")} />
    );
  }
  const p = proposal.proposal;
  const edit = teamEditPayload(rows);
  const changed = teamEdited(proposal, rows);
  const unnamed = incompleteNames(rows);
  const back = sendBack(comment);
  return (
    <div className="flex flex-col gap-4">
      <p className="max-w-prose text-sm" lang="en">
        {p.reason}
      </p>
      <div className="overflow-x-auto">
        <table className="w-full text-left text-sm" data-testid="team-agents">
          <thead className="text-xs text-text-muted">
            <tr>
              <th className="py-1 pr-4 font-normal">{t("inbox.team.role")}</th>
              <th className="py-1 pr-4 font-normal">{t("inbox.team.count")}</th>
              <th className="py-1 pr-4 font-normal">{t("inbox.team.cli")}</th>
              <th className="py-1 pr-4 font-normal">{t("inbox.team.tier")}</th>
              <th className="py-1 font-normal">{t("inbox.team.why")}</th>
            </tr>
          </thead>
          <tbody>
            {p.agents.map((a) => (
              <tr key={a.role} className="border-t border-border align-top">
                <td className="py-1.5 pr-4 font-medium">{a.role}</td>
                <td className="num py-1.5 pr-4">{a.count}</td>
                <td className="py-1.5 pr-4">{a.cli === "claude" ? "Claude Code" : "Codex"}</td>
                <td className="py-1.5 pr-4">{t(`inbox.team.tier.${a.modelTier ?? "default"}`)}</td>
                <td className="py-1.5 text-text-muted" lang="en">
                  {a.why}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="num text-xs text-text-muted">
        {t("inbox.team.estimate", {
          milestones: p.estimate.milestones,
          parallel: p.parallelMax,
          tokens: p.estimate.tokensByMilestone.map((x) => t(`inbox.team.tokens.${x}`)).join(", "),
        })}
      </p>
      <DraftPlan state={state} />
      <PlanChanges state={state} />
      {action.status === "open" ? (
        <DecisionBar decider={decider}>
          <div className="flex w-full flex-col gap-4">
            <div className="flex flex-wrap gap-2">
              <PasskeyButton
                action={decider.passkey}
                variant="primary"
                label={t("inbox.team.approve")}
                disabled={editing && changed}
                onConfirm={() => void decider.decide("approve")}
              />
              <Button
                aria-expanded={editing}
                onClick={() => {
                  setEditing(!editing);
                }}
              >
                {t(editing ? "inbox.team.stopEditing" : "inbox.team.edit")}
              </Button>
            </div>
            {editing ? (
              <div className="flex flex-col gap-2" data-testid="team-edit">
                <ul>
                  {rows.map((row, i) => (
                    <RoleEditor
                      key={row.role}
                      row={row}
                      onChange={(next) => {
                        setRows(rows.map((r, j) => (j === i ? next : r)));
                      }}
                    />
                  ))}
                </ul>
                <div>
                  <PasskeyButton
                    action={decider.passkey}
                    variant="primary"
                    label={t("inbox.team.sendEdit")}
                    disabled={!changed || edit === undefined || unnamed.length > 0}
                    onConfirm={() => void decider.decide("edit", edit)}
                  />
                </div>
                {unnamed.length === 0 ? null : (
                  <p className="text-xs text-danger" role="alert">
                    {t("inbox.team.namesIncomplete", { roles: unnamed.join(", ") })}
                  </p>
                )}
              </div>
            ) : null}
            <div className="flex flex-col gap-2">
              <TextArea
                label={t("inbox.sendBackWhy")}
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
                  disabled={back === undefined}
                  onConfirm={() => void decider.decide("deny", back)}
                />
              </div>
            </div>
          </div>
        </DecisionBar>
      ) : null}
    </div>
  );
};
