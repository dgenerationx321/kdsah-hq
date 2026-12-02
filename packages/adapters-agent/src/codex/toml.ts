import { HqError } from "@kdsah-hq/shared";

/**
 * Inline TOML values for Codex's `-c key=value` overrides (ADR 0016). Strings use TOML basic-string
 * escaping: JSON's escapes are valid TOML, and the two characters JSON leaves raw but TOML forbids in a
 * basic string — DEL (U+007F) — or cannot hold — lone surrogates — are escaped or refused. Only what the
 * adapter needs: strings, finite numbers, booleans, arrays and inline tables with bare keys.
 */
export type TomlValue = string | number | boolean | TomlValue[] | { [key: string]: TomlValue };

const BARE_KEY = /^[A-Za-z0-9_-]+$/u;
const LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/u;

const bareKey = (name: string): string => {
  // Codex splits -c keys on "." and does not read quoted keys: only bare keys work.
  if (!BARE_KEY.test(name)) {
    throw new HqError("INTERNAL", `TOML key ${JSON.stringify(name)} must be a bare key`);
  }
  return name;
};

const tomlString = (text: string): string => {
  if (LONE_SURROGATE.test(text)) {
    throw new HqError("INTERNAL", "A TOML string cannot hold a lone surrogate");
  }
  return JSON.stringify(text).replaceAll("\u007f", "\\u007F");
};

export const tomlInline = (value: TomlValue): string => {
  if (typeof value === "string") return tomlString(value);
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new HqError("INTERNAL", "TOML numbers must be finite");
    return String(value);
  }
  if (typeof value === "boolean") return String(value);
  if (Array.isArray(value)) return `[${value.map(tomlInline).join(", ")}]`;
  return `{ ${Object.entries(value)
    .map(([k, v]) => `${bareKey(k)} = ${tomlInline(v)}`)
    .join(", ")} }`;
};

/** One `-c` pair: `key.path=value`. */
export const override = (path: string[], value: TomlValue): string[] => [
  "-c",
  `${path.map(bareKey).join(".")}=${tomlInline(value)}`,
];
