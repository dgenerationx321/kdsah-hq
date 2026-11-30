import { createInterface } from "node:readline/promises";

/** The terminal, injectable so commands are tested without one. */
export interface CliIo {
  out(text: string): void;
  err(text: string): void;
  /** Whether a person can answer questions (stdin and stdout are terminals). */
  interactive: boolean;
  /** Asks a question; returns the trimmed answer. Only called when `interactive`. */
  ask(question: string): Promise<string>;
}

export const processIo = (): CliIo => ({
  out: (text) => process.stdout.write(`${text}\n`),
  err: (text) => process.stderr.write(`${text}\n`),
  interactive: process.stdin.isTTY && process.stdout.isTTY,
  ask: async (question) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    try {
      return (await rl.question(question)).trim();
    } finally {
      rl.close();
    }
  },
});
