// Servidor MCP: leer, buscar y guardar borradores. No hay herramienta de envío, a propósito (ver «Claude y el correo» en README.md).

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { findAccount, publicUrl, type Settings } from "./config.js";
import { resolveAttachments, saveDraft } from "./drafts.js";
import { folderSummary, withImap } from "./imap.js";
import { MARKDOWN_DOC } from "./markdown.js";
import {
  attachmentsOf,
  byDateDesc,
  decodeId,
  encodeId,
  fetchParsed,
  findByMessageId,
  formatMessage,
  searchMessages,
  threadOf,
  type MessageRef,
  type MessageSummary,
} from "./messages.js";
import type { SecretStore } from "./secrets.js";
import { APP_VERSION } from "./updates.js";
import type { Syncer } from "./sync.js";
import { parseMessageUrl } from "./twb.js";
import type { Uploads } from "./uploads.js";

export interface Context {
  settings: Settings;
  secrets: SecretStore;
  dataDir: string;
  uploads: Uploads;
  syncer?: Syncer;
}

const INSTRUCTIONS = `Correo del usuario: sus cuentas (consulta list_accounts), leídas en directo por IMAP.
Puedes leer, buscar y guardar borradores. NO puedes enviar: save_draft deja el correo en la carpeta Borradores
del servidor, con la firma de la cuenta, y el usuario lo revisa y lo envía desde Outlook o desde la PWA.
Para responder, pasa reply_to_id: el borrador sale en su hilo, con la cita del original. Si revisas un borrador
que ya guardaste, pasa su id en replace_draft_id para que no se acumulen versiones. El cuerpo va en Markdown (negritas,
colores, listas, enlaces, tablas…); get_message lo devuelve en texto, sin el formato: al revisarlo, vuelve a ponérselo.
Los identificadores de correo (id) son opacos: úsalos tal cual los devuelven las herramientas. Una dirección de la
PWA (https://…/?m=…, la que trae una tarea lanzada desde twb) se lee con get_message pasándola en url.
Adjuntos: los de otro correo, con from_message_id y filename; un fichero de tu máquina, con
prepare_attachment_upload (te da un comando curl que lo sube, sin pasar su contenido por ti) y luego su upload_id.
Para leer o guardar un adjunto de un correo, get_attachment: te da un comando curl que lo baja a tu máquina.`;

function json(data: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }] };
}

/** Las herramientas devuelven los errores como texto, para que Claude los vea y pueda corregir la llamada. */
async function safe(fn: () => Promise<unknown>) {
  try {
    return json(await fn());
  } catch (err) {
    return { content: [{ type: "text" as const, text: `Error: ${(err as Error).message}` }], isError: true };
  }
}

const FOLDER_DOC =
  "Carpeta: un alias (inbox, sent, drafts, archive, all, trash, junk) o la ruta exacta que da list_folders. Por defecto, inbox.";

// get_attachment: lo que va también dentro de la respuesta, además de la dirección de descarga.
const INLINE_IMAGES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);
const MAX_INLINE_IMAGE = 1024 * 1024;
const MAX_INLINE_TEXT = 100_000;
const isText = (type: string) => /^text\/|^application\/(json|xml|csv)|\+xml$|\+json$/i.test(type);

