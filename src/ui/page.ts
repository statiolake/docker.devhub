/**
 * One Workspace's Docker page: reads the machine's Docker through the
 * `machine` part while it is shown (polling, and at once after each
 * action), draws it with `std/pages`, and takes the person's actions.
 *
 * A destructive action is asked first (`ui.ask`); a failure is told with
 * Docker's words (`ui.notify`), never dropped. A row being acted on is busy
 * (spinner, no keys) until its command ends.
 */
import type {
  ContainerRef,
  Disposable,
  Json,
  Page,
  PageNode,
} from "@devhub/api";
import { listModel, type ListModel } from "@devhub/api/std/pages";
import {
  MACHINE,
  type ComposeAction,
  type ComposeTarget,
  type ContainerAction,
  type Done,
  type PruneScope,
  type Snapshot,
} from "../protocol.js";
import {
  ACTION,
  composeTarget,
  isLive,
  items,
  runningCount,
  SECTIONS,
  targetOf,
  type Target,
} from "./model.js";

/** What the page needs of DevHub; the extension's `index.ts` wires them, the tests fake them. */
export interface Deps {
  machine<T extends Json | void>(method: string, ...args: Json[]): Promise<T>;
  ask<T extends string>(
    question: string,
    answers: readonly { readonly id: T; readonly label: string }[],
  ): Promise<T | undefined>;
  notify(kind: "info" | "warning" | "error", text: string): void;
  copy(text: string): Promise<void>;
  /** Attaches a container as this Workspace's toolchain. */
  attach(ref: ContainerRef): Promise<void>;
  /** The poll's interval in milliseconds. */
  interval(): number;
  schedule(fn: () => void, ms: number): { cancel(): void };
}

