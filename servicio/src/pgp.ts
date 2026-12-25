// OpenPGP (PGP/MIME, RFC 3156): gestión de claves propias y de contactos, búsqueda remota (WKD y keys.openpgp.org),
// firma y cifrado al enviar, y verificación y descifrado al vuelo al leer.
//
// Almacenamiento en <dataDir>/pgp/ (entra en la copia de seguridad):
//   own/<cuenta>.asc    clave privada armada (permisos 0600); su passphrase vive en secrets.json (<cuenta>.pgp_passphrase)
//   contacts.json       claves públicas de contactos (importadas a mano o cacheadas desde WKD / keys.openpgp.org)

import { createHash, randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { convert } from "html-to-text";
import { simpleParser } from "mailparser";
import * as openpgp from "openpgp";
import type { Account } from "./config.js";
import type { Prefs } from "./prefs.js";
import type { SecretStore } from "./secrets.js";
import { HttpError } from "./web.js";

export type KeySource = "manual" | "wkd" | "keyserver";

export interface OwnKeyInfo {
  account: string;
  fingerprint: string;
  keyId: string;
  userIds: string[];
  emails: string[];
  created: string;
  expires: string | null;
  publicKey: string;
  signByDefault: boolean;
}

export interface KeyserverPublishResult {
  fingerprint: string;
  status: Record<string, string>;
  verificationRequested: string[];
  alreadyPublished: string[];
}

export interface WkdInfo {
  email: string;
  domain: string;
  hash: string;
  directPath: string;
  directUrl: string;
  advancedUrl: string;
  policyPath: string;
}

export interface WkdCheckResult {
  ok: boolean;
  method?: "advanced" | "direct";
  url?: string;
  matches: boolean;
  foundFingerprint?: string;
}

export interface ContactKeyInfo {
  fingerprint: string;
  keyId: string;
  userIds: string[];
  emails: string[];
  created: string;
  expires: string | null;
  source: KeySource;
  addedAt: string;
}

interface StoredContactKey {
  fingerprint: string;
  armored: string;
  source: KeySource;
  addedAt: string;
}

export interface RecipientKeyMatch {
  email: string;
  fingerprint: string;
  userId: string;
  source: "own" | KeySource;
}

export interface RecipientCheck {
  found: RecipientKeyMatch[];
  missing: string[];
}

export interface PgpVerifyResult {
  status: "valid" | "invalid" | "unknown";
  keyId: string | null;
  fingerprint: string | null;
  signer: string | null;
  email: string | null;
  error?: string;
}

export interface DecryptedAttachment {
  index: number;
  filename: string;
  contentType: string;
  size: number;
  content: Buffer;
}

export interface PgpReadResult {
  mode: "signed" | "encrypted" | "none";
  signature: PgpVerifyResult | null;
  /** Solo cuando mode === "encrypted" y se ha podido descifrar. */
  decrypted?: {
    text: string;
    html: string | null;
    attachments: Omit<DecryptedAttachment, "content">[];
  };
  /** Si mode === "encrypted" y no se pudo descifrar. */
  error?: string;
}

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

const PASS_KEY = (accountId: string) => `${accountId}.pgp_passphrase`;

const ZBASE32 = "ybndrfg8ejkmcpqxot1uwisza345h769";

/** Codificación z-base-32 (RFC 6189 / WKD) de los 20 bytes de SHA-1 de la parte local en minúsculas. */
export function wkdHash(localPart: string): string {
  const digest = createHash("sha1").update(localPart.toLowerCase(), "utf8").digest();
  let out = "";
  let bits = 0;
  let value = 0;
  for (const byte of digest) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += ZBASE32[(value >> bits) & 31]!;
    }
  }
  if (bits > 0) out += ZBASE32[(value << (5 - bits)) & 31]!;
  return out;
}

/** Direcciones de usuario normalizadas dentro de una clave OpenPGP. */
function keyEmails(key: openpgp.Key): string[] {
  const out = new Set<string>();
  for (const uid of key.users) {
    const email = uid.userID?.email?.trim().toLowerCase();
    if (email) out.add(email);
    else {
      const m = /<([^>\s]+@[^>\s]+)>/.exec(uid.userID?.userID ?? "");
      if (m?.[1]) out.add(m[1].toLowerCase());
    }
  }
  return [...out];
}

function keyUserIds(key: openpgp.Key): string[] {
  return key.users.map((u) => u.userID?.userID).filter((s): s is string => !!s);
}

async function expirationIso(key: openpgp.Key): Promise<string | null> {
  try {
    const exp = await key.getExpirationTime();
    return exp instanceof Date ? exp.toISOString() : null;
  } catch {
    return null;
  }
}

async function keyMeta(key: openpgp.Key) {
  return {
    fingerprint: key.getFingerprint().toUpperCase(),
    keyId: key.getKeyID().toHex().toUpperCase(),
    userIds: keyUserIds(key),
    emails: keyEmails(key),
    created: key.getCreationTime().toISOString(),
    expires: await expirationIso(key),
  };
}

const MICALG: Record<number, string> = {
  1: "pgp-md5",
  2: "pgp-sha1",
  3: "pgp-ripemd160",
  8: "pgp-sha256",
  9: "pgp-sha384",
  10: "pgp-sha512",
  11: "pgp-sha224",
};

