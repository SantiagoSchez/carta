<p align="center">
  <img src="servicio/web/public/icon.svg" alt="" width="96">
</p>

<h1 align="center">Carta</h1>

<p align="center">
  <i>Correo Autoalojado con Respuestas y Tareas por Agentes</i>
</p>

<p align="center">
  <b>Todas tus cuentas en una bandeja, y Claude con permiso para leer y preparar borradores, nunca para enviar.</b><br>
  Un cliente de correo autoalojado: una PWA para leer, escribir y enviar desde el ordenador o el móvil, y un servidor MCP para que Claude Code trabaje con los mismos buzones. Tu servidor no se publica en internet: basta con la tailnet o la LAN.
</p>

<p align="center">
  <img src="https://img.shields.io/badge/app-PWA%20instalable-0f6cbd" alt="PWA instalable">
  <img src="https://img.shields.io/badge/Claude-servidor%20MCP-8a5cc7" alt="Servidor MCP para Claude">
  <img src="https://img.shields.io/badge/cuentas-IMAP%20%C2%B7%20Gmail%20%C2%B7%20Microsoft%20365-d13438" alt="IMAP, Gmail y Microsoft 365">
  <img src="https://img.shields.io/badge/autoalojado-solo%20tailnet%20y%20LAN-e0a100" alt="Autoalojado, solo en la tailnet y la LAN">
</p>

<p align="center">
  <a href="#qué-hace">Qué hace</a> ·
  <a href="#claude-y-el-correo">Claude y el correo</a> ·
  <a href="#cómo-funciona">Cómo funciona</a> ·
  <a href="#instalación">Instalación</a> ·
  <a href="#cuentas">Cuentas</a> ·
  <a href="#desarrollo">Desarrollo</a> ·
  <a href="#seguridad">Seguridad</a> ·
  <a href="#licencia">Licencia</a>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/capturas/escritorio-oscuro.png">
    <img src="docs/capturas/escritorio-claro.png" alt="En el escritorio: la barra lateral con todas las cuentas, la lista de conversaciones agrupadas por fecha y un hilo abierto con sus adjuntos y los botones de twb" width="100%">
  </picture>
</p>

<table>
  <tr>
    <td width="300" align="center">
      <img src="docs/capturas/movil.png" alt="En el móvil: la bandeja de entrada unificada, con una conversación fijada, los correos sin leer resaltados y el botón de escribir" width="280">
    </td>
    <td>
      <h3>Y en el móvil, la misma bandeja</h3>
      <p>👆 <b>Gestos</b>: deslizas una conversación a cada lado para archivar, eliminar, posponer, fijar, marcar o dar por leída. Eliges cuál en Ajustes.</p>
      <p>🎨 <b>Un color por cuenta</b>: el aro del remitente dice a qué buzón ha llegado.</p>
      <p>📌 <b>Lo importante, arriba</b>: las conversaciones fijadas no se mueven de su sitio.</p>
      <p>⚡ <b>Un toque y a twb</b> (opcional): «Resúmemelo» lanza a Claude Code con ese correo.</p>
      <p>🔕 <b>Sin notificaciones</b>, a propósito: el correo se mira cuando se quiere mirar.</p>
    </td>
  </tr>
</table>

<p align="center"><sub>Las personas, las direcciones y los correos de las capturas son inventados.</sub></p>

## Qué hace

### 📥 Leer

