import { describe, expect, it } from "vitest";
import { absolutePath, normaliseSlashes, relativeTo } from "./paths.js";
import { parseShell, ShellParseError } from "./shell.js";
import { normaliseToolCall, patchPaths } from "./tool-call.js";

const argvs = (cmd: string): string[][] => parseShell(cmd).map((c) => c.argv);

describe("parseShell", () => {
  it("splits on operators and newlines, and keeps quoted words whole", () => {
    expect(argvs(`git add -A && git commit -m "a && b; c" ; echo 'x|y' | wc -l`)).toEqual([
      ["git", "add", "-A"],
      ["git", "commit", "-m", "a && b; c"],
      ["echo", "x|y"],
      ["wc", "-l"],
    ]);
    expect(argvs("npm test\nnpm run build || echo failed")).toEqual([
      ["npm", "test"],
      ["npm", "run", "build"],
      ["echo", "failed"],
    ]);
  });

  it("finds commands inside $(…), backticks, <(…) and sh -c", () => {
    expect(argvs(`echo "$(git push origin main)"`)).toContainEqual([
      "git",
      "push",
      "origin",
      "main",
    ]);
    expect(argvs("x=`git push origin main`")).toContainEqual(["git", "push", "origin", "main"]);
    expect(argvs("diff <(cat a) b")).toContainEqual(["cat", "a"]);
    expect(argvs(`bash -c "git push --force"`)).toContainEqual(["git", "push", "--force"]);
    expect(argvs(`sh -c 'sh -c "rm -rf x"'`)).toContainEqual(["rm", "-rf", "x"]);
  });

  it("reads a quoted heredoc as data and an unquoted one for substitutions", () => {
    const quoted = `git commit -F - <<'EOF'\nUse $(git push origin main) in docs\nEOF\necho done`;
    expect(argvs(quoted)).toEqual([
      ["git", "commit", "-F", "-"],
      ["echo", "done"],
    ]);
    const unquoted = `cat <<EOF\n$(git push origin main)\nEOF`;
    expect(argvs(unquoted)).toContainEqual(["git", "push", "origin", "main"]);
  });

  it("removes assignments and wrappers but remembers the wrappers", () => {
    const [cmd] = parseShell("GIT_TRACE=1 sudo -u root env -i nice -n 5 git push");
    expect(cmd?.argv).toEqual(["git", "push"]);
    expect(cmd?.wrappers).toEqual(["sudo", "env", "nice"]);
  });

  it("records redirections with their targets", () => {
    const [cmd] = parseShell("echo hi > out.txt 2>&1 >> log.txt < in.txt");
    expect(cmd?.redirects).toEqual([
      { op: ">", target: "out.txt" },
      { op: "2>&", target: "1" },
      { op: ">>", target: "log.txt" },
      { op: "<", target: "in.txt" },
    ]);
  });

  it("ignores loop and if keywords but checks the commands inside", () => {
    expect(argvs("for f in a b; do rm $f; done")).toEqual([
      ["(for)", "a", "b"],
      ["rm", "$f"],
    ]);
    expect(argvs("if test -f x; then git push origin main; fi")).toContainEqual([
      "git",
      "push",
      "origin",
      "main",
    ]);
  });

  it("reads redirections written without spaces, and file-descriptor numbers", () => {
    expect(parseShell("echo x>.git/hooks/pre-push")[0]?.redirects).toEqual([
      { op: ">", target: ".git/hooks/pre-push" },
    ]);
    expect(parseShell("cmd 2>err.log")[0]).toMatchObject({
      argv: ["cmd"],
      redirects: [{ op: "2>", target: "err.log" }],
    });
  });

  it("reports unquoted globs and braces, keeps quoted ones literal", () => {
    expect(parseShell("cat .e* 'a*b' x{1,2}")[0]?.globs).toEqual([".e*", "x{1,2}"]);
  });

  it("keeps heredoc bodies and assignments, and spots shells reading their input", () => {
    const [patch] = parseShell("apply_patch <<'EOF'\n*** Add File: a\nEOF");
    expect(patch?.stdin).toEqual(["*** Add File: a"]);
    expect(parseShell("A=1 B=2 git status")[0]?.assignments).toEqual(["A=1", "B=2"]);
    expect(parseShell("echo ls | bash").at(-1)?.readsScriptFromStdin).toBe(true);
    expect(parseShell("bash -s < x.sh")[0]?.readsScriptFromStdin).toBe(true);
  });

  it("finds commands run by env -S and find -exec", () => {
    expect(argvs("env -S 'git push origin main'")).toContainEqual([
      "git",
      "push",
      "origin",
      "main",
    ]);
    expect(argvs("find . -exec rm -rf {} \\;")).toContainEqual(["rm", "-rf", "{}"]);
  });

  it.each([
    [`echo "unclosed`],
    ["cat $'.env'"],
    ["trap 'rm -rf x' EXIT"],
    ["echo 'unclosed"],
    ["echo $(unclosed"],
    ["eval git push origin main"],
    ["case $x in a) rm -rf / ;; esac"],
    ["f() { git push; }"],
    ["cat <<EOF\nno end"],
  ])("refuses what it cannot read with certainty: %s", (cmd) => {
    expect(() => parseShell(cmd)).toThrow(ShellParseError);
  });
});

