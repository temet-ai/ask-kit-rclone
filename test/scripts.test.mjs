import test from "node:test";
import assert from "node:assert/strict";
import { client, lsjsonOut, row } from "./helpers.mjs";

const run = async (name, g, params) => (await import(`../scripts/${name}.mjs`)).default(g, params);
const has = (calls, ...words) => calls.some((c) => words.every((w) => c.args.includes(w)));

test("every script has meta with purpose, params, returns and an example", async () => {
  for (const n of ["remotes", "browse", "find", "read", "compare", "transfers"]) {
    const { meta } = await import(`../scripts/${n}.mjs`);
    for (const k of ["purpose", "params", "returns", "example"]) assert.ok(meta[k], `${n}.${k}`);
    assert.match(meta.example, new RegExp(`scripts.run\\("${n}"`));
  }
});

test("remotes: lists them, names the default, and reads shared drives of a drive remote", async () => {
  const cfg = { "acme-drive": { type: "drive", scope: "drive", team_drive: "0ACME", token: '{"access_token":"ya29.abcdefghijklmnop"}' }, "acme-s3": { type: "s3", provider: "AWS", secret_access_key: "abcdsecretvalue" } };
  const { rclone, calls } = client({
    remote: "acme-drive:",
    handler: (a) => {
      if (a[0] === "config" && a[1] === "dump") return JSON.stringify(cfg);
      if (a[0] === "config" && a[1] === "file") return "Configuration file is stored at:\n/home/me/.config/rclone/rclone.conf\n";
      if (a[0] === "backend" && a[1] === "drives") return JSON.stringify([{ id: "0AAA", name: "Team One", kind: "drive#drive" }, { id: "0BBB", name: "Team Two", kind: "drive#drive" }]);
      return "";
    },
  });
  const r = await run("remotes", { rclone }, { drives: true });
  assert.equal(r.config, "/home/me/.config/rclone/rclone.conf");
  assert.equal(r.default, "acme-drive:");
  assert.deepEqual(r.remotes.map((x) => x.name), ["acme-drive", "acme-s3"]);
  assert.deepEqual(r.drives["acme-drive"], [{ id: "0AAA", name: "Team One", kind: "drive#drive" }, { id: "0BBB", name: "Team Two", kind: "drive#drive" }]);
  assert.ok(!("acme-s3" in r.drives));
  assert.ok(!JSON.stringify(r).includes("ya29") && !JSON.stringify(r).includes("abcdsecretvalue"));
  assert.ok(has(calls, "backend", "drives", "acme-drive:"));
  const one = await run("remotes", { rclone }, { remote: "acme-s3:" });
  assert.deepEqual(one.remotes.map((x) => x.name), ["acme-s3"]);
  assert.equal(one.drives, undefined);
});

test("browse: entries folders first, sizes, and the total", async () => {
  const { rclone, calls } = client({
    handler: (a) => {
      if (a[0] === "lsjson") return lsjsonOut([row("b.md", { Size: 2048 }), row("docs", { IsDir: true, Size: -1 }), row("a.md", { Size: 5 })]);
      if (a[0] === "size") return '{"count":3,"bytes":2053}';
      return "";
    },
  });
  const r = await run("browse", { rclone }, { remote: "my-remote:", path: "x" });
  assert.equal(r.target, "my-remote:x");
  assert.deepEqual(r.entries.map((e) => e.name), ["docs", "a.md", "b.md"]);
  assert.equal(r.entries[0].isDir, true);
  assert.equal(r.entries[2].size, "2.0 KiB");
  assert.deepEqual(r.size, { count: 3, bytes: 2053, human: "2.0 KiB" });
  assert.ok(has(calls, "lsjson", "--max-depth", "1"));
  assert.ok(!has(calls, "-R"));
  const deep = client({ handler: (a) => (a[0] === "lsjson" ? lsjsonOut([row("a")]) : '{"count":1,"bytes":1}') });
  await run("browse", { rclone: deep.rclone }, { remote: "my-remote:", depth: 3, size: false });
  assert.ok(has(deep.calls, "lsjson", "-R", "--fast-list", "3"));
  assert.ok(!deep.calls.some((c) => c.args[0] === "size"));
});

