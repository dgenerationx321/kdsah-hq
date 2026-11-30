const REDACTED = "[REDACTED]";
const MIN_SECRET_LENGTH = 8;

/**
 * Secret values that must never reach a log line, even inside free text: daemon tokens now,
 * every SecretStore value later (§2.8 "anything from SecretStore").
 */
export interface SecretRegistry {
  add(value: string): void;
  remove(value: string): void;
  redact(text: string): string;
}

export const createSecretRegistry = (): SecretRegistry => {
  const values = new Set<string>();
  return {
    add(value) {
      // Very short values would redact ordinary words; real secrets are long.
      if (value.length >= MIN_SECRET_LENGTH) values.add(value);
    },
    remove(value) {
      values.delete(value);
    },
    redact(text) {
      let out = text;
      for (const value of values) if (out.includes(value)) out = out.split(value).join(REDACTED);
      return out;
    },
  };
};
