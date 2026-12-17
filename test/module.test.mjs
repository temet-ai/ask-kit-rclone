import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { client, STATE, lsjsonOut, row } from "./helpers.mjs";
import { processes } from "../rclone.mjs";

const CONFIG = {
  "acme-drive": { type: "drive", scope: "drive.readonly", team_drive: "0ACMEdrive123", client_secret: "GOCSPX-supersecretvalue", token: '{"access_token":"ya29.abcdefghijklmnop","refresh_token":"1//0gabcdefghijklmnopqrstu"}' },
  "acme-rw": { type: "drive", scope: "drive", token: '{"access_token":"ya29.zzzzzzzzzzzzzzzz"}' },
  "acme-s3": { type: "s3", provider: "AWS", region: "eu-west-2", access_key_id: "AKIAABCDEFGHIJKLMNOP", secret_access_key: "wJalrXUtnFEMI/K7MDENG" },
  "acme-sftp": { type: "sftp", host: "files.example.com", user: "acme", port: "2222", pass: "obscured123", key_file: "/home/acme/.ssh/id" },
  "acme-crypt": { type: "crypt", remote: "acme-drive:vault", password: "obscuredpw", password2: "obscuredsalt" },
  "acme-local": { type: "local" },
};

test("every change is refused without act, and nothing is run", async () => {
  const { rclone, calls } = client({ handler: () => "" });
  for (const a of [["sync", "my-remote:", "/home/me/m"], ["copy", "/a", "my-remote:b"], ["delete", "my-remote:a"], ["mkdir", "my-remote:a"], ["touch", "my-remote:a"], ["rcat", "my-remote:a"], ["config", "create", "x", "local"], ["backend", "untrash", "my-remote:", "d"], ["link", "my-remote:a"], ["rc", "sync/copy"]]) {
    await assert.rejects(() => rclone.run(...a), /not in this ask: .* act: true/, a.join(" "));
  }
  assert.equal(calls.length, 0);
  assert.throws(() => rclone.plan(["purge", "my-remote:a"]), /not in this ask/);
});

test("with act the same changes run", async () => {
  const { rclone, calls } = client({ handler: () => "", act: true, listProcesses: async () => [] });
  for (const a of [["sync", "my-remote:", "/home/me/m"], ["copy", "/a", "my-remote:b"], ["delete", "my-remote:a"], ["mkdir", "my-remote:a"], ["touch", "my-remote:a"], ["move", "r:a", "r:b"], ["purge", "r:a"]]) await rclone.run(...a);
  assert.equal(calls.length, 7);
  assert.equal(calls[0].opts.timeoutMs, 600_000, "changes get ten minutes");
});

test("a dry run and a download into the state folder need no act", async () => {
  const { rclone, calls } = client({ handler: () => "" });
  await rclone.run("sync", "my-remote:", "/home/me/m", "--dry-run");
  await rclone.run("copy", "my-remote:a", `${STATE}/a`);
  await rclone.run("lsf", "my-remote:");
  assert.equal(calls.length, 3);
  assert.equal(calls[2].opts.timeoutMs, 120_000);
});

test("credential refusals and never-ending refusals come before anything runs", async () => {
  const { rclone, calls } = client({ handler: () => "", act: true });
  for (const a of [["config", "show"], ["config", "dump"], ["reveal", "x"], ["mount", "r:", "/mnt"], ["serve", "http", "r:"], ["authorize", "drive"], ["config"], ["lsf", "r:", "--daemon"], ["lsf", "r:", "-vv"], ["rcd"]]) {
    await assert.rejects(() => rclone.run(...a), /not allowed/, a.join(" "));
  }
  assert.equal(calls.length, 0, "act does not lift a refusal");
});

test("arguments are adjusted: cat is capped, config create never prompts", () => {
  const { rclone } = client({ handler: () => "", act: true });
  assert.deepEqual(rclone.plan(["cat", "r:a"]).args, ["cat", "r:a", "--count", String(1 << 20)]);
  assert.deepEqual(rclone.plan(["cat", "r:a", "--count", "10"]).args, ["cat", "r:a", "--count", "10"]);
  assert.ok(rclone.plan(["config", "create", "x", "drive", "scope=drive"]).args.includes("--non-interactive"));
});

