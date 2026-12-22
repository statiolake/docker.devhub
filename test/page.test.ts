/** The page over fakes of DevHub's page and of the machine part. */
import type { ActionItem, Disposable, Json, Page, PageNode } from "@devhub/api";
import { describe, expect, it } from "vitest";
import { MACHINE, type ContainerData, type Snapshot } from "../src/protocol.js";
import { DockerPage, type Deps } from "../src/ui/page.js";

const A = "a".repeat(64);
const B = "b".repeat(64);
const S = "s".repeat(64);

const container = (over: Partial<ContainerData>): ContainerData => ({
  id: A,
  name: "scratch",
  image: "alpine",
  state: "running",
  status: "Up",
  ports: "",
  createdAt: "",
  project: null,
  service: null,
  configFiles: [],
  workingDir: null,
  ...over,
});

const resources = { usage: [], images: [], volumes: [], networks: [] };

class FakePage {
  rendered: (readonly PageNode[])[] = [];
  badge: (number | string | undefined)[] = [];
  #action: ((name: string, item: ActionItem) => void) | undefined;
  #show: (() => void) | undefined;
  #hide: (() => void) | undefined;
  render(regions: readonly PageNode[]): void {
    this.rendered.push(regions);
  }
  setBadge(badge: number | string | undefined): void {
    this.badge.push(badge);
  }
  onAction(fn: (name: string, item: ActionItem) => void): Disposable {
    this.#action = fn;
    return { dispose: () => (this.#action = undefined) };
  }
  onDidShow(fn: () => void): Disposable {
    this.#show = fn;
    return { dispose: () => undefined };
  }
  onDidHide(fn: () => void): Disposable {
    this.#hide = fn;
    return { dispose: () => undefined };
  }
  show(): void {
    this.#show?.();
  }
  hide(): void {
    this.#hide?.();
  }
  act(name: string, row?: string): void {
    this.#action?.(name, {
      node: "docker",
      ...(row === undefined ? {} : { row }),
    });
  }
  get last(): readonly PageNode[] {
    return this.rendered[this.rendered.length - 1] ?? [];
  }
}

interface Setup {
  page: FakePage;
  docker: DockerPage;
  calls: { method: string; args: Json[] }[];
  notes: [string, string][];
  logged: string[];
  asked: string[];
  copied: string[];
  attached: unknown[];
  timers: { fn: () => void; ms: number; cancelled: boolean }[];
  snapshot: Snapshot | Error;
  answer: string | undefined;
  failWith: Error | undefined;
  refuseWith: string | undefined;
  gate: Promise<void> | undefined;
}

function setup(first: Snapshot | Error): Setup {
  let current = first;
  const page = new FakePage();
  const state: Setup = {
    page,
    docker: undefined as unknown as DockerPage,
    calls: [],
    notes: [],
    logged: [],
    asked: [],
    copied: [],
    attached: [],
    timers: [],
    answer: undefined,
    failWith: undefined,
    refuseWith: undefined,
    gate: undefined,
    get snapshot() {
      return current;
    },
    set snapshot(next: Snapshot | Error) {
      current = next;
    },
  };
  const deps: Deps = {
    machine: async <T extends Json | void>(method: string, ...args: Json[]) => {
      state.calls.push({ method, args });
      if (method === MACHINE.snapshot) {
        if (current instanceof Error) throw current;
        return current as unknown as T;
      }
      if (state.gate !== undefined) await state.gate;
      if (state.failWith !== undefined) throw state.failWith;
      if (state.refuseWith !== undefined)
        return { refused: state.refuseWith } as unknown as T;
      if (method === MACHINE.prune)
        return {
          text: "未使用のイメージを削除し、1MB を空けました",
        } as unknown as T;
      return undefined as T;
    },
    ask: async (question, answers) => {
      state.asked.push(question);
      return answers.find((each) => each.id === state.answer)?.id;
    },
    notify: (kind, text) => state.notes.push([kind, text]),
    copy: async (text) => void state.copied.push(text),
    attach: async (ref) => void state.attached.push(ref),
    log: (text) => state.logged.push(text),
    interval: () => 5000,
    schedule: (fn, ms) => {
      const timer = { fn, ms, cancelled: false };
      state.timers.push(timer);
      return { cancel: () => void (timer.cancelled = true) };
    },
  };
  state.docker = new DockerPage(page as unknown as Page, deps);
  return state;
}

const flush = async (): Promise<void> => {
  for (let i = 0; i < 20; i++)
    await new Promise((resolve) => setImmediate(resolve));
};

const ok = (containers: ContainerData[]): Snapshot => ({
  kind: "ok",
  containers,
  resources,
});
const methods = (s: Setup): string[] => s.calls.map((each) => each.method);

