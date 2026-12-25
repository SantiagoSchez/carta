// Correos programados: los envía el servidor a su hora, aunque la app esté cerrada. Cada uno vive entero en
// <data>/scheduled/<id>/ (mail.json, body.html y sus adjuntos) hasta que sale. Si a su hora el servidor está parado, sale
// al volver. Nunca se envía dos veces: solo se reintenta lo que es seguro que no ha salido.

import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { convert } from "html-to-text";
import { deleteDraftOnServer, freeze, resolveReplacedDraftId, saveDraftFromPwa, sendFromPwa, smtpTransport, type Outgoing, type Transport } from "./outgoing.js";
import { Pgp } from "./pgp.js";
import type { PwaContext } from "./pwa.js";
import { HttpError } from "./web.js";
import { findAccount } from "./config.js";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** Las esperas entre intentos cuando no se llega al servidor de correo; la última se repite… */
const RETRIES = [MINUTE, 5 * MINUTE, 15 * MINUTE, HOUR];
/** …hasta que ha pasado un día de su hora. */
const GIVE_UP = 24 * HOUR;
const MAX_AHEAD = 366 * 24 * HOUR;
const INTERRUPTED = "El servidor se paró mientras lo enviaba y no se sabe si salió. Búscalo en Enviados antes de enviarlo otra vez.";

interface Job {
  id: string;
  at: number;
  /** Cuándo toca (at, o el siguiente intento). */
  next: number;
  state: "waiting" | "sending" | "failed";
  attempts: number;
  error: string | null;
  snippet: string;
  /** Sin el cuerpo ni los adjuntos, que van en sus ficheros. */
  mail: Omit<Outgoing, "html" | "attachments">;
  files: { name: string; filename: string; size: number }[];
}

export interface ScheduledSummary {
  id: string;
  account: string;
  at: string;
  state: Job["state"];
  /** Por qué no salió, o por qué se está reintentando. */
  error: string | null;
  /** Con un intento fallido, cuándo es el siguiente. */
  retryAt: string | null;
  to: string[];
  subject: string;
  snippet: string;
  attachments: string[];
}

export interface ScheduledDeps {
  transport?: (ctx: PwaContext) => Transport;
  after?: Parameters<typeof sendFromPwa>[3];
  saveDraft?: (ctx: PwaContext, input: Outgoing) => Promise<{ draftId: string | null; messageId: string }>;
  removeDraft?: typeof deleteDraftOnServer;
}

/** ¿Es seguro que no ha salido? Solo si no se llegó a conectar o el servidor lo rechazó por ahora (4xx). */
function retriable(err: { command?: string; responseCode?: number }, submitted: boolean): boolean {
  return !submitted || err.command === "CONN" || (!!err.responseCode && err.responseCode >= 400 && err.responseCode < 500);
}

export class Scheduled {
  private readonly dir: string;
  private readonly jobs = new Map<string, Job>();
  /** Los que se están enviando, cambiando o pasando a borrador. */
  private readonly busy = new Set<string>();
  private timer: NodeJS.Timeout | undefined;
  private running = false;

  constructor(
    private readonly ctx: PwaContext,
    private readonly deps: ScheduledDeps = {},
  ) {
    this.dir = join(ctx.dataDir, "scheduled");
    if (!existsSync(this.dir)) return;
    for (const id of readdirSync(this.dir)) {
      const path = join(this.dir, id, "mail.json");
      // Sin mail.json, se quedó a medio guardar: nunca se dio por programado.
      if (!existsSync(path)) {
        rmSync(join(this.dir, id), { recursive: true, force: true });
        continue;
      }
      try {
        const job = JSON.parse(readFileSync(path, "utf8")) as Job;
        if (job.state === "sending") {
          Object.assign(job, { state: "failed", error: INTERRUPTED });
          this.persist(job);
        }
        this.jobs.set(id, job);
      } catch (err) {
        console.error(`No se puede leer el correo programado ${id}: ${(err as Error).message}`);
      }
    }
  }

  start(): void {
    this.running = true;
    this.arm();
  }

  /** Deja de enviar y espera, como mucho ms, a lo que esté saliendo. */
  async stop(ms = 0): Promise<void> {
    this.running = false;
    clearTimeout(this.timer);
    const end = Date.now() + ms;
    while (this.busy.size && Date.now() < end) await new Promise((r) => setTimeout(r, 100));
  }

  list(): ScheduledSummary[] {
    return [...this.jobs.values()]
      .sort((a, b) => a.at - b.at)
      .map((j) => ({
        id: j.id,
        account: j.mail.account,
        at: new Date(j.at).toISOString(),
        state: j.state,
        error: j.error,
        retryAt: j.state === "waiting" && j.attempts ? new Date(j.next).toISOString() : null,
        to: [...j.mail.to, ...j.mail.cc, ...j.mail.bcc],
        subject: j.mail.subject,
        snippet: j.snippet,
        attachments: j.files.map((f) => f.filename),
      }));
  }

