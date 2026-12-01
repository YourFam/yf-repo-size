# yf-repo-size

Where the bytes of a repository live. Local disk (git, tracked, untracked, ignored) beside the remote host size, so `node_modules` and deleted history do not get mixed into one number. Node 20+.

The command is `yf-repo-size`. JSON sizes are integer bytes. The console and `--md` use human units.

Colored samples of the console and the markdown file are in [devDocs/sample-parameters-and-output.md](devDocs/sample-parameters-and-output.md).

- **Source / README:** https://github.com/YourFam/yf-repo-size
- **npm:** https://www.npmjs.com/package/@yourfam/yf-repo-size
- **Unscoped alias:** https://www.npmjs.com/package/yf-repo-size
- **Issues:** https://github.com/YourFam/yf-repo-size/issues

## Install

Node 20+.

```bash
npm install -g @yourfam/yf-repo-size
```

Then from a checkout:

```bash
yf-repo-size
```

The command is `yf-repo-size`.

## Alternate modes of install

**-g** = on **your machine** (global).
**-D** = in **this project** (devDependency).

| | `npm install -g @yourfam/yf-repo-size` | `npm install -D @yourfam/yf-repo-size` |
|---|---|---|
| Where it goes | Global npm prefix (your user/system) | `node_modules/` + `package.json` of the current repo |
| Command | `yf-repo-size` from any folder | `npx yf-repo-size` (or a script) **in that repo** |
| Other repos | Works | Not installed there |
| Git | Not committed | Listed in `package.json`; teammates get it with `npm install` |
| Typical use | A CLI you want everywhere | A tool this project uses in scripts/CI |

For `yf-repo-size` as a daily command, use **-g**. Use **-D** only if this one repo should own the tool.

With **-D**, the binary lives in that repo’s `node_modules/.bin/`. Your shell PATH does not include that, so **plain `yf-repo-size` will not work**. From that repo:

```bash
npx yf-repo-size
```

No install (npm fetches the published package):

```bash
npx @yourfam/yf-repo-size
npx yf-repo-size
```

`npx yf-repo-size` is the unscoped alias of `@yourfam/yf-repo-size` at the same version. After `-g`, the command is `yf-repo-size`.

If npm rejected unscoped `yf-repo-size` at publish time, the alias is `yf-git-repo-size` instead (`npx yf-git-repo-size`). The bin stays `yf-repo-size`.

## Main uses

One report. A local path measures the checkout. `owner/repo` or a GitHub or GitLab URL measures the host and does not clone. A local path plus `--remote` prints both. With no `--remote`, a local git checkout uses `origin`.

```bash
yf-repo-size
yf-repo-size acme/webapp --ref main
```

Private GitHub repos use `GITHUB_TOKEN`. Private GitLab repos use `GITLAB_TOKEN`. The token is not a flag, and it is not printed or written into `--md`. A missing token makes a private project look like a 404. On a local path the report still prints, with `remote` null and a warning. A remote-only target exits 1.

From Node, `findRepoSize(target, options)` in `@yourfam/yf-repo-size` returns the same object the CLI prints as JSON. `schemaVersion` is `1`.

## Other arguments

| Argument | What it does |
|---|---|
| `[path]` | Local report. Default: current directory. |
| `[owner/repo]` or `[url]` | Remote report only. `owner/repo` means GitHub. |
| `--remote <target>` | Remote half, with a local path. Default: `origin`. |
| `--ref <name>` | Branch, tag, or commit for the remote tree. Default: the host default branch. |
| `--top <n>` | Length of each top list. Default: 10. `0` is an error. |
| `--md <path>` | Write the colored report to this markdown file. The path is required. |
| `--json` | JSON on stdout, raw bytes, no color. Can be combined with `--md`. |
| `--no-color` | Plain console text. The markdown file stays colored. |
| `--no-history` | Skip the history blob list. |
| `--full-history` | Scan history with no object or time cap. |
| `--help`, `-h` | Usage. No scan. |
| `--version`, `-V` | Package version. No scan. |

```bash
yf-repo-size --help
yf-repo-size D:\work\webapp --top 20 --md D:\work\webapp\devDocs\size.md
```

`--version` wins over every other flag. A partial history, a partial walk, or a failed origin lookup on a local path still exits 0, and the warning is in the report. A remote-only target that the host API cannot read exits 1. Unknown flags, a missing `--md` path, and an unwritable `--md` path exit 1.

History defaults to a cap of 2,000,000 objects or 60 seconds. The working-tree walk includes ignored directories such as `node_modules` and stops after 5 minutes if it is still going. GitHub warns above 50 MiB and rejects above 100 MiB. `gitlab.com` rejects at or above 100 MiB and has no warn step. GitLab does not return tree sizes, so that half of the remote report is omitted on purpose.

## Development

This is the GitHub repo, not a second package. Docs and source live here; `npx` / `npm install` still install whatever version is **published on npm**.

```bash
git clone https://github.com/YourFam/yf-repo-size.git
cd yf-repo-size
npm test
node ./bin/yf-repo-size.js --help
```

Maintainer: YourFam (`kamal-yourfam` on npm). MIT.

## Publish the unscoped alias (maintainers)

The version string in three places is always the same: root `package.json` `version`, `alias/package.json` `version`, and `alias/package.json` `dependencies["@yourfam/yf-repo-size"]`. `npm test` fails if they differ. There is no changelog.

The GitHub repo publishes two npm packages at the same version. Do the root first. The alias depends on that version already being on the registry.

1. From the repo root:

```bash
npm publish --access public
```

That publishes `@yourfam/yf-repo-size`.

2. Then from `alias/`:

```bash
cd alias
npm publish --access public
```

That second package is named `yf-repo-size` and only shims the scoped CLI so `npx yf-repo-size` cannot be squatted. If npm returns 403 because the unscoped name is too similar to an existing package, rename only `alias/package.json` `name` to `yf-git-repo-size` and publish that. The bin and the dependency pin stay.

## License

MIT © 2026 YourFam. See [LICENSE](./LICENSE).
