// Vigila la bandeja de entrada de cada cuenta con IMAP IDLE: el servidor avisa en cuanto llega un correo (o cambia
// uno, desde Outlook o el móvil) y se pide una vuelta de esa cuenta, en lugar de esperar a la de cada 5 minutos.
// Una conexión por cuenta, que se vuelve a abrir si se corta, cada vez más despacio mientras falle.

import type { ImapFlow } from "imapflow";
import type { Account, Settings } from "./config.js";
import { connect } from "./imap.js";
import type { SecretStore } from "./secrets.js";

const RETRY_MIN = 5_000;
const RETRY_MAX = 5 * 60_000;

export interface WatchDeps {
  secrets: SecretStore;
  settings: () => Settings;
  /** Ha cambiado algo en la bandeja de esa cuenta. */
  onChange: (accountId: string) => void;
}

export class InboxWatcher {
  private readonly watches = new Map<string, Watch>();

  constructor(private readonly deps: WatchDeps) {}

  /** Una vigilancia por cuenta configurada: abre las que faltan, cierra las de cuentas que ya no están o han cambiado. */
  reconcile(): void {
    const accounts = new Map(this.deps.settings().accounts.map((a) => [a.id, a]));
    for (const [id, w] of this.watches) {
      const a = accounts.get(id);
      if (!a || w.key !== keyOf(a)) {
        w.stop();
        this.watches.delete(id);
      }
    }
    for (const [id, a] of accounts) {
      if (this.watches.has(id)) continue;
      const w = new Watch(a, this.deps);
      this.watches.set(id, w);
      w.start();
    }
  }

  stop(): void {
    for (const w of this.watches.values()) w.stop();
    this.watches.clear();
  }
}

function keyOf(a: Account): string {
  return JSON.stringify([a.imap, a.auth, a.address]);
}

class Watch {
  readonly key: string;
  private stopped = false;
  private client: ImapFlow | null = null;
  private wake: (() => void) | null = null;
  private failing = false;

  constructor(
    private readonly account: Account,
    private readonly deps: WatchDeps,
  ) {
    this.key = keyOf(account);
  }

  start(): void {
    void this.loop();
  }

  stop(): void {
    this.stopped = true;
    this.wake?.();
    const c = this.client;
    if (c) void c.logout().catch(() => c.close());
  }

  private async loop(): Promise<void> {
    let delay = RETRY_MIN;
    while (!this.stopped) {
      const opened = Date.now();
      try {
        const client = await connect(this.account, this.deps.secrets, { idle: true });
        this.client = client;
        const closed = new Promise<void>((resolve) => client.once("close", () => resolve()));
        await client.mailboxOpen("INBOX", { readOnly: true });
        if (this.failing) console.log(`«${this.account.id}»: vuelve a vigilar la bandeja de entrada`);
        this.failing = false;
        const changed = () => this.deps.onChange(this.account.id);
        client.on("exists", changed);
        client.on("expunge", changed);
        client.on("flags", changed);
        if (this.stopped) void client.logout().catch(() => client.close());
        await closed;
      } catch (err) {
        if (!this.failing) console.warn(`«${this.account.id}»: no se puede vigilar la bandeja de entrada: ${(err as Error).message}`);
        this.failing = true;
      }
      this.client = null;
      if (this.stopped) return;
      // Una conexión que ha durado es un corte normal (el servidor cierra las largas): se vuelve enseguida.
      delay = Date.now() - opened > RETRY_MAX ? RETRY_MIN : Math.min(delay * 2, RETRY_MAX);
      await new Promise<void>((resolve) => {
        this.wake = resolve;
        setTimeout(resolve, delay).unref();
      });
      this.wake = null;
    }
  }
}
