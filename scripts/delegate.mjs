#!/usr/bin/env node
// `node scripts/delegate.mjs pick critic --spec <draft> | --breakdown <draft> [--routing <file>]`: names the critic of a
// draft spec or ticket breakdown from `routing.json`'s `critic` list. When it is Gemini, it runs it and prints its
// findings; when it is Claude, it prints the prompt that critic gets. Gemini runs as the outside review runs it: in a
// throwaway folder with a worktree of HEAD, where the deny hook allows only reads.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { agyCall, allowedReads, FLOORS, hookDecisions, quotaLeft, readOnly, spawned, underFloors } from "./outside-review.mjs";

const MINUTES = 15;

// Each kind of draft's brief, and the name the draft goes by in the prompt.
const KINDS = {
  spec: {
    critic: `You are the critic of a draft spec for this repository. Check every claim of the draft against the repository. Mark each claim verified, with its file:line or a command and its output, or unverified. Flag contradictions with the shared guidance in AGENTS.md, any Claude-specific guidance in CLAUDE.md, the glossary beside the spec, docs/agents/ and existing code. Rate each finding high, medium or low. You can change nothing: answer with your findings only.`,
    draft: "The draft",
  },
  breakdown: {
    critic: `You are the critic of a draft ticket breakdown for this repository: a spec, then the tickets it is cut into, each with its route and its blockers. Hold the breakdown to docs/agents/issue-tracker.md, read in the repository, and to the routing rules given with the breakdown. Report each route that breaks one of the five cheap rules or the effort rule; each Risk isolation cut that routes no ticket lower; each check that needs CI, which runs as its own non-draft PR before /implement-spec; each place the breakdown departs from the spec's plan; and each choice left open that is Daniel's to make. For each blocker, name what the blocked ticket uses from it; report edges that serve no use, and edges on the longest chain whose tickets only share a file, where the shared piece could move instead. Report each user story, decision or Testing Decisions item of the spec that no ticket owns. Report the largest ticket's prerequisite refactors that could be their own ticket. Mark each claim verified, with its file:line or a command and its output, or unverified. Rate each finding high, medium or low. You can change nothing: answer with your findings only.`,
    draft: "The breakdown, with its spec",
  },
};

/** The Claude critic's prompt: the brief, then the draft. */
const brief = (kind) => `${KINDS[kind].critic}

${KINDS[kind].draft}:

`;

// Gemini's prompt. Like the outside review's, it names files by absolute path, the only form its read tool takes, and
// holds no at-sign, so the draft is a file it reads rather than text in the prompt.
const geminiBrief = (folder, kind) => `${KINDS[kind].critic}

Your only working tool is read_file, and it takes absolute paths only. Do not try to write a file or run a command: those calls are denied, and so is a read outside ${folder}. Where you would run a command, read the files instead, and cite what you read as file:line.

- ${KINDS[kind].draft}: ${folder}/review/draft.md
- Every file of the repository, one absolute path a line: ${folder}/review/tree.txt
- The repository: ${folder}/repo

Give each finding its severity (high, medium or low), the claim it is about, its status (verified, unverified or contradiction), the evidence as file:line, and one sentence saying what is wrong.
`;

/** The findings' shape, enforced by `agy --json-schema`. */
const SCHEMA = {
  type: "object",
  properties: {
    findings: {
      type: "array",
      items: {
        type: "object",
        properties: {
          severity: { type: "string" },
          claim: { type: "string" },
          status: { type: "string" },
          evidence: { type: "string" },
          summary: { type: "string" },
        },
        required: ["severity", "claim", "status", "evidence", "summary"],
      },
    },
  },
  required: ["findings"],
};

class Usage extends Error {}

const ROUTING = join(import.meta.dirname, "routing.json");

const parseFlags = (rest, names, defaults) => {
  const flags = { ...defaults };
  for (let i = 0; i < rest.length; i += 2) {
    const name = rest[i]?.replace(/^--/, "");
    if (!names.includes(name) || rest[i + 1] === undefined) throw new Usage(`unknown or incomplete option ${rest[i]}`);
    flags[name] = rest[i + 1];
  }
  return flags;
};

const parse = (argv) => {
  const [verb, role] = argv;
  if (verb === "pick" && role === "critic") {
    const flags = parseFlags(argv.slice(2), ["spec", "breakdown", "routing"], { routing: ROUTING });
    if (!flags.spec === !flags.breakdown) throw new Usage("one of --spec <draft> or --breakdown <draft> is required");
    const kind = flags.spec ? "spec" : "breakdown";
    return { command: "critic", flags: { kind, draft: flags[kind], routing: flags.routing } };
  }
  throw new Usage(`unknown command ${[verb, role].filter(Boolean).join(" ")}`);
};

