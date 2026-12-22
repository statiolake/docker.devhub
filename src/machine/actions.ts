/**
 * What the page asks Docker to do: a container's action, a Compose
 * project's or service's, a prune. Each is one `docker` command over
 * `std/docker`; Docker's refusal is answered as a sentence that quotes it
 * (`refusable`), and any other failure is thrown.
 */
import type { ExtensionContext } from "@devhub/api";
import {
  act,
  composeAct,
  composeDown,
  composeRebuild,
  prune,
  DockerError,
  remove,
  type PruneScope as DockerPrune,
} from "@devhub/api/std/docker";
import { ExecError, ProgramUnavailable } from "@devhub/api/std/exec";
import {
  DAEMON_HOW,
  MISSING_HOW,
  type ComposeAction,
  type ComposeTarget,
  type ContainerAction,
  type PruneScope,
  type Refused,
} from "../protocol.js";

/** Runs an action; Docker's refusal, or a `docker` that is not there, is its answer. */
export async function refusable<T>(
  run: () => Promise<T>,
): Promise<T | Refused> {
  try {
    return await run();
  } catch (failure: unknown) {
    if (failure instanceof ProgramUnavailable)
      return { refused: `Docker が見つかりません。${MISSING_HOW}` };
    if (failure instanceof DockerError)
      return {
        refused:
          failure.refusal.kind === "daemon"
            ? `Docker が応答していません。${DAEMON_HOW}`
            : `Docker に断られました: ${failure.refusal.said}`,
      };
    // Any other refusal: `docker` ended with an error, its last line saying why.
    const said =
      failure instanceof ExecError
        ? failure.stderr.trim().split("\n").pop()
        : undefined;
    if (said !== undefined && said !== "")
      return { refused: `Docker に断られました: ${said}` };
    throw failure;
  }
}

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

const NAMES: Readonly<Record<Exclude<PruneScope, "all">, string>> = {
  containers: "停止中のコンテナ",
  images: "未使用のイメージ",
  volumes: "未使用のボリューム",
  networks: "未使用のネットワーク",
};

/** What each prune did, a line each; `all` runs the four in the order that frees most. */
export async function pruneResources(
  ctx: ExtensionContext,
  scope: PruneScope,
): Promise<string> {
  const scopes: (keyof typeof SCOPES)[] =
    scope === "all" ? ["containers", "networks", "images", "volumes"] : [scope];
  const said: string[] = [];
  for (const each of scopes) {
    const out = await prune(ctx, SCOPES[each], {
      all: each === "images" && scope === "all",
    });
    const freed = /^Total reclaimed space:\s*(.+)$/mu.exec(out)?.[1];
    said.push(
      out.trim() === ""
        ? `${NAMES[each]}: 削除するものはありませんでした`
        : freed === undefined
          ? `${NAMES[each]}を削除しました`
          : `${NAMES[each]}を削除し、${freed} を空けました`,
    );
  }
  return said.join("\n");
}
