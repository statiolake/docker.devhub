/**
 * The page's rows, from what the machine's Docker has: pure, so the tests
 * need no DevHub. Three sticky sections (Running, Inactive, Resources);
 * containers of a Compose project are grouped under one row for it; icons
 * and tones by state; the image and status as the description, the id,
 * ports and Compose files on the focused row's detail line; the keys of the
 * `.devhub` plugin this replaces (`S s r B d D X p P`) on the rows they
 * apply to, every action also in the row's menu with a reason where it
 * cannot be taken.
 */
import type { Action, ListRow, MenuItem, Role } from "@devhub/api";
import type { ListItem, SectionSpec } from "@devhub/api/std/pages";
import type {
  ComposeTarget,
  ContainerData,
  ResourcesData,
  Snapshot,
} from "../protocol.js";

export const SECTIONS: readonly SectionSpec[] = [
  { id: "running", title: "Running" },
  { id: "inactive", title: "Inactive" },
  { id: "resources", title: "Resources" },
];

/** The names an action comes back as (`onAction`'s `name`). */
export const ACTION = {
  start: "start",
  stop: "stop",
  restart: "restart",
  pause: "pause",
  unpause: "unpause",
  remove: "remove",
  rebuild: "rebuild",
  down: "down",
  downVolumes: "downVolumes",
  logs: "logs",
  bash: "bash",
  attach: "attach",
  copy: "copy",
  prune: "prune",
  pruneAll: "pruneAll",
  refresh: "refresh",
  pruneAsk: "pruneAsk",
  activate: "activate",
} as const;

const LIVE = new Set(["running", "paused", "restarting"]);

export const isLive = (container: ContainerData): boolean =>
  LIVE.has(container.state);

/** What a row is, from its id. */
export type Target =
  | { kind: "container"; id: string }
  | { kind: "project"; project: string; section: string }
  | {
      kind: "resource";
      scope: "images" | "volumes" | "networks" | "containers" | "cache";
    }
  | { kind: "image"; id: string }
  | { kind: "volume"; name: string }
  | { kind: "network"; id: string };

export const containerRow = (id: string): string => `c:${id}`;
export const projectRow = (section: string, project: string): string =>
  `p:${section}:${project}`;

export function targetOf(row: string): Target | undefined {
  const rest = row.slice(2);
  switch (row.slice(0, 2)) {
    case "c:":
      return { kind: "container", id: rest };
    case "p:": {
      const colon = rest.indexOf(":");
      return {
        kind: "project",
        section: rest.slice(0, colon),
        project: rest.slice(colon + 1),
      };
    }
    case "r:":
      return { kind: "resource", scope: rest as "images" };
    case "i:":
      return { kind: "image", id: rest };
    case "v:":
      return { kind: "volume", name: rest };
    case "n:":
      return { kind: "network", id: rest };
    default:
      return undefined;
  }
}

function icon(state: string): { icon: string; tone: Role | undefined } {
  switch (state) {
    case "running":
      return { icon: "play-circle", tone: "added" };
    case "paused":
      return { icon: "debug-pause", tone: "warning" };
    case "restarting":
      return { icon: "sync", tone: "warning" };
    case "dead":
      return { icon: "error", tone: "error" };
    case "created":
      return { icon: "circle-outline", tone: undefined };
    default:
      return { icon: "stop-circle", tone: "hint" };
  }
}

const action = (name: string, label: string, key?: string): Action => ({
  name,
  label,
  ...(key === undefined ? {} : { key }),
});

function menu(
  entries: readonly (readonly [Action, string | undefined])[],
): MenuItem[] {
  return entries.map(([each, disabled]) => ({
    action: each.name,
    label: each.label,
    ...(disabled === undefined ? {} : { disabled }),
  }));
}

