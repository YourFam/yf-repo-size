import { paint } from "./color.js";
import { fileLimit } from "./report.js";

const UNITS = ["B", "KiB", "MiB", "GiB", "TiB"];

/**
 * Human size. JSON keeps raw bytes. MiB keeps one decimal, including `.0`.
 * @param {number} bytes
 */
export function formatBytes(bytes) {
  const sign = bytes < 0 ? "-" : "";
  let value = Math.abs(bytes);
  let unit = 0;
  while (value >= 1024 && unit < UNITS.length - 1) {
    value /= 1024;
    unit += 1;
  }
  if (unit === 0) return `${sign}${Math.round(value)} B`;
  if (unit === 1) {
    const text = value.toFixed(1);
    return `${sign}${text.endsWith(".0") ? String(Math.round(value)) : text} KiB`;
  }
  if (unit === 2) return `${sign}${value.toFixed(1)} MiB`;
  const text = value.toFixed(2).replace(/\.00$/, "").replace(/(\.\d)0$/, "$1");
  return `${sign}${text} ${UNITS[unit]}`;
}

/**
 * Windows console paths use backslashes. JSON and markdown stay on forward slashes.
 * @param {string} posixPath
 * @param {NodeJS.Platform} platform
 */
export function displayPath(posixPath, platform) {
  if (platform === "win32") return posixPath.replaceAll("/", "\\");
  return posixPath;
}

/**
 * @param {string} text
 * @param {number} width
 * @param {"left" | "right"} [align]
 */
function pad(text, width, align = "left") {
  const gap = Math.max(0, width - text.length);
  const spaces = " ".repeat(gap);
  return align === "right" ? `${spaces}${text}` : `${text}${spaces}`;
}

/**
 * @param {boolean} color
 * @param {number} indent
 * @param {string} label
 * @param {string} value
 * @param {string} note
 * @param {import("./color.js").HEX extends never ? string : string} labelRole
 * @param {string} valueRole
 */
function summaryLine(color, indent, label, value, note, labelRole, valueRole) {
  const labelText = `${" ".repeat(indent)}${label}`.padEnd(20);
  const line = `${paint(color, labelRole, labelText)}${paint(color, valueRole, value)}`;
  return note ? `${line}   ${paint(color, "note", note)}` : line;
}

/**
 * @param {import("./report.js").RepoSizeReport} report
 */
function limitRule(report) {
  const hit = report.local?.overHostLimits[0];
  if (hit) return hit.rule;
  if (report.remote?.host === "gitlab") return "gitlab.com";
  return "github";
}

/**
 * @param {"ok" | "warn" | "reject"} limit
 * @param {import("./report.js").LimitRule} rule
 */
function limitPhrase(limit, rule) {
  if (limit === "reject") return rule === "gitlab.com" ? "at or above 100 MiB" : "over 100 MiB";
  if (limit === "warn") return "over 50 MiB";
  return "";
}

/**
 * @param {import("./report.js").RepoSizeReport} report
 * @param {{ color?: boolean, platform?: NodeJS.Platform, short?: boolean }} [opts]
 */
