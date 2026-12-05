import { z } from "zod";
import { AccountProviderSchema, type AccountProvider } from "./events/access.js";
import { ProjectIdSchema } from "./ids.js";

/** How an account authenticates (§1.5 `accounts.kind`). */
export const AccountKindSchema = z.enum(["subscription", "api_key", "oauth", "pat", "bot_token"]);
export type AccountKind = z.infer<typeof AccountKindSchema>;

/** Which kinds each provider supports (§1.6 accounts and auth, §1.11 credentials, §1.18). */
export const ACCOUNT_KINDS: Readonly<Record<AccountProvider, readonly AccountKind[]>> = {
  anthropic: ["subscription", "api_key"],
  openai: ["oauth", "api_key"],
  github: ["pat"],
  gitlab: ["pat"],
  telegram: ["bot_token"],
};

/**
 * A Telegram bot token as BotFather gives it: the bot's number, a colon, then letters, digits, `_` and
 * `-` (§1.18, ADR 0062). Only such tokens are kept, so none holds characters a URL would rewrite past the
 * log redaction.
 */
export const TelegramTokenSchema = z.string().regex(/^\d{3,20}:[A-Za-z0-9_-]{30,100}$/u, {
  error: "must be the token BotFather gave you, like 123456789:AAE…",
});

/** Kinds where the CLI holds the login itself, so HQ stores no secret (§1.6 sign-in queue). */
export const SECRETLESS_KINDS: readonly AccountKind[] = ["subscription", "oauth"];

/**
 * `POST /api/accounts` body (§2.3). The secret goes straight to the SecretStore and is never stored,
 * logged or returned; only its reference is kept in global.db (§1.5).
 */
export const ConnectAccountSchema = z
  .strictObject({
    provider: AccountProviderSchema,
    kind: AccountKindSchema,
    label: z
      .string()
      .min(1, { error: "must not be empty" })
      .max(60, { error: "must be at most 60 characters" }),
    // At least 8 characters, so log redaction always recognises it; at most 1024, so every OS
    // keychain can hold it (Windows Credential Manager stops at 2560 bytes).
    secret: z
      .string()
      .min(8, { error: "must be at least 8 characters (real keys and tokens are longer)" })
      .max(1024, { error: "must be at most 1024 characters" })
      .refine((v) => v.trim() !== "", { error: "must not be blank" })
      .optional(),
    /** GitLab only: a self-hosted instance's base URL (§1.11). Never carries credentials. */
    baseUrl: z
      .url({ protocol: /^https$/, error: "must be an https:// URL" })
      .refine(
        (v) => {
          const url = new URL(v);
          return url.username === "" && url.password === "" && url.search === "" && url.hash === "";
        },
        { error: "must not contain a user name, password, query or fragment" },
      )
      .optional(),
    /** GitHub/GitLab only: the token belongs to this project (a fine-grained, single-repo token). */
    projectId: ProjectIdSchema.optional(),
  })
  .superRefine((body, ctx) => {
    const kinds = ACCOUNT_KINDS[body.provider];
    if (!kinds.includes(body.kind)) {
      ctx.addIssue({
        code: "custom",
        path: ["kind"],
        message: `must be one of ${kinds.join(", ")} for ${body.provider}`,
      });
    }
    const secretless = SECRETLESS_KINDS.includes(body.kind);
    if (secretless && body.secret !== undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["secret"],
        message: `must be absent for ${body.kind}: the CLI keeps that login itself`,
      });
    }
    if (!secretless && body.secret === undefined) {
      ctx.addIssue({ code: "custom", path: ["secret"], message: `is required for ${body.kind}` });
    }
    if (body.projectId !== undefined && body.provider !== "github" && body.provider !== "gitlab") {
      ctx.addIssue({
        code: "custom",
        path: ["projectId"],
        message: "is only for GitHub and GitLab tokens",
      });
    }
    if (
      body.provider === "telegram" &&
      body.secret !== undefined &&
      !TelegramTokenSchema.safeParse(body.secret).success
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["secret"],
        message: "must be the token BotFather gave you, like 123456789:AAE…",
      });
    }
    if (body.baseUrl !== undefined && body.provider !== "gitlab") {
      ctx.addIssue({
        code: "custom",
        path: ["baseUrl"],
        message: "is only for self-hosted GitLab",
      });
    }
  });
export type ConnectAccount = z.infer<typeof ConnectAccountSchema>;

/** An account as the API returns it: never the secret, only whether one is stored. */
export const AccountSummarySchema = z.strictObject({
  id: z.string().min(1),
  provider: AccountProviderSchema,
  kind: AccountKindSchema,
  label: z.string(),
  hasSecret: z.boolean(),
  baseUrl: z.string().optional(),
  projectId: z.string().optional(),
  createdAt: z.string(),
});
export type AccountSummary = z.infer<typeof AccountSummarySchema>;
