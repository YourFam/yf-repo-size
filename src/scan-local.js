import { spawn } from "node:child_process";
import { lstat, readdir, readFile, realpath, stat } from "node:fs/promises";
import path from "node:path";
import { CliError } from "./errors.js";
import { assembleLocal } from "./report.js";
import { scanHistory } from "./scan-history.js";

export const WALK_TIMEOUT_MS = 5 * 60 * 1000;
export const HISTORY_TIMEOUT_MS = 60 * 1000;
export const HISTORY_MAX_OBJECTS = 2_000_000;

/**
 * @typedef {object} GitResult
 * @property {number | null} code
 * @property {string} stdout
 * @property {string} stderr
 * @property {boolean} [missing]
 * @property {boolean} [timedOut]
 * @property {boolean} [truncated]
 *
 * @typedef {(args: string[], opts?: { cwd?: string, input?: string, timeoutMs?: number, maxRecords?: number, recordSep?: string }) => Promise<GitResult>} GitRunner
 */

const defaultFs = {
  lstat,
  readdir: (dir) => readdir(dir, { withFileTypes: true }),
  readFile,
  realpath,
  stat,
};

/**
 * Run git. `maxRecords` kills the child once that many `recordSep`-terminated
 * records have been read, so a capped history scan does not drain a huge repo.
 * @param {string[]} args
 * @param {{ cwd?: string, input?: string, timeoutMs?: number, maxRecords?: number, recordSep?: string }} [opts]
 * @returns {Promise<GitResult>}
 */
export function defaultGit(args, opts = {}) {
  const { cwd, input, timeoutMs, maxRecords, recordSep = "\n" } = opts;
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };

    const child = spawn("git", args, {
      cwd,
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never" },
    });

    /** @type {Buffer[]} */
    const out = [];
    /** @type {Buffer[]} */
    const err = [];
    let timedOut = false;
    let truncated = false;
    let records = 0;
    let carry = "";
    const counting = Number.isFinite(maxRecords);

    const timer =
      timeoutMs && Number.isFinite(timeoutMs)
        ? setTimeout(() => {
            timedOut = true;
            child.kill();
          }, timeoutMs)
        : null;

    child.stdout.on("data", (chunk) => {
      if (truncated) return;
      if (!counting) {
        out.push(chunk);
        return;
      }
      carry += chunk.toString("utf8");
      let idx = carry.indexOf(recordSep);
      while (idx !== -1) {
        records += 1;
        out.push(Buffer.from(carry.slice(0, idx + recordSep.length), "utf8"));
        carry = carry.slice(idx + recordSep.length);
        if (records > /** @type {number} */ (maxRecords)) {
          truncated = true;
          child.kill();
          return;
        }
        idx = carry.indexOf(recordSep);
      }
    });
    child.stderr.on("data", (chunk) => {
      err.push(chunk);
    });
    child.on("error", (error) => {
      if (timer) clearTimeout(timer);
      finish({
        code: 127,
        stdout: "",
        stderr: error.message,
        missing: error.code === "ENOENT",
        timedOut: false,
        truncated: false,
      });
    });
    child.on("close", (code) => {
      if (timer) clearTimeout(timer);
      if (!truncated && carry) out.push(Buffer.from(carry, "utf8"));
      finish({
        code: code ?? (timedOut || truncated ? null : 1),
        stdout: Buffer.concat(out).toString("utf8"),
        stderr: Buffer.concat(err).toString("utf8"),
        missing: false,
        timedOut,
        truncated,
      });
    });

    if (input != null) child.stdin.end(input);
    else child.stdin.end();
  });
}

/**
 * @param {string} value
 */
function toPosix(value) {
  return value.replaceAll("\\", "/");
}

/**
 * @param {string} a
 * @param {string} b
 */
function samePath(a, b) {
  const left = path.resolve(a);
  const right = path.resolve(b);
  if (process.platform === "win32") return left.toLowerCase() === right.toLowerCase();
  return left === right;
}

/**
 * @param {GitRunner} git
 * @param {string[]} args
 * @param {string} cwd
 */
async function mustGit(git, args, cwd) {
  const res = await git(args, { cwd });
  if (res.missing) throw new CliError("git is not on PATH.\nSee yf-repo-size --help");
  if (res.code !== 0) {
    throw new CliError(`git ${args.join(" ")} failed.\n${(res.stderr || "").trim()}\nSee yf-repo-size --help`);
  }
  return res.stdout.trim();
}

/**
 * @param {GitRunner} git
 * @param {string} cwd
 */