function micalgOf(sig: openpgp.Signature): string {
  const pkt = sig.packets[0] as { hashAlgorithm?: number } | undefined;
  return (pkt?.hashAlgorithm && MICALG[pkt.hashAlgorithm]) || "pgp-sha256";
}

function toCrlf(buf: Buffer): Buffer {
  // Normaliza saltos de línea a CRLF sin duplicar \r\r\n (RFC 3156 §5).
  const str = buf.toString("latin1").replace(/\r?\n/g, "\r\n");
  return Buffer.from(str, "latin1");
}

function headerSplitIndex(raw: Buffer): { sep: number; sepLen: number } {
  const crlf = raw.indexOf("\r\n\r\n");
  const lf = raw.indexOf("\n\n");
  if (crlf !== -1 && (lf === -1 || crlf < lf)) return { sep: crlf, sepLen: 4 };
  if (lf !== -1) return { sep: lf, sepLen: 2 };
  return { sep: -1, sepLen: 0 };
}

/** Divide un mensaje RFC 5322 en cabeceras desplegadas y cuerpo bruto. */
function parseRawHeaders(raw: Buffer): { headers: { name: string; raw: string }[]; body: Buffer } {
  const { sep, sepLen } = headerSplitIndex(raw);
  if (sep === -1) return { headers: [], body: raw };
  const headStr = raw.subarray(0, sep).toString("latin1");
  const body = raw.subarray(sep + sepLen);
  const lines = headStr.split(/\r?\n/);
  const headers: { name: string; raw: string }[] = [];
  for (const line of lines) {
    if (/^[ \t]/.test(line) && headers.length) {
      headers[headers.length - 1]!.raw += `\r\n${line}`;
    } else {
      const colon = line.indexOf(":");
      const name = colon > 0 ? line.slice(0, colon).trim().toLowerCase() : "";
      headers.push({ name, raw: line });
    }
  }
  return { headers, body };
}

/** Separa las cabeceras de transporte (From, To, Subject…) de la entidad MIME interior (Content-* + cuerpo). */
export function splitMimeEntity(raw: Buffer): { outerHeaders: string[]; entity: Buffer } {
  const { headers, body } = parseRawHeaders(raw);
  const outerHeaders: string[] = [];
  const entityHeaders: string[] = [];
  for (const h of headers) {
    if (h.name === "mime-version") continue;
    if (h.name.startsWith("content-")) entityHeaders.push(h.raw);
    else if (h.raw) outerHeaders.push(h.raw);
  }
  const head = entityHeaders.length ? entityHeaders.join("\r\n") : "Content-Type: text/plain; charset=utf-8";
  const entity = Buffer.concat([Buffer.from(`${head}\r\n\r\n`, "latin1"), toCrlf(body)]);
  return { outerHeaders, entity };
}

export interface ProtectedMime {
  outerHeaders: string[];
  contentType: string;
  body: Buffer;
}

/** Aplica firma y/o cifrado PGP/MIME (RFC 3156) a un correo MIME ya compuesto. */
export async function protectMime(
  raw: Buffer,
  opts: { signKey?: openpgp.PrivateKey; encryptKeys?: openpgp.Key[] },
): Promise<ProtectedMime> {
  const { outerHeaders, entity } = splitMimeEntity(raw);
  const boundary = `----=_PGP_${randomBytes(12).toString("hex")}`;

  if (opts.encryptKeys?.length) {
    const encrypted = await openpgp.encrypt({
      message: await openpgp.createMessage({ binary: entity }),
      encryptionKeys: opts.encryptKeys,
      ...(opts.signKey ? { signingKeys: opts.signKey } : {}),
      format: "armored",
      config: { preferredHashAlgorithm: openpgp.enums.hash.sha256 },
    });
    const bodyStr = [
      `--${boundary}`,
      `Content-Type: application/pgp-encrypted`,
      `Content-Description: PGP/MIME version identification`,
      ``,
      `Version: 1`,
      ``,
      `--${boundary}`,
      `Content-Type: application/octet-stream; name="encrypted.asc"`,
      `Content-Description: OpenPGP encrypted message`,
      `Content-Disposition: inline; filename="encrypted.asc"`,
      ``,
      encrypted.trim().replace(/\r?\n/g, "\r\n"),
      `--${boundary}--`,
      ``,
    ].join("\r\n");
    return {
      outerHeaders,
      contentType: `multipart/encrypted; protocol="application/pgp-encrypted"; boundary="${boundary}"`,
      body: Buffer.from(bodyStr, "latin1"),
    };
  }

  if (opts.signKey) {
    const sigArmored = await openpgp.sign({
      message: await openpgp.createMessage({ binary: entity }),
      signingKeys: opts.signKey,
      detached: true,
      format: "armored",
      config: { preferredHashAlgorithm: openpgp.enums.hash.sha256 },
    });
    const parsedSig = await openpgp.readSignature({ armoredSignature: sigArmored });
    const micalg = micalgOf(parsedSig);
    const body = Buffer.concat([
      Buffer.from(`--${boundary}\r\n`, "latin1"),
      entity,
      Buffer.from(
        [
          ``,
          `--${boundary}`,
          `Content-Type: application/pgp-signature; name="signature.asc"`,
          `Content-Description: OpenPGP digital signature`,
          `Content-Disposition: attachment; filename="signature.asc"`,
          ``,
          sigArmored.trim().replace(/\r?\n/g, "\r\n"),
          `--${boundary}--`,
          ``,
        ].join("\r\n"),
        "latin1",
      ),
    ]);
    return {
      outerHeaders,
      contentType: `multipart/signed; micalg="${micalg}"; protocol="application/pgp-signature"; boundary="${boundary}"`,
      body,
    };
  }

  throw new Error("Hace falta indicar firma o cifrado");
}