export function formatConsole(report, opts = {}) {
  const color = Boolean(opts.color);
  const platform = opts.platform ?? process.platform;
  if (opts.short) return formatShort(report, color, platform);
  const rule = limitRule(report);
  /** @type {string[]} */
  const lines = [];
  const title = (text) => paint(color, "title", text);
  const note = (text) => paint(color, "note", text);
  const pathText = (text) => paint(color, "path", text);

  if (report.local) {
    const local = report.local;
    const show = (posix) => displayPath(posix, platform);
    lines.push(`${title("LOCAL")}  ${pathText(show(local.path))}`);
    if (local.worktree.linked) {
      lines.push(
        `${paint(color, "warn", "linked worktree")}  ${note(".git is a file. Object database is shared and counted once.")}`,
      );
      lines.push(
        summaryLine(
          color,
          2,
          "Shared git",
          formatBytes(local.git ? local.git.totalBytes : 0),
          "",
          "git",
          "git",
        ) + (local.worktree.sharedGitPath ? `   ${pathText(show(local.worktree.sharedGitPath))}` : ""),
      );
      lines.push(
        summaryLine(color, 2, "This worktree", formatBytes(local.nonGit.totalBytes), "files checked out here, not the shared .git", "note", "headline"),
      );
    }
    for (const warning of report.warnings) {
      if (warning.code === "git-missing" || warning.code === "not-a-repository" || warning.code === "walk-partial") {
        lines.push(paint(color, "warn", warning.message));
      }
    }
    lines.push("");
    lines.push(summaryLine(color, 2, "Total", formatBytes(local.totalBytes), "", "note", "headline"));
    if (local.git) {
      const git = local.git;
      lines.push(summaryLine(color, 2, "Git", formatBytes(git.totalBytes), "", "git", "git"));
      lines.push(summaryLine(color, 4, "pack", formatBytes(git.packBytes), "clone estimate", "git", "git"));
      lines.push(summaryLine(color, 4, "loose", formatBytes(git.looseBytes), "git gc would shrink this", "git", "git"));
      lines.push(summaryLine(color, 4, "other", formatBytes(git.otherBytes), "refs, index, hooks", "git", "git"));
      lines.push(summaryLine(color, 4, "LFS", formatBytes(git.lfsBytes), "inside .git, already inside Git", "git", "git"));
      if (report.warnings.some((warning) => warning.code === "git-split-clamped")) {
        lines.push(note("  git pack, loose, and LFS overlapped the .git total. other was clamped to 0."));
      }
    }
    lines.push(summaryLine(color, 2, "Non-git", formatBytes(local.nonGit.totalBytes), "", "note", "headline"));
    lines.push(summaryLine(color, 4, "tracked", formatBytes(local.nonGit.trackedBytes), "", "tracked", "tracked"));
    lines.push(summaryLine(color, 4, "untracked", formatBytes(local.nonGit.untrackedBytes), "", "untracked", "untracked"));
    lines.push(summaryLine(color, 4, "ignored", formatBytes(local.nonGit.ignoredBytes), "", "ignored", "ignored"));
    lines.push("");
    lines.push(summaryLine(color, 2, "This folder", formatBytes(local.totalBytes), "", "note", "headline"));
    if (local.clone) {
      lines.push(summaryLine(color, 2, "Clone", formatBytes(local.clone.packBytes), "pack only, LFS not smudged", "git", "git"));
      lines.push(summaryLine(color, 2, "Clone + LFS", formatBytes(local.clone.packPlusLocalLfsBytes), "", "git", "git"));
    }
    lines.push("");
    lines.push(...directoryLines(color, local, platform, report.top));
    lines.push(...fileLines(color, local, platform, rule, report.top));
    if (local.history.mode !== "off") lines.push(...historyLines(color, local, platform, rule, report.top));
    lines.push(...kindLines(color, local));
    lines.push(...limitLines(color, local, platform, rule, report));
    lines.push(...lfsLines(color, local, platform));
  }

  if (report.remote) {
    lines.push(...remoteLines(color, report.remote, report.local == null, report.top));
  } else if (!report.local) {
    lines.push(note("No local checkout and no supported remote."));
  }

  for (const warning of report.warnings) {
    if (
      warning.code === "no-origin" ||
      warning.code === "host-unsupported" ||
      warning.code === "gitlab-self-managed-limit" ||
      warning.code === "remote-tree-missing" ||
      warning.code === "remote-unavailable"
    ) {
      lines.push(paint(color, "warn", warning.message));
    }
  }

  return lines.join("\n").replace(/\n{3,}/g, "\n\n");
}

/**
 * Four local lines and four remote lines. The scan is unchanged.
 * @param {import("./report.js").RepoSizeReport} report
 * @param {boolean} color
 * @param {NodeJS.Platform} platform
 */
function formatShort(report, color, platform) {
  return [...shortLocal(report, color, platform), "", ...shortRemote(report, color)].join("\n");
}

/**
 * @param {import("./report.js").RepoSizeReport} report
 * @param {boolean} color
 * @param {NodeJS.Platform} platform
 */