/** A container's actions: the keyed ones that apply now, and the whole menu. */
function containerActions(container: ContainerData): {
  actions: Action[];
  menu: MenuItem[];
} {
  const live = isLive(container);
  const running = container.state === "running";
  const start = action(ACTION.start, "Start", "S");
  const stop = action(ACTION.stop, "Stop", "s");
  const restart = action(ACTION.restart, "Restart", "r");
  const pause = action(ACTION.pause, "Pause");
  const unpause = action(ACTION.unpause, "Unpause");
  const remove = action(ACTION.remove, "Remove", "X");
  const rebuild = action(ACTION.rebuild, "Rebuild", "B");
  const logs = action(ACTION.logs, "Logs", "L");
  const bash = action(ACTION.bash, "Execute Bash", "e");
  const attach = action(
    ACTION.attach,
    "Open as This Workspace's Container",
    "W",
  );
  const copy = action(ACTION.copy, "Copy Name", "y");
  const notRunning = `${container.name} is not running`;
  const compose = container.project !== null && container.service !== null;
  const entries: (readonly [Action, string | undefined])[] = [
    [
      start,
      live ? `${container.name} is already ${container.state}` : undefined,
    ],
    [stop, live ? undefined : `${container.name} is not running`],
    [restart, running ? undefined : notRunning],
    [pause, running ? undefined : notRunning],
    [
      unpause,
      container.state === "paused"
        ? undefined
        : `${container.name} is not paused`,
    ],
    ...(compose
      ? ([
          [
            rebuild,
            container.configFiles.length > 0
              ? undefined
              : "Compose's files of this project are not known",
          ],
        ] as const)
      : []),
    [remove, undefined],
    [logs, undefined],
    [bash, running ? undefined : notRunning],
    [attach, running ? undefined : notRunning],
    [copy, undefined],
  ];
  return {
    actions: [
      ...(live ? [] : [start]),
      ...(live ? [stop] : []),
      ...(running ? [restart] : []),
      ...(compose && container.configFiles.length > 0 ? [rebuild] : []),
      remove,
      logs,
      ...(running ? [bash, attach] : []),
      copy,
    ],
    menu: menu(entries),
  };
}

/** What one container looks like as a row. */
export function containerItem(
  container: ContainerData,
  section: string,
  busy: string | undefined,
): ListItem {
  const { icon: glyph, tone } = icon(container.state);
  const detail = [
    `ID ${container.id.slice(0, 12)}`,
    container.ports === "" ? undefined : container.ports,
    container.createdAt === "" ? undefined : `created ${container.createdAt}`,
    container.configFiles.length === 0
      ? undefined
      : `compose ${container.configFiles.join(", ")}`,
  ]
    .filter((part) => part !== undefined)
    .join(" · ");
  const shown = container.service ?? container.name;
  const row: ListItem = {
    id: containerRow(container.id),
    section,
    label: shown,
    description: busy ?? `${container.image} · ${container.status}`,
    detail,
    icon: busy === undefined ? glyph : "loading~spin",
    ...(tone === undefined ? {} : { tone }),
    ...(busy === undefined
      ? containerActions(container)
      : { actions: [], menu: [] }),
  };
  return row;
}

/** A project's whole-project actions, over its containers in this section. */
function projectActions(
  members: readonly ContainerData[],
  known: boolean,
): { actions: Action[]; menu: MenuItem[] } {
  const live = members.some(isLive);
  const start = action(ACTION.start, "Start", "S");
  const stop = action(ACTION.stop, "Stop", "s");
  const restart = action(ACTION.restart, "Restart", "r");
  const rebuild = action(ACTION.rebuild, "Rebuild", "B");
  const down = action(ACTION.down, "Down", "d");
  const downVolumes = action(
    ACTION.downVolumes,
    "Down and Remove Volumes",
    "D",
  );
  const copy = action(ACTION.copy, "Copy Name", "y");
  const noFiles = known
    ? undefined
    : "Compose's files of this project are not known";
  return {
    actions: [
      start,
      ...(live ? [stop, restart] : []),
      ...(known ? [rebuild] : []),
      down,
      downVolumes,
      copy,
    ],
    menu: menu([
      [start, undefined],
      [stop, live ? undefined : "nothing of it is running"],
      [restart, live ? undefined : "nothing of it is running"],
      [rebuild, noFiles],
      [down, undefined],
      [downVolumes, undefined],
      [copy, undefined],
    ]),
  };
}

/** The Compose target of a project's containers (the first one's files and folder). */
export function composeTarget(
  members: readonly ContainerData[],
  service: string | null,
): ComposeTarget {
  const first = members.find((each) => each.project !== null);
  if (first === undefined || first.project === null)
    throw new Error("not a Compose project");
  const withFiles =
    members.find((each) => each.configFiles.length > 0) ?? first;
  return {
    project: first.project,
    service,
    configFiles: withFiles.configFiles,
    workingDir: withFiles.workingDir,
  };
}

