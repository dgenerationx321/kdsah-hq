import { closeSync, mkdirSync, openSync, readdirSync, rmSync, writeSync } from "node:fs";
import { join } from "node:path";
import { Writable } from "node:stream";
import type { Clock } from "@kdsah-hq/shared";
import type { SecretRegistry } from "./secret-registry.js";

export interface DailyFileStreamOptions {
  dir: string;
  /** File prefix: `<name>-YYYY-MM-DD.log`. */
  name: string;
  clock: Clock;
  keepDays?: number;
  secrets?: SecretRegistry;
}

const day = (date: Date): string => date.toISOString().slice(0, 10);

/**
 * JSON-lines log file per UTC day (§2.8 "rotated daily"), with old files deleted. Writes are
 * synchronous so the last lines before a crash are on disk, and each line passes through the
 * secret registry before it is written.
 */
export class DailyFileStream extends Writable {
  private readonly options: Required<Omit<DailyFileStreamOptions, "secrets">> & {
    secrets: SecretRegistry | undefined;
  };
  private currentDay: string | undefined;
  private fd: number | undefined;

  constructor(options: DailyFileStreamOptions) {
    super({ decodeStrings: false });
    this.options = { keepDays: 14, ...options, secrets: options.secrets };
    mkdirSync(options.dir, { recursive: true, mode: 0o700 });
  }

  fileFor(date: Date): string {
    return join(this.options.dir, `${this.options.name}-${day(date)}.log`);
  }

  override _write(
    chunk: unknown,
    _encoding: BufferEncoding,
    done: (error?: Error | null) => void,
  ): void {
    try {
      const now = this.options.clock.now();
      if (day(now) !== this.currentDay) this.rotate(now);
      const text = typeof chunk === "string" ? chunk : String(chunk);
      if (this.fd !== undefined) writeSync(this.fd, this.options.secrets?.redact(text) ?? text);
      done();
    } catch (error) {
      done(error instanceof Error ? error : new Error(String(error)));
    }
  }

  override _final(done: (error?: Error | null) => void): void {
    this.closeFile();
    done();
  }

  override _destroy(error: Error | null, done: (error?: Error | null) => void): void {
    this.closeFile();
    done(error);
  }

  private rotate(now: Date): void {
    this.closeFile();
    this.currentDay = day(now);
    this.fd = openSync(this.fileFor(now), "a", 0o600);
    this.prune(now);
  }

  private prune(now: Date): void {
    const cutoff = day(new Date(now.getTime() - this.options.keepDays * 24 * 60 * 60 * 1000));
    const pattern = new RegExp(`^${this.options.name}-(\\d{4}-\\d{2}-\\d{2})\\.log$`);
    for (const file of readdirSync(this.options.dir)) {
      const fileDay = pattern.exec(file)?.[1];
      if (fileDay !== undefined && fileDay < cutoff)
        rmSync(join(this.options.dir, file), { force: true });
    }
  }

  private closeFile(): void {
    if (this.fd !== undefined) closeSync(this.fd);
    this.fd = undefined;
  }
}