- **Bandeja unificada** de todas las cuentas, y cada cuenta con sus carpetas y etiquetas.
- **Conversaciones** agrupadas por fecha, que se despliegan en la propia lista, con tus respuestas dentro del hilo.
- **Reacciones** de Gmail y de Outlook que llegan por correo, como emojis bajo el mensaje al que responden.
- **Búsqueda instantánea** sobre la copia local, con `de:`, `para:`, `asunto:` y `tiene:adjuntos`.
- **Al momento**: el servidor vigila cada bandeja de entrada y la lista se refresca sola, sin recargar.
- **La cara de quien te escribe** (opcional): su foto de Gravatar o el logotipo de su dominio en lugar de las iniciales. Desactivado de fábrica, porque [consulta a terceros](#seguridad).
- **Imágenes de fuera bloqueadas** hasta que las pides: una vez, siempre para ese remitente o para todo su dominio. Si lo prefieres, en Ajustes › Privacidad se muestran siempre las de todos los correos, menos los de Correo no deseado.
- **Carpetas**: mueve conversaciones entre ellas, crea las que te falten, borra las que te sobren y mira de un vistazo cuántos correos hay sin leer, o en total, en cada una.
- **Todo el historial a mano**: Carta guarda los últimos 90 días y, al final de cada lista, trae más antiguos del servidor cuando se los pides.
- **Posponer**: una conversación sale de la bandeja y vuelve arriba y sin leer a la hora que elijas, o antes si te responden. Al leerla, va a su sitio por su fecha.
- **Correo no deseado** con memoria: al marcar un correo, los siguientes de ese remitente van a su sitio.
- **Varias a la vez**: seleccionas las conversaciones que quieras y las eliminas, archivas, mueves o das por leídas de una vez.
- **Deshacer** al archivar, eliminar, mover o marcar como no deseado. También se puede imprimir, y ver o descargar el `.eml`.

### ✍️ Escribir

- **Responder, reenviar y retomar borradores**, con la cita al estilo de Outlook y hasta 25 MB de adjuntos.
- **Imágenes en el texto**: pégalas, arrástralas o insértalas, y cambia su tamaño y su alineación.
- **Firma HTML por cuenta**, una para correos nuevos y otra para respuestas, con sus imágenes incrustadas.
- **Borradores en el servidor**: se guardan solos mientras escribes y aparecen también en Outlook.
- **Unos segundos para arrepentirte**: el envío espera 10 segundos (configurable) y se puede deshacer.
- **Programar el envío** para otro día y hora: lo manda el servidor, aunque tengas la app cerrada.
- **Saber si lo abren** (opcional): [seguimiento de aperturas](#seguimiento-de-aperturas-opcional) por correo, desactivado de fábrica, y un panel con lo que envías, lo que te responden y cuándo te leen.
- **Autocompletar direcciones** con la gente con la que ya te escribes.
- **OpenPGP opcional**: firmar, cifrar, verificar y descifrar, con búsqueda de claves por WKD y keys.openpgp.org.

### 🎛️ A tu gusto

Tema claro, oscuro (también dentro de los correos) o el del sistema, cuatro paletas, y gestos y atajos de teclado distintos en cada dispositivo. De fábrica, los atajos son los de Gmail: `c` escribe, `j` y `k` recorren la lista, `r` responde, `x` selecciona, `e` archiva y `#` elimina. Las cuentas, las firmas y todo lo demás se configuran desde los ajustes de la app.

## Claude y el correo

> [!IMPORTANT]
> **Claude nunca envía.** El servidor MCP no tiene herramienta de envío, y su token no abre la API de la app. Claude deja un borrador; enviarlo es un botón que pulsas tú.

### Desde Claude Code

El servidor MCP va por HTTP en `/mcp`, con su propio token:

```bash
claude mcp add --scope user --transport http carta \
  https://carta.example.com/mcp \
  --header "Authorization: Bearer <MAIL_MCP_TOKEN>"
```

Después basta con pedírselo: «¿qué tengo sin leer de hoy?», «resúmeme este hilo», «prepárale una respuesta a Marta».

| Herramienta | Para qué |
| --- | --- |
| `list_accounts` | Las cuentas disponibles |
| `list_folders` | Las carpetas de una cuenta |
| `search_messages` | Buscar en una cuenta o en todas |
| `get_message` | Leer un correo, sin marcarlo como leído |
| `get_thread` | Los correos de su hilo |
| `get_attachment` | Bajar un adjunto |
| `prepare_attachment_upload` | Subir un fichero para adjuntarlo, sin que su contenido pase por el modelo |
| `save_draft` | Guardar un borrador con la firma de la cuenta, en su hilo si es una respuesta. El texto admite formato en Markdown: negritas, colores, listas, enlaces, títulos, citas, código y tablas |

El MCP consulta los buzones en directo, así que llega a todo el historial y no solo a los últimos 90 días.
### Desde un correo, con twb

**«Abrir en twb»** lanza una sesión de Claude Code, Antigravity o GitHub Copilot CLI en [twb](https://github.com/SantiagoSchez/tmux-web-bridge) con el correo que estás leyendo: eliges carpeta, máquina (se propone la menos cargada de las que la tienen), prompt y si va a la cola o empieza ya.

Los **botones de twb** hacen lo mismo con un solo toque. Se crean en Ajustes › twb, cada uno con su nombre, su prompt y su destino. Para conectarlo, sigue [estos pasos](#5-conecta-twb-opcional).

## Cómo funciona

```mermaid
flowchart LR
  P["📱 PWA<br/>móvil y ordenador"] -- "HTTPS + SSE<br/>sesión propia" --> S["Servicio<br/>Node · TypeScript<br/>:8080"]
  C["🤖 Claude Code"] -- "MCP por HTTP<br/>token propio" --> S
  S <--> D[("Copia en el servidor<br/>SQLite · 90 días")]
  S -- "IMAP: leer, borradores" --> M["Gmail · Exchange<br/>Microsoft 365"]
  S -- "SMTP: enviar,<br/>solo desde la PWA" --> M
  S -- "tareas" --> T["twb"]
```

- **La PWA lee de una copia que está en tu servidor**, con los últimos 90 días y los antiguos que cargues. Los adjuntos se piden al servidor de correo al abrirlos.
- **La copia se actualiza** cada 5 minutos, y al momento cuando IMAP IDLE avisa de un cambio en la bandeja de entrada.
- **El servidor de correo manda**: leer, mover o borrar se aplica allí, así que Outlook y el móvil ven lo mismo. La copia se puede borrar y se vuelve a bajar sola; los de más de 90 días, cuando los pidas otra vez.

| Carpeta | Contenido |
| --- | --- |
| [`servicio/src/`](servicio/src) | El servicio: API, MCP, sincronización, envío, firmas y PGP |
| [`servicio/web/`](servicio/web) | La PWA (React y Vite) |
| [`servicio/test/`](servicio/test) | Tests (Vitest) |
| [`servicio/scripts/`](servicio/scripts) | Prueba de humo del MCP, sincronización a mano e iconos |
| [`scripts/`](scripts) | Publicar una versión y desplegar una rama para probarla |

<details>
<summary>Decisiones de diseño, y por qué</summary>

- **Copia local para la PWA, buzón en directo para Claude.** A la lista y a la búsqueda les hace falta ser instantáneas; a Claude, llegar a todo el historial.
- **En Gmail se sincroniza «Todos» con sus etiquetas**, no cada carpeta: cada etiqueta es una carpeta IMAP y los correos saldrían repetidos.
- **Las carpetas especiales se buscan por su atributo `SPECIAL-USE`** y no por su nombre, que cambia en cada servidor. Si el servidor marca mal la de archivo, se elige a mano en los ajustes de la cuenta.
- **La copia en Enviados se aprende por cuenta.** Gmail la guarda solo; en las demás se mira tras el primer envío y, si no está, la deja el servicio.
- **El editor y los correos van en iframes sin scripts**, para que los estilos de un correo no toquen la app.
- **Posponer solo cambia lo que enseña Carta.** En el servidor de correo la conversación no se mueve: Outlook, Gmail y Claude la siguen viendo en la bandeja, y nada se pierde si Carta está parada. Lo único que se cambia allí es que, al volver, queda sin leer.
- **Un correo programado no se envía dos veces.** Sale de Borradores y se guarda en el servidor hasta su hora. Si no hay conexión, se reintenta durante un día; si se corta cuando ya podía haber salido, no se repite y se avisa en «Programados».
- **Los borradores se escriben en Aptos 12 pt**, la fuente de Outlook: sin ella, Outlook los enseña en Times New Roman. Se cambia en cada cuenta.
- **Sin calendario**: sigue en Outlook.

</details>

## Instalación

Hace falta un servidor con Docker, un dominio y un proxy con HTTPS. Sin HTTPS no se puede iniciar sesión ni instalar la app en el móvil.

> [!WARNING]
> Este servicio guarda las llaves de tus buzones. Publícalo solo en tu red o en una VPN como Tailscale, no en internet.

### 1. Arranca el servicio

```bash
git clone https://github.com/SantiagoSchez/carta.git
cd carta/servicio
cp .env.example .env
```

Rellena `.env` con tu dirección (`MAIL_PUBLIC_URL`) y dos tokens distintos, cada uno de `openssl rand -hex 32`. Después:

```bash
docker compose up -d --build
curl http://127.0.0.1:8080/health   # {"ok":true}
```

### 2. Pon el proxy delante

El servicio solo escucha en `127.0.0.1:8080`. Con [Caddy](https://caddyserver.com) en la misma máquina bastan estas líneas:

```caddyfile
carta.example.com {
    reverse_proxy 127.0.0.1:8080
}
```

Si el dominio no se ve desde internet, Caddy necesita validar el certificado [por DNS](https://caddyserver.com/docs/automatic-https#dns-challenge).

<details>
<summary>Con nginx</summary>

```nginx
server {
    listen 443 ssl;
    server_name carta.example.com;
    ssl_certificate     /ruta/fullchain.pem;
    ssl_certificate_key /ruta/privkey.pem;

    client_max_body_size 30m;        # adjuntos

    location / {
        proxy_pass http://127.0.0.1:8080;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header Connection "";
        proxy_read_timeout 1h;       # avisos en directo y MCP
    }
}
```

</details>

### 3. Fija la contraseña

Con el token de administración y 12 caracteres como mínimo. Después se cambia en Ajustes › Acceso.

```bash
curl -X PUT http://127.0.0.1:8080/api/auth/password \
  -H "Authorization: Bearer <MAIL_ADMIN_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{"password": "<contraseña>"}'
```

### 4. Entra y conecta tus cuentas

Abre tu dirección, inicia sesión y añade las [cuentas](#cuentas) en Ajustes. La primera sincronización baja los últimos 90 días y puede tardar unos minutos. En el móvil, «Añadir a pantalla de inicio» la instala como app.

Para que Claude use el correo, [conecta el MCP](#desde-claude-code).

### 5. Conecta twb (opcional)

Solo si usas [twb](https://github.com/SantiagoSchez/tmux-web-bridge) 1.58 o posterior, que trae el diálogo con el que se lanzan las tareas. Sin él, «Abrir en twb» no sale y lo demás funciona igual.

1. Pon la dirección de tu twb en `MAIL_TWB_URL`, en `.env`, y ejecuta `docker compose up -d`. El servidor del correo tiene que poder llegar a ella.
2. En twb, crea un token de **lectura y escritura** en Ajustes › Tokens de acceso. Se enseña una sola vez.
3. En el correo, pégalo en Ajustes › twb. Se comprueba al guardarlo.
4. Si en el navegador entras en twb con otra dirección que la de `MAIL_TWB_URL`, escríbela en Ajustes › twb: Carta enseña el diálogo de tu twb, y el navegador tiene que poder abrirlo. Si Carta va por `https`, twb también.
5. [Añade el MCP](#desde-claude-code) en cada máquina de twb donde vayas a lanzar tareas: twb solo recibe la dirección del correo, y el agente lo lee con el MCP.
6. Si quieres, crea tus botones en Ajustes › twb.

### Seguimiento de aperturas (opcional)

Los correos que envíes con seguimiento llevan al final una imagen invisible. Al abrirlos, el programa del destinatario la pide a tu servidor, y Carta apunta la hora. Sin configurarlo, no aparece ni la opción ni el panel.

#### Configurarlo

Hace falta una dirección que se vea desde internet, pero **no hay que publicar la app**: la imagen sale por un puerto aparte, el 8081, que solo sabe responder esa imagen. Publica ese puerto y nunca el 8080. Corre dentro del mismo servicio que la app, así que mantén Carta al día.

1. Elige un nombre para la imagen, como `px.example.com`. Los destinatarios pueden verlo en el código del correo.
2. Ponlo en `.env`, con `https`, y ejecuta `docker compose up -d`:

   ```bash
   MAIL_TRACKING_URL=https://px.example.com
   ```

3. Haz que esa dirección llegue a `127.0.0.1:8081` de una de las formas de abajo.
4. Recarga Carta y pulsa «Probar» en Ajustes › Seguimiento.
5. Envía un correo con «Saber si lo abren» (en «Más», en el editor) a una cuenta tuya de otro servicio, espera más de 10 segundos y ábrelo allí: tiene que salir como «Abierto» en el panel.

<details>
<summary>Con un túnel de Cloudflare, sin abrir puertos</summary>

En el panel de Cloudflare, en tu túnel, añade un nombre público (`px.example.com`) con el servicio `http://127.0.0.1:8081`. Si lo configuras con un fichero, es una regla más, antes de la última:

```yaml
ingress:
  - hostname: px.example.com
    service: http://127.0.0.1:8081
  - service: http_status:404
```

Si `cloudflared` corre en otra máquina, pon en `MAIL_TRACKING_BIND` la dirección de tu servidor en la que tiene que escuchar, y deja que solo esa máquina llegue al puerto.

Quien pide la imagen es el programa del destinatario, desde cualquier país. Revisa en Cloudflare, solo para ese nombre:

- **Access** y los desafíos para bots: no se los pongas delante.
- **Reglas del WAF por país**: exceptúalo. Gmail, por ejemplo, pide las imágenes desde los servidores de Google, no desde donde está el destinatario.
- **Hotlink Protection** (en Scrape Shield), si la tienes activada: bloquea las imágenes que se piden desde otra web, como hacen algunos correos web. Se quita para un solo nombre con una regla de configuración, o con una del WAF que se salte esa protección.

</details>

<details>
<summary>Con Tailscale Funnel, sin dominio propio ni abrir puertos</summary>

```bash
tailscale funnel --bg --https=8443 http://127.0.0.1:8081
```

La dirección es la de esa máquina en tu tailnet, con el puerto: `MAIL_TRACKING_URL=https://maquina.tu-tailnet.ts.net:8443`. Ese nombre lo podrán ver los destinatarios.

</details>

<details>
<summary>Con Caddy o nginx, si tu servidor ya se ve desde internet</summary>

```caddyfile
px.example.com {
    reverse_proxy 127.0.0.1:8081
}
```

En nginx:

```nginx
limit_req_zone $server_name zone=carta_img:1m rate=30r/s;   # dentro de http {}

server {
    listen 443 ssl;
    server_name px.example.com;
    ssl_certificate     /ruta/fullchain.pem;
    ssl_certificate_key /ruta/privkey.pem;

    access_log off;                      # si no, guardaría la IP de quien abre
    limit_req zone=carta_img burst=60 nodelay;

    location ~ "^/[A-Za-z0-9_-]{22}\.gif$" {
        limit_except GET { deny all; }
        proxy_pass http://127.0.0.1:8081;
    }
    location / { return 404; }
}
```

Si nginx está detrás de un túnel de Cloudflare, sirve igual: el servicio del túnel es la dirección de nginx, con el nombre público en «Origin Server Name».

Si el mismo proxy sirve también la app o algo privado, pon un `default_server` que rechace los nombres desconocidos: sin él, una petición con otro nombre puede acabar en un sitio que no querías publicar.

</details>

#### Usarlo

- **En un correo**: activa «Saber si lo abren» en «Más», en el editor, antes de enviarlo o programarlo. Viene desactivado; para que esté activado en todos los nuevos, márcalo en Ajustes › Seguimiento. Los correos cifrados con PGP no lo llevan.
- **En el panel**: «Seguimiento», en la barra lateral, enseña cuántos correos envías, cuántos se responden y se abren, cuánto tardan y a qué horas. Se filtra por periodo y por cuenta. Al tocar un correo se ve cada apertura.

| Estado | Qué significa |
| --- | --- |
| Abierto | Un programa ha cargado la imagen, casi siempre porque alguien ha abierto el correo |
| Sin confirmar | Solo la ha cargado un programa por su cuenta, como Apple Mail o un antivirus, o en los 10 segundos siguientes al envío |
| Sin abrir | Nadie ha cargado la imagen: no lo han abierto, o su programa no carga imágenes |

#### Lo que conviene saber

- **Es orientativo.** Con varios destinatarios no se sabe cuál lo abrió, y quien tenga el correo puede volver a cargar la imagen.
- **Tus propias aperturas.** Ver tus enviados en Carta no cuenta. Abrir en otro programa la copia de Enviados de una cuenta de Gmail, o la de un correo firmado con PGP, sí.
- **Qué se guarda.** El asunto, los destinatarios, la hora de cada apertura y el tipo de programa, nunca la IP. Se queda en tu servidor y no caduca.
- **El destinatario no recibe ningún aviso.** Según dónde esté y para qué lo uses, puede que tengas que informarle o pedirle permiso.

#### Si no funciona

| Qué pasa | Qué mirar |
| --- | --- |
| No aparecen «Saber si lo abren» ni «Seguimiento» | Que `MAIL_TRACKING_URL` esté en `.env` y empiece por `https://`, haber recreado el contenedor y recargado la app |
| «Probar» no llega a la imagen | El DNS, el certificado y que el proxy o el túnel apunte al 8081 |
| «Probar» funciona, pero los correos salen siempre «Sin abrir» | Bloqueos por país, contra bots o de *hotlinking* delante de la imagen |

### Actualizar y hacer copias

Cada versión se publica como [release](https://github.com/SantiagoSchez/carta/releases). Una vez al día, el servidor consulta la última en GitHub (solo hace esa petición, no envía ningún dato) y, si es más nueva que la suya, la app lo avisa con una franja arriba. Al cerrarla, no vuelve hasta la siguiente versión. Se desactiva en Ajustes › Acerca de.

Para actualizar, en `carta/servicio`:

```bash
git fetch --tags && git checkout vX.Y.Z
docker compose up -d --build
```

Para la copia de seguridad bastan tu `.env` y el volumen `carta_data`: cuentas, firmas, claves PGP, preferencias, secretos, el seguimiento y los correos programados que aún no han salido. La copia contiene contraseñas, así que guárdala cifrada. El otro volumen, `carta_cache`, se vuelve a bajar solo.

<details>
<summary>Si tu servidor filtra las salidas a internet</summary>

Tiene que poder llegar a:

| Destino | Para qué |
| --- | --- |
| Los servidores IMAP y SMTP de tus cuentas | Leer y enviar |
| `login.microsoftonline.com` | Las cuentas de Microsoft 365 |
| La dirección de `MAIL_TWB_URL` | twb, si lo usas |
| `api.github.com` | El aviso de versiones nuevas |
| `gravatar.com` e `icons.duckduckgo.com` | Las imágenes de los remitentes, si las activas |
| `keys.openpgp.org` y el dominio de cada persona (también `openpgpkey.` delante) | Buscar claves PGP |

</details>

<details>
<summary>Variables de entorno</summary>

Con Docker se ponen en `.env`. Las carpetas y el puerto interno ya los fija la imagen.

| Variable | Para qué | Por defecto |
| --- | --- | --- |
| `MAIL_PUBLIC_URL` | Dirección pública, para los enlaces que se dan a Claude y a twb | `http://127.0.0.1:8080` |
| `MAIL_MCP_TOKEN` | Token del MCP; sin él, `/mcp` queda cerrado | — |
| `MAIL_ADMIN_TOKEN` | Token de la API de administración | — |
| `MAIL_PORT` | Puerto en tu servidor (solo con Docker) | `8080` |
| `MAIL_BIND` | Dirección de tu servidor en la que escucha (solo con Docker) | `127.0.0.1` |
| `MAIL_DATA_VOLUME`, `MAIL_CACHE_VOLUME` | Carpetas del servidor en lugar de los volúmenes; su dueño tiene que ser el uid 1000 (solo con Docker) | `data`, `cache` |
| `MAIL_TRACKING_URL` | Dirección pública de la imagen de seguimiento; sin ella, no hay seguimiento | Ninguna |
| `MAIL_TRACKING_PORT`, `MAIL_TRACKING_BIND` | Puerto y dirección de tu servidor para esa imagen (sin Docker, la dirección es `MAIL_TRACKING_HOST`) | `8081`, `127.0.0.1` |
| `MAIL_TWB_URL` | Dirección de tu twb, si lo usas | Ninguna |
| `MAIL_DATA_DIR` | Lo que no se puede reconstruir | `~/.local/share/carta` |
| `MAIL_CACHE_DIR` | Lo que se puede volver a bajar | `cache/`, dentro del anterior |
| `MAIL_HTTP_HOST`, `MAIL_HTTP_PORT` | Dónde escucha | `127.0.0.1`, `8080` |

</details>

## Cuentas

Se conectan en **Ajustes › Cuentas**, con una prueba de conexión.

| Tipo | Cómo entra |
| --- | --- |
| **Gmail** | Contraseña de aplicación (necesita la verificación en dos pasos) |
| **IMAP y SMTP**, como el Exchange de OVH | Usuario y contraseña |
| **Microsoft 365**, como el de una universidad o una empresa | OAuth, con «Iniciar sesión en Microsoft» |

<details>
<summary>Conectar una cuenta de Microsoft 365</summary>

1. Inicia sesión en la pestaña que se abre. Acaba en `https://localhost/?code=…`, una página que no carga: es lo esperado.
2. Copia esa dirección y pégala en la app, que la canjea por la sesión.

Si la organización obliga a volver a iniciar sesión, se repite lo mismo.

Se usa el ID de cliente público de Thunderbird en lugar de registrar una app propia en Entra. Por eso la dirección de vuelta es `https://localhost`, y por eso no hay acceso al directorio de la organización: las direcciones se autocompletan solo con la copia local. El código de dispositivo no se usa, porque algunas organizaciones lo bloquean con su acceso condicional.

</details>

## Desarrollo

Hace falta Node 22 o posterior.

```bash
cd servicio
npm ci
npm run dev -- admin-token                # genera el token para fijar la contraseña
MAIL_HTTP_PORT=8787 npm run dev -- serve  # el servicio
npm run dev:web                           # en otra terminal, la PWA en http://localhost:5173
```

La contraseña se fija [como en la instalación](#3-fija-la-contraseña), con ese token y el puerto 8787. Con `MAIL_SYNC=off`, el servicio arranca sin sincronizar los buzones.

| Orden | Qué hace |
| --- | --- |
| `npm test` | Los tests |
| `npm run typecheck` | Comprueba los tipos del servicio y de la PWA |
| `npm run build` | Compila los dos |
| `npm run dev -- check <cuenta>` | Entra por IMAP y lista carpetas y últimos correos |
| `npm run dev` | Sin más, enseña el resto de órdenes |

Las rutas de la API están documentadas en las cabeceras de [`http.ts`](servicio/src/http.ts) y [`pwa.ts`](servicio/src/pwa.ts), y el formato de las cuentas, en [`accounts.example.json`](servicio/accounts.example.json).

### Versiones y despliegue

La versión está en [`servicio/package.json`](servicio/package.json) y los cambios, en [`CHANGELOG.md`](CHANGELOG.md).

| Orden | Qué hace |
| --- | --- |
| `scripts/release.sh X.Y.Z` | Cierra la sección «Sin publicar» del changelog, sube el commit y el tag `vX.Y.Z` y despliega esa versión. El tag publica la release en GitHub |
| `scripts/deploy.sh [rama o tag]` | Despliega una rama ya subida, para probarla sin publicar una versión, o vuelve a un tag |

Las dos mueven la rama `deploy`, que es la que puede seguir un servidor que se despliegue solo: reconstruye con `DEPLOY_COMMIT` y, si ese commit no es el de un tag, `DEPLOY_BRANCH`, y comprueba `/api/version`. La app enseña la rama al pie de la barra lateral. Un push a `main` no despliega nada.

## Seguridad

- **Pensado para no exponerse a internet**: se llega por la tailnet o la LAN. Fuera de casa, el móvil necesita Tailscale. Lo único que se puede publicar, si activas el seguimiento, es el puerto de su imagen.
- **Login propio** aun así: sesiones de 90 días con cookie `HttpOnly`, `Secure` y `SameSite=Strict`, y bloqueo de 15 minutos tras 5 intentos fallidos. Cambiar la contraseña cierra todas las sesiones.
- **Tokens separados**: el del MCP no abre la API ni el envío, y el de administración no abre el MCP. Los adjuntos que Claude baja o sube van por direcciones aleatorias que no piden token y caducan en una hora.
- **Los secretos** de las cuentas viven en `secrets.json`, con permisos `0600`, y no vuelven al navegador. Ninguno va en el repositorio.
- **El HTML de los correos** se muestra aislado y sin scripts.
- **El correo se guarda en el servidor, no en el dispositivo**: la PWA se lo pide cada vez y, sin conexión, se abre pero no enseña correos. Solo los adjuntos y las imágenes que abres pueden quedarse hasta un día en la caché del navegador.
- **Las imágenes de los remitentes**, si las activas en Ajustes › Privacidad, las pide el servidor, no el navegador, y las guarda en su caché. A DuckDuckGo le llegan los dominios de las personas con las que te escribes, sin el subdominio y sin los de correo personal; a Gravatar, el SHA-256 de cada dirección, con el que puede reconocer las que ya conoce. Los remitentes no se enteran.
- **Lo que lee Claude sale de tu red**: va al proveedor del modelo. Si no quieres usarlo, no conectes el MCP ni twb.

## Licencia

[Apache 2.0](LICENSE) © 2026 Santiago Sánchez Sobrino. Puedes usar Carta, modificarla y distribuirla, también con fines comerciales. Si la distribuyes, con cambios o sin ellos, conserva la licencia y los avisos de [`NOTICE`](NOTICE), que nombran al autor y enlazan este repositorio, e indica qué ficheros has cambiado.
