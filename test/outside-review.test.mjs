// The outside review's decision: which diffs Gemini reads before a PR. No `agy` runs here.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { decide, readIssue, SKIPPED } from "../scripts/outside-review.mjs";

// A one-hunk diff of `path` adding `lines` (and keeping `context` around them).
const diff = (path, lines, context = []) =>
  [`diff --git a/${path} b/${path}`, `--- a/${path}`, `+++ b/${path}`, `@@ -1,${context.length} +1,${context.length + lines.length} @@`, ...context.map((l) => ` ${l}`), ...lines.map((l) => `+${l}`)].join("\n");
const noIssue = { diff: "", branch: "chore/x", issue: () => ({ subIssues: 0, route: "" }) };
const run = (facts, opts = {}) => decide({ force: false, ...opts }, { ...noIssue, ...facts });

test("a diff that spawns or kills processes is reviewed", () => {
  assert.equal(run({ diff: diff("server/server.mjs", ["  child.kill('SIGTERM')"]) }).review, true);
  assert.equal(run({ diff: diff("hooks/register.ts", ["const c = $.process.spawn({ argv })"]) }).review, true);
  assert.equal(run({ diff: diff("server/platform.mjs", ["// a comment"]) }).review, true, "the platform adapter is lifecycle code");
});

test("a diff touching auth or keys is reviewed", () => {
  assert.equal(run({ diff: diff("server/server.mjs", ["if (req.headers.origin !== expected) return"]) }).review, true);
  assert.equal(run({ diff: diff("server/server.mjs", ["const key = profile.apiKey"]) }).review, true);
});

test("a diff that spends Claude quota is reviewed", () => {
  assert.equal(run({ diff: diff("hooks/register.ts", ["await $.model.complete({ model: 'haiku', prompt })"]) }).review, true);
  assert.equal(run({ diff: diff("server/server.mjs", ["settings.autoMirror = true"]) }).review, true);
  assert.equal(run({ diff: diff("server/server.mjs", ["const QA_DEFAULT = 'claude:fork'"]) }).review, true, "the engine ids the server uses");
});

test("a spec's work is reviewed: an issue with sub-issues, a risk-area route, or a spec's integration branch", () => {
  const plain = diff("server/ui.html", ["<p>hello</p>"]);
  assert.equal(run({ diff: plain, branch: "issue-7-copy", issue: () => ({ subIssues: 2, route: "" }) }).review, true);
  assert.equal(run({ diff: plain, branch: "issue-7-copy", issue: () => ({ subIssues: 0, route: "- **Route:** strong · effort high — process lifecycle (risk area)" }) }).review, true);
  assert.equal(run({ diff: plain, branch: "issue-sidechat", issue: () => assert.fail("no issue number to read") }).review, true);
});

test("a removed line that looks like a file header doesn't hide a later risky hunk", () => {
  const twoHunks = [
    "diff --git a/server/server.mjs b/server/server.mjs", "--- a/server/server.mjs", "+++ b/server/server.mjs",
    "@@ -1,1 +0,0 @@", "--- a comment that began with two dashes",
    "@@ -5,0 +5,1 @@", "+child.kill('SIGTERM')",
  ].join("\n");
  assert.equal(run({ diff: twoHunks }).review, true);
});

test("anything else is skipped, risky words in context lines and tests included; --force reviews it", () => {
  const plain = diff("server/server.mjs", ["const title = 'sidechat'"], ["child.kill()"]);
  const testOnly = diff("test/server.test.mjs", ["s.parent.kill('SIGKILL')"]);
  const docs = diff("docs/sidechat/SPEC.md", ["The server kills its helpers and checks the token."]);
  for (const d of [plain, testOnly, docs]) assert.deepEqual(run({ diff: d, branch: "issue-7-copy" }), { review: false, line: SKIPPED });
  assert.equal(run({ diff: plain }, { force: true }).review, true);
});

