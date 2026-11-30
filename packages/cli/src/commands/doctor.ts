import type { SetupCheck, SetupReport } from "@kdsah-hq/shared";

const MARK: Readonly<Record<SetupCheck["status"], string>> = {
  ok: "ok",
  missing: "MISSING",
  outdated: "TOO OLD",
  skipped: "n/a",
};

/** The doctor report: one block per tool with what it is for and, if needed, the install command. */
export const formatSetupReport = (report: SetupReport): string => {
  const { machine } = report;
  const lines = [
    `Machine: ${machine.os} ${machine.release}, ${String(machine.ramGb)} GB RAM, ${String(machine.cpus)} CPUs`,
    `Suggested maximum agents at once: ${String(machine.suggestedMaxAgents)} (you can change this later)`,
    "",
  ];
  for (const check of report.checks) {
    const version = check.version === undefined ? "" : ` (${check.version})`;
    lines.push(`[${MARK[check.status]}] ${check.label}${version}`);
    lines.push(`      ${check.explain}`);
    if (check.fix !== undefined) lines.push(`      Fix: ${check.fix}`);
  }
  lines.push(
    "",
    report.ok
      ? "All required tools are ready."
      : "Some required tools are missing; see the fixes above.",
  );
  return lines.join("\n");
};
