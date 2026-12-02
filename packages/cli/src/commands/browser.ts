import { spawn } from "node:child_process";
import { join } from "node:path";

/**
 * The OS command that opens a URL. On Windows the full path of `rundll32.exe`: a bare name would be
 * looked up in the current folder first, where an agent could plant one (and it would get the link).
 */
export const openerFor = (
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv = process.env,
): { command: string; args: (url: string) => string[] } =>
  platform === "win32"
    ? {
        command: join(env.SystemRoot ?? "C:\\Windows", "System32", "rundll32.exe"),
        args: (url) => ["url.dll,FileProtocolHandler", url],
      }
    : platform === "darwin"
      ? { command: "open", args: (url) => [url] }
      : { command: "xdg-open", args: (url) => [url] };

/**
 * Opens a URL in the default browser without a shell (the URL carries the browser token in its
 * fragment, so it must never be re-parsed by `cmd` or `sh`). The opener is started and left alone —
 * `xdg-open` may wait for a newly started browser to exit — so this resolves true once it started and
 * false only when it could not be started at all.
 */
export const openInBrowser = (
  url: string,
  platform: NodeJS.Platform = process.platform,
): Promise<boolean> => {
  const opener = openerFor(platform);
  return new Promise((resolve) => {
    const child = spawn(opener.command, opener.args(url), {
      detached: true,
      stdio: "ignore",
      windowsHide: true,
    });
    child.once("spawn", () => {
      child.unref();
      resolve(true);
    });
    child.once("error", () => {
      resolve(false);
    });
  });
};
