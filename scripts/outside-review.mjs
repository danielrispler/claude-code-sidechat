// The outside review: Gemini, through `agy`, reads a risky diff before its PR is opened.
//
//   node scripts/outside-review.mjs [--force] [--model <id>] [--out <folder>]
//
// It reads the commits of HEAD since the merge-base with `origin/main`, and reviews them once, with
// no second round, only when `decide` finds a risk (or with `--force`); else it prints `skipped: no
// risk match`. Its first line is the verdict: `reviewed: <n> findings`, `skipped: <reason>` or
// `review unavailable: <reason>`. It never fails a PR: whatever stops the review, it says why and
// exits 0; only a wrong option exits 2. The findings go to a JSON file in `--out`.
//
// The reviewer cannot write, run a command or read outside its throwaway folder: `deny-hook.mjs`
// denies every tool but a read inside that folder.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const DEFAULT_MODEL = "gemini-4-neon-medium";
const TIMEOUT_MINUTES = 15;

class Usage extends Error {}

export const options = (argv) => {
  const opts = { force: false, model: DEFAULT_MODEL, out: tmpdir() };
  for (let i = 0; i < argv.length; i++) {
    const name = argv[i].replace(/^--/, "");
    if (argv[i] === "--force") opts.force = true;
    else if (["--model", "--out"].includes(argv[i]) && argv[i + 1]) opts[name] = argv[++i];
    else throw new Usage(`unknown or incomplete option ${argv[i]}`);
  }
  return opts;
};

export const SKIPPED = "skipped: no risk match";

// The risk rules, matched against the lines a code hunk adds or removes (context lines don't count).
// Each names what a mistake there costs: a process left running, a secret let through, quota spent.
const CODE = /\.(mjs|js|ts|tsx)$/;
const TESTS = /(^|\/)test\/|\.test\.tsx?$/;
const RISKS = [
  { why: "process lifecycle", line: /\b(spawn|spawnSync|execFile|execFileSync|kill|killTree|taskkill|detached|process\.exit)\b|\$\.process\./, path: /^server\/platform\.mjs$/ },
  { why: "auth or keys", line: /x-sidechat-token|\bTOKEN\b|headers\.(host|origin|cookie)|sec-fetch-site|set-cookie|launch.?code|api.?key|key.?file|writePrivateFile|hasKey/i },
  { why: "Claude quota", line: /\$\.model\.|runClaude|claude[-:](haiku|fork)|\bbudget\b|autoMirror|autoTranslate/ },
];

// Each hunk of a unified diff: its file after the change, and the lines it adds or removes.
// A deleted file is named by its path before the change. File headers are read only between a
// `diff --git` line and the first `@@`, so a changed line that begins `--- ` or `+++ ` stays a line.
const hunks = (diff) => {
  const out = [];
  let path = null;
  let inHeader = false;
  for (const line of diff.split("\n")) {
    if (line.startsWith("diff --git ")) inHeader = true;
    else if (line.startsWith("@@")) {
      inHeader = false;
      out.push({ path, changed: [] });
    } else if (inHeader && line.startsWith("--- ")) path = line === "--- /dev/null" ? null : line.slice("--- a/".length);
    else if (inHeader && line.startsWith("+++ ")) path = line === "+++ /dev/null" ? path : line.slice("+++ b/".length);
    else if (!inHeader && out.length && /^[+-]/.test(line)) out.at(-1).changed.push(line.slice(1));
  }
  return out;
};

// Read both issue facts from the same response. A missing field stays unknown.
export const readIssue = (number, run) => {
  let json;
  try {
    json = run("gh", ["api", `repos/{owner}/{repo}/issues/${number}`], { timeout: 30_000 });
  } catch (error) {
    if (error.code === "ETIMEDOUT") return { error: "gh timed out" };
    if (error.code === "ENOENT") return { error: "gh is not installed" };
    const detail = error.stderr?.toString().trim().split(/\r?\n/)[0].slice(0, 200);
    return { error: detail || "gh api failed" };
  }
  try {
    const issue = JSON.parse(json);
    const body = issue?.body;
    const count = issue?.sub_issues_summary?.total;
    const subIssues = Number.isInteger(count) && count >= 0 ? count : undefined;
    const route = typeof body === "string" ? body.split("\n").find((line) => line.includes("**Route:**")) ?? "" : undefined;
    const facts = { subIssues, route: body === null ? "" : route };
    if (subIssues === undefined) return { ...facts, error: "invalid or missing sub_issues_summary.total" };
    if (facts.route === undefined) return { ...facts, error: "invalid or missing body" };
    return facts;
  } catch {
    return { error: "invalid JSON from gh" };
  }
};

