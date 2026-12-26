// Conversaciones pospuestas: salen de la bandeja de entrada de Carta y vuelven a su hora, arriba y sin leer. Solo es cosa de
// Carta: en el servidor de correo no se mueven, y otros programas las siguen viendo en la bandeja. Se guardan en las
// preferencias, con un Message-ID de la conversación. Si llega una respuesta antes de la hora, vuelven con ella. Al leerlas
// después de volver, van a su sitio por la fecha del correo.

import type { Snooze, StoredMessage } from "./store.js";
import { setFlags, type PwaContext } from "./pwa.js";
import { HttpError } from "./web.js";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const MAX_AHEAD = 366 * DAY;
/** Las esperas para volver a intentar marcarla como no leída si no se llega al servidor de correo. */
const RETRIES = [MINUTE, 5 * MINUTE];
/** Lo que se mantiene arriba una que ha vuelto y no se lee. */
const REMEMBER = 90 * DAY;

export interface SnoozerDeps {
  markUnread?: (ctx: PwaContext, m: StoredMessage) => Promise<unknown>;
}

export class Snoozer {
  private timer: NodeJS.Timeout | undefined;
  private checking: NodeJS.Timeout | undefined;
  private running = false;
  /** Las que han vuelto y aún no se han podido marcar como no leídas: cuándo toca y cuántos intentos van. */
  private readonly unread = new Map<string, { snooze: Snooze; next: number; attempts: number }>();

  constructor(
    private readonly ctx: PwaContext,
    private readonly deps: SnoozerDeps = {},
  ) {}

  start(): void {
    this.running = true;
    this.ctx.store.subscribe(() => {
      // Mientras se sincroniza hay muchos avisos seguidos: se mira una vez.
      if (!this.running || this.checking || !this.ctx.prefs.snoozes().length) return;
      this.checking = setTimeout(() => {
        this.checking = undefined;
        this.check();
      }, 500);
      this.checking.unref();
    });
    // Las que volvieron justo antes de parar el servidor, sin llegar a marcarse.
    for (const s of this.ctx.prefs.snoozes()) if (s.back && s.marked === false) this.unread.set(`${s.account} ${s.messageId}`, { snooze: s, next: 0, attempts: 0 });
    this.check();
    this.tick();
  }

  stop(): void {
    this.running = false;
    clearTimeout(this.timer);
    clearTimeout(this.checking);
    this.checking = undefined;
  }

  /** Pospone la conversación de ese correo, o le cambia la hora. */
  snooze(msg: StoredMessage, at: number): void {
    if (!Number.isFinite(at)) throw new HttpError(400, "Falta la hora a la que tiene que volver");
    if (at <= Date.now()) throw new HttpError(400, "Esa hora ya ha pasado");
    if (at > Date.now() + MAX_AHEAD) throw new HttpError(400, "Se puede posponer, como mucho, a un año vista");
    const inbox = this.ctx.store.threadCopies(msg).filter((m) => this.inInbox(m));
    if (!inbox.length) throw new HttpError(400, "Solo se puede posponer lo que está en la bandeja de entrada");
    const anchor = [...inbox].reverse().find((m) => m.messageId);
    if (!anchor) throw new HttpError(400, "Ese correo no tiene Message-ID: no se puede posponer");
    const last = Math.max(...inbox.map((m) => m.date));
    this.save([...this.others(msg), { account: msg.account, messageId: anchor.messageId!, at, last, back: false }]);
  }

  /** Deja de estar pospuesta: vuelve a su sitio de la bandeja, por su fecha. */
  cancel(msg: StoredMessage): void {
    this.save(this.others(msg));
  }

  /** Las de las demás conversaciones. */
  private others(msg: StoredMessage): Snooze[] {
    const ids = new Set(this.ctx.store.threadCopies(msg).map((m) => m.messageId));
    for (const id of ids) this.unread.delete(`${msg.account} ${id}`);
    return this.ctx.prefs.snoozes().filter((s) => !(s.account === msg.account && ids.has(s.messageId)));
  }

