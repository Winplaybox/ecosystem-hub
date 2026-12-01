// Mirrors ops/dispatch-schedule.json into cron-job.org: one job per (workflow, cron) that POSTs workflow_dispatch.
// Jobs it owns are titled "ytops <repo>/<workflow> <cron>"; anything else in the account is left alone.
// Usage: CRONJOB_API_KEY=... GH_DISPATCH_TOKEN=... node scripts/cron-sync.mjs [--dry]
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const API = "https://api.cron-job.org";
const PREFIX = "ytops ";

function field(spec, min, max) {
  if (spec === "*") return [-1];
  const out = new Set();
  for (const part of spec.split(",")) {
    const step = part.match(/^\*\/(\d+)$/);
    if (step) {
      const n = Number(step[1]);
      if (!n) throw new Error(`bad step "${part}"`);
      for (let v = min; v <= max; v += n) out.add(v);
      continue;
    }
    const v = Number(part);
    if (!/^\d+$/.test(part) || v < min || v > max) throw new Error(`bad cron value "${part}" (${min}-${max})`);
    out.add(v);
  }
  return [...out].sort((a, b) => a - b);
}

export function toSchedule(cron) {
  const parts = cron.trim().split(/\s+/);
  if (parts.length !== 5) throw new Error(`cron needs 5 fields: "${cron}"`);
  const [mi, h, md, mo, wd] = parts;
  const minutes = field(mi, 0, 59);
  if (minutes[0] === -1) throw new Error(`"${cron}": every-minute jobs are not allowed`);
  return { timezone: "UTC", expiresAt: 0, minutes, hours: field(h, 0, 23), mdays: field(md, 1, 31), months: field(mo, 1, 12), wdays: field(wd, 0, 6) };
}

export function desiredJobs(manifest, token) {
  const seen = new Set();
  const out = [];
  for (const j of manifest.jobs) {
    if (!/^[\w.-]+\/[\w.-]+$/.test(j.repo) || !/^[\w.-]+\.ya?ml$/.test(j.workflow)) throw new Error(`bad job ${j.repo} ${j.workflow}`);
    for (const cron of j.cron) {
      const title = `${PREFIX}${j.repo}/${j.workflow} ${cron}`;
      if (seen.has(title)) throw new Error(`duplicate ${title}`);
      seen.add(title);
      out.push({
        title,
        enabled: true,
        saveResponses: true,
        url: `https://api.github.com/repos/${j.repo}/actions/workflows/${j.workflow}/dispatches`,
        requestMethod: 1,
        requestTimeout: 30,
        schedule: toSchedule(cron),
        extendedData: {
          headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "ytops-cron" },
          body: JSON.stringify({ ref: j.ref ?? manifest.ref ?? "main", ...(j.inputs ? { inputs: j.inputs } : {}) })
        },
        notification: { onFailure: true, onSuccess: false, onDisable: true }
      });
    }
  }
  return out;
}

export function plan(desired, existing) {
  const ours = existing.filter((j) => j.title?.startsWith(PREFIX));
  const byTitle = new Map(ours.map((j) => [j.title, j]));
  const want = new Set(desired.map((j) => j.title));
  return {
    create: desired.filter((j) => !byTitle.has(j.title)),
    update: desired.filter((j) => byTitle.has(j.title)).map((j) => ({ id: byTitle.get(j.title).jobId, job: j })),
    remove: ours.filter((j) => !want.has(j.title)).map((j) => j.jobId)
  };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// PUT /jobs allows 1 request/s and 5/min; other calls allow 5/s.
const CREATE_GAP_MS = 13_000;

async function call(key, method, path, body, tries = 4) {
  const r = await fetch(API + path, {
    method,
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined
  });
  if (r.status === 429 && tries > 1) {
    await sleep(65_000);
    return call(key, method, path, body, tries - 1);
  }
  if (!r.ok) throw new Error(`${method} ${path}: HTTP ${r.status}`);
  const text = await r.text();
  return text ? JSON.parse(text) : {};
}

async function main() {
  const { CRONJOB_API_KEY: key, GH_DISPATCH_TOKEN: token } = process.env;
  if (!key || !token) throw new Error("set CRONJOB_API_KEY and GH_DISPATCH_TOKEN");
  const dry = process.argv.includes("--dry");
  const manifest = JSON.parse(readFileSync(new URL("../ops/dispatch-schedule.json", import.meta.url), "utf8"));
  const { jobs } = await call(key, "GET", "/jobs");
  const p = plan(desiredJobs(manifest, token), jobs ?? []);
  console.log(`create ${p.create.length}, update ${p.update.length}, remove ${p.remove.length}${dry ? " (dry)" : ""}`);
  if (dry) return;
  for (const [i, job] of p.create.entries()) {
    if (i) await sleep(CREATE_GAP_MS);
    await call(key, "PUT", "/jobs", { job });
  }
  for (const { id, job } of p.update) {
    await call(key, "PATCH", `/jobs/${id}`, { job });
    await sleep(250);
  }
  for (const id of p.remove) {
    await call(key, "DELETE", `/jobs/${id}`);
    await sleep(250);
  }
  console.log("synced");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => {
    console.error(e.message);
    process.exit(1);
  });
}