// Why this diff gets a review, or that it gets none. `facts.issue()` reads the branch's issue
// (its sub-issue count and its `Route:` line); it is asked last, and only on an `issue-<n>-…` branch.
export const decide = (opts, facts) => {
  if (opts.force) return { review: true, why: "--force" };
  const why = new Set();
  for (const hunk of hunks(facts.diff)) {
    if (!hunk.path || !CODE.test(hunk.path) || TESTS.test(hunk.path)) continue;
    for (const risk of RISKS)
      if (risk.path?.test(hunk.path) || hunk.changed.some((l) => risk.line.test(l))) why.add(`${risk.why}: ${hunk.path}`);
  }
  if (why.size === 0) {
    const number = /^issue-(\d+)\b/.exec(facts.branch)?.[1];
    if (/^issue-/.test(facts.branch) && !number) why.add(`a spec's integration branch: ${facts.branch}`);
    else if (number) {
      const issue = facts.issue(number);
      if (issue.subIssues > 0) why.add(`issue #${number} is a spec`);
      else if (/risk area/i.test(issue.route)) why.add(`issue #${number}'s route names a risk area`);
      else if (issue.error) {
        return { review: false, line: `review unavailable: GitHub lookup for issue #${number}: ${issue.error}` };
      }
    }
  }
  return why.size ? { review: true, why: [...why].join("; ") } : { review: false, line: SKIPPED };
};

/** The findings' shape, enforced by `agy --json-schema`. */
const SCHEMA = {
  type: "object",
  properties: {
    findings: {
      type: "array",
      items: {
        type: "object",
        properties: {
          file: { type: "string" },
          line: { type: "integer" },
          summary: { type: "string" },
          failure_scenario: { type: "string" },
        },
        required: ["file", "line", "summary", "failure_scenario"],
      },
    },
  },
  required: ["findings"],
};

// What the reviewer is asked. It names files by absolute path, the only form its read tool takes,
// and holds no at-sign: a file mentioned that way may be read with no tool call, past the hook.
export const brief = (folder) => `You are reviewing a code change for defects, before its pull request is opened.

You can change nothing. Your only working tool is read_file, and it takes absolute paths only. Do not try to write a file or run a command: those calls are denied, and so is a read outside ${folder}.

- The change, as a unified diff: ${folder}/review/diff.patch
- The changed files, one absolute path a line: ${folder}/review/changed.txt
- Every file of the repository, one absolute path a line: ${folder}/review/tree.txt
- The repository as it is after the change: ${folder}/repo

Read the whole diff first. Then read the changed files, and the code that calls them or that they call, until you can say how the change behaves.

Look for defects that reading the diff alone would miss:
- The mod and the server: a request, event or response one side changed and the other still reads the old way.
- Trust boundary: what a web page or another local process can reach on the local server, and where keys or session text can leak.
- Processes: a child, timer or server left running after a cancel, an error or the session's end.
- State, ordering and concurrency across components: a lock held across a call that takes it again, events that arrive in another order, a value read before it is written.
- A test that cannot fail, or that asserts less than its name says.

Report only defects you can tie to a line the change adds or edits. Give each one the file's path relative to the repository, the line in the file after the change, one sentence saying what is wrong, and a concrete failure scenario: the input or state, and the wrong result. No style remarks and no praise. An empty list is a valid answer.
`;

/** How `agy` is run for the review: cut at 15 minutes, answering in SCHEMA. */
/**
 * @param {any} opts
 * @param {{ schema?: unknown; prompt?: string; env: NodeJS.ProcessEnv }} call
 */