export class DockerPage {
  readonly #page: Page;
  readonly #deps: Deps;
  readonly #list: ListModel = listModel({
    id: "docker",
    sections: SECTIONS,
    emptyMessage: "Docker has no containers or resources.",
  });
  readonly #busy = new Map<string, string>();
  #snapshot: Snapshot | undefined;
  #failure: string | undefined;
  #shown = false;
  #timer: { cancel(): void } | undefined;
  #reading: Promise<void> | undefined;
  #again = false;
  #subscriptions: Disposable[] = [];

  constructor(page: Page, deps: Deps) {
    this.#page = page;
    this.#deps = deps;
    this.#subscriptions = [
      page.onAction((name, item) => void this.#action(name, item)),
      page.onDidShow(() => {
        this.#shown = true;
        void this.refresh();
      }),
      page.onDidHide(() => {
        this.#shown = false;
        this.#timer?.cancel();
        this.#timer = undefined;
      }),
    ];
    this.#draw();
  }

  /**
   * Reads Docker now; while shown, again after the interval. Reads never
   * overlap: one asked while another runs is read again after it, so what
   * an action changed is never missed.
   */
  refresh(): Promise<void> {
    this.#timer?.cancel();
    this.#timer = undefined;
    if (this.#reading !== undefined) {
      this.#again = true;
      return this.#reading;
    }
    this.#reading = this.#loop();
    return this.#reading;
  }

  async #loop(): Promise<void> {
    try {
      do {
        this.#again = false;
        await this.#read();
      } while (this.#again);
    } finally {
      this.#reading = undefined;
      if (this.#shown)
        this.#timer = this.#deps.schedule(
          () => void this.refresh(),
          this.#deps.interval(),
        );
    }
  }

  async #read(): Promise<void> {
    try {
      this.#snapshot = await this.#deps.machine<Snapshot>(MACHINE.snapshot);
      this.#failure = undefined;
    } catch (failure: unknown) {
      this.#failure =
        failure instanceof Error ? failure.message : String(failure);
    }
    this.#draw();
  }

  #draw(): void {
    const regions: PageNode[] = [
      {
        type: "toolbar",
        id: "bar",
        items: [
          {
            kind: "button",
            action: ACTION.refresh,
            label: "Refresh",
            key: "R",
            icon: "refresh",
          },
          {
            kind: "button",
            action: ACTION.pruneAsk,
            label: "Prune…",
            key: "gp",
            icon: "trash",
            ...(this.#snapshot?.kind === "ok"
              ? {}
              : { disabled: "Docker is not answering" }),
          },
        ],
      },
    ];
    const snapshot = this.#snapshot;
    if (this.#failure !== undefined) {
      regions.push({
        type: "empty",
        id: "failed",
        message: `Docker's state could not be read: ${this.#failure}`,
        buttons: [{ action: ACTION.refresh, label: "Try again", key: "R" }],
      });
    } else if (snapshot === undefined) {
      regions.push({
        type: "empty",
        id: "loading",
        message: "Reading Docker…",
      });
    } else if (snapshot.kind === "unavailable") {
      regions.push({
        type: "empty",
        id: "unavailable",
        message: snapshot.message,
        buttons: [{ action: ACTION.refresh, label: "Try again", key: "R" }],
      });
    } else {
      this.#list.set(items(snapshot, this.#busy));
      regions.push(this.#list.render());
    }
    this.#page.render(regions);
    this.#page.setBadge(
      snapshot === undefined ? undefined : runningCount(snapshot),
    );
  }

  // ---- actions ----------------------------------------------------------------------

  async #action(
    name: string,
    item: { node?: string; row?: string },
  ): Promise<void> {
    try {
      if (name === ACTION.refresh) return await this.refresh();
      if (name === ACTION.pruneAsk) return await this.pruneAsk();
      if (item.row === undefined) return;
      const target = targetOf(item.row);
      if (target === undefined)
        throw new Error(`the page has no row "${item.row}"`);
      try {
        this.#list.apply({ row: item.row });
      } catch {
        // The list was read again since the key was pressed: that row is gone.
        throw new Error(
          `that ${target.kind} is gone; the list is being read again`,
        );
      }
      await this.#on(name, item.row, target);
    } catch (failure: unknown) {
      this.#deps.notify(
        "error",
        failure instanceof Error ? failure.message : String(failure),
      );
    }
  }

  #snapshotOk(): Extract<Snapshot, { kind: "ok" }> {
    if (this.#snapshot?.kind !== "ok")
      throw new Error("Docker has not been read yet");
    return this.#snapshot;
  }

  async #on(name: string, row: string, target: Target): Promise<void> {
    switch (target.kind) {
      case "container":
        return this.#onContainer(name, row, target.id);
      case "project":
        return this.#onProject(name, row, target);
      case "resource":
        return this.#onResource(name, row, target.scope);
      case "image":
      case "volume":
      case "network":
        if (name === ACTION.copy) return this.#copy(this.#nameOf(target));
        throw new Error(`a ${target.kind} has no action "${name}"`);
    }
  }

  #nameOf(target: Target): string {
    const resources = this.#snapshotOk().resources;
    switch (target.kind) {
      case "image":
        return (
          resources.images.find((each) => each.id === target.id)?.name ??
          target.id
        );
      case "volume":
        return target.name;
      case "network":
        return (
          resources.networks.find((each) => each.id === target.id)?.name ??
          target.id
        );
      default:
        throw new Error("not a resource");
    }
  }

  async #copy(text: string): Promise<void> {
    await this.#deps.copy(text);
    this.#deps.notify("info", `Copied ${text}`);
  }

  async #onContainer(name: string, row: string, id: string): Promise<void> {
    const container = this.#snapshotOk().containers.find(
      (each) => each.id === id,
    );
    if (container === undefined)
      throw new Error("that container is gone; the list is being read again");
    switch (name) {
      case ACTION.activate:
      case ACTION.logs:
        await this.#deps.machine(MACHINE.logs, id, container.name);
        return;
      case ACTION.bash:
        await this.#deps.machine(MACHINE.bash, id, container.name);
        return;
      case ACTION.copy:
        return this.#copy(container.name);
      case ACTION.attach: {
        const ref: ContainerRef =
          container.project !== null && container.service !== null
            ? {
                by: "compose",
                project: container.project,
                service: container.service,
              }
            : { by: "name", name: container.name };
        await this.#deps.attach(ref);
        return;
      }
      case ACTION.rebuild:
        return this.#compose(
          "rebuild",
          row,
          composeTarget([container], container.service),
          `Rebuilding ${container.name}…`,
        );
      case ACTION.remove: {
        const force = isLive(container);
        const answer = await this.#deps.ask(
          `Remove ${container.name}${force ? " (it is running: it will be killed)" : ""}?`,
          [
            { id: "remove", label: "Remove" },
            { id: "no", label: "Cancel" },
          ],
        );
        if (answer !== "remove") return;
        return this.#container("remove", row, [id], force, `Removing…`);
      }
      case ACTION.start:
      case ACTION.stop:
      case ACTION.restart:
      case ACTION.pause:
      case ACTION.unpause: {
        const progress: Record<string, string> = {
          start: "Starting…",
          stop: "Stopping…",
          restart: "Restarting…",
          pause: "Pausing…",
          unpause: "Unpausing…",
        };
        return this.#container(
          name,
          row,
          [id],
          false,
          progress[name] ?? "Working…",
        );
      }
      default:
        throw new Error(`a container has no action "${name}"`);
    }
  }

  async #onProject(
    name: string,
    row: string,
    target: Extract<Target, { kind: "project" }>,
  ): Promise<void> {
    const members = this.#snapshotOk().containers.filter(
      (each) => each.project === target.project,
    );
    if (members.length === 0)
      throw new Error("that project is gone; the list is being read again");
    if (name === ACTION.copy) return this.#copy(target.project);
    const compose = composeTarget(members, null);
    switch (name) {
      case ACTION.start:
      case ACTION.stop:
      case ACTION.restart:
        return this.#compose(
          name,
          row,
          compose,
          `${name === "start" ? "Starting" : name === "stop" ? "Stopping" : "Restarting"}…`,
        );
      case ACTION.rebuild:
        return this.#compose("rebuild", row, compose, "Rebuilding…");
      case ACTION.down:
      case ACTION.downVolumes: {
        const volumes = name === ACTION.downVolumes;
        const answer = await this.#deps.ask(
          `Take ${target.project} down${volumes ? " and remove its volumes" : ""}? Its containers are removed.`,
          [
            { id: "down", label: volumes ? "Down and remove volumes" : "Down" },
            { id: "no", label: "Cancel" },
          ],
        );
        if (answer !== "down") return;
        return this.#compose(
          volumes ? "downVolumes" : "down",
          row,
          compose,
          "Taking down…",
        );
      }
      default:
        throw new Error(`a project has no action "${name}"`);
    }
  }

  async #onResource(
    name: string,
    row: string,
    scope: Extract<Target, { kind: "resource" }>["scope"],
  ): Promise<void> {
    if (name === ACTION.pruneAll) return this.#prune("all", row);
    if (name !== ACTION.prune)
      throw new Error(`Docker's ${scope} have no action "${name}"`);
    if (scope === "images" || scope === "volumes" || scope === "networks")
      return this.#prune(scope, row);
    throw new Error(`Docker's ${scope} have no prune here`);
  }

  /** The toolbar's Prune…: asks which, then prunes. */
  async pruneAsk(): Promise<void> {
    if (this.#snapshot?.kind !== "ok") {
      this.#deps.notify(
        "warning",
        "Docker is not answering, so there is nothing to prune.",
      );
      return;
    }
    const scope = await this.#deps.ask<PruneScope>(
      "Prune what Docker does not use?",
      [
        { id: "containers", label: "Stopped containers" },
        { id: "images", label: "Unused images (dangling)" },
        { id: "volumes", label: "Unused volumes (their data is lost)" },
        { id: "networks", label: "Unused networks" },
        { id: "all", label: "All of them" },
      ],
    );
    if (scope === undefined) return;
    try {
      await this.#prune(scope, undefined, true);
    } catch (failure: unknown) {
      this.#deps.notify(
        "error",
        failure instanceof Error ? failure.message : String(failure),
      );
    }
  }

  /** Asks, then prunes; `row` is busy meanwhile when there is one. */
  async #prune(
    scope: PruneScope,
    row: string | undefined,
    asked = false,
  ): Promise<void> {
    const what: Record<PruneScope, string> = {
      containers: "all stopped containers",
      images: "images no container uses (dangling ones only)",
      volumes: "volumes no container uses (their data is lost)",
      networks: "networks no container uses",
      all: "stopped containers, unused networks, images and volumes (their data is lost)",
    };
    if (!asked) {
      const answer = await this.#deps.ask(`Remove ${what[scope]}?`, [
        { id: "prune", label: "Prune" },
        { id: "no", label: "Cancel" },
      ]);
      if (answer !== "prune") return;
    }
    await this.#run(row, "Pruning…", async () => {
      const done = await this.#deps.machine<Done>(MACHINE.prune, scope);
      this.#deps.notify("info", done.text);
    });
  }

  #container(
    action: ContainerAction | string,
    row: string,
    ids: string[],
    force: boolean,
    sentence: string,
  ): Promise<void> {
    return this.#run(row, sentence, () =>
      this.#deps.machine(MACHINE.container, action, ids, force),
    );
  }

  #compose(
    action: ComposeAction,
    row: string,
    target: ComposeTarget,
    sentence: string,
  ): Promise<void> {
    return this.#run(row, sentence, () =>
      this.#deps.machine(MACHINE.compose, action, target as unknown as Json),
    );
  }

  /** Runs `fn` with the row busy, then reads Docker again whether it worked or not. */
  async #run(
    row: string | undefined,
    sentence: string,
    fn: () => Promise<unknown>,
  ): Promise<void> {
    if (row !== undefined) {
      this.#busy.set(row, sentence);
      this.#draw();
    }
    try {
      await fn();
    } finally {
      if (row !== undefined) this.#busy.delete(row);
      await this.refresh();
    }
  }

  dispose(): void {
    this.#timer?.cancel();
    this.#timer = undefined;
    for (const subscription of this.#subscriptions) subscription.dispose();
    this.#subscriptions = [];
  }
}
