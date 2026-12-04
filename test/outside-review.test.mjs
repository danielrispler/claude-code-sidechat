// The outside review's decision: which diffs Gemini reads before a PR. No `agy` runs here.
import assert from "node:assert/strict";
import test from "node:test";
import { decide, SKIPPED } from "../scripts/outside-review.mjs";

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
