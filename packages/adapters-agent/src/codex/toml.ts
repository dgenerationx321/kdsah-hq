/**
 * Inline TOML values for Codex's `-c key=value` overrides (ADR 0016). Strings use TOML basic-string
 * escaping, which JSON's string escaping is a subset of (`\"`, `\\`, `\n`, `\uXXXX`; JSON never emits
 * `\/`). Only what the adapter needs: strings, numbers, booleans, arrays and inline tables.
 */
export type TomlValue = string | number | boolean | TomlValue[] | { [key: string]: TomlValue };

const BARE_KEY = /^[A-Za-z0-9_-]+$/u;

const key = (name: string): string => (BARE_KEY.test(name) ? name : JSON.stringify(name));

export const tomlInline = (value: TomlValue): string => {
  if (typeof value === "string") return JSON.stringify(value);
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (Array.isArray(value)) return `[${value.map(tomlInline).join(", ")}]`;
  return `{ ${Object.entries(value)
    .map(([k, v]) => `${key(k)} = ${tomlInline(v)}`)
    .join(", ")} }`;
};

/** One `-c` pair: `key.path=value`. */
export const override = (path: string[], value: TomlValue): string[] => [
  "-c",
  `${path.map(key).join(".")}=${tomlInline(value)}`,
];
