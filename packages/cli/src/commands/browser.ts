import { execFile } from "node:child_process";

/**
 * Opens a URL in the default browser without a shell (the URL carries the browser token in its
 * fragment, so it must never be re-parsed by `cmd` or `sh`). Resolves false when no opener worked.
 */
export const openInBrowser = (
  url: string,
  platform: NodeJS.Platform = process.platform,
): Promise<boolean> => {
  const [command, args] =
    platform === "win32"
      ? ["rundll32", ["url.dll,FileProtocolHandler", url]]
      : platform === "darwin"
        ? ["open", [url]]
        : ["xdg-open", [url]];
  return new Promise((resolve) => {
    const child = execFile(command, args, { windowsHide: true, timeout: 15_000 }, (error) => {
      resolve(error === null);
    });
    child.unref();
  });
};
