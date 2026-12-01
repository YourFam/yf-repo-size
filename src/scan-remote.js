import { CliError } from "./errors.js";
import { fileLimit } from "./report.js";

/**
 * @typedef {object} ParsedRemote
 * @property {"github" | "gitlab" | "other"} hostKind
 * @property {"github" | "gitlab"} [host]
 * @property {string} [slug]
 * @property {string} [owner]
 * @property {string} [repo]
 * @property {string} [projectPath]
 * @property {string} [apiBase]
 * @property {boolean} [selfManaged]
 * @property {string} [raw]
 */

/**
 * @param {string} input
 * @returns {ParsedRemote}
 */
export function parseRemoteTarget(input) {
  let text = String(input).trim();
  if (!text) return { hostKind: "other", raw: input };

  const scp = text.match(/^git@([^:]+):(.+)$/);
  if (scp) return fromHost(scp[1], scp[2]);

  if (text.includes("://")) {
    let url;
    try {
      url = new URL(text);
    } catch {
      return { hostKind: "other", raw: input };
    }
    return fromHost(url.hostname, url.pathname);
  }

  text = text.replace(/\.git$/i, "");
  const parts = text.split("/").filter(Boolean);
  if (parts.length >= 2 && parts[0].toLowerCase().replace(/^www\./, "") === "github.com") {
    return fromHost("github.com", parts.slice(1).join("/"));
  }
  if (parts.length >= 2 && parts[0].toLowerCase() === "gitlab.com") {
    return fromHost("gitlab.com", parts.slice(1).join("/"));
  }
  if (parts.length >= 2 && parts[0].includes(".")) {
    return fromHost(parts[0], parts.slice(1).join("/"));
  }
  if (parts.length === 2 && parts.every(isSlug)) return fromHost("github.com", text);
  return { hostKind: "other", raw: input };
}

/**
 * @param {string} part
 */
function isSlug(part) {
  return /^[\w.-]+$/.test(part);
}

/**
 * @param {string} host
 * @param {string} projectPath
 * @returns {ParsedRemote}
 */
function fromHost(host, projectPath) {
  const cleanedHost = host.toLowerCase().replace(/^www\./, "");
  const cleanedPath = projectPath.replace(/^\/+|\/+$/g, "").replace(/\.git$/i, "");
  if (!cleanedPath) return { hostKind: "other", raw: `${host}/${projectPath}` };

  if (cleanedHost === "github.com") {
    const [owner, repo, extra] = cleanedPath.split("/");
    if (!owner || !repo || extra || !isSlug(owner) || !isSlug(repo)) {
      return { hostKind: "other", raw: `${cleanedHost}/${cleanedPath}` };
    }
    return {
      hostKind: "github",
      host: "github",
      slug: `github.com/${owner}/${repo}`,
      owner,
      repo,
    };
  }

  if (cleanedHost === "gitlab.com" || cleanedHost.includes("gitlab")) {
    return {
      hostKind: "gitlab",
      host: "gitlab",
      slug: `${cleanedHost}/${cleanedPath}`,
      projectPath: cleanedPath,
      apiBase: `https://${cleanedHost}/api/v4`,
      selfManaged: cleanedHost !== "gitlab.com",
    };
  }

  return { hostKind: "other", raw: `${cleanedHost}/${cleanedPath}`, slug: `${cleanedHost}/${cleanedPath}` };
}

/**
 * GitHub and GitLab both answer 404 for a private project when no token is sent.
 * @param {number} status
 * @param {string} slug
 * @param {boolean} hasToken
 */
function hostError(status, slug, hasToken) {
  if (status === 401 || status === 403) {
    return new CliError(
      `Host refused access to ${slug}. Set GITHUB_TOKEN or GITLAB_TOKEN for a private repository.\nSee yf-repo-size --help`,
    );
  }
  if (status === 404) {
    const hint = hasToken
      ? "The token cannot see this repository, or it does not exist."
      : "Private repositories return 404 without a token. Set GITHUB_TOKEN or GITLAB_TOKEN.";
    return new CliError(`Repository not found: ${slug}.\n${hint}\nSee yf-repo-size --help`);
  }
  return new CliError(`Host API failure (${status}) for ${slug}.\nSee yf-repo-size --help`);
}

/**
 * @param {typeof fetch} fetchImpl
 * @param {string} url
 * @param {Record<string, string>} headers
 * @param {string} slug
 * @param {boolean} hasToken
 */
async function getJson(fetchImpl, url, headers, slug, hasToken) {
  let response;
  try {
    response = await fetchImpl(url, { headers });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new CliError(`Host API failure: ${message}\nSee yf-repo-size --help`);
  }
  if (!response.ok) throw hostError(response.status, slug, hasToken);
  return response.json();
}

/**
 * @param {string | undefined} token
 */
