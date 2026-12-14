/**
 * Docker Containers' `ui` part: a Worker with no Node, one page for every
 * Workspace. Each page is a `DockerPage` over its Workspace's `machine`
 * part (`part("machine", { workspace })`).
 */
import type {
  ContainerRef,
  ExtensionContext,
  Json,
  PartModule,
} from "@devhub/api";
import { DockerPage, type Deps } from "./page.js";

/** The Worker's own timers, which the API's ES2022-only types do not name. */
const timers = globalThis as unknown as {
  setTimeout(fn: () => void, ms: number): number;
  clearTimeout(id: number): void;
};

const part: PartModule = {
  activate(ctx: ExtensionContext) {
    const pages = new Map<string, DockerPage>();

    // Pages opened and not yet drawn, by Workspace: `pages.show` opens the
    // page, and its `onOpen` makes the `DockerPage` a command waits for.
    const opening = new Map<string, (page: DockerPage) => void>();

    // The palette's entries (manifest `command.palette`): the page of the
    // Workspace the Editor is in, shown first when it is not open (its pane
    // closed, or never opened: the extension starts on the command).
    const current = async (): Promise<DockerPage | undefined> => {
      const active = await ctx.ui.active();
      if (active === undefined) {
        ctx.ui.notify(
          "warning",
          "Docker's commands act on the Workspace whose Editor is shown: show its Editor, or open Docker's page (Page: Docker).",
        );
        return undefined;
      }
      const id = active.workspace.id;
      const open = pages.get(id);
      if (open !== undefined) return open;
      const drawn = new Promise<DockerPage>((resolve) =>
        opening.set(id, resolve),
      );
      await ctx.pages.show(id);
      return pages.get(id) ?? (await drawn);
    };
    ctx.commands.register(
      "refresh",
      async () => {
        await (await current())?.refresh();
      },
      { title: "Read Docker's containers and resources again" },
    );
    ctx.commands.register(
      "prune",
      async () => {
        await (await current())?.pruneAsk();
      },
      { title: "Choose what unused Docker data to prune" },
    );

    ctx.pages.onOpen((page, workspace) => {
      const machine = ctx.part("machine", { workspace: workspace.id });
      const deps: Deps = {
        machine: <T extends Json | void>(method: string, ...args: Json[]) =>
          machine.call<T>(method, ...args),
        ask: (question, answers) => ctx.ui.ask(question, answers),
        notify: (kind, text) => ctx.ui.notify(kind, text),
        copy: (text) => ctx.clipboard.write(text),
        attach: async (ref: ContainerRef) =>
          (await ctx.workspaces.get(workspace.id)).attachContainer(ref),
        interval: () => ctx.settings.get<number>("interval"),
        schedule: (fn, ms) => {
          const id = timers.setTimeout(fn, ms);
          return { cancel: () => timers.clearTimeout(id) };
        },
      };
      const docker = new DockerPage(page, deps);
      pages.get(workspace.id)?.dispose();
      pages.set(workspace.id, docker);
      opening.get(workspace.id)?.(docker);
      opening.delete(workspace.id);
      page.onDidClose(() => {
        // A page opened again since is not this one's to end.
        if (pages.get(workspace.id) !== docker) return;
        pages.delete(workspace.id);
        docker.dispose();
      });
    });
  },
};

export const { activate } = part;
