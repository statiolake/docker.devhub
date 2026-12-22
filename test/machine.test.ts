/**
 * The `machine` part against a `docker` that is a script: its snapshot, its
 * actions' argv, a daemon that is down, a docker that is missing, the logs
 * followed and stopped, and a shell in a container.
 */
import type { ExtensionContext, ListBuffer } from "@devhub/api";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest";
import { activate, deactivate } from "../src/machine/index.js";
import { MACHINE, type Snapshot } from "../src/protocol.js";
import { FakeDocker, ID_A, ID_C, PS, RESOURCES } from "./fakeDocker.js";

let fake: FakeDocker;
let path: string | undefined;

beforeAll(async () => {
  fake = await FakeDocker.make();
  path = process.env["PATH"];
});
afterAll(async () => {
  await fake.dispose();
});

type Handler = (...args: unknown[]) => unknown;

interface Run {
  handlers: Map<string, Handler>;
  buffers: {
    title: string;
    text: string[];
    closed: boolean;
    options: unknown;
  }[];
  terminals: { argv: readonly string[]; options: unknown }[];
  logged: string[];
  call(method: string, ...args: unknown[]): Promise<unknown>;
}

function start(): Run {
  const run: Run = {
    handlers: new Map(),
    buffers: [],
    terminals: [],
    logged: [],
    call: async (method, ...args) => {
      const handler = run.handlers.get(method);
      if (handler === undefined) throw new Error(`no handler ${method}`);
      return handler(...args);
    },
  };
  const ctx = {
    place: { role: "machine", root: "/w" },
    workspace: {
      info: { id: "w", label: "w", folder: "/w", machine: { kind: "local" } },
      editor: {
        listBuffer: async (
          title: string,
          _text: string,
          options: unknown,
        ): Promise<ListBuffer> => {
          const buffer = {
            title,
            text: [] as string[],
            closed: false,
            options,
          };
          run.buffers.push(buffer);
          return {
            append: (text: string) => void buffer.text.push(text),
            close: () => void (buffer.closed = true),
          };
        },
      },
      terminal: {
        run: async (argv: readonly string[], options: unknown) =>
          void run.terminals.push({ argv, options }),
      },
    },
    settings: { get: (name: string) => (name === "log_tail" ? 50 : undefined) },
    log: {
      info: (text: string) => run.logged.push(text),
      error: (text: string) => run.logged.push(text),
    },
    handle: (method: string, fn: Handler) => {
      run.handlers.set(method, fn);
      return { dispose: () => run.handlers.delete(method) };
    },
  } as unknown as ExtensionContext;
  void activate(ctx);
  return run;
}

beforeEach(async () => {
  process.env["PATH"] = `${fake.directory}:${path ?? ""}`;
  await fake.daemon(true);
  await fake.say({ ps: PS, ...RESOURCES });
  await fake.calls();
});
afterEach(() => {
  deactivate?.();
  process.env["PATH"] = path;
});

describe("the snapshot", () => {
  it("reads containers with their Compose labels, and the resources", async () => {
    const run = start();
    const snapshot = (await run.call(MACHINE.snapshot)) as Snapshot;
    expect(await fake.calls()).toContain(
      "ps --all --no-trunc --format {{json .}}",
    );
    if (snapshot.kind !== "ok") throw new Error("unavailable");
    expect(
      snapshot.containers.map((each) => [
        each.name,
        each.state,
        each.project,
        each.service,
      ]),
    ).toEqual([
      ["shop-api-1", "running", "shop", "api"],
      ["shop-db-1", "exited", "shop", "db"],
      ["scratch", "running", null, null],
    ]);
    expect(snapshot.containers[0]).toMatchObject({
      configFiles: ["/s/compose.yml", "/s/override.yml"],
      workingDir: "/s",
      ports: "0.0.0.0:8080->80/tcp",
    });
    expect(snapshot.resources.images.map((each) => each.name)).toEqual([
      "node:22",
      "222222222222",
    ]);
    expect(snapshot.resources.volumes).toEqual([
      { name: "pgdata", driver: "local" },
    ]);
    expect(snapshot.resources.networks[0]?.name).toBe("shop_default");
    expect(snapshot.resources.usage.map((each) => each.type)).toEqual([
      "Images",
      "Containers",
      "Local Volumes",
      "Build Cache",
    ]);
  });

  it("says a daemon that does not answer, in Docker's words", async () => {
    await fake.daemon(false);
    const snapshot = (await start().call(MACHINE.snapshot)) as Snapshot;
    expect(snapshot).toEqual({
      kind: "unavailable",
      why: {
        kind: "daemon",
        said: expect.stringMatching(
          /^failed to connect to the docker API/u,
        ) as string,
      },
    });
  });

  it("says a docker that is not there", async () => {
    process.env["PATH"] = "/nonexistent-devhub-test";
    const snapshot = (await start().call(MACHINE.snapshot)) as Snapshot;
    expect(snapshot).toEqual({
      kind: "unavailable",
      why: { kind: "missing" },
    });
  });

  it("throws what is not Docker refusing", async () => {
    await fake.say({ ps: "nonsense\n" });
    await expect(start().call(MACHINE.snapshot)).rejects.toThrow(
      /docker ps answered a line DevHub cannot read/u,
    );
  });
});