async function probeGit(git, cwd) {
  const inside = await git(["rev-parse", "--is-inside-work-tree"], { cwd });
  if (inside.missing) return { status: "missing" };
  if (inside.code !== 0 || inside.stdout.trim() !== "true") return { status: "not-repo" };

  const toplevel = path.resolve(await mustGit(git, ["rev-parse", "--show-toplevel"], cwd));
  const gitDir = path.resolve(cwd, await mustGit(git, ["rev-parse", "--git-dir"], cwd));
  const commonDir = path.resolve(cwd, await mustGit(git, ["rev-parse", "--git-common-dir"], cwd));
  let prefix = toPosix(path.relative(toplevel, path.resolve(cwd)));
  if (prefix === ".") prefix = "";
  return { status: "repo", toplevel, gitDir, commonDir, prefix };
}

/**
 * @param {string} stdout
 * @param {string} key
 */
function readCount(stdout, key) {
  const match = stdout.match(new RegExp(`^${key}:\\s+(\\d+)`, "m"));
  return match ? Number(match[1]) : 0;
}

/**
 * @param {typeof defaultFs} fs
 * @param {string} root
 */
async function directorySize(fs, root) {
  let total = 0;
  const stack = [root];
  while (stack.length) {
    const current = stack.pop();
    let entries;
    try {
      entries = await fs.readdir(current);
    } catch {
      continue;
    }
    for (const ent of entries) {
      const abs = path.join(current, ent.name);
      let st;
      try {
        st = await fs.lstat(abs);
      } catch {
        continue;
      }
      if (st.isSymbolicLink()) {
        total += st.size;
        continue;
      }
      if (st.isDirectory()) {
        stack.push(abs);
        continue;
      }
      if (st.isFile()) total += st.size;
    }
  }
  return total;
}

/**
 * @param {typeof defaultFs} fs
 * @param {string} dir
 */
async function existsDir(fs, dir) {
  try {
    const st = await fs.lstat(dir);
    return st.isDirectory();
  } catch {
    return false;
  }
}

/**
 * @param {GitRunner} git
 * @param {typeof defaultFs} fs
 * @param {string} cwd
 * @param {{ gitDir: string, commonDir: string }} probe
 */
async function measureGit(git, fs, cwd, probe) {
  const linked = !samePath(probe.gitDir, probe.commonDir);
  const totalBytes = await directorySize(fs, probe.commonDir);
  const lfsDir = path.join(probe.commonDir, "lfs");
  const lfsBytes = (await existsDir(fs, lfsDir)) ? await directorySize(fs, lfsDir) : 0;
  const counted = await git(["count-objects", "-v"], { cwd });
  if (counted.missing) throw new CliError("git is not on PATH.\nSee yf-repo-size --help");
  if (counted.code !== 0) {
    throw new CliError(`git count-objects failed.\n${(counted.stderr || "").trim()}\nSee yf-repo-size --help`);
  }
  return {
    linked,
    commonDir: probe.commonDir,
    totalBytes,
    lfsBytes,
    packBytes: readCount(counted.stdout, "size-pack") * 1024,
    looseBytes: readCount(counted.stdout, "size") * 1024,
    lfsObjectsDir: path.join(lfsDir, "objects"),
  };
}

/**
 * Symlinks are the link itself and are not followed. `.git` is skipped.
 * @param {typeof defaultFs} fs
 * @param {string} root
 * @param {number} timeoutMs
 */
async function walkTree(fs, root, timeoutMs) {
  const started = Date.now();
  /** @type {Array<{ path: string, bytes: number }>} */
  const files = [];
  /** @type {string[]} */
  const dirs = [];
  let partial = false;
  const stack = [""];
  while (stack.length) {
    if (Date.now() - started > timeoutMs) {
      partial = true;
      break;
    }
    const rel = stack.pop();
    const abs = rel ? path.join(root, ...rel.split("/")) : root;
    let entries;
    try {
      entries = await fs.readdir(abs);
    } catch {
      continue;
    }
    for (const ent of entries) {
      if (rel === "" && ent.name === ".git") continue;
      const childRel = rel ? `${rel}/${ent.name}` : ent.name;
      const childAbs = path.join(abs, ent.name);
      let st;
      try {
        st = await fs.lstat(childAbs);
      } catch {
        continue;
      }
      if (st.isSymbolicLink()) {
        files.push({ path: childRel, bytes: st.size });
        continue;
      }
      if (st.isDirectory()) {
        dirs.push(childRel);
        stack.push(childRel);
        continue;
      }
      if (st.isFile()) files.push({ path: childRel, bytes: st.size });
    }
  }
  return { files, dirs, partial };
}

/**
 * @param {string} repoPath
 * @param {string} prefix
 */
