// Seguimiento de aperturas (opcional): una imagen de 1×1 con un código único al final de cada correo que se envía con
// seguimiento. Al abrirlo, el programa del destinatario la pide y queda apuntado cuándo y con qué tipo de programa (nunca
// la IP). Se sirve en un puerto propio que no hace nada más, para publicar solo ese y no la app. Solo existe si hay
// MAIL_TRACKING_URL. Los datos, en <data>/tracking/: no se pueden reconstruir.

import Database from "better-sqlite3";
import { randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join } from "node:path";

const GIF = Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64");
const CODE = /^[A-Za-z0-9_-]{22}$/;
/** Lo que se pide nada más enviar no lo abre una persona: son antivirus y filtros que revisan el correo al llegar. */
const TOO_SOON = 10_000;
/** Varias peticiones seguidas del mismo programa son una sola apertura. */
const SAME_OPEN = 30_000;
/** Por correo: que nadie pueda llenar el disco pidiendo la imagen sin parar. */
const MAX_OPENS = 500;
/** Lo más que se mira a cada lado de una imagen propia para encontrar su etiqueta. */
const MAX_TAG = 4096;
const TEST_MS = 5 * 60_000;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS mails (
  code TEXT PRIMARY KEY,
  account TEXT NOT NULL,
  message_id TEXT NOT NULL,
  subject TEXT NOT NULL,
  to_json TEXT NOT NULL,
  sent_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS opens (
  code TEXT NOT NULL REFERENCES mails (code) ON DELETE CASCADE,
  at INTEGER NOT NULL,
  client TEXT NOT NULL,
  automatic INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS opens_code ON opens (code, at);
`;

export interface Open {
  at: number;
  client: string;
  /** La pidió un programa por su cuenta: no se sabe si alguien lo ha abierto. */
  automatic: boolean;
}

export interface TrackedMail {
  code: string;
  account: string;
  messageId: string;
  subject: string;
  to: string[];
  sentAt: number;
  opens: Open[];
}

/** Con qué se ha abierto, según su User-Agent. Gmail y Yahoo piden las imágenes desde sus servidores al abrir el correo;
 *  Apple Mail, si protege la actividad, las pide todas al recibirlo, se abra o no. */
export function clientOf(userAgent: string): { client: string; automatic: boolean } {
  const known: [RegExp, string][] = [
    [/GoogleImageProxy/i, "Gmail"],
    [/YahooMailProxy/i, "Yahoo"],
    [/Outlook|ms-office|MSOffice/i, "Outlook"],
    [/Thunderbird/i, "Thunderbird"],
  ];
  const hit = known.find(([re]) => re.test(userAgent));
  if (hit) return { client: hit[1], automatic: false };
  if (/^Mozilla\/5\.0$/.test(userAgent.trim())) return { client: "Apple Mail", automatic: true };
  if (!userAgent.trim() || /bot|crawl|spider|scan|curl|wget|python|java\/|go-http/i.test(userAgent)) return { client: "Un programa", automatic: true };
  const device: [RegExp, string][] = [
    [/iPhone|iPad/i, "iPhone o iPad"],
    [/Android/i, "Android"],
    [/Macintosh/i, "Mac"],
    [/Windows/i, "Windows"],
    [/Linux/i, "Linux"],
  ];
  return { client: device.find(([re]) => re.test(userAgent))?.[1] ?? "Otro programa", automatic: false };
}

export class Tracking {
  private readonly db: Database.Database;
  private readonly tests = new Map<string, { until: number; seen: boolean }>();

  constructor(
    dataDir: string,
    /** La dirección pública de la imagen, sin barra al final. */
    readonly url: string,
    private readonly onOpen: () => void = () => undefined,
  ) {
    // En su propia carpeta, sin los secretos al lado.
    const dir = join(dataDir, "tracking");
    if (dataDir !== ":memory:") mkdirSync(dir, { recursive: true, mode: 0o700 });
    this.db = new Database(dataDir === ":memory:" ? dataDir : join(dir, "tracking.db"));
    this.db.pragma("journal_mode = WAL");
    this.db.pragma("foreign_keys = ON");
    this.db.exec(SCHEMA);
  }

  /** Un código nuevo y la imagen que lo lleva. No cuenta hasta register. */
  pixel(): { code: string; html: string } {
    const code = randomBytes(16).toString("base64url");
    return { code, html: `<img src="${this.url}/${code}.gif" width="1" height="1" alt="" style="display:block;width:1px;height:1px;border:0">` };
  }

  register(m: Omit<TrackedMail, "opens" | "sentAt">, sentAt = Date.now()): void {
    this.db.prepare("INSERT INTO mails (code, account, message_id, subject, to_json, sent_at) VALUES (?, ?, ?, ?, ?, ?)").run(m.code, m.account, m.messageId, m.subject, JSON.stringify(m.to), sentAt);
  }

  /** Ya ha salido: desde ahora se cuenta si se abre demasiado pronto. */
  sent(code: string, at = Date.now()): void {
    this.db.prepare("UPDATE mails SET sent_at = ? WHERE code = ?").run(at, code);
  }

  forget(code: string): void {
    this.db.prepare("DELETE FROM mails WHERE code = ?").run(code);
  }

  /** Han pedido la imagen de ese código. */
  record(code: string, userAgent: string, now = Date.now()): void {
    const test = this.tests.get(code);
    if (test) {
      test.seen = true;
      return;
    }
    if (!CODE.test(code)) return;
    const mail = this.db.prepare("SELECT sent_at FROM mails WHERE code = ?").get(code) as { sent_at: number } | undefined;
    if (!mail) return;
    const { client, automatic } = clientOf(userAgent);
    const auto = automatic || now - mail.sent_at < TOO_SOON;
    const { n } = this.db.prepare("SELECT COUNT(*) AS n FROM opens WHERE code = ?").get(code) as { n: number };
    if (n >= MAX_OPENS) return;
    if (this.db.prepare("SELECT 1 FROM opens WHERE code = ? AND client = ? AND automatic = ? AND at > ?").get(code, client, auto ? 1 : 0, now - SAME_OPEN)) return;
    this.db.prepare("INSERT INTO opens (code, at, client, automatic) VALUES (?, ?, ?, ?)").run(code, now, client, auto ? 1 : 0);
    this.onOpen();
  }

  /** Quita de un cuerpo las imágenes de seguimiento propias: ni verlo en Carta ni citarlo cuenta como apertura. */
  strip(html: string): string {
    // Lo que llega aquí puede ser hostil: se recorre una sola vez, buscando el código hacia atrás desde cada «.gif». Con una
    // expresión regular para la etiqueta entera, muchos «<img» sin cerrar bloquearían el servidor durante minutos.
    const known = this.db.prepare("SELECT 1 FROM mails WHERE code = ?");
    let out = "";
    let done = 0;
    for (let gif = html.indexOf(".gif"); gif >= 0; gif = html.indexOf(".gif", gif + 4)) {
      const code = html.slice(Math.max(gif - 22, done), gif);
      if (!CODE.test(code) || html[gif - 23] !== "/") continue;
      if (!html.slice(Math.max(gif - 23 - this.url.length, 0), gif - 23).endsWith(this.url) && !known.get(code)) continue;
      // La etiqueta: desde el último «<» hasta el siguiente «>», y no más lejos de lo que mide una de verdad.
      const before = html.slice(Math.max(gif - MAX_TAG, done), gif);
      const open = before.lastIndexOf("<");
      const close = html.slice(gif, gif + MAX_TAG).indexOf(">");
      if (open < 0 || close < 0 || !/^<img\s/i.test(before.slice(open, open + 5))) continue;
      out += html.slice(done, gif - before.length + open);
      done = gif + close + 1;
    }
    return done ? out + html.slice(done) : html;
  }

  list(): TrackedMail[] {
    const opens = new Map<string, Open[]>();
    for (const o of this.db.prepare("SELECT code, at, client, automatic FROM opens ORDER BY at").all() as { code: string; at: number; client: string; automatic: number }[]) {
      const of = opens.get(o.code) ?? [];
      of.push({ at: o.at, client: o.client, automatic: !!o.automatic });
      opens.set(o.code, of);
    }
    return (this.db.prepare("SELECT * FROM mails ORDER BY sent_at DESC").all() as { code: string; account: string; message_id: string; subject: string; to_json: string; sent_at: number }[]).map((m) => ({
      code: m.code,
      account: m.account,
      messageId: m.message_id,
      subject: m.subject,
      to: JSON.parse(m.to_json) as string[],
      sentAt: m.sent_at,
      opens: opens.get(m.code) ?? [],
    }));
  }

  /** Para «Probar»: una imagen que carga el navegador; con tested se mira si ha llegado hasta aquí. */
  startTest(now = Date.now()): { id: string; url: string } {
    for (const [id, t] of this.tests) if (t.until < now) this.tests.delete(id);
    const id = randomBytes(16).toString("base64url");
    this.tests.set(id, { until: now + TEST_MS, seen: false });
    return { id, url: `${this.url}/${id}.gif` };
  }

  tested(id: string): boolean {
    return !!this.tests.get(id)?.seen;
  }

  close(): void {
    this.db.close();
  }
}

/** El servidor público de la imagen: la da para cualquier código, exista o no, y a todo lo demás responde 404. */
export function createPixelServer(tracking: Tracking): Server {
  const server = createServer({ requestTimeout: 10_000, headersTimeout: 5_000, keepAliveTimeout: 5_000 }, (req, res) => {
    if (req.method !== "GET" && req.method !== "HEAD") {
      res.writeHead(405, { Connection: "close" }).end();
      return;
    }
    const code = /^\/([A-Za-z0-9_-]{22})\.gif(?:\?|$)/.exec(req.url ?? "")?.[1];
    if (!code) {
      res.writeHead(404, { "Content-Length": 0 }).end();
      return;
    }
    if (req.method === "GET") {
      try {
        tracking.record(code, req.headers["user-agent"] ?? "");
      } catch (err) {
        console.error(`No se ha podido apuntar una apertura: ${(err as Error).message}`);
      }
    }
    res.writeHead(200, {
      "Content-Type": "image/gif",
      "Content-Length": GIF.length,
      // Que se vuelva a pedir cada vez que se abre.
      "Cache-Control": "no-store, no-cache, must-revalidate, private, max-age=0",
      "X-Content-Type-Options": "nosniff",
      "X-Robots-Tag": "noindex",
    });
    res.end(req.method === "HEAD" ? undefined : GIF);
  });
  server.maxConnections = 200;
  return server;
}
