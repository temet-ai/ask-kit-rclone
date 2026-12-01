import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// The kit's top-level `patterns` claim a question with no router model. Parse them from the manifest (the host does the same)
// and check what they claim and what they leave alone.
const here = fileURLToPath(new URL("..", import.meta.url));
const toml = fs.readFileSync(path.join(here, "ask-kit.toml"), "utf8");
const block = toml.match(/^patterns = \[([\s\S]*?)^\]/m)[1];
const patterns = [...block.matchAll(/^\s*"((?:[^"\\]|\\.)*)",?$/gm)].map((m) => new RegExp(JSON.parse(`"${m[1]}"`), "i"));
const claims = (q) => patterns.some((re) => re.test(q));

test("the patterns claim this kit's own bench questions", () => {
  assert.ok(patterns.length >= 4);
  const bench = JSON.parse(fs.readFileSync(path.join(here, "bench/questions.json"), "utf8")).questions.filter((x) => x.q);
  assert.ok(bench.length >= 8);
  for (const { q } of bench) assert.ok(claims(q), `rclone should claim: ${q}`);
});

test("the patterns claim plain rclone and cloud-drive questions", () => {
  for (const q of [
    "which rclone remotes are configured?",
    "is an rclone sync still running?",
    "which shared drives can this login see?",
    "what is at the top of the Google Drive, and how big is it?",
    "where is the file named budget on Google Drive?",
    "does my local mirror match the gdrive folder?",
    "what changed on the shared drive since yesterday?",
  ]) assert.ok(claims(q), `rclone should claim: ${q}`);
});

test("the patterns leave other kits' questions alone", () => {
  for (const q of [
    "which remote does origin point at?",
    "which remotes does this git repository have?",
    "which files in this folder changed since yesterday?",
    "what is in the S3 bucket's lifecycle policy in the AWS account?",
    "where is the retry timeout defined?",
    "is the mirror of the repository up to date with origin?",
    "what does the local sync script do?",
    "how big is the docker volume?",
    "which commit changed the drive module?",
    "what did the session do about the google docs export?",
  ]) assert.ok(!claims(q), `rclone should leave: ${q}`);
});

// The other kits' bench questions, when their folders sit next to this one (a development checkout).
const siblings = fs.readdirSync(path.join(here, "..")).filter((d) => d.startsWith("ask-kit-") && d !== "ask-kit-rclone");
test("the patterns claim none of the other kits' bench questions", { skip: siblings.length ? false : "no sibling kits to check against" }, () => {
  let n = 0;
  for (const d of siblings) {
    const file = path.join(here, "..", d, "bench", "questions.json");
    if (!fs.existsSync(file)) continue;
    let qs;
    try {
      qs = JSON.parse(fs.readFileSync(file, "utf8")).questions ?? [];
    } catch {
      continue;
    }
    for (const x of qs) {
      if (!x.q) continue;
      n++;
      assert.ok(!claims(x.q), `rclone claims ${d}'s question: ${x.q}`);
    }
  }
  assert.ok(n > 20, `checked ${n} questions`);
});
