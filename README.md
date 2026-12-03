# Docker Containers for DevHub

The machine's Docker as a page of DevHub's right area: the running and the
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

The page is the command `show_page:statiolake/docker.devhub`. The extension
declares no key (DevHub's decision 13): bind the command in
`[keybindings.chords]` if you want one. The palette has *Docker: Refresh*
and *Docker: Prune…*. The list is read while the page is shown (setting
`interval`, 5000 ms) and again after every action.

| Key | Container | Compose project row | Resource row |
| --- | --- | --- | --- |
| `S` `s` `r` | start, stop, restart | the whole project | |
| `B` | rebuild the service (`up -d --build`) | rebuild the project | |
| `d` `D` | | down, down and remove volumes (asked) | |
| `X` | remove (asked; a running one is forced) | | |
| `p` `P` | | | prune what is unused, prune everything unused (asked) |
| `L` or `<CR>` | Logs: `docker logs --tail N -f` in a read-only buffer that follows | | |
| `e` | Execute Bash: a window in the Workspace's terminal (`bash`, else `sh`) | | |
| `W` | Open as This Workspace's Container (`attachContainer`) | | |
| `y` | copy the name | the project | the name |

`m` / `<S-F10>` open a row's menu, where each entry that cannot be taken
says why (`shop-db-1 is not running`); pause and unpause are there only. The
toolbar has Refresh (`R`) and Prune… (`gp`). Settings: `interval`,
`log_tail` (the lines Logs shows before it follows, 500).

A daemon that does not answer is the page's message, in Docker's own words,
with *Try again*; a `docker` that is not installed is DevHub's "could not
find 'docker'" sentence. A failed action is a notification with Docker's
words, never silent.

## Build and test

- **Bundle** (CI and the release): `scripts/devhub-bundle.sh` builds `dist/`
  with esbuild alone, `@devhub/api` external, so no token and no private
  dependency is fetched. `scripts/devhub-extension.sh` packs
  `devhub-extension.tgz` (the manifest and `dist/`); the release workflow
  does that on a `v*` tag equal to `manifest.json`'s version and publishes
  it with `SHA256SUMS`. DevHub pins the asset by its sha256.
- **Local development**: `pnpm install` fetches `@devhub/api` (a git
  dependency on `statiolake/devhub` at a commit, private; DevHub's decision
  17 will make it an npm package), then `pnpm run check` (tsc),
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
- Execute Bash in a real image (bash, else sh) through the Workspace's
  terminal, on this Mac and on an SSH host;
- Open as This Workspace's Container for a container that mounts the
  Workspace's folder and for one that does not (DevHub refuses with a reason);
- the page's poll against a daemon that goes away and comes back.

Two limits of DevHub as of the pinned commit:

- a Workspace's hosts start only with its Editor page (RV2's note, still
  open until RV4 and PH1 fix it), so until the エディタ tab of the Workspace
  has been shown the page says its machine part is not running, and Logs
  (a list buffer is the Editor's, XT15) say to show the Editor first;
- a `listBuffer` has no event for the person closing it, so a log follow
  ends when its container does, when Logs is run again for it, or when the
  part stops, not when the buffer is closed.
