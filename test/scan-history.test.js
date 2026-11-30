import assert from "node:assert/strict";
import { test } from "node:test";
import { scanHistory } from "../src/scan-history.js";

/**
 * @param {string[]} records
 * @param {Record<string, number>} sizes
 */
function fakeGit(records, sizes) {
  let calls = 0;
  return async (args, opts = {}) => {
    calls += 1;
    if (args[0] === "rev-list") {
      return {
        code: 0,
        stdout: `${records.join("\0")}\0`,
        stderr: "",
        missing: false,
        timedOut: false,
        truncated: false,
      };
    }
    if (args[0] === "cat-file") {
      const shas = String(opts.input || "").split("\n").filter(Boolean);
      const stdout = shas
        .map((sha) => `${sha} blob ${sizes[sha] ?? 0}`)
        .join("\n");
      return { code: 0, stdout: `${stdout}\n`, stderr: "", missing: false };
    }
    throw new Error(`unexpected git ${args.join(" ")}`);
  };
}

test("history cap sets history.partial and does not throw", async () => {
  const records = [];
  /** @type {Record<string, number>} */
  const sizes = {};
  for (let i = 0; i < 5; i++) {
    const sha = `${"a".repeat(39)}${i}`;
    records.push(`${sha} path-${i}.bin`);
    sizes[sha] = (i + 1) * 100;
  }
  records.push(`${"b".repeat(40)}`);
  const git = fakeGit(records, sizes);
  const result = await scanHistory({
    git,
    cwd: ".",
    top: 10,
    mode: "capped",
    tracked: new Set(["path-1.bin"]),
    maxObjects: 3,
    timeoutMs: 1000,
  });
  assert.equal(result.history.partial, true);
  assert.equal(result.history.mode, "capped");
  assert.equal(result.history.objectsScanned, 3);
  assert.equal(result.warnings[0].code, "history-partial");
  assert.ok(result.historyBlobs.length <= 3);
  assert.equal(result.historyBlobs[0].path, "path-2.bin");
  assert.equal(result.historyBlobs[0].bytes, 300);
  assert.equal(result.historyBlobs[0].inTree, false);
  const inTree = result.historyBlobs.find((blob) => blob.path === "path-1.bin");
  assert.equal(inTree.inTree, true);
});

test("--no-history does not call git", async () => {
  let calls = 0;
  const git = async () => {
    calls += 1;
    return { code: 0, stdout: "", stderr: "", missing: false };
  };
  const result = await scanHistory({
    git,
    cwd: ".",
    top: 10,
    mode: "off",
    tracked: new Set(),
  });
  assert.equal(calls, 0);
  assert.equal(result.history.mode, "off");
  assert.equal(result.history.partial, false);
  assert.deepEqual(result.historyBlobs, []);
});
