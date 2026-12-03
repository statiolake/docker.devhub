/** The page's rows from a snapshot: sections, projects, keys, menus, busy. */
import type { ListRow } from "@devhub/api";
import { describe, expect, it } from "vitest";
import type { ContainerData, Snapshot } from "../src/protocol.js";
import {
  composeTarget,
  items,
  projectRow,
  runningCount,
  targetOf,
} from "../src/ui/model.js";

const container = (over: Partial<ContainerData>): ContainerData => ({
  id: "a".repeat(64),
  name: "x",
  image: "img",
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

const shop = { project: "shop", configFiles: ["/s/c.yml"], workingDir: "/s" };
const snapshot = (
  containers: ContainerData[],
): Extract<Snapshot, { kind: "ok" }> => ({
  kind: "ok",
  containers,
  resources: {
    usage: [
      {
        type: "Images",
        total: 2,
        active: 1,
        size: "1GB",
        reclaimable: "10MB (1%)",
      },
    ],
    images: [
      {
        id: "sha256:1",
        name: "node:22",
        size: "1GB",
        createdSince: "2 days ago",
      },
    ],
    volumes: [{ name: "pgdata", driver: "local" }],
    networks: [],
  },
});

const keys = (row: ListRow | undefined): string[] =>
  (row?.actions ?? []).map((each) => each.key ?? `(${each.name})`);

describe("the rows", () => {
  const all = items(
    snapshot([
      container({
        id: "1".repeat(64),
        name: "shop-api-1",
        service: "api",
        ...shop,
      }),
      container({
        id: "2".repeat(64),
        name: "shop-db-1",
        service: "db",
        state: "exited",
        status: "Exited (0)",
        ...shop,
      }),
      container({
        id: "3".repeat(64),
        name: "scratch",
        ports: "0.0.0.0:80->80/tcp",
      }),
    ]),
    new Map(),
  );
  const row = (id: string) => all.find((each) => each.id === id);

  it("groups by Compose project in each section, standalone containers after", () => {
    expect(all.map((each) => [each.section, each.id])).toEqual([
      ["running", projectRow("running", "shop")],
      ["running", `c:${"3".repeat(64)}`],
      ["inactive", projectRow("inactive", "shop")],
      ["resources", "r:images"],
      ["resources", "r:volumes"],
      ["resources", "r:networks"],
      ["resources", "r:cache"],
    ]);
    expect(
      row(projectRow("running", "shop"))?.children?.map((each) => each.label),
    ).toEqual(["api"]);
    expect(
      row(projectRow("inactive", "shop"))?.children?.map((each) => each.label),
    ).toEqual(["db"]);
  });

  it("gives a container the keys of its state, and the focused row's detail", () => {
    const running = row(`c:${"3".repeat(64)}`);
    expect(keys(running)).toEqual(["s", "r", "X", "L", "e", "W", "y"]);
    expect(running?.detail).toBe(`ID ${"3".repeat(12)} · 0.0.0.0:80->80/tcp`);
    expect(running?.description).toBe("img · Up");
    expect(running?.icon).toBe("play-circle");
    expect(running?.tone).toBe("added");
    const stopped = row(projectRow("inactive", "shop"))?.children?.[0];
    expect(keys(stopped)).toEqual(["S", "B", "X", "L", "y"]);
    expect(stopped?.tone).toBe("hint");
    expect(stopped?.detail).toContain("compose /s/c.yml");
  });

  it("puts every action in the menu, with the reason where it cannot be taken", () => {
    const stopped = row(projectRow("inactive", "shop"))?.children?.[0];
    const disabled = Object.fromEntries(
      (stopped?.menu ?? []).map((each) => [each.action, each.disabled]),
    );
    expect(disabled["stop"]).toBe("shop-db-1 is not running");
    expect(disabled["attach"]).toBe("shop-db-1 is not running");
    expect(disabled["bash"]).toBe("shop-db-1 is not running");
    expect(disabled["start"]).toBeUndefined();
    expect(disabled["logs"]).toBeUndefined();
  });

  it("gives a project the whole-project keys", () => {
    expect(keys(row(projectRow("running", "shop")))).toEqual([
      "S",
      "s",
      "r",
      "B",
      "d",
      "D",
      "y",
    ]);
    expect(keys(row(projectRow("inactive", "shop")))).toEqual([
      "S",
      "B",
      "d",
      "D",
      "y",
    ]);
  });

  it("takes a project's rebuild away when its files are not known, and says why in the menu", () => {
    const unknown = items(
      snapshot([container({ project: "x", service: "web", name: "x-web-1" })]),
      new Map(),
    );
    const project = unknown[0];
    expect(keys(project)).not.toContain("B");
    expect(
      project?.menu?.find((each) => each.action === "rebuild")?.disabled,
    ).toBe("Compose's files of this project are not known");
  });

  it("lists the resources with their totals and prune keys, collapsed", () => {
    const images = row("r:images");
    expect(images?.description).toBe(
      "2 (1 active) · 1GB · reclaimable 10MB (1%)",
    );
    expect(keys(images)).toEqual(["p", "P"]);
    expect(images?.collapsed).toBe(true);
    expect(images?.children?.[0]).toMatchObject({
      id: "i:sha256:1",
      label: "node:22",
    });
    expect(keys(row("r:cache"))).toEqual(["P"]);
  });

  it("marks a busy row and takes its keys away", () => {
    const id = `c:${"3".repeat(64)}`;
    const busy = items(
      snapshot([container({ id: "3".repeat(64), name: "scratch" })]),
      new Map([[id, "Stopping…"]]),
    );
    const one = busy.find((each) => each.id === id);
    expect(one?.description).toBe("Stopping…");
    expect(one?.icon).toBe("loading~spin");
    expect(one?.actions).toEqual([]);
    expect(one?.menu).toEqual([]);
  });
});

describe("targets", () => {
  it("reads a row id back", () => {
    expect(targetOf("c:abc")).toEqual({ kind: "container", id: "abc" });
    expect(targetOf(projectRow("running", "a:b"))).toEqual({
      kind: "project",
      section: "running",
      project: "a:b",
    });
    expect(targetOf("r:images")).toEqual({ kind: "resource", scope: "images" });
    expect(targetOf("v:pgdata")).toEqual({ kind: "volume", name: "pgdata" });
    expect(targetOf("zz")).toBeUndefined();
  });

  it("takes a project's files from whichever of its containers has them", () => {
    const target = composeTarget(
      [
        container({ project: "p", service: "a" }),
        container({
          project: "p",
          service: "b",
          configFiles: ["/c.yml"],
          workingDir: "/",
        }),
      ],
      null,
    );
    expect(target).toEqual({
      project: "p",
      service: null,
      configFiles: ["/c.yml"],
      workingDir: "/",
    });
    expect(() => composeTarget([container({})], null)).toThrow(
      /not a Compose project/u,
    );
  });

  it("counts the running ones for the badge", () => {
    expect(
      runningCount(snapshot([container({}), container({ state: "exited" })])),
    ).toBe(1);
    expect(
      runningCount(snapshot([container({ state: "exited" })])),
    ).toBeUndefined();
    expect(runningCount({ kind: "unavailable", message: "x" })).toBeUndefined();
  });
});