function githubHeaders(token) {
  /** @type {Record<string, string>} */
  const headers = {
    Accept: "application/vnd.github+json",
    "User-Agent": "yf-repo-size",
    "X-GitHub-Api-Version": "2022-11-28",
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  return headers;
}

/**
 * @param {string | undefined} token
 */
function gitlabHeaders(token) {
  /** @type {Record<string, string>} */
  const headers = { Accept: "application/json" };
  if (token) headers["PRIVATE-TOKEN"] = token;
  return headers;
}

/**
 * @param {ParsedRemote} target
 * @param {object} options
 * @param {string} [options.ref]
 * @param {number} [options.top]
 * @param {string} [options.githubToken]
 * @param {string} [options.gitlabToken]
 * @param {typeof fetch} [options.fetch]
 */
export async function scanRemote(target, options = {}) {
  if (target.hostKind === "other") {
    return {
      remote: null,
      warnings: [
        {
          code: "host-unsupported",
          message: `This host has no size API${target.raw ? ` (${target.raw})` : ""}. Clone to measure.`,
        },
      ],
    };
  }
  const fetchImpl = options.fetch ?? globalThis.fetch;
  const top = options.top ?? 10;
  if (target.hostKind === "gitlab") return scanGitlab(target, { ...options, fetch: fetchImpl, top });
  return scanGithub(target, { ...options, fetch: fetchImpl, top });
}

/**
 * @param {ParsedRemote} target
 * @param {{ ref?: string, top: number, githubToken?: string, fetch: typeof fetch }} options
 */
async function scanGithub(target, options) {
  const headers = githubHeaders(options.githubToken);
  const slug = /** @type {string} */ (target.slug);
  const repoUrl = `https://api.github.com/repos/${target.owner}/${target.repo}`;
  const repo = await getJson(options.fetch, repoUrl, headers, slug, Boolean(options.githubToken));
  if (typeof repo.size !== "number") {
    throw new CliError(`Host API failure: GitHub did not return a size for ${slug}.\nSee yf-repo-size --help`);
  }
  const ref = options.ref || repo.default_branch || "HEAD";
  const treeUrl = `${repoUrl}/git/trees/${encodeURIComponent(ref)}?recursive=1`;
  /** @type {import("./report.js").Warning[]} */
  const warnings = [];
  let treeBytes = 0;
  /** @type {Array<{ path: string, bytes: number, limit: import("./report.js").LimitMark }>} */
  let topPaths = [];
  let treeTruncated = false;
  try {
    const tree = await getJson(options.fetch, treeUrl, headers, slug, Boolean(options.githubToken));
    const blobs = Array.isArray(tree.tree)
      ? tree.tree.filter((entry) => entry && entry.type === "blob" && typeof entry.size === "number")
      : [];
    treeBytes = blobs.reduce((sum, entry) => sum + entry.size, 0);
    treeTruncated = Boolean(tree.truncated);
    topPaths = blobs
      .map((entry) => ({
        path: String(entry.path).replaceAll("\\", "/"),
        bytes: entry.size,
        limit: fileLimit(entry.size, "github"),
      }))
      .sort((a, b) => b.bytes - a.bytes || (a.path < b.path ? -1 : 1))
      .slice(0, options.top);
    if (treeTruncated) {
      warnings.push({
        code: "tree-truncated",
        message: "GitHub tree listing was truncated. Tree size is a floor.",
      });
    }
  } catch (err) {
    if (err instanceof CliError && /not found/i.test(err.message)) {
      treeBytes = 0;
      warnings.push({
        code: "remote-tree-missing",
        message: "GitHub has no tree for this ref yet. Tree size is 0.",
      });
    } else {
      throw err;
    }
  }

  const gitRepoBytes = repo.size * 1024;
  return {
    warnings,
    remote: {
      host: "github",
      slug,
      ref,
      gitRepoBytes,
      reported: { raw: repo.size, unit: "KB" },
      stale: true,
      treeBytes,
      treeTruncated,
      aboveTipBytes: gitRepoBytes - treeBytes,
      lfsBytes: null,
      lfsQuotaBytes: null,
      projectStorageBytes: null,
      untracked: null,
      ignored: null,
      topPaths,
    },
  };
}

/**
 * @param {ParsedRemote} target
 * @param {{ ref?: string, top: number, gitlabToken?: string, fetch: typeof fetch }} options
 */
async function scanGitlab(target, options) {
  const slug = /** @type {string} */ (target.slug);
  const project = encodeURIComponent(/** @type {string} */ (target.projectPath));
  const url = `${target.apiBase}/projects/${project}?statistics=true`;
  const body = await getJson(options.fetch, url, gitlabHeaders(options.gitlabToken), slug, Boolean(options.gitlabToken));
  const stats = body.statistics;
  if (!stats || typeof stats.repository_size !== "number") {
    throw new CliError(`Host API failure: GitLab did not return statistics for ${slug}.\nSee yf-repo-size --help`);
  }
  /** @type {import("./report.js").Warning[]} */
  const warnings = [
    {
      code: "gitlab-tree-has-no-sizes",
      message: "GitLab tree listings have no byte sizes. Tree size and top paths are omitted.",
    },
  ];
  if (target.selfManaged) {
    warnings.push({
      code: "gitlab-self-managed-limit",
      message: "This GitLab instance may use a different push limit. v1 uses the gitlab.com Free default of 100 MiB.",
    });
  }
  return {
    warnings,
    remote: {
      host: "gitlab",
      slug,
      ref: options.ref || body.default_branch || "HEAD",
      gitRepoBytes: stats.repository_size,
      reported: { raw: stats.repository_size, unit: "B" },
      stale: true,
      treeBytes: null,
      treeTruncated: null,
      aboveTipBytes: null,
      lfsBytes: typeof stats.lfs_objects_size === "number" ? stats.lfs_objects_size : null,
      lfsQuotaBytes: null,
      projectStorageBytes: typeof stats.storage_size === "number" ? stats.storage_size : null,
      untracked: null,
      ignored: null,
      topPaths: [],
    },
  };
}