  counts(): { total: number; failed: number } {
    const all = [...this.jobs.values()];
    return { total: all.length, failed: all.filter((j) => j.state === "failed").length };
  }

  async schedule(input: Outgoing, at: number): Promise<ScheduledSummary> {
    this.checkTime(at);
    // Cifrado se guardaría aquí en claro hasta su hora: igual que en Borradores, no se hace.
    if (input.pgp?.encrypt) throw new HttpError(400, "Los correos marcados para cifrar no se pueden programar: hasta su hora estarían sin cifrar en el servidor");
    if (input.pgp?.sign && !(await new Pgp(this.ctx.dataDir, this.ctx.secrets, this.ctx.prefs).ownKeyInfo(input.account))) {
      throw new HttpError(409, "Esta cuenta no tiene clave PGP para firmar: configúrala en Ajustes › PGP");
    }
    const { html, files, thread } = await freeze(this.ctx, input);
    const { html: _html, attachments: _attachments, ...rest } = input;
    const job: Job = {
      id: randomBytes(12).toString("hex"),
      at,
      next: at,
      state: "waiting",
      attempts: 0,
      error: null,
      snippet: convert(html, { wordwrap: false, selectors: [{ selector: "img", format: "skip" }] }).replace(/\s+/g, " ").trim().slice(0, 200),
      mail: { ...rest, ...(thread ? { thread } : {}) },
      files: files.map((f, i) => ({ name: `${i}.bin`, filename: f.filename, size: f.content.length })),
    };
    const dir = join(this.dir, job.id);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    try {
      writeFileSync(join(dir, "body.html"), html, { mode: 0o600 });
      files.forEach((f, i) => writeFileSync(join(dir, `${i}.bin`), f.content, { mode: 0o600 }));
      this.persist(job);
    } catch (err) {
      rmSync(dir, { recursive: true, force: true });
      throw err;
    }
    // Ocupado mientras se quita el borrador: que no salga antes de saber si queda uno por borrar.
    this.busy.add(job.id);
    this.jobs.set(job.id, job);
    try {
      if (input.replaces?.id || input.replaces?.messageId) await this.dropDraft(job, input);
    } finally {
      this.release(job.id);
    }
    console.log(`Programado desde «${job.mail.account}» para ${new Date(at).toISOString()}`);
    return this.list().find((s) => s.id === job.id)!;
  }

  reschedule(id: string, at: number): void {
    this.checkTime(at);
    const job = this.take(id);
    try {
      this.update(job, { at, next: at, state: "waiting", attempts: 0, error: null });
    } finally {
      this.release(id);
    }
  }

  /** Lo envía ya. Si no sale, lanza el error y lo deja como fallido: quien lo ha pedido lo está viendo. */
  async sendNow(id: string): Promise<void> {
    const job = this.take(id);
    await this.deliver(job, false);
    if (job.state === "failed") throw new HttpError(502, job.error!);
  }

  /** Deja de estar programado y vuelve a Borradores, para editarlo. */
  async toDraft(id: string): Promise<{ draftId: string | null; messageId: string }> {
    const job = this.take(id);
    try {
      const { pgp: _pgp, ...input } = this.load(job);
      const saved = await (this.deps.saveDraft ?? saveDraftFromPwa)(this.ctx, input);
      this.forget(id);
      return saved;
    } finally {
      this.release(id);
    }
  }

  remove(id: string): void {
    this.take(id);
    try {
      this.forget(id);
    } finally {
      this.release(id);
    }
  }

  private checkTime(at: number): void {
    if (!Number.isFinite(at)) throw new HttpError(400, "Falta la hora de envío");
    if (at < Date.now() - MINUTE) throw new HttpError(400, "Esa hora ya ha pasado");
    if (at > Date.now() + MAX_AHEAD) throw new HttpError(400, "Se puede programar, como mucho, a un año vista");
  }

  private take(id: string): Job {
    const job = this.jobs.get(id);
    if (!job) throw new HttpError(404, "Ese correo ya no está programado: puede que ya haya salido");
    if (this.busy.has(id)) throw new HttpError(409, "Ese correo está saliendo ahora mismo");
    this.busy.add(id);
    return job;
  }

  private release(id: string): void {
    this.busy.delete(id);
    this.ctx.store.changed();
    this.arm();
  }

  private forget(id: string): void {
    rmSync(join(this.dir, id), { recursive: true, force: true });
    this.jobs.delete(id);
  }