/** Ensambla el correo RFC 5322 final a partir de un ProtectedMime (con Bcc opcional para la copia de Enviados). */
export function assembleProtectedMime(p: ProtectedMime, extraHeaders: string[] = []): Buffer {
  const head = [...p.outerHeaders, ...extraHeaders, "MIME-Version: 1.0", `Content-Type: ${p.contentType}`].join("\r\n");
  return Buffer.concat([Buffer.from(`${head}\r\n\r\n`, "latin1"), p.body]);
}

/** Extrae el valor de un parámetro de Content-Type (p. ej. boundary o protocol). */
function contentTypeParam(headerValue: string, param: string): string | null {
  const flat = headerValue.replace(/\r?\n[ \t]+/g, " ");
  const re = new RegExp(`(?:^|;)\\s*${param}\\s*=\\s*(?:"([^"]+)"|([^;\\s]+))`, "i");
  const m = re.exec(flat);
  return m ? (m[1] ?? m[2] ?? null) : null;
}

/**
 * Divide un cuerpo multipart por su boundary preservando los bytes exactos de cada parte (imprescindible para
 * verificar multipart/signed según RFC 3156 / RFC 2046 §5.1.1).
 */
export function splitMultipartRaw(body: Buffer, boundary: string): Buffer[] {
  const delim = Buffer.from(`--${boundary}`, "latin1");
  const parts: Buffer[] = [];
  let pos = 0;
  // Primer delimitador: al principio del cuerpo o tras un salto de línea.
  let idx = body.indexOf(delim, pos);
  while (idx !== -1 && idx > 0 && body[idx - 1] !== 0x0a) idx = body.indexOf(delim, idx + 1);
  if (idx === -1) return [];

  while (idx !== -1) {
    let start = idx + delim.length;
    // ¿Cierre «--»?
    if (body[start] === 0x2d && body[start + 1] === 0x2d) break;
    // Saltar espacios opcionales y el salto de línea tras el delimitador.
    while (start < body.length && (body[start] === 0x20 || body[start] === 0x09)) start++;
    if (body[start] === 0x0d && body[start + 1] === 0x0a) start += 2;
    else if (body[start] === 0x0a) start += 1;
    else break;

    // Buscar siguiente delimitador precedido por salto de línea.
    let next = body.indexOf(delim, start);
    while (next !== -1 && body[next - 1] !== 0x0a) next = body.indexOf(delim, next + 1);
    if (next === -1) break;

    // El CRLF (o LF) inmediatamente anterior al delimitador pertenece al delimitador, no a la parte.
    let end = next;
    if (end >= start + 2 && body[end - 2] === 0x0d && body[end - 1] === 0x0a) end -= 2;
    else if (end >= start + 1 && body[end - 1] === 0x0a) end -= 1;

    parts.push(body.subarray(start, end));
    idx = next;
  }
  return parts;
}

function extractArmoredBlock(text: string, label: string): string | null {
  const start = text.indexOf(`-----BEGIN ${label}-----`);
  const close = `-----END ${label}-----`;
  const end = start < 0 ? -1 : text.indexOf(close, start);
  return end < 0 ? null : text.slice(start, end + close.length);
}

function findMultipartSigned(raw: Buffer): { signedEntity: Buffer; signatureArmored: string } | null {
  const { headers, body } = parseRawHeaders(raw);
  const ct = headers.find((h) => h.name === "content-type")?.raw ?? "";
  if (/multipart\/signed/i.test(ct) && /application\/pgp-signature/i.test(ct)) {
    const boundary = contentTypeParam(ct, "boundary");
    if (!boundary) return null;
    const parts = splitMultipartRaw(body, boundary);
    if (parts.length < 2) return null;
    const sigPart = parts[1]!;
    const sigArmored = extractArmoredBlock(sigPart.toString("utf8"), "PGP SIGNATURE");
    if (!sigArmored) return null;
    return { signedEntity: parts[0]!, signatureArmored: sigArmored };
  }
  // Si el multipart/signed está dentro de otro multipart (p. ej. lista de correo con pie).
  if (/multipart\//i.test(ct)) {
    const boundary = contentTypeParam(ct, "boundary");
    if (!boundary) return null;
    for (const part of splitMultipartRaw(body, boundary)) {
      const inner = findMultipartSigned(part);
      if (inner) return inner;
    }
  }
  return null;
}

function findMultipartEncrypted(raw: Buffer): string | null {
  const { headers, body } = parseRawHeaders(raw);
  const ct = headers.find((h) => h.name === "content-type")?.raw ?? "";
  if (/multipart\/encrypted/i.test(ct) && /application\/pgp-encrypted/i.test(ct)) {
    const boundary = contentTypeParam(ct, "boundary");
    if (!boundary) return null;
    for (const part of splitMultipartRaw(body, boundary)) {
      const block = extractArmoredBlock(part.toString("utf8"), "PGP MESSAGE");
      if (block) return block;
    }
  }
  return null;
}