test("output is masked, the client_id notice is dropped, and the activity record hides secrets", async () => {
  const pushed = [];
  const { rclone } = client({
    pushed,
    act: true,
    handler: () => ({ code: 1, out: "token = ya29.abcdefghijklmnop\nok\n", err: "2026/12/01 NOTICE: my-remote: shared client_id notice\n2026/12/01 ERROR : boom 1//0gabcdefghijklmnopqrstu\n" }),
  });
  const r = await rclone.run("config", "create", "x", "drive", "token=ya29.abcdefghijklmnop");
  assert.ok(!r.out.includes("ya29.abcdefghijklmnop"));
  assert.ok(!r.err.includes("client_id"));
  assert.ok(!r.err.includes("0gabcdefghijklmnopqrstu"));
  assert.match(r.err, /boom/);
  assert.equal(pushed.length, 1);
  assert.ok(!pushed[0].detail.includes("ya29"), pushed[0].detail);
  assert.match(pushed[0].detail, /token=\*\*\*/);
});

test("remotes: no secret value leaves, hidden fields are named, read-only is told from the scope", async () => {
  const { rclone, calls } = client({ handler: () => JSON.stringify(CONFIG) });
  const list = await rclone.remotes();
  const text = JSON.stringify(list);
  for (const leak of ["GOCSPX", "ya29", "1//0g", "AKIAABCDEFGHIJKLMNOP", "wJalrXUtnFEMI", "obscured123", "obscuredpw", "obscuredsalt"]) assert.ok(!text.includes(leak), `leaked ${leak}`);
  const by = Object.fromEntries(list.map((r) => [r.name, r]));
  assert.equal(by["acme-drive"].access, "read-only");
  assert.equal(by["acme-drive"].target, "shared drive 0ACMEdrive123");
  assert.equal(by["acme-drive"].scope, "drive.readonly");
  assert.deepEqual(by["acme-drive"].hidden.sort(), ["client_secret", "token"]);
  assert.equal(by["acme-rw"].access, "read-write");
  assert.equal(by["acme-rw"].target, "My Drive");
  assert.equal(by["acme-s3"].target, "AWS eu-west-2");
  assert.match(by["acme-s3"].access, /^unknown/);
  assert.equal(by["acme-sftp"].target, "acme@files.example.com:2222");
  assert.equal(by["acme-sftp"].fields.key_file, "/home/acme/.ssh/id");
  assert.equal(by["acme-crypt"].access, "read-only", "a crypt remote is as read-only as what it wraps");
  assert.equal(by["acme-crypt"].target, "wraps acme-drive:vault");
  assert.equal(by["acme-local"].target, "this machine's disk");
  assert.deepEqual(calls.map((c) => c.args), [["config", "dump"]]);
  await assert.rejects(() => rclone.run("config", "dump"), /not allowed/);
});

test("remotes: a failing config read says so without leaking", async () => {
  const { rclone } = client({ handler: () => ({ code: 1, out: "", err: "Failed to load config: password required token=ya29.abcdefghijklmnop" }) });
  await assert.rejects(() => rclone.remotes(), (e) => /config dump failed/.test(e.message) && !e.message.includes("ya29.abc"));
});

test("pick: the named remote, the setting, the only remote, or a clear error", async () => {
  let c = client({ handler: () => "" });
  assert.equal(await c.rclone.pick("my-remote"), "my-remote:");
  assert.equal(await c.rclone.pick("my-remote:dir"), "my-remote:dir");
  c = client({ handler: () => "", remote: "set-remote" });
  assert.equal(await c.rclone.pick(), "set-remote:");
  c = client({ handler: () => "", remote: "a:\nb:" });
  await assert.rejects(() => c.rclone.pick(), /name a remote/, "several detected: not a remote");
  c = client({ handler: (a) => (a[0] === "listremotes" ? "only-one:\n" : "") });
  assert.equal(await c.rclone.pick(), "only-one:");
  c = client({ handler: (a) => (a[0] === "listremotes" ? "one:\ntwo:\n" : "") });
  await assert.rejects(() => c.rclone.pick(), /several: one: two:/);
  c = client({ handler: () => "" });
  await assert.rejects(() => c.rclone.pick(), /none is configured/);
});

