// A client for any storage rclone reaches (Google Drive, S3, SFTP, Dropbox, local, ...) through the `rclone` command:
// list, find, read, compare, measure, copy, sync, move, delete, and the config. It reads and, when the caller asked for
// a change, acts: whatever rclone can do with the user's remotes.
//
// Three checks. A call that changes anything (a remote, a local folder outside this kit's own state folder, the rclone
// config) needs `act` (the caller asked for a change); answers go to a cloud model, so output never carries a credential
// (config dumps that print tokens are refused, token shapes and secret-looking config lines are masked); and what never
// ends or waits for a person (mount, serve, rcd, a browser sign-in, interactive prompts, --daemon) is refused. Every
// command has a timeout and a cap on its output, and says when it stopped early.
import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { normRemote, joinPath, parseStats, parseLsjson, etimeSeconds } from "./lib/util.mjs";

const deny = (why) => {
  throw new Error(`not allowed: ${why}`);
};
const notInThisAsk = (what) => {
  throw new Error(`not in this ask: ${what} changes things, and the caller did not ask for a change (act: true), so nothing was done. Answer what you can, and say that this needs \`ask\` with act: true. Do not look for another way to do it.`);
};

// ---- reading an rclone command line ----

// Flags that take their value as the next argument (the rest are switches, or written --flag=value).
const VALUE_FLAGS = new Set([
  "--config", "--log-file", "--log-level", "--transfers", "--checkers", "--max-depth", "--include", "--exclude", "--filter",
  "--include-from", "--exclude-from", "--filter-from", "--files-from", "--files-from-raw", "--max-age", "--min-age", "--max-size",
  "--min-size", "--timeout", "--contimeout", "--stats", "--bwlimit", "--tpslimit", "--retries", "--low-level-retries", "--backup-dir",
  "--suffix", "--count", "--offset", "--head", "--tail", "--max-transfer", "--max-duration", "--max-delete", "--max-backlog",
  "--order-by", "--format", "-o", "--option", "--separator", "--hash", "--combined", "--missing-on-src", "--missing-on-dst", "--match",
  "--differ", "--error", "--output-file", "--url", "--user", "--pass", "--json", "-a", "--arg", "--opt", "--files", "--drive-export-formats",
  "--drive-impersonate", "--drive-scope", "--drive-root-folder-id", "--drive-team-drive", "--password-command", "--user-agent", "--header",
  "--header-download", "--header-upload", "--compare-dest", "--copy-dest", "--dump", "--rc-addr", "--rc-user", "--rc-pass", "--multi-thread-streams",
  "--multi-thread-cutoff", "--buffer-size", "--stats-log-level", "--metadata-set", "--exclude-if-present", "--time-format", "--bind", "--disable",
  "--fs-cache-expire-duration", "--cache-dir", "--temp-dir", "--delete-excludes-from", "--max-stats-groups", "--stats-file-name-length",
  "--resync-mode", "--conflict-resolve", "--conflict-loser", "--conflict-suffix", "--workdir", "--sftp-ssh", "--cutoff-mode", "--tpslimit-burst",
  "--ca-cert", "--client-cert", "--client-key", "--use-server-modtime-hash", "--human-readable-hash",
]);

/** Split an argument list into the command, its positional arguments and its flags (in order). */
export function parse(argv) {
  const a = argv.map(String);
  const flags = [];
  const pos = [];
  let cmd = null;
  let end = false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    if (!end && x === "--") {
      end = true;
      continue;
    }
    if (!end && x.length > 1 && x.startsWith("-")) {
      const eq = x.startsWith("--") ? x.indexOf("=") : -1;
      const name = eq > 0 ? x.slice(0, eq) : x;
      let value = eq > 0 ? x.slice(eq + 1) : undefined;
      if (value === undefined && VALUE_FLAGS.has(name)) value = a[++i];
      flags.push({ name, value });
      continue;
    }
    if (cmd === null) cmd = x;
    else pos.push(x);
  }
  return { cmd, pos, flags };
}

/** Is the switch on? The last mention wins, so `--dry-run=false` after `--dry-run` turns it off. Short flags may be bundled (-nv). */
function switchOn(flags, long, short) {
  let on = false;
  for (const f of flags) {
    if (f.name === long) on = !/^(false|0|no|off)$/i.test(f.value ?? "true");
    else if (short && /^-[A-Za-z]+$/.test(f.name) && f.name.slice(1).includes(short)) on = true;
  }
  return on;
}

/** True when the path is on this machine's disk: no `remote:` prefix and no connection string. */
export function isLocalPath(p) {
  const s = String(p ?? "");
  if (!s || s === "-") return false;
  if (s.startsWith(":")) return false; // a connection string such as :local:/dir
  const colon = s.indexOf(":");
  if (colon < 0) return true;
  const slash = s.indexOf("/");
  return slash >= 0 && slash < colon; // "dir/a:b" is a path; "name:dir" is a remote
}