function stripPrefix(repoPath, prefix) {
  const posix = repoPath.replaceAll("\\", "/");
  if (!prefix) return posix;
  if (posix === prefix) return "";
  if (posix.startsWith(`${prefix}/`)) return posix.slice(prefix.length + 1);
  return null;
}

/**
 * @param {string} prefix
 * @param {string} rel
 */
function joinPrefix(prefix, rel) {
  return prefix ? `${prefix}/${rel}` : rel;
}

/**
 * @param {string} posixPath
 */
function parentDirs(posixPath) {
  const parts = posixPath.split("/");
  /** @type {string[]} */
  const parents = [];
  for (let i = 0; i < parts.length - 1; i++) parents.push(parts.slice(0, i + 1).join("/"));
  return parents;
}

/**
 * @param {string} posixPath
 * @param {Set<string>} ignoredDirs
 */
function underIgnored(posixPath, ignoredDirs) {
  if (ignoredDirs.has(posixPath)) return true;
  return parentDirs(posixPath).some((parent) => ignoredDirs.has(parent));
}

/**
 * @param {GitRunner} git
 * @param {string} cwd
 * @param {string[]} paths
 */
async function checkIgnore(git, cwd, paths) {
  /** @type {Set<string>} */
  const found = new Set();
  const batchSize = 400;
  for (let i = 0; i < paths.length; i += batchSize) {
    const batch = paths.slice(i, i + batchSize);
    if (batch.length === 0) continue;
    const res = await git(["check-ignore", "-z", "--stdin"], {
      cwd,
      input: `${batch.join("\0")}\0`,
    });
    if (res.missing) throw new CliError("git is not on PATH.\nSee yf-repo-size --help");
    if (res.code !== 0 && res.code !== 1 && !res.stdout) {
      throw new CliError(`git check-ignore failed.\n${(res.stderr || "").trim()}\nSee yf-repo-size --help`);
    }
    for (const raw of res.stdout.split("\0")) {
      if (raw) found.add(raw.replaceAll("\\", "/"));
    }
  }
  return found;
}

/**
 * @param {GitRunner} git
 * @param {string} cwd
 * @param {string} prefix
 */
async function readTracked(git, cwd, prefix) {
  const res = await git(["ls-files", "-z"], { cwd });
  if (res.missing) throw new CliError("git is not on PATH.\nSee yf-repo-size --help");
  if (res.code !== 0) {
    throw new CliError(`git ls-files failed.\n${(res.stderr || "").trim()}\nSee yf-repo-size --help`);
  }
  /** @type {Set<string>} */
  const tracked = new Set();
  for (const raw of res.stdout.split("\0")) {
    if (!raw) continue;
    const rel = stripPrefix(raw, prefix);
    if (rel) tracked.add(rel);
  }
  return tracked;
}

/**
 * @param {GitRunner} git
 * @param {string} cwd
 * @param {{ files: Array<{ path: string }>, dirs: string[] }} walk
 * @param {string} prefix
 */
async function readIgnored(git, cwd, walk, prefix) {
  const dirHits = await checkIgnore(
    git,
    cwd,
    walk.dirs.map((dir) => joinPrefix(prefix, dir)),
  );
  /** @type {Set<string>} */
  const ignoredDirs = new Set();
  for (const hit of dirHits) {
    const rel = stripPrefix(hit, prefix);
    if (rel) ignoredDirs.add(rel);
  }
  for (const dir of walk.dirs) {
    if (underIgnored(dir, ignoredDirs)) ignoredDirs.add(dir);
  }

  const fileCandidates = [];
  for (const file of walk.files) {
    if (underIgnored(file.path, ignoredDirs)) continue;
    fileCandidates.push(joinPrefix(prefix, file.path));
  }
  const fileHits = await checkIgnore(git, cwd, fileCandidates);
  /** @type {Set<string>} */
  const ignoredFiles = new Set();
  for (const hit of fileHits) {
    const rel = stripPrefix(hit, prefix);
    if (rel) ignoredFiles.add(rel);
  }
  return { dirs: ignoredDirs, files: ignoredFiles };
}

/**
 * @param {typeof defaultFs} fs
 * @param {string} root
 * @param {Array<{ path: string, bytes: number, class: string, lfs: null | { bytes: number, oid: string, presentLocally: boolean } }>} files
 * @param {string} objectsDir
 */
