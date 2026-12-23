import { useState } from "react";
import type { MailboxAccount, Mailboxes, View } from "./api";
import { accountColor, ago } from "./format";
import { Icon, type IconName } from "./Icon";
import { accountLabel, folderIcon, folderName, SPECIAL_VIEW, VIEW_ICONS, VIEW_NAMES, VIEW_ORDER } from "./names";
import { href, type Route } from "./route";
import { VersionFooter, type UpdateInfo } from "./updates";

interface Props {
  data: Mailboxes | null;
  version: UpdateInfo | null;
  route: Route;
  go: (r: Route) => void;
  onSync: () => void;
  onClose: () => void;
  onCompose: () => void;
}

const COLLAPSED_KEY = "correo.plegados";

function useCollapsed(): [Set<string>, (id: string) => void] {
  const [set, setSet] = useState(() => new Set<string>(JSON.parse(localStorage.getItem(COLLAPSED_KEY) ?? "[]") as string[]));
  const toggle = (id: string) =>
    setSet((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      localStorage.setItem(COLLAPSED_KEY, JSON.stringify([...next]));
      return next;
    });
  return [set, toggle];
}

function NavItem({ to, go, active, icon, label, count, indent = 0 }: { to: Route; go: (r: Route) => void; active: boolean; icon: IconName; label: string; count?: number; indent?: number }) {
  return (
    <li>
      <a
        href={href(to)}
        className={`nav-link ${active ? "active" : ""}`}
        aria-current={active ? "page" : undefined}
        style={indent ? { paddingInlineStart: `${2.1 + indent * 0.9}rem` } : undefined}
        onClick={(e) => {
          if (e.metaKey || e.ctrlKey) return;
          e.preventDefault();
          go(to);
        }}
      >
        <Icon name={icon} size={18} />
        <span className="nav-label">{label}</span>
        {!!count && <span className="count">{count}</span>}
      </a>
    </li>
  );
}

/** No leídos de una vista en una cuenta: en Gmail, la etiqueta; en las demás, la suma de sus carpetas. */
function unreadIn(a: MailboxAccount, view: View): number {
  if (view === "inbox" && a.unread.inbox !== undefined) return a.unread.inbox;
  const special = VIEW_ORDER.find((v) => v.view === view)?.special;
  return a.folders.filter((f) => f.specialUse === special).reduce((n, f) => n + (a.unreadFolders[f.path] ?? 0), 0);
}

/** Las vistas que tiene una cuenta: las de Gmail son etiquetas de \All (más su papelera y spam). */
function accountViews(a: MailboxAccount): View[] {
  return VIEW_ORDER.filter(({ view, special }) => (a.gmail && (view === "inbox" || view === "drafts" || view === "sent")) || a.folders.some((f) => f.specialUse === special)).map((v) => v.view);
}

/** El número que lleva una vista: los no leídos, salvo en borradores, que lleva cuántos hay (como Outlook). */
function countIn(a: MailboxAccount, view: View): number {
  if (view === "drafts") return a.totals.drafts ?? 0;
  return COUNTED.includes(view) ? unreadIn(a, view) : 0;
}

const COUNTED: View[] = ["inbox", "junk"];