const within = (p, dir, cwd) => {
  if (!dir) return false;
  const full = path.resolve(cwd || process.cwd(), String(p).replace(/^~(?=$|\/)/, os.homedir()));
  const root = path.resolve(dir);
  return full === root || full.startsWith(root + path.sep);
};

// ---- what is a read, what a change, what is never allowed ----

const NEVER_END = {
  mount: "it mounts a remote and runs until it is unmounted",
  mount2: "it mounts a remote and runs until it is unmounted",
  cmount: "it mounts a remote and runs until it is unmounted",
  nfsmount: "it mounts a remote and runs until it is unmounted",
  serve: "it serves a remote until it is stopped",
  rcd: "it runs a server until it is stopped",
  gui: "it opens a web server and a browser",
  ncdu: "it is an interactive screen",
  gitannex: "it speaks a protocol over stdin and never ends",
};

// Commands that only read (or write nowhere that matters).
const READ_CMDS = new Set([
  "ls", "lsd", "lsl", "lsf", "lsjson", "size", "cat", "check", "cryptcheck", "cryptdecode", "checksum", "hashsum", "md5sum", "sha1sum",
  "tree", "about", "version", "listremotes", "help", "completion", "obscure",
]);
// Commands that change something, and honour --dry-run.
const DRY_CMDS = new Set(["copy", "copyto", "sync", "move", "moveto", "delete", "deletefile", "purge", "mkdir", "rmdir", "rmdirs", "touch", "dedupe", "cleanup", "settier", "rcat", "copyurl", "bisync", "convmv"]);
// Every other command (link, selfupdate, test, gendocs, archive create or extract, unknown ones) changes things.

const READ_CONFIG = new Set(["file", "redacted", "providers", "paths", "userinfo"]);
const READ_BACKEND = new Set(["features", "help", "drives", "get", "exportformats", "importformats", "query", "restore-status", "list-multipart-uploads", "noop"]);
const READ_RC = new Set([
  "core/stats", "core/transferred", "core/version", "core/pid", "core/memstats", "core/group-list", "core/bwlimit", "job/list", "job/status",
  "rc/noop", "rc/list", "options/get", "options/blocks", "config/listremotes", "config/providers", "vfs/list", "vfs/stats", "vfs/queue",
  "operations/about", "operations/list", "operations/size", "operations/stat", "operations/fsinfo", "operations/hashsum", "operations/check",
]);
const TRANSFER_CMDS = new Set(["copy", "copyto", "sync", "move", "moveto", "bisync"]);
// Flags that write a local file: allowed only to stdout (-) or the kit's state folder.
const WRITES_FILE = ["--log-file", "--combined", "--missing-on-src", "--missing-on-dst", "--match", "--differ", "--error", "--output-file"];

/**
 * Does `rclone <args>` change anything? Returns true or false, and throws for what is never allowed.
 * stateDir: the kit's own folder, where a download is only a read. cwd: for relative local paths.
 */
