import type { z } from "zod";

/** Error codes. Each later task adds the codes it first throws (full-project.md §2.8). */
export const HQ_ERROR_CODES = [
  "VALIDATION_FAILED",
  "CONFIG_INVALID",
  "CONFIG_VERSION_UNSUPPORTED",
  "EVENT_INVALID",
  "ILLEGAL_TRANSITION",
  "NOT_FOUND",
  "METHOD_NOT_ALLOWED",
  "UNAUTHORIZED",
  "FORBIDDEN",
  "CONFLICT",
  "PORT_IN_USE",
  "DAEMON_OUTDATED",
  "DAEMON_ALREADY_RUNNING",
  "DAEMON_STARTING",
  "DAEMON_UNRESPONSIVE",
  "PROJECT_REMOTE_EXISTS",
  "REQUEST_TOO_LARGE",
  "UNSUPPORTED_MEDIA_TYPE",
  "STORAGE_FAILED",
  "STORAGE_MIGRATION_FAILED",
  "SECRETS_UNAVAILABLE",
  "APPROVAL_REQUIRED",
  "PREREQUISITE_MISSING",
  "PROVIDER_RATE_LIMITED",
  "GIT_FAILED",
  "PR_NOT_OPEN",
  "NOTIFY_FAILED",
  "INTERNAL",
] as const;

export type HqErrorCode = (typeof HQ_ERROR_CODES)[number];

export interface HqErrorOptions {
  /** A command or Settings link that fixes the problem. Shown to the user next to the message. */
  fix?: string;
  cause?: unknown;
}

/** The only error type HQ throws across package boundaries. `message` is plain language. */
export class HqError extends Error {
  readonly code: HqErrorCode;
  readonly fix: string | undefined;

  constructor(code: HqErrorCode, message: string, options: HqErrorOptions = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = "HqError";
    this.code = code;
    this.fix = options.fix;
  }
}

export const isHqError = (value: unknown): value is HqError => value instanceof HqError;

const formatPath = (path: readonly PropertyKey[]): string =>
  path.reduce<string>((out, key) => {
    if (typeof key === "number") return `${out}[${String(key)}]`;
    const name = String(key);
    return out === "" ? name : `${out}.${name}`;
  }, "");

/** The plain-sentence part of one zod issue, without its path ("must be one of S, M, L"). */
export const sentenceFor = (issue: z.core.$ZodIssue): string => {
  switch (issue.code) {
    case "invalid_value":
      return `must be one of ${issue.values.map(String).join(", ")}`;
    case "unrecognized_keys":
      return `has unknown field${issue.keys.length > 1 ? "s" : ""} ${issue.keys.join(", ")}`;
    case "invalid_type":
      return `must be ${issue.expected}`;
    case "invalid_union": {
      // A discriminated union mismatch carries the allowed values at runtime, but zod's issue type
      // does not declare them, so read them defensively.
      const options: unknown = (issue as unknown as { options?: unknown }).options;
      return Array.isArray(options)
        ? `must be one of ${options.map(String).join(", ")}`
        : issue.message;
    }
    default:
      return issue.message;
  }
};

/**
 * One plain sentence per zod issue, e.g. "tasks[0].size must be one of S, M, L".
 * Agents and users read these (§2.4), so they name the field and say what is allowed.
 */
export const describeZodIssues = (issues: readonly z.core.$ZodIssue[]): string[] =>
  issues.map((issue) => {
    const where = formatPath(issue.path);
    return `${where === "" ? "value" : where} ${sentenceFor(issue)}`;
  });

export const hqErrorFromZod = (
  code: HqErrorCode,
  subject: string,
  error: z.ZodError,
  options: HqErrorOptions = {},
): HqError =>
  new HqError(code, `${subject}: ${describeZodIssues(error.issues).join("; ")}`, {
    ...options,
    cause: error,
  });
