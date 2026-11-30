import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { helpText, parseArgs } from "./args.js";
import { paint } from "./color.js";
import { CliError } from "./errors.js";

const pkg = JSON.parse(
  readFileSync(
    path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "package.json"),
    "utf8",
  ),
);

export const version = pkg.version;

function defaultDeps() {
  return {
    cwd: process.cwd(),
    version,
    env: process.env,
    stdout: process.stdout,
    stderr: process.stderr,
    log: (msg) => console.log(msg),
    err: (msg) => console.error(msg),
  };
}

/**
 * @param {string} message
 * @param {boolean} color
 */
export function formatCliError(message, color) {
  const lines = message.split("\n");
  const first = lines[0].startsWith("error:") ? lines[0] : `error: ${lines[0]}`;
  return [paint(color, "reject", first), ...lines.slice(1).map((line) => paint(color, "reject", line))].join(
    "\n",
  );
}

/**
 * @param {string[]} argv
 * @param {Partial<ReturnType<typeof defaultDeps>> & { findRepoSize?: Function }} [overrides]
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

  if (typeof deps.findRepoSize !== "function") {
    throw new CliError(`Scanner is not wired.\n${"See yf-repo-size --help"}`);
  }
  await deps.findRepoSize(args.target, args);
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
