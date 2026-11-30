/**
 * JSON contract for `findRepoSize`. Sizes are integer bytes.
 * Human units exist only in the console and in `--md`.
 *
 * @typedef {object} Warning
 * @property {string} code
 * @property {string} message
 *
 * @typedef {"git" | "tracked" | "untracked" | "ignored"} EntryClass
 * @typedef {"ok" | "warn" | "reject"} LimitMark
 * @typedef {"github" | "gitlab.com"} LimitRule
 *
 * @typedef {object} LocalEntry
 * @property {string} path forward slashes
 * @property {number} bytes
 * @property {EntryClass} class
 * @property {LimitMark} limit
 *
 * @typedef {object} HistoryBlob
 * @property {string} path
 * @property {number} bytes uncompressed object size
 * @property {boolean} inTree false prints as deleted
 *
 * @typedef {object} LimitHit
 * @property {string} path
 * @property {number} bytes
 * @property {"warn" | "reject"} limit
 * @property {LimitRule} rule
 *
 * @typedef {object} LocalReport
 * @property {string} path
 * @property {{ linked: boolean, sharedGitPath: string | null }} worktree
 * @property {number} totalBytes
 * @property {{ totalBytes: number, packBytes: number, looseBytes: number, otherBytes: number, lfsBytes: number } | null} git
 * @property {{ totalBytes: number, trackedBytes: number, untrackedBytes: number, ignoredBytes: number }} nonGit
 * @property {{ packBytes: number, packPlusLocalLfsBytes: number } | null} clone
 * @property {LocalEntry[]} topDirectories
 * @property {LocalEntry[]} topFiles
 * @property {HistoryBlob[]} historyBlobs
 * @property {{ mode: "capped" | "full" | "off", partial: boolean, objectsScanned: number }} history
 * @property {Array<{ kind: string, bytes: number, class: EntryClass | null }>} byKind
 * @property {LimitHit[]} overHostLimits
 * @property {{ localCacheBytes: number, objects: Array<{ path: string, bytes: number, presentLocally: boolean }> }} lfs
 *
 * @typedef {object} RemoteReport
 * @property {"github" | "gitlab"} host
 * @property {string} slug
 * @property {string} ref
 * @property {number | null} gitRepoBytes
 * @property {{ raw: number, unit: "KB" | "B" } | null} reported
 * @property {boolean} stale
 * @property {number | null} treeBytes
 * @property {boolean | null} treeTruncated
 * @property {number | null} aboveTipBytes
 * @property {number | null} lfsBytes
 * @property {number | null} lfsQuotaBytes
 * @property {number | null} projectStorageBytes
 * @property {null} untracked
 * @property {null} ignored
 * @property {Array<{ path: string, bytes: number, limit: LimitMark }>} topPaths
 *
 * @typedef {object} RepoSizeReport
 * @property {1} schemaVersion
 * @property {number} top
 * @property {LocalReport | null} local
 * @property {RemoteReport | null} remote
 * @property {Warning[]} warnings
 */

export const MIB = 1024 * 1024;
export const GITHUB_WARN = 50 * MIB;
export const REJECT_BYTES = 100 * MIB;

const LOCKFILES = new Set([
  "package-lock.json",
  "pnpm-lock.yaml",
  "yarn.lock",
  "npm-shrinkwrap.json",
  "bun.lock",
  "bun.lockb",
  "cargo.lock",
  "gemfile.lock",
  "composer.lock",
  "poetry.lock",
  "go.sum",
  "packages.lock.json",
  "pipfile.lock",
]);

const DEP_SEGMENTS = new Set([
  "node_modules",
  "bower_components",
  "vendor",
  ".venv",
  "venv",
  "pods",
]);

const BUILD_SEGMENTS = new Set([
  "dist",
  "build",
  "out",
  "target",
  ".next",
  ".nuxt",
  "coverage",
  ".turbo",
  ".output",
]);

