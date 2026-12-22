/**
 * What the machine's Docker has, as the page's data: `docker ps --all`,
 * Compose's labels read, and the resources (`system df`, images, volumes,
 * networks). Over `std/docker` (`@devhub/api/std/docker`), which also reads
 * DevHub's own container lookups.
 */
import type { ExtensionContext } from "@devhub/api";
import {
  composeIdentity,
  diskUsage,
  DockerError,
  images,
  networks,
  ps,
  volumes,
} from "@devhub/api/std/docker";
import { ProgramUnavailable } from "@devhub/api/std/exec";
import type { ContainerData, Snapshot } from "../protocol.js";

export async function snapshot(ctx: ExtensionContext): Promise<Snapshot> {
  try {
    const rows = await ps(ctx, { all: true });
    const [usage, imageRows, volumeRows, networkRows] = await Promise.all([
      diskUsage(ctx),
      images(ctx),
      volumes(ctx),
      networks(ctx),
    ]);
    const containers: ContainerData[] = rows.map((row) => {
      const compose = composeIdentity(row.labels);
      return {
        id: row.id,
        name: row.name,
        image: row.image,
        state: row.state,
        status: row.status,
        ports: row.ports,
        createdAt: row.createdAt,
        project: compose?.project ?? null,
        service: compose?.service ?? null,
        configFiles: [...(compose?.configFiles ?? [])],
        workingDir: compose?.workingDir ?? null,
      };
    });
    return {
      kind: "ok",
      containers,
      resources: {
        usage: usage.map((row) => ({ ...row })),
        images: imageRows.map((row) => ({
          id: row.id,
          name:
            row.repository === "<none>"
              ? row.id.replace(/^sha256:/u, "").slice(0, 12)
              : `${row.repository}:${row.tag}`,
          size: row.size,
          createdSince: row.createdSince,
        })),
        volumes: volumeRows.map((row) => ({ ...row })),
        networks: networkRows.map((row) => ({ ...row })),
      },
    };
  } catch (failure: unknown) {
    // A daemon that does not answer and a docker that is not there are
    // what the page says; anything else is a failure the call carries.
    if (failure instanceof DockerError && failure.refusal.kind === "daemon") {
      return {
        kind: "unavailable",
        why: { kind: "daemon", said: failure.refusal.said },
      };
    }
    if (failure instanceof ProgramUnavailable) {
      return { kind: "unavailable", why: { kind: "missing" } };
    }
    throw failure;
  }
}