describe("the actions", () => {
  it("runs a container's action as argv, and refuses what it does not know", async () => {
    const run = start();
    await run.call(MACHINE.container, "stop", [ID_A, ID_C], false);
    await run.call(MACHINE.container, "unpause", [ID_A], false);
    expect(await fake.calls()).toEqual([
      `stop ${ID_A} ${ID_C}`,
      `unpause ${ID_A}`,
    ]);
    await expect(
      run.call(MACHINE.container, "explode", [ID_A], false),
    ).rejects.toThrow(/action must be one of/u);
    await expect(
      run.call(MACHINE.container, "stop", [], false),
    ).rejects.toThrow(/no container named/u);
    await expect(
      run.call(MACHINE.container, "stop", "x", false),
    ).rejects.toThrow(/list of container ids/u);
  });

  it("removes with force only when told, and says Docker's refusal", async () => {
    const run = start();
    expect(await run.call(MACHINE.container, "remove", [ID_A], false)).toEqual({
      refused: expect.stringMatching(
        /^Docker に断られました: .*cannot remove a running container/u,
      ) as string,
    });
    expect(await fake.calls()).toEqual([`rm ${ID_A}`]);
  });

  const shop = {
    project: "shop",
    service: null,
    configFiles: ["/s/compose.yml", "/s/override.yml"],
    workingDir: "/s",
  };

  it("runs Compose by project, files and service", async () => {
    const run = start();
    await run.call(MACHINE.compose, "stop", {
      ...shop,
      configFiles: [],
      workingDir: null,
    });
    await run.call(MACHINE.compose, "rebuild", { ...shop, service: "api" });
    await run.call(MACHINE.compose, "downVolumes", shop);
    expect(await fake.calls()).toEqual([
      "compose -p shop stop",
      "compose -p shop --project-directory /s -f /s/compose.yml -f /s/override.yml up --detach --build api",
      "compose -p shop --project-directory /s -f /s/compose.yml -f /s/override.yml down --volumes",
    ]);
  });

  it("refuses a rebuild with no files and a down of one service, saying why", async () => {
    const run = start();
    await expect(
      run.call(MACHINE.compose, "rebuild", { ...shop, configFiles: [] }),
    ).rejects.toThrow(/Compose's files of shop are not known/u);
    await expect(
      run.call(MACHINE.compose, "down", { ...shop, service: "api" }),
    ).rejects.toThrow(/down takes a whole project/u);
    expect(await fake.calls()).toEqual([]);
  });

  it("prunes one scope or all four, and answers what Docker said", async () => {
    const run = start();
    expect(await run.call(MACHINE.prune, "volumes")).toEqual({
      text: "未使用のボリュームを削除し、1MB を空けました",
    });
    const all = (await run.call(MACHINE.prune, "all")) as { text: string };
    expect(all.text.split("\n")).toHaveLength(4);
    expect(await fake.calls()).toEqual([
      "volume prune --force",
      "container prune --force",
      "network prune --force",
      "image prune --force --all",
      "volume prune --force",
    ]);
    await expect(run.call(MACHINE.prune, "system")).rejects.toThrow(
      /scope must be one of/u,
    );
  });
});

describe("logs and a shell", () => {
  it("follows a container's log into a buffer, stdout and stderr, until stopped", async () => {
    await fake.follow(true);
    try {
      const run = start();
      await run.call(MACHINE.logs, ID_A, "shop-api-1");
      const buffer = run.buffers[0]!;
      expect(buffer.title).toBe("docker logs shop-api-1");
      expect(buffer.options).toEqual({ follow: true });
      await waitFor(() => buffer.text.length >= 2);
      expect(buffer.text.sort()).toEqual(["first-line\n", "second-line\n"]);
      expect(await fake.calls()).toEqual([`logs --tail 50 --follow ${ID_A}`]);
      await run.call(MACHINE.stopLogs, ID_A);
      expect(buffer.closed).toBe(true);
      // Stopping is not a failure to tell.
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(buffer.text.some((text) => text.startsWith("--"))).toBe(false);
      expect(run.logged).toEqual([]);
    } finally {
      await fake.follow(false);
    }
  });

  it("starts the follow afresh when Logs is run again, and ends them with the part", async () => {
    await fake.follow(true);
    try {
      const run = start();
      await run.call(MACHINE.logs, ID_A, "a");
      await run.call(MACHINE.logs, ID_A, "a");
      expect(run.buffers.map((each) => each.closed)).toEqual([true, false]);
      await run.call(MACHINE.logs, ID_C, "scratch");
      deactivate?.();
      expect(run.buffers.map((each) => each.closed)).toEqual([
        true,
        true,
        true,
      ]);
    } finally {
      await fake.follow(false);
    }
  });

  it("says in the buffer when a log ends with its container", async () => {
    const run = start();
    await run.call(MACHINE.logs, ID_A, "shop-api-1");
    const buffer = run.buffers[0]!;
    await waitFor(() =>
      buffer.text.some((text) =>
        text.startsWith("-- shop-api-1 が終了しました"),
      ),
    );
    expect(buffer.closed).toBe(false);
  });

  it("opens a shell in the Workspace's terminal: bash when there is one, else sh", async () => {
    const run = start();
    await run.call(MACHINE.bash, ID_A, "shop-api-1");
    expect(run.terminals).toEqual([
      {
        argv: [
          "docker",
          "exec",
          "-it",
          ID_A,
          "sh",
          "-c",
          "if command -v bash >/dev/null 2>&1; then exec bash; else exec sh; fi",
        ],
        options: { title: "docker: shop-api-1" },
      },
    ]);
  });
});

async function waitFor(done: () => boolean): Promise<void> {
  const until = Date.now() + 10_000;
  while (!done()) {
    if (Date.now() > until) throw new Error("timed out");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}
