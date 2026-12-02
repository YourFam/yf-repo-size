import { readFileSync } from "node:fs";
import { mkdir, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { helpText, parseArgs } from "./args.js";
import { paint } from "./color.js";
import { CliError } from "./errors.js";
import { formatConsole } from "./format-console.js";
import { formatMarkdown } from "./format-md.js";
import { defaultGit, scanLocal } from "./scan-local.js";
import { parseRemoteTarget, scanRemote } from "./scan-remote.js";

const pkg = JSON.parse(
  readFileSync(
    path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "package.json"),
    "utf8",
  ),
);

export const version = pkg.version;

export const HISTORY_MAX_OBJECTS = 2_000_000;
export const HISTORY_TIMEOUT_MS = 60_000;
export const WALK_TIMEOUT_MS = 5 * 60 * 1000;

function defaultDeps() {
  return {
    cwd: process.cwd(),
    version,
    env: process.env,
    stdout: process.stdout,
    stderr: process.stderr,
    log: (msg) => console.log(msg),
    err: (msg) => console.error(msg),
    git: defaultGit,
    fetch: globalThis.fetch,
  };
}

/**
 * @param {string | null | undefined} target
 * @param {string} cwd
 * @param {{ stat?: typeof stat }} [fsLike]
 */
async function classifyTarget(target, cwd, fsLike) {
  if (target == null || target === "" || target === ".") {
    return { kind: "local", path: path.resolve(cwd) };
  }
  const candidate = path.resolve(cwd, target);
  try {
    const st = fsLike?.stat ? await fsLike.stat(candidate) : await stat(candidate);
    if (st.isDirectory()) return { kind: "local", path: candidate };
    if (st.isFile()) {
      throw new CliError(`Not a directory: ${target}\nSee yf-repo-size --help`);
    }
  } catch (err) {
    if (err instanceof CliError) throw err;
    if (err && err.code !== "ENOENT") {
      throw new CliError(`Cannot read ${target}.\nSee yf-repo-size --help`);
    }
  }

  const remote = parseRemoteTarget(target);
  if (remote.hostKind === "github" || remote.hostKind === "gitlab") {
    return { kind: "remote", remote };
  }
  if (/^[A-Za-z]:[\\/]/.test(target) || target.startsWith(".") || target.startsWith("/") || target.startsWith("\\") || target.includes("\\")) {
    throw new CliError(`Path not found: ${target}\nSee yf-repo-size --help`);
  }
  if (target.includes("://") || target.startsWith("git@") || (target.includes("/") && target.split("/")[0].includes("."))) {
    return { kind: "remote", remote };
  }
  throw new CliError(`Not a path or a repository: ${target}\nSee yf-repo-size --help`);
}

/**
 * @param {string | null | undefined} target
 * @param {object} [options]
 * @returns {Promise<import("./report.js").RepoSizeReport>}
 */