function section(
  containers: readonly ContainerData[],
  id: string,
  busy: ReadonlyMap<string, string>,
): ListItem[] {
  const items: ListItem[] = [];
  const groups = new Map<string, ContainerData[]>();
  for (const container of containers) {
    if (container.project === null) {
      items.push(
        containerItem(container, id, busy.get(containerRow(container.id))),
      );
      continue;
    }
    const group = groups.get(container.project) ?? [];
    group.push(container);
    groups.set(container.project, group);
  }
  for (const [project, members] of groups) {
    const row = projectRow(id, project);
    const working = busy.get(row);
    const live = members.filter(isLive).length;
    const known = members.some((each) => each.configFiles.length > 0);
    items.push({
      id: row,
      section: id,
      label: project,
      description:
        working ??
        `${String(members.length)} container${members.length === 1 ? "" : "s"}${live > 0 ? `, ${String(live)} running` : ""}`,
      detail: `Compose project ${project}${members[0]?.workingDir ? ` · ${members[0].workingDir}` : ""}`,
      icon: working === undefined ? "layers" : "loading~spin",
      ...(working === undefined
        ? projectActions(members, known)
        : { actions: [], menu: [] }),
      children: members
        .map((member) =>
          containerItem(member, id, busy.get(containerRow(member.id))),
        )
        .map(({ section: _section, ...child }) => child),
    });
  }
  // Standalone containers first, then projects; each by name.
  const byLabel = (a: ListItem, b: ListItem): number =>
    a.label < b.label ? -1 : a.label > b.label ? 1 : 0;
  const standalone = items
    .filter((item) => !item.id.startsWith("p:"))
    .sort(byLabel);
  const projects = items
    .filter((item) => item.id.startsWith("p:"))
    .sort(byLabel);
  return [...projects, ...standalone];
}

function resourceItems(
  resources: ResourcesData,
  busy: ReadonlyMap<string, string>,
): ListItem[] {
  const usage = (type: string): string => {
    const found = resources.usage.find((each) => each.type === type);
    return found === undefined
      ? ""
      : `${String(found.total)} (${String(found.active)} active) · ${found.size} · reclaimable ${found.reclaimable}`;
  };
  const prune = action(ACTION.prune, "Prune Unused", "p");
  const pruneAll = action(ACTION.pruneAll, "Prune Everything Unused", "P");
  const copy = action(ACTION.copy, "Copy Name", "y");
  const group = (
    id: string,
    label: string,
    glyph: string,
    description: string,
    children: ListRow[],
    prunable: boolean,
  ): ListItem => {
    const working = busy.get(`r:${id}`);
    return {
      id: `r:${id}`,
      section: "resources",
      label,
      description: working ?? description,
      icon: working === undefined ? glyph : "loading~spin",
      ...(working !== undefined
        ? { actions: [], menu: [] }
        : {
            actions: prunable ? [prune, pruneAll] : [pruneAll],
            menu: menu([
              [
                prune,
                prunable ? undefined : "Docker has nothing to prune here",
              ],
              [pruneAll, undefined],
            ]),
          }),
      ...(children.length === 0 ? {} : { children, collapsed: true }),
    };
  };
  const leaf = (
    id: string,
    label: string,
    description: string,
    glyph: string,
  ): ListRow => ({
    id,
    label,
    description,
    icon: glyph,
    actions: [copy],
    menu: menu([[copy, undefined]]),
  });
  return [
    group(
      "images",
      "Images",
      "package",
      usage("Images"),
      resources.images.map((image) =>
        leaf(
          `i:${image.id}`,
          image.name,
          `${image.size} · ${image.createdSince}`,
          "file-binary",
        ),
      ),
      true,
    ),
    group(
      "volumes",
      "Volumes",
      "database",
      usage("Local Volumes"),
      resources.volumes.map((volume) =>
        leaf(`v:${volume.name}`, volume.name, volume.driver, "database"),
      ),
      true,
    ),
    group(
      "networks",
      "Networks",
      "globe",
      `${String(resources.networks.length)}`,
      resources.networks.map((network) =>
        leaf(
          `n:${network.id}`,
          network.name,
          `${network.driver} · ${network.scope}`,
          "globe",
        ),
      ),
      true,
    ),
    group("cache", "Build Cache", "history", usage("Build Cache"), [], false),
  ];
}

/** Every row of the page for a snapshot. `busy` is a row id's sentence while an action on it runs. */
export function items(
  snapshot: Extract<Snapshot, { kind: "ok" }>,
  busy: ReadonlyMap<string, string>,
): ListItem[] {
  return [
    ...section(snapshot.containers.filter(isLive), "running", busy),
    ...section(
      snapshot.containers.filter((each) => !isLive(each)),
      "inactive",
      busy,
    ),
    ...resourceItems(snapshot.resources, busy),
  ];
}

/** The page's badge: how many containers run. */
export function runningCount(snapshot: Snapshot): number | undefined {
  if (snapshot.kind !== "ok") return undefined;
  const running = snapshot.containers.filter(
    (each) => each.state === "running",
  ).length;
  return running === 0 ? undefined : running;
}