async function verifySignatureAgainstKeys(
  verifyFn: (keys: openpgp.Key[]) => Promise<{ signatures: { keyID: openpgp.KeyID; verified: Promise<true> }[] }>,
  allKeys: openpgp.Key[],
  fallbackKeyId: string | null,
): Promise<PgpVerifyResult> {
  if (!allKeys.length) {
    return { status: "unknown", keyId: fallbackKeyId, fingerprint: null, signer: null, email: null };
  }
  const { signatures } = await verifyFn(allKeys);
  const first = signatures[0];
  if (!first) return { status: "unknown", keyId: fallbackKeyId, fingerprint: null, signer: null, email: null };
  const keyId = first.keyID.toHex().toUpperCase();
  const matched = findKeyByKeyId(allKeys, first.keyID);
  if (!matched) {
    return { status: "unknown", keyId, fingerprint: null, signer: null, email: null };
  }
  const fp = matched.getFingerprint().toUpperCase();
  const userIds = keyUserIds(matched);
  const emails = keyEmails(matched);
  try {
    await first.verified;
    return { status: "valid", keyId, fingerprint: fp, signer: userIds[0] ?? null, email: emails[0] ?? null };
  } catch (err) {
    return { status: "invalid", keyId, fingerprint: fp, signer: userIds[0] ?? null, email: emails[0] ?? null, error: (err as Error).message };
  }
}

function findKeyByKeyId(keys: openpgp.Key[], keyID: openpgp.KeyID): openpgp.Key | undefined {
  const hex = keyID.toHex().toLowerCase();
  return keys.find((k) => k.getKeyIDs().some((id) => id.toHex().toLowerCase() === hex));
}

export class Pgp {
  private readonly dir: string;
  private readonly ownDir: string;
  private readonly contactsPath: string;

  constructor(
    dataDir: string,
    private readonly secrets: SecretStore,
    private readonly prefs: Prefs,
    private readonly fetchFn: FetchLike = fetch,
  ) {
    this.dir = join(dataDir, "pgp");
    this.ownDir = join(this.dir, "own");
    this.contactsPath = join(this.dir, "contacts.json");
  }

  private ensureDirs(): void {
    mkdirSync(this.ownDir, { recursive: true, mode: 0o700 });
  }

  private ownPath(accountId: string): string {
    return join(this.ownDir, `${accountId}.asc`);
  }

  private readContactsFile(): StoredContactKey[] {
    if (!existsSync(this.contactsPath)) return [];
    try {
      return JSON.parse(readFileSync(this.contactsPath, "utf8")) as StoredContactKey[];
    } catch {
      return [];
    }
  }

  private writeContactsFile(list: StoredContactKey[]): void {
    this.ensureDirs();
    const tmp = `${this.contactsPath}.tmp`;
    writeFileSync(tmp, JSON.stringify(list, null, 2) + "\n", { mode: 0o640 });
    renameSync(tmp, this.contactsPath);
  }

  // Claves propias (una por cuenta)

  hasOwnKey(accountId: string): boolean {
    return existsSync(this.ownPath(accountId));
  }

  async ownKeyInfo(accountId: string): Promise<OwnKeyInfo | null> {
    const file = this.ownPath(accountId);
    if (!existsSync(file)) return null;
    const key = await openpgp.readPrivateKey({ armoredKey: readFileSync(file, "utf8") });
    const meta = await keyMeta(key);
    return {
      account: accountId,
      ...meta,
      publicKey: key.toPublic().armor(),
      signByDefault: this.prefs.pgpSignByDefault(accountId),
    };
  }

  /** Clave privada descifrada lista para firmar o descifrar. */
  async unlockedOwnKey(accountId: string): Promise<openpgp.PrivateKey | null> {
    const file = this.ownPath(accountId);
    if (!existsSync(file)) return null;
    const priv = await openpgp.readPrivateKey({ armoredKey: readFileSync(file, "utf8") });
    if (priv.isDecrypted()) return priv;
    const pass = this.secrets.get(PASS_KEY(accountId)) ?? "";
    try {
      return await openpgp.decryptKey({ privateKey: priv, passphrase: pass });
    } catch {
      throw new HttpError(409, `No se puede desbloquear la clave PGP de «${accountId}»: passphrase incorrecta o ausente`);
    }
  }

  /** Todas las claves privadas propias desbloqueadas (para descifrar mensajes dirigidos a cualquiera de tus cuentas). */
  async allUnlockedOwnKeys(): Promise<openpgp.PrivateKey[]> {
    if (!existsSync(this.ownDir)) return [];
    const out: openpgp.PrivateKey[] = [];
    for (const name of readdirSync(this.ownDir)) {
      if (!name.endsWith(".asc")) continue;
      const id = name.slice(0, -4);
      try {
        const k = await this.unlockedOwnKey(id);
        if (k) out.push(k);
      } catch {
        // Si una cuenta concreta falla, seguimos con las demás.
      }
    }
    return out;
  }

  /** Todas las claves públicas propias (para verificar firmas propias o cifrar hacia otra cuenta propia). */
  async allOwnPublicKeys(): Promise<openpgp.Key[]> {
    if (!existsSync(this.ownDir)) return [];
    const out: openpgp.Key[] = [];
    for (const name of readdirSync(this.ownDir)) {
      if (!name.endsWith(".asc")) continue;
      try {
        const priv = await openpgp.readPrivateKey({ armoredKey: readFileSync(join(this.ownDir, name), "utf8") });
        out.push(priv.toPublic());
      } catch {
        // Ignorar archivos corruptos.
      }
    }
    return out;
  }