export function Sidebar({ data, version, route, go, onSync, onClose, onCompose }: Props) {
  const accounts = data?.accounts ?? [];
  const sync = data?.sync ?? {};
  const [collapsed, toggle] = useCollapsed();
  const syncing = Object.values(sync).some((s) => s.state === "syncing");
  const failing = Object.entries(sync).filter(([, s]) => s.state === "error");
  const lastSync = Object.values(sync).map((s) => s.lastSync).filter((x): x is string => !!x).sort()[0] ?? null;
  const plain = !route.q && route.page === "mail";
  const isView = (view: View, account?: string) => plain && route.view === view && route.account === account && !route.folder && !route.label;
  const unifiedViews = VIEW_ORDER.map((v) => v.view).filter((v) => accounts.some((a) => accountViews(a).includes(v)));

  const syncText = syncing
    ? syncProgress(data)
    : failing.length
      ? `Error en ${failing.map(([id]) => accountLabel(accounts.find((a) => a.id === id) ?? { address: id })).join(", ")}`
      : `Al día ${ago(lastSync)}`;
  const failTip = failing.map(([id, s]) => `${id}: ${s.lastError}`).join("\n");

  return (
    <nav className="sidebar" aria-label="Buzones">
      <div className="sidebar-head">
        <div className="brand-wrap">
          <span className="brand">Carta</span>
          <span className={`sync-status ${failing.length && !syncing ? "error" : ""}`} title={failTip || syncText}>
            {syncText}
          </span>
        </div>
        <div className="sidebar-actions">
          <button
            className={`icon-button small ${failing.length && !syncing ? "danger" : ""}`}
            onClick={onSync}
            disabled={syncing}
            aria-label="Actualizar bandejas"
            title={failTip ? `Actualizar bandejas\n${failTip}` : `Actualizar bandejas (${syncText})`}
          >
            <span className={syncing ? "spin" : ""}>
              <Icon name="refresh" size={18} />
            </span>
          </button>
          <a
            href={href({ page: "settings" })}
            className={`icon-button small ${route.page === "settings" ? "active" : ""}`}
            aria-label="Ajustes"
            title="Ajustes"
            aria-current={route.page === "settings" ? "page" : undefined}
            onClick={(e) => {
              if (e.metaKey || e.ctrlKey) return;
              e.preventDefault();
              go({ page: "settings" });
            }}
          >
            <Icon name="settings" size={18} />
          </a>
          <button className="icon-button small only-narrow" onClick={onClose} aria-label="Cerrar el menú" title="Cerrar el menú">
            <Icon name="close" size={18} />
          </button>
        </div>
      </div>
      <button className="primary compose-button" onClick={onCompose}>
        <Icon name="compose" size={18} />
        <span>Correo nuevo</span>
      </button>

      <div className="sidebar-scroll">
        <section className="nav-group">
          <button className="group-toggle" aria-expanded={!collapsed.has("todas")} onClick={() => toggle("todas")}>
            <Icon name={collapsed.has("todas") ? "chevron" : "down"} size={16} />
            <span>Todas las cuentas</span>
          </button>
          {!collapsed.has("todas") && (
            <ul className="nav-list">
              {[...unifiedViews, "flagged" as View].map((v) => (
                <NavItem key={v} to={{ page: "mail", view: v }} go={go} active={isView(v)} icon={VIEW_ICONS[v]} label={VIEW_NAMES[v]} count={accounts.reduce((n, a) => n + countIn(a, v), 0)} />
              ))}
            </ul>
          )}
        </section>

        {accounts.map((a) => {
          const st = sync[a.id];
          const open = !collapsed.has(a.id);
          const viewFolders = new Set(a.folders.filter((f) => f.specialUse && SPECIAL_VIEW[f.specialUse]).map((f) => f.path));
          const others = a.folders.filter((f) => !viewFolders.has(f.path) && f.path.toUpperCase() !== "INBOX");
          return (
            <section key={a.id} className="nav-group" style={{ "--acc": accountColor(a.color) } as React.CSSProperties}>
              <button className="group-toggle account-toggle" aria-expanded={open} onClick={() => toggle(a.id)} title={st?.state === "error" ? `Error: ${st.lastError}` : a.address.toLowerCase()}>
                <Icon name={open ? "down" : "chevron"} size={16} />
                <span className="account-dot" aria-hidden="true" />
                <span className="account-address">{accountLabel(a)}</span>
                {st?.state === "error" && <span className="count warn">!</span>}
              </button>
              {open && (
                <ul className="nav-list">
                  {accountViews(a).map((v) => (
                    <NavItem key={v} to={{ page: "mail", view: v, account: a.id }} go={go} active={isView(v, a.id)} icon={VIEW_ICONS[v]} label={VIEW_NAMES[v]} count={countIn(a, v)} />
                  ))}
                  {others.map((f) => (
                    <NavItem
                      key={f.path}
                      to={{ page: "mail", account: a.id, folder: f.path }}
                      go={go}
                      active={plain && route.account === a.id && route.folder === f.path}
                      icon={folderIcon(f.path, f.specialUse)}
                      label={folderName(f.path, f.specialUse)}
                      count={a.unreadFolders[f.path]}
                      indent={f.path.split("/").length - 1}
                    />
                  ))}
                  {a.labels.map((l) => (
                    <NavItem key={l} to={{ page: "mail", account: a.id, label: l }} go={go} active={plain && route.account === a.id && route.label === l} icon="tag" label={l} />
                  ))}
                </ul>
              )}
            </section>
          );
        })}
      </div>
      <VersionFooter info={version} />
    </nav>
  );
}

function syncProgress(data: Mailboxes | null): string {
  const running = Object.values(data?.sync ?? {}).filter((s) => s.state === "syncing");
  const pending = running.reduce((n, s) => n + s.pending, 0);
  const done = running.reduce((n, s) => n + s.done, 0);
  return pending ? `Bajando ${done} de ${pending}` : "Sincronizando…";
}
