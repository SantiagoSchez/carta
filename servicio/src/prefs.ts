// Preferencias de la PWA que son del usuario y no se pueden reconstruir: conversaciones fijadas y pospuestas, remitentes de
// los que se muestran siempre las imágenes (o si se muestran las de todos), lo aprendido de cada servidor al enviar, los botones de twb y su dirección, y si se buscan las
// imágenes de los remitentes. En <data>/preferencias.json (entra en la copia de seguridad).

import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Pin, Snooze } from "./store.js";
import type { TwbAction } from "./twb.js";

/** Si el servidor guarda solo la copia de lo enviado por SMTP («server») o hay que dejarla con APPEND («append»). */
export type SentCopy = "server" | "append";

export type SpamRuleKind = "trusted" | "junk" | "none";

interface Data {
  pins: Pin[];
  snoozes: Snooze[];
  remoteImages: string[];
  blockedRemoteImages: string[];
  allRemoteImages: boolean;
  trustedSenders: string[];
  junkSenders: string[];
  sentCopy: Record<string, SentCopy>;
  twbActions: TwbAction[];
  twbBrowserUrl: string;
  pgpSignByDefault: Record<string, boolean>;
  trackByDefault: boolean;
  senderImages: boolean;
}

export class Prefs {
  private readonly path: string;
  private data: Data;

  constructor(dataDir: string) {
    this.path = join(dataDir, "preferencias.json");
    const raw = existsSync(this.path) ? (JSON.parse(readFileSync(this.path, "utf8")) as Partial<Data>) : {};
    this.data = {
      pins: raw.pins ?? [],
      snoozes: raw.snoozes ?? [],
      remoteImages: raw.remoteImages ?? [],
      blockedRemoteImages: raw.blockedRemoteImages ?? [],
      allRemoteImages: raw.allRemoteImages ?? false,
      trustedSenders: raw.trustedSenders ?? [],
      junkSenders: raw.junkSenders ?? [],
      sentCopy: raw.sentCopy ?? {},
      twbActions: raw.twbActions ?? [],
      twbBrowserUrl: raw.twbBrowserUrl ?? "",
      pgpSignByDefault: raw.pgpSignByDefault ?? {},
      trackByDefault: raw.trackByDefault ?? false,
      senderImages: raw.senderImages ?? false,
    };
  }

  pins(): Pin[] {
    return [...this.data.pins];
  }

  /** Fija o suelta una conversación: al fijar se guarda un Message-ID suyo; al soltar, se quitan todos los suyos. */
  setPinned(account: string, messageIds: string[], pinned: boolean): void {
    const ids = new Set(messageIds);
    const rest = this.data.pins.filter((p) => !(p.account === account && ids.has(p.messageId)));
    const first = messageIds[0];
    this.data.pins = pinned && first ? [...rest, { account, messageId: first }] : rest;
    this.save();
  }

  /** Las conversaciones pospuestas y las que ya han vuelto (ver snooze.ts). */
  snoozes(): Snooze[] {
    return [...this.data.snoozes];
  }

  setSnoozes(list: Snooze[]): void {
    this.data.snoozes = list;
    this.save();
  }

  remoteImages(): string[] {
    return [...this.data.remoteImages];
  }

  blockedRemoteImages(): string[] {
    return [...this.data.blockedRemoteImages];
  }

  /** Si se muestran siempre las imágenes de fuera de todos los correos, salvo los de Correo no deseado. Las reglas y excepciones se conservan. */
  allRemoteImages(): boolean {
    return this.data.allRemoteImages;
  }

  setAllRemoteImages(on: boolean): void {
    this.data.allRemoteImages = on;
    this.save();
  }