  async generateOwnKey(account: Pick<Account, "id" | "fromName" | "address">, passphrase?: string): Promise<OwnKeyInfo> {
    const pass = passphrase && passphrase.length > 0 ? passphrase : randomBytes(24).toString("base64url");
    // curve25519Legacy genera una clave OpenPGP v4 Ed25519/Cv25519 compatible con GnuPG, Thunderbird, Proton y FairEmail.
    const { privateKey } = await openpgp.generateKey({
      type: "ecc",
      curve: "curve25519Legacy",
      userIDs: [{ name: account.fromName || account.address, email: account.address }],
      passphrase: pass,
      format: "armored",
    });
    this.saveOwnArmored(account.id, privateKey, pass);
    return (await this.ownKeyInfo(account.id))!;
  }

  async importOwnKey(accountId: string, armored: string, passphrase?: string): Promise<OwnKeyInfo> {
    let priv: openpgp.PrivateKey;
    try {
      priv = await openpgp.readPrivateKey({ armoredKey: armored.trim() });
    } catch {
      throw new HttpError(400, "No es una clave privada OpenPGP válida (-----BEGIN PGP PRIVATE KEY BLOCK-----)");
    }
    if (!priv.isDecrypted()) {
      if (!passphrase) throw new HttpError(400, "Esta clave privada está protegida con contraseña: escríbela para importarla");
      try {
        await openpgp.decryptKey({ privateKey: priv, passphrase });
      } catch {
        throw new HttpError(400, "La contraseña de la clave privada no es correcta");
      }
    }
    this.saveOwnArmored(accountId, priv.armor(), passphrase ?? "");
    return (await this.ownKeyInfo(accountId))!;
  }

  private saveOwnArmored(accountId: string, armored: string, passphrase: string): void {
    this.ensureDirs();
    const file = this.ownPath(accountId);
    const tmp = `${file}.tmp`;
    writeFileSync(tmp, armored.trim() + "\n", { mode: 0o600 });
    chmodSync(tmp, 0o600);
    renameSync(tmp, file);
    if (passphrase) this.secrets.set(PASS_KEY(accountId), passphrase);
    else this.secrets.delete(PASS_KEY(accountId));
  }

  deleteOwnKey(accountId: string): void {
    rmSync(this.ownPath(accountId), { force: true });
    this.secrets.delete(PASS_KEY(accountId));
    this.prefs.setPgpSignByDefault(accountId, false);
  }

  async exportOwnKey(accountId: string, includePrivate: boolean): Promise<{ filename: string; armored: string }> {
    const file = this.ownPath(accountId);
    if (!existsSync(file)) throw new HttpError(404, `La cuenta «${accountId}» no tiene clave PGP`);
    const raw = readFileSync(file, "utf8");
    if (includePrivate) return { filename: `${accountId}-privada.asc`, armored: raw };
    const priv = await openpgp.readPrivateKey({ armoredKey: raw });
    return { filename: `${accountId}-publica.asc`, armored: priv.toPublic().armor() };
  }

  /** Clave pública en binario OpenPGP (lo que exige WKD) + rutas WKD para la dirección de la cuenta. */
  async wkdExport(account: Pick<Account, "id" | "address">): Promise<{ info: WkdInfo; binary: Buffer }> {
    const file = this.ownPath(account.id);
    if (!existsSync(file)) throw new HttpError(404, `La cuenta «${account.id}» no tiene clave PGP`);
    const priv = await openpgp.readPrivateKey({ armoredKey: readFileSync(file, "utf8") });
    const pub = priv.toPublic();
    const email = account.address.trim().toLowerCase();
    const at = email.lastIndexOf("@");
    const local = email.slice(0, at);
    const domain = email.slice(at + 1);
    const hash = wkdHash(local);
    return {
      info: {
        email,
        domain,
        hash,
        directPath: `/.well-known/openpgpkey/hu/${hash}`,
        directUrl: `https://${domain}/.well-known/openpgpkey/hu/${hash}?l=${encodeURIComponent(local)}`,
        advancedUrl: `https://openpgpkey.${domain}/.well-known/openpgpkey/${domain}/hu/${hash}?l=${encodeURIComponent(local)}`,
        policyPath: `/.well-known/openpgpkey/policy`,
      },
      binary: Buffer.from(pub.write()),
    };
  }

