import test from "node:test";
import assert from "node:assert/strict";
import { normRemote, joinPath, escapeGlob, ageFlag, parseLsjson, human, etimeSeconds, parseStats } from "../lib/util.mjs";

test("remote paths", () => {
  assert.equal(normRemote("my-remote"), "my-remote:");
  assert.equal(normRemote("my-remote:dir"), "my-remote:dir");
  assert.equal(normRemote("/local/dir"), "/local/dir");
  assert.equal(joinPath("my-remote:", "/a/b"), "my-remote:a/b");
  assert.equal(joinPath("my-remote:dir", "a"), "my-remote:dir/a");
  assert.equal(joinPath("my-remote", ""), "my-remote:");
});

test("globs are escaped", () => {
  assert.equal(escapeGlob("a*b?[c]{d}\\"), "a\\*b\\?\\[c\\]\\{d\\}\\\\");
});

test("ageFlag", () => {
  const now = new Date(2026, 11, 1, 15, 30, 0);
  assert.equal(ageFlag("36h", now), "36h");
  assert.equal(ageFlag("7d", now), "7d");
  assert.equal(ageFlag("2026-11-30", now), "2026-11-30");
  assert.equal(ageFlag("2026-11-30t10:00:00", now), "2026-11-30T10:00:00");
  assert.equal(ageFlag("today", now), "2026-12-01");
  assert.equal(ageFlag("yesterday", now), "2026-11-30");
  assert.equal(ageFlag("3 days ago", now), "259200s");
  assert.equal(ageFlag("last week", now), "604800s");
  assert.equal(ageFlag("2 hours ago", now), "7200s");
  assert.throws(() => ageFlag("whenever", now), /cannot read the time/);
  assert.throws(() => ageFlag("", now), /a time is needed/);
});

test("lsjson parsing, also when cut off", () => {
  const whole = '[\n{"Path":"a","Size":1},\n{"Path":"b","Size":2}\n]\n';
  assert.deepEqual(parseLsjson(whole).map((x) => x.Path), ["a", "b"]);
  const cut = '[\n{"Path":"a","Size":1},\n{"Path":"b","Si';
  assert.deepEqual(parseLsjson(cut).map((x) => x.Path), ["a"]);
  assert.deepEqual(parseLsjson(""), []);
});

test("human sizes and ps times", () => {
  assert.equal(human(0), "0 B");
  assert.equal(human(1536), "1.5 KiB");
  assert.equal(human(1341807179), "1.2 GiB");
  assert.equal(etimeSeconds("00:04"), 4);
  assert.equal(etimeSeconds("01:02:03"), 3723);
  assert.equal(etimeSeconds("2-00:00:10"), 172810);
});

test("stats: the block form", () => {
  const log = [
    "2026/11/30 10:00:00 INFO  : ",
    "Transferred:   \t  100 MiB / 4 GiB, 2%, 5 MiB/s, ETA 13m",
    "Checks:              5 / 5, 100%",
    "Transferred:           12 / 40, 30%",
    "Elapsed time:       4m1.2s",
    "2026/11/30 10:01:00 INFO  : ",
    "Transferred:   \t  1.590 GiB / 4 GiB, 40%, 5.1 MiB/s, ETA 7m3s",
    "Checks:                 0 / 0, -, Listed 1",
    "Transferred:           14 / 40, 35%",
    "Errors:                 2",
    "Elapsed time:       5m1.2s",
    "2026/11/30 10:01:00 ERROR : a/b.txt: Failed to copy: boom",
  ].join("\n");
  const s = parseStats(log);
  assert.deepEqual(s.bytes, { done: "1.590 GiB", total: "4 GiB", percent: 40, rate: "5.1 MiB/s", eta: "7m3s" });
  assert.deepEqual(s.files, { done: 14, total: 40 });
  assert.deepEqual(s.checks, { done: 0, total: 0 });
  assert.equal(s.elapsed, "5m1.2s");
  assert.equal(s.errors, 2);
  assert.match(s.lastErrors[0], /Failed to copy/);
  assert.equal(s.found, true);
});

test("stats: the one-line form, and nothing", () => {
  const s = parseStats("2026/11/30 10:00:00 INFO  :    1.2 GiB / 4 GiB, 30%, 5.5 MiB/s, ETA 10m3s (xfr#12/40)\n");
  assert.deepEqual(s.bytes, { done: "1.2 GiB", total: "4 GiB", percent: 30, rate: "5.5 MiB/s", eta: "10m3s" });
  assert.deepEqual(s.files, { done: 12, total: 40 });
  assert.equal(parseStats("2026/11/30 NOTICE: nothing yet\n").found, false);
});
