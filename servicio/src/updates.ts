// Busca una versión nueva de Carta en GitHub una vez al día. Solo hace esa petición: no envía ningún dato. El ajuste y
// el aviso cerrado se guardan en updates.json, en el directorio de datos, y valen para todos los dispositivos.

import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const REPO = "SantiagoSchez/carta";
const HOUR_MS = 3600_000;
const DAY_MS = 24 * HOUR_MS;
/** Cada cuánto pregunta, durante la primera hora, si la versión en marcha aún no tiene release: sale unos minutos
 *  después de desplegarse (GitHub admite 60 peticiones por hora). */
const WAITING_MS = 2 * 60_000;

/** La versión de este código: la de package.json, que está junto a src/ y a dist/. */
export const APP_VERSION = (JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string }).version;

interface Release {
  version: string;
  url: string;
  date: string;
}

interface Saved {
  enabled: boolean;
  latest: Release | null;
  /** La release de la versión en marcha, según la última consulta. */
  current: Release | null;
  checkedAt: number;
  dismissed: string | null;
}

export interface UpdateInfo {
  enabled: boolean;
  current: string;
  /** La rama desplegada, cuando lo que corre no es una release. */
  branch: string | null;
  released: { url: string; date: string } | null;
  latest: { version: string; url: string } | null;
  /** Hay una versión más nueva que esta. */
  outdated: boolean;
  /** Se ha cerrado el aviso de esa versión. */
  dismissed: boolean;
}

/** Si la versión a («1.2.0») es más nueva que b; una parte que falta cuenta como 0. */
export function newer(a: string, b: string): boolean {
  const parts = (v: string) => v.split(".").map((n) => parseInt(n, 10) || 0);
  const [pa, pb] = [parts(a), parts(b)];
  for (let i = 0; i < 3; i++) if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) > (pb[i] ?? 0);
  return false;
}

export class UpdateChecker {
  private readonly path: string;
  private readonly version: string;
  private readonly branch: string | null;
  private readonly fetchFn: typeof fetch;
  private readonly startedAt = Date.now();
  private state: Saved = { enabled: true, latest: null, current: null, checkedAt: 0, dismissed: null };

  constructor(dataDir: string, opts: { version?: string; branch?: string; fetchFn?: typeof fetch } = {}) {
    this.path = join(dataDir, "updates.json");
    this.version = opts.version ?? APP_VERSION;
    this.branch = opts.branch?.trim() || null;
    this.fetchFn = opts.fetchFn ?? fetch;
    try {
      if (existsSync(this.path)) this.state = { ...this.state, ...(JSON.parse(readFileSync(this.path, "utf8")) as Partial<Saved>) };
    } catch {
      // Ilegible: los valores por defecto.
    }
  }

  get info(): UpdateInfo {
    const { enabled, latest, current, dismissed } = this.state;
    return {
      enabled,
      current: this.version,
      branch: this.branch,
      released: current?.version === this.version ? { url: current.url, date: current.date } : null,
      latest: latest && { version: latest.version, url: latest.url },
      outdated: enabled && !!latest && newer(latest.version, this.version),
      dismissed: !!latest && dismissed === latest.version,
    };
  }

  /** Consulta al arrancar, si toca, y después una vez al día; más a menudo mientras falte la release de esta versión. */
  start(): void {
    void this.checkIfDue();
    setInterval(() => void this.checkIfDue(), WAITING_MS).unref();
  }

  async checkIfDue(now = Date.now()): Promise<void> {
    const { enabled, checkedAt, current } = this.state;
    if (!enabled) return;
    // Una rama de prueba no espera ninguna release.
    const waiting = !this.branch && current?.version !== this.version && now - this.startedAt < HOUR_MS;
    if (now - checkedAt >= (waiting ? WAITING_MS : DAY_MS)) await this.check(now);
  }

  async setEnabled(enabled: boolean): Promise<void> {
    this.save({ enabled });
    if (enabled) await this.check();
  }

  dismiss(version: string): void {
    this.save({ dismissed: version });
  }

  /** Una release de la API de GitHub («latest» o «tags/vX.Y.Z»); null si no existe. */
  private async release(path: string): Promise<Release | null> {
    const res = await this.fetchFn(`https://api.github.com/repos/${REPO}/releases/${path}`, {
      headers: { Accept: "application/vnd.github+json", "User-Agent": "carta" },
      signal: AbortSignal.timeout(15_000),
    });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const r = (await res.json()) as { tag_name: string; html_url: string; published_at: string };
    return { version: r.tag_name.replace(/^v/, ""), url: r.html_url, date: r.published_at };
  }

  async check(now = Date.now()): Promise<void> {
    try {
      const latest = await this.release("latest");
      let current = this.state.current?.version === this.version ? this.state.current : null;
      if (!current) current = latest?.version === this.version ? latest : await this.release(`tags/v${this.version}`);
      this.save({ latest, current, checkedAt: now });
    } catch (err) {
      // Sin red también cuenta como consulta: si no, repetiría el error cada dos minutos.
      this.save({ checkedAt: now });
      console.warn(`No se ha podido consultar la última versión: ${(err as Error).message}`);
    }
  }

  private save(patch: Partial<Saved>): void {
    this.state = { ...this.state, ...patch };
    const tmp = `${this.path}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.state, null, 2));
    renameSync(tmp, this.path);
  }
}