export function classify(argv, { stateDir = null, cwd = process.cwd() } = {}) {
  const { cmd, pos, flags } = parse(argv);
  if (!cmd) {
    if (flags.some((f) => ["--version", "-h", "--help"].includes(f.name))) return false;
    deny("no rclone command");
  }

  // Flags that are never allowed, whatever the command.
  for (const f of flags) {
    const n = f.name;
    if (n === "--daemon" || n === "--rc-web-gui" || n.startsWith("--rc-web-gui-") || n === "--rc-serve") deny(`${n} starts something that runs until it is stopped`);
    if (n === "-i" || n === "--interactive" || (/^-[A-Za-z]+$/.test(n) && n.slice(1).includes("i"))) deny("--interactive waits for a person to answer");
    if (n === "--dump" || (/^-[A-Za-z]+$/.test(n) && /^-v{2,}$/.test(n)) || (n === "--verbose" && /^\d$/.test(f.value ?? "") && Number(f.value) >= 2) || (n === "--log-level" && /^debug$/i.test(f.value ?? "")))
      deny("debug output (-vv, --dump, --log-level DEBUG) prints request headers, including credentials");
    if (n === "--password-command") deny("--password-command runs a program");
    if (n === "--sftp-ssh" || n.startsWith("--sftp-ssh=")) deny("--sftp-ssh runs a program");
    if (n === "--ask-password" && !/^(false|0|no)$/i.test(f.value ?? "true")) deny("--ask-password prompts for a password");
  }
  for (const x of argv.map(String)) if (/(^|[,:])(ssh|password_command)=/i.test(x)) deny("a connection string that runs a program is not allowed");

  if (NEVER_END[cmd]) deny(`rclone ${cmd}: ${NEVER_END[cmd]}`);
  if (cmd === "authorize") deny("rclone authorize is a browser sign-in; the person must run it themselves (`rclone authorize <backend>`) and give the result to `rclone config create`");
  if (cmd === "reveal") deny("rclone reveal prints a password");

  const dry = switchOn(flags, "--dry-run", "n");
  let changing;

  if (cmd === "config") {
    const sub = pos[0];
    if (!sub) deny("`rclone config` alone is interactive");
    if (sub === "show" || sub === "dump") deny(`rclone config ${sub} prints the login's tokens and secrets; use \`rclone config redacted\` or rclone.remotes()`);
    if (sub === "string") deny("rclone config string prints a remote's connection string with its tokens");
    if (sub === "edit" || sub === "encryption") deny(`rclone config ${sub} is interactive`);
    if (sub === "reconnect") deny("rclone config reconnect is a browser sign-in; the person must run it themselves");
    changing = !READ_CONFIG.has(sub);
  } else if (cmd === "backend") {
    const sub = pos[0];
    if (!sub) deny("rclone backend needs a command (try `rclone backend help <backend>`)");
    if (sub === "copyid") changing = !(pos.length === 4 && isLocalPath(pos[3]) && within(pos[3], stateDir, cwd));
    else changing = !READ_BACKEND.has(sub);
  } else if (cmd === "rc") {
    const sub = pos[0];
    if (!sub) deny("rclone rc needs a command, such as core/stats");
    if (sub === "config/dump" || sub === "config/get") deny(`${sub} prints a remote's tokens`);
    changing = !READ_RC.has(sub);
  } else if (cmd === "selfupdate") {
    changing = !flags.some((f) => f.name === "--check");
  } else if (cmd === "archive" && pos[0] === "list") {
    changing = false;
  } else if (READ_CMDS.has(cmd)) {
    changing = false;
  } else if (DRY_CMDS.has(cmd)) {
    if (dry) changing = false;
    else if ((cmd === "copy" || cmd === "copyto" || cmd === "sync") && pos.length === 2 && isLocalPath(pos[1]) && within(pos[1], stateDir, cwd) && !flags.some((f) => ["--backup-dir", "--suffix"].includes(f.name))) changing = false;
    else if (cmd === "copyurl" && pos.length === 2 && isLocalPath(pos[1]) && within(pos[1], stateDir, cwd)) changing = false;
    else changing = true;
  } else {
    changing = true; // link, selfupdate, test, gendocs, archive create, any command not known here
  }

  // A flag that writes a local file outside the state folder is a change, whatever the command.
  for (const f of flags) {
    if (WRITES_FILE.includes(f.name) && f.value && f.value !== "-" && !within(f.value, stateDir, cwd)) changing = true;
  }
  return changing;
}

// ---- masking: what reaches the model never carries a credential ----

const SECRET_KEY = /(^|[_.-])(token|secret|password|passwd|pass\d*|salt\d*|credentials?|private[_-]?key|key[_-]?pem|api[_-]?key|access[_-]?key([_-]?id)?|secret[_-]?access[_-]?key|session[_-]?token|sas[_-]?url|account[_-]?key|application[_-]?key|client[_-]?secret|auth[_-]?token|refresh[_-]?token|cookie|authorization|key)(\d*)($|[_.-])/i;
export const isSecretKey = (k) => (SECRET_KEY.test(String(k)) && !/(^|[_.-])(file|path|dir)$/i.test(String(k))) || /^account$/i.test(String(k));