function shortLocal(report, color, platform) {
  const local = report.local;
  if (!local) {
    return [
      paint(color, "title", "LOCAL"),
      summaryLine(color, 2, "Total", "—", "", "note", "headline"),
      summaryLine(color, 2, "Git", "—", "", "git", "git"),
      summaryLine(color, 2, "Non-git", "—", "no local checkout", "note", "headline"),
    ];
  }
  const gitNote = local.worktree.linked
    ? "shared, counted once"
    : warningNote(report, [
        ["git-missing", "git is not on PATH"],
        ["not-a-repository", "no .git here"],
      ]);
  const totalNote = warningNote(report, [["walk-partial", "walk stopped early"]]);
  const split = `tracked ${formatBytes(local.nonGit.trackedBytes)}, untracked ${formatBytes(local.nonGit.untrackedBytes)}, ignored ${formatBytes(local.nonGit.ignoredBytes)}`;
  return [
    `${paint(color, "title", "LOCAL")}  ${paint(color, "path", displayPath(local.path, platform))}`,
    summaryLine(color, 2, "Total", formatBytes(local.totalBytes), totalNote, "note", "headline"),
    summaryLine(color, 2, "Git", local.git ? formatBytes(local.git.totalBytes) : "—", local.git ? gitNote : gitNote || "no .git here", "git", "git"),
    summaryLine(color, 2, "Non-git", formatBytes(local.nonGit.totalBytes), split, "note", "headline"),
  ];
}

/**
 * @param {import("./report.js").RepoSizeReport} report
 * @param {boolean} color
 */
function shortRemote(report, color) {
  const remote = report.remote;
  if (!remote) {
    const why = warningNote(report, [
      ["remote-unavailable", "not measured"],
      ["no-origin", "no origin"],
      ["host-unsupported", "host has no size API"],
    ]);
    return [
      paint(color, "title", "REMOTE"),
      summaryLine(color, 2, "Git repo size", "—", why, "remote", "remote"),
      summaryLine(color, 2, "Tree size", "—", "", "remote", "remote"),
      summaryLine(color, 2, "Above the tip", "—", "", "remote", "remote"),
    ];
  }
  const header = `${paint(color, "title", "REMOTE")}  ${paint(color, "remote", remote.slug)}  ${paint(color, "note", "@")} ${paint(color, "path", remote.ref)}`;
  const fresh = remote.host === "github" ? "hourly, may be stale" : "may be stale";
  const gitValue = remote.gitRepoBytes == null ? "—" : formatBytes(remote.gitRepoBytes);
  const gitLine = summaryLine(color, 2, "Git repo size", gitValue, fresh, "remote", "remote");
  if (remote.host === "gitlab") {
    return [
      header,
      gitLine,
      summaryLine(color, 2, "LFS", remote.lfsBytes == null ? "—" : formatBytes(remote.lfsBytes), "not inside git repo size", "remote", "remote"),
      summaryLine(
        color,
        2,
        "Project storage",
        remote.projectStorageBytes == null ? "—" : formatBytes(remote.projectStorageBytes),
        "not the git size",
        "note",
        "note",
      ),
    ];
  }
  const treeValue = remote.treeBytes == null ? "—" : formatBytes(remote.treeBytes);
  const treeNote = remote.treeBytes == null ? "" : remote.treeTruncated ? "truncated" : `raw blob bytes at ${remote.ref}`;
  const above = remote.aboveTipBytes == null ? "—" : formatBytes(remote.aboveTipBytes);
  return [
    header,
    gitLine,
    summaryLine(color, 2, "Tree size", treeValue, treeNote, "remote", "remote"),
    summaryLine(color, 2, "Above the tip", above, above === "—" ? "" : "packed host size minus raw tree", "remote", "remote"),
  ];
}

/**
 * @param {import("./report.js").RepoSizeReport} report
 * @param {Array<[string, string]>} pairs
 */
function warningNote(report, pairs) {
  for (const [code, note] of pairs) {
    if (report.warnings.some((warning) => warning.code === code)) return note;
  }
  return "";
}

/**
 * @param {boolean} color
 * @param {import("./report.js").LocalReport} local
 * @param {NodeJS.Platform} platform
 */
