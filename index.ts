import { execFile, execFileSync, spawn } from "node:child_process";
import { closeSync, mkdirSync, openSync, readdirSync, readFileSync, rmSync, statSync, writeSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type {
  ExtensionChangeset, ExtensionEventContext, ExtensionReviewNote, HunkExtensionAPI,
} from "hunkdiff/extension";
import { type AgentName, type Said, buildPrompt, invocation, parseQuestion } from "./ask";

const TIMEOUT = 10 * 60_000;
const KEEP = 30 * 24 * 60 * 60_000;
const ANSWERS = join(process.env.XDG_STATE_HOME || join(homedir(), ".local", "state"), "hunk-ask");

const COMPOSING = new Set(["hunk.review.startNote", "hunk.review.replyToActiveNote", "hunk.review.editActiveNote"]);

interface Known extends Said { parent?: string }

function run(command: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(command, args, { maxBuffer: 32 << 20, timeout: 30_000 }, (error, stdout, stderr) =>
      error ? reject(new Error(stderr.trim() || error.message)) : resolve(stdout));
  });
}

// Both agents pick the session to fork by directory, and those usually start at the root.
function repoRoot(cwd: string): string {
  try {
    return execFileSync("git", ["rev-parse", "--show-toplevel"], { cwd, encoding: "utf-8", stdio: ["ignore", "pipe", "ignore"] }).trim() || cwd;
  } catch {
    return cwd;
  }
}

function prune(): void {
  try {
    for (const name of readdirSync(ANSWERS)) {
      const file = join(ANSWERS, name);
      if (name.endsWith(".md") && Date.now() - statSync(file).mtimeMs > KEEP) rmSync(file, { force: true });
    }
  } catch {
    // Nothing was asked yet.
  }
}

// The agent writes to the file itself and is detached, so an answer survives closing hunk.
function ask(agent: AgentName, fresh: boolean, cwd: string, prompt: string, file: string): Promise<string> {
  const { command, args } = invocation(agent, fresh);
  const start = statSync(file).size;
  const out = openSync(file, "a");
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, detached: true, stdio: ["pipe", out, "pipe"] });
    closeSync(out);
    let errors = "";
    let late = false;
    const timer = setTimeout(() => {
      late = true;
      if (child.pid) process.kill(-child.pid);
    }, TIMEOUT);
    child.stderr!.on("data", (chunk: Buffer) => { errors = (errors + chunk).slice(-2000); });
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      const answer = readFileSync(file).subarray(start).toString("utf-8").trim();
      if (late) reject(new Error(`no answer after ${TIMEOUT / 60_000} minutes`));
      else if (code || !answer) reject(new Error(answer || errors.trim() || `${command} exited with ${code}`));
      else resolve(answer);
    });
    child.stdin!.on("error", () => {});
    child.stdin!.end(prompt);
  });
}

// The running executable, since hunk need not be on PATH.
function hunkSession(...args: string[]): Promise<string> {
  return run(process.execPath, ["session", ...args, "--json"]);
}

async function sessionId(): Promise<string> {
  const { sessions } = JSON.parse(await hunkSession("list"));
  const id = sessions.find((entry: { pid: number }) => entry.pid === process.pid)?.sessionId;
  if (!id) throw new Error("this window is not registered with hunk's daemon");
  return id;
}

async function reply(note: string, author: string, text: string, focus = false): Promise<string> {
  const args = ["comment", "add", await sessionId(), `--reply-to=${note}`, `--summary=${text}`, `--author=${author}`];
  return JSON.parse(await hunkSession(...args, ...(focus ? ["--focus"] : []))).result.commentId;
}

async function remove(note: string): Promise<void> {
  await hunkSession("comment", "rm", await sessionId(), note);
}

export default function (hunk: HunkExtensionAPI) {
  // Any repository's hunk config can set this, so only known names count.
  const agent: AgentName = hunk.config.agent === "opencode" ? "opencode" : "claude";
  const notes = new Map<string, Known>();
  let changeset: ExtensionChangeset | undefined;
  let pending = 0;
  let count = 0;

  function root(id: string): string {
    let at = id;
    for (let up = notes.get(at)?.parent; up && notes.has(up); up = notes.get(at)?.parent) at = up;
    return at;
  }

  // Everything said before, not only the parents: hunk's reply key answers the first note, which
  // is the question and not the agent's answer to it.
  function thread(id: string): Said[] {
    const top = root(id);
    return [...notes].filter(([other]) => other !== id && root(other) === top).map(([, said]) => said);
  }

  function status(ctx: ExtensionEventContext, change: number): void {
    pending += change;
    if (pending) ctx.statusLine.set({ id: "pending", spans: [{ text: `asking ${agent}${pending > 1 ? ` (${pending})` : ""}...` }] });
    else ctx.statusLine.clear("pending");
  }

  // The composer is hunk's own, so the status row is where the prefixes can be shown.
  function hint(ctx: ExtensionEventContext, show: boolean): void {
    if (show) ctx.statusLine.set({ id: "hint", priority: 1, spans: [{ text: `Start with: ? ask ${agent}, knows your last session | ?? ask ${agent} fresh` }] });
    else ctx.statusLine.clear("hint");
  }

  async function saved(note: ExtensionReviewNote, ctx: ExtensionEventContext): Promise<void> {
    if (note.draft || notes.get(note.id)?.text === note.body) return;
    notes.set(note.id, { who: "user", text: note.body, parent: note.parentId });
    const question = parseQuestion(note.body);
    if (!question) return;

    const prompt = buildPrompt(question.text, note, thread(note.id), changeset);
    let file = "";
    status(ctx, 1);
    // Agent notes are hidden until one is focused. Doing that now, while the user is still at the
    // line, keeps the answer from moving their view later.
    const author = question.fresh ? `${agent} (fresh)` : agent;
    const waiting = reply(note.id, author, `Asking ${agent}${question.fresh ? " fresh" : ", which knows your last session"}...`, true).catch(() => undefined);
    try {
      mkdirSync(ANSWERS, { recursive: true, mode: 0o700 });
      file = join(ANSWERS, `${new Date().toISOString().replace(/[:.]/g, "-")}-${process.pid}-${++count}.md`);
      const out = openSync(file, "wx", 0o600);
      writeSync(out, `# ${note.filePath}:${note.line}\n\n${ctx.cwd}\n\n> ${question.text.replace(/\n/g, "\n> ")}\n\n`);
      closeSync(out);
      const answer = await ask(agent, question.fresh, repoRoot(ctx.cwd), prompt, file);
      const id = await reply(note.id, author, answer);
      notes.set(id, { who: "agent", text: answer, parent: note.id });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      ctx.notify(`${agent}: ${message.slice(0, 300)}${file ? ` (${file})` : ""}`, "error");
    } finally {
      status(ctx, -1);
      const placeholder = await waiting;
      if (placeholder) await remove(placeholder).catch(() => {});
    }
  }

  prune();
  hunk.on("changeset_loaded", (event) => { changeset = event.changeset; });
  // Not awaited: hunk would wait for the agent.
  hunk.on("note_created", ({ note }, ctx) => {
    hint(ctx, false);
    void saved(note, ctx);
  });
  hunk.on("note_edited", ({ note }, ctx) => {
    hint(ctx, note.draft);
    void saved(note, ctx);
  });
  // Cancelling a note has no event; the next command clears the hint then.
  hunk.on("command_executed", ({ commandId }, ctx) => hint(ctx, COMPOSING.has(commandId)));
}
