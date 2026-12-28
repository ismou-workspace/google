# Google

An app of Ismou. Each account's Google contacts, calendars, events and Drive files, provided to the other apps, read and changed at Google: it keeps none of them. It has no web client: the core's Settings draw its pages.

- `api/`: its server (Hono, `@ismou-workspace/app-server`)
- `ismou-app.json`, `icon.svg`: how the marketplace shows it (`pnpm package` adds its bundle)
- `Dockerfile`: to run it on a server of its own

Each document lives in one repository, never copied: link to it. The platform's documentation (architecture, conventions, design system) is the SDK's: https://github.com/ismou-workspace/sdk/tree/main/docs. Read it before changing anything: its conventions are binding. This app's own documentation: `docs/google.md`.

## Toolchain

Node 26 LTS (`.node-version`), pnpm 11. On this Windows machine Node 26 isn't the default. In Git Bash, `source ../scripts/env.sh` (the workspace folder's) puts it first, and pnpm works; in PowerShell, prefix commands with:

```powershell
$env:PATH="$env:APPDATA\fnm\node-versions\v26.14.0\installation;$env:PATH"
```

The workspace folder also has `scripts/status.sh` (every repository's state), `scripts/ship.sh` (push `main`, then the tag) and `scripts/bump-catalog.sh`; see its `CLAUDE.md`.

## Commands

- `pnpm install`
- `pnpm dev`: the server (http://localhost:4400) in watch mode. It needs the core: run `pnpm dev` in the core's repository too. Opening it while it isn't enrolled leads to the review in the core
- `pnpm typecheck` / `pnpm test` / `pnpm lint` / `pnpm format`
- `pnpm build`, then `pnpm start`: the built server (`PUBLIC_URL`, `CORE_URL`)
- `pnpm package` (after `pnpm build`): its marketplace bundle and package file, in `dist/`
- `pnpm --filter @ismou-workspace/google-api db:generate`: generates migrations after changing entities

## Good to know

- Biome also formats Markdown: run `pnpm format` before `pnpm lint`, docs included.
- Apps never know each other: other apps' entities come through the core. An app may use the entity types another publishes (`@ismou-workspace/<app>-contracts`).
- The platform's packages come from npm (`@ismou-workspace/*`, versions in `pnpm-workspace.yaml`'s catalog): a change to them goes to the SDK first and is released. `.github/workflows/sdk-refresh.yml` takes releases within the catalog's ranges by itself, hourly, and releases the result as a patch version (calling `release.yml`: a tag pushed with `GITHUB_TOKEN` triggers no workflow); a release out of a range is bumped in the catalog by hand.
- The bridge needs its OAuth client at Google (a "Web application" with the redirect URI `http://localhost:4400/api/google/callback`): an administrator sets its ID and secret in Ismou's administration.
- Releasing: set the version in `ismou-app.json`, commit, then tag it (`v0.2.0`) and push the tag (see `README.md`). How a change crosses repositories, and what to check before publishing: the SDK's [releasing](https://github.com/ismou-workspace/sdk/blob/main/docs/conventions/releasing.md).
- The GitHub remotes are SHA-256 repositories: a fresh clone is fine, but a repository created with `git init` must use `--object-format=sha256` to push there.
