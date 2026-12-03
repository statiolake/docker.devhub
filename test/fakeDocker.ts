/**
 * A `docker` that is a script: it answers what a test wrote into its state
 * directory and records every call's argv. The real Docker is not needed
 * (nor available in CI); what needs one is listed in README.md.
 */
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const SCRIPT = (state: string): string => `#!/bin/sh
printf '%s\\n' "$*" >> "${state}/calls"
if [ -f "${state}/down" ]; then
  echo "failed to connect to the docker API at unix:///var/run/docker.sock; check if the path is correct and if the daemon is running" >&2
  exit 1
fi
case "$1" in
  ps) cat "${state}/ps" ;;
  images) cat "${state}/images" ;;
  system) cat "${state}/df" ;;
  volume)
    case "$2" in
      ls) cat "${state}/volumes" ;;
      prune) echo "Total reclaimed space: 1MB" ;;
    esac ;;
  network)
    case "$2" in
      ls) cat "${state}/networks" ;;
      prune) echo "Deleted Networks: none" ;;
    esac ;;
  container) echo "Total reclaimed space: 0B" ;;
  image) echo "Total reclaimed space: 2GB" ;;
  logs)
    echo first-line
    echo second-line >&2
    if [ -f "${state}/follow" ]; then exec sleep 30; fi ;;
  rm)
    echo "Error response from daemon: cannot remove a running container $2" >&2
    exit 1 ;;
esac
exit 0
`;

export class FakeDocker {
  constructor(readonly directory: string) {}

  static async make(): Promise<FakeDocker> {
    const directory = await mkdtemp(join(tmpdir(), "docker-devhub-"));
    await writeFile(join(directory, "docker"), SCRIPT(directory), {
      mode: 0o755,
    });
    await chmod(join(directory, "docker"), 0o755);
    await writeFile(join(directory, "calls"), "");
    const fake = new FakeDocker(directory);
    await fake.say({
      ps: "",
      images: "",
      volumes: "",
      networks: "",
      df: "",
    });
    return fake;
  }

  /** Writes what each command answers (`ps`, `images`, `volumes`, `networks`, `df`). */
  async say(answers: Record<string, string>): Promise<void> {
    for (const [name, text] of Object.entries(answers)) {
      await writeFile(join(this.directory, name), text);
    }
  }

  async daemon(up: boolean): Promise<void> {
    if (up) await rm(join(this.directory, "down"), { force: true });
    else await writeFile(join(this.directory, "down"), "");
  }

  async follow(on: boolean): Promise<void> {
    if (on) await writeFile(join(this.directory, "follow"), "");
    else await rm(join(this.directory, "follow"), { force: true });
  }

  /** Every call since the last time this was asked. */
  async calls(): Promise<string[]> {
    const file = join(this.directory, "calls");
    const text = await readFile(file, "utf8");
    await writeFile(file, "");
    return text.split("\n").filter((line) => line !== "");
  }

  async dispose(): Promise<void> {
    await rm(this.directory, { recursive: true, force: true });
  }
}

export const line = (value: Record<string, unknown>): string =>
  `${JSON.stringify(value)}\n`;

export const ID_A = "a".repeat(64);
export const ID_B = "b".repeat(64);
export const ID_C = "c".repeat(64);

/** A running Compose service, a stopped one of the same project, and a standalone container. */
export const PS = [
  line({
    ID: ID_A,
    Names: "shop-api-1",
    Image: "node:22",
    State: "running",
    Status: "Up 2 hours",
    Ports: "0.0.0.0:8080->80/tcp",
    CreatedAt: "2026-01-01 10:00:00 +0900 JST",
    Labels:
      "com.docker.compose.project=shop,com.docker.compose.service=api," +
      "com.docker.compose.project.config_files=/s/compose.yml,/s/override.yml," +
      "com.docker.compose.project.working_dir=/s",
  }),
  line({
    ID: ID_B,
    Names: "shop-db-1",
    Image: "postgres:17",
    State: "exited",
    Status: "Exited (0) 3 days ago",
    Ports: "",
    CreatedAt: "2026-01-01 10:00:00 +0900 JST",
    Labels:
      "com.docker.compose.project=shop,com.docker.compose.service=db," +
      "com.docker.compose.project.config_files=/s/compose.yml,/s/override.yml," +
      "com.docker.compose.project.working_dir=/s",
  }),
  line({
    ID: ID_C,
    Names: "scratch",
    Image: "alpine",
    State: "running",
    Status: "Up 1 minute",
    Ports: "",
    CreatedAt: "2026-01-02 10:00:00 +0900 JST",
    Labels: "",
  }),
].join("");

export const RESOURCES = {
  images:
    line({
      ID: "sha256:1",
      Repository: "node",
      Tag: "22",
      Size: "1.1GB",
      CreatedSince: "2 days ago",
    }) +
    line({
      ID: `sha256:${"2".repeat(64)}`,
      Repository: "<none>",
      Tag: "<none>",
      Size: "10MB",
      CreatedSince: "3 days ago",
    }),
  volumes: line({ Name: "pgdata", Driver: "local" }),
  networks: line({
    ID: "n1",
    Name: "shop_default",
    Driver: "bridge",
    Scope: "local",
  }),
  df:
    line({
      Type: "Images",
      TotalCount: "2",
      Active: "1",
      Size: "1.1GB",
      Reclaimable: "10MB (0%)",
    }) +
    line({
      Type: "Containers",
      TotalCount: "3",
      Active: "2",
      Size: "1MB",
      Reclaimable: "0B (0%)",
    }) +
    line({
      Type: "Local Volumes",
      TotalCount: "1",
      Active: "1",
      Size: "200MB",
      Reclaimable: "0B (0%)",
    }) +
    line({
      Type: "Build Cache",
      TotalCount: "0",
      Active: "0",
      Size: "0B",
      Reclaimable: "0B",
    }),
};
