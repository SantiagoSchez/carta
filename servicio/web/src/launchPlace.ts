// Dónde se lanza una tarea de twb: las carpetas de todas las máquinas, las máquinas que tienen cada una y la que se
// propone. Como shared/launch-choices.ts y shared/new-space.ts de twb. Sin DOM, para probarlo (test/launch-place.test.ts).

export type AgentId = "claude" | "agy";

export interface TwbHost {
  id: string;
  name: string;
  status: string;
  error?: string;
  folders: { name: string; path: string; subfolders: boolean; missing: boolean; children: string[] }[];
  foldersError?: string;
  agent?: AgentId;
  /** Sus tareas en curso y las que admite su cola; un twb antiguo no los da. */
  running?: number;
  limit?: number;
}

export type Target = { folder: string; sub?: string } | { temp: true };

/** La clave de «Carpeta temporal» (TEMP_KEY de twb): ninguna carpeta empieza así, y sirve también para recordar el
 * agente de las tareas temporales de una máquina. */
export const TEMP_KEY = "temp";
const TEMP_NAME = "Carpeta temporal";
/** El grupo de las carpetas añadidas sin subcarpetas. */
const LOOSE = "Sueltas";

/** La clave de un destino en su máquina, con la que se guarda en este dispositivo. */
export function targetKey(t: Target): string {
  if ("temp" in t) return TEMP_KEY;
  return t.sub === undefined ? `folder:${t.folder}` : `sub:${t.folder}\n${t.sub}`;
}

/** Una máquina que tiene la carpeta de una fila, y con qué se abre allí. */
export interface Place {
  host: string;
  hostName: string;
  /** El nombre de la carpeta en esa máquina. */
  name: string;
  target: Target;
  /** Dónde la guarda; vacío en la temporal. */
  path: string;
  /** Solo en lo ya guardado: por qué no se puede abrir ahora ahí. */
  away?: "offline" | "gone" | "lost";
}

/** Una fila de la lista: las carpetas del mismo nombre, como mucho una de cada máquina. */
export interface FolderRow {
  key: string;
  name: string;
  /** Lo que se lee en la lista: el nombre y, con varias máquinas, cuál la tiene o cuántas. */
  label: string;
  group?: string;
  places: Place[];
}

type Row = Omit<FolderRow, "label">;

/** El destino ya guardado de un botón, que se enseña aunque su máquina no esté o ya no tenga la carpeta. */
export interface SavedPlace {
  host: string;
  hostName?: string;
  /** El nombre de la carpeta cuando se guardó. */
  name?: string;
  target: Target;
}

const isUp = (h: TwbHost) => h.status === "ok";
const sameName = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const baseName = (path: string) => path.replace(/\/+$/, "").split("/").pop() || path;
const childPath = (parent: string, name: string) => `${parent.replace(/\/+$/, "")}/${name}`;
const rowKey = (p: Place) => `${p.host}\t${targetKey(p.target)}`;

/** La primera fila con ese nombre en la que no está ninguna de esas máquinas. */
function freeRow(rows: Row[], name: string, places: Place[]): Row | undefined {
  return rows.find((r) => sameName(r.name, name) && !r.places.some((p) => places.some((q) => q.host === p.host)));
}

/** Las carpetas de las máquinas conectadas, juntas por nombre aunque cada una la guarde en otro sitio; dos de una misma
 * máquina quedan separadas. */
function mergedRows(hosts: TwbHost[]): Row[] {
  const groups: { name: string; hosts: string[]; rows: Row[] }[] = [];
  const loose: Row[] = [];
  for (const h of hosts) {
    const newRow = (group: string, name: string, target: { folder: string; sub?: string }): Row => {
      const path = target.sub === undefined ? target.folder : childPath(target.folder, target.sub);
      const place: Place = { host: h.id, hostName: h.name, name, target, path };
      return { key: rowKey(place), name, group, places: [place] };
    };
    for (const f of h.folders) {
      if (f.missing) continue;
      if (!f.subfolders) {
        loose.push(newRow(LOOSE, f.name, { folder: f.path }));
        continue;
      }
      let group = groups.find((g) => sameName(g.name, f.name) && !g.hosts.includes(h.id));
      if (!group) groups.push((group = { name: f.name, hosts: [], rows: [] }));
      group.hosts.push(h.id);
      for (const c of f.children) {
        const row = newRow(group.name, c, { folder: f.path, sub: c });
        const into = freeRow(group.rows, c, row.places);
        if (into) into.places.push(...row.places);
        else group.rows.push(row);
      }
    }
  }
  // Las de una máquina ya vienen ordenadas; las de varias, juntas, se vuelven a ordenar.
  for (const g of groups) if (g.hosts.length > 1) g.rows.sort((a, b) => a.name.localeCompare(b.name, "es"));
  // Guardada en otro sitio en otra máquina, se une a la primera fila de su nombre.
  const out: Row[] = [];
  for (const row of [...groups.flatMap((g) => g.rows), ...loose]) {
    const into = freeRow(out, row.name, row.places);
    if (into) into.places = inOrder([...into.places, ...row.places], hosts);
    else out.push(row);
  }
  return out;
}

