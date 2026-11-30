import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { test } from "node:test";
import { fileLimit, GITHUB_WARN, MIB, REJECT_BYTES } from "../src/report.js";
import { scanLocal } from "../src/scan-local.js";

const exec = promisify(execFile);

test("host limits", () => {
  assert.equal(fileLimit(GITHUB_WARN, "github"), "ok");
  assert.equal(fileLimit(GITHUB_WARN + 1, "github"), "warn");
  assert.equal(fileLimit(REJECT_BYTES, "github"), "warn");
  assert.equal(fileLimit(REJECT_BYTES + 1, "github"), "reject");
  assert.equal(fileLimit(REJECT_BYTES - 1, "gitlab.com"), "ok");
  assert.equal(fileLimit(REJECT_BYTES, "gitlab.com"), "reject");
  assert.equal(50 * MIB, GITHUB_WARN);
});

/**
 * In-memory filesystem keyed by the absolute root the scanner resolves.
 * @param {string} root
 * @param {Record<string, { kind: "file" | "dir" | "link", data?: Buffer | string, size?: number }>} spec
 */
function memfs(root, spec) {
  const norm = (value) => value.replaceAll("\\", "/").replace(/\/+$/, "");
  const rootKey = norm(path.resolve(root));
  const relOf = (abs) => {
    const key = norm(abs);
    if (key.toLowerCase() === rootKey.toLowerCase()) return "";
    const prefix = `${rootKey}/`;
    if (key.toLowerCase().startsWith(prefix.toLowerCase())) return key.slice(prefix.length);
    return null;
  };
  const keys = Object.keys(spec);
  const nodeAt = (rel) => {
    if (rel == null) return null;
    if (rel === "") return { kind: "dir" };
    return spec[rel] ?? null;
  };
  const dirent = (name, node) => ({
    name,
    isFile: () => node.kind === "file",
    isDirectory: () => node.kind === "dir",
    isSymbolicLink: () => node.kind === "link",
  });
  const stats = (node) => {
    const size = node.kind === "file" ? Buffer.byteLength(node.data ?? "") : node.size ?? 0;
    return {
      size,
      isFile: () => node.kind === "file",
      isDirectory: () => node.kind === "dir",
      isSymbolicLink: () => node.kind === "link",
    };
  };
  return {
    async lstat(abs) {
      const rel = relOf(abs);
      const node = nodeAt(rel);
      if (!node) {
        const error = new Error(`ENOENT ${abs}`);
        error.code = "ENOENT";
        throw error;
      }
      return stats(node);
    },
    async readdir(abs) {
      const rel = relOf(abs);
      if (nodeAt(rel)?.kind !== "dir" && rel !== "") {
        throw new Error(`not a dir ${abs}`);
      }
      const prefix = rel ? `${rel}/` : "";
      /** @type {Set<string>} */
      const names = new Set();
      /** @type {Array<ReturnType<typeof dirent>>} */
      const ents = [];
      for (const key of keys) {
        if (!key.startsWith(prefix)) continue;
        const rest = key.slice(prefix.length);
        if (!rest || rest.includes("/")) {
          const name = rest.split("/")[0];
          if (!name || names.has(name)) continue;
          names.add(name);
          const child = spec[prefix + name];
          ents.push(dirent(name, child ?? { kind: "dir" }));
          continue;
        }
        if (names.has(rest)) continue;
        names.add(rest);
        ents.push(dirent(rest, spec[key]));
      }
      return ents;
    },
    async readFile(abs) {
      const node = nodeAt(relOf(abs));
      if (!node || node.kind !== "file") throw new Error(`not a file ${abs}`);
      return Buffer.from(node.data ?? "");
    },
    async realpath(abs) {
      return abs;
    },
    async stat(abs) {
      return this.lstat(abs);
    },
  };
}

function ok(stdout, extra = {}) {
  return { code: 0, stdout, stderr: "", missing: false, timedOut: false, truncated: false, ...extra };
}