describe("the page while shown", () => {
  it("says it is reading, reads when shown, draws the list and the badge, and polls", async () => {
    const s = setup(ok([container({})]));
    expect(s.page.last.map((node) => node.type)).toEqual(["toolbar", "empty"]);
    expect(s.page.last[1]).toMatchObject({
      state: "waiting",
      message: "Docker の状態を読み込み中…",
    });
    s.page.show();
    await flush();
    expect(s.page.last.map((node) => node.type)).toEqual(["toolbar", "list"]);
    expect(s.page.badge.at(-1)).toBe(1);
    expect(s.timers.map((timer) => timer.ms)).toEqual([5000]);
    s.timers[0]!.fn();
    await flush();
    expect(methods(s)).toEqual([MACHINE.snapshot, MACHINE.snapshot]);
    s.page.hide();
    expect(s.timers.at(-1)!.cancelled).toBe(true);
  });

  it("says what Docker said when it is not answering, with a way to read again", async () => {
    const s = setup({
      kind: "unavailable",
      why: { kind: "daemon", said: "nope" },
    });
    s.page.show();
    await flush();
    expect(s.page.last[1]).toMatchObject({
      type: "empty",
      state: "failure",
      title: "Docker が応答していません",
      message: expect.stringContaining("（Docker の応答: nope）") as string,
      buttons: [{ action: "refresh" }],
    });
    expect(s.page.last[0]).toMatchObject({
      items: [
        {},
        { action: "pruneAsk", disabled: "Docker の状態を読み込めていません" },
      ],
    });
    expect(s.page.badge.at(-1)).toBeUndefined();
    // 再試行 is answered at once: the place waits again.
    s.page.act("refresh");
    expect(s.page.last[1]).toMatchObject({ type: "empty", state: "waiting" });
    expect(s.page.last[0]).toMatchObject({
      items: [{ icon: "loading~spin" }, {}],
    });
    await flush();
    expect(s.page.last[1]).toMatchObject({ state: "failure" });
    expect(s.page.last[0]).toMatchObject({ items: [{ icon: "refresh" }, {}] });
  });

  it("says how to make a container when there is none", async () => {
    const s = setup(ok([]));
    s.page.show();
    await flush();
    expect(s.page.last.map((node) => node.type)).toEqual([
      "toolbar",
      "text",
      "list",
    ]);
  });

  it("says a read that failed, not an empty list", async () => {
    const s = setup(new Error("the machine part is not running"));
    s.page.show();
    await flush();
    expect(s.page.last[1]).toMatchObject({
      type: "empty",
      state: "failure",
      title: "Docker の状態を読み込めませんでした",
      buttons: [{ action: "refresh", label: "再試行" }],
    });
    expect(s.logged[0]).toContain("the machine part is not running");
  });

  it("reads again after a read that overlapped, so a change is never missed", async () => {
    const s = setup(ok([container({})]));
    const first = s.docker.refresh();
    const second = s.docker.refresh();
    await Promise.all([first, second]);
    expect(methods(s)).toEqual([MACHINE.snapshot, MACHINE.snapshot]);
  });
});

