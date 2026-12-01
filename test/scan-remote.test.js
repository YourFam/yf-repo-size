import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { test } from "node:test";
import { CliError } from "../src/errors.js";
import { formatConsole } from "../src/format-console.js";
import { findRepoSize } from "../src/index.js";
import { parseRemoteTarget, scanRemote } from "../src/scan-remote.js";

test("parseRemoteTarget recognizes GitHub, GitLab, and unknown hosts", () => {
  const github = parseRemoteTarget("acme/webapp");
  assert.equal(github.hostKind, "github");
  assert.equal(github.slug, "github.com/acme/webapp");

  const url = parseRemoteTarget("git@github.com:acme/webapp.git");
  assert.equal(url.owner, "acme");
  assert.equal(url.repo, "webapp");

  const gitlab = parseRemoteTarget("https://gitlab.com/group/sub/proj.git");
  assert.equal(gitlab.hostKind, "gitlab");
  assert.equal(gitlab.projectPath, "group/sub/proj");
  assert.equal(gitlab.selfManaged, false);

  const managed = parseRemoteTarget("https://gitlab.example.com/group/proj");
  assert.equal(managed.selfManaged, true);
  assert.equal(managed.apiBase, "https://gitlab.example.com/api/v4");

  assert.equal(parseRemoteTarget("https://bitbucket.org/acme/app").hostKind, "other");
});

test("GitLab statistics map onto the remote report and the tree stays empty", async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    assert.match(url, /\/projects\/group%2Fsub%2Fproj\?statistics=true$/);
    assert.equal(init.headers["PRIVATE-TOKEN"], "secret-token");
    return {
      ok: true,
      status: 200,
      async json() {
        return {
          default_branch: "main",
          statistics: {
            repository_size: 1000,
            lfs_objects_size: 2000,
            storage_size: 9000,
          },
        };
      },
    };
  };

  const target = parseRemoteTarget("https://gitlab.com/group/sub/proj");
  const { remote, warnings } = await scanRemote(target, {
    fetch: fetchImpl,
    gitlabToken: "secret-token",
    top: 10,
  });

  assert.equal(calls.length, 1);
  assert.equal(remote.gitRepoBytes, 1000);
  assert.equal(remote.lfsBytes, 2000);
  assert.equal(remote.projectStorageBytes, 9000);
  assert.equal(remote.treeBytes, null);
  assert.equal(remote.treeTruncated, null);
  assert.equal(remote.aboveTipBytes, null);
  assert.deepEqual(remote.topPaths, []);
  assert.equal(remote.stale, true);
  assert.deepEqual(remote.reported, { raw: 1000, unit: "B" });
  assert.equal(remote.ref, "main");
  assert.equal(remote.untracked, null);
  assert.equal(remote.ignored, null);
  assert.ok(warnings.some((warning) => warning.code === "gitlab-tree-has-no-sizes"));
  assert.equal(JSON.stringify({ remote, warnings }).includes("secret-token"), false);
});

test("GitHub size is kilobytes and the tree sum is raw blob bytes", async () => {
  const fetchImpl = async (url) => {
    if (url.endsWith("/repos/acme/webapp")) {
      return {
        ok: true,
        status: 200,
        async json() {
          return { size: 624640, default_branch: "main" };
        },
      };
    }
    assert.match(url, /\/git\/trees\/main\?recursive=1$/);
    return {
      ok: true,
      status: 200,
      async json() {
        return {
          truncated: true,
          tree: [
            { path: "src", type: "tree" },
            { path: "design/archive.zip", type: "blob", size: 200 },
            { path: "README.md", type: "blob", size: 50 },
          ],
        };
      },
    };
  };

  const { remote, warnings } = await scanRemote(parseRemoteTarget("acme/webapp"), {
    fetch: fetchImpl,
    top: 10,
  });
  assert.equal(remote.gitRepoBytes, 624640 * 1024);
  assert.equal(remote.treeBytes, 250);
  assert.equal(remote.aboveTipBytes, remote.gitRepoBytes - 250);
  assert.equal(remote.treeTruncated, true);
  assert.equal(remote.reported.unit, "KB");
  assert.equal(remote.reported.raw, 624640);
  assert.equal(remote.lfsBytes, null);
  assert.equal(remote.projectStorageBytes, null);
  assert.equal(remote.topPaths[0].path, "design/archive.zip");
  assert.equal(remote.topPaths[0].bytes, 200);
  assert.ok(warnings.some((warning) => warning.code === "tree-truncated"));
});

