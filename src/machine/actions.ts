/**
 * What the page asks Docker to do: a container's action, a Compose
 * project's or service's, a prune. Each is one `docker` command over
 * `std/docker`; a refusal or failure is thrown with Docker's words.
 */
import type { ExtensionContext } from "@devhub/api";
import {
  act,
  composeAct,
  composeDown,
  composeRebuild,
  prune,
  remove,
  type PruneScope as DockerPrune,
} from "@devhub/api/std/docker";
import type {
  ComposeAction,
  ComposeTarget,
  ContainerAction,
  PruneScope,
} from "../protocol.js";

export async function container(
  ctx: ExtensionContext,
  action: ContainerAction,
  ids: readonly string[],
  force: boolean,
): Promise<void> {
  if (ids.length === 0) throw new Error("no container named");
  if (action === "remove") await remove(ctx, ids, { force, volumes: false });
  else await act(ctx, action, ids);
}

export async function compose(
  ctx: ExtensionContext,
  action: ComposeAction,
  target: ComposeTarget,
): Promise<void> {
  const named = {
    project: target.project,
    ...(target.service === null ? {} : { service: target.service }),
    configFiles: target.configFiles,
    ...(target.workingDir === null ? {} : { workingDir: target.workingDir }),
  };
  switch (action) {
    case "start":
    case "stop":
    case "restart":
      await composeAct(ctx, action, named);
      return;
    case "rebuild":
      if (target.configFiles.length === 0) {
        throw new Error(
          `Compose's files of ${target.project} are not known (its containers carry no config_files label): rebuild it from its folder`,
        );
      }
      await composeRebuild(ctx, named);
      return;
    case "down":
    case "downVolumes":
      if (target.service !== null)
        throw new Error("down takes a whole project");
      await composeDown(ctx, named, { volumes: action === "downVolumes" });
      return;
  }
}

const SCOPES: Readonly<Record<Exclude<PruneScope, "all">, DockerPrune>> = {
  containers: "containers",
  images: "images",
  volumes: "volumes",
  networks: "networks",
};

/** What each prune printed, joined; `all` runs the four in the order that frees most. */
export async function pruneResources(
  ctx: ExtensionContext,
  scope: PruneScope,
): Promise<string> {
  const scopes: DockerPrune[] =
    scope === "all"
      ? ["containers", "networks", "images", "volumes"]
      : [SCOPES[scope]];
  const said: string[] = [];
  for (const each of scopes) {
    const out = await prune(ctx, each, {
      all: each === "images" && scope === "all",
    });
    const last = out
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line !== "")
      .pop();
    said.push(last ?? `${each}: nothing to remove`);
  }
  return said.join("\n");
}
