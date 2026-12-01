import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { classify, parse, isLocalPath } from "../rclone.mjs";

const STATE = "/state/rclone/downloads";
const c = (...a) => classify(a, { stateDir: STATE, cwd: "/work" });
const refused = (...a) => assert.throws(() => c(...a), /^Error: not allowed/, a.join(" "));

test("reads", () => {
  for (const a of [
    ["lsf", "my-remote:", "--max-depth", "1"],
    ["lsf", "-R", "--dirs-only", "--max-depth", "3", "--include", ".git/", "my-remote:"],
    ["lsf", "-R", "--files-only", "--format", "ip", "my-remote:"],
    ["lsjson", "-R", "--max-age", "1d", "my-remote:"],
    ["ls", "my-remote:"], ["lsd", "my-remote:"], ["lsl", "my-remote:"],
    ["size", "--fast-list", "my-remote:"],
    ["cat", "my-remote:a.md"],
    ["check", "/local", "my-remote:", "--one-way"],
    ["check", "/local", "my-remote:", "--combined", "-"],
    ["cryptcheck", "/local", "my-crypt:"],
    ["hashsum", "md5", "my-remote:"], ["md5sum", "my-remote:"], ["sha1sum", "my-remote:"],
    ["tree", "my-remote:"], ["about", "my-remote:"], ["version"], ["listremotes"], ["listremotes", "--long"],
    ["config", "file"], ["config", "redacted"], ["config", "providers"], ["config", "paths"], ["config", "userinfo", "my-remote:"],
    ["backend", "features", "my-remote:"], ["backend", "drives", "my-remote:"], ["backend", "help", "drive"],
    ["backend", "get", "my-remote:", "chunk_size"], ["backend", "exportformats", "my-remote:"], ["backend", "query", "my-remote:", "name = 'x'"],
    ["backend", "restore-status", "s3:bucket"], ["backend", "list-multipart-uploads", "s3:bucket"],
    ["rc", "core/stats"], ["rc", "core/stats", "--url", "http://localhost:5572"], ["rc", "job/list"], ["rc", "core/transferred"],
    ["help"], ["--version"], ["obscure", "x"], ["selfupdate", "--check"], ["archive", "list", "my-remote:a.zip"],
  ]) assert.equal(c(...a), false, a.join(" "));
});

test("every change verb is a change", () => {
  for (const a of [
    ["copy", "my-remote:a", "my-remote:b"], ["copy", "/local", "my-remote:"], ["copy", "my-remote:a", "/home/me/out"],
    ["copyto", "my-remote:a", "/home/me/out.txt"], ["sync", "my-remote:", "/home/me/mirror"], ["sync", "/local", "my-remote:"],
    ["move", "my-remote:a", "my-remote:b"], ["moveto", "a", "my-remote:b"], ["bisync", "/local", "my-remote:"],
    ["delete", "my-remote:a"], ["deletefile", "my-remote:a/b"], ["purge", "my-remote:a"], ["mkdir", "my-remote:a"], ["rmdir", "my-remote:a"], ["rmdirs", "my-remote:a"],
    ["touch", "my-remote:a"], ["rcat", "my-remote:a"], ["dedupe", "my-remote:a"], ["cleanup", "my-remote:"], ["settier", "GLACIER", "my-remote:a"],
    ["link", "my-remote:a"], ["copyurl", "https://example.com/a", "my-remote:a"], ["convmv", "my-remote:", "--name-transform", "lower"],
    ["selfupdate"], ["test", "makefiles", "/tmp/x"], ["archive", "create", "/a", "my-remote:a.zip"], ["archive", "extract", "my-remote:a.zip", "/out"],
    ["config", "create", "x", "drive", "scope=drive"], ["config", "update", "x", "scope=drive"], ["config", "delete", "x"], ["config", "unset", "x", "scope"],
    ["config", "password", "x", "pass", "y"], ["config", "disconnect", "x:"], ["config", "touch"],
    ["backend", "untrash", "my-remote:", "dir"], ["backend", "shortcut", "my-remote:", "a", "b"], ["backend", "moveid", "my-remote:", "id", "dir/"],
    ["backend", "set", "my-remote:"], ["backend", "rescue", "my-remote:"], ["backend", "restore", "s3:b"], ["backend", "cleanup", "s3:b"],
    ["backend", "copyid", "my-remote:", "id123", "/home/me/out/"], ["backend", "copyid", "my-remote:", "id123", "other:dir/"],
    ["rc", "sync/copy"], ["rc", "operations/delete"], ["rc", "job/stop"], ["rc", "core/quit"], ["rc", "options/set"],
    ["somenewcommand", "x"],
  ]) assert.equal(c(...a), true, a.join(" "));
});

test("--dry-run turns a change into a read, and the last mention wins", () => {
  for (const verb of ["copy", "sync", "move", "delete", "purge", "mkdir", "touch", "dedupe", "bisync", "rmdirs", "cleanup"]) {
    assert.equal(c(verb, "my-remote:a", "my-remote:b", "--dry-run"), false, verb);
    assert.equal(c(verb, "my-remote:a", "my-remote:b", "-n"), false, verb);
    assert.equal(c(verb, "my-remote:a", "my-remote:b", "-nv"), false, verb);
    assert.equal(c(verb, "my-remote:a", "my-remote:b", "--dry-run=true"), false, verb);
    assert.equal(c(verb, "my-remote:a", "my-remote:b", "--dry-run=false"), true, verb);
    assert.equal(c(verb, "my-remote:a", "my-remote:b", "--dry-run", "--dry-run=false"), true, verb);
  }
  assert.equal(c("link", "my-remote:a", "--dry-run"), true);
  assert.equal(c("config", "create", "x", "drive", "--dry-run"), true);
  assert.equal(c("backend", "untrash", "my-remote:", "--dry-run"), true);
});