async function attachLfs(fs, root, files, objectsDir) {
  for (const file of files) {
    if (file.class !== "tracked" || file.bytes > 1024) continue;
    const abs = path.join(root, ...file.path.split("/"));
    let text = "";
    try {
      text = (await fs.readFile(abs)).toString("utf8");
    } catch {
      continue;
    }
    if (!text.startsWith("version https://git-lfs.github.com/spec/v1")) continue;
    const oid = text.match(/^oid sha256:([0-9a-f]{64})$/m);
    const size = text.match(/^size (\d+)$/m);
    if (!oid || !size) continue;
    const objectPath = path.join(objectsDir, oid[1].slice(0, 2), oid[1].slice(2, 4), oid[1]);
    let presentLocally = false;
    try {
      const st = await fs.lstat(objectPath);
      presentLocally = st.isFile();
    } catch {
      presentLocally = false;
    }
    file.lfs = { bytes: Number(size[1]), oid: oid[1], presentLocally };
  }
}

/**
 * @param {string} root
 * @param {object} [options]
 * @param {GitRunner} [options.git]
 * @param {typeof defaultFs} [options.fs]
 * @param {number} [options.top]
 * @param {"capped" | "full" | "off"} [options.history]
 * @param {number} [options.historyMaxObjects]
 * @param {number} [options.historyTimeoutMs]
 * @param {number} [options.walkTimeoutMs]
 * @param {"github" | "gitlab.com"} [options.limitRule]
 */
export async function scanLocal(root, options = {}) {
  const fs = options.fs ?? defaultFs;
  const git = options.git ?? defaultGit;
  const top = options.top ?? 10;
  const historyMode = options.history ?? "capped";
  const limitRule = options.limitRule ?? "github";
  const walkTimeoutMs = options.walkTimeoutMs ?? WALK_TIMEOUT_MS;
  const rootAbs = path.resolve(root);
  /** @type {import("./report.js").Warning[]} */
  const warnings = [];

  const probe = await probeGit(git, rootAbs);
  if (probe.status === "missing") {
    warnings.push({
      code: "git-missing",
      message: "git is not on PATH. Tracked and ignored are 0. History was not measured.",
    });
  } else if (probe.status === "not-repo") {
    warnings.push({
      code: "not-a-repository",
      message: "No .git here. The total is non-git. Tracked and ignored are 0.",
    });
  }

  const walk = await walkTree(fs, rootAbs, walkTimeoutMs);
  if (walk.partial) {
    warnings.push({
      code: "walk-partial",
      message: "Working-tree walk stopped early. Totals include only what was visited.",
    });
  }

  /** @type {Awaited<ReturnType<typeof measureGit>> | null} */
  let gitMeta = null;
  /** @type {Set<string>} */
  let tracked = new Set();
  /** @type {Set<string>} */
  let ignoredDirs = new Set();

  /** @type {Set<string>} */
  let ignoredFiles = new Set();
  if (probe.status === "repo") {
    gitMeta = await measureGit(git, fs, rootAbs, probe);
    tracked = await readTracked(git, rootAbs, probe.prefix);
    const ignored = await readIgnored(git, rootAbs, walk, probe.prefix);
    ignoredDirs = ignored.dirs;
    ignoredFiles = ignored.files;
  }

  const files = walk.files.map((file) => ({
    path: file.path,
    bytes: file.bytes,
    class:
      probe.status === "repo"
        ? tracked.has(file.path)
          ? "tracked"
          : ignoredFiles.has(file.path) || underIgnored(file.path, ignoredDirs)
            ? "ignored"
            : "untracked"
        : "untracked",
    lfs: null,
  }));

  if (gitMeta) await attachLfs(fs, rootAbs, files, gitMeta.lfsObjectsDir);

  const history =
    probe.status === "repo"
      ? await scanHistory({
          git,
          cwd: rootAbs,
          top,
          mode: historyMode,
          tracked,
          maxObjects: options.historyMaxObjects ?? HISTORY_MAX_OBJECTS,
          timeoutMs: options.historyTimeoutMs ?? HISTORY_TIMEOUT_MS,
        })
      : {
          historyBlobs: [],
          history: { mode: historyMode, partial: false, objectsScanned: 0 },
          warnings: [],
        };
  warnings.push(...history.warnings);

  const assembled = assembleLocal({
    rootPath: toPosix(rootAbs),
    files,
    git: gitMeta
      ? {
          totalBytes: gitMeta.totalBytes,
          packBytes: gitMeta.packBytes,
          looseBytes: gitMeta.looseBytes,
          lfsBytes: gitMeta.lfsBytes,
          linked: gitMeta.linked,
          sharedGitPath: gitMeta.linked ? toPosix(gitMeta.commonDir) : null,
        }
      : null,
    historyBlobs: history.historyBlobs,
    history: history.history,
    top,
    limitRule,
    ignoredDirNames: ignoredDirs,
  });

  return {
    local: assembled.local,
    warnings: warnings.concat(assembled.warnings),
    gitAvailable: probe.status === "repo",
  };
}
