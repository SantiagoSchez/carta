#!/usr/bin/env node
// carta: el servidor y sus tareas de administración.

import { randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { authorizeUrl, redeem } from "./auth/microsoft.js";
import { cacheDir, dataDir, findAccount, loadSettings, trackingConfig } from "./config.js";
import { enableSessions, folderSummary, withImap } from "./imap.js";
import { InboxWatcher } from "./watch.js";
import { join } from "node:path";
import { Auth } from "./auth.js";
import { startHttp, type ServerContext } from "./http.js";
import { captureConsole } from "./logbuf.js";
import { createMcpServer, type Context } from "./mcp.js";
import { searchMessages } from "./messages.js";
import { Scheduled } from "./scheduled.js";
import { Snoozer } from "./snooze.js";
import { FileSecretStore } from "./secrets.js";
import { Prefs } from "./prefs.js";
import { Avatars } from "./avatars.js";
import { Store } from "./store.js";
import { Syncer } from "./sync.js";
import { createPixelServer, Tracking } from "./tracking.js";
import { UpdateChecker } from "./updates.js";
import { Uploads } from "./uploads.js";

const USAGE = `Uso: carta <orden>

  serve                       Servidor HTTP: MCP en /mcp (token mcp.token) y API en /api (token admin.token)
  stdio                       MCP por stdio, para usarlo en local con Claude Code
  check <cuenta>              Entra por IMAP y lista carpetas y los últimos correos
  auth url <cuenta>           Dirección para iniciar sesión en una cuenta de Microsoft
  auth redeem <cuenta> <url>  Canjea la dirección final del navegador (https://localhost/?code=...)
  secret set <clave>          Guarda un secreto leído de la entrada estándar (p. ej. gmail.password)
  mcp-token | admin-token     Genera el token del MCP o de la API, lo guarda y lo escribe una vez

Los secretos se leen antes del entorno (MAIL_MCP_TOKEN, MAIL_ADMIN_TOKEN…) que de secrets.json.

Directorio de datos: MAIL_DATA_DIR (ahora ${dataDir()}).`;

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8").trim();
}

async function main(argv: string[]) {
  const [cmd, sub, ...rest] = argv;
  const dir = dataDir();
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const secrets = new FileSecretStore(dir);

  if (cmd === "secret" && sub === "set" && rest[0]) {
    if (process.stdin.isTTY) console.error("Escribe el valor y pulsa Ctrl-D:");
    const value = await readStdin();
    if (!value) throw new Error("Valor vacío: no se guarda nada");
    secrets.set(rest[0], value);
    console.log(`Guardado «${rest[0]}».`);
    return;
  }
  if (cmd === "mcp-token" || cmd === "admin-token") {
    const token = randomBytes(32).toString("base64url");
    secrets.set(cmd === "mcp-token" ? "mcp.token" : "admin.token", token);
    console.log(token);
    return;
  }

  const settings = loadSettings(dir);
  const ctx: Context = { settings, secrets, dataDir: dir, uploads: new Uploads(cacheDir()) };

  switch (cmd) {
    case "serve": {
      captureConsole();
      // Sin tokens arranca igual (con el MCP o la API cerrados), para que un config.env a medio rellenar no tumbe
      // el despliegue: /api/version tiene que responder siempre.
      const mcpToken = secrets.get("mcp.token");
      const adminToken = secrets.get("admin.token");
      if (!mcpToken) console.warn("Sin MAIL_MCP_TOKEN: el MCP (/mcp) queda cerrado");
      if (!adminToken) console.warn("Sin MAIL_ADMIN_TOKEN: la API solo se abre con la sesión de la PWA");
      mkdirSync(cacheDir(), { recursive: true });
      const store = new Store(join(cacheDir(), "mail.db"));
      const prefs = new Prefs(dir);
      store.setPins(prefs.pins());
      store.setSnoozes(prefs.snoozes());
      const server: ServerContext = { ...ctx, store, prefs, avatars: new Avatars(join(cacheDir(), "avatars"), () => prefs.senderImages()), syncer: undefined!, scheduled: undefined!, snoozer: undefined!, auth: new Auth(dir, secrets), updates: new UpdateChecker(dir, { branch: process.env.DEPLOY_BRANCH }) };
      // La sincronización lee las cuentas de server.settings, que cambian al guardarlas desde la API.
      server.syncer = new Syncer({ store, secrets, settings: () => server.settings, prefs });
      const pixel = trackingConfig();
      if (pixel) {
        const tracking = new Tracking(dir, pixel.url, () => store.changed());
        server.tracking = tracking;
        createPixelServer(tracking)
          .on("error", (err) => console.error(`No se puede abrir el puerto del seguimiento: ${err.message}`))
          .listen(pixel.port, pixel.host, () => console.log(`Imagen de seguimiento en http://${pixel.host}:${pixel.port}, pública en ${pixel.url}`));
      }
      server.scheduled = new Scheduled(server);
      server.snoozer = new Snoozer(server);
      enableSessions();
      server.updates.start();
      server.scheduled.start();
      server.snoozer.start();
      startHttp(server, { mcpToken, adminToken, commit: process.env.DEPLOY_COMMIT ?? "dev" });
      if (process.env.MAIL_SYNC !== "off") {
        server.syncer.start();
        // Correo nuevo en la bandeja: una vuelta de esa cuenta ya. Las cuentas se revisan al guardarlas y en cada vuelta.
        const watcher = new InboxWatcher({ secrets, settings: () => server.settings, onChange: (id) => server.syncer.syncSoon(id) });
        watcher.reconcile();
        server.syncer.subscribe(() => watcher.reconcile());
      }
      // docker stop espera 10 s: se deja terminar el correo programado que esté saliendo.
      const stop = () => {
        server.snoozer.stop();
        void server.scheduled.stop(8_000).then(() => process.exit(0));
      };
      process.on("SIGTERM", stop);
      process.on("SIGINT", stop);
      return;
    }
    case "stdio": {
      await createMcpServer(ctx).connect(new StdioServerTransport());
      return;
    }
    case "check": {
      const account = findAccount(settings, sub ?? "");
      const folders = await withImap(account, secrets, async (c) => (await c.list()).map(folderSummary));
      console.log(`Carpetas de «${account.id}»:`);
      for (const f of folders) console.log(`  ${f.path}${f.specialUse ? `  ${f.specialUse}` : ""}`);
      const last = await searchMessages(account, secrets, { limit: 5 });
      console.log("Últimos correos de la bandeja de entrada:");
      for (const m of last) console.log(`  ${m.date?.slice(0, 16) ?? "?"}  ${m.unread ? "●" : " "} ${m.from.slice(0, 40)} — ${m.subject}`);
      return;
    }
    case "auth": {
      const account = findAccount(settings, rest[0] ?? "");
      if (sub === "url") {
        console.log(authorizeUrl(account, dir));
        console.error(
          "\nÁbrela en el navegador e inicia sesión. Acabará en https://localhost/?code=… (no carga): copia esa dirección y\n" +
            `  carta auth redeem ${account.id} '<dirección>'`,
        );
        return;
      }
      if (sub === "redeem" && rest[1]) {
        const user = await redeem(account, rest[1], dir, secrets);
        console.log(`Sesión iniciada en «${account.id}» como ${user}. Refresh token guardado.`);
        return;
      }
      break;
    }
  }
  console.error(USAGE);
  process.exitCode = 2;
}

main(process.argv.slice(2)).catch((err: Error) => {
  console.error(`Error: ${err.message}`);
  process.exit(1);
});