describe("paths", () => {
  it("normalises Windows and POSIX spellings", () => {
    expect(normaliseSlashes("C:\\Work\\app\\")).toBe("c:/Work/app");
    expect(absolutePath("../b/./c", "/w/a")).toBe("/w/b/c");
    expect(absolutePath("../../..", "/w")).toBeUndefined();
  });

  it("tells inside from outside, with case rules per file system", () => {
    expect(relativeTo("src/a.ts", "/w/app", "/w/app", false)).toEqual({
      inside: true,
      rel: "src/a.ts",
    });
    expect(relativeTo("../other/a.ts", "/w/app", "/w/app", false)).toEqual({ inside: false });
    expect(relativeTo("/w/app-evil/a", "/", "/w/app", false)).toEqual({ inside: false });
    expect(relativeTo("C:\\W\\App\\src\\a.ts", "/", "c:/w/app", true)).toEqual({
      inside: true,
      rel: "src/a.ts",
    });
    expect(relativeTo("C:\\W\\App\\src\\a.ts", "/", "c:/w/app", false)).toEqual({ inside: false });
  });
});

describe("normaliseToolCall", () => {
  it("maps each CLI's tools to what they do", () => {
    expect(normaliseToolCall("Write", { file_path: "/w/a.ts" })).toEqual({
      kind: "write",
      tool: "Write",
      paths: ["/w/a.ts"],
    });
    expect(normaliseToolCall("Bash", { command: "ls" })).toEqual({
      kind: "shell",
      tool: "Bash",
      command: "ls",
    });
    expect(
      normaliseToolCall("shell", { command: ["bash", "-lc", "git push --force"] }),
    ).toMatchObject({
      kind: "shell",
      command: `'bash' '-lc' 'git push --force'`,
    });
    expect(normaliseToolCall("WebFetch", { url: "https://a.b" })).toEqual({
      kind: "web",
      tool: "WebFetch",
      url: "https://a.b",
    });
    expect(normaliseToolCall("mcp__kdsah-hq__check_inbox", {})).toEqual({
      kind: "other",
      tool: "mcp__kdsah-hq__check_inbox",
    });
  });

  it("finds every file an apply_patch touches", () => {
    const patch = [
      "*** Begin Patch",
      "*** Add File: src/new.ts",
      "+x",
      "*** Update File: src/a.ts",
      "*** Move to: src/b.ts",
      "*** Delete File: .env",
      "*** End Patch",
    ].join("\n");
    expect(patchPaths(patch)).toEqual(["src/new.ts", "src/a.ts", "src/b.ts", ".env"]);
  });
});
