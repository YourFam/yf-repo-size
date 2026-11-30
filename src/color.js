/** Console ANSI and the matching markdown hex. Roles match the sample palette. */

export const HEX = {
  title: "#4fd2ff",
  headline: "#ffffff",
  path: "#7ee0ff",
  git: "#d18bff",
  tracked: "#3dd68c",
  untracked: "#e6c84c",
  ignored: "#9aa0a6",
  remote: "#7aa2ff",
  warn: "#e6c84c",
  reject: "#ff6b6b",
  deleted: "#ff6b6b",
  note: "#8a8a8a",
};

const ANSI = {
  title: "\x1b[1m\x1b[38;2;79;210;255m",
  headline: "\x1b[1m\x1b[38;2;255;255;255m",
  path: "\x1b[38;2;126;224;255m",
  git: "\x1b[38;2;209;139;255m",
  tracked: "\x1b[38;2;61;214;140m",
  untracked: "\x1b[38;2;230;200;76m",
  ignored: "\x1b[38;2;154;160;166m",
  remote: "\x1b[38;2;122;162;255m",
  warn: "\x1b[38;2;230;200;76m",
  reject: "\x1b[38;2;255;107;107m",
  deleted: "\x1b[38;2;255;107;107m",
  note: "\x1b[38;2;138;138;138m",
};

const RESET = "\x1b[0m";

/**
 * @param {boolean} enabled
 * @param {keyof typeof HEX} role
 * @param {string} text
 */
export function paint(enabled, role, text) {
  const value = String(text ?? "");
  if (!enabled || value === "") return value;
  return ANSI[role] + value + RESET;
}

/**
 * @param {string} text
 */
export function escapeHtml(text) {
  return String(text)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

/**
 * Colored span. `--no-color` does not strip these. The markdown file stays colored.
 * @param {keyof typeof HEX} role
 * @param {string} text
 * @param {string} [extraStyle] css after the color, without a leading semicolon
 */
export function span(role, text, extraStyle = "") {
  const value = String(text ?? "");
  if (value === "") return "";
  const style = extraStyle ? `color:${HEX[role]};${extraStyle}` : `color:${HEX[role]}`;
  return `<span style="${style}">${escapeHtml(value)}</span>`;
}
