import { HEX, span } from "./color.js";
import { formatBytes } from "./format-console.js";
import { fileLimit } from "./report.js";

const HEAD = `color:${HEX.title};font-family:ui-monospace,Consolas,monospace;font-weight:700;`;
const TABLE = `border-collapse:collapse;font-family:ui-monospace,Consolas,monospace;`;
const CELL = "padding:2px 16px 2px 0;";

/**
 * @param {import("./report.js").LimitRule} rule
 * @param {"ok" | "warn" | "reject"} limit
 */
function limitPhrase(limit, rule) {
  if (limit === "reject") return rule === "gitlab.com" ? "at or above 100 MiB" : "over 100 MiB";
  if (limit === "warn") return "over 50 MiB";
  return "";
}

/**
 * @param {import("./report.js").RepoSizeReport} report
 */
function limitRule(report) {
  if (report.local?.overHostLimits[0]) return report.local.overHostLimits[0].rule;
  if (report.remote?.host === "gitlab") return "gitlab.com";
  return "github";
}

/**
 * @param {string} html
 */
function table(html) {
  return `<table style="${TABLE}">\n${html}</table>`;
}

/**
 * @param {string[]} cells html already escaped or spanned
 */
function tr(cells) {
  return `<tr>${cells.map((cell) => `<td style="${CELL}">${cell}</td>`).join("")}</tr>`;
}

/**
 * @param {string} text
 */
function h3(text) {
  return `<h3 style="color:${HEX.title};">${text}</h3>`;
}

/**
 * Colored markdown. `--no-color` does not strip these spans.
 * Paths stay on forward slashes.
 * @param {import("./report.js").RepoSizeReport} report
 */
export function formatMarkdown(report) {
  const rule = limitRule(report);
  /** @type {string[]} */
  const parts = [
    `<h2 style="${HEAD}">yf-repo-size</h2>`,
  ];

  if (report.local) {
    parts.push(`<p style="color:${HEX.path};font-family:ui-monospace,Consolas,monospace;">${span("path", report.local.path)}</p>`);
  }
  if (report.remote) {
    parts.push(
      `<p style="color:${HEX.note};">${span("note", "Remote")} ${span("remote", report.remote.slug)} ${span("note", "@")} ${span("path", report.remote.ref)}</p>`,
    );
  }
  if (report.local == null && report.remote) {
    parts.push(`<p>${span("note", "No local checkout. Git, non-git, and ignored size are not measured.")}</p>`);
  }

  if (report.local) parts.push(localMarkdown(report.local, report, rule));
  if (report.remote) parts.push(remoteMarkdown(report.remote, report.top));

  const extras = report.warnings.filter((warning) =>
    ["no-origin", "host-unsupported", "gitlab-self-managed-limit", "remote-tree-missing", "remote-unavailable", "walk-partial", "git-missing", "not-a-repository"].includes(warning.code),
  );
  if (extras.length) {
    parts.push(extras.map((warning) => `<p>${span("warn", warning.message)}</p>`).join("\n"));
  }
  return `${parts.filter(Boolean).join("\n\n")}\n`;
}

/**
 * @param {import("./report.js").LocalReport} local
 * @param {import("./report.js").RepoSizeReport} report
 * @param {import("./report.js").LimitRule} rule
 */
