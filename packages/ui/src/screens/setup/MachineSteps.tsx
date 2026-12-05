import type { SetupCheck, SetupReport } from "@kdsah-hq/shared";
import { useT } from "../../app/prefs.js";
import { Button } from "../../components/Button.js";
import { StatusGlyph, type Status } from "../../components/StatusGlyph.js";
import type { MessageKey } from "../../i18n/en.js";
import { Command, StepFrame } from "./StepFrame.js";

/** Each check's name and one plain sentence (§1.17), in the page's language. */
const CHECK_TEXT: Record<SetupCheck["id"], { label: MessageKey; explain: MessageKey }> = {
  node: { label: "setup.check.node", explain: "setup.check.node.explain" },
  git: { label: "setup.check.git", explain: "setup.check.git.explain" },
  "gh-or-glab": { label: "setup.check.gh", explain: "setup.check.gh.explain" },
  tmux: { label: "setup.check.tmux", explain: "setup.check.tmux.explain" },
  sbx: { label: "setup.check.sbx", explain: "setup.check.sbx.explain" },
  keychain: { label: "setup.check.keychain", explain: "setup.check.keychain.explain" },
};

const OS_NAME: Record<SetupReport["machine"]["os"], MessageKey> = {
  macos: "setup.os.macos",
  windows: "setup.os.windows",
  linux: "setup.os.linux",
};

const glyphOf = (check: SetupCheck): Status =>
  check.status === "ok"
    ? "passed"
    : check.status === "skipped"
      ? "stopped"
      : check.required
        ? "failed"
        : "waiting";

const STATUS_TEXT: Record<SetupCheck["status"], MessageKey> = {
  ok: "setup.status.ok",
  missing: "setup.status.missing",
  outdated: "setup.status.outdated",
  skipped: "setup.status.skipped",
};

/** Step 1: this machine, and how many agents it can run at once. */
export const MachineStep = ({
  report,
  onNext,
}: {
  report: SetupReport | undefined;
  onNext: () => void;
}) => {
  const t = useT();
  return (
    <StepFrame
      titleKey="setup.step.machine"
      leadKey="setup.machine.lead"
      done={report !== undefined}
      onNext={onNext}
    >
      {report === undefined ? (
        <p className="text-sm text-text-muted">{t("setup.checking")}</p>
      ) : (
        <dl
          className="grid max-w-md grid-cols-[auto_1fr] gap-x-6 gap-y-2 text-sm"
          data-testid="setup-machine"
        >
          <dt className="text-text-muted">{t("setup.machine.os")}</dt>
          <dd>{t(OS_NAME[report.machine.os])}</dd>
          <dt className="text-text-muted">{t("setup.machine.ram")}</dt>
          <dd className="num">{t("setup.machine.gb", { n: report.machine.ramGb })}</dd>
          <dt className="text-text-muted">{t("setup.machine.cpus")}</dt>
          <dd className="num">{report.machine.cpus}</dd>
          <dt className="text-text-muted">{t("setup.machine.agents")}</dt>
          <dd className="num font-medium">{report.machine.suggestedMaxAgents}</dd>
        </dl>
      )}
    </StepFrame>
  );
};

/**
 * Step 2: the tools HQ needs, each with one plain sentence, and for a missing one the command for this
 * operating system only (§1.17).
 */
export const PrerequisitesStep = ({
  report,
  checking,
  onRecheck,
  onNext,
}: {
  report: SetupReport | undefined;
  checking: boolean;
  onRecheck: () => void;
  onNext: () => void;
}) => {
  const t = useT();
  return (
    <StepFrame
      titleKey="setup.step.prerequisites"
      leadKey="setup.prerequisites.lead"
      done={report?.ok === true}
      onNext={onNext}
    >
      {report === undefined ? (
        <p className="text-sm text-text-muted">{t("setup.checking")}</p>
      ) : (
        <ul className="flex flex-col divide-y divide-border" data-testid="setup-checks">
          {report.checks.map((check) => (
            <li
              key={check.id}
              className="flex flex-col gap-2 py-3"
              data-testid={`check-${check.id}`}
            >
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <StatusGlyph status={glyphOf(check)} />
                <span className="font-medium">{t(CHECK_TEXT[check.id].label)}</span>
                <span className="text-xs text-text-muted">
                  {t(STATUS_TEXT[check.status])}
                  {check.required ? "" : ` (${t("setup.optional")})`}
                </span>
                {check.version === undefined ? null : (
                  <span className="num text-xs text-text-muted" lang="en">
                    {check.version}
                  </span>
                )}
              </div>
              <p className="max-w-prose text-xs text-text-muted">
                {t(CHECK_TEXT[check.id].explain)}
              </p>
              {check.fix === undefined ? null : <Command text={check.fix} />}
            </li>
          ))}
        </ul>
      )}
      <div>
        <Button disabled={checking} onClick={onRecheck}>
          {t("setup.recheck")}
        </Button>
      </div>
    </StepFrame>
  );
};