test("fake fs and git keep LFS inside git and do not add it twice", async () => {
  const root = path.join(tmpdir(), "yf-repo-size-fake");
  const oid = "ab".repeat(32);
  const pointer = `version https://git-lfs.github.com/spec/v1\noid sha256:${oid}\nsize 5000\n`;
  const missingOid = "cd".repeat(32);
  const missingPointer = `version https://git-lfs.github.com/spec/v1\noid sha256:${missingOid}\nsize 7000\n`;
  const fs = memfs(root, {
    ".git": { kind: "dir" },
    ".git/HEAD": { kind: "file", data: "ref: refs/heads/main\n" },
    ".git/lfs": { kind: "dir" },
    ".git/lfs/objects": { kind: "dir" },
    [`.git/lfs/objects/${oid.slice(0, 2)}`]: { kind: "dir" },
    [`.git/lfs/objects/${oid.slice(0, 2)}/${oid.slice(2, 4)}`]: { kind: "dir" },
    [`.git/lfs/objects/${oid.slice(0, 2)}/${oid.slice(2, 4)}/${oid}`]: { kind: "file", data: Buffer.alloc(50, 1) },
    "readme.txt": { kind: "file", data: "hello" },
    "secret.log": { kind: "file", data: "uuuuu" },
    "node_modules": { kind: "dir" },
    "node_modules/pkg": { kind: "dir" },
    "node_modules/pkg/a.js": { kind: "file", data: Buffer.alloc(100, 2) },
    "clip.mov": { kind: "file", data: pointer },
    "missing.mov": { kind: "file", data: missingPointer },
    "link.dat": { kind: "link", size: 12 },
  });

  const tracked = ["readme.txt", "clip.mov", "missing.mov"];
  const git = async (args, opts = {}) => {
    const cmd = args[0];
    if (cmd === "rev-parse") {
      if (args[1] === "--is-inside-work-tree") return ok("true\n");
      if (args[1] === "--show-toplevel") return ok(`${path.resolve(root)}\n`);
      if (args[1] === "--git-dir") return ok(".git\n");
      if (args[1] === "--git-common-dir") return ok(".git\n");
    }
    if (cmd === "count-objects") return ok("count: 1\nsize: 4\nsize-pack: 8\n");
    if (cmd === "ls-files") return ok(`${tracked.join("\0")}\0`);
    if (cmd === "check-ignore") {
      const paths = String(opts.input || "").split("\0").filter(Boolean);
      const hit = paths.filter((item) => item === "node_modules" || item.startsWith("node_modules/"));
      return ok(hit.length ? `${hit.join("\0")}\0` : "", { code: hit.length ? 0 : 1 });
    }
    if (cmd === "rev-list") return ok("");
    return { code: 1, stdout: "", stderr: `unhandled ${args.join(" ")}`, missing: false };
  };

  const { local, warnings } = await scanLocal(root, {
    fs,
    git,
    history: "off",
    top: 10,
  });

  assert.equal(local.totalBytes, local.git.totalBytes + local.nonGit.totalBytes);
  assert.equal(local.nonGit.trackedBytes + local.nonGit.untrackedBytes + local.nonGit.ignoredBytes, local.nonGit.totalBytes);
  assert.equal(local.git.lfsBytes, 50);
  assert.ok(local.git.totalBytes >= local.git.lfsBytes);
  assert.equal(local.lfs.localCacheBytes, local.git.lfsBytes);
  assert.ok(local.nonGit.totalBytes < 5000);
  assert.equal(local.nonGit.ignoredBytes, 100);
  assert.equal(local.nonGit.untrackedBytes, 5 + 12);
  const present = local.lfs.objects.find((item) => item.path === "clip.mov");
  const absent = local.lfs.objects.find((item) => item.path === "missing.mov");
  assert.equal(present.bytes, 5000);
  assert.equal(present.presentLocally, true);
  assert.equal(absent.bytes, 7000);
  assert.equal(absent.presentLocally, false);
  assert.ok(local.topFiles.every((item) => !item.path.includes(".git")));
  assert.equal(local.topDirectories.find((item) => item.path === ".git").class, "git");
  assert.equal(local.topDirectories.find((item) => item.path === ".git/lfs").class, "git");
  assert.equal(local.topDirectories.find((item) => item.path === "node_modules").class, "ignored");
  const deps = local.byKind.find((item) => item.kind === "dependencies");
  assert.equal(deps.bytes, 100);
  assert.equal(deps.class, "ignored");
  assert.ok(warnings.some((warning) => warning.code === "git-split-clamped"));
  assert.equal(local.git.otherBytes, 0);
  assert.equal(local.worktree.linked, false);
  assert.equal(local.history.mode, "off");
});

