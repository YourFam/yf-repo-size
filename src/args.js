import { paint } from "./color.js";
import { CliError } from "./errors.js";

/**
 * @typedef {object} ParsedArgs
 * @property {boolean} help
 * @property {boolean} version
 * @property {boolean} json
 * @property {boolean} short
 * @property {boolean} noColor
 * @property {string | null} md
 * @property {string | null} remote
 * @property {string | null} ref
 * @property {number} top
 * @property {"capped" | "full" | "off"} history
 * @property {string | null} target
 */

const HELP_TAIL = "See yf-repo-size --help";

/**
 * @param {string} message
 */
function usage(message) {
  const text = message.endsWith(HELP_TAIL) ? message : `${message}\n${HELP_TAIL}`;
  throw new CliError(text);
}

/**
 * `--version` / `-V` wins over every other flag, including a bad `--top`.
 * `--help` / `-h` also skips validation so help can always print.
 * @param {string[]} argv process.argv
 * @returns {ParsedArgs}
 */
export function parseArgs(argv) {
  const args = argv.slice(2);
  if (args.includes("--version") || args.includes("-V")) {
    return base({ version: true });
  }
  if (args.includes("--help") || args.includes("-h")) {
    return base({ help: true });
  }

  let json = false;
  let short = false;
  let noColor = false;
  /** @type {string | null} */
  let md = null;
  /** @type {string | null} */
  let remote = null;
  /** @type {string | null} */
  let ref = null;
  /** @type {number} */
  let top = 10;
  /** @type {"capped" | "full" | "off"} */
  let history = "capped";
  /** @type {string | null} */
  let target = null;
  let sawHistory = false;

  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    const eq = a.startsWith("--") ? a.indexOf("=") : -1;
    const flag = eq === -1 ? a : a.slice(0, eq);
    const inline = eq === -1 ? null : a.slice(eq + 1);

    const take = (name) => {
      if (inline != null) {
        if (inline === "") usage(`${name} needs a value`);
        return inline;
      }
      const next = args[i + 1];
      if (next == null || next.startsWith("-")) usage(`${name} needs a value`);
      i += 1;
      return next;
    };

    if (flag === "--json") {
      if (inline != null) usage(`Unknown flag: ${a}`);
      json = true;
    } else if (flag === "--short") {
      if (inline != null) usage(`Unknown flag: ${a}`);
      short = true;
    } else if (flag === "--no-color") {
      if (inline != null) usage(`Unknown flag: ${a}`);
      noColor = true;
    } else if (flag === "--no-history") {
      if (inline != null) usage(`Unknown flag: ${a}`);
      if (sawHistory && history !== "off") {
        usage("Use either --no-history or --full-history, not both");
      }
      history = "off";
      sawHistory = true;
    } else if (flag === "--full-history") {
      if (inline != null) usage(`Unknown flag: ${a}`);
      if (sawHistory && history !== "full") {
        usage("Use either --no-history or --full-history, not both");
      }
      history = "full";
      sawHistory = true;
    } else if (flag === "--md") {
      const value = inline != null ? inline : args[i + 1];
      if (value == null || value.startsWith("-")) {
        usage("--md needs a file path\nexample: yf-repo-size --md .\\size.md");
      }
      if (inline == null) i += 1;
      md = value;
    } else if (flag === "--remote") {
      remote = take("--remote");
    } else if (flag === "--ref") {
      ref = take("--ref");
    } else if (flag === "--top") {
      const raw = inline != null ? inline : args[i + 1];
      if (raw == null || raw.startsWith("-")) usage("--top needs a whole number");
      if (inline == null) i += 1;
      if (!/^[1-9]\d*$/.test(raw)) {
        usage("--top must be a whole number greater than 0\nexample: yf-repo-size --top 10");
      }
      top = Number(raw);
    } else if (flag.startsWith("-")) {
      usage(`Unknown flag: ${a}`);
    } else if (target == null) {
      target = a;
    } else {
      usage(`Unexpected argument: ${a}`);
    }
  }

  return {
    help: false,
    version: false,
    json,
    short,
    noColor,
    md,
    remote,
    ref,
    top,
    history,
    target,
  };
}

/**
 * @param {Partial<ParsedArgs>} patch
 * @returns {ParsedArgs}
 */
function base(patch) {
  return {
    help: false,
    version: false,
    json: false,
    short: false,
    noColor: false,
    md: null,
    remote: null,
    ref: null,
    top: 10,
    history: "capped",
    target: null,
    ...patch,
  };
}

/**
 * @param {{ color?: boolean }} [opts]
 */
export function helpText(opts = {}) {
  const color = Boolean(opts.color);
  const title = (text) => paint(color, "title", text);
  const flag = (text) => paint(color, "path", text);
  const note = (text) => paint(color, "note", text);

  const row = (name, desc) => `  ${flag(name.padEnd(18))} ${note(desc)}`;

  return [
    `${title("yf-repo-size")} ${note("— where the bytes of a repository live")}`,
    "",
    title("Usage"),
    `  ${title("yf-repo-size")} ${note("[path | owner/repo | url]")} ${note("[options]")}`,
    "",
    title("Options"),
    row("--remote <target>", "remote half, with a local path. Default: origin"),
    row("--ref <name>", "branch, tag, or commit for the remote tree. Default: host default"),
    row("--top <n>", "length of each top list. Default: 10"),
    row("--md <path>", "write the colored report to this markdown file"),
    row("--json", "JSON on stdout, raw bytes, no color"),
    row("--short", "four local lines and four remote lines"),
    row("--no-color", "plain console text. The markdown file stays colored"),
    row("--no-history", "skip the history blob list"),
    row("--full-history", "scan history with no object or time cap"),
    row("--help, -h", "show this help"),
    row("--version, -V", "print the version"),
    "",
    title("Environment"),
    row("GITHUB_TOKEN", "private GitHub repo. Fine-grained PAT, Contents: Read"),
    `    ${note("https://github.com/settings/personal-access-tokens")}`,
    `    ${note("A classic token with the repo scope also works.")}`,
    row("GITLAB_TOKEN", "private GitLab project, including self-managed. read_api"),
    `    ${note("https://gitlab.com/-/user_settings/personal_access_tokens")}`,
    `    ${note("On a self-managed host, create the token on that instance.")}`,
    `    ${note("Set the variable in the shell. There is no token flag.")}`,
  ].join("\n");
}
