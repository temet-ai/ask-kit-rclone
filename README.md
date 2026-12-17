# ask-kit-rclone

An [ask-kit](https://github.com/temet-ai/ask-kit) kit that lets your coding agent's `ask` tool
answer questions about files on any remote [rclone](https://rclone.org) reaches (Google Drive,
S3, SFTP, Dropbox, OneDrive, WebDAV, a crypt or alias remote, a local folder), and act on them
when asked. A cheap model runs `rclone` outside your agent's context, with your own rclone config,
and answers with paths, sizes, modification times and counts.

## Questions it answers

Agents used to answer these by hand with `rclone`:

- Which remotes are configured, and what does each point at (shared drive, bucket, scope, read-only or not)?
- What is at the top of the remote, and how many files and bytes is it?
- Where is the file named like "budget"? Show me it (a Google Doc comes back as text).
- What changed on the remote since yesterday?
- Does my local mirror match the remote, and what differs?
- Is a transfer running now, and how far along is it?
- Which shared drives can this login see?

## Install

You need [ask-kit](https://github.com/temet-ai/ask-kit#set-it-up) and
[rclone](https://rclone.org/install/) with at least one remote configured (`rclone config`).

Paste this into your agent:

```
Read ~/.config/ask-kit/AGENTS.md, then add this kit: github.com/temet-ai/ask-kit-rclone
```

Or run it yourself:

```sh
ask-kit kit install temet-ai/ask-kit-rclone        # shows what it reads, changes and runs
ask-kit kit install temet-ai/ask-kit-rclone --yes  # installs and enables it
```

Restart your agents so `ask` lists `rclone`.

## Settings

| Setting | Default | What it is |
|---|---|---|
| `RCLONE_CONFIG` | rclone's own config file | The config file to use (`rclone config file` shows the default) |
| `RCLONE_REMOTE` | the only configured remote, when there is exactly one | The remote to use when a question names none, with its colon (`my-remote:`) |

Set them in the environment or in ask-kit's config as `domains.rclone.settings.## Scripts

- `remotes`: what is configured and what each remote points at, read-only or not, and optionally the shared drives a Google Drive login sees. It never shows a secret.
- `browse`: what is at a path, with sizes and the total.
- `find`: files by name, by modification time, or both.
- `read`: a file's text, capped.
- `compare`: a local copy against a remote, one-way or both.
- `transfers`: running rclone processes and their progress, from a log file or `--rc`, and what has
  landed in a local destination.

## What it can change

Only when your request asks for a change (`act`): `copy`, `sync`, `move`, `bisync`, `delete`,
`purge`, `mkdir`, `rmdir`, `touch`, `rcat`, `dedupe`, `cleanup`, `settier`, `link` (makes a public
link), `config create`, `update` and `delete`, and backend commands that change something.
`--dry-run` makes a change a read. A download into the kit's own state folder is a read.

## What it refuses

- Output whose purpose is to print a credential: `config show`, `config dump`, `config string`,
  `reveal`, `-vv`, `--dump`. Token shapes and secret-looking config lines are masked in everything
  it returns; `remotes` names the fields it kept back.
- What never ends or waits for a person: `mount`, `serve`, `rcd`, `ncdu`, `--daemon`,
  `--interactive`, `rclone authorize` and `config reconnect` (a browser sign-in: you run those).
- A second transfer to a destination another rclone process is already writing.

Every call runs with a timeout (two minutes for reads, ten for changes) and a cap on its output,
and says when it stopped early.

## Develop

```sh
npm test      # offline: fixtures, plus a throwaway local rclone config in a temp folder
```