test("a linked worktree counts the shared git directory once", async () => {
  const root = path.join(tmpdir(), "yf-repo-size-linked");
  const fs = memfs(root, {
    ".git": { kind: "dir" },
    ".git/HEAD": { kind: "file", data: "ref: refs/heads/main\n" },
    ".git/worktrees": { kind: "dir" },
    ".git/worktrees/feature": { kind: "dir" },
    ".git/worktrees/feature/HEAD": { kind: "file", data: "ref: refs/heads/feature\n" },
    "src": { kind: "dir" },
    "src/app.js": { kind: "file", data: "console.log(1)\n" },
  });
  const git = async (args) => {
    if (args[0] === "rev-parse" && args[1] === "--is-inside-work-tree") return ok("true\n");
    if (args[0] === "rev-parse" && args[1] === "--show-toplevel") return ok(`${path.resolve(root)}\n`);
    if (args[0] === "rev-parse" && args[1] === "--git-dir") return ok(".git/worktrees/feature\n");
    if (args[0] === "rev-parse" && args[1] === "--git-common-dir") return ok(".git\n");
    if (args[0] === "count-objects") return ok("size: 0\nsize-pack: 0\n");
    if (args[0] === "ls-files") return ok("src/app.js\0");
    if (args[0] === "check-ignore") return ok("", { code: 1 });
    if (args[0] === "rev-list") return ok("");
    return { code: 1, stdout: "", stderr: "no", missing: false };
  };
  const { local } = await scanLocal(root, { fs, git, history: "off" });
  assert.equal(local.worktree.linked, true);
  assert.match(local.worktree.sharedGitPath, /\/\.git$/);
  assert.equal(local.totalBytes, local.git.totalBytes + local.nonGit.totalBytes);
  assert.equal(local.nonGit.trackedBytes, Buffer.byteLength("console.log(1)\n"));
  assert.ok(local.git.totalBytes >= Buffer.byteLength("ref: refs/heads/main\n"));
});

test("a directory with no git repository keeps the whole total in non-git", async () => {
  const root = path.join(tmpdir(), "yf-repo-size-plain");
  const fs = memfs(root, {
    "notes.txt": { kind: "file", data: "abc" },
  });
  const git = async () => ({ code: 128, stdout: "", stderr: "not a git repository", missing: false });
  const { local, warnings } = await scanLocal(root, { fs, git, history: "off" });
  assert.equal(local.git, null);
  assert.equal(local.nonGit.trackedBytes, 0);
  assert.equal(local.nonGit.ignoredBytes, 0);
  assert.equal(local.nonGit.untrackedBytes, 3);
  assert.equal(local.totalBytes, local.nonGit.totalBytes);
  assert.ok(warnings.some((warning) => warning.code === "not-a-repository"));
});

test("a small git fixture counts LFS once inside git", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "yf-repo-size-"));
  try {
    await exec("git", ["init", "-b", "main"], { cwd: dir });
    await exec("git", ["config", "core.autocrlf", "false"], { cwd: dir });
    await writeFile(path.join(dir, "tracked.txt"), "hello tracked");
    await writeFile(path.join(dir, ".gitignore"), "ignored.bin\n");
    await writeFile(path.join(dir, "ignored.bin"), Buffer.alloc(4096, 1));
    const oid = "ab".repeat(32);
    const pointer = `version https://git-lfs.github.com/spec/v1\noid sha256:${oid}\nsize 8192\n`;
    await writeFile(path.join(dir, "assets.mov"), pointer);
    const objDir = path.join(dir, ".git", "lfs", "objects", oid.slice(0, 2), oid.slice(2, 4));
    await mkdir(objDir, { recursive: true });
    await writeFile(path.join(objDir, oid), Buffer.alloc(8192, 2));
    await exec("git", ["add", "tracked.txt", ".gitignore", "assets.mov"], { cwd: dir });
    await exec(
      "git",
      ["-c", "user.email=dev@example.com", "-c", "user.name=Dev", "commit", "-m", "init"],
      { cwd: dir },
    );
    await writeFile(path.join(dir, "untracked.txt"), "u");

    const { local, warnings } = await scanLocal(dir, { history: "capped", top: 10 });
    assert.equal(local.totalBytes, local.git.totalBytes + local.nonGit.totalBytes);
    assert.equal(
      local.nonGit.trackedBytes + local.nonGit.untrackedBytes + local.nonGit.ignoredBytes,
      local.nonGit.totalBytes,
    );
    assert.equal(local.nonGit.ignoredBytes, 4096);
    assert.ok(local.git.lfsBytes >= 8192);
    assert.ok(local.git.totalBytes >= local.git.lfsBytes);
    assert.equal(local.lfs.localCacheBytes, local.git.lfsBytes);
    assert.ok(local.nonGit.totalBytes < 8192);
    const payload = local.lfs.objects.find((item) => item.path === "assets.mov");
    assert.equal(payload.bytes, 8192);
    assert.equal(payload.presentLocally, true);
    assert.equal(local.history.partial, false);
    assert.ok(local.history.objectsScanned > 0);
    assert.ok(local.historyBlobs.some((blob) => blob.path === "assets.mov" && blob.inTree));
    const git = local.git;
    if (warnings.some((warning) => warning.code === "git-split-clamped")) {
      assert.equal(git.otherBytes, 0);
    } else {
      assert.equal(git.packBytes + git.looseBytes + git.otherBytes + git.lfsBytes, git.totalBytes);
    }
    assert.ok(git.otherBytes >= 0);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