  /** Sube la clave pública de la cuenta a keys.openpgp.org y pide el correo de verificación para sus direcciones. */
  async publishToKeyserver(account: Pick<Account, "id" | "address">): Promise<KeyserverPublishResult> {
    const own = await this.ownKeyInfo(account.id);
    if (!own) throw new HttpError(404, `La cuenta «${account.id}» no tiene clave PGP`);
    const up = await this.fetchFn("https://keys.openpgp.org/vks/v1/upload", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ keytext: own.publicKey }),
      signal: AbortSignal.timeout(10_000),
    });
    const upData = (await up.json().catch(() => ({}))) as { key_fpr?: string; token?: string; status?: Record<string, string>; error?: string };
    if (!up.ok || !upData.token) {
      throw new HttpError(502, `keys.openpgp.org no ha aceptado la clave: ${upData.error ?? `HTTP ${up.status}`}`);
    }
    const status = upData.status ?? {};
    const alreadyPublished = Object.entries(status)
      .filter(([, s]) => s === "published")
      .map(([addr]) => addr);
    const toVerify = Object.entries(status)
      .filter(([, s]) => s === "unpublished" || s === "pending")
      .map(([addr]) => addr);
    const verificationRequested: string[] = [];
    if (toVerify.length) {
      const vr = await this.fetchFn("https://keys.openpgp.org/vks/v1/request-verify", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ token: upData.token, addresses: toVerify, locale: ["es"] }),
        signal: AbortSignal.timeout(10_000),
      });
      const vrData = (await vr.json().catch(() => ({}))) as { status?: Record<string, string>; error?: string };
      if (!vr.ok) {
        throw new HttpError(502, `Clave subida, pero no se pudo pedir el correo de verificación: ${vrData.error ?? `HTTP ${vr.status}`}`);
      }
      verificationRequested.push(...toVerify);
      Object.assign(status, vrData.status ?? {});
    }
    return { fingerprint: (upData.key_fpr ?? own.fingerprint).toUpperCase(), status, verificationRequested, alreadyPublished };
  }

  /** Comprueba en directo si el dominio sirve ya por WKD la clave pública de esta cuenta. */
  async checkWkd(account: Pick<Account, "id" | "address">): Promise<WkdCheckResult> {
    const own = await this.ownKeyInfo(account.id);
    if (!own) throw new HttpError(404, `La cuenta «${account.id}» no tiene clave PGP`);
    const { info } = await this.wkdExport(account);
    const targets: { method: "advanced" | "direct"; url: string }[] = [
      { method: "advanced", url: info.advancedUrl },
      { method: "direct", url: info.directUrl },
    ];
    for (const t of targets) {
      try {
        const res = await this.fetchFn(t.url, { signal: AbortSignal.timeout(5_000), headers: { Accept: "application/octet-stream, application/pgp-keys" } });
        if (!res.ok) continue;
        const buf = new Uint8Array(await res.arrayBuffer());
        if (!buf.length) continue;
        const asText = Buffer.from(buf).toString("utf8");
        const keys = asText.includes("-----BEGIN PGP PUBLIC KEY BLOCK-----")
          ? await openpgp.readKeys({ armoredKeys: asText })
          : await openpgp.readKeys({ binaryKeys: buf });
        const found = keys.find((k) => keyEmails(k).includes(info.email)) ?? keys[0];
        if (!found) continue;
        const fp = found.getFingerprint().toUpperCase();
        return { ok: true, method: t.method, url: t.url, matches: fp === own.fingerprint, foundFingerprint: fp };
      } catch {
        // Siguiente método.
      }
    }
    return { ok: false, matches: false };
  }

  // Claves públicas de contactos

  async listContactKeys(): Promise<ContactKeyInfo[]> {
    const out: ContactKeyInfo[] = [];
    for (const item of this.readContactsFile()) {
      try {
        const key = await openpgp.readKey({ armoredKey: item.armored });
        out.push({ ...(await keyMeta(key)), source: item.source, addedAt: item.addedAt });
      } catch {
        // Saltar entradas ilegibles.
      }
    }
    return out;
  }

  async allContactPublicKeys(): Promise<{ key: openpgp.Key; source: KeySource }[]> {
    const out: { key: openpgp.Key; source: KeySource }[] = [];
    for (const item of this.readContactsFile()) {
      try {
        out.push({ key: await openpgp.readKey({ armoredKey: item.armored }), source: item.source });
      } catch {
        // Ignorar.
      }
    }
    return out;
  }

  async importContactKeys(armored: string, source: KeySource = "manual"): Promise<ContactKeyInfo[]> {
    let keys: openpgp.Key[];
    try {
      keys = await openpgp.readKeys({ armoredKeys: armored.trim() });
    } catch {
      throw new HttpError(400, "No se ha encontrado ninguna clave pública OpenPGP válida");
    }
    if (!keys.length) throw new HttpError(400, "No se ha encontrado ninguna clave pública OpenPGP");
    const list = this.readContactsFile();
    const added: ContactKeyInfo[] = [];
    const now = new Date().toISOString();
    for (const k of keys) {
      const pub = k.toPublic();
      const fp = pub.getFingerprint().toUpperCase();
      const idx = list.findIndex((x) => x.fingerprint.toUpperCase() === fp);
      const entry: StoredContactKey = { fingerprint: fp, armored: pub.armor(), source, addedAt: now };
      if (idx >= 0) list[idx] = entry;
      else list.push(entry);
      added.push({ ...(await keyMeta(pub)), source, addedAt: now });
    }
    this.writeContactsFile(list);
    return added;
  }

  deleteContactKey(fingerprint: string): boolean {
    const target = fingerprint.trim().toUpperCase();
    const list = this.readContactsFile();
    const next = list.filter((x) => x.fingerprint.toUpperCase() !== target);
    if (next.length === list.length) return false;
    this.writeContactsFile(next);
    return true;
  }

  // Búsqueda remota: WKD (avanzado y directo) + keys.openpgp.org

  private async fetchRemoteKey(email: string): Promise<{ key: openpgp.Key; source: KeySource } | null> {
    const addr = email.trim().toLowerCase();
    const at = addr.lastIndexOf("@");
    if (at <= 0 || at === addr.length - 1) return null;
    const local = addr.slice(0, at);
    const domain = addr.slice(at + 1);
    const hash = wkdHash(local);
    const candidates: { url: string; source: KeySource }[] = [
      { url: `https://openpgpkey.${domain}/.well-known/openpgpkey/${domain}/hu/${hash}?l=${encodeURIComponent(local)}`, source: "wkd" },
      { url: `https://${domain}/.well-known/openpgpkey/hu/${hash}?l=${encodeURIComponent(local)}`, source: "wkd" },
      { url: `https://keys.openpgp.org/vks/v1/by-email/${encodeURIComponent(addr)}`, source: "keyserver" },
    ];
    for (const c of candidates) {
      try {
        const res = await this.fetchFn(c.url, { signal: AbortSignal.timeout(5_000), headers: { Accept: "application/pgp-keys, application/octet-stream" } });
        if (!res.ok) continue;
        const buf = new Uint8Array(await res.arrayBuffer());
        if (!buf.length) continue;
        const asText = Buffer.from(buf).toString("utf8");
        const keys = asText.includes("-----BEGIN PGP PUBLIC KEY BLOCK-----")
          ? await openpgp.readKeys({ armoredKeys: asText })
          : await openpgp.readKeys({ binaryKeys: buf });
        const match = keys.find((k) => keyEmails(k).includes(addr));
        if (!match) continue;
        return { key: match.toPublic(), source: c.source };
      } catch {
        // Siguiente origen.
      }
    }
    return null;
  }

  async lookupRemoteKey(email: string, save = true): Promise<ContactKeyInfo | null> {
    const hit = await this.fetchRemoteKey(email);
    if (!hit) return null;
    if (save) {
      const imported = await this.importContactKeys(hit.key.armor(), hit.source);
      return imported[0] ?? null;
    }
    return { ...(await keyMeta(hit.key)), source: hit.source, addedAt: new Date().toISOString() };
  }

  /** Resuelve las claves públicas de una lista de correos (propias → llavero local → WKD/keyserver si lookup=true). */
  async resolveRecipientKeys(emails: string[], lookup = true): Promise<{ check: RecipientCheck; keys: openpgp.Key[] }> {
    const unique = [...new Set(emails.map((e) => e.trim().toLowerCase()).filter(Boolean))];
    const ownPubs = await this.allOwnPublicKeys();
    const contacts = await this.allContactPublicKeys();
    const found: RecipientKeyMatch[] = [];
    const missing: string[] = [];
    const byFp = new Map<string, openpgp.Key>();

    const pickLocal = (addr: string): { key: openpgp.Key; source: "own" | KeySource } | null => {
      const own = ownPubs.find((k) => keyEmails(k).includes(addr));
      if (own) return { key: own, source: "own" };
      const c = contacts.find((x) => keyEmails(x.key).includes(addr));
      if (c) return c;
      return null;
    };

    const toFetch: string[] = [];
    for (const addr of unique) {
      const local = pickLocal(addr);
      if (local) {
        const fp = local.key.getFingerprint().toUpperCase();
        byFp.set(fp, local.key);
        found.push({ email: addr, fingerprint: fp, userId: keyUserIds(local.key)[0] ?? addr, source: local.source });
      } else if (lookup) {
        toFetch.push(addr);
      } else {
        missing.push(addr);
      }
    }

    if (toFetch.length) {
      const fetched = await Promise.all(toFetch.map(async (addr) => ({ addr, hit: await this.fetchRemoteKey(addr) })));
      for (const { addr, hit } of fetched) {
        if (!hit) {
          missing.push(addr);
          continue;
        }
        await this.importContactKeys(hit.key.armor(), hit.source);
        const fp = hit.key.getFingerprint().toUpperCase();
        byFp.set(fp, hit.key);
        found.push({ email: addr, fingerprint: fp, userId: keyUserIds(hit.key)[0] ?? addr, source: hit.source });
      }
    }

    return { check: { found, missing }, keys: [...byFp.values()] };
  }

  // Lectura: verificar firmas y descifrar correos (PGP/MIME e inline)

  async inspectRawMessage(
    raw: Buffer,
    opts: { senderEmail?: string; lookup?: boolean } = {},
  ): Promise<{ result: PgpReadResult; attachments: DecryptedAttachment[] }> {
    const loadVerifyKeys = async (lookupNow: boolean): Promise<openpgp.Key[]> => {
      if (lookupNow && opts.senderEmail) await this.lookupRemoteKey(opts.senderEmail, true).catch(() => null);
      const own = await this.allOwnPublicKeys();
      const contacts = (await this.allContactPublicKeys()).map((c) => c.key);
      return [...own, ...contacts];
    };

    // 1. PGP/MIME cifrado (multipart/encrypted) o inline PGP MESSAGE
    const encryptedBlock = findMultipartEncrypted(raw) ?? extractArmoredBlock(raw.toString("utf8"), "PGP MESSAGE");
    if (encryptedBlock) {
      const privKeys = await this.allUnlockedOwnKeys();
      if (!privKeys.length) {
        return { result: { mode: "encrypted", signature: null, error: "No tienes ninguna clave PGP privada configurada para descifrar este correo" }, attachments: [] };
      }
      let message: openpgp.Message<Uint8Array>;
      try {
        message = await openpgp.readMessage({ armoredMessage: encryptedBlock });
      } catch (err) {
        return { result: { mode: "encrypted", signature: null, error: `Mensaje cifrado no válido: ${(err as Error).message}` }, attachments: [] };
      }
      let verifyKeys = await loadVerifyKeys(!!opts.lookup);
      let decrypted: openpgp.DecryptMessageResult & { data: Uint8Array };
      try {
        decrypted = await openpgp.decrypt({ message, decryptionKeys: privKeys, verificationKeys: verifyKeys, format: "binary" });
      } catch {
        return {
          result: { mode: "encrypted", signature: null, error: "No se puede descifrar: este correo no está cifrado para ninguna de tus claves PGP" },
          attachments: [],
        };
      }

      // Firma en la capa OpenPGP (encrypt + sign en un paso).
      let signature: PgpVerifyResult | null = null;
      if (decrypted.signatures.length) {
        const first = decrypted.signatures[0]!;
        signature = await verifySignatureAgainstKeys(
          async () => ({ signatures: decrypted.signatures }),
          verifyKeys,
          first.keyID.toHex().toUpperCase(),
        );
      }

      // El contenido descifrado suele ser una entidad MIME (y puede contener a su vez un multipart/signed).
      let innerBuf: Buffer = Buffer.from(decrypted.data);
      const innerSigned = findMultipartSigned(innerBuf);
      if (innerSigned) {
        const parsedSig = await openpgp.readSignature({ armoredSignature: innerSigned.signatureArmored });
        const keyId = parsedSig.getSigningKeyIDs()[0]?.toHex().toUpperCase() ?? null;
        if (opts.lookup && opts.senderEmail) verifyKeys = await loadVerifyKeys(true);
        signature = await verifySignatureAgainstKeys(
          async (keys) => openpgp.verify({ message: await openpgp.createMessage({ binary: innerSigned.signedEntity }), signature: parsedSig, verificationKeys: keys }),
          verifyKeys,
          keyId,
        );
        innerBuf = innerSigned.signedEntity;
      }

      const { text, html, attachments } = await parseDecryptedPayload(innerBuf);
      return {
        result: {
          mode: "encrypted",
          signature,
          decrypted: {
            text,
            html,
            attachments: attachments.map(({ content: _c, ...meta }) => meta),
          },
        },
        attachments,
      };
    }

    // 2. PGP/MIME firmado (multipart/signed)
    const signed = findMultipartSigned(raw);
    if (signed) {
      let parsedSig: openpgp.Signature;
      try {
        parsedSig = await openpgp.readSignature({ armoredSignature: signed.signatureArmored });
      } catch (err) {
        return { result: { mode: "signed", signature: { status: "invalid", keyId: null, fingerprint: null, signer: null, email: null, error: (err as Error).message } }, attachments: [] };
      }
      const keyId = parsedSig.getSigningKeyIDs()[0]?.toHex().toUpperCase() ?? null;
      const verifyKeys = await loadVerifyKeys(!!opts.lookup);
      const signature = await verifySignatureAgainstKeys(
        async (keys) => openpgp.verify({ message: await openpgp.createMessage({ binary: signed.signedEntity }), signature: parsedSig, verificationKeys: keys }),
        verifyKeys,
        keyId,
      );
      return { result: { mode: "signed", signature }, attachments: [] };
    }

    // 3. PGP clearsigned inline (-----BEGIN PGP SIGNED MESSAGE-----)
    const clearBlock = extractArmoredBlock(raw.toString("utf8"), "PGP SIGNED MESSAGE");
    if (clearBlock) {
      try {
        const cleartext = await openpgp.readCleartextMessage({ cleartextMessage: clearBlock });
        const keyId = cleartext.getSigningKeyIDs()[0]?.toHex().toUpperCase() ?? null;
        const verifyKeys = await loadVerifyKeys(!!opts.lookup);
        const signature = await verifySignatureAgainstKeys(
          async (keys) => openpgp.verify({ message: cleartext, verificationKeys: keys }),
          verifyKeys,
          keyId,
        );
        return { result: { mode: "signed", signature }, attachments: [] };
      } catch (err) {
        return { result: { mode: "signed", signature: { status: "invalid", keyId: null, fingerprint: null, signer: null, email: null, error: (err as Error).message } }, attachments: [] };
      }
    }

    return { result: { mode: "none", signature: null }, attachments: [] };
  }
}

