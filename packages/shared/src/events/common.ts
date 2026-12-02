import { z } from "zod";
import { FindingSchema } from "../mcp.js";

export type JsonValue =
  string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

export const JsonValueSchema: z.ZodType<JsonValue> = z.lazy(() =>
  z.union([
    z.string(),
    z.number(),
    z.boolean(),
    z.null(),
    z.array(JsonValueSchema),
    z.record(z.string(), JsonValueSchema),
  ]),
);

/** Token usage for one model response (§1.14). */
export const UsageSchema = z.strictObject({
  model: z.string().min(1).max(200),
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
  cacheRead: z.number().int().nonnegative(),
  cacheWrite: z.number().int().nonnegative(),
  usdEstimate: z.number().nonnegative().optional(),
});
export type Usage = z.infer<typeof UsageSchema>;

/** `submit_gate_report` without `prNumber` (§2.4); for gate `checks`, one finding per failed command. */
export const GateReportSchema = z.strictObject({
  verdict: z.enum(["pass", "fail"]),
  findings: z.array(FindingSchema),
});
export type GateReport = z.infer<typeof GateReportSchema>;

/** Builds one strict event member: `{ type, ...fields }` (§2.2). Unknown fields are rejected. */
export const defineEvent = <const T extends string, S extends z.ZodRawShape>(type: T, shape: S) =>
  z.strictObject({ type: z.literal(type), ...shape });