function localMarkdown(local, report, rule) {
  /** @type {string[]} */
  const blocks = [];
  if (local.worktree.linked) {
    blocks.push(
      `<p>${span("warn", "linked worktree")} ${span("note", ".git is a file. Object database is shared and counted once.")}</p>`,
    );
    if (local.worktree.sharedGitPath) {
      blocks.push(`<p>${span("git", "Shared git")} ${span("git", formatBytes(local.git ? local.git.totalBytes : 0))} ${span("path", local.worktree.sharedGitPath)}</p>`);
    }
  }

  /** @type {string[]} */
  const rows = [];
  const add = (role, label, value, noteText = "", valueRole = role) => {
    const noteHtml = noteText ? ` ${span("note", noteText)}` : "";
    const weight = valueRole === "headline" ? "font-weight:700" : "";
    rows.push(tr([span("note" === role ? "note" : role, label), `${span(valueRole, value, weight)}${noteHtml}`]));
  };
  add("note", "Total", formatBytes(local.totalBytes), "", "headline");
  if (local.git) {
    add("git", "Git", formatBytes(local.git.totalBytes));
    add("git", "pack", formatBytes(local.git.packBytes), "clone estimate");
    add("git", "loose", formatBytes(local.git.looseBytes), "git gc would shrink this");
    add("git", "other", formatBytes(local.git.otherBytes), "refs, index, hooks");
    add("git", "LFS", formatBytes(local.git.lfsBytes), "inside .git, already inside Git");
  }
  add("note", "Non-git", formatBytes(local.nonGit.totalBytes), "", "headline");
  add("tracked", "tracked", formatBytes(local.nonGit.trackedBytes));
  add("untracked", "untracked", formatBytes(local.nonGit.untrackedBytes));
  add("ignored", "ignored", formatBytes(local.nonGit.ignoredBytes));
  add("note", "This folder", formatBytes(local.totalBytes), "", "headline");
  if (local.clone) {
    add("git", "Clone", formatBytes(local.clone.packBytes), "pack only, LFS not smudged");
    add("git", "Clone + LFS", formatBytes(local.clone.packPlusLocalLfsBytes));
  }
  blocks.push(h3("Local"), table(rows.join("\n")));

  blocks.push(
    h3(`Top directories ${span("note", String(report.top))}`),
    table(local.topDirectories.map((entry) => {
      const subset = entry.path === ".git/lfs" ? ` ${span("note", "subset of .git")}` : "";
      return tr([
        span(entry.class, formatBytes(entry.bytes)),
        span(entry.class, entry.class),
        `${span("path", entry.path)}${subset}`,
      ]);
    }).join("\n")),
  );

  blocks.push(
    h3(`Top files ${span("note", String(report.top))}`),
    table(local.topFiles.map((entry) => {
      const role = entry.limit === "reject" ? "reject" : entry.limit === "warn" ? "warn" : entry.class;
      const phrase = limitPhrase(entry.limit, rule);
      const flag = phrase ? ` ${span(role, entry.limit)} ${span("note", phrase)}` : "";
      return tr([
        span(role, formatBytes(entry.bytes)),
        span(entry.class, entry.class),
        `${span("path", entry.path)}${flag}`,
      ]);
    }).join("\n")),
  );

  if (local.history.mode !== "off") {
    const partial = local.history.partial
      ? `<p>${span("warn", "History scan stopped early. These are the largest blobs seen before the stop, not a proven top n.")}</p>`
      : `<p>${span("note", "Uncompressed. Not added on top of pack.")}</p>`;
    blocks.push(
      h3(`History blobs ${span("note", String(report.top))}`),
      partial,
      table(local.historyBlobs.map((blob) => {
        const mark = fileLimit(blob.bytes, rule);
        const sizeRole = !blob.inTree ? "deleted" : mark === "reject" ? "reject" : mark === "warn" ? "warn" : "tracked";
        const label = blob.inTree ? "in tree" : "deleted";
        const labelRole = blob.inTree ? "tracked" : "deleted";
        return tr([span(sizeRole, formatBytes(blob.bytes)), span(labelRole, label), span("path", blob.path)]);
      }).join("\n")),
    );
  }

  blocks.push(
    h3("By kind"),
    table(local.byKind.map((kind) => {
      const role = kind.class ?? "note";
      return tr([
        span(role, kind.kind),
        span(role, formatBytes(kind.bytes)),
        kind.class ? span(role, kind.class) : "",
      ]);
    }).join("\n")),
  );

  const ruleText = rule === "gitlab.com"
    ? "Git blobs. gitlab.com rejects at or above 100 MiB."
    : "Git blobs. GitHub warns above 50 MiB and rejects above 100 MiB.";
  blocks.push(
    h3("Over host limits"),
    `<p>${span("note", ruleText)}</p>`,
    table(local.overHostLimits.map((hit) => {
      const role = hit.limit === "reject" ? "reject" : "warn";
      return tr([span(role, hit.limit), span(role, formatBytes(hit.bytes)), span("path", hit.path)]);
    }).join("\n")),
  );

  blocks.push(
    h3("LFS"),
    `<p>${span("note", "Pointers in git are about 130 bytes. Payloads are separate.")}</p>`,
    table([
      tr([
        span("note", "local cache"),
        span("git", formatBytes(local.lfs.localCacheBytes)),
        span("path", ".git/lfs"),
      ]),
      ...local.lfs.objects.map((object) => tr([
        span("path", object.path),
        span(object.presentLocally ? "git" : "remote", formatBytes(object.bytes)),
        object.presentLocally
          ? span("tracked", "present in this clone")
          : span("note", "on the host, not downloaded here"),
      ])),
    ].join("\n")),
  );

  return blocks.join("\n\n");
}