  private save(list: Snooze[]): void {
    this.ctx.prefs.setSnoozes(list);
    this.ctx.store.setSnoozes(list);
    this.arm();
  }

  private inInbox(m: StoredMessage): boolean {
    const use = this.ctx.store.folder(m.account, m.folder)?.specialUse;
    return !m.draft && (use === "\\Inbox" || (use === "\\All" && m.labels.includes("\\Inbox")));
  }

  /** Quita las que ya no hacen falta: las que tienen una respuesta de otra persona posterior a posponerlas (vuelven ya, con
   *  ella) y las que han vuelto y ya se han leído, aquí o en otro programa. */
  private check(): void {
    const list = this.ctx.prefs.snoozes();
    const own = new Set(this.ctx.settings.accounts.map((a) => a.address.toLowerCase()));
    const left = list.filter((s) => {
      if (s.back && s.marked === false) return true;
      const inbox = this.ctx.store.threadOf(s.account, s.messageId).filter((m) => this.inInbox(m));
      if (s.back) return !inbox.at(-1)?.seen;
      return !inbox.some((m) => m.date > s.last && !m.reaction && !own.has(m.from?.address.toLowerCase() ?? ""));
    });
    if (left.length !== list.length) this.save(left);
  }

  private arm(): void {
    clearTimeout(this.timer);
    if (!this.running) return;
    const times = [...this.ctx.prefs.snoozes().filter((s) => !s.back).map((s) => s.at), ...[...this.unread.values()].map((u) => u.next)];
    if (!times.length) return;
    // Como mucho un minuto cada vez: si el reloj cambia o el equipo se duerme, se entera.
    this.timer = setTimeout(() => this.tick(), Math.min(Math.max(Math.min(...times) - Date.now(), 0), MINUTE));
    this.timer.unref();
  }

  private tick(): void {
    const now = Date.now();
    const list = this.ctx.prefs.snoozes();
    const next: Snooze[] = [];
    for (const s of list) {
      if (s.back ? s.at > now - REMEMBER : s.at > now) next.push(s);
      else if (!s.back) {
        const thread = this.ctx.store.threadOf(s.account, s.messageId);
        // Se archivó, se movió o se borró mientras tanto: no hay nada que devolver. Si no está en la copia, puede que se esté bajando otra vez.
        if (thread.length && !thread.some((m) => this.inInbox(m))) continue;
        const back = { ...s, back: true, marked: false };
        next.push(back);
        this.unread.set(`${s.account} ${s.messageId}`, { snooze: back, next: now, attempts: 0 });
      }
    }
    if (next.length !== list.length || next.some((s, i) => s !== list[i])) this.save(next);
    for (const [key, u] of this.unread) {
      if (u.next > now) continue;
      // Hasta saber cómo ha ido, que no se repita.
      u.next = Infinity;
      void this.markUnread(key, u);
    }
    this.arm();
  }

  /** Marca como no leído el último correo recibido de la conversación que ha vuelto. */
  private async markUnread(key: string, u: { snooze: Snooze; next: number; attempts: number }): Promise<void> {
    try {
      const inbox = this.ctx.store.threadOf(u.snooze.account, u.snooze.messageId).filter((m) => this.inInbox(m));
      const last = inbox[inbox.length - 1];
      if (!last) throw new Error("no está en la copia");
      if (last.seen) await (this.deps.markUnread ?? ((ctx, m) => setFlags(ctx, [m], "\\Seen", false)))(this.ctx, last);
      if (this.unread.get(key) === u) {
        this.unread.delete(key);
        // Desde ahora, si está leída es que se ha leído.
        const { account, messageId } = u.snooze;
        this.save(this.ctx.prefs.snoozes().map((s) => (s.account === account && s.messageId === messageId ? { ...s, marked: true } : s)));
      }
    } catch (err) {
      const wait = RETRIES[u.attempts++];
      console.error(`Ha vuelto una conversación pospuesta, pero no se ha podido marcar como no leída: ${(err as Error).message}`);
      if (wait === undefined) {
        if (this.unread.get(key) === u) this.unread.delete(key);
      } else u.next = Date.now() + wait;
    }
    this.arm();
  }
}
