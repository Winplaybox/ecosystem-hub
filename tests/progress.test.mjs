import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const p = JSON.parse(readFileSync(new URL("../progress.json", import.meta.url), "utf8"));
const STATUS = new Set(["done", "next", "blocked", "todo"]);

test("progress.json is well formed", () => {
  assert.match(p.updated, /^\d{4}-\d{2}-\d{2}$/);
  const ids = new Set();
  for (const s of p.stages) for (const n of s.nodes) {
    assert.ok(STATUS.has(n.status), `${n.id}: ${n.status}`);
    assert.ok(!ids.has(n.id), `duplicate node ${n.id}`);
    ids.add(n.id);
  }
  for (const a of p.areas) {
    assert.ok(a.items.length > 0, a.id);
    for (const i of a.items) {
      assert.ok(STATUS.has(i.status), `${i.title}: ${i.status}`);
      if (i.link) assert.match(i.link, /^https:\/\/github\.com\//);
    }
  }
});

test("no money figures in the public progress file", () => {
  assert.doesNotMatch(JSON.stringify(p), /[$₹€]\s?\d|\b(revenue|INR|USD)\b/i);
});
