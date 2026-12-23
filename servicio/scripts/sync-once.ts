// Una vuelta de sincronización de la copia local con la configuración de desarrollo, con tiempos y recuento.
//   npx tsx scripts/sync-once.ts        (dos veces: la segunda mide una vuelta incremental)

import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { cacheDir, dataDir, loadSettings } from "../src/config.js";
import { FileSecretStore } from "../src/secrets.js";
import { Store } from "../src/store.js";
import { Syncer } from "../src/sync.js";

const dir = dataDir();
mkdirSync(cacheDir(), { recursive: true });
const store = new Store(join(cacheDir(), "mail.db"));
const settings = loadSettings(dir);
const syncer = new Syncer({ store, secrets: new FileSecretStore(dir), settings: () => settings });
const t0 = Date.now();
const tick = setInterval(() => {
  for (const [id, s] of Object.entries(syncer.statuses())) console.log(`  … ${id}: ${s.folder ?? "-"} ${s.done}/${s.pending}`);
}, 15_000);
await syncer.syncAll();
clearInterval(tick);
console.log(`Vuelta completa en ${((Date.now() - t0) / 1000).toFixed(1)} s`);
console.log("Estado:", JSON.stringify(syncer.statuses()));
console.log("Correos por cuenta:", JSON.stringify(store.stats()));
console.log("Carpetas:", store.folders().map((f) => `${f.path}${f.specialUse ? ` ${f.specialUse}` : ""}`).join(" | "));
console.log("Sin leer:", JSON.stringify(store.unreadCounts()));
for (const m of store.list({ view: "inbox", limit: 3 })) console.log(`  [inbox] ${m.date.slice(0, 16)} ${m.from?.name || m.from?.address} — ${m.subject} | ${m.snippet.slice(0, 60)}`);
for (const m of store.list({ q: "equipo proyecto", limit: 3 })) console.log(`  [busca «equipo proyecto»] ${m.date.slice(0, 10)} ${m.subject}`);
for (const m of store.list({ view: "drafts", limit: 3 })) console.log(`  [drafts] ${m.date.slice(0, 16)} ${m.subject}`);
store.close();