  /**
   * Estado de imágenes remotas de una dirección. Si se permiten todas (allRemoteImages) y el correo no está en Correo no
   * deseado (inJunk), no cuenta ninguna regla, tampoco las excepciones, y «rule» es null. Si no, prioridad:
   *   1. Excepción bloqueada exacta (blockedRemoteImages)
   *   2. Dirección exacta permitida (remoteImages)
   *   3. Dominio permitido «*@dominio» (remoteImages)
   */
  remoteStatusFor(address: string | undefined, inJunk = false): { allowed: boolean; rule: string | null; blocked: boolean } {
    if (this.data.allRemoteImages && !inJunk) return { allowed: true, rule: null, blocked: false };
    if (!address) return { allowed: false, rule: null, blocked: false };
    const addr = address.trim().toLowerCase();
    if (this.data.blockedRemoteImages.includes(addr)) return { allowed: false, rule: addr, blocked: true };
    if (this.data.remoteImages.includes(addr)) return { allowed: true, rule: addr, blocked: false };
    const at = addr.lastIndexOf("@");
    if (at > 0) {
      const domainRule = `*@${addr.slice(at + 1)}`;
      if (this.data.remoteImages.includes(domainRule)) return { allowed: true, rule: domainRule, blocked: false };
    }
    return { allowed: false, rule: null, blocked: false };
  }

  /** Regla que permite las imágenes de esa dirección (la propia dirección o «*@dominio»), o null. */
  remoteRuleFor(address: string | undefined): string | null {
    const s = this.remoteStatusFor(address);
    return s.allowed ? s.rule : null;
  }

  allowsRemote(address: string | undefined): boolean {
    return this.remoteStatusFor(address).allowed;
  }

  setRemoteImages(rule: string, allowed: boolean): void {
    const normalized = normalizeRemoteRule(rule);
    const rest = this.data.remoteImages.filter((x) => x !== normalized);
    this.data.remoteImages = allowed ? [...rest, normalized].sort() : rest;
    if (allowed && !normalized.startsWith("*@")) {
      this.data.blockedRemoteImages = this.data.blockedRemoteImages.filter((x) => x !== normalized);
    }
    this.save();
  }

  setBlockedRemoteImages(address: string, blocked: boolean): void {
    const exact = normalizeExactEmail(address);
    const rest = this.data.blockedRemoteImages.filter((x) => x !== exact);
    this.data.blockedRemoteImages = blocked ? [...rest, exact].sort() : rest;
    if (blocked) {
      this.data.remoteImages = this.data.remoteImages.filter((x) => x !== exact);
    }
    this.save();
  }

  /** Remitentes o dominios deseados: lo que llegue de ellos a Correo no deseado pasa a la bandeja de entrada. */
  trustedSenders(): string[] {
    return [...this.data.trustedSenders];
  }

  /** Remitentes o dominios no deseados: lo que llegue de ellos a la bandeja de entrada pasa a Correo no deseado. */
  junkSenders(): string[] {
    return [...this.data.junkSenders];
  }

  /** Veredicto para una dirección: dirección exacta tiene prioridad sobre «*@dominio». */
  spamVerdict(address: string | undefined): "trusted" | "junk" | null {
    if (!address) return null;
    const addr = address.trim().toLowerCase();
    if (this.data.trustedSenders.includes(addr)) return "trusted";
    if (this.data.junkSenders.includes(addr)) return "junk";
    const at = addr.lastIndexOf("@");
    if (at > 0) {
      const domainRule = `*@${addr.slice(at + 1)}`;
      if (this.data.trustedSenders.includes(domainRule)) return "trusted";
      if (this.data.junkSenders.includes(domainRule)) return "junk";
    }
    return null;
  }