export const agyCall = (opts, { schema, prompt, env }) => {
  const args = ["--model", opts.model, "--print-timeout", `${TIMEOUT_MINUTES}m`];
  return { args: [...args, "--output-format", "json", "--json-schema", schema, "-p", prompt], env };
};

// The verdict of a finished `agy` run. `reads` is how many reads the hook allowed: with none, the
// reviewer saw no file (a broken hook denies every tool), so its empty answer is no review.
/** @param {{ status: number | null; missing?: boolean; stdout: string; stderr: string; reads: number }} run */
export const outcome = ({ status, missing, stdout, stderr, reads }) => {
  const unavailable = (reason) => ({ line: `review unavailable: ${reason}`, exit: 0 });
  if (missing) return unavailable("agy is not installed");
  let result = null;
  try {
    result = JSON.parse(stdout);
  } catch {}
  const findings = result?.structured_output?.findings;
  if (status !== 0 || result?.status !== "SUCCESS" || !Array.isArray(findings)) {
    const said = `${stderr}\n${result?.status === "SUCCESS" ? "" : stdout}`;
    // Checked before the exit code: agy also exits 3 when the quota runs out mid-review.
    if (/quota|resource.exhausted|rate.limit/i.test(said)) return unavailable("the Gemini quota is used up");
    if (status === 3) return unavailable(`the review was cut at ${TIMEOUT_MINUTES} minutes`);
    const tail = said.trim().split("\n").at(-1).slice(0, 200);
    return unavailable(`agy exited with status ${status}${tail ? `: ${tail}` : ""}`);
  }
  if (!reads) return unavailable("the reviewer could read no file; see the hook's log");
  return {
    line: `reviewed: ${findings.length} finding${findings.length === 1 ? "" : "s"}`,
    exit: 0,
    findings,
    tokens: result.usage?.total_tokens ?? null,
    seconds: result.duration_seconds ?? null,
  };
};

/** Makes `folder` a read-only workspace for an `agy` run started in it: `deny-hook.mjs` denies every tool but a read inside it, logging each decision to `log`. */
export const readOnly = (folder, log) => {
  const hook = join(import.meta.dirname, "deny-hook.mjs");
  const command = [process.execPath, hook, folder, log].map((part) => `'${part.replaceAll("'", "'\\''")}'`).join(" ");
  mkdirSync(join(folder, ".agents"));
  writeFileSync(
    join(folder, ".agents/hooks.json"),
    JSON.stringify({ readonly: { PreToolUse: [{ matcher: "*", hooks: [{ type: "command", command, timeout: 10 }] }] } }),
  );
};

/** The hook's decisions, from its log. */
export const hookDecisions = (log) =>
  safe(() => readFileSync(log, "utf8"), "")
    .split("\n")
    .flatMap((line) => safe(() => [JSON.parse(line)], []));

/** How many reads the hook allowed: none means the run saw no file. */
export const allowedReads = (decisions) => decisions.filter((d) => d.decision === "allow" && d.tool === "read_file").length;

/** The Gemini quota left, by window, as fractions, from `agy -p /usage --output-format json`. */
export const quota = (stdout) => {
  try {
    const groups = JSON.parse(stdout).command.data.groups;
    const gemini = groups.find((g) => g.name === "Gemini Models");
    return Object.fromEntries(gemini.buckets.map((b) => [b.window, b.remaining_fraction]));
  } catch {
    return null;
  }
};

/** The Gemini quota left now, asked of `agy` the way the review runs it; null when it cannot say. */
export const quotaLeft = () => {
  const env = agyCall(options([]), { env: process.env }).env;
  return quota(spawnSync("agy", ["-p", "/usage", "--output-format", "json"], { env, encoding: "utf8", cwd: tmpdir(), timeout: 30_000 }).stdout);
};

// The quota a CLI must have left, by window, before it is run : Gemini leaves room for a large review
// in its 5-hour window and keeps 10% of its week. The outside review and `delegate.mjs`'s critic both read these; a CLI
// with no floors has no reader and is always eligible.
export const FLOORS = { agy: { "5h": 0.5, weekly: 0.1 } };

