/**
 * What the `ui` part and the `machine` part say to each other: method names
 * and JSON shapes (type aliases, so they are `Json`). The machine part runs
 * `docker` beside the Workspace's files; the ui part (a Worker with no Node)
 * draws what it answers. The one module of the machine side the ui part may
 * import (`test/purity.test.ts`).
 */

export const MACHINE = {
  snapshot: "docker.snapshot",
  container: "docker.container",
  compose: "docker.compose",
  prune: "docker.prune",
  logs: "docker.logs",
  stopLogs: "docker.stopLogs",
  bash: "docker.bash",
} as const;

/** One container, as `docker ps --all` says it. */
export type ContainerData = {
  /** The full id. */
  id: string;
  name: string;
  image: string;
  /** `running`, `exited`, `created`, `paused`, `restarting`, `dead`, `removing`. */
  state: string;
  /** Docker's sentence: `Up 3 hours (healthy)`. */
  status: string;
  /** Docker's `0.0.0.0:80->80/tcp`, as written. */
  ports: string;
  createdAt: string;
  /** Compose's labels, when it has them. */
  project: string | null;
  service: string | null;
  configFiles: string[];
  workingDir: string | null;
};

export type ImageData = {
  id: string;
  name: string;
  size: string;
  createdSince: string;
};
export type VolumeData = { name: string; driver: string };
export type NetworkData = {
  id: string;
  name: string;
  driver: string;
  scope: string;
};
export type UsageData = {
  /** `Images`, `Containers`, `Local Volumes`, `Build Cache`. */
  type: string;
  total: number;
  active: number;
  size: string;
  reclaimable: string;
};

export type ResourcesData = {
  usage: UsageData[];
  images: ImageData[];
  volumes: VolumeData[];
  networks: NetworkData[];
};

/** Why Docker cannot be asked: its daemon does not answer (`said`, its own words), or `docker` is not there. */
export type Unavailable =
  | { kind: "daemon"; said: string }
  | { kind: "missing" };

/** What the machine's Docker has, or why it cannot be asked: the page says it and offers to read again. */
export type Snapshot =
  | { kind: "ok"; containers: ContainerData[]; resources: ResourcesData }
  | { kind: "unavailable"; why: Unavailable };

export type ContainerAction =
  | "start"
  | "stop"
  | "restart"
  | "pause"
  | "unpause"
  | "remove";

/** What a Compose command is for: the project, and the service when it is one. */
export type ComposeTarget = {
  project: string;
  service: string | null;
  configFiles: string[];
  workingDir: string | null;
};

export type ComposeAction =
  | "start"
  | "stop"
  | "restart"
  | "rebuild"
  | "down"
  | "downVolumes";

export type PruneScope =
  | "containers"
  | "images"
  | "volumes"
  | "networks"
  | "all";

/** What a prune did, to tell the person. */
export type Done = { text: string };

/**
 * What an action's call answers when it was refused for a reason the person
 * can act on, in a sentence for them. Anything thrown instead is not
 * foreseen: the page says only what did not work, and logs the words.
 */
export type Refused = { refused: string };

export const isRefused = (answer: unknown): answer is Refused =>
  typeof answer === "object" &&
  answer !== null &&
  typeof (answer as Partial<Refused>).refused === "string";

export const DAEMON_HOW = "Docker を起動してから、もう一度試してください。";
export const MISSING_HOW =
  "このワークスペースのマシンに Docker をインストールしてから、もう一度試してください。";