const MASKS = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, "-----BEGIN PRIVATE KEY----- *** -----"],
  [/\bya29\.[\w-]{12,}/g, "ya29.***"],
  [/\b1\/\/[\w-]{20,}/g, "1//***"],
  [/\b(AKIA|ASIA|AGPA|AIDA|AROA)[0-9A-Z]{12,}\b/g, "$1***"],
  [/\bAIza[\w-]{30,}/g, "AIza***"],
  [/\b(?:ghp|gho|ghs|ghu|github_pat)_[A-Za-z0-9_]{16,}/g, "gh***"],
  [/\bxox[abprs]-[\w-]{10,}/g, "xox***"],
  [/\bsl\.[A-Za-z0-9_-]{30,}/g, "sl.***"], // Dropbox access tokens
  [/\beyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]{8,}/g, "eyJ***"],
  [/((?:Authorization|Proxy-Authorization|Cookie|X-Auth-Token|X-Amz-Security-Token)\s*[:=]\s*)(?:(?:Bearer|Basic|Token)\s+)?[^\s"',;]+/gi, "$1***"],
  [/([?&;](?:sig|signature|X-Amz-Signature|X-Amz-Credential|X-Amz-Security-Token|access_token|token)=)[^&\s"']+/gi, "$1***"],
  [/(\b[a-z][a-z0-9+.-]*:\/\/)[^\s/@:'"]+(?::[^\s/@'"]*)?@/gi, "$1***@"],
];

const envSecrets = () =>
  Object.entries(process.env)
    .filter(([k, v]) => v && v.length >= 8 && (/^RCLONE_CONFIG_PASS$|^RCLONE_CONFIG_.*_(PASS|PASSWORD|TOKEN|SECRET|SECRET_ACCESS_KEY|ACCESS_KEY_ID|KEY|CLIENT_SECRET|SERVICE_ACCOUNT_CREDENTIALS)$|^AWS_(SECRET_ACCESS_KEY|SESSION_TOKEN)$/.test(k)))
    .map(([, v]) => v);

export function mask(s) {
  let t = String(s ?? "");
  for (const v of envSecrets()) t = t.split(v).join("***");
  // INI lines of a config:  token = {...}   pass = ...
  t = t.replace(/^(\s*([A-Za-z0-9_.-]+)\s*=\s*)(.*)$/gm, (m, lead, key) => (isSecretKey(key) ? `${lead}***` : m));
  // JSON members and key=value pairs with a secret-looking name.
  t = t.replace(/("([A-Za-z0-9_.-]+)"\s*:\s*)("(?:[^"\\]|\\.)*"|\{[^{}]*\})/g, (m, lead, key, val) => (isSecretKey(key) && val !== '""' ? `${lead}"***"` : m));
  t = t.replace(/\b([A-Za-z0-9_.-]*(?:token|secret|password|passwd|credentials?|api_?key|private_?key|access_?key)[A-Za-z0-9_.-]*)(\s*[=:]\s*)(?!\*\*\*)("[^"]*"|'[^']*'|[^\s"',]+)/gi, "$1$2***");
  for (const [re, to] of MASKS) t = t.replace(re, to);
  return t;
}

/** An argument list with the values of secret-looking flags and key=value pairs hidden, for logs and the activity record. */
export function maskArgs(args) {
  const a = args.map(String);
  const out = [];
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    if (/^--[\w-]*(pass|token|secret|key|password)[\w-]*$/i.test(x) && !x.includes("=") && i + 1 < a.length) {
      out.push(x, "***");
      i++;
    } else if (/^[\w.-]+=/.test(x) && isSecretKey(x.slice(0, x.indexOf("=")))) out.push(`${x.slice(0, x.indexOf("="))}=***`);
    else if (/^--[\w-]+=/.test(x) && isSecretKey(x.slice(2, x.indexOf("=")))) out.push(`${x.slice(0, x.indexOf("="))}=***`);
    else out.push(mask(x));
  }
  return out;
}

const SENSITIVE_VALUE = /^\s*[{[]|^[A-Za-z0-9+/=_-]{60,}$/;
/** A config section with its secrets dropped: {fields (safe values), hidden: [names of fields kept back]}. */
export function safeFields(section) {
  const fields = {};
  const hidden = [];
  for (const [k, v] of Object.entries(section ?? {})) {
    if (k === "type") continue;
    const val = String(v ?? "");
    if (isSecretKey(k) || SENSITIVE_VALUE.test(val) || val.length > 200) hidden.push(k);
    else fields[k] = mask(val);
  }
  return { fields, hidden };
}

// ---- the program ----

function cleanEnv(config) {
  const env = { ...process.env, RCLONE_ASK_PASSWORD: "false", NO_COLOR: "1", RCLONE_NO_CHECK_UPDATE: "true", BROWSER: "true" };
  for (const k of ["RCLONE_LOG_LEVEL", "RCLONE_VERBOSE", "RCLONE_DUMP", "RCLONE_DAEMON", "RCLONE_INTERACTIVE", "RCLONE_PASSWORD_COMMAND", "RCLONE_SFTP_SSH"]) delete env[k];
  if (config) env.RCLONE_CONFIG = config;
  return env;
}

/** Run rclone with a timeout and a cap on the output. Never throws: the result says how it ended. */
function exec(args, { cwd, config, timeoutMs = 120_000, maxBytes = 16 << 20, stdin } = {}) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn("rclone", args, { cwd, env: cleanEnv(config), stdio: [stdin != null ? "pipe" : "ignore", "pipe", "pipe"] });
    } catch (e) {
      resolve({ code: 127, out: "", err: String(e.message) });
      return;
    }
    const out = [];
    const err = [];
    let size = 0;
    let truncated = false;
    let timedOut = false;
    const stop = () => {
      child.kill("SIGTERM");
      setTimeout(() => child.kill("SIGKILL"), 5000).unref();
    };
    const timer = setTimeout(() => {
      timedOut = true;
      stop();
    }, timeoutMs);
    child.stdout.on("data", (d) => {
      if (truncated) return;
      size += d.length;
      if (size > maxBytes) {
        out.push(d.subarray(0, Math.max(0, d.length - (size - maxBytes))));
        truncated = true;
        stop();
      } else out.push(d);
    });
    child.stderr.on("data", (d) => {
      if (Buffer.concat(err).length < 256 * 1024) err.push(d);
    });
    if (stdin != null) child.stdin.end(stdin);
    child.on("error", (e) => {
      clearTimeout(timer);
      resolve(e.code === "ENOENT" ? { code: 127, out: "", err: "rclone is not installed: https://rclone.org/install/" } : { code: 1, out: "", err: String(e.message) });
    });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      resolve({ code: code ?? (signal ? 143 : 1), out: Buffer.concat(out).toString("utf8"), err: Buffer.concat(err).toString("utf8"), ...(timedOut ? { timedOut: true } : {}), ...(truncated ? { truncated: true } : {}) });
    });
  });
}

const stateRoot = () => process.env.ASK_KIT_STATE || path.join(process.env.XDG_STATE_HOME || path.join(os.homedir(), ".local/state"), "ask-kit");

// The kit's module source: make(ctx) returns the `rclone` global.
export function make({ settings, push, config, cwd, act }) {
  return makeRclone({ config: settings?.RCLONE_CONFIG || null, remote: settings?.RCLONE_REMOTE || null, cwd: cwd || process.cwd(), push, act: !!act });
}

export function makeRclone({ config = null, remote = null, cwd, push = () => {}, act = false, executor = exec, stateDir = path.join(stateRoot(), "kits", "rclone", "default", "downloads"), listProcesses = null } = {}) {
  const configFile = config ? String(config).replace(/^~(?=$|\/)/, os.homedir()) : null;
  let defaultRemote = remote && !/[\n\r]/.test(remote) && remote.trim() ? normRemote(remote.trim()) : null;
  let remoteLooked = !!defaultRemote;

  /** Build the exact argument list for a call, or throw. Exported through `plan` so a test can see it without running rclone. */
  const plan = (args) => {
    const a = args.map(String);
    const changing = classify(a, { stateDir, cwd });
    if (changing && !act) notInThisAsk(`rclone ${maskArgs(a).slice(0, 6).join(" ").slice(0, 100)}`);
    const { cmd, pos, flags } = parse(a);
    const b = [...a];
    if (cmd === "cat" && !flags.some((f) => f.name === "--count")) b.push("--count", String(1 << 20));
    if (cmd === "config" && (pos[0] === "create" || pos[0] === "update") && !flags.some((f) => f.name === "--non-interactive")) b.push("--non-interactive");
    return { args: b, changing, cmd };
  };

  const runningProcesses = async () => (listProcesses ? listProcesses() : processes());

  const go = async (opts, ...args) => {
    const { args: a, changing, cmd } = plan(args);
    const { pos, flags } = parse(a);
    if (changing && TRANSFER_CMDS.has(cmd) && !switchOn(flags, "--dry-run", "n") && pos[1]) {
      const busy = (await runningProcesses()).find((p) => p.dest === pos[1] && TRANSFER_CMDS.has(p.command));
      if (busy) throw new Error(`another rclone ${busy.command} to ${pos[1]} is already running (pid ${busy.pid}, ${busy.elapsed}); a second transfer must not start while one runs. Read its progress with processes() instead.`);
    }
    const started = Date.now();
    const timeoutMs = opts.timeoutMs ?? (changing ? 600_000 : 120_000);
    const r = await executor(a, { cwd, config: configFile, timeoutMs, maxBytes: opts.maxBytes ?? 16 << 20, stdin: opts.stdin });
    const err = mask(r.err)
      .split("\n")
      .filter((l) => !/\bNOTICE\b.*client_id/i.test(l))
      .join("\n")
      .trim()
      .slice(0, 4000);
    const res = { code: r.code, out: mask(r.out), err, ...(r.timedOut ? { timedOut: true, note: `stopped after ${Math.round(timeoutMs / 1000)}s; the result is incomplete (rclone can be run again and carries on where it left off)` } : {}), ...(r.truncated ? { truncated: true } : {}) };
    push({ kind: "rclone", detail: `rclone ${maskArgs(a).join(" ")}`.slice(0, 200), ms: Date.now() - started, code: res.code, size: res.out.length });
    return res;
  };
  const run = (...args) => go({}, ...args);

  /** A call whose output is JSON (lsjson, size --json, backend drives, about --json, rc ...). Throws rclone's error on failure. */
  const json = async (...args) => {
    const r = await go({}, ...args);
    if (r.code !== 0 && !r.out.trim()) throw new Error(`rclone ${args.slice(0, 3).join(" ")}: ${(r.err || "failed").split("\n").slice(-3).join(" ").slice(0, 500)}`);
    const t = r.out.trim();
    if (!t) return null;
    try {
      return JSON.parse(t);
    } catch {
      throw new Error(`rclone ${args.slice(0, 3).join(" ")}: the output was not JSON${r.truncated ? " (cut off at the output cap)" : ""}: ${t.slice(0, 200)}`);
    }
  };

  // ---- the config, read without its secrets ----

  // The one place that asks rclone for the whole config (`config dump`, which holds tokens). It goes through the executor
  // directly, is parsed in this process and only `safeFields` of it ever leave: never returned, never logged.
  const readConfig = async () => {
    const r = await executor(["config", "dump"], { cwd, config: configFile, timeoutMs: 30_000, maxBytes: 4 << 20 });
    if (r.code !== 0) throw new Error(`rclone config dump failed: ${mask(r.err).split("\n").filter((l) => !/client_id/i.test(l)).slice(-2).join(" ").slice(0, 300)}`);
    const t = r.out.trim();
    return t ? JSON.parse(t) : {};
  };

  const READONLY_SCOPES = new Set(["drive.readonly", "drive.metadata.readonly", "drive.photos.readonly"]);
  const WRAPPERS = new Set(["alias", "crypt", "chunker", "hasher", "compress"]);
  const accessOf = (name, cfg, depth = 0) => {
    const sec = cfg[name];
    if (!sec) return "unknown";
    if (sec.type === "drive") {
      const scope = String(sec.scope ?? "drive").split(",")[0].trim();
      if (READONLY_SCOPES.has(scope)) return "read-only";
      return /^drive(\.file|\.appfolder|\.scripts)?$/.test(scope) ? "read-write" : "unknown";
    }
    if (WRAPPERS.has(sec.type) && depth < 4) {
      const inner = String(sec.remote ?? "").split(":")[0];
      return cfg[inner] ? accessOf(inner, cfg, depth + 1) : "unknown";
    }
    return "unknown (the account's own permissions decide)";
  };
  const targetOf = (sec, fields) => {
    switch (sec.type) {
      case "drive": return fields.team_drive ? `shared drive ${fields.team_drive}` : fields.root_folder_id ? `folder ${fields.root_folder_id}` : fields.shared_with_me === "true" ? "files shared with me" : "My Drive";
      case "s3": return [fields.provider, fields.region, fields.endpoint].filter(Boolean).join(" ") || "an S3 service";
      case "sftp": case "ftp": return `${fields.user ? fields.user + "@" : ""}${fields.host ?? "?"}${fields.port ? ":" + fields.port : ""}`;
      case "http": case "webdav": return fields.url ?? "a web server";
      case "local": return "this machine's disk";
      case "alias": case "crypt": case "chunker": case "hasher": case "compress": return `wraps ${fields.remote ?? "another remote"}`;
      default: return fields.endpoint ?? fields.url ?? fields.host ?? fields.bucket ?? null;
    }
  };

  /** The configured remotes with no secrets: [{name, type, access, target, scope?, fields, hidden}]. `hidden` names the fields kept back. */
  const remotes = async () => {
    const cfg = await readConfig();
    return Object.entries(cfg).map(([name, sec]) => {
      const { fields, hidden } = safeFields(sec);
      return { name, type: sec.type ?? null, access: accessOf(name, cfg), target: targetOf(sec, fields), ...(fields.scope ? { scope: fields.scope } : {}), fields, hidden };
    });
  };

  /** The remote to use: the one named, else RCLONE_REMOTE, else the only configured remote. Throws when it cannot tell. */
  const pick = async (r) => {
    if (r) return normRemote(r);
    if (defaultRemote) return defaultRemote;
    if (!remoteLooked) {
      remoteLooked = true;
      const r2 = await go({}, "listremotes");
      const names = r2.out.split("\n").map((x) => x.trim()).filter(Boolean);
      if (names.length === 1) defaultRemote = names[0];
      else pickedFrom = names;
    }
    if (defaultRemote) return defaultRemote;
    throw new Error(`name a remote: no RCLONE_REMOTE is set and ${pickedFrom?.length ? "there are several: " + pickedFrom.join(" ") : "none is configured"}`);
  };
  let pickedFrom = null;

  // ---- listing, size, reading ----

  /** `rclone lsjson <target> <flags>`: {items, truncated?, timedOut?, note?}. Throws when rclone fails and returned nothing (a missing folder, a login problem). */
  const lsjson = async (target, flags = [], o = {}) => {
    const r = await go({ timeoutMs: o.timeoutMs ?? 120_000, maxBytes: o.maxBytes ?? 16 << 20 }, "lsjson", target, ...flags);
    const items = parseLsjson(r.out);
    if (r.code !== 0 && !items.length && !r.timedOut && !r.truncated) throw new Error(`rclone lsjson ${target}: ${(r.err || "failed").split("\n").filter(Boolean).slice(-2).join(" ").slice(0, 400)}`);
    return { items, ...(r.truncated ? { truncated: true, note: "output cut off at the size cap; the list is incomplete" } : {}), ...(r.timedOut ? { timedOut: true, note: r.note } : {}) };
  };

  /** `rclone size --json`: {count, bytes, sizeless?, timedOut?}. */
  const size = async (target, flags = [], o = {}) => {
    const r = await go({ timeoutMs: o.timeoutMs ?? 90_000 }, "size", "--json", target, ...flags);
    if (r.timedOut) return { timedOut: true, note: r.note };
    if (r.code !== 0) throw new Error(`rclone size ${target}: ${(r.err || "failed").split("\n").filter(Boolean).slice(-2).join(" ").slice(0, 400)}`);
    return JSON.parse(r.out.trim());
  };

  /**
   * A file's text: the first `bytes` bytes (default 20000) from `offset`. A Google Doc, Sheet, Slides or Drawing comes back
   * exported as text, CSV or SVG. Returns {text, bytes, truncated, binary?}; binary content is reported, not returned.
   */
  const read = async (target, { bytes = 20_000, offset = 0 } = {}) => {
    const cap = Math.min(Math.max(1, bytes), 1 << 20);
    const r = await go({ timeoutMs: 120_000, maxBytes: cap + 4096 }, "cat", "--count", String(cap + 1), ...(offset ? ["--offset", String(offset)] : []), "--drive-export-formats", "txt,csv,svg", target);
    if (r.code !== 0 && !r.out && !r.truncated) throw new Error(`rclone cat ${target}: ${(r.err || "failed").split("\n").filter(Boolean).slice(-2).join(" ").slice(0, 400)}`);
    const raw = r.out;
    const bad = (raw.match(/\uFFFD/g) ?? []).length;
    if (raw.includes("\0") || (raw.length > 0 && bad / raw.length > 0.02)) return { binary: true, bytes: raw.length, note: "not text; download it to the state folder with rclone.download() if its content is needed" };
    const truncated = Buffer.byteLength(raw) > cap || !!r.truncated;
    const text = Buffer.from(raw).subarray(0, cap).toString("utf8");
    return { text, bytes: Buffer.byteLength(text), truncated, ...(r.timedOut ? { timedOut: true } : {}) };
  };

  /** Copy a file or folder from a remote into this kit's state folder (a read): {path}. */
  const download = async (src, name) => {
    fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
    const dest = path.join(stateDir, String(name ?? src).replace(/^.*[:/]/, "").replace(/[^\w.-]+/g, "_") || "download");
    const r = await go({ timeoutMs: 300_000 }, "copyto", src, dest);
    if (r.code !== 0) throw new Error(`rclone copyto ${src}: ${(r.err || "failed").split("\n").filter(Boolean).slice(-2).join(" ").slice(0, 400)}`);
    return { path: dest, ...(r.timedOut ? { timedOut: true } : {}) };
  };

  /** Write text to a file on a remote (rclone rcat). Needs act. */
  const put = (dest, text) => go({ stdin: String(text ?? "") }, "rcat", dest);

  // ---- transfers in progress ----

  const progress = async (proc) => {
    const tryLog = (file) => {
      const f = path.resolve(proc.cwd || cwd || process.cwd(), file);
      try {
        const st = fs.statSync(f);
        const fd = fs.openSync(f, "r");
        const len = Math.min(st.size, 256 * 1024);
        const buf = Buffer.alloc(len);
        fs.readSync(fd, buf, 0, len, st.size - len);
        fs.closeSync(fd);
        const stats = parseStats(mask(buf.toString("utf8")));
        const ageSeconds = Math.round((Date.now() - st.mtimeMs) / 1000);
        if (stats.found) return { source: "log", file: f, ageSeconds, ...stats };
        const level = (proc.flags ?? []).find((x) => x.name === "--log-level")?.value;
        const hidden = level && /^(notice|error)$/i.test(level) && !(proc.flags ?? []).some((x) => x.name === "--stats-log-level" && /^(notice|error)$/i.test(x.value ?? ""));
        return {
          source: "log", file: f, found: false, ageSeconds, lastErrors: stats.lastErrors, errorLines: stats.errorLines,
          note: hidden ? `no stats lines in the log: --log-level ${level} hides them, because rclone logs stats at INFO (add -v or --stats-log-level NOTICE next time); see landed for what is at the destination` : "no rclone stats lines in the log yet (the process needs --stats, -v or -P)",
        };
      } catch (e) {
        return { source: "log", file: f, found: false, note: `cannot read the log: ${String(e.code ?? e.message)}` };
      }
    };
    let logOnly = null;
    for (const f of [proc.logFile, ...(proc.outputFiles ?? [])].filter(Boolean)) {
      const r = tryLog(f);
      if (r.found) return r;
      if (!logOnly && r.lastErrors) logOnly = r;
    }
    if (proc.rc && !proc.rc.auth) {
      try {
        const j = await json("rc", "core/stats", "--url", `http://${proc.rc.addr}`);
        return { source: "rc", found: true, bytes: { done: j.bytes, total: j.totalBytes, rate: j.speed, eta: j.eta }, files: { done: j.transfers, total: j.totalTransfers }, checks: { done: j.checks, total: j.totalChecks }, elapsed: j.elapsedTime, errors: j.errors, lastError: j.lastError ? mask(j.lastError).slice(0, 300) : null, transferring: (j.transferring ?? []).slice(0, 10).map((t) => ({ name: t.name, percentage: t.percentage, size: t.size, bytes: t.bytes, speed: t.speed, eta: t.eta })) };
      } catch (e) {
        return { source: "rc", found: false, note: `rc at ${proc.rc.addr} did not answer: ${String(e.message).slice(0, 200)}` };
      }
    }
    if (proc.rc?.auth && proc.rcUser && proc.rcPass) {
      try {
        const j = await json("rc", "core/stats", "--url", `http://${proc.rc.addr}`, "--user", proc.rcUser, "--pass", proc.rcPass);
        return { source: "rc", found: true, bytes: { done: j.bytes, total: j.totalBytes, rate: j.speed, eta: j.eta }, files: { done: j.transfers, total: j.totalTransfers }, elapsed: j.elapsedTime, errors: j.errors };
      } catch (e) {
        return { source: "rc", found: false, note: `rc at ${proc.rc.addr} did not answer: ${String(e.message).slice(0, 200)}` };
      }
    }
    if (logOnly) return logOnly;
    return { source: "none", found: false, note: "no progress source: the process was not started with --log-file or --rc and its output is not a file" };
  };

  /**
   * What has landed in a local destination so far: {path, files, bytes, newest, inFlight?, partial?}; inFlight counts rclone's .partial files, left out of files and bytes. Null for a remote destination.
   * Stops at `maxFiles` files or `timeMs`, and then says partial.
   */
  const landed = (dest, { cwd: base, maxFiles = 200_000, timeMs = 20_000 } = {}) => {
    if (!isLocalPath(dest)) return null;
    const root = path.resolve(base || cwd || process.cwd(), dest.replace(/^~(?=$|\/)/, os.homedir()));
    const until = Date.now() + timeMs;
    let files = 0, bytes = 0, newest = 0, inFlight = 0, partial = false;
    const stack = [root];
    try {
      fs.statSync(root);
    } catch (e) {
      return { path: root, files: 0, bytes: 0, note: `nothing there yet: ${String(e.code ?? e.message)}` };
    }
    while (stack.length) {
      if (files >= maxFiles || Date.now() > until) { partial = true; break; }
      const dir = stack.pop();
      let entries;
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
      for (const e of entries) {
        const full = path.join(dir, e.name);
        if (e.isDirectory()) stack.push(full);
        else if (e.isFile()) {
          if (e.name.endsWith(".partial")) { inFlight++; continue; }
          try {
            const st = fs.statSync(full);
            files++; bytes += st.size;
            if (st.mtimeMs > newest) newest = st.mtimeMs;
          } catch {}
        }
      }
    }
    return { path: root, files, bytes, newest: newest ? new Date(newest).toISOString() : null, ...(inFlight ? { inFlight } : {}), ...(partial ? { partial: true, note: `stopped counting at ${files} files; there are more` } : {}) };
  };

  return { plan, run, go, json, remotes, pick, lsjson, size, read, download, put, processes: () => (listProcesses ? listProcesses() : processes()), progress, landed, stateDir, act, config: configFile, get remote() { return defaultRemote; } };
}

/** The running rclone processes (Linux and macOS): [{pid, elapsed, elapsedSeconds, command, source, dest, args, cwd, flags, outputFiles}]. */
export async function processes({ ps = defaultPs } = {}) {
  const rows = await ps();
  const out = [];
  for (const row of rows) {
    const argv = row.argv;
    if (!argv.length || path.basename(argv[0]) !== "rclone") continue;
    if (row.pid === process.pid || row.ppid === process.pid) continue;
    const rest = argv.slice(1);
    const { cmd, pos, flags } = parse(rest);
    const flag = (n) => flags.find((f) => f.name === n)?.value;
    out.push({
      pid: row.pid,
      elapsed: row.etime,
      elapsedSeconds: etimeSeconds(row.etime),
      command: cmd,
      source: pos[0] ?? null,
      dest: pos[1] ?? null,
      args: maskArgs(rest),
      cwd: row.cwd ?? null,
      logFile: flag("--log-file") ?? null,
      flags: flags.filter((f) => ["--log-level", "--stats-log-level", "--stats", "--stats-one-line"].includes(f.name)),
      rc: flags.some((f) => f.name === "--rc") ? { addr: flag("--rc-addr") ?? "localhost:5572", auth: !flags.some((f) => f.name === "--rc-no-auth") && !!(flag("--rc-user") || flag("--rc-pass")) } : null,
      rcUser: flag("--rc-user"),
      rcPass: flag("--rc-pass"),
      outputFiles: row.outputFiles ?? [],
    });
  }
  return out;
}

function defaultPs() {
  return new Promise((resolve) => {
    execFile("ps", ["-eo", "pid=,ppid=,etime=,args="], { encoding: "utf8", maxBuffer: 8 << 20 }, (err, stdout) => {
      if (err) return resolve([]);
      const rows = [];
      for (const line of stdout.split("\n")) {
        const m = line.match(/^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/);
        if (!m) continue;
        const pid = Number(m[1]);
        let argv = m[4].split(/\s+/);
        if (path.basename(argv[0] ?? "") !== "rclone") continue;
        const row = { pid, ppid: Number(m[2]), etime: m[3], argv, outputFiles: [] };
        try {
          const raw = fs.readFileSync(`/proc/${pid}/cmdline`, "utf8");
          if (raw) row.argv = raw.split("\0").filter((x, i, arr) => x !== "" || i < arr.length - 1);
        } catch {}
        try {
          row.cwd = fs.readlinkSync(`/proc/${pid}/cwd`);
        } catch {}
        for (const fd of [1, 2]) {
          try {
            const target = fs.readlinkSync(`/proc/${pid}/fd/${fd}`);
            if (target.startsWith("/") && fs.statSync(target).isFile() && !row.outputFiles.includes(target)) row.outputFiles.push(target);
          } catch {}
        }
        rows.push(row);
      }
      resolve(rows);
    });
  });
}

export { parseStats, normRemote, joinPath };