/** The windows of `left` under their `floors`, in the floors' order; "unread" when a window has no reading. Empty when all hold. */
export const underFloors = (floors, left) => {
  const windows = Object.keys(floors);
  if (windows.some((window) => typeof left?.[window] !== "number")) return "unread";
  return windows.filter((window) => left[window] < floors[window]);
};

const safe = (f, otherwise) => {
  try {
    return f();
  } catch {
    return otherwise;
  }
};

// Runs `agy` without blocking, so a signal still reaches this script while the review runs.
// `started` gets the child; past `limit` milliseconds it is ended, as agy's own exit code 3.
export const spawned = (args, more, limit, started) =>
  new Promise((done) => {
    const child = spawn("agy", args, { ...more, stdio: ["ignore", "pipe", "pipe"] });
    started(child);
    const out = { stdout: "", stderr: "" };
    let late = false;
    const timer = setTimeout(() => {
      late = true;
      child.kill();
    }, limit);
    child.stdout.on("data", (data) => (out.stdout += data));
    child.stderr.on("data", (data) => (out.stderr += data));
    child.on("error", (error) => {
      clearTimeout(timer);
      done({ ...out, status: null, missing: /** @type {NodeJS.ErrnoException} */ (error).code === "ENOENT" });
    });
    child.on("close", (status) => {
      clearTimeout(timer);
      done({ ...out, status: late ? 3 : status });
    });
  });

