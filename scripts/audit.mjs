// Lints the workflows of every public ecosystem repo against docs/PLAN.md §1.5. Exit 1 on any finding.
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";

const UNTRUSTED = ["pull_request", "pull_request_target", "issue_comment", "workflow_run"];
const EXPR = /\$\{\{([\s\S]*?)\}\}/g;
const SECRET = /\bsecrets\b(?!\s*\.\s*GITHUB_TOKEN\b)/;
const usesSecrets = (text, wf) =>
  [...text.matchAll(EXPR)].some((m) => SECRET.test(m[1])) ||
  Object.values(wf?.jobs ?? {}).some((j) => j?.secrets === "inherit");
const PRIVATE_PATHS = /(^|\/)(node_modules|\.private|bundle|build|dist)(\/|$)/;

function triggers(on) {
  if (typeof on === "string") return [on];
  if (Array.isArray(on)) return on;
  return Object.keys(on ?? {});
}

const TRACE = /(^|[;&|(\s/])(set\s+-[a-z]*x|(ba)?sh\s+-[a-z]*x)/;
function traces(wf) {
  const shells = [wf?.defaults?.run?.shell];
  const scripts = [];
  for (const job of Object.values(wf?.jobs ?? {})) {
    shells.push(job?.defaults?.run?.shell);
    for (const step of job?.steps ?? []) { shells.push(step?.shell); scripts.push(step?.run); }
  }
  const code = (s) => String(s ?? "").split("\n").map((l) => l.replace(/(^|\s)#.*$/, "")).join("\n");
  return [...shells, ...scripts].some((s) => TRACE.test(code(s)));
}

/** Findings for one workflow file. `text` is the raw YAML. */
export function lintWorkflow(text) {
  const out = [];
  let wf;
  try { wf = parse(text); } catch (e) { return [`invalid YAML: ${e.message}`]; }
  const on = triggers(wf?.on);
  if (usesSecrets(text, wf)) {
    for (const t of on.filter((t) => UNTRUSTED.includes(t))) out.push(`uses secrets and runs on ${t}`);
  } else if (on.includes("pull_request_target")) {
    out.push("runs on pull_request_target");
  }
  if (wf?.permissions === undefined) out.push("no top-level permissions block");
  if (wf?.permissions === "write-all") out.push("permissions: write-all");
  if (traces(wf)) out.push("uses set -x / bash -x (can echo secrets)");
  for (const [id, job] of Object.entries(wf?.jobs ?? {})) {
    for (const step of job?.steps ?? []) {
      if (!/actions\/(upload-artifact|cache(\/save)?)@/.test(step?.uses ?? "")) continue;
      const paths = String(step?.with?.path ?? "").split("\n").map((p) => p.trim()).filter((p) => p && !p.startsWith("!"));
      for (const p of paths.filter((p) => PRIVATE_PATHS.test(p))) out.push(`job ${id}: ${step.uses.split("@")[0]} of "${p}" can leak private code`);
    }
  }
  return out;
}

async function gh(path) {
  const res = await fetch(`https://api.github.com/${path}`, {
    headers: { Accept: "application/vnd.github+json", ...(process.env.GITHUB_TOKEN ? { Authorization: `Bearer ${process.env.GITHUB_TOKEN}` } : {}) },
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`GET ${path}: ${res.status}`);
  return res.json();
}

/** Public repos named in the registry: shared public repos + every channel repo. */
export function publicRepos(registry) {
  const shared = registry.shared.filter((r) => r.visibility === "public").map((r) => r.repo);
  return [...new Set([...shared, ...registry.channels.map((c) => c.repo)])];
}

async function main() {
  const registry = JSON.parse(fs.readFileSync(new URL("../registry.json", import.meta.url), "utf8"));
  let bad = 0;
  const mustExist = new Set([
    ...registry.shared.filter((r) => r.visibility === "public").map((r) => r.repo),
    ...registry.channels.filter((c) => c.status !== "legacy").map((c) => c.repo),
  ]);
  for (const repo of publicRepos(registry)) {
    const meta = await gh(`repos/${repo}`);
    if (!meta) {
      // A 404 is either "not created yet" or private (hidden from this token). Only legacy channels may be missing.
      if (mustExist.has(repo)) { console.log(`✗ ${repo}: not visible (private or missing)`); bad++; }
      else console.log(`- ${repo}: not visible yet (fine while its channels are legacy)`);
      continue;
    }
    if (meta.private) { console.log(`✗ ${repo}: registry says public, GitHub says private`); bad++; continue; }
    const dir = await gh(`repos/${repo}/contents/.github/workflows?ref=${meta.default_branch}`);
    const files = (dir ?? []).filter((f) => /\.ya?ml$/.test(f.name));
    for (const f of files) {
      const text = await (await fetch(f.download_url)).text();
      const findings = lintWorkflow(text);
      for (const x of findings) console.log(`✗ ${repo}/${f.path}: ${x}`);
      bad += findings.length;
    }
    if (!files.length) console.log(`- ${repo}: no workflows`);
    else console.log(`✓ ${repo}: ${files.length} workflow(s) checked`);
  }
  if (bad) { console.error(`${bad} finding(s)`); process.exit(1); }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
