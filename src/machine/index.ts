/**
 * Docker Containers' `machine` part: runs where the Workspace's files are
 * (this Mac, or the SSH host), so `docker` is the Docker beside them, which
 * is also the Docker a container Workspace runs on. It answers the `ui`
 * part's calls (`../protocol.ts`) and holds the logs it follows.
 */
import type { ExtensionContext, Json, PartModule } from "@devhub/api";
import { compose, container, pruneResources, refusable } from "./actions.js";
import { Logs, openBash } from "./logs.js";
import { snapshot } from "./snapshot.js";
import {
  MACHINE,
  type ComposeAction,
  type ComposeTarget,
  type ContainerAction,
  type Done,
  type PruneScope,
  type Refused,
  type Snapshot,
} from "../protocol.js";

function text(value: unknown, what: string): string {
  if (typeof value !== "string" || value === "")
    throw new Error(`${what} must be a string`);
  return value;
}

function oneOf<T extends string>(
  value: unknown,
  what: string,
  allowed: readonly T[],
): T {
  const found = allowed.find((each) => each === value);
  if (found === undefined)
    throw new Error(`${what} must be one of ${allowed.join(", ")}`);
  return found;
}

/** An action's answer to the `ui` part: what it gives, or why Docker refused it. */
const answer = async (
  run: () => Promise<Done | Refused | void>,
): Promise<Json> => ((await refusable(run)) ?? null) as Json;

function target(value: unknown): ComposeTarget {
  const given = value as Partial<ComposeTarget> | null;
  if (typeof given !== "object" || given === null)
    throw new Error("the Compose target must be an object");
  const files = given.configFiles;
  if (!Array.isArray(files) || files.some((file) => typeof file !== "string")) {
    throw new Error("configFiles must be a list of paths");
  }
  return {
    project: text(given.project, "project"),
    service:
      given.service === null || given.service === undefined
        ? null
        : text(given.service, "service"),
    configFiles: files as string[],
    workingDir:
      given.workingDir === null || given.workingDir === undefined
        ? null
        : text(given.workingDir, "workingDir"),
  };
}

const part: PartModule = {
  activate(ctx: ExtensionContext) {
    const logs = new Logs(ctx);
    ended = () => logs.endAll();

    ctx.handle(
      MACHINE.snapshot,
      async () => (await snapshot(ctx)) as Snapshot as Json,
    );

    ctx.handle(MACHINE.container, async (action, ids, force) => {
      if (!Array.isArray(ids))
        throw new Error("ids must be a list of container ids");
      return answer(() =>
        container(
          ctx,
          oneOf<ContainerAction>(action, "action", [
            "start",
            "stop",
            "restart",
            "pause",
            "unpause",
            "remove",
          ]),
          ids.map((id) => text(id, "container id")),
          force === true,
        ),
      );
    });

    ctx.handle(MACHINE.compose, (action, given) =>
      answer(() =>
        compose(
          ctx,
          oneOf<ComposeAction>(action, "action", [
            "start",
            "stop",
            "restart",
            "rebuild",
            "down",
            "downVolumes",
          ]),
          target(given),
        ),
      ),
    );

    ctx.handle(MACHINE.prune, (scope) =>
      answer(
        async (): Promise<Done> => ({
          text: await pruneResources(
            ctx,
            oneOf<PruneScope>(scope, "scope", [
              "containers",
              "images",
              "volumes",
              "networks",
              "all",
            ]),
          ),
        }),
      ),
    );

    ctx.handle(MACHINE.logs, (id, name) =>
      answer(() =>
        logs.open(text(id, "container id"), text(name, "container name")),
      ),
    );
    ctx.handle(MACHINE.stopLogs, (id) => logs.close(text(id, "container id")));
    ctx.handle(MACHINE.bash, (id, name) =>
      openBash(ctx, text(id, "container id"), text(name, "container name")),
    );
  },
  deactivate() {
    ended();
  },
};

let ended: () => void = () => undefined;

export const { activate, deactivate } = part;