function directoryLines(color, local, platform, top) {
  const rows = local.topDirectories;
  /** @type {string[]} */
  const lines = [`${paint(color, "title", "TOP DIRECTORIES")}  ${paint(color, "note", String(top))}`];
  if (rows.length === 0) {
    lines.push(paint(color, "note", "  none"));
    lines.push("");
    return lines;
  }
  lines.push(...entryLines(color, rows, platform, (entry) => entry.class));
  lines.push("");
  return lines;
}

/**
 * @param {boolean} color
 * @param {import("./report.js").LocalReport} local
 * @param {NodeJS.Platform} platform
 * @param {import("./report.js").LimitRule} rule
 */
function fileLines(color, local, platform, rule, top) {
  const rows = local.topFiles;
  /** @type {string[]} */
  const lines = [`${paint(color, "title", "TOP FILES")}  ${paint(color, "note", String(top))}`, ""];
  if (rows.length === 0) {
    lines[1] = paint(color, "note", "  none");
    lines.push("");
    return lines;
  }
  lines.pop();
  const sizes = rows.map((row) => formatBytes(row.bytes));
  const sizeWidth = Math.max(...sizes.map((size) => size.length));
  const classWidth = Math.max(9, ...rows.map((row) => row.class.length));
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const role = row.limit === "reject" ? "reject" : row.limit === "warn" ? "warn" : row.class;
    const phrase = limitPhrase(row.limit, rule);
    let text = `  ${paint(color, role, pad(sizes[i], sizeWidth, "right"))}   ${paint(color, row.class, pad(row.class, classWidth))}  ${paint(color, "path", displayPath(row.path, platform))}`;
    if (phrase) text += `     ${paint(color, role, row.limit)}  ${paint(color, "note", phrase)}`;
    lines.push(text);
  }
  lines.push("");
  return lines;
}

/**
 * @param {boolean} color
 * @param {Array<{ path: string, bytes: number, class: string }>} rows
 * @param {NodeJS.Platform} platform
 */
function entryLines(color, rows, platform, roleOf) {
  const sizes = rows.map((row) => formatBytes(row.bytes));
  const sizeWidth = Math.max(...sizes.map((size) => size.length));
  const classWidth = Math.max(9, ...rows.map((row) => row.class.length));
  return rows.map((row, index) => {
    const role = roleOf(row);
    let text = `  ${paint(color, role, pad(sizes[index], sizeWidth, "right"))}   ${paint(color, role, pad(row.class, classWidth))}  ${paint(color, "path", displayPath(row.path, platform))}`;
    if (row.path === ".git/lfs") text += `          ${paint(color, "note", "subset of .git")}`;
    return text;
  });
}

/**
 * @param {boolean} color
 * @param {import("./report.js").LocalReport} local
 * @param {NodeJS.Platform} platform
 * @param {import("./report.js").LimitRule} rule
 */
function historyLines(color, local, platform, rule, top) {
  /** @type {string[]} */
  const lines = [
    `${paint(color, "title", "HISTORY BLOBS")}  ${paint(color, "note", String(top))}   ${paint(color, "note", "uncompressed, not added on top of pack")}`,
  ];
  if (local.history.partial) {
    const partial = local.history && reportPartial(local);
    lines.push(paint(color, "warn", partial));
  }
  if (local.historyBlobs.length === 0) {
    lines.push(paint(color, "note", "  none"));
    lines.push("");
    return lines;
  }
  const sizes = local.historyBlobs.map((blob) => formatBytes(blob.bytes));
  const sizeWidth = Math.max(...sizes.map((size) => size.length));
  for (let i = 0; i < local.historyBlobs.length; i++) {
    const blob = local.historyBlobs[i];
    const mark = fileLimit(blob.bytes, rule);
    const sizeRole = !blob.inTree ? "deleted" : mark === "reject" ? "reject" : mark === "warn" ? "warn" : "tracked";
    const label = blob.inTree ? "in tree" : "deleted";
    const labelRole = blob.inTree ? "tracked" : "deleted";
    lines.push(
      `  ${paint(color, sizeRole, pad(sizes[i], sizeWidth, "right"))}   ${paint(color, labelRole, pad(label, 9))}  ${paint(color, "path", displayPath(blob.path, platform))}`,
    );
  }
  lines.push("");
  return lines;
}