test("a second transfer to the same destination is refused; a dry run and another destination are not", async () => {
  const running = [{ pid: 4242, command: "sync", source: "my-remote:", dest: "/home/me/mirror", elapsed: "01:02:03" }];
  const { rclone, calls } = client({ handler: () => "", act: true, listProcesses: async () => running });
  await assert.rejects(() => rclone.run("sync", "my-remote:", "/home/me/mirror", "--fast-list"), /already running \(pid 4242, 01:02:03\)/);
  assert.equal(calls.length, 0);
  await rclone.run("sync", "my-remote:", "/home/me/mirror", "--dry-run");
  await rclone.run("sync", "my-remote:", "/home/me/other");
  await rclone.run("delete", "my-remote:a");
  assert.equal(calls.length, 3);
});

test("lsjson: rows, a cut-off listing, a timeout, and an error", async () => {
  let c = client({ handler: () => lsjsonOut([row("a"), row("b", { IsDir: true })]) });
  assert.equal((await c.rclone.lsjson("r:")).items.length, 2);
  c = client({ handler: () => ({ code: 143, out: '[\n{"Path":"a"},\n{"Path":"b","Si', err: "", truncated: true }) });
  const cut = await c.rclone.lsjson("r:");
  assert.equal(cut.items.length, 1);
  assert.equal(cut.truncated, true);
  c = client({ handler: () => ({ code: 143, out: "", err: "", timedOut: true }) });
  assert.equal((await c.rclone.lsjson("r:", [], { timeoutMs: 5000 })).timedOut, true);
  c = client({ handler: () => ({ code: 3, out: "", err: "2026/12/01 NOTICE: Failed to lsjson: directory not found" }) });
  await assert.rejects(() => c.rclone.lsjson("r:nope"), /directory not found/);
});

test("read: text, truncation, binary", async () => {
  let c = client({ handler: () => "hello world\n" });
  assert.deepEqual(await c.rclone.read("r:a.md"), { text: "hello world\n", bytes: 12, truncated: false });
  assert.deepEqual(c.calls[0].args.slice(0, 3), ["cat", "--count", "20001"]);
  assert.ok(c.calls[0].args.includes("--drive-export-formats"));
  c = client({ handler: () => "x".repeat(50) });
  const t = await c.rclone.read("r:a.md", { bytes: 10 });
  assert.equal(t.text.length, 10);
  assert.equal(t.truncated, true);
  c = client({ handler: () => "PK\u0003\u0004\0\0binary" });
  assert.equal((await c.rclone.read("r:a.zip")).binary, true);
});

test("size and download", async () => {
  let c = client({ handler: () => '{"count":4334,"bytes":1341807179,"sizeless":26}' });
  assert.deepEqual(await c.rclone.size("r:"), { count: 4334, bytes: 1341807179, sizeless: 26 });
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "rclone-kit-"));
  c = client({ handler: () => "", stateDir: path.join(tmp, "downloads") });
  const d = await c.rclone.download("r:dir/My File.md");
  assert.equal(d.path, path.join(tmp, "downloads", "My_File.md"));
  assert.deepEqual(c.calls.at(-1).args, ["copyto", "r:dir/My File.md", d.path]);
  fs.rmSync(tmp, { recursive: true });
});

test("put needs act and sends the text on stdin", async () => {
  let c = client({ handler: () => "" });
  await assert.rejects(() => c.rclone.put("r:a.txt", "hi"), /not in this ask/);
  c = client({ handler: () => "", act: true });
  await c.rclone.put("r:a.txt", "hi");
  assert.equal(c.calls[0].opts.stdin, "hi");
});

test("processes: only rclone, not this process or its children, with arguments masked", async () => {
  const ps = async () => [
    { pid: 10, ppid: 1, etime: "01:00:00", argv: ["/usr/bin/rclone", "sync", "my-remote:", "/mnt/mirror", "--fast-list", "--transfers", "8", "--log-file", "/var/log/sync.log", "--rc", "--rc-addr", "localhost:5599"], cwd: "/srv" },
    { pid: 11, ppid: 1, etime: "00:10", argv: ["rclone", "copy", "a", "b", "--pass", "hunter2"] },
    { pid: 12, ppid: 1, etime: "00:10", argv: ["/usr/bin/vim", "rclone.conf"] },
    { pid: process.pid, ppid: 1, etime: "00:01", argv: ["rclone", "lsf", "x:"] },
    { pid: 13, ppid: process.pid, etime: "00:01", argv: ["rclone", "lsf", "x:"] },
  ];
  const list = await processes({ ps });
  assert.deepEqual(list.map((p) => p.pid), [10, 11]);
  assert.equal(list[0].command, "sync");
  assert.equal(list[0].source, "my-remote:");
  assert.equal(list[0].dest, "/mnt/mirror");
  assert.equal(list[0].elapsedSeconds, 3600);
  assert.equal(list[0].logFile, "/var/log/sync.log");
  assert.deepEqual(list[0].rc, { addr: "localhost:5599", auth: false });
  assert.ok(!JSON.stringify(list[1]).includes("hunter2"));
});

