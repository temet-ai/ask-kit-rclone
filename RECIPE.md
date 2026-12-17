# Recipe: rclone kit

## What it answers

Files on any remote rclone reaches:

- which remotes are configured and what each points at (type, shared drive or bucket, scope, read-only or not, never a secret);
- what is at a path, and how big it is;
- where a file named like something is, and what it says;
- what changed since a time;
- whether a local copy matches a remote;
- whether a transfer is running, and how far along it is;
- which shared drives a Google Drive login can see.

It changes things when asked: copy, sync, move, delete, make a folder, write a file, set up a remote.

## What it needs

- `rclone` on PATH with a config (`RCLONE_CONFIG`, else rclone's default).
- `RCLONE_REMOTE` is optional: the only configured remote is used when a question names none.
- Nothing else: no keys of its own, no build step.

## What it reads and runs

- Runs `rclone` (no shell, a timeout and an output cap on every call) through `rclone.mjs`.
  Output is read as it streams; at the cap the process is stopped and the result says `truncated`.
- Classifies each call as reading or changing (`classify` in `rclone.mjs`): a list of read
  commands, `config` subcommands, `backend` commands and `rc` commands; everything else changes
  things, and so does a copy or sync whose destination is a remote or a local folder outside the
  kit's state folder. `--dry-run` makes a change a read. Changes need `act`. `acts` in
  `ask-kit.toml` is written as prose because the host matches a command phrase anywhere in a
  call's arguments.
- Refuses `config show`, `config dump`, `config string`, `reveal`, `-vv`, `--dump`,
  `--log-level DEBUG`, `--password-command`; `mount`, `nfsmount`, `serve`, `rcd`, `ncdu`, `gui`,
  `--daemon`, `--interactive`, `authorize`, `config reconnect` and `config` alone.
- Reads the config through `rclone config dump` inside the module only (never returned or
  logged), keeps a safe-field list and names what it hid. Masks token shapes, secret-looking config
  lines and URL passwords in all output.
- Lists running transfers from `ps` and `/proc`, and reads progress from `--log-file`, from the
  file the process writes its output to, or from `rclone rc core/stats`. A log without stats lines
  (`--log-level NOTICE`) still gives its ERROR lines, and a local destination's files and bytes are
  counted, with rclone's `.partial` files apart.
- Refuses a transfer whose destination another rclone process is already writing.

## Rebuild it from an empty folder

Write `ask-kit.toml` with one `module` source named `rclone`, settings `RCLONE_CONFIG` and
`RCLONE_REMOTE` (detect: `rclone listremotes`), `requires = ["rclone"]`, and `acts` and `reads`
listing the commands above. The module exports `make({settings, push, cwd, act})` returning a
client with `run(...args)`, `go(opts, ...args)`, `json(...args)`, `plan(args)`, `remotes()`,
`pick(remote)`, `lsjson`, `size`, `read`, `download`, `put`, `processes`, `progress`. The executor
is injectable for tests. Describe it exactly in `api.d.ts`.

Scripts: `remotes`, `browse`, `find`, `read`, `compare`, `transfers`. Shared helpers (remote paths,
glob escaping, `--max-age` times, lsjson and stats parsing) are in `lib/util.mjs`.

Tests (`node --test test/`): the classifier (every acting verb refused without `act`, allowed with
it), secret refusals and masking, never-ending refusals, each script over a fake rclone, and the write
paths against a throwaway local config in a temp folder.

## Bench

`bench/questions.json`: eight questions of the kinds agents answer by hand with rclone, put as
"the default rclone remote", with patterns that check the shape of an answer, and three script runs.
