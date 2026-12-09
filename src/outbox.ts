import { log } from "./log";

export type OutMsg =
  | { kind: "text"; text: string }
  | { kind: "buttons"; text: string; buttons: { id: string; title: string }[] };

type Sender = (recipient: string, msg: OutMsg) => Promise<void>;

const channels = new Map<string, Sender>();

/** userId format is "<channel>:<id>", e.g. "wa:62812..." or "web:abc123". */
export function registerChannel(prefix: string, sender: Sender): void {
  channels.set(prefix, sender);
}

export async function send(userId: string, msg: OutMsg): Promise<void> {
  const idx = userId.indexOf(":");
  const sender = channels.get(userId.slice(0, idx));
  if (!sender) {
    log.error({ userId }, "no channel registered for user");
    return;
  }
  await sender(userId.slice(idx + 1), msg);
}

export function rupiah(n: number): string {
  return "Rp " + new Intl.NumberFormat("id-ID").format(n);
}
