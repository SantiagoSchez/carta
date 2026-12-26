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
  onNewFolder: (account: string) => void;
  onDeleteFolder: (account: string, path: string) => void;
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

/** Sin `total`, solo se cuentan los no leídos. */
interface Count {
  unread: number;
  total?: number;
}

/** Un solo número: los no leídos, en negrita, o, si está todo leído, cuántos hay. Las bandejas de entrada solo llevan
 *  los no leídos, y las vistas que no son ni ellas ni los borradores, ninguno. */
function CountBadge({ unread, total }: Count) {
  if (unread) return <span className="count" title={total === undefined ? `${unread} sin leer` : `${unread} sin leer de ${total}`}>{unread}</span>;
  if (total) return <span className="count total" title={total === 1 ? "1 correo" : `${total} correos`}>{total}</span>;
  return null;
}

function NavItem({ to, go, active, icon, label, count, warn, indent = 0, onDelete, deleteLabel }: { to: Route; go: (r: Route) => void; active: boolean; icon: IconName; label: string; count?: Count; warn?: string; indent?: number; onDelete?: () => void; deleteLabel?: string }) {
  return (
    <li className={onDelete ? "nav-item deletable" : undefined}>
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
        {count && <CountBadge {...count} />}
        {warn && (
          <span className="count warn" title={warn}>
            !
          </span>
        )}
      </a>
      {onDelete && (
        <button className="icon-button small nav-delete" onClick={onDelete} aria-label={`${deleteLabel} «${label}»`} title={deleteLabel}>
          <Icon name="trash" size={16} />
        </button>
      )}
    </li>
  );
}

/** Las vistas que tiene una cuenta: las de Gmail son etiquetas de \All (más su papelera y spam). */
function accountViews(a: MailboxAccount): View[] {
  return VIEW_ORDER.filter(({ view, special }) => (a.gmail && (view === "inbox" || view === "drafts" || view === "sent")) || a.folders.some((f) => f.specialUse === special)).map((v) => v.view);
}

function countIn(accounts: MailboxAccount[], view: View): Count | undefined {
  if (view !== "inbox" && view !== "drafts") return undefined;
  const unread = accounts.reduce((n, a) => n + (a.unread[view] ?? 0), 0);
  return view === "inbox" ? { unread } : { unread, total: accounts.reduce((n, a) => n + (a.totals.drafts ?? 0), 0) };
}

export function Sidebar({ data, version, route, go, onSync, onClose, onCompose, onNewFolder, onDeleteFolder }: Props) {
  const accounts = data?.accounts ?? [];
  const sync = data?.sync ?? {};
  const scheduled = data?.scheduled;
  const snoozed = accounts.reduce((n, a) => n + (a.totals.snoozed ?? 0), 0);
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
                <NavItem key={v} to={{ page: "mail", view: v }} go={go} active={isView(v)} icon={VIEW_ICONS[v]} label={VIEW_NAMES[v]} count={countIn(accounts, v)} />
              ))}
              {(snoozed > 0 || isView("snoozed")) && <NavItem to={{ page: "mail", view: "snoozed" }} go={go} active={isView("snoozed")} icon={VIEW_ICONS.snoozed} label={VIEW_NAMES.snoozed} count={{ unread: 0, total: snoozed }} />}
              {(!!scheduled?.total || route.page === "scheduled") && (
                <NavItem
                  to={{ page: "scheduled" }}
                  go={go}
                  active={route.page === "scheduled"}
                  icon="clock"
                  label="Programados"
                  count={{ unread: 0, total: scheduled?.total ?? 0 }}
                  warn={scheduled?.failed ? (scheduled.failed === 1 ? "1 correo no ha salido" : `${scheduled.failed} correos no han salido`) : undefined}
                />
              )}
              {data?.tracking.enabled && <NavItem to={{ page: "tracking" }} go={go} active={route.page === "tracking"} icon="chart" label="Seguimiento" />}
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
                    <NavItem key={v} to={{ page: "mail", view: v, account: a.id }} go={go} active={isView(v, a.id)} icon={VIEW_ICONS[v]} label={VIEW_NAMES[v]} count={countIn([a], v)} />
                  ))}
                  {others.map((f) => (
                    <NavItem
                      key={f.path}
                      to={{ page: "mail", account: a.id, folder: f.path }}
                      go={go}
                      active={plain && route.account === a.id && route.folder === f.path}
                      icon={folderIcon(f.path, f.specialUse)}
                      label={folderName(f.path, f.specialUse)}
                      count={f.specialUse ? undefined : { unread: a.unreadFolders[f.path] ?? 0, total: a.totalFolders[f.path] ?? 0 }}
                      indent={f.path.split("/").length - 1}
                      onDelete={f.specialUse ? undefined : () => onDeleteFolder(a.id, f.path)}
                      deleteLabel="Borrar la carpeta"
                    />
                  ))}
                  {a.labels.map((l) => (
                    <NavItem key={l} to={{ page: "mail", account: a.id, label: l }} go={go} active={plain && route.account === a.id && route.label === l} icon="tag" label={l} count={{ unread: a.unreadLabels[l] ?? 0, total: a.totalLabels[l] ?? 0 }} onDelete={() => onDeleteFolder(a.id, l)} deleteLabel="Borrar la etiqueta" />
                  ))}
                  <li>
                    <button className="nav-link nav-new" onClick={() => onNewFolder(a.id)}>
                      <Icon name="plus" size={18} />
                      <span className="nav-label">{a.gmail ? "Nueva etiqueta" : "Nueva carpeta"}</span>
                    </button>
                  </li>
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