/**
 * @param {import("./report.js").RemoteReport} remote
 * @param {number} top
 */
function remoteMarkdown(remote, top) {
  /** @type {string[]} */
  const rows = [];
  const add = (role, label, value, noteText = "") => {
    rows.push(tr([span(role, label), `${span(role, value)}${noteText ? ` ${span("note", noteText)}` : ""}`]));
  };
  const fresh = remote.host === "github" ? "hourly" : "stale";
  const raw = remote.reported ? remote.reported.raw.toLocaleString("en-US") : "n/a";
  const unit = remote.reported ? remote.reported.unit : "B";
  rows.push(tr([
    span("remote", "Git repo size"),
    `${span("remote", remote.gitRepoBytes == null ? "—" : formatBytes(remote.gitRepoBytes))} ${span("warn", fresh)} ${span("note", `API returned ${raw} ${unit}. May be stale.`)}`,
  ]));
  if (remote.treeBytes == null) {
    add("note", "Tree size", "—", "GitLab tree listings have no byte sizes.");
  } else if (remote.treeTruncated) {
    rows.push(tr([
      span("warn", "Tree size"),
      `${span("warn", formatBytes(remote.treeBytes))} ${span("warn", "floor")} ${span("note", "listing truncated at 100,000 entries")}`,
    ]));
  } else {
    add("remote", "Tree size", formatBytes(remote.treeBytes), `raw blob bytes at ${remote.ref}`);
  }
  if (remote.aboveTipBytes != null) {
    add("remote", "Above the tip", formatBytes(remote.aboveTipBytes), "guide only. Host storage is packed. The tree sum is raw.");
  }
  if (remote.lfsBytes != null) {
    const quota = remote.lfsQuotaBytes != null ? `of ${formatBytes(remote.lfsQuotaBytes)} quota. ` : "";
    add("remote", "LFS", formatBytes(remote.lfsBytes), `${quota}Not inside git repo size.`);
  }
  if (remote.projectStorageBytes != null) {
    add("note", "Project storage", formatBytes(remote.projectStorageBytes), "repo + LFS + wiki + artifacts + packages. Not the git size.");
  }
  add("note", "Untracked", "—", "not stored on the remote");
  add("note", "Ignored", "—", "not stored on the remote");
  if (remote.treeTruncated == null) add("note", "Tree listing", "unavailable");
  else if (remote.treeTruncated) add("warn", "Tree listing", "truncated");
  else add("tracked", "Tree listing", "complete");

  /** @type {string[]} */
  const blocks = [h3("Remote"), table(rows.join("\n"))];
  if (remote.host === "github") {
    blocks.push(
      h3(`Top remote paths ${span("note", String(top))}`),
      table(remote.topPaths.map((entry) => {
        const role = entry.limit === "reject" ? "reject" : entry.limit === "warn" ? "warn" : "remote";
        const flag = entry.limit === "ok" ? "" : ` ${span(role, entry.limit)}`;
        return tr([span(role, formatBytes(entry.bytes)), `${span("path", entry.path)}${flag}`]);
      }).join("\n")),
    );
  }
  return blocks.join("\n\n");
}