/**
 * @param {import("./report.js").LocalReport} local
 */
function reportPartial(local) {
  return local.history.partial
    ? "History scan stopped early. These are the largest blobs seen before the stop, not a proven top n."
    : "";
}

/**
 * @param {boolean} color
 * @param {import("./report.js").LocalReport} local
 */
function kindLines(color, local) {
  /** @type {string[]} */
  const lines = [paint(color, "title", "BY KIND")];
  if (local.byKind.length === 0) {
    lines.push(paint(color, "note", "  none"), "");
    return lines;
  }
  const nameWidth = Math.max(...local.byKind.map((kind) => kind.kind.length));
  for (const kind of local.byKind) {
    const role = kind.class ?? "note";
    const name = paint(color, role, pad(kind.kind, nameWidth));
    const size = paint(color, role, formatBytes(kind.bytes));
    const klass = kind.class ? `    ${paint(color, role, kind.class)}` : "";
    lines.push(`  ${name}     ${size}${klass}`);
  }
  lines.push("");
  return lines;
}

/**
 * @param {boolean} color
 * @param {import("./report.js").LocalReport} local
 * @param {NodeJS.Platform} platform
 * @param {import("./report.js").LimitRule} rule
 * @param {import("./report.js").RepoSizeReport} report
 */
function limitLines(color, local, platform, rule, report) {
  const selfManaged = report.warnings.some((warning) => warning.code === "gitlab-self-managed-limit");
  const rules = rule === "gitlab.com"
    ? selfManaged
      ? "git blobs, gitlab.com Free default. This instance may differ."
      : "git blobs, gitlab.com Free rules"
    : "git blobs, GitHub rules";
  /** @type {string[]} */
  const lines = [`${paint(color, "title", "OVER HOST LIMITS")}  ${paint(color, "note", rules)}`];
  if (local.overHostLimits.length === 0) {
    lines.push(paint(color, "note", "  none"), "");
    return lines;
  }
  const sizes = local.overHostLimits.map((hit) => formatBytes(hit.bytes));
  const sizeWidth = Math.max(...sizes.map((size) => size.length));
  for (let i = 0; i < local.overHostLimits.length; i++) {
    const hit = local.overHostLimits[i];
    const role = hit.limit === "reject" ? "reject" : "warn";
    lines.push(
      `  ${paint(color, role, pad(hit.limit, 8))}${paint(color, role, pad(sizes[i], sizeWidth, "right"))}   ${paint(color, "path", displayPath(hit.path, platform))}    ${paint(color, "note", limitPhrase(hit.limit, hit.rule))}`,
    );
  }
  lines.push("");
  return lines;
}

/**
 * @param {boolean} color
 * @param {import("./report.js").LocalReport} local
 * @param {NodeJS.Platform} platform
 */
function lfsLines(color, local, platform) {
  /** @type {string[]} */
  const lines = [
    `${paint(color, "title", "LFS")}  ${paint(color, "note", "pointers in git are about 130 bytes. Payloads are separate.")}`,
    summaryLine(color, 2, "local cache", formatBytes(local.lfs.localCacheBytes), "", "note", "git") +
      `   ${paint(color, "path", displayPath(".git/lfs", platform))}`,
  ];
  for (const object of local.lfs.objects) {
    const where = object.presentLocally
      ? paint(color, "tracked", "present in this clone")
      : paint(color, "note", "on the host, not downloaded here");
    const sizeRole = object.presentLocally ? "git" : "remote";
    lines.push(
      `  ${paint(color, "path", object.path.padEnd(28))}${paint(color, sizeRole, formatBytes(object.bytes).padStart(10))}   ${where}`,
    );
  }
  lines.push("");
  return lines;
}

/**
 * @param {boolean} color
 * @param {import("./report.js").RemoteReport} remote
 * @param {boolean} remoteOnly
 */
