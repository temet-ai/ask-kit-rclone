// Against the real rclone binary and a throwaway config with one `local` remote in a temporary folder: the write paths, with and
// without act, and a timeout. Skipped when rclone is not installed. Nothing here touches a real remote.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { makeRclone } from "../rclone.mjs";

let have = true;
try {
  execFileSync("rclone", ["version"], { stdio: "ignore" });
} catch {
  have = false;
}
const opts = { skip: have ? false : "rclone is not installed" };

function sandbox({ act }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rclone-kit-local-"));
  const conf = path.join(dir, "rclone.conf");
  fs.writeFileSync(conf, "[scratch]\ntype = local\n");
  const root = path.join(dir, "tree");
  fs.mkdirSync(path.join(root, "sub"), { recursive: true });
  fs.writeFileSync(path.join(root, "a.txt"), "hello\n");
  fs.writeFileSync(path.join(root, "sub", "b.txt"), "world\n");
  const state = path.join(dir, "state", "downloads");
  const pushed = [];
  const rclone = makeRclone({ config: conf, act, stateDir: state, cwd: dir, push: (e) => pushed.push(e), listProcesses: async () => [] });
  return { dir, root, rclone, state, pushed, done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test("reads work against a real rclone", opts, async () => {
  const s = sandbox({ act: false });
  try {
    assert.deepEqual((await s.rclone.remotes()).map((r) => [r.name, r.type]), [["scratch", "local"]]);
    assert.equal(await s.rclone.pick(), "scratch:");
    const ls = await s.rclone.lsjson(`scratch:${s.root}`, ["-R", "--fast-list", "--files-only"]);
    assert.deepEqual(ls.items.map((x) => x.Path).sort(), ["a.txt", "sub/b.txt"]);
    const { count, bytes, sizeless } = await s.rclone.size(`scratch:${s.root}`, ["--fast-list"]);
    assert.deepEqual({ count, bytes, sizeless }, { count: 2, bytes: 12, sizeless: 0 }, "rclone 1.76 adds an fs field");
    assert.equal((await s.rclone.read(`scratch:${s.root}/a.txt`)).text, "hello\n");
    const dl = await s.rclone.download(`scratch:${s.root}/sub/b.txt`);
    assert.equal(fs.readFileSync(dl.path, "utf8"), "world\n");
    const c = await s.rclone.run("check", `scratch:${s.root}`, s.root, "--combined", "-");
    assert.match(c.out, /^= a\.txt$/m);
    assert.ok(!s.pushed.some((e) => /token|secret/i.test(e.detail)));
  } finally {
    s.done();
  }
});

test("without act every write is refused and nothing changes", opts, async () => {
  const s = sandbox({ act: false });
  try {
    const out = path.join(s.dir, "out");
    for (const a of [["copy", `scratch:${s.root}`, `scratch:${out}`], ["sync", `scratch:${s.root}`, out], ["mkdir", `scratch:${out}`], ["touch", `scratch:${s.root}/new.txt`], ["delete", `scratch:${s.root}`], ["move", `scratch:${s.root}/a.txt`, `scratch:${out}`], ["purge", `scratch:${s.root}`], ["rcat", `scratch:${s.root}/r.txt`]]) {
      await assert.rejects(() => s.rclone.run(...a), /not in this ask/, a.join(" "));
    }
    assert.equal(fs.existsSync(out), false);
    assert.equal(fs.existsSync(path.join(s.root, "new.txt")), false);
    assert.equal(fs.readFileSync(path.join(s.root, "a.txt"), "utf8"), "hello\n");
    // a dry run is a read and changes nothing
    const dry = await s.rclone.run("sync", `scratch:${s.root}`, `scratch:${out}`, "--dry-run");
    assert.equal(dry.code, 0);
    assert.equal(fs.existsSync(out), false);
  } finally {
    s.done();
  }
});

test("with act the writes happen", opts, async () => {
  const s = sandbox({ act: true });
  try {
    const out = path.join(s.dir, "out");
    assert.equal((await s.rclone.run("mkdir", `scratch:${out}`)).code, 0);
    assert.equal((await s.rclone.run("copy", `scratch:${s.root}`, `scratch:${out}`)).code, 0);
    assert.equal(fs.readFileSync(path.join(out, "sub", "b.txt"), "utf8"), "world\n");
    assert.equal((await s.rclone.run("touch", `scratch:${out}/new.txt`)).code, 0);
    assert.ok(fs.existsSync(path.join(out, "new.txt")));
    assert.equal((await s.rclone.put(`scratch:${out}/r.txt`, "from stdin")).code, 0);
    assert.equal(fs.readFileSync(path.join(out, "r.txt"), "utf8"), "from stdin");
    assert.equal((await s.rclone.run("moveto", `scratch:${out}/r.txt`, `scratch:${out}/moved.txt`)).code, 0);
    assert.ok(fs.existsSync(path.join(out, "moved.txt")) && !fs.existsSync(path.join(out, "r.txt")));
    // sync makes the destination match: new.txt and moved.txt go
    assert.equal((await s.rclone.run("sync", `scratch:${s.root}`, `scratch:${out}`)).code, 0);
    assert.deepEqual(fs.readdirSync(out).sort(), ["a.txt", "sub"]);
    assert.equal((await s.rclone.run("deletefile", `scratch:${out}/a.txt`)).code, 0);
    assert.equal((await s.rclone.run("purge", `scratch:${out}`)).code, 0);
    assert.equal(fs.existsSync(out), false);
    assert.equal((await s.rclone.run("config", "create", "extra", "local")).code, 0);
    assert.match(fs.readFileSync(path.join(s.dir, "rclone.conf"), "utf8"), /\[extra\]/);
    assert.equal((await s.rclone.run("config", "delete", "extra")).code, 0);
  } finally {
    s.done();
  }
});

test("a call that outlives its timeout is stopped and says so", opts, async () => {
  const s = sandbox({ act: false });
  try {
    const big = path.join(s.dir, "big");
    fs.mkdirSync(big);
    for (let i = 0; i < 200; i++) fs.writeFileSync(path.join(big, `f${i}`), "x");
    const r = await s.rclone.go({ timeoutMs: 1 }, "lsjson", "-R", `scratch:${s.dir}`);
    assert.equal(r.timedOut, true);
    assert.match(r.note, /stopped after/);
    const cut = await s.rclone.go({ maxBytes: 200 }, "lsjson", "-R", `scratch:${s.dir}`);
    assert.equal(cut.truncated, true);
    assert.ok(cut.out.length <= 200);
  } finally {
    s.done();
  }
});

test("a missing config or folder is a plain error", opts, async () => {
  const s = sandbox({ act: false });
  try {
    await assert.rejects(() => s.rclone.lsjson(`scratch:${s.dir}/nope`), /not found|directory/i);
  } finally {
    s.done();
  }
});