export async function findRepoSize(target, options = {}) {
  const top = options.top ?? 10;
  if (!Number.isInteger(top) || top < 1) {
    throw new CliError("--top must be a whole number greater than 0\nSee yf-repo-size --help");
  }
  const history = options.history ?? "capped";
  if (history !== "capped" && history !== "full" && history !== "off") {
    throw new CliError("history must be capped, full, or off.\nSee yf-repo-size --help");
  }

  const cwd = options.cwd ?? process.cwd();
  const git = options.git ?? defaultGit;
  const fetchImpl = options.fetch ?? globalThis.fetch;
  const env = options.env ?? process.env;
  const githubToken = options.githubToken !== undefined ? options.githubToken : env.GITHUB_TOKEN;
  const gitlabToken = options.gitlabToken !== undefined ? options.gitlabToken : env.GITLAB_TOKEN;
  const where = await classifyTarget(target, cwd, options.fs);

  if (where.kind === "remote") {
    const scanned = await scanRemote(where.remote, {
      ref: options.ref,
      top,
      githubToken,
      gitlabToken,
      fetch: fetchImpl,
    });
    return {
      schemaVersion: 1,
      top,
      local: null,
      remote: scanned.remote,
      warnings: scanned.warnings,
    };
  }

  /** @type {import("./report.js").Warning[]} */
  const warnings = [];
  let remoteInput = options.remote || null;
  let limitRule = "github";
  /** @type {import("./scan-remote.js").ParsedRemote | null} */
  let parsedRemote = null;

  if (!remoteInput) {
    const inside = await git(["rev-parse", "--is-inside-work-tree"], { cwd: where.path });
    if (!inside.missing && inside.code === 0 && inside.stdout.trim() === "true") {
      const origin = await git(["remote", "get-url", "origin"], { cwd: where.path });
      if (!origin.missing && origin.code === 0 && origin.stdout.trim()) remoteInput = origin.stdout.trim();
      else {
        warnings.push({
          code: "no-origin",
          message: "No origin remote. Remote size was not measured.",
        });
      }
    }
  }

  if (remoteInput) {
    parsedRemote = parseRemoteTarget(remoteInput);
    if (parsedRemote.hostKind === "gitlab") limitRule = "gitlab.com";
    if (parsedRemote.hostKind === "other") {
      warnings.push({
        code: "host-unsupported",
        message: `This host has no size API (${remoteInput}). Clone to measure.`,
      });
      parsedRemote = null;
    }
  }

  const localScan = await scanLocal(where.path, {
    git,
    fs: options.fs,
    top,
    history,
    historyMaxObjects: options.historyMaxObjects ?? HISTORY_MAX_OBJECTS,
    historyTimeoutMs: options.historyTimeoutMs ?? HISTORY_TIMEOUT_MS,
    walkTimeoutMs: options.walkTimeoutMs ?? WALK_TIMEOUT_MS,
    limitRule,
  });
  warnings.push(...localScan.warnings);

  let remote = null;
  if (parsedRemote) {
    try {
      const scanned = await scanRemote(parsedRemote, {
        ref: options.ref,
        top,
        githubToken,
        gitlabToken,
        fetch: fetchImpl,
      });
      remote = scanned.remote;
      warnings.push(...scanned.warnings);
    } catch (err) {
      if (!(err instanceof CliError)) throw err;
      const detail = err.message
        .split("\n")
        .filter((line) => line !== "See yf-repo-size --help")
        .join(" ");
      warnings.push({
        code: "remote-unavailable",
        message: `${detail} Remote size was not measured.`,
      });
    }
  }

  return {
    schemaVersion: 1,
    top,
    local: localScan.local,
    remote,
    warnings,
  };
}

/**
 * @param {string} message
 * @param {boolean} color
 */
export function formatCliError(message, color) {
  const lines = message.split("\n");
  const first = lines[0].startsWith("error:") ? lines[0] : `error: ${lines[0]}`;
  return [paint(color, "reject", first), ...lines.slice(1).map((line) => paint(color, "reject", line))].join("\n");
}

/**
 * @param {string[]} argv
 * @param {Partial<ReturnType<typeof defaultDeps>> & { findRepoSize?: typeof findRepoSize, platform?: NodeJS.Platform }} [overrides]
 * @returns {Promise<number>}
 */
export async function main(argv, overrides = {}) {
  const deps = { ...defaultDeps(), ...overrides };
  const args = parseArgs(argv);
  const color = !args.noColor && Boolean(deps.stdout && deps.stdout.isTTY);

  if (args.version) {
    deps.log(deps.version);
    return 0;
  }
  if (args.help) {
    deps.log(helpText({ color }));
    return 0;
  }

  const scan = deps.findRepoSize ?? findRepoSize;
  const report = await scan(args.target, {
    remote: args.remote,
    ref: args.ref,
    top: args.top,
    history: args.history,
    cwd: deps.cwd,
    env: deps.env,
    git: deps.git,
    fetch: deps.fetch,
    fs: deps.fs,
  });

  const writeOut = (text) => {
    if (deps.stdout && typeof deps.stdout.write === "function") deps.stdout.write(text);
    else deps.log(text);
  };
  if (args.json) writeOut(`${JSON.stringify(report, null, 2)}\n`);
  else writeOut(`${formatConsole(report, { color, platform: deps.platform ?? process.platform, short: args.short })}\n`);

  if (args.md) {
    const mdPath = path.resolve(deps.cwd, args.md);
    try {
      await mkdir(path.dirname(mdPath), { recursive: true });
      await writeFile(mdPath, formatMarkdown(report), "utf8");
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      throw new CliError(`Cannot write --md file: ${args.md}\n${detail}\nSee yf-repo-size --help`);
    }
    const wroteColor = !args.noColor && Boolean((args.json ? deps.stderr : deps.stdout)?.isTTY);
    const line = `${paint(wroteColor, "note", "wrote")}  ${paint(wroteColor, "path", mdPath)}\n`;
    const sink = args.json ? deps.stderr : deps.stdout;
    if (sink && typeof sink.write === "function") sink.write(line);
    else deps.err(line.trimEnd());
  }
  return 0;
}

/**
 * @param {string[]} argv
 */
export async function run(argv) {
  try {
    const code = await main(argv);
    process.exit(typeof code === "number" ? code : 0);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const noColor = argv.includes("--no-color") || !process.stderr.isTTY;
    console.error(formatCliError(message, !noColor));
    process.exit(err instanceof CliError ? err.exitCode : 1);
  }
}