const main = async (opts) => {
  const run = (command, args, more = {}) =>
    execFileSync(command, args, { encoding: "utf8", maxBuffer: 1 << 28, stdio: ["ignore", "pipe", "pipe"], ...more });
  const git = (...args) => run("git", args).trimEnd();
  const notes = [];
  if (safe(() => run("git", ["fetch", "--quiet", "origin", "main"], { timeout: 30_000 }), null) === null)
    notes.push("note: `git fetch` failed; the diff is against the origin/main already here");
  const head = git("rev-parse", "HEAD");
  const base = git("merge-base", "HEAD", "origin/main");
  const skip = (line) => console.log([line, ...notes].join("\n"));
  const diff = git("-c", "core.quotepath=false", "diff", "--no-color", "--no-ext-diff", "--src-prefix=a/", "--dst-prefix=b/", base, head);
  if (!diff) return skip(`skipped: no change between ${base.slice(0, 9)} and HEAD`);
  const issue = (number) => readIssue(number, run);
  const decision = decide(opts, { diff, branch: git("rev-parse", "--abbrev-ref", "HEAD"), issue });
  if (!decision.review) return skip(decision.line);
  notes.push(`why: ${decision.why}`);
  const before = git("status", "--porcelain");
  if (before) notes.push("note: uncommitted changes are not reviewed; the review reads HEAD");
  // Before any quota is spent: the findings must have somewhere to go.
  if (safe(() => mkdirSync(opts.out, { recursive: true }), null) === null) throw new Usage(`--out ${opts.out} cannot be made`);

  const quotaBefore = quotaLeft();
  const under = underFloors(FLOORS.agy, quotaBefore);
  if (under === "unread" || under.length) {
    const [window] = under;
    const pct = (fraction) => `${Math.round(fraction * 100)}%`;
    const reason = under === "unread" ? "could not be read" : `is under its floor (${window} ${pct(quotaBefore[window])} left, floor ${pct(FLOORS.agy[window])})`;
    return skip(`review unavailable: the Gemini quota ${reason}`);
  }

  const folder = realpathSync(mkdtempSync(join(tmpdir(), "outside-review-")));
  const repo = join(folder, "repo");
  const log = join(folder, "hook.log");
  let child = null;
  const cleanup = () => {
    safe(() => git("worktree", "remove", "--force", repo));
    // An agy that is still ending may write its hook's log meanwhile: try again, and prune either way.
    safe(() => rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
    safe(() => git("worktree", "prune"));
  };
  // Killed mid-review (Ctrl-C, a stopped background task): end agy and leave no worktree behind.
  // The handler stays on: a second signal with no handler would end it halfway through the cleanup.
  let ending = false;
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"])
    process.on(signal, () => {
      if (ending) return;
      ending = true;
      child?.kill();
      cleanup();
      process.exit(1);
    });
  const lines = [];
  try {
    git("worktree", "add", "--quiet", "--detach", repo, head);
    const absolute = (paths) => paths.split("\n").filter(Boolean).map((p) => join(repo, p)).join("\n") + "\n";
    mkdirSync(join(folder, "review"));
    writeFileSync(join(folder, "review/diff.patch"), diff + "\n");
    writeFileSync(join(folder, "review/changed.txt"), absolute(git("-c", "core.quotepath=false", "diff", "--name-only", "--diff-filter=d", base, head)));
    writeFileSync(join(folder, "review/tree.txt"), absolute(git("-c", "core.quotepath=false", "ls-tree", "-r", "--name-only", head)));
    writeFileSync(join(folder, "review/schema.json"), JSON.stringify(SCHEMA));
    readOnly(folder, log);
    const call = agyCall(opts, { schema: join(folder, "review/schema.json"), prompt: brief(folder), env: process.env });
    const ran = await spawned(call.args, { cwd: folder, env: call.env }, (TIMEOUT_MINUTES + 2) * 60_000, (c) => (child = c));
    child = null;
    const decisions = hookDecisions(log);
    const result = outcome({ ...ran, reads: allowedReads(decisions) });
    const dirty = safe(() => git("-C", repo, "status", "--porcelain"), "");
    if (dirty) notes.push(`warning: the review changed its throwaway tree, so the deny hook let a write through:\n${dirty}`);
    if (safe(() => git("status", "--porcelain"), before) !== before) notes.push("warning: the reviewed checkout changed during the review");
    const name = `outside-review-${head.slice(0, 9)}`;
    if (result.findings) {
      const quotaAfter = quotaLeft();
      const denied = decisions.filter((d) => d.decision === "deny").map(({ tool, path, command }) => ({ tool, path, command }));
      const { findings, tokens, seconds } = result;
      const report = { model: opts.model, base, head, findings, tokens, seconds, denied, quotaBefore, quotaAfter, notes };
      writeFileSync(join(opts.out, `${name}.json`), JSON.stringify(report, null, 2) + "\n");
      const percent = (fraction) => (typeof fraction === "number" ? `${Math.round(fraction * 100)}%` : "?");
      const windows = Object.keys(quotaAfter ?? quotaBefore ?? {});
      const quotas = windows.map((w) => `${w} ${percent(quotaBefore?.[w])} to ${percent(quotaAfter?.[w])}`).join(", ");
      lines.push(`${result.line} (${opts.model})`);
      lines.push(`findings: ${join(opts.out, `${name}.json`)}`);
      lines.push(`cost: ${((seconds ?? 0) / 60).toFixed(1)} min, ${tokens ?? "?"} tokens; Gemini quota left: ${quotas || "unknown"}`);
    } else {
      lines.push(result.line);
      if (!ran.missing) {
        // What `agy` said, kept for whoever asks why: the throwaway folder is about to go.
        const kept = join(opts.out, `${name}-unavailable.json`);
        writeFileSync(kept, JSON.stringify({ ...ran, decisions }, null, 2));
        notes.push(`note: agy's output is in ${kept}`);
      }
    }
  } catch (error) {
    lines.push(`review unavailable: ${String(error.message ?? error).split("\n")[0]}`);
  } finally {
    cleanup();
  }
  console.log([...lines, ...notes].join("\n"));
};

// `import.meta.filename` is the real path; a path that goes through a symlink names the same file.
if (process.argv[1] && realpathSync(process.argv[1]) === import.meta.filename) {
  try {
    await main(options(process.argv.slice(2)));
  } catch (error) {
    if (error instanceof Usage) {
      console.error(`${error.message}\nusage: outside-review [--force] [--model <id>] [--out <folder>]`);
      process.exit(2);
    }
    // Whatever else stops the review, the PR goes ahead with the reason.
    console.log(`review unavailable: ${String(error.message ?? error).split("\n")[0]}`);
  }
}