test("browse: a size count that times out is reported, not hidden; many entries are cut", async () => {
  const rows = Array.from({ length: 30 }, (_, i) => row(`f${String(i).padStart(2, "0")}`));
  const { rclone } = client({ handler: (a) => (a[0] === "lsjson" ? lsjsonOut(rows) : { code: 143, out: "", err: "", timedOut: true }) });
  const r = await run("browse", { rclone }, { remote: "r:", max: 10 });
  assert.equal(r.count, 30);
  assert.equal(r.shown, 10);
  assert.equal(r.truncated, true);
  assert.equal(r.size.timedOut, true);
});

test("find: a name becomes an escaped include, all words must match, newest first", async () => {
  const { rclone, calls } = client({
    handler: () => lsjsonOut([row("a/Budget 2026 final.xlsx", { ModTime: "2026-11-01T00:00:00Z" }), row("b/budget notes.md", { ModTime: "2026-11-20T00:00:00Z" }), row("c/Budget 2026 draft.xlsx", { ModTime: "2026-11-10T00:00:00Z" })]),
  });
  const r = await run("find", { rclone }, { remote: "my-remote:", name: "budget 2026" });
  assert.deepEqual(r.matches.map((m) => m.path), ["c/Budget 2026 draft.xlsx", "a/Budget 2026 final.xlsx"]);
  const args = calls[0].args;
  assert.deepEqual(args.slice(0, 2), ["lsjson", "my-remote:"]);
  assert.ok(args.includes("--fast-list") && args.includes("--ignore-case") && args.includes("--files-only"));
  assert.equal(args[args.indexOf("--include") + 1], "**/*budget*");
  const special = client({ handler: () => lsjsonOut([]) });
  await run("find", { rclone: special.rclone }, { remote: "r:", name: "a[1]*" });
  assert.equal(special.calls[0].args[special.calls[0].args.indexOf("--include") + 1], "**/*a\\[1\\]\\**");
});

test("find: since and until become --max-age and --min-age", async () => {
  const { rclone, calls } = client({ handler: () => lsjsonOut([row("a", { ModTime: "2026-11-30T09:00:00Z" })]) });
  const r = await run("find", { rclone }, { remote: "r:", since: "2026-11-30", until: "6h", type: "both" });
  const args = calls[0].args;
  assert.equal(args[args.indexOf("--max-age") + 1], "2026-11-30");
  assert.equal(args[args.indexOf("--min-age") + 1], "6h");
  assert.ok(!args.includes("--files-only") && !args.includes("--dirs-only"));
  assert.equal(r.count, 1);
  await assert.rejects(() => run("find", { rclone }, { remote: "r:" }), /needs `name`/);
  await assert.rejects(() => run("find", { rclone }, { remote: "r:", since: "whenever" }), /cannot read the time/);
});

test("find: a walk that stopped early says so", async () => {
  const { rclone } = client({ handler: () => ({ code: 143, out: lsjsonOut([row("a")]).slice(0, -6), err: "", timedOut: true }) });
  const r = await run("find", { rclone }, { remote: "r:", name: "a", timeoutSec: 1 });
  assert.match(r.incomplete, /stopped after/);
});

test("read: file facts and text", async () => {
  const { rclone } = client({ handler: (a) => (a[0] === "lsjson" ? lsjsonOut([row("notes.md", { Size: 12, MimeType: "text/markdown" })]) : "# Notes\nbody\n") });
  const r = await run("read", { rclone }, { remote: "my-remote:", path: "notes.md" });
  assert.equal(r.target, "my-remote:notes.md");
  assert.equal(r.file.mime, "text/markdown");
  assert.equal(r.text, "# Notes\nbody\n");
  assert.equal(r.truncated, false);
  const doc = client({ handler: (a) => (a[0] === "lsjson" ? lsjsonOut([row("Plan", { Size: -1, MimeType: "application/vnd.google-apps.document" })]) : "Plan text") });
  const d = await run("read", { rclone: doc.rclone }, { remote: "my-remote:", path: "Plan" });
  assert.match(d.file.size, /unknown/);
  assert.equal(d.text, "Plan text");
});