  private update(job: Job, change: Partial<Job>): void {
    this.persist({ ...job, ...change });
    Object.assign(job, change);
  }

  private persist(job: Job): void {
    const path = join(this.dir, job.id, "mail.json");
    writeFileSync(`${path}.tmp`, JSON.stringify(job), { mode: 0o600 });
    renameSync(`${path}.tmp`, path);
  }

  /** El correo entero, con los adjuntos otra vez como subidas. */
  private load(job: Job): Outgoing {
    const dir = join(this.dir, job.id);
    return {
      ...job.mail,
      html: readFileSync(join(dir, "body.html"), "utf8"),
      attachments: job.files.map((f) => ({ upload: this.ctx.uploads.put(f.filename, readFileSync(join(dir, f.name))).id })),
    };
  }

  private async dropDraft(job: Job, input: Outgoing): Promise<void> {
    const replaces = input.replaces?.id ? { ...input.replaces, id: resolveReplacedDraftId(input.replaces.id) } : input.replaces;
    try {
      await (this.deps.removeDraft ?? deleteDraftOnServer)(this.ctx, findAccount(this.ctx.settings, input.account), replaces);
      const { replaces: _gone, ...mail } = job.mail;
      this.update(job, { mail });
      this.ctx.syncer.syncSoon(input.account, 0);
    } catch (err) {
      // Se queda apuntado en el correo: se borra al enviarlo o al devolverlo a Borradores.
      console.warn(`Programado, pero no se ha podido quitar su borrador: ${(err as Error).message}`);
    }
  }

  private arm(): void {
    clearTimeout(this.timer);
    if (!this.running) return;
    const waiting = [...this.jobs.values()].filter((j) => j.state === "waiting" && !this.busy.has(j.id));
    if (!waiting.length) return;
    // Como mucho un minuto cada vez: si el reloj cambia o el equipo se duerme, se entera.
    const wait = Math.min(Math.max(Math.min(...waiting.map((j) => j.next)) - Date.now(), 0), MINUTE);
    this.timer = setTimeout(() => this.tick(), wait);
    this.timer.unref();
  }

  private tick(): void {
    for (const job of this.jobs.values()) {
      if (job.state !== "waiting" || this.busy.has(job.id) || job.next > Date.now()) continue;
      this.busy.add(job.id);
      void this.deliver(job, true);
    }
    this.arm();
  }

  /** Con el correo ya ocupado. No lanza: el resultado queda en su estado. */
  private async deliver(job: Job, retry: boolean): Promise<void> {
    let submitted = false;
    let sent = false;
    let cause: unknown;
    try {
      // Apuntado antes de enviar: si el servidor se para a medias, al volver no se envía otra vez.
      this.update(job, { state: "sending", attempts: job.attempts + 1 });
      this.ctx.store.changed();
      const smtp = (this.deps.transport ?? smtpTransport)(this.ctx);
      const watched: Transport = async (account) => {
        const t = await smtp(account).catch((err: unknown) => {
          cause = err;
          throw err;
        });
        return {
          sendMail: async (m) => {
            submitted = true;
            try {
              const r = await t.sendMail(m);
              sent = true;
              return r;
            } catch (err) {
              cause = err;
              throw err;
            }
          },
        };
      };
      await sendFromPwa(this.ctx, this.load(job), watched, this.deps.after);
      this.forget(job.id);
    } catch (err) {
      if (sent) {
        // Salió, y falló lo de después: que no parezca que hay que enviarlo otra vez.
        this.jobs.delete(job.id);
        console.error(`Enviado el programado ${job.id}, pero no se ha podido limpiar: ${(err as Error).message}`);
        return;
      }
      const error = (err as Error).message.replace(/^No se ha enviado: /, "");
      // Un HttpError que no viene del envío (falta la clave, no existe la cuenta…) no se arregla esperando.
      const again = retry && !!cause && !(cause instanceof HttpError) && retriable(cause as { command?: string; responseCode?: number }, submitted) && Date.now() < job.at + GIVE_UP;
      const next = Date.now() + RETRIES[Math.min(job.attempts, RETRIES.length) - 1]!;
      console.error(`No ha salido el correo programado ${job.id}${again ? ` (otro intento a las ${new Date(next).toISOString()})` : ""}: ${error}`);
      try {
        this.update(job, again ? { state: "waiting", next, error } : { state: "failed", error });
      } catch (e) {
        // Sin poder apuntarlo (disco lleno), al menos que en esta ejecución no se repita.
        Object.assign(job, { state: "failed", error });
        console.error(`No se ha podido guardar su estado: ${(e as Error).message}`);
      }
    } finally {
      this.release(job.id);
    }
  }
}