test("progress: from a log file, from the file its output goes to, from rc, or nothing", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rclone-kit-"));
  const log = path.join(dir, "sync.log");
  fs.writeFileSync(log, "2026/11/30 INFO  : \nTransferred:   \t  1.590 GiB / 4 GiB, 40%, 5.1 MiB/s, ETA 7m3s\nTransferred:           14 / 40, 35%\nElapsed time:       5m1.2s\n");
  const { rclone } = client({ handler: (a) => (a[0] === "rc" ? JSON.stringify({ bytes: 100, totalBytes: 400, speed: 10, eta: 30, transfers: 2, totalTransfers: 9, checks: 1, totalChecks: 1, errors: 0, elapsedTime: 12, transferring: [{ name: "a/b", percentage: 25 }] }) : "") });
  const fromLog = await rclone.progress({ logFile: log, outputFiles: [] });
  assert.equal(fromLog.source, "log");
  assert.equal(fromLog.bytes.percent, 40);
  assert.equal(fromLog.files.total, 40);
  assert.equal(typeof fromLog.ageSeconds, "number");
  const fromOut = await rclone.progress({ logFile: null, outputFiles: [log] });
  assert.equal(fromOut.bytes.done, "1.590 GiB");
  const fromRc = await rclone.progress({ logFile: null, outputFiles: [], rc: { addr: "localhost:5572", auth: false } });
  assert.equal(fromRc.source, "rc");
  assert.deepEqual(fromRc.files, { done: 2, total: 9 });
  assert.equal(fromRc.transferring[0].name, "a/b");
  const none = await rclone.progress({ logFile: null, outputFiles: [] });
  assert.equal(none.source, "none");
  assert.equal(none.found, false);
  const missing = await rclone.progress({ logFile: path.join(dir, "nope.log"), outputFiles: [] });
  assert.equal(missing.found, false);
  fs.rmSync(dir, { recursive: true });
});

test("progress: a NOTICE-level log has no stats, but its errors and the reason come back; landed counts a local destination", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rclone-kit-"));
  const log = path.join(dir, "copy.log");
  fs.writeFileSync(log, "2026/12/01 13:14:47 NOTICE: Config file not found\n2026/12/01 13:50:40 ERROR : ankh-morpork/watch.pdf: Failed to copy: quota exceeded\n");
  const { rclone } = client({ handler: () => "" });
  const p = await rclone.progress({ logFile: log, outputFiles: [], flags: [{ name: "--log-level", value: "NOTICE" }] });
  assert.equal(p.found, false);
  assert.equal(p.errorLines, 1);
  assert.match(p.lastErrors[0], /watch\.pdf/);
  assert.match(p.note, /--log-level NOTICE hides them/);
  const dest = path.join(dir, "dest");
  fs.mkdirSync(path.join(dest, "a", "b"), { recursive: true });
  fs.writeFileSync(path.join(dest, "x.txt"), "12345");
  fs.writeFileSync(path.join(dest, "a", "b", "y.txt"), "123");
  const l = rclone.landed("dest", { cwd: dir });
  assert.equal(l.files, 2);
  assert.equal(l.bytes, 8);
  assert.ok(l.newest);
  assert.equal(rclone.landed("my-remote:folder"), null);
  assert.equal(rclone.landed(path.join(dir, "nope")).files, 0);
  assert.equal(rclone.landed(dest, { maxFiles: 1 }).partial, true);
  fs.writeFileSync(path.join(dest, "z.txt.abc123.partial"), "1234567");
  const busy = rclone.landed(dest);
  assert.equal(busy.files, 2, "a .partial file is not landed yet");
  assert.equal(busy.inFlight, 1);
  fs.rmSync(dir, { recursive: true });
});