const EXT_KIND = [
  ["archives", new Set([".zip", ".tar", ".gz", ".tgz", ".7z", ".rar", ".bz2", ".xz", ".zst", ".jar", ".war"])],
  ["video", new Set([".mp4", ".mov", ".avi", ".mkv", ".webm", ".m4v", ".wmv"])],
  ["images", new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg", ".ico", ".bmp", ".tif", ".tiff", ".avif", ".heic"])],
  ["data", new Set([".sqlite", ".sqlite3", ".db", ".csv", ".tsv", ".parquet", ".ndjson", ".sql", ".dump"])],
  ["source", new Set([
    ".js", ".mjs", ".cjs", ".ts", ".tsx", ".jsx", ".py", ".go", ".rs", ".css", ".scss",
    ".sass", ".less", ".html", ".htm", ".md", ".vue", ".java", ".c", ".h", ".cpp", ".hpp",
    ".cs", ".rb", ".php", ".swift", ".kt", ".json", ".yml", ".yaml", ".toml", ".xml",
    ".sh", ".ps1", ".bash",
  ])],
];

/**
 * GitHub warns above 50 MiB and rejects above 100 MiB.
 * gitlab.com rejects at or above 100 MiB and has no warn step.
 * @param {number} bytes
 * @param {LimitRule} rule
 * @returns {LimitMark}
 */
export function fileLimit(bytes, rule) {
  if (rule === "gitlab.com") return bytes >= REJECT_BYTES ? "reject" : "ok";
  if (bytes > REJECT_BYTES) return "reject";
  if (bytes > GITHUB_WARN) return "warn";
  return "ok";
}

/**
 * @param {string} posixPath
 */
export function classifyKind(posixPath) {
  const base = posixPath.slice(posixPath.lastIndexOf("/") + 1).toLowerCase();
  if (LOCKFILES.has(base)) return "lockfiles";
  const segments = posixPath.split("/").slice(0, -1).map((part) => part.toLowerCase());
  if (segments.some((part) => DEP_SEGMENTS.has(part))) return "dependencies";
  if (segments.some((part) => BUILD_SEGMENTS.has(part))) return "build output";
  const dot = base.lastIndexOf(".");
  const ext = dot > 0 ? base.slice(dot) : "";
  for (const [kind, set] of EXT_KIND) {
    if (set.has(ext)) return kind;
  }
  return "other";
}

/**
 * @param {{ path: string, bytes: number, class: string }} a
 * @param {{ path: string, bytes: number, class: string }} b
 */
function byBytes(a, b) {
  return b.bytes - a.bytes || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
}

/**
 * @param {Array<{ path: string, bytes: number, class: string }>} files
 */
export function rollupKinds(files) {
  /** @type {Map<string, { bytes: number, classes: Set<string> }>} */
  const map = new Map();
  for (const file of files) {
    const kind = classifyKind(file.path);
    let row = map.get(kind);
    if (!row) {
      row = { bytes: 0, classes: new Set() };
      map.set(kind, row);
    }
    row.bytes += file.bytes;
    row.classes.add(file.class);
  }
  return [...map.entries()]
    .map(([kind, row]) => ({
      kind,
      bytes: row.bytes,
      class: row.classes.size === 1 ? /** @type {EntryClass} */ ([...row.classes][0]) : null,
    }))
    .sort((a, b) => b.bytes - a.bytes || a.kind.localeCompare(b.kind));
}

/**
 * @param {Array<{ path: string, bytes: number, class: "tracked" | "untracked" | "ignored", lfs: { bytes: number, oid: string, presentLocally: boolean } | null }>} files
 * @param {{ totalBytes: number, lfsBytes: number } | null} git
 * @param {Set<string>} ignoredDirNames
 */
function directoryEntries(files, git, ignoredDirNames) {
  /** @type {Map<string, { bytes: number, tracked: boolean, ignored: boolean, untracked: boolean }>} */
  const dirs = new Map();
  for (const file of files) {
    const slash = file.path.indexOf("/");
    if (slash === -1) continue;
    const name = file.path.slice(0, slash);
    let row = dirs.get(name);
    if (!row) {
      row = { bytes: 0, tracked: false, ignored: false, untracked: false };
      dirs.set(name, row);
    }
    row.bytes += file.bytes;
    row[file.class] = true;
  }

  /** @type {LocalEntry[]} */
  const entries = [];
  for (const [name, row] of dirs) {
    if (row.bytes <= 0) continue;
    let klass = "untracked";
    if (ignoredDirNames.has(name) || (row.ignored && !row.tracked)) klass = "ignored";
    else if (row.tracked) klass = "tracked";
    entries.push({ path: name, bytes: row.bytes, class: /** @type {EntryClass} */ (klass), limit: "ok" });
  }
  if (git) {
    entries.push({ path: ".git", bytes: git.totalBytes, class: "git", limit: "ok" });
    if (git.lfsBytes > 0) {
      entries.push({ path: ".git/lfs", bytes: git.lfsBytes, class: "git", limit: "ok" });
    }
  }
  return entries;
}

/**
 * Turn a finished walk into the local half of the report.
 * LFS cache bytes stay inside `git` and are not added to `nonGit`.
 * @param {object} input
 * @param {string} input.rootPath
 * @param {Array<{ path: string, bytes: number, class: "tracked" | "untracked" | "ignored", lfs: { bytes: number, oid: string, presentLocally: boolean } | null }>} input.files
 * @param {{ totalBytes: number, packBytes: number, looseBytes: number, lfsBytes: number, linked: boolean, sharedGitPath: string | null } | null} input.git
 * @param {HistoryBlob[]} input.historyBlobs
 * @param {LocalReport["history"]} input.history
 * @param {number} input.top
 * @param {LimitRule} input.limitRule
 * @param {Set<string>} input.ignoredDirNames
 * @returns {{ local: LocalReport, warnings: Warning[] }}
 */
export function assembleLocal(input) {
  /** @type {Warning[]} */
  const warnings = [];
  const git = input.git;
  /** @type {LocalReport["git"]} */
  let gitBlock = null;
  /** @type {LocalReport["clone"]} */
  let clone = null;
  if (git) {
    let otherBytes = git.totalBytes - git.packBytes - git.looseBytes - git.lfsBytes;
    if (otherBytes < 0) {
      otherBytes = 0;
      warnings.push({
        code: "git-split-clamped",
        message: "Git pack, loose, and LFS overlapped the .git total. other was clamped to 0.",
      });
    }
    gitBlock = {
      totalBytes: git.totalBytes,
      packBytes: git.packBytes,
      looseBytes: git.looseBytes,
      otherBytes,
      lfsBytes: git.lfsBytes,
    };
    clone = {
      packBytes: git.packBytes,
      packPlusLocalLfsBytes: git.packBytes + git.lfsBytes,
    };
  }

  let trackedBytes = 0;
  let untrackedBytes = 0;
  let ignoredBytes = 0;
  for (const file of input.files) {
    if (file.class === "tracked") trackedBytes += file.bytes;
    else if (file.class === "ignored") ignoredBytes += file.bytes;
    else untrackedBytes += file.bytes;
  }
  const nonGitTotal = trackedBytes + untrackedBytes + ignoredBytes;

  /** @type {LocalEntry[]} */
  const topFiles = input.files
    .map((file) => ({
      path: file.path,
      bytes: file.bytes,
      class: /** @type {EntryClass} */ (file.class),
      limit: file.class === "tracked" && !file.lfs ? fileLimit(file.bytes, input.limitRule) : "ok",
    }))
    .sort(byBytes)
    .slice(0, input.top);

  /** @type {LimitHit[]} */
  const overHostLimits = input.files
    .filter((file) => file.class === "tracked" && !file.lfs)
    .map((file) => ({ file, limit: fileLimit(file.bytes, input.limitRule) }))
    .filter((row) => row.limit === "warn" || row.limit === "reject")
    .map((row) => ({
      path: row.file.path,
      bytes: row.file.bytes,
      limit: /** @type {"warn" | "reject"} */ (row.limit),
      rule: input.limitRule,
    }))
    .sort((a, b) => b.bytes - a.bytes || (a.path < b.path ? -1 : 1));

  return {
    warnings,
    local: {
      path: input.rootPath,
      worktree: {
        linked: Boolean(git && git.linked),
        sharedGitPath: git && git.linked ? git.sharedGitPath : null,
      },
      totalBytes: (gitBlock ? gitBlock.totalBytes : 0) + nonGitTotal,
      git: gitBlock,
      nonGit: {
        totalBytes: nonGitTotal,
        trackedBytes,
        untrackedBytes,
        ignoredBytes,
      },
      clone,
      topDirectories: directoryEntries(input.files, git, input.ignoredDirNames).sort(byBytes).slice(0, input.top),
      topFiles,
      historyBlobs: input.historyBlobs,
      history: input.history,
      byKind: rollupKinds(input.files),
      overHostLimits,
      lfs: {
        localCacheBytes: git ? git.lfsBytes : 0,
        objects: input.files
          .filter((file) => file.lfs)
          .map((file) => ({
            path: file.path,
            bytes: file.lfs.bytes,
            presentLocally: file.lfs.presentLocally,
          }))
          .sort(byBytes),
      },
    },
  };
}
