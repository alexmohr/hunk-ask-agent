import { expect, test } from "bun:test";
import { buildPrompt, excerpt, invocation, parseQuestion } from "./ask";

const place = { filePath: "a.ts", hunkIndex: 1, side: "new" as const, line: 7, newRange: [7, 9] as const };

test("only notes that start with ? are questions", () => {
  expect(parseQuestion("fix this?")).toBeUndefined();
  expect(parseQuestion("?")).toBeUndefined();
  expect(parseQuestion("?? ")).toBeUndefined();
  expect(parseQuestion("? why\nhere")).toEqual({ text: "why\nhere", fresh: false });
  expect(parseQuestion(" ??why")).toEqual({ text: "why", fresh: true });
});

test("a long file is cut to the note's hunk", () => {
  const patch = `--- a/a.ts\n+++ b/a.ts\n@@ -1 +1 @@\n+${"x".repeat(50_000)}\n@@ -9 +9 @@\n+second\n`;
  expect(excerpt(patch, 1)).toBe("@@ -9 +9 @@\n+second\n");
  expect(excerpt(patch, 0).length).toBeLessThan(41_000);
});

test("the prompt names the lines, the other files and the thread", () => {
  const prompt = buildPrompt("why?", place, [{ who: "agent", text: "because" }],
    { title: "t", files: [{ path: "a.ts", patch: "@@ -1 +1 @@\n+x" }, { path: "b.ts", patch: "SECRET" }] });
  expect(prompt).toContain("a.ts, lines 7-9 on the new side");
  expect(prompt).toContain("Also changed: b.ts");
  expect(prompt).not.toContain("SECRET");
  expect(prompt).toContain("[agent] because");
  expect(prompt.endsWith("Question: why?")).toBe(true);
});

test("agents only get read tools and leave no session to fork", () => {
  const claude = invocation("claude", false).args;
  expect(claude[claude.indexOf("--tools") + 1]).toBe("Read,Grep,Glob");
  expect(claude).toContain("--no-session-persistence");
  expect(claude).toContain("--fork-session");
  expect(invocation("claude", true).args).not.toContain("--continue");
  expect(invocation("opencode", false).args).toEqual(["run", "--archived", "--agent", "diff-ask", "--continue", "--fork"]);
});
