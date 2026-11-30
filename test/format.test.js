import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { formatBytes, formatConsole } from "../src/format-console.js";
import { formatMarkdown } from "../src/format-md.js";
import { main } from "../src/index.js";

const report = {
  schemaVersion: 1,
  top: 10,
  local: {
    path: "D:/work/webapp",
    worktree: { linked: false, sharedGitPath: null },
    totalBytes: 300,
    git: { totalBytes: 200, packBytes: 80, looseBytes: 20, otherBytes: 50, lfsBytes: 50 },
    nonGit: { totalBytes: 100, trackedBytes: 70, untrackedBytes: 10, ignoredBytes: 20 },
    clone: { packBytes: 80, packPlusLocalLfsBytes: 130 },
    topDirectories: [
      { path: ".git", bytes: 200, class: "git", limit: "ok" },
      { path: ".git/lfs", bytes: 50, class: "git", limit: "ok" },
      { path: "node_modules", bytes: 20, class: "ignored", limit: "ok" },
    ],
    topFiles: [
      { path: "design/archive.zip", bytes: 70, class: "tracked", limit: "reject" },
      { path: "node_modules/a.js", bytes: 20, class: "ignored", limit: "ok" },
    ],
    historyBlobs: [
      { path: "old/deleted.bin", bytes: 40, inTree: false },
      { path: "design/archive.zip", bytes: 70, inTree: true },
    ],
    history: { mode: "capped", partial: true, objectsScanned: 3 },
    byKind: [{ kind: "archives", bytes: 70, class: "tracked" }],
    overHostLimits: [{ path: "design/archive.zip", bytes: 70, limit: "reject", rule: "github" }],
    lfs: {
      localCacheBytes: 50,
      objects: [
        { path: "assets/raw/shoot-b.mov", bytes: 50, presentLocally: true },
        { path: "assets/raw/shoot-a.mov", bytes: 90, presentLocally: false },
      ],
    },
  },
  remote: {
    host: "github",
    slug: "github.com/acme/webapp",
    ref: "main",
    gitRepoBytes: 1024,
    reported: { raw: 1, unit: "KB" },
    stale: true,
    treeBytes: 512,
    treeTruncated: false,
    aboveTipBytes: 512,
    lfsBytes: null,
    lfsQuotaBytes: null,
    projectStorageBytes: null,
    untracked: null,
    ignored: null,
    topPaths: [{ path: "design/archive.zip", bytes: 70, limit: "reject" }],
  },
  warnings: [
    {
      code: "history-partial",
      message: "History scan stopped early. These are the largest blobs seen before the stop, not a proven top n.",
    },
  ],
};

test("formatBytes uses binary units", () => {
  assert.equal(formatBytes(0), "0 B");
  assert.equal(formatBytes(1024), "1 KiB");
  assert.equal(formatBytes(1024 * 1024), "1.0 MiB");
  assert.equal(formatBytes(10 * 1024 * 1024 * 1024), "10 GiB");
});

test("console color is absent when color is off, and windows paths use backslashes", () => {
  const plain = formatConsole(report, { color: false, platform: "win32" });
  assert.doesNotMatch(plain, /\x1b\[/);
  assert.match(plain, /design\\archive\.zip/);
  assert.match(plain, /github\.com\/acme\/webapp/);
  assert.match(plain, /clone estimate/);
  assert.match(plain, /not stored on the remote/);
  assert.match(plain, /May be stale/);
  assert.match(plain, /subset of \.git/);
  assert.match(plain, /present in this clone/);
  assert.match(plain, /not a proven top n/);
  const colored = formatConsole(report, { color: true, platform: "linux" });
  assert.match(colored, /\x1b\[/);
  assert.match(colored, /design\/archive\.zip/);
});

test("markdown keeps color spans and forward slashes", () => {
  const md = formatMarkdown(report);
  assert.match(md, /style="color:/);
  assert.match(md, /design\/archive\.zip/);
  assert.doesNotMatch(md, /design\\archive/);
  assert.match(md, /reject/);
  assert.doesNotMatch(md, /\x1b\[/);
});

test("a non-TTY console has no color and --md still contains style color", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "yf-repo-size-md-"));
  const mdPath = path.join(dir, "nested", "size.md");
  const out = [];
  try {
    const code = await main(["node", "yf-repo-size", "--md", mdPath], {
      cwd: dir,
      stdout: { isTTY: false, write: (chunk) => out.push(String(chunk)) },
      stderr: { isTTY: false, write() {} },
      findRepoSize: async () => report,
    });
    assert.equal(code, 0);
    const consoleText = out.join("");
    assert.doesNotMatch(consoleText, /\x1b\[/);
    assert.match(consoleText, /LOCAL/);
    const md = await readFile(mdPath, "utf8");
    assert.match(md, /style="color:/);
    assert.match(md, /design\/archive\.zip/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("--json stays raw bytes and still writes colored markdown", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "yf-repo-size-json-"));
  const mdPath = path.join(dir, "size.md");
  const out = [];
  const err = [];
  try {
    const code = await main(["node", "yf-repo-size", "--json", "--md", mdPath, "--no-color"], {
      cwd: dir,
      stdout: { isTTY: true, write: (chunk) => out.push(String(chunk)) },
      stderr: { isTTY: true, write: (chunk) => err.push(String(chunk)) },
      findRepoSize: async () => report,
    });
    assert.equal(code, 0);
    const parsed = JSON.parse(out.join(""));
    assert.equal(parsed.local.totalBytes, 300);
    assert.equal(parsed.remote.untracked, null);
    assert.doesNotMatch(out.join(""), /\x1b\[/);
    const md = await readFile(mdPath, "utf8");
    assert.match(md, /style="color:#ff6b6b"/);
    assert.match(err.join(""), /wrote/);
    assert.doesNotMatch(err.join(""), /\x1b\[/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
