import { parse as parseYaml, YAMLParseError } from "yaml";
import type { z } from "zod";
import { HqError, hqErrorFromZod } from "../errors.js";

export type ConfigFormat = "json" | "yaml";

const readText = (text: string, format: ConfigFormat, label: string): unknown => {
  try {
    return format === "json" ? JSON.parse(text) : parseYaml(text);
  } catch (cause) {
    const where =
      cause instanceof YAMLParseError && cause.linePos !== undefined
        ? ` at line ${String(cause.linePos[0].line)}`
        : "";
    throw new HqError("CONFIG_INVALID", `${label} is not valid ${format.toUpperCase()}${where}`, {
      cause,
      fix: `Fix the syntax in ${label}, or delete it to let HQ recreate it.`,
    });
  }
};

/** Reads a config file's version; a version newer than this build supports is a clear error. */
export const assertSupportedVersion = (input: unknown, label: string, latest: number): void => {
  if (typeof input !== "object" || input === null || !("version" in input)) return;
  const { version } = input;
  if (typeof version === "number" && version > latest) {
    throw new HqError(
      "CONFIG_VERSION_UNSUPPORTED",
      `${label} is version ${String(version)}, but this KDSah-HQ supports up to version ${String(latest)}`,
      { fix: "Update KDSah-HQ: npx kdsah-hq@latest" },
    );
  }
};

/** Validates already-parsed config data; throws `HqError('CONFIG_INVALID')` with plain reasons. */
export const validateConfig = <S extends z.ZodType>(
  schema: S,
  input: unknown,
  label: string,
  latestVersion: number,
): z.infer<S> => {
  assertSupportedVersion(input, label, latestVersion);
  const result = schema.safeParse(input);
  if (!result.success)
    throw hqErrorFromZod("CONFIG_INVALID", `${label} is not valid`, result.error);
  return result.data;
};

/** Parses config file text (JSON or YAML) and validates it against its schema. */
export const parseConfig = <S extends z.ZodType>(
  schema: S,
  text: string,
  format: ConfigFormat,
  label: string,
  latestVersion: number,
): z.infer<S> => validateConfig(schema, readText(text, format, label), label, latestVersion);
