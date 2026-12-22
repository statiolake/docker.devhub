/**
 * A container's logs as a buffer, and a shell in it as a terminal window.
 *
 * Logs: `docker logs --tail N -f` through `std/docker`'s `logs` (stdout and
 * stderr together), appended to a `listBuffer` that follows its last line.
 * One follow per container: Logs again closes the earlier buffer and starts
 * afresh. The API has no event for the person closing a buffer, so a follow
 * ends when the container does, when asked (`stopLogs`), when the part
 * stops, or when Logs is run again for it.
 */
import type { ExtensionContext, ListBuffer } from "@devhub/api";
import { logs } from "@devhub/api/std/docker";
import type { LineStream } from "@devhub/api/std/exec";
import type { Refused } from "../protocol.js";

interface Following {
  readonly stream: LineStream;
  readonly buffer: ListBuffer;
}

export class Logs {
  readonly #ctx: ExtensionContext;
  readonly #following = new Map<string, Following>();

  constructor(ctx: ExtensionContext) {
    this.#ctx = ctx;
  }

  /** Opens the log; refused, in a sentence, while the Workspace shows no Editor to put it in. */
  async open(id: string, name: string): Promise<Refused | void> {
    const workspace = this.#ctx.workspace;
    if (workspace === undefined)
      throw new Error("Docker's machine part runs in a Workspace's place");
    this.close(id);
    const tail = this.#ctx.settings.get<number>("log_tail");
    const stream = await logs(this.#ctx, id, { tail, follow: true });
    let buffer: ListBuffer;
    try {
      buffer = await workspace.editor.listBuffer(`docker logs ${name}`, "", {
        follow: true,
      });
    } catch (failure: unknown) {
      stream.cancel();
      await stream.ended.catch(() => undefined);
      this.#ctx.log.error(
        `logs of ${name}: no buffer: ${failure instanceof Error ? failure.message : String(failure)}`,
      );
      return {
        refused:
          "ログはエディタに表示します。このワークスペースのエディタを開いてから、もう一度試してください。",
      };
    }
    const held: Following = { stream, buffer };
    this.#following.set(id, held);
    void this.#pump(id, name, held);
  }

  async #pump(id: string, name: string, held: Following): Promise<void> {
    // Lines are appended in batches of what has arrived, one line each.
    for await (const line of held.stream) held.buffer.append(`${line}\n`);
    try {
      await held.stream.ended;
      held.buffer.append(`-- ${name} が終了しました。ログはここまでです --\n`);
    } catch (failure: unknown) {
      const cancelled = this.#following.get(id) !== held;
      if (cancelled) return;
      const said = failure instanceof Error ? failure.message : String(failure);
      held.buffer.append(
        "-- ログが途切れました。もう一度「ログ」を選ぶと、開き直します --\n",
      );
      this.#ctx.log.error(`logs of ${name}: ${said}`);
    }
    if (this.#following.get(id) === held) this.#following.delete(id);
  }

  /** Stops following `id` and closes its buffer; nothing if it is not followed. */
  close(id: string): void {
    const held = this.#following.get(id);
    if (held === undefined) return;
    this.#following.delete(id);
    held.stream.cancel();
    held.buffer.close();
  }

  endAll(): void {
    for (const id of [...this.#following.keys()]) this.close(id);
  }
}

/** `docker exec -it`: bash when the image has it, else sh. */
export async function openBash(
  ctx: ExtensionContext,
  id: string,
  name: string,
): Promise<void> {
  const workspace = ctx.workspace;
  if (workspace === undefined)
    throw new Error("Docker's machine part runs in a Workspace's place");
  await workspace.terminal.run(
    [
      "docker",
      "exec",
      "-it",
      id,
      "sh",
      "-c",
      "if command -v bash >/dev/null 2>&1; then exec bash; else exec sh; fi",
    ],
    { title: `docker: ${name}` },
  );
}
