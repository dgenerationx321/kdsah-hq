import { z } from "zod";
import { HOOK_NAMES } from "@kdsah-hq/shared";

/** `${task.id}`, `${task.title}`, `${task.branch}` are the only placeholders a script may use. */
const TEMPLATE = /\$\{(?!task\.(?:id|title|branch)\})[^}]*\}/;
const Templated = z.string().refine((value) => !TEMPLATE.test(value), {
  error: "may only use ${task.id}, ${task.title} or ${task.branch}",
});

const RelativePath = z
  .string()
  .min(1)
  .refine((p) => !p.startsWith("/") && !p.includes("..") && !/^[A-Za-z]:/.test(p), {
    error: "must be a path inside the workspace",
  });

const Step = z.union([
  z.strictObject({
    hook: z.enum(HOOK_NAMES),
    tool: z
      .strictObject({ name: z.string().min(1), input: z.record(z.string(), z.unknown()) })
      .optional(),
  }),
  z.strictObject({
    mcp: z.enum(["get_my_task", "set_my_status", "write_handoff", "check_inbox"]),
    args: z.record(z.string(), z.unknown()).default({}),
  }),
  z.strictObject({ write: z.strictObject({ path: RelativePath, content: z.string() }) }),
  z.strictObject({ git: z.enum(["branch", "commit", "push"]) }),
  z.strictObject({ open_pr: z.strictObject({ title: Templated, body: Templated.default("") }) }),
  z.strictObject({
    usage: z.strictObject({
      model: z.string().min(1),
      input: z.number().int().nonnegative(),
      output: z.number().int().nonnegative(),
    }),
  }),
  z.strictObject({ pause_point: z.string().regex(/^[a-z0-9-]+$/) }),
  z.strictObject({
    wait_for: z.strictObject({
      pr_state: z.literal("merged"),
      timeoutMs: z.number().int().positive().max(600_000),
    }),
  }),
  z.strictObject({ sleep: z.number().int().nonnegative().max(600_000) }),
  z.strictObject({ exit: z.number().int().min(0).max(255) }),
  z.strictObject({ stall: z.number().int().nonnegative().max(3_600_000) }),
]);
export type FakeStep = z.infer<typeof Step>;

/**
 * A fake agent's script (phase-0.md §4): what a real agent would do, step by step, with no model.
 * Every step must be safe to run again after a crash (the runner checks each effect first).
 */
export const FakeScriptSchema = z.strictObject({
  version: z.literal(1),
  agent: z.strictObject({ name: z.string().min(1).max(40) }),
  steps: z.array(Step).min(1),
});
export type FakeScript = z.infer<typeof FakeScriptSchema>;
export type FakeScriptInput = z.input<typeof FakeScriptSchema>;

/** Where the fake agent finds HQ and its git remote; written by the adapter, read by the runner. */
export const FakeAgentConfigSchema = z.strictObject({
  version: z.literal(1),
  agentId: z.string().min(1),
  agentName: z.string().min(1),
  hooksBase: z.url(),
  mcpUrl: z.url(),
  /** The agent's own token (§1.6), in a git-excluded file with owner-only permissions. */
  token: z.string().min(20),
  provider: z.strictObject({ kind: z.literal("local"), bare: z.string().min(1) }),
  defaultBranch: z.string().min(1),
});
export type FakeAgentConfig = z.infer<typeof FakeAgentConfigSchema>;

export const FAKE_DIR = ".fake-agent";
/** Written by the fake agent with its pid when it finishes, inside FAKE_DIR. */
export const EXITED_FILE = "exited";