/** Las máquinas, en el orden de twb; una que ya no está, al final. */
function inOrder(places: Place[], hosts: TwbHost[]): Place[] {
  const at = (p: Place) => {
    const i = hosts.findIndex((h) => h.id === p.host);
    return i < 0 ? hosts.length : i;
  };
  return places.sort((a, b) => at(a) - at(b));
}

/** Añade el destino guardado si la lista no lo tiene: a la fila de su nombre o, si no hay, a una propia. */
function addSaved(rows: Row[], hosts: TwbHost[], saved: SavedPlace): void {
  if (rowOf(rows, saved.host, targetKey(saved.target))) return;
  const h = hosts.find((x) => x.id === saved.host);
  const t = saved.target;
  // Que ya no tiene la carpeta solo lo dice una lista que se ha podido leer.
  const away = !h ? "gone" : !isUp(h) ? "offline" : "temp" in t || h.foldersError !== undefined ? undefined : "lost";
  const place: Place = {
    host: saved.host,
    hostName: h?.name ?? saved.hostName ?? saved.host,
    name: "temp" in t ? TEMP_NAME : (t.sub ?? saved.name ?? baseName(t.folder)),
    target: t,
    path: "temp" in t ? "" : t.sub === undefined ? t.folder : childPath(t.folder, t.sub),
    ...(away ? { away } : {}),
  };
  const add = (row: Row) => {
    row.places = inOrder([...row.places, place], hosts);
  };
  if ("temp" in t) {
    const row = rows.find((r) => r.key === TEMP_KEY);
    if (row) add(row);
    else rows.unshift({ key: TEMP_KEY, name: TEMP_NAME, places: [place] });
    return;
  }
  const group = groupOf(t);
  const same = rowsNamed(rows, place.name, group).find((r) => !placeOn(r, saved.host));
  if (same) return add(same);
  // Junto a las de su grupo; las sueltas se quedan al final.
  const last = rows.map((r) => r.group).lastIndexOf(group);
  const loose = rows.findIndex((r) => r.group === LOOSE);
  rows.splice(last >= 0 ? last + 1 : group !== LOOSE && loose >= 0 ? loose : rows.length, 0, { key: rowKey(place), name: place.name, group, places: [place] });
}

/** Las filas de «Carpeta»: la temporal, si twb la admite, y las carpetas de todas las máquinas conectadas. */
export function folderRows(hosts: TwbHost[], temp: boolean, saved?: SavedPlace): FolderRow[] {
  const up = hosts.filter(isUp);
  const rows = mergedRows(up);
  if (temp && up.length) {
    rows.unshift({ key: TEMP_KEY, name: TEMP_NAME, places: up.map((h) => ({ host: h.id, hostName: h.name, name: TEMP_NAME, target: { temp: true }, path: "" })) });
  }
  if (saved) addSaved(rows, hosts, saved);
  return rows.map((row) => {
    if (row.key === TEMP_KEY) return { ...row, label: row.name };
    const twin = rows.some((o) => o !== row && o.group === row.group && sameName(o.name, row.name));
    const name = twin ? `${row.name} · ${row.places[0]!.path}` : row.name;
    if (up.length < 2) return { ...row, label: name };
    return { ...row, label: `${name} · ${row.places.length === 1 ? row.places[0]!.hostName : `${row.places.length} máquinas`}` };
  });
}

export function placeOn(row: Pick<FolderRow, "places"> | undefined, host: string): Place | undefined {
  return row?.places.find((p) => p.host === host);
}

function rowOf<T extends Row>(rows: T[], host: string, key: string): T | undefined {
  return rows.find((r) => r.places.some((p) => p.host === host && targetKey(p.target) === key));
}

const groupOf = (t: { folder: string; sub?: string }) => (t.sub === undefined ? LOOSE : baseName(t.folder));

/** Las filas de un nombre, primero las de ese grupo. */
function rowsNamed<T extends Row>(rows: T[], name: string, group: string): T[] {
  const named = rows.filter((r) => r.key !== TEMP_KEY && sameName(r.name, name));
  return [...named.filter((r) => r.group === group), ...named.filter((r) => r.group !== group)];
}

/** Lo que se recuerda de una cuenta: la clave de la carpeta en la máquina donde se usó, y su nombre, por el que se
 * encuentra en otra (falta en lo guardado por una versión anterior). */
export interface Remembered {
  host: string;
  folder: string;
  name?: string;
}

