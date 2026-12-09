import type { Widening } from "@kdsah-hq/core";
import type {
  NetworkPreset,
  NotificationSettings,
  NotifyEvent,
  ProjectSettings,
} from "@kdsah-hq/shared";
import type { MessageKey } from "../../i18n/en.js";

/** The Settings form's pure parts (P3-09 part B, ADR 0043, ADR 0056). */

/** The project form as typed: every number is the text in its field. */
export interface Draft {
  mode: ProjectSettings["mode"];
  maxParallel: string;
  maxGateRounds: string;
  dailyBudgetUsd: string;
  projectBudgetUsd: string;
  maxAgents: string;
  /** On-demand roles Autopilot may add, separated by commas or spaces. */
  roles: string;
  /** Autopilot merges PRs that pass every gate (OQ-37, ADR 0086). */
  autoMerge: boolean;
  preset: NetworkPreset;
  /** The project's allowed websites, one per line. */
  domains: string;
}

export type DraftErrors = Partial<Record<keyof Draft, MessageKey>>;

const text = (n: number | undefined): string => (n === undefined ? "" : String(n));

export const toDraft = (s: ProjectSettings): Draft => ({
  mode: s.mode,
  maxParallel: String(s.limits.maxParallel),
  maxGateRounds: String(s.limits.maxGateRounds),
  dailyBudgetUsd: text(s.limits.dailyBudgetUsd),
  projectBudgetUsd: text(s.limits.projectBudgetUsd),
  maxAgents: text(s.limits.maxAgents),
  roles: s.limits.allowedOnDemandRoles.join(", "),
  autoMerge: s.limits.autoMerge === true,
  preset: s.network.preset,
  domains: s.network.project.join("\n"),
});

const ROLE = /^[a-z][a-z0-9-]{1,39}$/u;
// The shape `network.yaml` accepts (DomainSchema): a bare domain; it also covers its subdomains.
const DOMAIN = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/u;

// Plain digits only: Number() would also take "0x10", "1e3" and "+3", which nobody means here.
const whole = (value: string): number | undefined => {
  const v = value.trim();
  const n = Number(v);
  return /^\d+$/u.test(v) && Number.isSafeInteger(n) && n >= 1 ? n : undefined;
};
const money = (value: string): number | undefined => {
  const v = value.trim();
  const n = Number(v);
  return /^\d+(\.\d+)?$/u.test(v) && Number.isFinite(n) && n > 0 ? n : undefined;
};
const list = (value: string, split: RegExp): string[] => [
  ...new Set(
    value
      .split(split)
      .map((v) => v.trim().toLowerCase())
      .filter((v) => v !== ""),
  ),
];

/** The settings the form describes, or which fields to fix (each with its message). */
export const fromDraft = (
  d: Draft,
): { settings: ProjectSettings; errors?: undefined } | { errors: DraftErrors } => {
  const errors: DraftErrors = {};
  const maxParallel = whole(d.maxParallel);
  if (maxParallel === undefined) errors.maxParallel = "settings.error.whole";
  const maxGateRounds = whole(d.maxGateRounds);
  if (maxGateRounds === undefined) errors.maxGateRounds = "settings.error.whole";
  const optional = <T>(value: string, parse: (v: string) => T | undefined, key: keyof Draft) => {
    if (value.trim() === "") return undefined;
    const parsed = parse(value);
    if (parsed === undefined) {
      errors[key] = key === "maxAgents" ? "settings.error.whole" : "settings.error.money";
    }
    return parsed;
  };
  const dailyBudgetUsd = optional(d.dailyBudgetUsd, money, "dailyBudgetUsd");
  const projectBudgetUsd = optional(d.projectBudgetUsd, money, "projectBudgetUsd");
  const maxAgents = optional(d.maxAgents, whole, "maxAgents");
  const roles = list(d.roles, /[\s,]+/u);
  if (roles.some((r) => !ROLE.test(r))) errors.roles = "settings.error.role";
  const domains = list(d.domains, /\s+/u);
  if (domains.some((v) => !DOMAIN.test(v))) errors.domains = "settings.error.domain";
  else if (domains.length > 200) errors.domains = "settings.error.domains";
  if (Object.keys(errors).length > 0 || maxParallel === undefined || maxGateRounds === undefined) {
    return { errors };
  }
  return {
    settings: {
      mode: d.mode,
      limits: {
        maxParallel,
        maxGateRounds,
        ...(dailyBudgetUsd === undefined ? {} : { dailyBudgetUsd }),
        ...(projectBudgetUsd === undefined ? {} : { projectBudgetUsd }),
        ...(maxAgents === undefined ? {} : { maxAgents }),
        allowedOnDemandRoles: roles,
        ...(d.autoMerge ? { autoMerge: true } : {}),
      },
      network: { preset: d.preset, project: domains },
    },
  };
};

const PRESET_LABEL: Record<NetworkPreset, MessageKey> = {
  strict: "settings.preset.strict",
  balanced: "settings.preset.balanced",
  open: "settings.preset.open",
};

/** At most five new websites are named, as the daemon's own list does. */
const someDomains = (domains: readonly string[]): string =>
  `${domains.slice(0, 5).join(", ")}${domains.length > 5 ? " …" : ""}`;

/**
 * One widening reason in the reader's words: its message key, its values, and values that are
 * themselves messages (`labels`, such as the preset's name) for the caller to translate.
 */
export const wideningText = (
  w: Widening,
): { key: MessageKey; vars?: Record<string, string>; labels?: Record<string, MessageKey> } => {
  switch (w.kind) {
    case "autopilot":
      return { key: "settings.widen.autopilot" };
    case "maxParallel":
      return { key: "settings.widen.maxParallel" };
    case "maxGateRounds":
      return { key: "settings.widen.maxGateRounds" };
    case "dailyBudget":
      return { key: "settings.widen.dailyBudget" };
    case "projectBudget":
      return { key: "settings.widen.projectBudget" };
    case "maxAgents":
      return { key: "settings.widen.maxAgents" };
    case "autoMerge":
      return { key: "settings.widen.autoMerge" };
    case "roles":
      return { key: "settings.widen.roles", vars: { roles: w.roles.join(", ") } };
    case "preset":
      return { key: "settings.widen.preset", labels: { preset: PRESET_LABEL[w.preset] } };
    case "domains":
      return { key: "settings.widen.domains", vars: { domains: someDomains(w.domains) } };
  }
};

/** The notification form as typed: quiet hours on or off, and their times as `HH:MM`. */
export interface NotifyDraft {
  events: Record<NotifyEvent, boolean>;
  quiet: boolean;
  from: string;
  to: string;
}

export const toNotifyDraft = (n: NotificationSettings): NotifyDraft => ({
  events: { ...n.events },
  quiet: n.quietHours !== undefined,
  from: n.quietHours?.from ?? "22:00",
  to: n.quietHours?.to ?? "07:00",
});

const CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/u;

/** The notification settings the form describes, or why quiet hours cannot be saved. */
export const fromNotifyDraft = (
  d: NotifyDraft,
): { settings: NotificationSettings } | { error: MessageKey; field: "from" | "to" } => {
  if (!d.quiet) return { settings: { events: { ...d.events } } };
  if (!CLOCK.test(d.from)) return { error: "settings.error.clock", field: "from" };
  if (!CLOCK.test(d.to)) return { error: "settings.error.clock", field: "to" };
  if (d.from === d.to) return { error: "settings.error.sameClock", field: "to" };
  return { settings: { events: { ...d.events }, quietHours: { from: d.from, to: d.to } } };
};
