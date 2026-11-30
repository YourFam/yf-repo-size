import { CliError } from "./errors.js";

export const HISTORY_PARTIAL_MESSAGE =
  "History scan stopped early. These are the largest blobs seen before the stop, not a proven top n.";

/**
 * `git rev-list --objects` prints `sha path` on older Git.
 * Git 2.55 `-z` prints the oid, then a separate `path=` record.
 * @param {string} stdout
 * @param {number} cap
 */
function takeObjects(stdout, cap) {
  const records = stdout.includes("\0")
    ? stdout.split("\0").filter(Boolean)
    : stdout.split(/\r?\n/).filter(Boolean);
  /** @type {string[]} */
  const kept = [];
  let seen = 0;
  let partial = false;
  for (const record of records) {
    if (record.startsWith("path=")) {
      if (seen <= cap) kept.push(record);
      continue;
    }
    const sha = record.includes(" ") ? record.slice(0, record.indexOf(" ")) : record;
    if (!/^[0-9a-f]{40,64}$/i.test(sha)) continue;
    seen += 1;
    if (seen > cap) {
      partial = true;
      break;
    }
    kept.push(record);
  }
  /** @type {Array<{ sha: string, path: string }>} */
  const objects = [];
  /** @type {{ sha: string, path: string } | null} */
  let current = null;
  for (const record of kept) {
    if (record.startsWith("path=")) {
      if (current) current.path = record.slice("path=".length).replaceAll("\\", "/");
      continue;
    }
    const space = record.indexOf(" ");
    const sha = space === -1 ? record : record.slice(0, space);
    current = {
      sha,
      path: space === -1 ? "" : record.slice(space + 1).replaceAll("\\", "/"),
    };
    objects.push(current);
  }
  return { objects, scanned: Math.min(seen, cap), partial };
}

/**
 * @param {import("./scan-local.js").GitRunner} git
 * @param {string} cwd
 * @param {string[]} shas
 */
async function blobSizes(git, cwd, shas) {
  /** @type {Map<string, number>} */
  const sizes = new Map();
  const chunkSize = 5000;
  for (let i = 0; i < shas.length; i += chunkSize) {
    const chunk = shas.slice(i, i + chunkSize);
    if (chunk.length === 0) continue;
    const res = await git(
      ["cat-file", "--batch-check=%(objectname) %(objecttype) %(objectsize)"],
      { cwd, input: `${chunk.join("\n")}\n` },
    );
    if (res.missing) {
      throw new CliError("git is not on PATH.\nSee yf-repo-size --help");
    }
    if ((res.code !== 0 && res.code !== null) && !res.stdout) {
      throw new CliError(`git cat-file failed.\n${(res.stderr || "").trim()}\nSee yf-repo-size --help`);
    }
    for (const line of res.stdout.split(/\r?\n/)) {
      if (!line) continue;
      const parts = line.split(" ");
      if (parts.length < 3 || parts[1] !== "blob") continue;
      const size = Number(parts[2]);
      if (Number.isFinite(size)) sizes.set(parts[0], size);
    }
  }
  return sizes;
}

/**
 * Largest blobs in history. Sizes are uncompressed and are not added to the pack.
 * A cap sets `history.partial` and does not throw.
 * @param {object} options
 * @param {import("./scan-local.js").GitRunner} options.git
 * @param {string} options.cwd
 * @param {number} options.top
 * @param {"capped" | "full" | "off"} options.mode
 * @param {Set<string>} options.tracked
 * @param {number} [options.maxObjects]
 * @param {number} [options.timeoutMs]
 */
export async function scanHistory(options) {
  const mode = options.mode;
  if (mode === "off") {
    return {
      historyBlobs: [],
      history: { mode, partial: false, objectsScanned: 0 },
      warnings: [],
    };
  }

  const capped = mode === "capped";
  const cap = capped ? options.maxObjects ?? 2_000_000 : Number.POSITIVE_INFINITY;
  // Git 2.55 emits a sha record and a path record. Allow both before the kill.
  const rev = await options.git(["rev-list", "-z", "--objects", "--all"], {
    cwd: options.cwd,
    timeoutMs: capped ? options.timeoutMs ?? 60_000 : undefined,
    maxRecords: Number.isFinite(cap) ? cap * 2 : undefined,
    recordSep: "\0",
  });

  if (rev.missing) {
    return {
      historyBlobs: [],
      history: { mode, partial: false, objectsScanned: 0 },
      warnings: [],
    };
  }

  const empty =
    !rev.stdout &&
    rev.code !== 0 &&
    rev.code !== null &&
    !rev.timedOut &&
    !rev.truncated;
  if (empty) {
    const stderr = rev.stderr || "";
    if (/does not have any commits|bad revision|unknown revision|ambiguous argument|needed a single revision/i.test(stderr)) {
      return {
        historyBlobs: [],
        history: { mode, partial: false, objectsScanned: 0 },
        warnings: [],
      };
    }
    throw new CliError(`git rev-list failed.\n${stderr.trim()}\nSee yf-repo-size --help`);
  }

  const taken = takeObjects(rev.stdout, cap);
  const partial = Boolean(rev.timedOut || rev.truncated) || taken.partial;
  const blobs = taken.objects.filter((object) => object.path);

  const sizes = blobs.length ? await blobSizes(options.git, options.cwd, blobs.map((blob) => blob.sha)) : new Map();
  /** @type {Map<string, number>} */
  const best = new Map();
  for (const blob of blobs) {
    const size = sizes.get(blob.sha);
    if (size == null) continue;
    const prev = best.get(blob.path);
    if (prev == null || size > prev) best.set(blob.path, size);
  }

  const historyBlobs = [...best.entries()]
    .map(([blobPath, bytes]) => ({
      path: blobPath,
      bytes,
      inTree: options.tracked.has(blobPath),
    }))
    .sort((a, b) => b.bytes - a.bytes || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
    .slice(0, options.top);

  return {
    historyBlobs,
    history: { mode, partial, objectsScanned: taken.scanned },
    warnings: partial
      ? [{ code: "history-partial", message: HISTORY_PARTIAL_MESSAGE }]
      : [],
  };
}
