import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { toSchedule, desiredJobs, plan } from "../scripts/cron-sync.mjs";

const manifest = JSON.parse(readFileSync(new URL("../ops/dispatch-schedule.json", import.meta.url), "utf8"));

test("cron fields map to cron-job.org schedules in UTC", () => {
  assert.deepEqual(toSchedule("30 0 * * *"), { timezone: "UTC", expiresAt: 0, minutes: [30], hours: [0], mdays: [-1], months: [-1], wdays: [-1] });
  assert.deepEqual(toSchedule("*/15 * * * *").minutes, [0, 15, 30, 45]);
  assert.deepEqual(toSchedule("40 2 * * 1").wdays, [1]);
  assert.throws(() => toSchedule("* * * * *"), /every-minute/);
  assert.throws(() => toSchedule("61 * * * *"), /bad cron value/);
});

test("every manifest job dispatches main of an existing workflow file", () => {
  const jobs = desiredJobs(manifest, "TOKEN");
  assert.equal(jobs.length, 13);
  for (const j of jobs) {
    assert.match(j.url, /^https:\/\/api\.github\.com\/repos\/winplaybox-YT\/[\w.-]+\/actions\/workflows\/[\w.-]+\.yml\/dispatches$/);
    assert.equal(JSON.parse(j.extendedData.body).ref, "main");
    assert.equal(j.requestMethod, 1);
  }
  assert.ok(!jobs.some((j) => j.url.includes("weekly-longform")), "weekly-longform has no duplicate-upload guard");
});

test("sync only touches its own jobs", () => {
  const desired = desiredJobs(manifest, "T");
  const existing = [
    { jobId: 1, title: desired[0].title },
    { jobId: 2, title: "ytops winplaybox-YT/old/gone.yml 0 0 * * *" },
    { jobId: 3, title: "someone else's job" }
  ];
  const p = plan(desired, existing);
  assert.equal(p.create.length, desired.length - 1);
  assert.deepEqual(p.update.map((u) => u.id), [1]);
  assert.deepEqual(p.remove, [2]);
});