/** The verdict of a finished Gemini critic run: its findings as text, or why it gave none. */
const criticOutcome = ({ status, missing, stdout, stderr, reads }) => {
  // agy exits 3 when `--print-timeout` cuts it; the spawn's own timeout is the backstop.
  if (status === 3) return { failed: `was cut at ${MINUTES} minutes` };
  if (missing) return { failed: "failed: agy is not installed" };
  if (status !== 0) return { failed: `failed: exit ${status}${stderr.trim() ? `: ${stderr.trim().split("\n").at(-1).slice(0, 200)}` : ""}` };
  let result = null;
  try {
    result = JSON.parse(stdout);
  } catch {}
  if (!result) return { failed: "failed: its answer is not JSON" };
  // The conversation id finds the run's transcript, under ~/.gemini/antigravity-cli/brain/<id>/.
  const conversation = `conversation ${result.conversation_id ?? "unknown"}`;
  if (result.status !== "SUCCESS") return { failed: `failed: status ${result.status} (${conversation})` };
  const findings = result.structured_output?.findings;
  if (!Array.isArray(findings)) {
    // agy may put its answer in a file and reply with a link to it.
    const pointer = result.response?.match(/\[([^\]]+)\]\(file:/)?.[1];
    if (pointer) return { failed: `answered only with a pointer to ${pointer} (${conversation})` };
    return { failed: `answered nothing (status SUCCESS, ${conversation})` };
  }
  if (!reads) return { failed: `read no file, so it saw no draft (${conversation})` };
  if (!findings.length) return { answer: "No findings." };
  return { answer: findings.map((f, i) => `${i + 1}. ${f.severity}, ${f.status}: ${f.claim}\n   Evidence: ${f.evidence}\n   ${f.summary}`).join("\n") };
};

/** One headless, read-only Gemini critic run of `draft`, in a throwaway folder holding a worktree of HEAD. */
const runAgy = async (model, draft, kind) => {
  const git = (...args) => execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  const folder = realpathSync(mkdtempSync(join(tmpdir(), "critic-")));
  const repo = join(folder, "repo");
  const log = join(folder, "hook.log");
  let child = null;
  const attempt = (f) => {
    try {
      f();
    } catch {}
  };
  const cleanup = () => {
    attempt(() => git("worktree", "remove", "--force", repo));
    attempt(() => rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
    attempt(() => git("worktree", "prune"));
  };
  // Killed mid-run: end agy and leave no worktree behind.
  const stop = () => {
    child?.kill();
    cleanup();
    process.exit(1);
  };
  const signals = ["SIGINT", "SIGTERM", "SIGHUP"];
  for (const signal of signals) process.on(signal, stop);
  try {
    git("worktree", "add", "--quiet", "--detach", repo, "HEAD");
    mkdirSync(join(folder, "review"));
    writeFileSync(join(folder, "review/draft.md"), draft);
    const tree = git("-C", repo, "-c", "core.quotepath=false", "ls-tree", "-r", "--name-only", "HEAD").split("\n").filter(Boolean);
    writeFileSync(join(folder, "review/tree.txt"), tree.map((path) => join(repo, path)).join("\n") + "\n");
    writeFileSync(join(folder, "review/schema.json"), JSON.stringify(SCHEMA));
    readOnly(folder, log);
    const call = agyCall({ model }, { schema: join(folder, "review/schema.json"), prompt: geminiBrief(folder, kind), env: process.env });
    const ran = await spawned(call.args, { cwd: folder, env: call.env }, (MINUTES + 1) * 60_000, (c) => (child = c));
    return criticOutcome({ ...ran, reads: allowedReads(hookDecisions(log)) });
  } catch (error) {
    return { failed: `failed: ${error.message.split("\n")[0]}` };
  } finally {
    for (const signal of signals) process.off(signal, stop);
    cleanup();
  }
};

const percent = (fraction) => `${Math.round(fraction * 100)}%`;

/** Why the candidate cannot be picked now, or null when it can. */
const shortOf = (candidate) => {
  const floors = FLOORS[candidate.cli];
  if (!floors) return null;
  const left = quotaLeft();
  const name = `${candidate.cli} ${candidate.model}`;
  const windows = Object.keys(floors);
  const under = underFloors(floors, left);
  if (under === "unread") return `${name} gave no quota reading`;
  if (!under.length) return null;
  const has = windows.map((window) => `${percent(left[window])} of its ${window} window`).join(" and ");
  return `${name} has ${has} left, under its floors of ${windows.map((window) => percent(floors[window])).join(" and ")}`;
};

const named = (candidate) => [`critic: ${candidate.cli} ${candidate.model}`, candidate.effort && `effort ${candidate.effort}`].filter(Boolean).join(" ");

const pickCritic = async ({ kind, draft: path, routing }) => {
  let why = null;
  const draft = readFileSync(path, "utf8");
  const prompt = brief(kind) + draft;
  for (const candidate of JSON.parse(readFileSync(routing, "utf8")).critic) {
    const short = shortOf(candidate);
    if (short) {
      why = short;
      continue;
    }
    if (candidate.cli !== "agy") return `${[named(candidate), why && `why: ${why}`].filter(Boolean).join("\n")}\n\n${prompt.trimEnd()}`;
    const { answer, failed } = await runAgy(candidate.model, draft, kind);
    if (answer) return `${named(candidate)}\n\n${answer.trimEnd()}`;
    why = `${candidate.cli} ${candidate.model} ${failed}`;
  }
  throw new Error(`no critic candidate is eligible: ${why}`);
};

// `import.meta.filename` is the real path; a path that goes through a symlink names the same file.
if (process.argv[1] && realpathSync(process.argv[1]) === import.meta.filename) {
  try {
    console.log(await pickCritic(parse(process.argv.slice(2)).flags));
  } catch (error) {
    if (!(error instanceof Usage)) throw error;
    console.error(`${error.message}\nusage: delegate pick critic --spec <draft> | --breakdown <draft> [--routing <file>]`);
    process.exit(2);
  }
}
