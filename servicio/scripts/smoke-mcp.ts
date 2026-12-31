// Prueba de humo del MCP por HTTP contra los buzones reales: lista cuentas, busca, lee un correo y su hilo.
// Con --draft <cuenta>, además guarda un borrador de respuesta al último correo (con un adjunto subido con curl y,
// si lo hay, uno sacado de otro correo), lo lee y lo borra; con --keep lo deja en Borradores para verlo en Outlook.
//   MAIL_PUBLIC_URL=http://127.0.0.1:8787 npx tsx scripts/smoke-mcp.ts [--draft uni] [--keep]
//   (con «carta serve» en marcha)

import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { dataDir, findAccount, loadSettings } from "../src/config.js";
import { withImap } from "../src/imap.js";
import { decodeId } from "../src/messages.js";
import { FileSecretStore, requireSecret } from "../src/secrets.js";

const dir = dataDir();
const settings = loadSettings(dir);
const secrets = new FileSecretStore(dir);
const token = requireSecret(secrets, "mcp.token", "carta mcp-token");
const draftAccount = process.argv.includes("--draft") ? process.argv[process.argv.indexOf("--draft") + 1] : undefined;

const client = new Client({ name: "smoke", version: "0" });
await client.connect(
  new StreamableHTTPClientTransport(new URL(`http://${settings.http.host}:${settings.http.port}/mcp`), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  }),
);

async function call(name: string, args: Record<string, unknown>) {
  const res = (await client.callTool({ name, arguments: args })) as { content: { text: string }[]; isError?: boolean };
  const text = res.content[0]?.text ?? "";
  if (res.isError) throw new Error(`${name}: ${text}`);
  return JSON.parse(text);
}

const tools = (await client.listTools()).tools.map((t) => t.name);
console.log("Herramientas:", tools.join(", "));
if (tools.some((t) => /send/i.test(t))) throw new Error("¡Hay una herramienta de envío!");

console.log("Cuentas:", (await call("list_accounts", {})).map((a: { id: string }) => a.id).join(", "));

const recent = await call("search_messages", { limit: 3 });
console.log("Últimos (todas las cuentas):");
for (const m of recent.messages) console.log(`  [${m.account}] ${m.date} ${m.from} — ${m.subject}`);

const withThread = (await call("search_messages", { query: "RV", limit: 5 })).messages[0] ?? recent.messages[0];
const full = await call("get_message", { id: withThread.id });
console.log(`get_message: «${full.subject}», ${full.text.length} caracteres, ${full.attachments.length} adjuntos, Message-ID ${full.messageId}`);
const byMid = await call("get_message", { account: withThread.account, message_id: full.messageId });
console.log(`get_message por Message-ID: ${byMid.subject === full.subject ? "mismo correo ✔" : "✘ distinto"}`);
const thread = await call("get_thread", { id: withThread.id });
console.log(`get_thread: ${thread.length} correos`);
for (const m of thread) console.log(`  ${m.date} [${m.folder}] ${m.from} — ${m.subject}`);

if (draftAccount) {
  const target = (await call("search_messages", { account: draftAccount, limit: 1 })).messages[0];
  // Un fichero «de la máquina de Claude», subido con el comando que da prepare_attachment_upload.
  const file = join(mkdtempSync(join(tmpdir(), "smoke-")), "prueba.txt");
  writeFileSync(file, "Adjunto de prueba subido con curl.\n");
  const prep = await call("prepare_attachment_upload", { filename: "prueba-subida.txt" });
  const upload = JSON.parse(execFileSync("curl", ["-sS", "--fail-with-body", "-T", file, prep.upload_url], { encoding: "utf8" }));
  console.log(`prepare_attachment_upload + curl: ${upload.filename}, ${upload.size} bytes`);
  const attachments: Record<string, string>[] = [{ upload_id: prep.upload_id }];
  const withAttachment = (await call("search_messages", { account: draftAccount, query: "RV", limit: 5 })).messages.find(
    (m: { hasAttachments: boolean }) => m.hasAttachments,
  );
  if (withAttachment) {
    const src = await call("get_message", { id: withAttachment.id });
    if (src.attachments[0]) attachments.push({ from_message_id: withAttachment.id, filename: src.attachments[0].filename });
  }
  const saved = await call("save_draft", {
    reply_to_id: target.id,
    body: "Borrador de prueba de Carta.\n\nSe borra solo en unos segundos.",
  });
  console.log("save_draft:", JSON.stringify(saved));
  const revised = await call("save_draft", {
    reply_to_id: target.id,
    body: "Segunda versión del borrador de prueba (sustituye a la primera).\n\nDebería verse en Aptos 12 pt, con:\n\n- **negrita**\n- *cursiva*\n- un [enlace](https://ejemplo.example)\n\nUn saludo",
    replace_draft_id: saved.id,
    attachments,
  });
  console.log(`adjuntos del borrador: ${revised.attachments.join(", ")}`);
  console.log(`save_draft con replace_draft_id: sustituido=${revised.replaced}`);
  const draft = await call("get_message", { id: revised.id });
  console.log(`Borrador en ${draft.folder}: «${draft.subject}» → ${draft.to}; in-reply-to ${draft.inReplyTo}`);
  console.log(`adjuntos al leerlo: ${draft.attachments.map((a: { filename: string; size: number }) => `${a.filename} (${a.size} B)`).join(", ")}`);
  console.log(draft.text.split("\n").slice(0, 12).map((l: string) => `    | ${l}`).join("\n"));
  if (process.argv.includes("--keep")) {
    console.log("Borrador de prueba conservado en Borradores (--keep).");
    await client.close();
    process.exit(0);
  }
  // Limpieza: el MCP no borra (a propósito); se borra por IMAP directamente.
  const ref = decodeId(revised.id);
  await withImap(findAccount(settings, draftAccount), secrets, async (c) => {
    const lock = await c.getMailboxLock(ref.folder);
    try {
      await c.messageDelete(String(ref.uid), { uid: true });
    } finally {
      lock.release();
    }
  });
  console.log("Borrador de prueba borrado.");
}
await client.close();