export function createMcpServer(ctx: Context): McpServer {
  const server = new McpServer({ name: "carta", version: APP_VERSION }, { instructions: INSTRUCTIONS });
  const account = (id: string) => findAccount(ctx.settings, id);

  /** El correo de un id, o de su dirección en la PWA (si se movió de carpeta, se busca por su Message-ID). */
  const resolveRef = async (args: { id?: string; url?: string }): Promise<MessageRef> => {
    if (args.url) {
      const link = parseMessageUrl(args.url);
      if (!link) throw new Error(`«${args.url}» no es la dirección de un correo de la PWA`);
      const ref = decodeId(link.id);
      if (!link.messageId) return ref;
      try {
        await fetchParsed(account(ref.account), ctx.secrets, ref);
        return ref;
      } catch (err) {
        const moved = await findByMessageId(account(ref.account), ctx.secrets, link.messageId);
        if (!moved) throw err;
        return moved;
      }
    }
    if (args.id) return decodeId(args.id);
    throw new Error("Pasa id o url");
  };

  server.registerTool(
    "list_accounts",
    { title: "Cuentas de correo", description: "Las cuentas de correo disponibles: id, nombre y dirección.", inputSchema: {} },
    () => safe(async () => ctx.settings.accounts.map((a) => ({ id: a.id, name: a.name.trim() || a.address.toLowerCase(), address: a.address }))),
  );

  server.registerTool(
    "list_folders",
    {
      title: "Carpetas de una cuenta",
      description: "Las carpetas de una cuenta, con su atributo SPECIAL-USE (\\Inbox, \\Sent, \\Drafts…).",
      inputSchema: { account: z.string().describe("id de la cuenta") },
    },
    ({ account: id }) =>
      safe(async () => withImap(account(id), ctx.secrets, async (c) => (await c.list()).map(folderSummary))),
  );

  server.registerTool(
    "search_messages",
    {
      title: "Buscar correos",
      description:
        "Busca correos y devuelve un resumen de cada uno (sin el cuerpo), del más reciente al más antiguo. " +
        "Sin cuenta, busca en todas. Sin criterios, devuelve los últimos de la carpeta.",
      inputSchema: {
        account: z.string().optional().describe("id de la cuenta; sin ella, todas"),
        folder: z.string().optional().describe(FOLDER_DOC),
        query: z
          .string()
          .optional()
          .describe("Texto libre en cabeceras y cuerpo. En Gmail admite su sintaxis (from:, has:attachment, newer_than:7d…)."),
        from: z.string().optional(),
        to: z.string().optional(),
        subject: z.string().optional(),
        since: z.string().optional().describe("Fecha AAAA-MM-DD: recibidos desde ese día"),
        before: z.string().optional().describe("Fecha AAAA-MM-DD: recibidos antes de ese día"),
        unread: z.boolean().optional().describe("true: solo sin leer; false: solo leídos"),
        flagged: z.boolean().optional(),
        limit: z.number().int().min(1).max(100).optional().describe("Máximo de correos (por defecto 20)"),
      },
    },
    (args) =>
      safe(async () => {
        const accounts = args.account ? [account(args.account)] : ctx.settings.accounts;
        const results = await Promise.allSettled(accounts.map((a) => searchMessages(a, ctx.secrets, args)));
        const messages: MessageSummary[] = [];
        const errors: Record<string, string> = {};
        results.forEach((r, i) => {
          if (r.status === "fulfilled") messages.push(...r.value);
          else errors[accounts[i]!.id] = (r.reason as Error).message;
        });
        messages.sort(byDateDesc);
        const out = messages.slice(0, args.limit ?? 20);
        return Object.keys(errors).length ? { messages: out, errors } : { messages: out };
      }),
  );

  server.registerTool(
    "get_message",
    {
      title: "Leer un correo",
      description:
        "Un correo completo: cabeceras, texto y lista de adjuntos. Se identifica por su id (de search_messages), " +
        "por su dirección en la PWA (url) o por cuenta y Message-ID. No lo marca como leído.",
      inputSchema: {
        id: z.string().optional().describe("id devuelto por search_messages"),
        url: z.string().optional().describe("dirección del correo en la PWA (…/?m=…), la que llega en una tarea de twb"),
        account: z.string().optional().describe("con message_id: la cuenta donde buscarlo"),
        message_id: z.string().optional().describe("cabecera Message-ID, con o sin <>"),
      },
    },
    (args) =>
      safe(async () => {
        let ref;
        const link = args.url ? parseMessageUrl(args.url) : null;
        if (args.url && !link) throw new Error(`«${args.url}» no es la dirección de un correo de la PWA`);
        if (link) {
          ref = decodeId(link.id);
          try {
            const { parsed, flags } = await fetchParsed(account(ref.account), ctx.secrets, ref);
            return formatMessage(encodeId(ref), ref, parsed, flags);
          } catch (err) {
            // Si se movió de carpeta, su id ya no vale: se busca por su Message-ID en la misma cuenta.
            if (!link.messageId) throw err;
            const moved = await findByMessageId(account(ref.account), ctx.secrets, link.messageId);
            if (!moved) throw err;
            ref = moved;
          }
        } else if (args.id) ref = decodeId(args.id);
        else if (args.account && args.message_id) {
          ref = await findByMessageId(account(args.account), ctx.secrets, args.message_id);
          if (!ref) throw new Error(`No se encuentra ${args.message_id} en «${args.account}»`);
        } else throw new Error("Pasa id, url, o account y message_id");
        const { parsed, flags } = await fetchParsed(account(ref.account), ctx.secrets, ref);
        return formatMessage(encodeId(ref), ref, parsed, flags);
      }),
  );

  server.registerTool(
    "get_attachment",
    {
      title: "Bajar un adjunto",
      description:
        "Un adjunto de un correo (por su nombre, como lo da get_message). Devuelve una dirección de descarga (vale una hora) y " +
        "el comando curl que lo guarda en tu máquina: ejecútalo con tu herramienta de terminal y abre el fichero con tus " +
        "herramientas (un PDF, una hoja de cálculo…). Si es una imagen pequeña, la ves también aquí; si es texto, va en «text».",
      inputSchema: {
        id: z.string().optional().describe("id del correo (de search_messages o get_message)"),
        url: z.string().optional().describe("o la dirección del correo en la PWA (…/?m=…)"),
        filename: z.string().describe("nombre del adjunto, tal como lo lista get_message"),
        index: z.number().int().min(0).optional().describe("si hay varios con ese nombre: cuál (0 el primero)"),
      },
    },
    async (args) => {
      try {
        const ref = await resolveRef(args);
        const { parsed } = await fetchParsed(account(ref.account), ctx.secrets, ref);
        const wanted = args.filename.trim().toLowerCase();
        const matches = parsed.attachments.filter((a) => (a.filename ?? "(sin nombre)").toLowerCase() === wanted);
        const found = matches[args.index ?? 0];
        if (!found) {
          const there = attachmentsOf(parsed).map((a) => a.filename).join(", ") || "ninguno";
          throw new Error(
            matches.length ? `Solo hay ${matches.length} adjuntos «${args.filename}» (index desde 0)` : `El correo no tiene el adjunto «${args.filename}». Tiene: ${there}`,
          );
        }
        const filename = found.filename ?? "adjunto";
        const contentType = found.contentType || "application/octet-stream";
        const { id, expiresAt } = ctx.uploads.offer(filename, found.content, contentType);
        const url = `${publicUrl()}/download/${id}`;
        const out: Record<string, unknown> = {
          filename,
          contentType,
          size: found.content.length,
          download_url: url,
          expires_at: expiresAt.toISOString(),
          command: `curl -sS --fail-with-body -o '<ruta donde guardarlo>' '${url}'`,
        };
        if (isText(contentType) && found.content.length <= MAX_INLINE_TEXT) out.text = found.content.toString("utf8");
        const content: ({ type: "text"; text: string } | { type: "image"; data: string; mimeType: string })[] = [
          { type: "text", text: JSON.stringify(out, null, 2) },
        ];
        if (INLINE_IMAGES.has(contentType.toLowerCase()) && found.content.length <= MAX_INLINE_IMAGE) {
          content.push({ type: "image", data: found.content.toString("base64"), mimeType: contentType.toLowerCase() });
        }
        return { content };
      } catch (err) {
        return { content: [{ type: "text" as const, text: `Error: ${(err as Error).message}` }], isError: true };
      }
    },
  );

  server.registerTool(
    "get_thread",
    {
      title: "Hilo de un correo",
      description:
        "Los correos del hilo de un correo (los anteriores que cita y las respuestas), del más antiguo al más reciente, " +
        "como resúmenes: léelos con get_message.",
      inputSchema: { id: z.string().describe("id de un correo del hilo") },
    },
    ({ id }) =>
      safe(async () => {
        const ref = decodeId(id);
        const acc = account(ref.account);
        const { parsed } = await fetchParsed(acc, ctx.secrets, ref);
        return threadOf(acc, ctx.secrets, ref, parsed);
      }),
  );

  server.registerTool(
    "prepare_attachment_upload",
    {
      title: "Preparar la subida de un adjunto",
      description:
        "Para adjuntar a un borrador un fichero de tu máquina: devuelve una dirección de un solo uso (vale una hora) y el " +
        "comando curl que sube el fichero. Ejecútalo con tu herramienta de terminal y pasa el upload_id en los attachments " +
        "de save_draft. No leas el fichero ni lo pases en base64: así su contenido no pasa por ti. Máximo 30 MB.",
      inputSchema: { filename: z.string().describe("Nombre con el que irá adjunto (p. ej. «memoria.pdf»)") },
    },
    ({ filename }) =>
      safe(async () => {
        const { id, expiresAt } = ctx.uploads.create(filename);
        const url = `${publicUrl()}/upload/${id}`;
        return {
          upload_id: id,
          upload_url: url,
          expires_at: expiresAt.toISOString(),
          command: `curl -sS --fail-with-body -T '<ruta del fichero>' '${url}'`,
        };
      }),
  );

  server.registerTool(
    "save_draft",
    {
      title: "Guardar un borrador",
      description:
        "Guarda un borrador en la carpeta Borradores del servidor, con la firma de la cuenta; aparece también en Outlook. " +
        "NO envía. Para responder, pasa reply_to_id (asunto, destinatarios, hilo y cita salen del original; to/cc/subject " +
        "los sustituyen si se pasan). Para un correo nuevo, account, to y subject.",
      inputSchema: {
        account: z.string().optional().describe("Cuenta desde la que se escribe; en una respuesta, la del original"),
        reply_to_id: z.string().optional().describe("id del correo al que se responde"),
        reply_all: z.boolean().optional().describe("Responder a todos (por defecto, solo al remitente)"),
        to: z.array(z.string()).optional().describe('Direcciones: "Nombre <a@b.es>" o "a@b.es"'),
        cc: z.array(z.string()).optional(),
        bcc: z.array(z.string()).optional(),
        subject: z.string().optional(),
        body: z
          .string()
          .describe(
            `Cuerpo en Markdown, sin firma ni cita (se añaden solas). Párrafos separados por una línea en blanco; un salto de línea se respeta. Admite ${MARKDOWN_DOC}. ` +
              "Sin HTML ni imágenes. Para que una marca salga tal cual, ponle «\\» delante. Es un correo: usa el formato que ayude a leerlo, no más.",
          ),
        replace_draft_id: z.string().optional().describe("id de un borrador anterior que este sustituye"),
        attachments: z
          .array(
            z.object({
              upload_id: z.string().optional().describe("de prepare_attachment_upload, ya subido"),
              from_message_id: z.string().optional().describe("id del correo que tiene el adjunto"),
              filename: z.string().optional().describe("con from_message_id, el adjunto a coger; con content_base64, su nombre"),
              content_base64: z.string().optional().describe("solo para contenido pequeño (hasta 1 MB)"),
              content_type: z.string().optional(),
            }),
          )
          .optional()
          .describe("Adjuntos. Al sustituir un borrador con replace_draft_id, vuelve a pasar los que deba llevar."),
      },
    },
    (args) =>
      safe(async () => {
        const accountId = args.reply_to_id ? decodeId(args.reply_to_id).account : args.account;
        if (!accountId) throw new Error("Pasa account (o reply_to_id)");
        if (args.account && args.account !== accountId) {
          throw new Error(`El correo al que respondes es de «${accountId}»: la respuesta sale desde esa cuenta`);
        }
        const { attachments } = await resolveAttachments(args.attachments ?? [], ctx);
        const result = await saveDraft(account(accountId), ctx.secrets, ctx.dataDir, {
          attachments,
          replyToId: args.reply_to_id,
          replyAll: args.reply_all,
          to: args.to,
          cc: args.cc,
          bcc: args.bcc,
          subject: args.subject,
          body: args.body,
          replaceDraftId: args.replace_draft_id,
        });
        ctx.syncer?.syncSoon(accountId, 0);
        return result;
      }),
  );

  return server;
}
