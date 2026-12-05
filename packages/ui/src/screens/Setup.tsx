import { useCallback, useEffect, useRef, useState } from "react";
import type { SetupReport, SetupStateView, StackView } from "@kdsah-hq/shared";
import { errorText, type ErrorText } from "../app/errors.js";
import { ErrorNote } from "../app/passkey.js";
import { useT } from "../app/prefs.js";
import { PrefsBar } from "../app/PrefsBar.js";
import { Link, navigate, projectPath } from "../app/router.js";
import { usePageTitle } from "../app/title.js";
import { HudPanel } from "../components/Panel.js";
import { StatusGlyph } from "../components/StatusGlyph.js";
import { useHq, useHqState } from "../data/react.js";
import type { MessageKey } from "../i18n/en.js";
import { MachineStep, PrerequisitesStep } from "./setup/MachineSteps.js";
import {
  allRequiredDone,
  blockedBy,
  firstOpen,
  isDone,
  nextStep,
  OPTIONAL,
  STEPS,
  type Step,
  type WizardFacts,
} from "./setup/model.js";
import { RepoStep } from "./setup/RepoStep.js";
import {
  AccountsStep,
  PasskeyStep,
  PrdStep,
  SandboxStep,
  TelegramStep,
} from "./setup/SimpleSteps.js";
import { StackStep } from "./setup/StackStep.js";

const STEP_TITLE: Record<Step, MessageKey> = {
  machine: "setup.step.machine",
  prerequisites: "setup.step.prerequisites",
  sandbox: "setup.step.sandbox",
  repo: "setup.step.repo",
  accounts: "setup.step.accounts",
  passkey: "setup.step.passkey",
  stack: "setup.step.stack",
  telegram: "setup.step.telegram",
  prd: "setup.step.prd",
};

/** The project the wizard is setting up, kept in the address (`/setup?project=<id>`). */
const projectFromUrl = (): string | undefined => {
  const id = new URLSearchParams(window.location.search).get("project");
  return id === null || id === "" ? undefined : id;
};

const setProjectInUrl = (id: string | undefined): void => {
  const url = id === undefined ? "/setup" : `/setup?project=${encodeURIComponent(id)}`;
  window.history.replaceState(window.history.state, "", url);
};

/**
 * The setup wizard (§1.17, ADR 0064): each step ticked from real state, in the page's language, with
 * this operating system's commands only. Steps can be visited in any order; the ones that need an earlier
 * one say which. Finishing opens the project's PRD screen.
 */
