import { z } from "zod";

/** `.git/kdsah-hq/hooks.json`: what the hooks of one agent clone enforce (written on every start). */
export const HookConfigSchema = z.strictObject({
  version: z.literal(1),
  agentId: z.string().regex(/^[a-z][a-z0-9-]{1,31}$/u),
  authorName: z.string().min(1).max(100),
  authorEmail: z.string().min(3).max(200),
  defaultBranch: z.string().min(1).max(255),
});
export type HookConfig = z.infer<typeof HookConfigSchema>;
