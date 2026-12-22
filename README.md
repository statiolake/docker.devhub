# Docker Containers for DevHub

The machine's Docker as a page of DevHub, a pane of its own: the running and the
inactive containers (Compose projects grouped), and the resources (images,
volumes, networks, build cache, with what is reclaimable). It replaces the
Lua `docker-container.devhub` plugin; `statiolake/vscode-docker-container`
was the reference for what to call, group and disable when.

The extension is DevHub's alone and sits at the root of this repository.
Its two parts:

- **`machine`** (`src/machine`): runs where the Workspace's files are, so
  `docker` is the Docker beside them, which is also the Docker a container
  Workspace runs on. Over DevHub's `@devhub/api/std/docker`.
- **`ui`** (`src/ui`): the page, drawn with `@devhub/api/std/pages`
  (sections, rows, actions, menus, asks). A Worker with no Node; it reaches
  Docker only through the machine part (`src/protocol.ts`).

## Using it

```toml
# settings.toml
[extensions."statiolake/docker.devhub"]
version = "v0.2.0"
```

Written for DevHub's extension API 4 (`apiVersion: 4`); a DevHub with
another API refuses it at install (v0.1.0 is the release for API 3). What is
on `main` since v0.2.0 also needs a DevHub that has an `empty`'s `state` and
`title` (`726ba606` or later). The manifest lists no `activation`:
DevHub starts the extension the first time its page is opened or one of
its commands runs, and not before.

The page is the command `show_page:statiolake/docker.devhub`: it opens in a
pane of its own, right of the focused pane (or shows the pane it already
has), and you move, resize, zoom and close it as any pane; closing it does
not end the extension. There is no tab in the right area any more, and the
`page = "always"` / `"on_demand"` line of `settings.toml` is gone: DevHub
refuses it, so remove it. The extension declares no key: bind
the commands in `[keybindings.chords]` if you want them. The palette has
*Docker: 再読み込み* and *Docker: 未使用のものを削除…*, which act on the Workspace of the
Editor and open its page first when it is not open. The list is read while
the page is shown (setting `interval`, 5000 ms) and again after every
action.

| Key | Container | Compose project row | Resource row |
| --- | --- | --- | --- |
| `S` `s` `r` | start, stop, restart | the whole project | |
| `B` | rebuild the service (`up -d --build`) | rebuild the project | |
| `d` `D` | | down, down and remove volumes (asked) | |
| `X` | remove (asked; a running one is forced) | | |
| `p` `P` | | | prune what is unused, prune everything unused (asked) |
| `L` or `<CR>` | ログ: `docker logs --tail N -f` in a read-only buffer that follows | | |
| `e` | シェルを開く: a window in the Workspace's terminal (`bash`, else `sh`) | | |
| `W` | このワークスペースのコンテナにする (`attachContainer`) | | |
| `y` | copy the name | the project | the name |

`m` / `<S-F10>` open a row's menu, where each entry that cannot be taken
says why (`shop-db-1 は動いていません`); pause and unpause are there only. The
toolbar has 再読み込み (`R`) and 未使用のものを削除… (`gp`). Settings, in DevHub's settings tree
under `[docker]` (`editor-settings.toml`, or a Workspace's
`.devhub/editor-settings.toml`): `interval` (yours alone: the person's
file), `log_tail` (the lines Logs shows before it follows, 500; a
Workspace may set it).

What the page says is Japanese. A wait, a daemon that does not answer
(Docker's own words quoted), a `docker` that is not installed and a read
that failed each stand in the list's place, a failure with what to do and
再試行. Every press is answered at once: the row, or the toolbar's button,
is busy with a spinner until its command ends. A failed action is a
notification: Docker's refusal quoted, or, for what nobody foresaw, what did
not work, the words being in DevHub's log.

## Build and test

- **Bundle** (CI and the release): `scripts/devhub-bundle.sh` builds `dist/`
  with esbuild alone, `@devhub/api` external, so no token and no private
  dependency is fetched. `scripts/devhub-extension.sh` packs
  `devhub-extension.tgz` (the manifest and `dist/`); the release workflow
  does that on a `v*` tag equal to `manifest.json`'s version and publishes
  it with `SHA256SUMS`. DevHub pins the asset by its sha256.
  The same workflow can be started by hand on the default branch's newest
  commit, once its CI is green (Actions > Release > Run workflow, with
  `version` = `vX.Y.Z`): it makes the tag itself, last, with the commit's
  subject as the release notes. `dry_run`, on by default, builds and checks
  everything and publishes nothing.
- **Local development**: `pnpm install` fetches `@devhub/api` (a git
  dependency on `statiolake/devhub` at a commit, `414fcd29`, private;
  DevHub's decision 17 will make it an npm package), then `pnpm run check` (tsc),
  `pnpm test` (vitest) and `pnpm run build`. `tsc` and the tests need the
  real `@devhub/api` and are not run in CI.
- **The tests** run the machine part against a `docker` that is a script
  (`test/fakeDocker.ts`) and the page over fakes of DevHub's page and of the
  machine part; `test/purity.test.ts` keeps the extension to `@devhub/api`,
  its std and Node, and the ui part to what a Worker has.

## Not checked against a real daemon

Docker is not in CI and was not on the machine this was written on. What
needs a real daemon, to be checked by running the extension in DevHub:

- the `--format json` fields of the Docker and Compose versions in use
  (`ps`, `images`, `volume ls`, `network ls`, `system df`, `compose`);
- `docker logs -f` stdout and stderr together, and a log ending with its
  container;
- the compose actions with real project files (`-p`, `--project-directory`,
  `-f`), a rebuild above all;
- シェルを開く in a real image (bash, else sh) through the Workspace's
  terminal, on this Mac and on an SSH host;
- このワークスペースのコンテナにする for a container that mounts the
  Workspace's folder and for one that does not (DevHub refuses with a reason);
- the page's poll against a daemon that goes away and comes back.

One limit of DevHub as of the pinned commit (`414fcd29`):

- Logs is a `listBuffer`, which is the Editor's: with no Editor page in the
  Workspace DevHub refuses it, and the notification says to show the
  Editor first. A `listBuffer` has no event for the
  person closing it, so a log follow ends when its container does, when
  Logs is run again for it, or when the part stops, not when the buffer is
  closed.
