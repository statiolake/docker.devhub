# docker-container.devhub (archived)

This plugin is replaced by **[statiolake/docker.devhub](https://github.com/statiolake/docker.devhub)**,
a DevHub extension on `@devhub/api` (its `machine` part runs `docker`
through `std/docker`, its `ui` part draws the page with `std/pages`). It is
not ported: the logic was written again, with this plugin and
`statiolake/vscode-docker-container` as the reference for what to call,
group and disable when.

What moved:

| Here | In docker.devhub |
| --- | --- |
| the container tree (Running, Exited / Created, Resources) | one page, three sections |
| `S` `s` `r` `B` `d` `D` `X` `p` `P` | the same keys on the page's rows |
| Logs | a read-only buffer that follows `docker logs --tail N -f` |
| Execute Bash | a window in the Workspace's terminal |
| — | Open as This Workspace's Container (`W`) |

Install it from the extension's release (`devhub-extension.tgz`) the way
DevHub installs any extension. This repository is archived and gets no more
changes.
