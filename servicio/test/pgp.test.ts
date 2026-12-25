import { mkdtempSync, rmSync, statSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { MessageStructureObject } from "imapflow";
import * as openpgp from "openpgp";
import { afterAll, describe, expect, it } from "vitest";
import { Auth } from "../src/auth.js";
import { Account, loadSettings } from "../src/config.js";
import { createHttpServer, type ServerContext } from "../src/http.js";
import { saveDraftFromPwa, sendFromPwa, type Transport } from "../src/outgoing.js";
import { Pgp, wkdHash } from "../src/pgp.js";
import { Prefs } from "../src/prefs.js";
import type { PwaContext } from "../src/pwa.js";
import { FileSecretStore } from "../src/secrets.js";
import { Scheduled } from "../src/scheduled.js";
import { Store } from "../src/store.js";
import { Syncer, walkStructure } from "../src/sync.js";
import { Uploads } from "../src/uploads.js";

const dirs: string[] = [];
function tempDir(prefix: string): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(d);
  return d;
}

afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

const gmail = Account.parse({
  id: "gmail",
  address: "yo@gmail.com",
  fromName: "Alex",
  imap: { host: "imap.gmail.com" },
  smtp: { host: "smtp.gmail.com", port: 465, secure: true },
  auth: { type: "password" },
  gmail: true,
});

function makeContext(dir: string): PwaContext {
  const secrets = new FileSecretStore(dir);
  const store = new Store(":memory:");
  store.setFolder({ account: "gmail", path: "[Gmail]/Todos", specialUse: "\\All", uidValidity: "9", lastSync: 1 });
  return {
    settings: { accounts: [gmail] } as unknown as PwaContext["settings"],
    secrets,
    dataDir: dir,
    uploads: new Uploads(dir),
    store,
    syncer: { requestSync: () => undefined, syncSoon: () => undefined } as unknown as PwaContext["syncer"],
    prefs: new Prefs(dir),
  };
}

function capture(): { transport: Transport; sent: { envelope: { from: string; to: string[] }; raw: Buffer }[] } {
  const sent: { envelope: { from: string; to: string[] }; raw: Buffer }[] = [];
  return { sent, transport: async () => ({ sendMail: async (m) => void sent.push(m) }) };
}

