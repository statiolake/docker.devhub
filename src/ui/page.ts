/**
 * One Workspace's Docker page: reads the machine's Docker through the
 * `machine` part while it is shown (polling, and at once after each
 * action), draws it with `std/pages`, and takes the person's actions.
 *
 * A destructive action is asked first (`ui.ask`); a failure is told
 * (`ui.notify`), never dropped: Docker's refusal quoted, a failure nobody
 * foresaw by what did not work, its words in the log. Every press is
 * answered at once: a row being acted on is busy (spinner, no keys) until
 * its command ends, as is the toolbar's button that was pressed.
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
  DAEMON_HOW,
  isRefused,
  MACHINE,
  MISSING_HOW,
  type ComposeAction,
  type ComposeTarget,
  type ContainerAction,
  type Done,
  type PruneScope,
  type Snapshot,
  type Unavailable,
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
  /** A failure's own words, for the log. */
  log(text: string): void;
}

/** A failure in a sentence for the person; any other error's words go to the log. */
class Said extends Error {}

const GONE = new Said("もうありません。一覧を読み込み直しています。");
const UNREAD = new Said("Docker の状態をまだ読み込めていません。");

const words = (failure: unknown): string =>
  failure instanceof Error ? failure.message : String(failure);

/** Docker cannot be asked: what to say in the list's place. */
const unavailable = (why: Unavailable): { title: string; message: string } =>
  why.kind === "daemon"
    ? {
        title: "Docker が応答していません",
        message: `${DAEMON_HOW}（Docker の応答: ${why.said}）`,
      }
    : { title: "Docker が見つかりません", message: MISSING_HOW };

