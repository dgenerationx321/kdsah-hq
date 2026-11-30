import { z } from "zod";

/**
 * Hook payloads in Claude Code's shape. Unknown fields are ignored on purpose: CLIs add fields between
 * versions, and the fields HQ uses are checked here (pinned per CLI version by contract tests in P1).
 */
export const HookPayloadSchema = z.object({
  session_id: z.string().min(1).max(200).optional(),
  transcript_path: z.string().max(4096).optional(),
  cwd: z.string().max(4096).optional(),
  hook_event_name: z.string().max(100).optional(),
  tool_name: z.string().min(1).max(100).optional(),
  tool_input: z.unknown().optional(),
  message: z.string().max(10_000).optional(),
});
export type HookPayload = z.infer<typeof HookPayloadSchema>;
