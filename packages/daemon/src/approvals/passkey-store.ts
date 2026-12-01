import { eq } from "drizzle-orm";
import type { GlobalDb } from "../storage/global/open-global-db.js";
import { passkeys } from "../storage/global/schema.js";
import { withSqliteErrors } from "../storage/sqlite/errors.js";

export type PasskeyRow = typeof passkeys.$inferSelect;

/** Passkeys in global.db (ADR 0011): public keys and their signature counters only. */
export interface PasskeyStore {
  all(): PasskeyRow[];
  byCredentialId(credentialId: string): PasskeyRow | undefined;
  add(row: PasskeyRow): void;
  /** Records a use: the new signature counter and the time. */
  touch(id: string, counter: number, at: string): void;
  clear(): void;
}

export const createPasskeyStore = (globalDb: GlobalDb): PasskeyStore => ({
  all: () => withSqliteErrors("reading passkeys", () => globalDb.db.select().from(passkeys).all()),
  byCredentialId: (credentialId) =>
    withSqliteErrors("reading a passkey", () =>
      globalDb.db.select().from(passkeys).where(eq(passkeys.credentialId, credentialId)).get(),
    ),
  add: (row) => {
    withSqliteErrors("saving a passkey", () => globalDb.db.insert(passkeys).values(row).run());
  },
  touch: (id, counter, at) => {
    withSqliteErrors("updating a passkey", () =>
      globalDb.db
        .update(passkeys)
        .set({ counter, lastUsedAt: at })
        .where(eq(passkeys.id, id))
        .run(),
    );
  },
  clear: () => {
    withSqliteErrors("removing passkeys", () => globalDb.db.delete(passkeys).run());
  },
});
