import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { lintConfig, diffLive, isRequired } from "../scripts/config-audit.mjs";

const read = (f) => JSON.parse(fs.readFileSync(f, "utf8"));
const registry = read("registry.json");
const config = read("config.json");

test("config.json is consistent with the registry and holds no secret values", () => {
  assert.deepEqual(lintConfig(config, registry), []);
});

const reg = {
  shared: [{ repo: "o/video-actions", visibility: "public" }],
  channels: [
    { id: "a", repo: "o/channel-a", status: "legacy", youtubeTokenSecret: "YT_A" },
    { id: "b", repo: "o/channel-b", status: "shadow", youtubeTokenSecret: "YT_B" },
  ],
};
const cfg = {
  secrets: [
    { name: "PRIV", purpose: "p", required: "now", repos: ["o/video-actions"] },
    { name: "YT_A", purpose: "p", required: "live", repos: ["o/channel-a"] },
    { name: "YT_B", purpose: "p", required: "live", repos: ["o/channel-b"] },
    { name: "GEMINI", purpose: "p", required: "shadow", repos: "channels" },
  ],
  variables: [
    { name: "PUBLISH_MODE", purpose: "p", required: "now", value: "dry", repos: "public" },
    { name: "MODEL", purpose: "p", required: "shadow", default: "m1", repos: "channels" },
    { name: "TG_ID", purpose: "p", required: "live", repos: "channels" },
  ],
};

test("required follows the lifecycle of the consumer channels", () => {
  assert.equal(isRequired(cfg.secrets[0], reg), true);
  assert.equal(isRequired(cfg.secrets[1], reg), false);
  assert.equal(isRequired(cfg.secrets[2], reg), false);
  assert.equal(isRequired(cfg.secrets[3], reg), true);
});

test("variables follow the lifecycle; a code default makes the org value optional", () => {
  const live = structuredClone(reg);
  live.channels[1].status = "live";
  assert.deepEqual(diffLive(cfg, live, { secrets: { PRIV: { visibility: "all" }, GEMINI: { visibility: "all" }, YT_B: { visibility: "all" } }, variables: { PUBLISH_MODE: { visibility: "all" } } }, {}), [
    "org variable TG_ID: missing (required: live)",
  ]);
});

test("offline lint flags values, duplicates and channels without a token entry", () => {
  const bad = structuredClone(cfg);
  bad.secrets.push({ ...bad.secrets[0] }, { name: "X", purpose: "p", required: "now", repos: ["o/nope"], value: "v" });
  bad.secrets.splice(2, 1);
  assert.deepEqual(lintConfig(bad, reg), [
    "secret PRIV: listed twice",
    "secret X: has a value in a public file",
    "secret X: unknown repo o/nope",
    "channel b: YT_B not in config.json",
  ]);
});

test("live diff: missing, unmanaged, unshared and repo-level drift", () => {
  const org = {
    secrets: { PRIV: { visibility: "all" }, GEMINI: { visibility: "selected", repos: ["o/channel-a"] }, STRAY: { visibility: "all" } },
    variables: {},
  };
  const repos = { "o/video-actions": { secrets: [], variables: [] }, "o/channel-a": { secrets: [], variables: [] }, "o/channel-b": { secrets: ["YT_B"], variables: [] } };
  assert.deepEqual(diffLive(cfg, reg, org, repos), [
    "org secret STRAY: not in config.json",
    "org secret GEMINI: not shared with o/channel-b",
    "o/channel-b: repo-level secret YT_B (set it once at org level)",
    "org variable PUBLISH_MODE: missing (required: now)",
  ]);
});

test("a clean org passes", () => {
  const org = { secrets: { PRIV: { visibility: "all" }, GEMINI: { visibility: "all" } }, variables: { PUBLISH_MODE: { visibility: "all" } } };
  assert.deepEqual(diffLive(cfg, reg, org, { "o/channel-a": { secrets: [], variables: [] } }), []);
});