test("classify a CI-only ticket at the CLI before probing Gemini quota", () => {
  const cwd = mkdtempSync(join(tmpdir(), "issue-lookup-"));
  const git = (...args) => execFileSync("git", args, { cwd });
  const cli = fileURLToPath(new URL("../scripts/outside-review.mjs", import.meta.url));
  const calls = join(cwd, "gh-calls");
  const fixture = fileURLToPath(new URL("./fixtures/outside-review-cli.cjs", import.meta.url));
  const env = { ...process.env, CALLS: calls, AGY_LOG: join(cwd, "agy-calls") };
  delete env.GH_RESPONSE;
  const runCli = (...args) => {
    const result = spawnSync(process.execPath, ["--require", fixture, cli, ...args], { cwd, env, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(existsSync(env.AGY_LOG), false);
    return result.stdout.trimEnd();
  };
  try {
    git("init", "-q", "-b", "main");
    git("config", "user.name", "Test");
    git("config", "user.email", "test@example.invalid");
    git("config", "commit.gpgsign", "false");
    git("commit", "-qm", "base", "--allow-empty");
    git("remote", "add", "origin", ".");
    git("switch", "-qc", "issue-20-ci");
    assert.match(runCli("--force"), /^skipped: no change/);
    assert.equal(existsSync(calls), false);
    writeFileSync(join(cwd, "ci.yml"), "name: CI\n");
    git("add", "ci.yml");
    git("commit", "-qm", "CI");
    assert.match(runCli(), /^review unavailable: .*#20.*gh: offline/);
    env.GH_RESPONSE = JSON.stringify({ sub_issues_summary: { total: 0 }, body: "- **Route:** medium — CI" });
    assert.equal(runCli(), SKIPPED);
    git("remote", "set-url", "origin", join(cwd, "missing-origin"));
    env.GH_RESPONSE = "{";
    assert.match(runCli(), /^review unavailable: .*#20.*invalid JSON[^\n]*\nnote: `git fetch` failed/);
    assert.deepEqual(readFileSync(calls, "utf8").trimEnd().split("\n"), Array(3).fill("api repos/{owner}/{repo}/issues/20"));
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("positive issue evidence selects review, and only complete negative evidence skips", () => {
  const classify = (data) => run({ branch: "issue-20-ci", issue: (n) => readIssue(n, () => JSON.stringify(data)) });
  const spec = { review: true, why: "issue #20 is a spec" };
  const riskBody = "- **Route:** strong — risk area";
  assert.deepEqual(classify({ sub_issues_summary: { total: 2 } }), spec);
  assert.deepEqual(classify({ sub_issues_summary: { total: 2 }, body: riskBody }), spec);
  for (const total of [undefined, "2", null, -1, 0.5]) {
    assert.deepEqual(classify({ sub_issues_summary: { total }, body: riskBody }), { review: true, why: "issue #20's route names a risk area" });
    assert.match(classify({ sub_issues_summary: { total }, body: "" }).line, /^review unavailable: .*#20.*sub_issues_summary.total/);
  }
  for (const body of [null, "", "risk area outside the route line"]) {
    assert.deepEqual(classify({ sub_issues_summary: { total: 0 }, body }), { review: false, line: SKIPPED });
  }
  for (const body of [undefined, {}, ["**Route:** risk area"]]) {
    assert.match(classify({ sub_issues_summary: { total: 0 }, body }).line, /^review unavailable: .*#20.*body/);
  }
});

test("a timed out or missing gh explains why the review is unavailable", () => {
  for (const [code, reason] of [["ETIMEDOUT", "gh timed out"], ["ENOENT", "gh is not installed"]]) {
    const issue = (number) => readIssue(number, () => { throw Object.assign(new Error(), { code }); });
    assert.deepEqual(run({ branch: "issue-20-ci", issue }), { review: false, line: `review unavailable: GitHub lookup for issue #20: ${reason}` });
  }
});

test("local decisions bypass the GitHub lookup", () => {
  const issue = () => assert.fail("unexpected issue lookup");
  const plain = diff("ci.yml", ["name: CI"]);
  assert.equal(run({ issue, branch: "issue-20-ci", diff: diff("server/platform.mjs", ["// lifecycle"]) }).review, true);
  assert.equal(run({ issue, branch: "issue-20-ci", diff: plain }, { force: true }).review, true);
  assert.equal(run({ issue, branch: "issue-feature", diff: plain }).review, true);
  assert.equal(run({ issue, branch: "chore/ci", diff: plain }).line, SKIPPED);
});
