import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { main, version } from "../src/index.js";

const root = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
const alias = JSON.parse(readFileSync(new URL("../alias/package.json", import.meta.url), "utf8"));

test("the three version strings are equal", () => {
  assert.equal(root.version, "0.1.0");
  assert.equal(alias.version, root.version);
  assert.equal(alias.dependencies["@yourfam/yf-repo-size"], root.version);
  assert.equal(version, root.version);
});

test("--version and -V print the root package version and do not scan", async () => {
  for (const flag of ["--version", "-V"]) {
    const lines = [];
    let called = false;
    const code = await main(["node", "yf-repo-size", flag, "--top", "0"], {
      log: (msg) => lines.push(msg),
      stdout: { isTTY: false, write() {} },
      findRepoSize: async () => {
        called = true;
        return {};
      },
    });
    assert.equal(code, 0, flag);
    assert.equal(called, false, flag);
    assert.deepEqual(lines, [root.version]);
  }
});

test("--help exits 0 and does not scan", async () => {
  const lines = [];
  let called = false;
  const code = await main(["node", "yf-repo-size", "--help"], {
    log: (msg) => lines.push(msg),
    stdout: { isTTY: false, write() {} },
    findRepoSize: async () => {
      called = true;
      return {};
    },
  });
  assert.equal(code, 0);
  assert.equal(called, false);
  assert.match(lines.join("\n"), /--full-history/);
});
