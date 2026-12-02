import assert from "node:assert/strict";
import { test } from "node:test";
import { helpText, parseArgs } from "../src/args.js";
import { CliError } from "../src/errors.js";

const sh = (...rest) => ["node", "yf-repo-size", ...rest];

function throwsMessage(fn, re) {
  assert.throws(fn, (err) => {
    assert.ok(err instanceof CliError);
    assert.equal(err.exitCode, 1);
    assert.match(err.message, re);
    assert.match(err.message, /See yf-repo-size --help/);
    return true;
  });
}

test("default --top is 10", () => {
  const args = parseArgs(sh());
  assert.equal(args.top, 10);
  assert.equal(args.history, "capped");
  assert.equal(args.target, null);
  assert.equal(args.remote, null);
  assert.equal(args.md, null);
  assert.equal(args.json, false);
});

test("--top 0 is a CliError", () => {
  throwsMessage(() => parseArgs(sh("--top", "0")), /whole number greater than 0/);
  throwsMessage(() => parseArgs(sh("--top", "1.5")), /whole number greater than 0/);
  throwsMessage(() => parseArgs(sh("--top", "nope")), /whole number greater than 0/);
  throwsMessage(() => parseArgs(sh("--top")), /--top needs a whole number/);
});

test("--top accepts a whole number", () => {
  assert.equal(parseArgs(sh("--top", "5")).top, 5);
  assert.equal(parseArgs(sh("--top=20")).top, 20);
});

test("--md without a path is a CliError", () => {
  throwsMessage(() => parseArgs(sh("--md")), /--md needs a file path/);
  throwsMessage(() => parseArgs(sh("--md", "--json")), /--md needs a file path/);
});

test("--md keeps the path", () => {
  const args = parseArgs(sh("--md", ".\\size.md", "--json"));
  assert.equal(args.md, ".\\size.md");
  assert.equal(args.json, true);
});

test("unknown flag", () => {
  throwsMessage(() => parseArgs(sh("--nope")), /Unknown flag: --nope/);
});

test("--version wins over a bad --top", () => {
  const args = parseArgs(sh("--top", "0", "--version"));
  assert.equal(args.version, true);
  assert.equal(parseArgs(sh("-V", "--md")).version, true);
});

test("--help short-circuits", () => {
  assert.equal(parseArgs(sh("--help")).help, true);
  assert.equal(parseArgs(sh("-h", "--top", "0")).help, true);
});

test("history flags", () => {
  assert.equal(parseArgs(sh("--no-history")).history, "off");
  assert.equal(parseArgs(sh("--full-history")).history, "full");
  throwsMessage(
    () => parseArgs(sh("--no-history", "--full-history")),
    /not both/,
  );
});

test("one positional target", () => {
  assert.equal(parseArgs(sh("acme/webapp")).target, "acme/webapp");
  assert.equal(parseArgs(sh("D:\\work\\webapp", "--remote", "acme/webapp")).remote, "acme/webapp");
  throwsMessage(() => parseArgs(sh("a", "b")), /Unexpected argument: b/);
});

test("help lists every flag", () => {
  const text = helpText();
  for (const flag of [
    "--remote",
    "--ref",
    "--top",
    "--md",
    "--json",
    "--short",
    "--no-color",
    "--no-history",
    "--full-history",
    "--help",
    "-h",
    "--version",
    "-V",
  ]) {
    assert.ok(text.includes(flag), flag);
  }
  assert.match(text, /^yf-repo-size /);
  assert.match(text, /GITHUB_TOKEN/);
  assert.match(text, /Contents: Read/);
  assert.match(text, /https:\/\/github\.com\/settings\/personal-access-tokens/);
  assert.match(text, /GITLAB_TOKEN/);
  assert.match(text, /read_api/);
  assert.match(text, /https:\/\/gitlab\.com\/-\/user_settings\/personal_access_tokens/);
  assert.match(text, /no token flag/);
  assert.doesNotMatch(text, /--token/);
  assert.doesNotMatch(text, /\x1b\[/);
});
