import type { SetupReport, SetupStateView, StackView } from "@kdsah-hq/shared";

/** The wizard's steps (§1.17 with OQ-29, OQ-20 and OQ-32), in order: the test run before the PRD. */
export const STEPS = [
  "machine",
  "prerequisites",
  "sandbox",
  "repo",
  "accounts",
  "passkey",
  "stack",
  "telegram",
  "testrun",
  "prd",
] as const;
export type Step = (typeof STEPS)[number];

/** Steps the user may leave undone and still finish (§1.17 "Optional Telegram pairing"). */
export const OPTIONAL: ReadonlySet<Step> = new Set<Step>(["telegram", "testrun"]);

/** What the wizard knows so far; undefined while not loaded. */
export interface WizardFacts {
  report?: SetupReport | undefined;
  state?: SetupStateView | undefined;
  stack?: StackView | undefined;
}

/** Whether a step is verified done, from real state only (the green tick, §1.17). */
export const isDone = (step: Step, facts: WizardFacts): boolean => {
  const { report, state, stack } = facts;
  switch (step) {
    case "machine":
      return report !== undefined;
    case "prerequisites":
      return report?.ok === true;
    case "sandbox":
      return state !== undefined && state.sandboxMode !== null;
    case "repo":
      // A GitHub or GitLab repository needs a token HQ can use (ADR 0070).
      return state?.project?.gitToken === true;
    case "accounts":
      return (state?.aiAccounts ?? 0) > 0;
    case "passkey":
      return state?.passkey === true;
    case "stack":
      // Nothing detected, or every detected domain decided.
      return stack?.domains.every((d) => d.status !== "pending") === true;
    case "telegram":
      return state?.telegram.paired === true;
    case "testrun":
      // Its pull request merged (OQ-32: the whole loop proven).
      return state?.project?.testRun?.status === "done";
    case "prd":
      return (state?.project?.inputs ?? 0) > 0;
  }
};

/** Steps that need a step before them done first (a project, a passkey). */
export const blockedBy = (step: Step, facts: WizardFacts): Step | undefined => {
  if ((step === "stack" || step === "prd" || step === "testrun") && !isDone("repo", facts)) {
    return "repo";
  }
  if (step === "testrun" && !isDone("sandbox", facts)) return "sandbox";
  if (step === "testrun" && !isDone("accounts", facts)) return "accounts";
  if ((step === "stack" || step === "testrun") && !isDone("passkey", facts)) return "passkey";
  return undefined;
};

/** Where the wizard opens: the first step not done yet (optional ones skipped), else the last. */
export const firstOpen = (facts: WizardFacts): Step =>
  STEPS.find((s) => !OPTIONAL.has(s) && !isDone(s, facts)) ?? "prd";

/** The step after `step`, if any. */
export const nextStep = (step: Step): Step | undefined => STEPS[STEPS.indexOf(step) + 1];

/** Whether every required step is done (finishing is offered then). */
export const allRequiredDone = (facts: WizardFacts): boolean =>
  STEPS.every((s) => OPTIONAL.has(s) || s === "prd" || isDone(s, facts));