export const Setup = () => {
  const t = useT();
  const hq = useHq();
  usePageTitle([t("setup.title"), t("app.name")]);
  // undefined: not chosen yet (the only project is taken); null: the user asked for another repository.
  const [projectId, setProjectId] = useState<string | null | undefined>(projectFromUrl);
  const [facts, setFacts] = useState<WizardFacts>({});
  const [step, setStep] = useState<Step>();
  const [checking, setChecking] = useState(false);
  const [finishing, setFinishing] = useState(false);
  const [error, setError] = useState<ErrorText>();
  const heading = useRef<HTMLHeadingElement>(null);
  // Opened without a project in the address: the machine's only project, if it has just one.
  const projects = useHqState((st) => st.projects);
  const only = projects.length === 1 ? projects[0]?.id : undefined;
  useEffect(() => {
    if (projectId === undefined && only !== undefined) {
      setProjectId(only);
      setProjectInUrl(only);
    }
  }, [projectId, only]);

  const loadChecks = useCallback(async () => {
    const api = hq.api();
    if (api === undefined) return;
    setChecking(true);
    try {
      const report = await api.get<SetupReport>("/api/setup/checks");
      setFacts((f) => ({ ...f, report }));
    } catch (e) {
      setError(errorText(t, e));
    } finally {
      setChecking(false);
    }
  }, [hq, t]);

  const loadState = useCallback(async () => {
    const api = hq.api();
    if (api === undefined) return;
    try {
      const query =
        typeof projectId === "string" ? `?project=${encodeURIComponent(projectId)}` : "";
      const state = await api.get<SetupStateView>(`/api/setup/state${query}`);
      const stack =
        state.project === undefined
          ? undefined
          : await api
              .get<StackView>(`/api/projects/${encodeURIComponent(state.project.id)}/stack`)
              .catch(() => undefined);
      setFacts((f) => ({ ...f, state, stack }));
      setError(undefined);
    } catch (e) {
      setError(errorText(t, e));
    }
  }, [hq, projectId, t]);

  useEffect(() => {
    void loadChecks();
  }, [loadChecks]);
  useEffect(() => {
    void loadState();
  }, [loadState]);

  // Open at the first step not done, once everything has loaded.
  const loaded = facts.report !== undefined && facts.state !== undefined;
  useEffect(() => {
    if (loaded && step === undefined) setStep(firstOpen(facts));
  }, [loaded, step, facts]);

  const go = (next: Step | undefined): void => {
    if (next === undefined) return;
    setStep(next);
    // The new step's panel is read from its heading.
    requestAnimationFrame(() => {
      document.querySelector<HTMLElement>("[data-setup-panel]")?.focus();
    });
  };

  const chooseProject = (id: string | undefined): void => {
    setProjectId(id ?? null);
    setProjectInUrl(id);
  };

  const finish = async (): Promise<void> => {
    const api = hq.api();
    const id = facts.state?.project?.id;
    if (api === undefined || id === undefined) return;
    setFinishing(true);
    try {
      await api.send("POST", "/api/setup/finish", {});
      await hq.refreshProjects();
      navigate(projectPath(id, "prd"));
    } catch (e) {
      setError(errorText(t, e));
      setFinishing(false);
    }
  };

  const current = step ?? "machine";
  const blocked = blockedBy(current, facts);
  const onNext = () => {
    go(nextStep(current));
  };
  const project = facts.state?.project;

  return (
    <main className="mx-auto flex min-h-screen w-full max-w-5xl flex-col gap-6 px-4 py-8">
      <HudPanel>
        <div className="flex flex-col gap-3">
          <Link href="/" className="w-fit text-sm text-text-muted underline underline-offset-4">
            {t("passkeys.toLobby")}
          </Link>
          <h1 ref={heading} data-page-heading tabIndex={-1}>
            {t("setup.title")}
          </h1>
          <p className="max-w-prose text-sm text-text-muted">{t("setup.lead")}</p>
        </div>
      </HudPanel>
      {error === undefined ? null : <ErrorNote error={error} alert />}
      <div className="grid gap-6 md:grid-cols-[15rem_minmax(0,1fr)]">
        <nav aria-label={t("setup.steps")}>
          <ol className="flex flex-col gap-1" data-testid="setup-steps">
            {STEPS.map((s, i) => {
              const done = isDone(s, facts);
              const here = s === current;
              return (
                <li key={s}>
                  <button
                    type="button"
                    aria-current={here ? "step" : undefined}
                    onClick={() => {
                      go(s);
                    }}
                    className={[
                      "flex w-full items-center gap-3 rounded-sm px-2 py-2 text-left text-sm",
                      here ? "bg-raised font-medium" : "hover:bg-raised",
                    ].join(" ")}
                  >
                    <span className="num w-5 text-right text-xs text-text-muted">{i + 1}</span>
                    <StatusGlyph status={done ? "passed" : here ? "working" : "waiting"} />
                    <span className="flex-1">{t(STEP_TITLE[s])}</span>
                    {OPTIONAL.has(s) ? (
                      <span className="text-xs text-text-muted">{t("setup.optional")}</span>
                    ) : null}
                    <span className="sr-only">{t(done ? "setup.done" : "setup.notDone")}</span>
                  </button>
                </li>
              );
            })}
          </ol>
        </nav>
        <div data-setup-panel tabIndex={-1} className="flex min-w-0 flex-col gap-4 outline-none">
          {!loaded ? (
            <p className="text-sm text-text-muted">{t("setup.checking")}</p>
          ) : blocked !== undefined ? (
            <p className="text-sm" role="status">
              {t("setup.needsFirst", { step: t(STEP_TITLE[blocked]) })}
            </p>
          ) : current === "machine" ? (
            <MachineStep report={facts.report} onNext={onNext} />
          ) : current === "prerequisites" ? (
            <PrerequisitesStep
              report={facts.report}
              checking={checking}
              onRecheck={() => void loadChecks()}
              onNext={onNext}
            />
          ) : current === "sandbox" ? (
            <SandboxStep
              state={facts.state}
              sbxInstalled={facts.report?.checks.find((c) => c.id === "sbx")?.status === "ok"}
              onChanged={() => void loadState()}
              onNext={onNext}
            />
          ) : current === "repo" ? (
            <RepoStep state={facts.state} onProject={chooseProject} onNext={onNext} />
          ) : current === "accounts" ? (
            <AccountsStep state={facts.state} onChanged={() => void loadState()} onNext={onNext} />
          ) : current === "passkey" ? (
            <PasskeyStep state={facts.state} onChanged={() => void loadState()} onNext={onNext} />
          ) : current === "stack" && project !== undefined ? (
            <StackStep
              projectId={project.id}
              stack={facts.stack}
              onChanged={() => void loadState()}
              onNext={onNext}
            />
          ) : current === "telegram" ? (
            <TelegramStep state={facts.state} onNext={onNext} />
          ) : (
            <PrdStep
              state={facts.state}
              canFinish={allRequiredDone(facts)}
              busy={finishing}
              onFinish={() => void finish()}
            />
          )}
        </div>
      </div>
      <PrefsBar />
    </main>
  );
};