  /** Fija o quita una regla de deseado / no deseado y devuelve el estado anterior para poder deshacer. */
  setSpamRule(rule: string, kind: SpamRuleKind): { rule: string; prev: SpamRuleKind } {
    const normalized = normalizeRemoteRule(rule);
    const prev: SpamRuleKind = this.data.trustedSenders.includes(normalized)
      ? "trusted"
      : this.data.junkSenders.includes(normalized)
        ? "junk"
        : "none";
    this.data.trustedSenders = this.data.trustedSenders.filter((x) => x !== normalized);
    this.data.junkSenders = this.data.junkSenders.filter((x) => x !== normalized);
    if (kind === "trusted") this.data.trustedSenders = [...this.data.trustedSenders, normalized].sort();
    else if (kind === "junk") this.data.junkSenders = [...this.data.junkSenders, normalized].sort();
    this.save();
    return { rule: normalized, prev };
  }

  /** Lo aprendido de cada cuenta al enviar el primer correo (ver outgoing.ts). */
  sentCopy(account: string): SentCopy | undefined {
    return this.data.sentCopy[account];
  }

  setSentCopy(account: string, mode: SentCopy): void {
    this.data.sentCopy = { ...this.data.sentCopy, [account]: mode };
    this.save();
  }

  /** Los botones de twb de la barra del lector (Ajustes › twb), en su orden. */
  twbActions(): TwbAction[] {
    return [...this.data.twbActions];
  }

  setTwbActions(actions: TwbAction[]): void {
    this.data.twbActions = actions;
    this.save();
  }

  /** La dirección con la que el navegador abre twb (Ajustes › twb); "" si es la misma que usa el servidor. */
  twbBrowserUrl(): string {
    return this.data.twbBrowserUrl;
  }

  setTwbBrowserUrl(url: string): void {
    this.data.twbBrowserUrl = url;
    this.save();
  }

  /** Si la cuenta firma con PGP por defecto al abrir el editor. */
  pgpSignByDefault(account: string): boolean {
    return !!this.data.pgpSignByDefault[account];
  }

  setPgpSignByDefault(account: string, on: boolean): void {
    this.data.pgpSignByDefault = { ...this.data.pgpSignByDefault, [account]: on };
    this.save();
  }

  /** Si los correos se envían con seguimiento de aperturas salvo que se quite (tracking.ts). */
  trackByDefault(): boolean {
    return this.data.trackByDefault;
  }

  setTrackByDefault(on: boolean): void {
    this.data.trackByDefault = on;
    this.save();
  }

  /** Si se buscan fuera la foto o el logotipo de cada remitente (avatars.ts). */
  senderImages(): boolean {
    return this.data.senderImages;
  }

  setSenderImages(on: boolean): void {
    this.data.senderImages = on;
    this.save();
  }

  private save(): void {
    const tmp = `${this.path}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.data, null, 2));
    renameSync(tmp, this.path);
  }
}

const DOMAIN_RE = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/;
const EMAIL_RE = /^[^\s@]+@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/;

/** Acepta una dirección exacta («ana@universidad.example») o un dominio («*@universidad.example», «@universidad.example» o «universidad.example» → «*@universidad.example»). */
export function normalizeRemoteRule(input: string): string {
  const s = input.trim().toLowerCase();
  if (s.startsWith("*@")) {
    const dom = s.slice(2);
    if (DOMAIN_RE.test(dom)) return `*@${dom}`;
  } else if (s.startsWith("@")) {
    const dom = s.slice(1);
    if (DOMAIN_RE.test(dom)) return `*@${dom}`;
  } else if (s.includes("@")) {
    if (EMAIL_RE.test(s)) return s;
  } else if (DOMAIN_RE.test(s)) {
    return `*@${s}`;
  }
  throw new Error(`«${input.trim()}» no es una dirección de correo ni un dominio (p. ej. universidad.example)`);
}

/** Valida una dirección exacta para las excepciones de bloqueo. */
export function normalizeExactEmail(input: string): string {
  const s = input.trim().toLowerCase();
  if (!s.startsWith("*@") && EMAIL_RE.test(s)) return s;
  throw new Error(`«${input.trim()}» no es una dirección de correo exacta (las excepciones bloqueadas van por dirección)`);
}
