import { useEffect, useState } from "react";
import type { StackDomainDecision, StackView } from "@kdsah-hq/shared";
import { errorText, type ErrorText } from "../../app/errors.js";
import { ErrorNote, PasskeyStatus, usePasskeyAction } from "../../app/passkey.js";
import { useT } from "../../app/prefs.js";
import { Button } from "../../components/Button.js";
import { Switch } from "../../components/Switch.js";
import { useHq } from "../../data/react.js";
import { StepFrame } from "./StepFrame.js";

/**
 * Step 7 (§1.7, OQ-20, ADR 0065): the network domains of the stacks detected in the repository. None is
 * reachable until decided here; allowing any is confirmed with the passkey, denying is not. A stack the
 * project's own registry defines is marked: anyone with push access can change those entries.
 */
export const StackStep = ({
  projectId,
  stack,
  onChanged,
  onNext,
}: {
  projectId: string;
  stack: StackView | undefined;
  onChanged: () => void;
  onNext: () => void;
}) => {
  const t = useT();
  const hq = useHq();
  const passkey = usePasskeyAction();
  const pending = stack?.domains.filter((d) => d.status === "pending") ?? [];
  const [allow, setAllow] = useState<Readonly<Record<string, boolean>>>({});
  const [error, setError] = useState<ErrorText>();
  const [busy, setBusy] = useState(false);
  // A new list (decided, or a stack changed) starts from "not allowed".
  const listKey = pending.map((d) => d.domain).join(" ");
  useEffect(() => {
    setAllow({});
  }, [listKey]);

  const sourceOf = (stackId: string) => stack?.stacks.find((s) => s.id === stackId);
  const path = `/api/projects/${encodeURIComponent(projectId)}/stack/domains`;

  const save = async (): Promise<void> => {
    const decisions: StackDomainDecision[] = pending.map((d) => ({
      domain: d.domain,
      stackId: d.stackId,
      decision: allow[d.domain] === true ? "allow" : "deny",
    }));
    if (decisions.length === 0) return;
    setError(undefined);
    if (decisions.some((d) => d.decision === "allow")) {
      const done = await passkey.run(
        { projectId, purpose: "stack-domains", decisions },
        (api, approval) => api.send<StackView>("POST", path, { decisions, approval }),
      );
      if (done !== undefined) onChanged();
      return;
    }
    const api = hq.api();
    if (api === undefined) return;
    setBusy(true);
    try {
      await api.send<StackView>("POST", path, { decisions });
      onChanged();
    } catch (e) {
      setError(errorText(t, e));
    } finally {
      setBusy(false);
    }
  };

  const allowing = pending.some((d) => allow[d.domain] === true);
  return (
    <StepFrame
      titleKey="setup.step.stack"
      leadKey="setup.stack.lead"
      done={stack !== undefined && pending.length === 0}
      onNext={onNext}
    >
      {stack === undefined ? (
        <p className="text-sm text-text-muted">{t("setup.checking")}</p>
      ) : stack.domains.length === 0 ? (
        <p className="text-sm">{t("setup.stack.none")}</p>
      ) : (
        <div className="flex flex-col gap-4">
          <ul className="flex flex-col divide-y divide-border" data-testid="setup-stack">
            {stack.domains.map((d) => {
              const entry = sourceOf(d.stackId);
              return (
                <li key={d.domain} className="flex flex-col gap-1 py-2">
                  {d.status === "pending" ? (
                    <Switch
                      label={t("setup.stack.allow", {
                        domain: d.domain,
                        stack: entry?.label ?? d.stackId,
                      })}
                      checked={allow[d.domain] === true}
                      onChange={(on) => {
                        setAllow((a) => ({ ...a, [d.domain]: on }));
                      }}
                    />
                  ) : (
                    <p className="text-sm">
                      {t(d.status === "allowed" ? "setup.stack.allowed" : "setup.stack.denied", {
                        domain: d.domain,
                        stack: entry?.label ?? d.stackId,
                      })}
                    </p>
                  )}
                  {entry?.source === "project" ? (
                    <p className="text-xs text-accent">
                      {t("setup.stack.fromProject", { file: entry.file ?? "" })}
                    </p>
                  ) : null}
                </li>
              );
            })}
          </ul>
          {pending.length === 0 ? null : (
            <div className="flex flex-col gap-2">
              <p className="max-w-prose text-xs text-text-muted">
                {t(allowing ? "setup.stack.needsPasskey" : "setup.stack.denyRest")}
              </p>
              <div>
                <Button
                  variant="primary"
                  disabled={busy || passkey.busy}
                  onClick={() => void save()}
                >
                  {t(allowing ? "setup.stack.saveAllow" : "setup.stack.saveDeny")}
                </Button>
              </div>
              <PasskeyStatus action={passkey} />
            </div>
          )}
        </div>
      )}
      {error === undefined ? null : <ErrorNote error={error} alert />}
    </StepFrame>
  );
};
