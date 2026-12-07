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
import { ApiError } from "../data/api.js";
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
import { TestRunStep } from "./setup/TestRunStep.js";

const STEP_TITLE: Record<Step, MessageKey> = {
  machine: "setup.step.machine",
  prerequisites: "setup.step.prerequisites",
  sandbox: "setup.step.sandbox",
  repo: "setup.step.repo",
  accounts: "setup.step.accounts",
  passkey: "setup.step.passkey",
  stack: "setup.step.stack",
  telegram: "setup.step.telegram",
  testrun: "setup.step.testrun",
  prd: "setup.step.prd",
};

/**
 * The project the wizard is setting up, kept in the address (`/setup?project=<id>`); `/setup?new=1`
 * starts with a new repository. null: none chosen yet.
 */
const projectFromUrl = (): string | null | undefined => {
  const params = new URLSearchParams(window.location.search);
  if (params.get("new") === "1") return null;
  const id = params.get("project");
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
  // Opened with no project in the address: the machine's only project, if it has just one (the list is
  // loaded before any screen shows). null: a new repository (the user asked for one).
  const projects = useHqState((st) => st.projects);
  const [projectId, setProjectId] = useState<string | null>(() => {
    const fromUrl = projectFromUrl();
    if (fromUrl !== undefined) return fromUrl;
    return projects.length === 1 ? (projects[0]?.id ?? null) : null;
  });
  const [facts, setFacts] = useState<WizardFacts>({});
  const [step, setStep] = useState<Step>();
  const [checking, setChecking] = useState(false);
  const [finishing, setFinishing] = useState(false);
  const [error, setError] = useState<ErrorText>();
  const heading = useRef<HTMLHeadingElement>(null);
  // The project taken by default goes into the address too, so a reload keeps it.
  useEffect(() => {
    if (projectFromUrl() === undefined && projectId !== null) setProjectInUrl(projectId);
  }, [projectId]);
  /** Only the newest state request is applied (a slower, older answer never overwrites it). */
  const latest = useRef(0);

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
    const mine = ++latest.current;
    try {
      const query = projectId === null ? "" : `?project=${encodeURIComponent(projectId)}`;
      const state = await api.get<SetupStateView>(`/api/setup/state${query}`);
      const stack =
        state.project === undefined
          ? undefined
          : await api.get<StackView>(`/api/projects/${encodeURIComponent(state.project.id)}/stack`);
      if (mine !== latest.current) return;
      setFacts((f) => ({ ...f, state, stack }));
      setError(undefined);
    } catch (e) {
      if (mine !== latest.current) return;
      // A project in the address that no longer exists: start without one.
      if (e instanceof ApiError && e.code === "NOT_FOUND" && projectId !== null) {
        setProjectId(null);
        setProjectInUrl(undefined);
        return;
      }
      setError(errorText(t, e));
    }
  }, [hq, projectId, t]);

  useEffect(() => {
    void loadChecks();
  }, [loadChecks]);
  useEffect(() => {
    void loadState();
  }, [loadState]);
  const reloadState = useCallback(() => {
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
      document.querySelector<HTMLElement>("[data-setup-panel] [data-step-heading]")?.focus();
    });
  };

  const chooseProject = (id: string | undefined): void => {
    setProjectId(id ?? null);
    setProjectInUrl(id);
    // The Lobby and the palette list it at once.
    if (id !== undefined) void hq.refreshProjects();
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
          <Link
            href="/"
            onClick={() => {
              // Back to the Lobby on purpose: it does not send this tab to the wizard again.
              try {
                sessionStorage.setItem("hq.setupLeft", "1");
              } catch {
                // Without storage the Lobby may offer the wizard again; nothing is lost.
              }
            }}
            className="w-fit text-sm text-text-muted underline underline-offset-4"
          >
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
              // Nothing is current until the wizard knows where to open (or the user picks a step).
              const here = step !== undefined && s === step;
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
        <div data-setup-panel className="flex min-w-0 flex-col gap-4">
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
            <RepoStep
              state={facts.state}
              onProject={chooseProject}
              onChanged={() => void loadState()}
              onNext={onNext}
            />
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
          ) : current === "testrun" ? (
            <TestRunStep state={facts.state} onChanged={reloadState} onNext={onNext} />
          ) : current === "telegram" ? (
            <TelegramStep state={facts.state} onChanged={() => void loadState()} onNext={onNext} />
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
