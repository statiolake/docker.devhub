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

    // The palette's entries (manifest `command.palette`): the page of the
    // Workspace the Editor is in.
    const current = async (): Promise<DockerPage | undefined> => {
      const active = await ctx.ui.active();
      const page =
        active === undefined ? undefined : pages.get(active.workspace.id);
      if (page === undefined) {
        ctx.ui.notify(
          "warning",
          "Show Docker's page of this Workspace first (the command show_page:statiolake/docker.devhub).",
        );
      }
      return page;
    };
    ctx.commands.register("refresh", async () => {
      await (await current())?.refresh();
    });
    ctx.commands.register("prune", async () => {
      await (await current())?.pruneAsk();
    });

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