/** La fila de la carpeta recordada: la que abre su máquina o, si no está, la de su nombre en cualquier otra. */
export function rememberedRow(rows: FolderRow[], m: Remembered): FolderRow | undefined {
  if (m.folder === TEMP_KEY) return rows.find((r) => r.key === TEMP_KEY);
  const own = rowOf(rows, m.host, m.folder);
  if (own) return own;
  const parts = /^(?:folder:([^]+)|sub:([^\n]+)\n([^]+))$/.exec(m.folder);
  if (!parts) return undefined;
  const t = parts[1] !== undefined ? { folder: parts[1] } : { folder: parts[2]!, sub: parts[3]! };
  return rowsNamed(rows, m.name ?? t.sub ?? baseName(t.folder), groupOf(t))[0];
}

// Carga

export interface Load {
  running: number;
  limit: number;
}

export function loadOf(hosts: TwbHost[], host: string): Load | undefined {
  const h = hosts.find((x) => x.id === host);
  return h?.running === undefined || h.limit === undefined ? undefined : { running: h.running, limit: h.limit };
}

/** «3/10 en curso», y si no le queda sitio (`full`, en rojo), también eso. Es un aviso: no impide lanzar. */
export function loadNote({ running, limit }: Load): { text: string; full: boolean } {
  const text = `${running}/${limit} en curso`;
  if (running < limit) return { text, full: false };
  return { text: `${text} · ${running === limit ? "al límite" : "por encima de su límite"}`, full: true };
}

const AWAY = { offline: "sin conexión", gone: "ya no está en twb", lost: "ya no tiene la carpeta" };

/** Una máquina en el desplegable, con su carga si se sabe. */
export function machineLabel(p: Place, load: Load | undefined): string {
  return `${p.hostName}${p.away ? ` (${AWAY[p.away]})` : ""}${load ? ` · ${load.running}/${load.limit} en curso` : ""}`;
}

/** La menos cargada: menor proporción de su límite, después menos tareas y después el orden de twb. Sin carga conocida
 * va detrás, y una en la que no se puede abrir la carpeta, la última. */
function leastLoaded(row: FolderRow, hosts: TwbHost[]): string {
  const rank = (p: Place): number[] => {
    const load = loadOf(hosts, p.host);
    const away = p.away ? 1 : 0;
    // Sin sitio para ninguna (límite 0) cuenta como la más llena.
    return load ? [away, 0, load.limit > 0 ? load.running / load.limit : Number.MAX_VALUE, load.running] : [away, 1, 0, 0];
  };
  const ranked = row.places.map((p) => ({ host: p.host, rank: rank(p) }));
  // La ordenación es estable: a igualdad queda el orden de twb.
  return ranked.sort((a, b) => a.rank.reduce((d, v, i) => d || v - b.rank[i]!, 0))[0]!.host;
}

// Lo elegido

/** La fila y la máquina elegidas, y si la máquina se eligió a mano. El destino es el de la fila en esa máquina. */
export interface Choice {
  row: string;
  host: string;
  byHand: boolean;
}

export const NO_CHOICE: Choice = { row: "", host: "", byHand: false };

/** Al elegir carpeta: la máquina elegida a mano se mantiene si la tiene; si no, se propone la menos cargada. */
export function chooseRow(row: FolderRow | undefined, current: Choice, hosts: TwbHost[]): Choice {
  if (!row) return NO_CHOICE;
  if (current.byHand && placeOn(row, current.host)) return { ...current, row: row.key };
  return { row: row.key, host: leastLoaded(row, hosts), byHand: false };
}

/** Con lo ya guardado, su carpeta y su máquina, como elegidas a mano. */
export function savedChoice(rows: FolderRow[], saved: SavedPlace): Choice {
  const row = rowOf(rows, saved.host, targetKey(saved.target));
  return row ? { row: row.key, host: saved.host, byHand: true } : NO_CHOICE;
}

/** Lo que se dice bajo «Carpeta»: qué máquinas faltan en la lista y por qué, o que no hay ninguna. */
export function folderNotes(hosts: TwbHost[]): string[] {
  const list = (names: string[]) => new Intl.ListFormat("es").format(names);
  const up = hosts.filter(isUp);
  if (!up.length) return ["Ninguna máquina está conectada a twb ahora mismo."];
  const notes: string[] = [];
  const off = hosts.filter((h) => !isUp(h)).map((h) => h.name);
  if (off.length) notes.push(`No se listan las carpetas de ${list(off)} porque no ${off.length === 1 ? "está conectada" : "están conectadas"}.`);
  for (const h of up) if (h.foldersError !== undefined) notes.push(`No se han podido leer las carpetas de ${h.name}${h.foldersError ? `: ${h.foldersError}` : "."}`);
  const read = up.filter((h) => h.foldersError === undefined);
  if (read.length && !mergedRows(read).length) {
    const who = read.length === up.length ? "Ninguna máquina conectada tiene" : `${list(read.map((h) => h.name))} ${read.length === 1 ? "no tiene" : "no tienen"}`;
    notes.push(`${who} carpetas: añádelas en Ajustes › Carpetas de twb.`);
  }
  return notes;
}
