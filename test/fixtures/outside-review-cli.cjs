// Preloaded by the CLI test so Git stays real and gh/agy stay offline on every CI OS.
const cp = require("node:child_process");
const fs = require("node:fs");
const { syncBuiltinESMExports } = require("node:module");

const exec = cp.execFileSync;
cp.execFileSync = (command, args, options) => {
  if (command !== "gh") return exec(command, args, options);
  fs.appendFileSync(process.env.CALLS, args.join(" ") + "\n");
  if ("GH_RESPONSE" in process.env) return process.env.GH_RESPONSE;
  throw Object.assign(new Error("gh failed"), { stderr: "gh: offline\n" });
};
for (const method of ["spawn", "spawnSync"]) {
  const original = cp[method];
  cp[method] = (command, ...args) => {
    if (command !== "agy") return original(command, ...args);
    fs.writeFileSync(process.env.AGY_LOG, "called");
    throw new Error("unexpected agy call");
  };
}
syncBuiltinESMExports();