describe("WKD y gestión de claves", () => {
  it("calcula el hash z-base-32 de WKD según el vector del borrador", () => {
    expect(wkdHash("joe.doe")).toBe("iy9q119eutrkn8s1mk4r39qejnbu3n5q");
    expect(wkdHash("Joe.Doe")).toBe("iy9q119eutrkn8s1mk4r39qejnbu3n5q");
  });

  it("genera, guarda con 0600, exporta e importa claves propias", async () => {
    const dir = tempDir("pgp-own-");
    const secrets = new FileSecretStore(dir);
    const prefs = new Prefs(dir);
    const pgp = new Pgp(dir, secrets, prefs);

    const own = await pgp.generateOwnKey(gmail, "clave-secreta");
    expect(own.account).toBe("gmail");
    expect(own.emails).toEqual(["yo@gmail.com"]);
    expect(own.publicKey).toContain("-----BEGIN PGP PUBLIC KEY BLOCK-----");
    expect(statSync(join(dir, "pgp", "own", "gmail.asc")).mode & 0o777).toBe(0o600);

    const backup = await pgp.exportOwnKey("gmail", true);
    expect(backup.armored).toContain("-----BEGIN PGP PRIVATE KEY BLOCK-----");

    pgp.deleteOwnKey("gmail");
    expect(await pgp.ownKeyInfo("gmail")).toBeNull();

    await expect(pgp.importOwnKey("gmail", backup.armored, "incorrecta")).rejects.toThrow(/contraseña/);
    const imported = await pgp.importOwnKey("gmail", backup.armored, "clave-secreta");
    expect(imported.fingerprint).toBe(own.fingerprint);
  });

  it("busca claves públicas por WKD (binario) y keys.openpgp.org (armored), comprobando el email", async () => {
    const dir = tempDir("pgp-wkd-");
    const anaKey = await openpgp.generateKey({ type: "ecc", curve: "curve25519Legacy", userIDs: [{ name: "Ana", email: "ana@ejemplo.es" }], format: "binary" });
    const bobKey = await openpgp.generateKey({ type: "ecc", curve: "curve25519Legacy", userIDs: [{ name: "Bob", email: "bob@otro.es" }], format: "armored" });

    const fakeFetch = async (url: string): Promise<Response> => {
      if (url.startsWith("https://openpgpkey.ejemplo.es/.well-known/openpgpkey/ejemplo.es/hu/")) {
        return new Response(Buffer.from(anaKey.publicKey), { status: 200 });
      }
      if (url === "https://keys.openpgp.org/vks/v1/by-email/bob%40otro.es") {
        return new Response(bobKey.publicKey, { status: 200 });
      }
      return new Response("", { status: 404 });
    };

    const pgp = new Pgp(dir, new FileSecretStore(dir), new Prefs(dir), fakeFetch);
    const { check } = await pgp.resolveRecipientKeys(["ana@ejemplo.es", "bob@otro.es", "nadie@ejemplo.es"], true);
    expect(check.found.map((f) => [f.email, f.source])).toEqual([
      ["ana@ejemplo.es", "wkd"],
      ["bob@otro.es", "keyserver"],
    ]);
    expect(check.missing).toEqual(["nadie@ejemplo.es"]);
    expect((await pgp.listContactKeys()).length).toBe(2);
  });

  it("publica en keys.openpgp.org (upload + request-verify), exporta binario WKD y comprueba WKD", async () => {
    const dir = tempDir("pgp-pub-");
    const calls: { url: string; body?: unknown }[] = [];
    let publishedBinary: Buffer | null = null;
    const fakeFetch = async (url: string, init?: RequestInit): Promise<Response> => {
      calls.push({ url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      if (url === "https://keys.openpgp.org/vks/v1/upload") {
        return new Response(JSON.stringify({ key_fpr: "ABCD", token: "tok1", status: { "yo@gmail.com": "unpublished" } }), { status: 200 });
      }
      if (url === "https://keys.openpgp.org/vks/v1/request-verify") {
        return new Response(JSON.stringify({ status: { "yo@gmail.com": "pending" } }), { status: 200 });
      }
      if (publishedBinary && url.startsWith("https://gmail.com/.well-known/openpgpkey/hu/")) {
        return new Response(new Uint8Array(publishedBinary), { status: 200 });
      }
      return new Response("", { status: 404 });
    };

    const pgp = new Pgp(dir, new FileSecretStore(dir), new Prefs(dir), fakeFetch);
    const own = await pgp.generateOwnKey(gmail);

    const pub = await pgp.publishToKeyserver(gmail);
    expect(pub.verificationRequested).toEqual(["yo@gmail.com"]);
    expect(calls.map((c) => c.url)).toEqual(["https://keys.openpgp.org/vks/v1/upload", "https://keys.openpgp.org/vks/v1/request-verify"]);

    const { info, binary } = await pgp.wkdExport(gmail);
    expect(info.directPath).toBe(`/.well-known/openpgpkey/hu/${wkdHash("yo")}`);
    expect((await openpgp.readKey({ binaryKey: binary })).getFingerprint().toUpperCase()).toBe(own.fingerprint);

    expect((await pgp.checkWkd(gmail)).ok).toBe(false);
    publishedBinary = binary;
    const check = await pgp.checkWkd(gmail);
    expect(check.ok).toBe(true);
    expect(check.matches).toBe(true);
    expect(check.method).toBe("direct");
  });
});

describe("PGP/MIME al enviar y leer", () => {
  it("firma con multipart/signed, verifica como válida y detecta alteraciones", async () => {
    const dir = tempDir("pgp-sign-");
    const ctx = makeContext(dir);
    const pgp = new Pgp(dir, ctx.secrets, ctx.prefs);
    const own = await pgp.generateOwnKey(gmail);

    const { transport, sent } = capture();
    await sendFromPwa(
      ctx,
      { account: "gmail", to: ["ana@ejemplo.es"], cc: [], bcc: [], subject: "Acta", html: "<div>Hola <b>Ana</b></div>", attachments: [], pgp: { sign: true } },
      transport,
      async () => undefined,
    );

    expect(sent).toHaveLength(1);
    const raw = sent[0]!.raw;
    const rawStr = raw.toString("latin1");
    expect(rawStr).toMatch(/Content-Type: multipart\/signed;.*protocol="application\/pgp-signature"/i);
    expect(rawStr).toContain("-----BEGIN PGP SIGNATURE-----");

    const { result } = await pgp.inspectRawMessage(raw);
    expect(result.mode).toBe("signed");
    expect(result.signature?.status).toBe("valid");
    expect(result.signature?.fingerprint).toBe(own.fingerprint);

    // Alterar el cuerpo invalida la firma.
    const tampered = Buffer.from(rawStr.replace("Hola", "Chao"), "latin1");
    const { result: bad } = await pgp.inspectRawMessage(tampered);
    expect(bad.signature?.status).toBe("invalid");

    // Sin la clave en el llavero, el destinatario ve clave desconocida con el keyId.
    const strangerPgp = new Pgp(tempDir("pgp-stranger-"), new FileSecretStore(tempDir("pgp-stranger-s-")), new Prefs(tempDir("pgp-stranger-p-")));
    const { result: unk } = await strangerPgp.inspectRawMessage(raw);
    expect(unk.signature?.status).toBe("unknown");
    expect(unk.signature?.keyId).toBe(own.keyId);
  });

  it("cifra y firma con multipart/encrypted, oculta el texto plano y descifra cuerpo + adjunto + firma", async () => {
    const senderDir = tempDir("pgp-enc-s-");
    const recipientDir = tempDir("pgp-enc-r-");
    const senderCtx = makeContext(senderDir);
    const senderPgp = new Pgp(senderDir, senderCtx.secrets, senderCtx.prefs);
    const senderOwn = await senderPgp.generateOwnKey(gmail);

    const recipientPgp = new Pgp(recipientDir, new FileSecretStore(recipientDir), new Prefs(recipientDir));
    const ana = Account.parse({ id: "ana", address: "ana@ejemplo.es", fromName: "Ana", imap: { host: "imap.ejemplo.es" }, auth: { type: "password" } });
    const anaOwn = await recipientPgp.generateOwnKey(ana);

    // Intercambiar claves públicas.
    await senderPgp.importContactKeys(anaOwn.publicKey);
    await recipientPgp.importContactKeys(senderOwn.publicKey);

    const up = senderCtx.uploads.put("secreto.txt", Buffer.from("contenido confidencial"));
    const { transport, sent } = capture();
    await sendFromPwa(
      senderCtx,
      {
        account: "gmail",
        to: ["ana@ejemplo.es"],
        cc: [],
        bcc: [],
        subject: "Confidencial",
        html: "<div>Mensaje secreto para Ana</div>",
        attachments: [{ upload: up.id }],
        pgp: { sign: true, encrypt: true },
      },
      transport,
      async () => undefined,
    );

    const raw = sent[0]!.raw;
    const rawStr = raw.toString("utf8");
    expect(rawStr).toMatch(/Content-Type: multipart\/encrypted;.*protocol="application\/pgp-encrypted"/i);
    expect(rawStr).not.toContain("Mensaje secreto para Ana");
    expect(rawStr).not.toContain("contenido confidencial");

    // El destinatario descifra cuerpo, adjunto y valida la firma del remitente.
    const { result: recRes, attachments: recAtts } = await recipientPgp.inspectRawMessage(raw);
    expect(recRes.mode).toBe("encrypted");
    expect(recRes.signature?.status).toBe("valid");
    expect(recRes.signature?.fingerprint).toBe(senderOwn.fingerprint);
    expect(recRes.decrypted?.text).toContain("Mensaje secreto para Ana");
    expect(recRes.decrypted?.html).toContain("Mensaje secreto para Ana");
    expect(recAtts).toHaveLength(1);
    expect(recAtts[0]!.filename).toBe("secreto.txt");
    expect(recAtts[0]!.content.toString("utf8")).toBe("contenido confidencial");

    // El propio remitente también puede descifrar su copia (Enviados).
    const { result: ownRes } = await senderPgp.inspectRawMessage(raw);
    expect(ownRes.decrypted?.text).toContain("Mensaje secreto para Ana");
  });

  it("impide cifrar con CCO, cifrar sin clave de destinatario o guardar borrador cifrado", async () => {
    const dir = tempDir("pgp-rules-");
    const ctx = makeContext(dir);
    const { transport } = capture();
    const base = { account: "gmail", to: ["sin-clave@invalid.test"], cc: [], bcc: [], subject: "x", html: "<div>x</div>", attachments: [] };

    await expect(sendFromPwa(ctx, { ...base, bcc: ["oculto@ejemplo.es"], pgp: { encrypt: true } }, transport)).rejects.toThrow(/CCO/);
    await expect(sendFromPwa(ctx, { ...base, pgp: { sign: true } }, transport)).rejects.toThrow(/no tiene clave PGP/);
    await expect(saveDraftFromPwa(ctx, { ...base, pgp: { encrypt: true } })).rejects.toThrow(/Borradores/);
  });
});

describe("walkStructure con PGP/MIME", () => {
  it("marca multipart/signed y oculta signature.asc de los adjuntos", () => {
    const tree: MessageStructureObject = {
      type: "multipart/signed",
      parameters: { protocol: "application/pgp-signature" },
      childNodes: [
        {
          type: "multipart/mixed",
          part: "1",
          childNodes: [
            { type: "text/plain", part: "1.1", size: 10 },
            { type: "application/pdf", part: "1.2", size: 200, disposition: "attachment", dispositionParameters: { filename: "doc.pdf" } },
          ],
        },
        { type: "application/pgp-signature", part: "2", size: 500, disposition: "attachment", dispositionParameters: { filename: "signature.asc" } },
      ],
    };
    const s = walkStructure(tree);
    expect(s.pgp).toBe("signed");
    expect(s.text).toBe("1.1");
    expect(s.attachments.map((a) => a.filename)).toEqual(["doc.pdf"]);
  });

  it("marca multipart/encrypted y oculta Version: 1 y encrypted.asc", () => {
    const tree: MessageStructureObject = {
      type: "multipart/encrypted",
      parameters: { protocol: "application/pgp-encrypted" },
      childNodes: [
        { type: "application/pgp-encrypted", part: "1", size: 11 },
        { type: "application/octet-stream", part: "2", size: 900, disposition: "inline", dispositionParameters: { filename: "encrypted.asc" } },
      ],
    };
    const s = walkStructure(tree);
    expect(s.pgp).toBe("encrypted");
    expect(s.attachments).toEqual([]);
  });
});

describe("API HTTP /api/pgp", () => {
  it("genera claves, guarda signByDefault e importa claves de contacto", async () => {
    const dir = tempDir("pgp-http-");
    const secrets = new FileSecretStore(dir);
    const ctx = {
      settings: { ...loadSettings(dir), accounts: [gmail] },
      secrets,
      dataDir: dir,
      uploads: new Uploads(dir),
      store: new Store(":memory:"),
      prefs: new Prefs(dir),
      auth: new Auth(dir, secrets),
    } as ServerContext;
    ctx.syncer = new Syncer({ store: ctx.store, secrets, settings: () => ctx.settings });
    ctx.scheduled = new Scheduled(ctx);
    const server = createHttpServer(ctx, { adminToken: "adm", commit: "test" });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const call = (p: string, init: RequestInit = {}) =>
      fetch(base + p, { ...init, headers: { "Content-Type": "application/json", Authorization: "Bearer adm" } });

    try {
      const gen = await call("/api/pgp/own/gmail/generate", { method: "POST", body: "{}" });
      expect(gen.status).toBe(200);
      const own = (await gen.json()) as { fingerprint: string; publicKey: string };
      expect(own.fingerprint).toHaveLength(40);

      expect((await call("/api/pgp/own/gmail/prefs", { method: "PUT", body: JSON.stringify({ signByDefault: true }) })).status).toBe(200);
      const state = (await (await call("/api/pgp")).json()) as { accounts: Record<string, { signByDefault: boolean }> };
      expect(state.accounts.gmail?.signByDefault).toBe(true);

      const check = (await (await call("/api/pgp/check", { method: "POST", body: JSON.stringify({ recipients: ["yo@gmail.com"], lookup: false }) })).json()) as {
        found: { email: string }[];
        missing: string[];
      };
      expect(check.found.map((f) => f.email)).toEqual(["yo@gmail.com"]);
      expect(check.missing).toEqual([]);
    } finally {
      server.close();
    }
  });
});
