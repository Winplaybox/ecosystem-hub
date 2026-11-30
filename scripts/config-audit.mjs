// Checks org Actions config against config.json (names only). Exit 1 on any finding.
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { publicRepos } from "./audit.mjs";

const ACTIVE = { now: () => true, shadow: (s) => s !== "legacy", live: (s) => s === "live" || s === "migrated" };
const NAME = /^[A-Z][A-Z0-9_]*$/;

/** Consumer repos of one manifest entry. */
export function consumers(entry, registry) {
  if (entry.repos === "public") return publicRepos(registry);
  if (entry.repos === "channels") return [...new Set(registry.channels.map((c) => c.repo))];
  return entry.repos;
}

/** True when some consumer repo has reached the entry's `required` stage. Shared repos count as always active. */
export function isRequired(entry, registry) {
  const active = ACTIVE[entry.required] ?? ACTIVE.now;
  return consumers(entry, registry).some((repo) => {
    const chans = registry.channels.filter((c) => c.repo === repo);
    return chans.length ? chans.some((c) => active(c.status)) : entry.required === "now";
  });
}

/** Offline consistency of config.json with registry.json. */
export function lintConfig(config, registry) {
  const out = [];
  const all = [...config.secrets.map((s) => ["secret", s]), ...config.variables.map((v) => ["variable", v])];
  const seen = new Set();
  const known = new Set([...publicRepos(registry), ...registry.shared.map((r) => r.repo)]);
  for (const [kind, e] of all) {
    if (!NAME.test(e.name ?? "")) out.push(`${kind} ${e.name}: invalid name`);
    if (seen.has(e.name)) out.push(`${kind} ${e.name}: listed twice`);
    seen.add(e.name);
    if (!e.purpose) out.push(`${kind} ${e.name}: no purpose`);
    if (kind === "secret" && !(e.required in ACTIVE)) out.push(`secret ${e.name}: unknown required "${e.required}"`);
    if (kind === "secret" && "value" in e) out.push(`secret ${e.name}: has a value in a public file`);
    if (!["public", "channels"].includes(e.repos) && !(Array.isArray(e.repos) && e.repos.length)) out.push(`${kind} ${e.name}: bad repos`);
    for (const r of Array.isArray(e.repos) ? e.repos : []) if (!known.has(r)) out.push(`${kind} ${e.name}: unknown repo ${r}`);
  }
  for (const n of config.notMigrated?.names ?? []) if (seen.has(n)) out.push(`${n}: both managed and notMigrated`);
  for (const c of registry.channels) {
    const s = config.secrets.find((x) => x.name === c.youtubeTokenSecret);
    if (!s) out.push(`channel ${c.id}: ${c.youtubeTokenSecret} not in config.json`);
    else if (!consumers(s, registry).includes(c.repo)) out.push(`channel ${c.id}: ${c.youtubeTokenSecret} does not list ${c.repo}`);
    for (const suf of c.metaSecretPrefix ? ["PAGE_ID", "IG_USER_ID", "PAGE_TOKEN"] : []) {
      const m = config.secrets.find((x) => x.name === `${c.metaSecretPrefix}_${suf}`);
      if (!m) out.push(`channel ${c.id}: ${c.metaSecretPrefix}_${suf} not in config.json`);
      else if (!consumers(m, registry).includes(c.repo)) out.push(`channel ${c.id}: ${m.name} does not list ${c.repo}`);
    }
  }
  return out;
}

/**
 * Findings for live GitHub state. `org` = {secrets, variables}: name -> {visibility, repos?}.
 * `repos` = repo -> {secrets: [names], variables: [names]} for every visible consumer repo.
 */
export function diffLive(config, registry, org, repos) {
  const out = [];
  const check = (kind, entries, orgMap) => {
    const managed = new Set(entries.map((e) => e.name));
    for (const name of Object.keys(orgMap)) if (!managed.has(name)) out.push(`org ${kind} ${name}: not in config.json`);
    for (const e of entries) {
      const o = orgMap[e.name];
      const required = kind === "variable" || isRequired(e, registry);
      if (!o) { if (required) out.push(`org ${kind} ${e.name}: missing (required: ${e.required ?? "now"})`); continue; }
      const need = consumers(e, registry).filter((r) => r in repos);
      if (o.visibility === "private") out.push(`org ${kind} ${e.name}: visibility "private" does not reach public repos`);
      if (o.visibility === "selected") for (const r of need.filter((r) => !o.repos?.includes(r))) out.push(`org ${kind} ${e.name}: not shared with ${r}`);
    }
    for (const [repo, cfg] of Object.entries(repos)) {
      for (const name of cfg[`${kind}s`] ?? []) out.push(`${repo}: repo-level ${kind} ${name} (set it once at org level)`);
    }
  };
  check("secret", config.secrets, org.secrets);
  check("variable", config.variables, org.variables);
  return out;
}

async function gh(path) {
  const res = await fetch(`https://api.github.com/${path}`, {
    headers: { Accept: "application/vnd.github+json", Authorization: `Bearer ${process.env.GITHUB_TOKEN}` },
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`GET ${path}: ${res.status}`);
  return res.json();
}

async function orgMap(org, kind) {
  const list = (await gh(`orgs/${org}/actions/${kind}?per_page=100`))?.[kind] ?? [];
  const map = {};
  for (const x of list) {
    map[x.name] = { visibility: x.visibility };
    if (x.visibility === "selected") {
      const sel = await gh(`orgs/${org}/actions/${kind}/${x.name}/repositories?per_page=100`);
      map[x.name].repos = (sel?.repositories ?? []).map((r) => r.full_name);
    }
  }
  return map;
}

async function main() {
  const read = (f) => JSON.parse(fs.readFileSync(new URL(`../${f}`, import.meta.url), "utf8"));
  const config = read("config.json");
  const registry = read("registry.json");
  const findings = lintConfig(config, registry);
  if (process.env.GITHUB_TOKEN) {
    const org = { secrets: await orgMap(config.org, "secrets"), variables: await orgMap(config.org, "variables") };
    const repos = {};
    for (const repo of [...new Set([...publicRepos(registry), ...registry.shared.map((r) => r.repo)])]) {
      const secrets = await gh(`repos/${repo}/actions/secrets?per_page=100`);
      if (!secrets) continue;
      const variables = await gh(`repos/${repo}/actions/variables?per_page=100`);
      repos[repo] = { secrets: secrets.secrets.map((s) => s.name), variables: (variables?.variables ?? []).map((v) => v.name) };
    }
    findings.push(...diffLive(config, registry, org, repos));
    console.log(`checked ${Object.keys(org.secrets).length} org secrets, ${Object.keys(org.variables).length} org variables, ${Object.keys(repos).length} repos`);
  } else {
    console.log("GITHUB_TOKEN not set: offline checks only");
  }
  for (const f of findings) console.log(`✗ ${f}`);
  if (findings.length) { console.error(`${findings.length} finding(s)`); process.exit(1); }
  console.log("✓ config matches config.json");
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
