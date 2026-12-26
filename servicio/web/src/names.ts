import type { IconName } from "./Icon";
import type { MailboxAccount, View } from "./api";
import type { Route } from "./route";

export const VIEW_NAMES: Record<View, string> = {
  inbox: "Bandeja de entrada",
  drafts: "Borradores",
  archive: "Archivar",
  sent: "Enviados",
  trash: "Elementos eliminados",
  junk: "Correo no deseado",
  flagged: "Marcados",
  snoozed: "Pospuestos",
};

export const VIEW_ICONS: Record<View, IconName> = {
  inbox: "inbox",
  drafts: "drafts",
  archive: "archive",
  sent: "sent",
  trash: "trash",
  junk: "junk",
  flagged: "flag",
  snoozed: "clock",
};

/** Las vistas en el orden de Outlook, con el SPECIAL-USE que las define. */
export const VIEW_ORDER: { view: View; special: string }[] = [
  { view: "inbox", special: "\\Inbox" },
  { view: "drafts", special: "\\Drafts" },
  { view: "archive", special: "\\Archive" },
  { view: "sent", special: "\\Sent" },
  { view: "trash", special: "\\Trash" },
  { view: "junk", special: "\\Junk" },
];

export const SPECIAL_VIEW: Record<string, View> = Object.fromEntries(VIEW_ORDER.map((v) => [v.special, v.view]));

export function folderName(path: string, specialUse: string | null): string {
  if (specialUse && SPECIAL_VIEW[specialUse]) return VIEW_NAMES[SPECIAL_VIEW[specialUse]!];
  if (specialUse === "\\All") return "Todos los correos";
  if (path.toUpperCase() === "INBOX") return VIEW_NAMES.inbox;
  return path.split("/").pop() ?? path;
}

export function folderIcon(path: string, specialUse: string | null): IconName {
  if (specialUse && SPECIAL_VIEW[specialUse]) return VIEW_ICONS[SPECIAL_VIEW[specialUse]!];
  if (specialUse === "\\All") return "all";
  if (/^(pospuesto|snoozed)$/i.test(path)) return "clock";
  return "folder";
}

/** Cómo se llama la cuenta en la app: su dirección, en minúsculas. */
/** Cómo se nombra una cuenta: su nombre, si tiene; si no, su dirección en minúsculas. */
export function accountLabel(a: { address: string; name?: string }): string {
  return a.name?.trim() || a.address.toLowerCase();
}

export function title(route: Route, accounts: MailboxAccount[]): string {
  const account = accounts.find((a) => a.id === route.account);
  if (route.page === "scheduled") return "Programados";
  if (route.page === "tracking") return "Seguimiento";
  if (route.q) return "Resultados de la búsqueda";
  if (route.label) return route.label;
  if (route.folder) {
    const f = account?.folders.find((x) => x.path === route.folder);
    return folderName(route.folder, f?.specialUse ?? null);
  }
  return VIEW_NAMES[route.view ?? "inbox"];
}

/** Adónde se puede mover un correo de la cuenta (el servidor aplica la misma regla: isDestination, en folders.ts). */
export function destinations(a: MailboxAccount): { path: string; name: string; icon: IconName }[] {
  const inbox = { path: "INBOX", name: VIEW_NAMES.inbox, icon: VIEW_ICONS.inbox };
  if (a.gmail) return [inbox, ...a.labels.map((l) => ({ path: l, name: l, icon: "tag" as const }))];
  return [
    inbox,
    ...a.folders
      .filter((f) => f.path.toUpperCase() !== "INBOX" && (!f.specialUse || f.specialUse === "\\Archive"))
      .map((f) => ({ path: f.path, name: f.specialUse ? folderName(f.path, f.specialUse) : f.path, icon: folderIcon(f.path, f.specialUse) })),
  ];
}

/** El correo está en la bandeja de entrada (en Gmail, tiene su etiqueta): es lo que se puede posponer. */
export function inInbox(accounts: MailboxAccount[], m: { account: string; folder: string; labels: string[]; draft: boolean }): boolean {
  if (m.draft) return false;
  return isSpecial(accounts, m.account, m.folder, "\\Inbox") || (isSpecial(accounts, m.account, m.folder, "\\All") && m.labels.includes("\\Inbox"));
}

/** La carpeta tiene ese uso especial (\\Trash, \\Archive…) en su cuenta. */
export function isSpecial(accounts: MailboxAccount[], account: string | undefined, folder: string | undefined, use: string): boolean {
  if (!account || !folder) return false;
  return accounts.find((a) => a.id === account)?.folders.find((f) => f.path === folder)?.specialUse === use;
}
