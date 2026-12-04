import { describe, expect, it } from "vitest";

import { parseGitDiff } from "./diff.js";

describe("parseGitDiff", () => {
  it("joins name-status, numstat and the patch by position, renames and binaries included", () => {
    const nameStatus = "M\0a.ts\0R090\0old.ts\0new.ts\0A\0img.png\0";

    const numstat = "2\t1\ta.ts\0" + "1\t0\t\0old.ts\0new.ts\0" + "-\t-\timg.png\0";

    const patch = [
      "diff --git a/a.ts b/a.ts",

      "index 1..2 100644",

      "--- a/a.ts",

      "+++ b/a.ts",

      "@@ -1 +1,2 @@",

      "-x",

      "+y",

      "+z",

      "diff --git a/old.ts b/new.ts",

      "similarity index 90%",

      "rename from old.ts",

      "rename to new.ts",

      "@@ -3,0 +4 @@",

      "+w",

      "diff --git a/img.png b/img.png",

      "new file mode 100644",

      "Binary files /dev/null and b/img.png differ",

      "",
    ].join("\n");

    expect(parseGitDiff(nameStatus, numstat, patch)).toEqual([
      {
        path: "a.ts",

        status: "modified",

        additions: 2,

        deletions: 1,

        patch: "@@ -1 +1,2 @@\n-x\n+y\n+z",
      },

      {
        path: "new.ts",

        previousPath: "old.ts",

        status: "renamed",

        additions: 1,

        deletions: 0,

        patch: "@@ -3,0 +4 @@\n+w",
      },

      { path: "img.png", status: "added", additions: 0, deletions: 0 },
    ]);
  });

  it("gives a type change (file to symlink) both of its sections, and later files their own", () => {
    const nameStatus = "T\0link\0M\0b.ts\0";
    const numstat = "1\t1\tlink\0" + "1\t0\tb.ts\0";
    const patch = [
      "diff --git a/link b/link",
      "deleted file mode 100644",
      "@@ -1 +0,0 @@",
      "-text",
      "diff --git a/link b/link",
      "new file mode 120000",
      "@@ -0,0 +1 @@",
      "+target",
      "diff --git a/b.ts b/b.ts",
      "@@ -1 +1,2 @@",
      "+more",
      "",
    ].join("\n");
    expect(parseGitDiff(nameStatus, numstat, patch)).toEqual([
      {
        path: "link",
        status: "modified",
        additions: 1,
        deletions: 1,
        patch: "@@ -1 +0,0 @@\n-text\n@@ -0,0 +1 @@\n+target",
      },
      {
        path: "b.ts",
        status: "modified",
        additions: 1,
        deletions: 0,
        patch: "@@ -1 +1,2 @@\n+more",
      },
    ]);
  });

  it("is empty for an empty diff", () => {
    expect(parseGitDiff("", "", "")).toEqual([]);
  });
});