export class DockerPage {
  readonly #page: Page;
  readonly #deps: Deps;
  readonly #list: ListModel = listModel({
    id: "docker",
    sections: SECTIONS,
  });
  readonly #busy = new Map<string, string>();
  #snapshot: Snapshot | undefined;
  #failed = false;
  /** The toolbar's buttons at work: a press is answered on its button. */
  readonly #pressed = new Set<string>();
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

  /** 再読み込み or 再試行: shown on the button, and a failure in the list's place waits again. */
  async reload(): Promise<void> {
    if (this.#pressed.has(ACTION.refresh)) return;
    this.#pressed.add(ACTION.refresh);
    if (this.#failed || this.#snapshot?.kind === "unavailable") {
      this.#failed = false;
      this.#snapshot = undefined;
    }
    this.#draw();
    try {
      await this.refresh();
    } finally {
      this.#pressed.delete(ACTION.refresh);
      this.#draw();
    }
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
      this.#failed = false;
    } catch (failure: unknown) {
      this.#failed = true;
      this.#deps.log(`Docker's state could not be read: ${words(failure)}`);
    }
    this.#draw();
  }

  #draw(): void {
    const snapshot = this.#snapshot;
    const reading = this.#pressed.has(ACTION.refresh);
    const pruning = this.#pressed.has(ACTION.pruneAsk);
    const regions: PageNode[] = [
      {
        type: "toolbar",
        id: "bar",
        items: [
          {
            kind: "button",
            action: ACTION.refresh,
            label: "再読み込み",
            key: "R",
            icon: reading ? "loading~spin" : "refresh",
          },
          {
            kind: "button",
            action: ACTION.pruneAsk,
            label: "未使用のものを削除…",
            key: "gp",
            icon: pruning ? "loading~spin" : "trash",
            ...(pruning
              ? { disabled: "削除しています" }
              : snapshot?.kind === "ok"
                ? {}
                : { disabled: "Docker の状態を読み込めていません" }),
          },
        ],
      },
    ];
    const failure = (id: string, title: string, message: string): PageNode => ({
      type: "empty",
      id,
      state: "failure",
      title,
      message,
      buttons: [{ action: ACTION.refresh, label: "再試行" }],
    });
    if (this.#failed) {
      regions.push(
        failure(
          "failed",
          "Docker の状態を読み込めませんでした",
          "もう一度試してください。続くときは、コマンドラインの「Docker のログを表示」に理由があります。",
        ),
      );
    } else if (snapshot === undefined) {
      regions.push({
        type: "empty",
        id: "loading",
        state: "waiting",
        message: "Docker の状態を読み込み中…",
      });
    } else if (snapshot.kind === "unavailable") {
      const { title, message } = unavailable(snapshot.why);
      regions.push(failure("unavailable", title, message));
    } else {
      if (snapshot.containers.length === 0)
        regions.push({
          type: "text",
          id: "no-containers",
          text: "コンテナはまだありません。docker run や docker compose up で作ると、ここに並びます。",
        });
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
      if (name === ACTION.refresh) return await this.reload();
      if (name === ACTION.pruneAsk) return await this.pruneAsk();
      // A busy row is answered already: it says what it is doing.
      if (item.row === undefined || this.#busy.has(item.row)) return;
      const target = targetOf(item.row);
      if (target === undefined)
        throw new Error(`the page has no row "${item.row}"`);
      try {
        this.#list.apply({ row: item.row });
      } catch {
        // The list was read again since the key was pressed: that row is gone.
        throw GONE;
      }
      await this.#on(name, item.row, target);
    } catch (failure: unknown) {
      this.#tell(failure);
    }
  }

  #tell(failure: unknown): void {
    if (failure === GONE) void this.refresh();
    if (failure instanceof Said) {
      this.#deps.notify("error", failure.message);
      return;
    }
    this.#deps.log(words(failure));
    this.#deps.notify(
      "error",
      "Docker の操作を完了できませんでした。もう一度試してください。続くときは、コマンドラインの「Docker のログを表示」に理由があります。",
    );
  }

  /** Asks the machine part; Docker's refusal is thrown as the sentence it answered. */
  async #docker<T extends Json | void>(
    method: string,
    ...args: Json[]
  ): Promise<T> {
    const answer = await this.#deps.machine<T>(method, ...args);
    if (isRefused(answer)) throw new Said(answer.refused);
    return answer;
  }

  #snapshotOk(): Extract<Snapshot, { kind: "ok" }> {
    if (this.#snapshot?.kind !== "ok") throw UNREAD;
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
    this.#deps.notify("info", `コピーしました: ${text}`);
  }

  async #onContainer(name: string, row: string, id: string): Promise<void> {
    const container = this.#snapshotOk().containers.find(
      (each) => each.id === id,
    );
    if (container === undefined) throw GONE;
    switch (name) {
      case ACTION.activate:
      case ACTION.logs:
        return this.#busyWhile(row, "ログを開いています…", () =>
          this.#docker(MACHINE.logs, id, container.name),
        );
      case ACTION.bash:
        return this.#busyWhile(row, "シェルを開いています…", () =>
          this.#docker(MACHINE.bash, id, container.name),
        );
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
        return this.#busyWhile(row, "接続しています…", async () => {
          try {
            await this.#deps.attach(ref);
          } catch (failure: unknown) {
            this.#deps.log(`${container.name} not attached: ${words(failure)}`);
            throw new Said(
              `${container.name} をこのワークスペースのコンテナにできませんでした。使えるのは、ワークスペースのフォルダをマウントして動いているコンテナです。`,
            );
          }
        });
      }
      case ACTION.rebuild:
        return this.#compose(
          "rebuild",
          row,
          composeTarget([container], container.service),
          "リビルドしています…",
        );
      case ACTION.remove: {
        const force = isLive(container);
        const answer = await this.#deps.ask(
          `${container.name} を削除しますか？${force ? "動いているので、強制終了してから削除します。" : ""}`,
          [
            { id: "remove", label: "削除" },
            { id: "no", label: "キャンセル" },
          ],
        );
        if (answer !== "remove") return;
        return this.#container("remove", row, [id], force, "削除しています…");
      }
      case ACTION.start:
      case ACTION.stop:
      case ACTION.restart:
      case ACTION.pause:
      case ACTION.unpause: {
        const progress: Record<string, string> = {
          start: "開始しています…",
          stop: "停止しています…",
          restart: "再起動しています…",
          pause: "一時停止しています…",
          unpause: "再開しています…",
        };
        return this.#container(
          name,
          row,
          [id],
          false,
          progress[name] ?? "処理しています…",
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
    if (members.length === 0) throw GONE;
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
          `${name === "start" ? "開始" : name === "stop" ? "停止" : "再起動"}しています…`,
        );
      case ACTION.rebuild:
        return this.#compose("rebuild", row, compose, "リビルドしています…");
      case ACTION.down:
      case ACTION.downVolumes: {
        const volumes = name === ACTION.downVolumes;
        const answer = await this.#deps.ask(
          `${target.project} を停止して削除しますか？コンテナ${volumes ? "とボリュームを削除します。ボリュームのデータは戻せません。" : "とネットワークを削除します。"}`,
          [
            { id: "down", label: volumes ? "ボリュームも削除" : "削除" },
            { id: "no", label: "キャンセル" },
          ],
        );
        if (answer !== "down") return;
        return this.#compose(
          volumes ? "downVolumes" : "down",
          row,
          compose,
          "停止して削除しています…",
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
      this.#deps.notify("warning", UNREAD.message);
      return;
    }
    const scope = await this.#deps.ask<PruneScope>(
      "使われていないもののうち、どれを削除しますか？",
      [
        { id: "containers", label: "停止中のコンテナ" },
        { id: "images", label: "タグのない未使用のイメージ" },
        { id: "volumes", label: "未使用のボリューム（データは戻せません）" },
        { id: "networks", label: "未使用のネットワーク" },
        { id: "all", label: "すべて（ボリュームのデータは戻せません）" },
      ],
    );
    if (scope === undefined || this.#pressed.has(ACTION.pruneAsk)) return;
    this.#pressed.add(ACTION.pruneAsk);
    this.#draw();
    try {
      await this.#prune(scope, undefined, true);
    } catch (failure: unknown) {
      this.#tell(failure);
    } finally {
      this.#pressed.delete(ACTION.pruneAsk);
      this.#draw();
    }
  }

  /** Asks, then prunes; `row` is busy meanwhile when there is one. */
  async #prune(
    scope: PruneScope,
    row: string | undefined,
    asked = false,
  ): Promise<void> {
    const what: Record<PruneScope, string> = {
      containers: "停止中のコンテナをすべて削除しますか？",
      images: "どのコンテナも使っていない、タグのないイメージを削除しますか？",
      volumes:
        "どのコンテナも使っていないボリュームを削除しますか？データは戻せません。",
      networks: "どのコンテナも使っていないネットワークを削除しますか？",
      all: "停止中のコンテナと、未使用のネットワーク、イメージ、ボリュームをすべて削除しますか？ボリュームのデータは戻せません。",
    };
    if (!asked) {
      const answer = await this.#deps.ask(what[scope], [
        { id: "prune", label: "削除" },
        { id: "no", label: "キャンセル" },
      ]);
      if (answer !== "prune") return;
    }
    await this.#run(row, "削除しています…", async () => {
      const done = await this.#docker<Done>(MACHINE.prune, scope);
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
      this.#docker(MACHINE.container, action, ids, force),
    );
  }

  #compose(
    action: ComposeAction,
    row: string,
    target: ComposeTarget,
    sentence: string,
  ): Promise<void> {
    return this.#run(row, sentence, () =>
      this.#docker(MACHINE.compose, action, target as unknown as Json),
    );
  }

  /** Runs `fn` with the row busy. */
  async #busyWhile(
    row: string | undefined,
    sentence: string,
    fn: () => Promise<unknown>,
  ): Promise<void> {
    if (row === undefined) {
      await fn();
      return;
    }
    this.#busy.set(row, sentence);
    this.#draw();
    try {
      await fn();
    } finally {
      this.#busy.delete(row);
      this.#draw();
    }
  }

  /** Runs `fn` with the row busy, then reads Docker again whether it worked or not. */
  #run(
    row: string | undefined,
    sentence: string,
    fn: () => Promise<unknown>,
  ): Promise<void> {
    return this.#busyWhile(row, sentence, async () => {
      try {
        await fn();
      } finally {
        await this.refresh();
      }
    });
  }

  dispose(): void {
    this.#timer?.cancel();
    this.#timer = undefined;
    for (const subscription of this.#subscriptions) subscription.dispose();
    this.#subscriptions = [];
  }
}