test("a download into the state folder is a read; anywhere else is a change", () => {
  assert.equal(c("copy", "my-remote:a", `${STATE}/x`), false);
  assert.equal(c("copyto", "my-remote:a/b.md", `${STATE}/b.md`), false);
  assert.equal(c("sync", "my-remote:", STATE), false);
  assert.equal(c("copy", "my-remote:a", "my-remote:a", "--transfers", "8", `${STATE}/x`), true, "three positionals");
  assert.equal(c("copy", "my-remote:a", `${STATE}/x`, "--backup-dir", "my-remote:old"), true);
  assert.equal(c("copy", "my-remote:a", `${STATE}/x`, "--backup-dir=/home/me/old"), true);
  assert.equal(c("copy", "my-remote:a", `${STATE}/../elsewhere`), true, "dot-dot escapes");
  assert.equal(c("copy", "my-remote:a", `${STATE}-other/x`), true, "a sibling with the same prefix");
  assert.equal(c("copy", "my-remote:a", "my-remote:b"), true);
  assert.equal(c("copy", `${STATE}/x`, "my-remote:b"), true, "an upload from the state folder");
  assert.equal(c("move", "my-remote:a", `${STATE}/x`), true, "move deletes the source");
  assert.equal(c("copy", "my-remote:a", `:local:${STATE}/x`), true, "a connection string is not trusted");
  assert.equal(c("backend", "copyid", "my-remote:", "id123", `${STATE}/`), false);
  assert.equal(c("backend", "copyid", "my-remote:", "id123", "/home/me/"), true);
  assert.equal(c("copyurl", "https://example.com/a", `${STATE}/a`), false);
});

test("flags that write a local file need the state folder or stdout", () => {
  assert.equal(c("check", "a", "b", "--combined", `${STATE}/c.txt`), false);
  assert.equal(c("check", "a", "b", "--combined", "/home/me/c.txt"), true);
  assert.equal(c("check", "a", "b", "--missing-on-dst", "/home/me/c.txt"), true);
  assert.equal(c("lsf", "my-remote:", "--log-file", "/home/me/x.log"), true);
  assert.equal(c("lsf", "my-remote:", "--log-file", `${STATE}/x.log`), false);
  assert.equal(c("hashsum", "md5", "my-remote:", "--output-file", "/home/me/sums"), true);
});

test("credential-printing commands and flags are refused", () => {
  refused("config", "show");
  refused("config", "show", "my-remote");
  refused("config", "dump");
  refused("config", "string", "my-remote");
  refused("reveal", "abc");
  refused("rc", "config/dump");
  refused("rc", "config/get");
  refused("lsf", "my-remote:", "-vv");
  refused("lsf", "my-remote:", "--dump", "headers");
  refused("lsf", "my-remote:", "--dump=auth");
  refused("lsf", "my-remote:", "--log-level", "DEBUG");
  refused("lsf", "my-remote:", "--log-level=debug");
  refused("lsf", "my-remote:", "-vvv");
  refused("lsf", "my-remote:", "--password-command", "cat /x");
  refused("lsf", "my-remote:", "--sftp-ssh", "ssh -o x");
  refused("lsf", ":sftp,host=a,ssh=evil:");
});

test("what never ends or waits for a person is refused", () => {
  for (const cmd of ["mount", "mount2", "cmount", "nfsmount", "serve", "rcd", "gui", "ncdu", "gitannex"]) refused(cmd, "my-remote:", "/mnt/x");
  refused("authorize", "drive");
  refused("config");
  refused("config", "edit");
  refused("config", "encryption", "set");
  refused("config", "reconnect", "my-remote:");
  refused("sync", "a", "b", "--daemon");
  refused("lsf", "my-remote:", "--daemon");
  refused("delete", "my-remote:a", "-i");
  refused("delete", "my-remote:a", "--interactive");
  refused("sync", "a", "b", "-ni");
  refused("lsf", "my-remote:", "--rc-web-gui");
  refused("lsf", "my-remote:", "--rc-serve");
  refused();
  refused("--transfers", "4");
});

test("parse: commands, positionals and flags", () => {
  const p = parse(["--config", "/x.conf", "copy", "a", "b", "--transfers", "8", "--include=*.md", "-n"]);
  assert.equal(p.cmd, "copy");
  assert.deepEqual(p.pos, ["a", "b"]);
  assert.equal(p.flags.find((f) => f.name === "--transfers").value, "8");
  assert.equal(p.flags.find((f) => f.name === "--include").value, "*.md");
  assert.deepEqual(parse(["cat", "--", "-odd:file"]).pos, ["-odd:file"]);
  assert.deepEqual(parse(["check", "a", "b", "--combined", "-"]).pos, ["a", "b"]);
});

test("isLocalPath", () => {
  for (const p of ["/a/b", "./a", "a", "dir/a:b", "~/x", "../y"]) assert.equal(isLocalPath(p), true, p);
  for (const p of ["my-remote:", "my-remote:dir", ":local:/x", ":s3,provider=AWS:bucket", "-", ""]) assert.equal(isLocalPath(p), false, p);
});

test("a relative destination resolves against the working folder", () => {
  assert.equal(classify(["copy", "r:a", "out"], { stateDir: "/work/out", cwd: "/work" }), false);
  assert.equal(classify(["copy", "r:a", "out"], { stateDir: "/work/elsewhere", cwd: "/work" }), true);
  assert.equal(path.resolve("/work", "out"), "/work/out");
});