describe("the actions", () => {
  const row = `c:${A}`;

  async function shown(containers: ContainerData[]): Promise<Setup> {
    const s = setup(ok(containers));
    s.page.show();
    await flush();
    s.calls.length = 0;
    return s;
  }

  it("stops a container with its row busy meanwhile, then reads again", async () => {
    const s = await shown([container({})]);
    let release!: () => void;
    s.gate = new Promise((resolve) => (release = resolve));
    s.page.act("stop", row);
    await flush();
    const list = s.page.last[1] as unknown as {
      sections: { rows: { description: string; icon: string }[] }[];
    };
    expect(list.sections[0]!.rows[0]).toMatchObject({
      description: "停止しています…",
      icon: "loading~spin",
    });
    release();
    await flush();
    expect(s.calls.map((each) => [each.method, ...each.args])).toEqual([
      [MACHINE.container, "stop", [A], false],
      [MACHINE.snapshot],
    ]);
    expect(s.notes).toEqual([]);
  });

  it("tells a failure in Docker's words, and reads again", async () => {
    const s = await shown([container({})]);
    s.refuseWith =
      "Docker に断られました: Error response from daemon: No such container";
    s.page.act("stop", row);
    await flush();
    expect(s.notes).toEqual([
      [
        "error",
        "Docker に断られました: Error response from daemon: No such container",
      ],
    ]);
    expect(methods(s)).toEqual([MACHINE.container, MACHINE.snapshot]);
  });

  it("tells what nobody foresaw without the program's words, which it logs", async () => {
    const s = await shown([container({})]);
    s.failWith = new Error("EPIPE");
    s.page.act("stop", row);
    await flush();
    expect(s.notes[0]![1]).toMatch(/^Docker の操作を完了できませんでした/u);
    expect(s.notes[0]![1]).not.toContain("EPIPE");
    expect(s.logged).toEqual(["EPIPE"]);
  });

  it("asks before removing, forcing only a running one, and does nothing when declined", async () => {
    const s = await shown([container({})]);
    s.answer = "no";
    s.page.act("remove", row);
    await flush();
    expect(s.asked).toEqual([
      "scratch を削除しますか？動いているので、強制終了してから削除します。",
    ]);
    expect(s.calls).toEqual([]);
    s.answer = "remove";
    s.page.act("remove", row);
    await flush();
    expect(s.calls[0]).toEqual({
      method: MACHINE.container,
      args: ["remove", [A], true],
    });
  });

  it("acts on a whole Compose project, asking before a down", async () => {
    const project = {
      project: "shop",
      configFiles: ["/s/c.yml"],
      workingDir: "/s",
    };
    const s = await shown([
      container({ id: A, name: "shop-api-1", service: "api", ...project }),
      container({
        id: B,
        name: "shop-db-1",
        service: "db",
        state: "exited",
        ...project,
      }),
    ]);
    s.page.act("restart", "p:running:shop");
    await flush();
    expect(s.calls[0]).toEqual({
      method: MACHINE.compose,
      args: [
        "restart",
        {
          project: "shop",
          service: null,
          configFiles: ["/s/c.yml"],
          workingDir: "/s",
        },
      ],
    });
    s.calls.length = 0;
    s.answer = "down";
    s.page.act("downVolumes", "p:running:shop");
    await flush();
    expect(s.asked.at(-1)).toBe(
      "shop を停止して削除しますか？コンテナとボリュームを削除します。ボリュームのデータは戻せません。",
    );
    expect(s.calls[0]!.args[0]).toBe("downVolumes");
  });

  it("rebuilds one service of a project", async () => {
    const project = {
      project: "shop",
      configFiles: ["/s/c.yml"],
      workingDir: "/s",
    };
    const s = await shown([
      container({ id: A, name: "shop-api-1", service: "api", ...project }),
    ]);
    s.page.act("rebuild", row);
    await flush();
    expect(s.calls[0]!.args).toEqual([
      "rebuild",
      {
        project: "shop",
        service: "api",
        configFiles: ["/s/c.yml"],
        workingDir: "/s",
      },
    ]);
  });

  it("opens logs (also for Enter), a shell, and copies the name", async () => {
    const s = await shown([container({})]);
    for (const each of ["activate", "logs", "bash", "copy"]) {
      s.page.act(each, row);
      await flush();
    }
    expect(s.calls.map((each) => [each.method, ...each.args])).toEqual([
      [MACHINE.logs, A, "scratch"],
      [MACHINE.logs, A, "scratch"],
      [MACHINE.bash, A, "scratch"],
    ]);
    expect(s.copied).toEqual(["scratch"]);
    expect(s.notes).toEqual([["info", "コピーしました: scratch"]]);
  });

  it("attaches a container by its name, or by Compose's project and service", async () => {
    const s = await shown([
      container({}),
      container({ id: B, name: "shop-api-1", project: "shop", service: "api" }),
    ]);
    s.page.act("attach", row);
    s.page.act("attach", `p:running:shop`);
    s.page.act("attach", `c:${B}`);
    await flush();
    expect(s.attached).toEqual([
      { by: "name", name: "scratch" },
      { by: "compose", project: "shop", service: "api" },
    ]);
    // A project has no attach: it is told, not ignored.
    expect(s.notes.at(-1)![0]).toBe("error");
    expect(s.logged.at(-1)).toMatch(/a project has no action "attach"/u);
  });

  it("tells a container that went away between the read and the key", async () => {
    const s = await shown([container({})]);
    s.page.act("stop", `c:${S}`);
    await flush();
    expect(s.notes).toEqual([
      ["error", "もうありません。一覧を読み込み直しています。"],
    ]);
  });

  it("prunes a resource after asking, and tells what Docker freed", async () => {
    const s = await shown([container({})]);
    s.answer = "prune";
    s.page.act("prune", "r:images");
    await flush();
    expect(s.asked).toEqual([
      "どのコンテナも使っていない、タグのないイメージを削除しますか？",
    ]);
    expect(s.calls.map((each) => [each.method, ...each.args])).toEqual([
      [MACHINE.prune, "images"],
      [MACHINE.snapshot],
    ]);
    expect(s.notes).toEqual([
      ["info", "未使用のイメージを削除し、1MB を空けました"],
    ]);
  });

  it("asks which to prune from the toolbar, once", async () => {
    const s = await shown([container({})]);
    s.answer = "all";
    s.page.act("pruneAsk");
    await flush();
    expect(s.asked).toEqual(["使われていないもののうち、どれを削除しますか？"]);
    expect(s.calls[0]).toEqual({ method: MACHINE.prune, args: ["all"] });
  });

  it("reads again on Refresh", async () => {
    const s = await shown([container({})]);
    s.page.act("refresh");
    await flush();
    expect(methods(s)).toEqual([MACHINE.snapshot]);
  });
});