function remoteLines(color, remote, remoteOnly, top) {
  /** @type {string[]} */
  const lines = [
    `${paint(color, "title", "REMOTE")}  ${paint(color, "remote", remote.slug)}  ${paint(color, "note", "@")} ${paint(color, "path", remote.ref)}`,
  ];
  if (remoteOnly) {
    lines.push(paint(color, "note", "No local checkout. Git, non-git, and ignored size are not measured."));
  }
  lines.push("");
  const fresh = remote.host === "github" ? "hourly" : "stale";
  const unit = remote.reported ? remote.reported.unit : "B";
  const raw = remote.reported ? remote.reported.raw.toLocaleString("en-US") : "n/a";
  const gitValue = remote.gitRepoBytes == null ? "—" : formatBytes(remote.gitRepoBytes);
  lines.push(
    summaryLine(color, 2, "Git repo size", gitValue, "", "remote", "remote") +
      `     ${paint(color, "warn", fresh)}  ${paint(color, "note", `API returned ${raw} ${unit}. May be stale.`)}`,
  );

  if (remote.treeBytes == null) {
    lines.push(summaryLine(color, 2, "Tree size", "—", "GitLab tree listings have no byte sizes.", "note", "note"));
  } else if (remote.treeTruncated) {
    lines.push(
      summaryLine(color, 2, "Tree size", formatBytes(remote.treeBytes), "", "warn", "warn") +
        `    ${paint(color, "warn", "floor")}  ${paint(color, "note", "listing truncated at 100,000 entries")}`,
    );
  } else {
    lines.push(
      summaryLine(color, 2, "Tree size", formatBytes(remote.treeBytes), `raw blob bytes at ${remote.ref}`, "remote", "remote"),
    );
  }

  if (remote.aboveTipBytes != null) {
    lines.push(
      summaryLine(
        color,
        2,
        "Above the tip",
        formatBytes(remote.aboveTipBytes),
        "guide only. Host storage is packed. The tree sum is raw.",
        "remote",
        "remote",
      ),
    );
  }
  if (remote.lfsBytes != null) {
    const quota = remote.lfsQuotaBytes != null ? `of ${formatBytes(remote.lfsQuotaBytes)} quota. ` : "";
    lines.push(
      summaryLine(color, 2, "LFS", formatBytes(remote.lfsBytes), `${quota}Not inside git repo size.`, "remote", "remote"),
    );
  }
  if (remote.projectStorageBytes != null) {
    lines.push(
      summaryLine(
        color,
        2,
        "Project storage",
        formatBytes(remote.projectStorageBytes),
        "repo + LFS + wiki + artifacts + packages. Not the git size.",
        "note",
        "note",
      ),
    );
  }
  lines.push(summaryLine(color, 2, "Untracked", "—", "not stored on the remote", "note", "note"));
  lines.push(summaryLine(color, 2, "Ignored", "—", "not stored on the remote", "note", "note"));
  if (remote.treeTruncated == null) {
    lines.push(summaryLine(color, 2, "Tree listing", "unavailable", "", "note", "note"));
  } else if (remote.treeTruncated) {
    lines.push(summaryLine(color, 2, "Tree listing", "truncated", "", "warn", "warn"));
  } else {
    lines.push(summaryLine(color, 2, "Tree listing", "complete", "", "tracked", "tracked"));
  }
  lines.push("");

  if (remote.host === "github") {
    lines.push(`${paint(color, "title", "TOP REMOTE PATHS")}  ${paint(color, "note", String(top))}`);
    if (remote.topPaths.length === 0) lines.push(paint(color, "note", "  none"));
    const sizes = remote.topPaths.map((row) => formatBytes(row.bytes));
    const sizeWidth = sizes.length ? Math.max(...sizes.map((size) => size.length)) : 0;
    for (let i = 0; i < remote.topPaths.length; i++) {
      const row = remote.topPaths[i];
      const role = row.limit === "reject" ? "reject" : row.limit === "warn" ? "warn" : "remote";
      let text = `  ${paint(color, role, pad(sizes[i], sizeWidth, "right"))}   ${paint(color, "path", row.path)}`;
      if (row.limit !== "ok") text += `          ${paint(color, role, row.limit)}`;
      lines.push(text);
    }
    lines.push("");
  }
  return lines;
}