/** Convierte una entidad MIME descifrada (o texto plano suelto) en cuerpo HTML/texto y adjuntos. */
async function parseDecryptedPayload(buf: Buffer): Promise<{ text: string; html: string | null; attachments: DecryptedAttachment[] }> {
  const headSample = buf.subarray(0, 512).toString("latin1");
  const looksMime = /^content-type\s*:/im.test(headSample);
  if (!looksMime) {
    return { text: buf.toString("utf8"), html: null, attachments: [] };
  }
  const parsed = await simpleParser(buf, { skipImageLinks: true, skipTextToHtml: true, skipTextLinks: true });
  let html = typeof parsed.html === "string" ? parsed.html : null;
  const attachments: DecryptedAttachment[] = [];
  for (const a of parsed.attachments) {
    if (a.related && a.cid && html && html.includes(`cid:${a.cid}`)) {
      const data = `data:${a.contentType};base64,${a.content.toString("base64")}`;
      html = html.replace(new RegExp(`cid:${a.cid.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`, "gi"), data);
    } else {
      attachments.push({
        index: attachments.length,
        filename: a.filename || `adjunto-${attachments.length + 1}`,
        contentType: a.contentType || "application/octet-stream",
        size: a.size ?? a.content.length,
        content: a.content,
      });
    }
  }
  const text = parsed.text?.trim()
    ? parsed.text
    : html
      ? convert(html, { wordwrap: false, selectors: [{ selector: "img", format: "skip" }, { selector: "a", options: { ignoreHref: true } }] })
      : "";
  return { text, html, attachments };
}