test("compare: the three kinds of difference, counts, and the exit code 1 that means differences", async () => {
  const out = ["= same.txt", "= sub/same2.txt", "+ only-src.txt", "- only-dst.txt", "* changed.txt", "! broken.txt"].join("\n") + "\n";
  const { rclone, calls } = client({ handler: () => ({ code: 1, out, err: "2026/12/01 NOTICE: 3 differences found" }) });
  const r = await run("compare", { rclone }, { src: "my-remote:", dst: "/home/me/copy", oneWay: true });
  assert.equal(r.identical, false);
  assert.deepEqual(r.counts, { match: 2, differ: 1, onlyInSrc: 1, onlyInDst: 1, errors: 1 });
  assert.deepEqual(r.onlyInSrc, ["only-src.txt"]);
  assert.deepEqual(r.differ, ["changed.txt"]);
  assert.deepEqual(calls[0].args.slice(0, 3), ["check", "my-remote:", "/home/me/copy"]);
  assert.ok(calls[0].args.includes("--one-way") && calls[0].args.includes("--combined"));
  const same = client({ handler: () => ({ code: 0, out: "= a\n= b\n", err: "" }) });
  const s = await run("compare", { rclone: same.rclone }, { src: "r:", dst: "/x" });
  assert.equal(s.identical, true);
  assert.equal(s.counts.match, 2);
});

test("compare: a failure with no result is an error; a timeout is not 'identical'", async () => {
  const bad = client({ handler: () => ({ code: 3, out: "", err: "Failed to create file system: directory not found" }) });
  await assert.rejects(() => run("compare", { rclone: bad.rclone }, { src: "r:", dst: "/x" }), /directory not found/);
  const slow = client({ handler: () => ({ code: 143, out: "= a\n", err: "", timedOut: true, note: "stopped after 1s" }) });
  const r = await run("compare", { rclone: slow.rclone }, { src: "r:", dst: "/x", timeoutSec: 1 });
  assert.equal(r.identical, false);
  assert.equal(r.incomplete, true);
});

test("compare: a side that does not exist is reported, not read as 'only on the other side'", async () => {
  const { rclone } = client({ handler: () => ({ code: 1, out: "- extra.txt\n", err: "2026/12/01 16:21:00 ERROR : Local file system at /nope: error reading source root directory: directory not found\n2026/12/01 NOTICE: Failed to check: directory not found" }) });
  const r = await run("compare", { rclone }, { src: "/nope", dst: "/x" });
  assert.equal(r.identical, false);
  assert.match(r.problems.join(" "), /directory not found/);
  assert.match(r.note, /not a real comparison/);
});

test("compare: long lists are cut and say so", async () => {
  const out = Array.from({ length: 80 }, (_, i) => `+ f${i}`).join("\n");
  const { rclone } = client({ handler: () => ({ code: 1, out, err: "" }) });
  const r = await run("compare", { rclone }, { src: "r:", dst: "/x", max: 20 });
  assert.equal(r.counts.onlyInSrc, 80);
  assert.equal(r.onlyInSrc.length, 20);
  assert.equal(r.listsCutAt, 20);
});

test("transfers: running processes with their progress, and none", async () => {
  const procs = [{ pid: 7, command: "sync", source: "r:", dest: "/mnt/m", elapsed: "01:00", elapsedSeconds: 60, args: ["sync", "r:", "/mnt/m"], cwd: "/", logFile: null, rc: { addr: "localhost:5572", auth: false }, rcUser: "u", rcPass: "p", outputFiles: [] }];
  const { rclone } = client({ listProcesses: async () => procs, handler: (a) => (a[0] === "rc" ? JSON.stringify({ bytes: 1, totalBytes: 2, transfers: 1, totalTransfers: 3, errors: 0, elapsedTime: 5 }) : "") });
  const r = await run("transfers", { rclone }, {});
  assert.equal(r.running, true);
  assert.equal(r.processes[0].progress.source, "rc");
  assert.equal(r.processes[0].rcPass, undefined);
  const none = client({ listProcesses: async () => [], handler: () => "" });
  assert.deepEqual(await run("transfers", { rclone: none.rclone }, {}), { running: false, processes: [] });
});

test("transfers: landed for a local destination, and the source's size when asked", async () => {
  const procs = [{ pid: 8, command: "copy", source: "r:", dest: "/nonexistent-rclone-kit-dest", elapsed: "01:00", elapsedSeconds: 60, args: ["copy", "r:", "/nonexistent-rclone-kit-dest"], cwd: "/", logFile: null, rc: null, outputFiles: [], flags: [] }];
  const { rclone } = client({ listProcesses: async () => procs, handler: (a) => (a[0] === "size" ? JSON.stringify({ count: 4315, bytes: 1342177280 }) : "") });
  const r = await run("transfers", { rclone }, { total: true });
  assert.equal(r.processes[0].landed.files, 0);
  assert.equal(r.processes[0].sourceSize.count, 4315);
  assert.equal(r.processes[0].flags, undefined);
});
