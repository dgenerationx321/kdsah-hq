import { execFile } from "node:child_process";

export interface ExecResult {
  ok: boolean;
  stdout: string;
}

/** Runs a program to probe it (`git --version`); never through a shell. */
export type Exec = (command: string, args: readonly string[]) => Promise<ExecResult>;

export const systemExec: Exec = (command, args) =>
  new Promise((resolve) => {
    execFile(command, [...args], { timeout: 5_000, windowsHide: true }, (error, stdout) => {
      resolve({ ok: error === null, stdout });
    });
  });
