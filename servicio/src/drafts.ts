// Guardar borradores en la carpeta \Drafts del servidor (APPEND), para que salgan también en Outlook.
// Aquí no se envía nada: Claude nunca envía.

import type { ParsedMail } from "mailparser";
import type Mail from "nodemailer/lib/mailer/index.js";
import { composeDraft, type DraftInput } from "./compose.js";
import { findAccount, type Account, type Settings } from "./config.js";
import { resolveFolder, withImap } from "./imap.js";
import { decodeId, encodeId, fetchParsed } from "./messages.js";
import type { SecretStore } from "./secrets.js";
import { loadSignature } from "./signatures.js";
import type { Uploads } from "./uploads.js";

/** Un adjunto, de uno de estos orígenes. */
export interface AttachmentSpec {
  /** Un fichero subido con la dirección de prepare_attachment_upload. */
  upload_id?: string;
  /** Un adjunto de otro correo (su id) …, */
  from_message_id?: string;
  /** … por su nombre de fichero; o el nombre con que se adjunta content_base64. */
  filename?: string;
  /** Contenido pequeño en base64 (hasta 1 MB). */
  content_base64?: string;
  content_type?: string;
}

const MAX_INLINE = 1024 * 1024;
const MAX_TOTAL = 25 * 1024 * 1024; // lo que admiten Gmail y Exchange Online por correo

export interface AttachmentDeps {
  settings: Settings;
  secrets: SecretStore;
  uploads: Uploads;
}

/** Convierte las referencias de adjuntos en adjuntos para el correo. */
export async function resolveAttachments(specs: AttachmentSpec[], deps: AttachmentDeps): Promise<{ attachments: Mail.Attachment[]; names: string[] }> {
  const attachments: Mail.Attachment[] = [];
  const names: string[] = [];
  let total = 0;
  const add = (a: Mail.Attachment, size: number) => {
    total += size;
    if (total > MAX_TOTAL) throw new Error(`Los adjuntos pasan de ${MAX_TOTAL / 1024 / 1024} MB, el máximo de un correo`);
    attachments.push(a);
    names.push(String(a.filename));
  };
  for (const spec of specs) {
    if (spec.upload_id) {
      const up = deps.uploads.get(spec.upload_id);
      add({ filename: spec.filename ?? up.filename, path: up.path, ...(spec.content_type ? { contentType: spec.content_type } : {}) }, up.size);
    } else if (spec.from_message_id) {
      if (!spec.filename) throw new Error("Con from_message_id, pasa también filename (el nombre del adjunto, como lo da get_message)");
      const ref = decodeId(spec.from_message_id);
      const { parsed } = await fetchParsed(findAccount(deps.settings, ref.account), deps.secrets, ref);
      const wanted = spec.filename.toLowerCase();
      const found = parsed.attachments.find((a) => (a.filename ?? "").toLowerCase() === wanted);
      if (!found) {
        const there = parsed.attachments.map((a) => a.filename).filter(Boolean).join(", ") || "ninguno";
        throw new Error(`El correo no tiene el adjunto «${spec.filename}». Tiene: ${there}`);
      }
      add({ filename: found.filename, content: found.content, contentType: found.contentType }, found.size);
    } else if (spec.content_base64) {
      if (!spec.filename) throw new Error("Con content_base64, pasa también filename");
      const content = Buffer.from(spec.content_base64, "base64");
      if (content.length > MAX_INLINE) {
        throw new Error("content_base64 pasa de 1 MB: para ficheros grandes, usa prepare_attachment_upload");
      }
      add({ filename: spec.filename, content, ...(spec.content_type ? { contentType: spec.content_type } : {}) }, content.length);
    } else {
      throw new Error("Cada adjunto necesita upload_id, from_message_id o content_base64");
    }
  }
  return { attachments, names };
}

export interface SaveDraftParams extends DraftInput {
  /** Correo al que se responde (su identificador): el borrador va en su hilo, con la cita y la firma de respuesta. */
  replyToId?: string;
  replyAll?: boolean;
  /** Borrador anterior que este sustituye (una revisión): se borra después de guardar el nuevo. */
  replaceDraftId?: string;
}

export async function saveDraft(account: Account, secrets: SecretStore, dataDir: string, p: SaveDraftParams) {
  let original: ParsedMail | undefined;
  if (p.replyToId) {
    const ref = decodeId(p.replyToId);
    if (ref.account !== account.id) {
      throw new Error(`El correo al que se responde es de la cuenta «${ref.account}», no de «${account.id}»`);
    }
    original = (await fetchParsed(account, secrets, ref)).parsed;
  }
  const signature = loadSignature(dataDir, account.id, original ? "reply" : "new");
  const attachmentNames = (p.attachments ?? []).map((a) => String(a.filename));
  const composed = await composeDraft(account, p, signature, original, p.replyAll ?? false);
  if (!composed.to && !composed.cc) throw new Error("El borrador no tiene destinatarios");

  return withImap(account, secrets, async (client) => {
    const drafts = await resolveFolder(client, "drafts", account);
    const appended = await client.append(drafts, composed.raw, ["\\Draft", "\\Seen"], new Date());
    if (!appended) throw new Error(`El servidor no ha aceptado el borrador en ${drafts}`);

    let replaced = false;
    if (p.replaceDraftId) {
      const old = decodeId(p.replaceDraftId);
      // Solo se borra lo que es un borrador de la carpeta de borradores de esta cuenta.
      if (old.account !== account.id || old.folder !== drafts) {
        throw new Error("replace_draft_id no es un borrador de esta cuenta: el nuevo se ha guardado, el anterior sigue");
      }
      const lock = await client.getMailboxLock(drafts);
      try {
        const msg = await client.fetchOne(String(old.uid), { uid: true, flags: true }, { uid: true });
        if (msg && msg.flags?.has("\\Draft") && String(client.mailbox && client.mailbox.uidValidity) === old.uidValidity) {
          replaced = await client.messageDelete(String(old.uid), { uid: true });
        }
      } finally {
        lock.release();
      }
    }

    const id =
      appended.uid !== undefined && appended.uidValidity !== undefined
        ? encodeId({ account: account.id, folder: drafts, uidValidity: String(appended.uidValidity), uid: appended.uid })
        : null;
    return {
      id,
      folder: drafts,
      to: composed.to,
      cc: composed.cc,
      subject: composed.subject,
      signature: signature ? "sí" : "no (la cuenta no tiene firma configurada)",
      attachments: attachmentNames,
      replaced,
    };
  });
}