test("a missing repository is a CliError and the token is not in the message", async () => {
  const fetchImpl = async () => ({ ok: false, status: 404, async json() { return {}; } });
  await assert.rejects(
    () => scanRemote(parseRemoteTarget("acme/missing"), { fetch: fetchImpl, githubToken: "secret-token" }),
    (err) => {
      assert.ok(err instanceof CliError);
      assert.equal(err.exitCode, 1);
      assert.match(err.message, /Repository not found: github.com\/acme\/missing/);
      assert.match(err.message, /token cannot see this repository/);
      assert.equal(err.message.includes("secret-token"), false);
      return true;
    },
  );
});

test("a 404 without a token names the private-repository case", async () => {
  const fetchImpl = async () => ({ ok: false, status: 404, async json() { return {}; } });
  await assert.rejects(
    () => scanRemote(parseRemoteTarget("acme/missing"), { fetch: fetchImpl }),
    (err) => {
      assert.ok(err instanceof CliError);
      assert.match(err.message, /Private repositories return 404 without a token/);
      assert.match(err.message, /GITHUB_TOKEN/);
      return true;
    },
  );
});

test("a local checkout still reports when origin returns 404", async () => {
  const dir = await mkdtemp(`${tmpdir()}/yf-repo-size-origin-`);
  let revParse = 0;
  try {
    const report = await findRepoSize(dir, {
      history: "off",
      githubToken: "",
      gitlabToken: "",
      env: {},
      git: async (args) => {
        const key = args.join(" ");
        if (key === "rev-parse --is-inside-work-tree") {
          revParse += 1;
          if (revParse === 1) return { code: 0, stdout: "true\n", stderr: "" };
          return { code: 128, stdout: "", stderr: "not a repo" };
        }
        if (key === "remote get-url origin") {
          return { code: 0, stdout: "https://github.com/YourFam/monorepo.git\n", stderr: "" };
        }
        return { code: 1, stdout: "", stderr: `unexpected ${key}` };
      },
      fetch: async () => ({ ok: false, status: 404, async json() { return {}; } }),
    });
    assert.ok(report.local);
    assert.equal(report.remote, null);
    const warning = report.warnings.find((item) => item.code === "remote-unavailable");
    assert.ok(warning);
    assert.match(warning.message, /github.com\/YourFam\/monorepo/);
    assert.match(warning.message, /GITHUB_TOKEN/);
    assert.match(warning.message, /Remote size was not measured/);
    const text = formatConsole(report, { color: false, platform: "linux" });
    assert.match(text, /Remote size was not measured/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a remote-only target still exits on a 404", async () => {
  await assert.rejects(
    () => findRepoSize("YourFam/monorepo", {
      githubToken: "",
      gitlabToken: "",
      env: {},
      fetch: async () => ({ ok: false, status: 404, async json() { return {}; } }),
    }),
    (err) => {
      assert.ok(err instanceof CliError);
      assert.equal(err.exitCode, 1);
      assert.match(err.message, /Repository not found: github.com\/YourFam\/monorepo/);
      return true;
    },
  );
});

test("findRepoSize on a GitLab URL keeps treeBytes null", async () => {
  const report = await findRepoSize("https://gitlab.com/acme/web", {
    gitlabToken: "secret-token",
    githubToken: "",
    env: {},
    fetch: async (url) => {
      assert.match(String(url), /statistics=true/);
      return {
        ok: true,
        status: 200,
        async json() {
          return {
            default_branch: "main",
            statistics: { repository_size: 10, lfs_objects_size: 4, storage_size: 30 },
          };
        },
      };
    },
  });
  assert.equal(report.schemaVersion, 1);
  assert.equal(report.local, null);
  assert.equal(report.remote.gitRepoBytes, 10);
  assert.equal(report.remote.lfsBytes, 4);
  assert.equal(report.remote.projectStorageBytes, 30);
  assert.equal(report.remote.treeBytes, null);
  assert.equal(JSON.stringify(report).includes("secret-token"), false);
});

test("an unsupported host does not call fetch", async () => {
  let called = false;
  const { remote, warnings } = await scanRemote(parseRemoteTarget("https://bitbucket.org/acme/app"), {
    fetch: async () => {
      called = true;
      throw new Error("network");
    },
  });
  assert.equal(called, false);
  assert.equal(remote, null);
  assert.equal(warnings[0].code, "host-unsupported");
});
