import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { lintWorkflow, publicRepos } from "../scripts/audit.mjs";

const ok = `on:\n  schedule: [{cron: "0 * * * *"}]\n  workflow_dispatch:\npermissions: {contents: read}\njobs:\n  a:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo \${{ secrets.YT_TOKEN }}\n`;

test("schedule + dispatch with secrets and permissions passes", () => {
  assert.deepEqual(lintWorkflow(ok), []);
});

test("secrets on pull_request or workflow_run are flagged", () => {
  assert.deepEqual(lintWorkflow(ok.replace("workflow_dispatch:", "pull_request:")), ["uses secrets and runs on pull_request"]);
  assert.deepEqual(lintWorkflow(ok.replace("workflow_dispatch:", "workflow_run: {workflows: [x]}")), ["uses secrets and runs on workflow_run"]);
});

test("pull_request without secrets is fine, GITHUB_TOKEN is not a secret here", () => {
  const pr = `on: pull_request\npermissions: {contents: read}\njobs:\n  a:\n    steps:\n      - run: echo \${{ secrets.GITHUB_TOKEN }}\n`;
  assert.deepEqual(lintWorkflow(pr), []);
});

test("missing permissions, set -x and private artifacts are flagged", () => {
  const wf = `on: workflow_dispatch\njobs:\n  r:\n    steps:\n      - run: |\n          set -x\n      - uses: actions/upload-artifact@v4\n        with:\n          path: |\n            out/video.mp4\n            node_modules\n`;
  assert.deepEqual(lintWorkflow(wf), [
    "no top-level permissions block",
    "uses set -x / bash -x (can echo secrets)",
    'job r: actions/upload-artifact of "node_modules" can leak private code',
  ]);
});

test("this repo's own workflows pass", () => {
  for (const f of fs.readdirSync(".github/workflows")) {
    assert.deepEqual(lintWorkflow(fs.readFileSync(`.github/workflows/${f}`, "utf8")), [], f);
  }
});

test("registry lists every channel once, in a known style, and only public repos are audited", () => {
  const reg = JSON.parse(fs.readFileSync("registry.json", "utf8"));
  const ids = reg.channels.map((c) => c.id);
  assert.equal(new Set(ids).size, ids.length);
  const styles = new Set(reg.styles.map((s) => s.id));
  for (const c of reg.channels) assert.ok(styles.has(c.style), `${c.id}: unknown style ${c.style}`);
  const repos = publicRepos(reg);
  assert.ok(repos.includes("winplaybox-YT/channel-chakra-puzzle"));
  assert.ok(!repos.includes("winplaybox-YT/video-core"));
});

test("secrets via index notation, nested expressions and secrets: inherit count as secret use", () => {
  const base = `on: pull_request\npermissions: {contents: read}\njobs:\n  a:\n    steps:\n      - run: echo X\n`;
  assert.deepEqual(lintWorkflow(base.replace("X", "${{ secrets['YT'] }}")), ["uses secrets and runs on pull_request"]);
  assert.deepEqual(lintWorkflow(base.replace("X", "${{ format('{0}', secrets.YT) }}")), ["uses secrets and runs on pull_request"]);
  const inherit = `on: pull_request\npermissions: {contents: read}\njobs:\n  a:\n    uses: o/r/.github/workflows/x.yml@v1\n    secrets: inherit\n`;
  assert.deepEqual(lintWorkflow(inherit), ["uses secrets and runs on pull_request"]);
});

test("tracing is found in run scripts and shells, not in comments", () => {
  const wf = (step) => `on: workflow_dispatch\npermissions: {contents: read}\njobs:\n  a:\n    steps:\n${step}`;
  assert.deepEqual(lintWorkflow(wf("      - run: set -x\n")), ["uses set -x / bash -x (can echo secrets)"]);
  assert.deepEqual(lintWorkflow(wf("      - run: echo hi\n        shell: bash -x {0}\n")), ["uses set -x / bash -x (can echo secrets)"]);
  assert.deepEqual(lintWorkflow(wf("      - run: echo hi\n        shell: /usr/bin/bash -x {0}\n")), ["uses set -x / bash -x (can echo secrets)"]);
  assert.deepEqual(lintWorkflow(`# never use bash -x here\n${wf("      - run: echo hi # not set -x\n")}`), []);
});

test("cache/save is checked and !exclusions are ignored", () => {
  const wf = (uses, path) => `on: workflow_dispatch\npermissions: {contents: read}\njobs:\n  a:\n    steps:\n      - uses: ${uses}\n        with:\n          path: |\n            ${path.join("\n            ")}\n`;
  assert.deepEqual(lintWorkflow(wf("actions/cache/save@v4", ["node_modules"])), ['job a: actions/cache/save of "node_modules" can leak private code']);
  assert.deepEqual(lintWorkflow(wf("actions/upload-artifact@v4", ["out/", "!out/node_modules"])), []);
});
