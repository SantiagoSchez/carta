# Cambios

De la versión más reciente a la más antigua. Las versiones siguen [SemVer](https://semver.org/lang/es/). Lo nuevo se apunta en «Sin publicar», y `scripts/release.sh` le pone número y fecha.

## Sin publicar

### Añadido

- Mostrar siempre las imágenes de todos los correos, sin pedirlas una a una, salvo en Correo no deseado. Está desactivado: se activa en Ajustes › Privacidad. Con ello, cualquier remitente puede saber si has abierto su correo.

### Corregido

- En algunos correos con tablas, como los recibos, los importes salían en vertical, con una cifra por línea. Ahora se leen seguidos, también al imprimir y en el correo citado al responder.

## 1.5.0 - 2026-12-31

### Añadido

- Los borradores que prepara Claude pueden llevar formato: negritas, cursivas, colores, listas, enlaces, títulos, citas, código y tablas. Se ve igual en Carta y en Outlook, y se puede seguir editando. Lo escribe en Markdown, y un texto sin formato sale como antes.

## 1.4.0 - 2026-12-31

### Añadido

- Seleccionar varias conversaciones y eliminarlas, archivarlas, moverlas, darlas por leídas o no leídas, o marcarlas, todas a la vez, y deshacerlo si se han movido. En el móvil se empieza pulsando el avatar o dejando el dedo sobre una; con ratón, con la casilla que sale sobre el avatar, y con Mayús se elige un tramo. Con el teclado, la tecla X, que se cambia en Ajustes › Atajos. «Atrás» o Escape dejan de seleccionar.
- La foto de Gravatar de cada remitente o, si no tiene, el logotipo de su dominio, en lugar de las iniciales. Está desactivado: se activa en Ajustes › Privacidad, que explica qué se envía a Gravatar y a DuckDuckGo. Las pide el servidor, así que los remitentes no se enteran. Si tu servidor filtra las salidas a internet, permite `gravatar.com` e `icons.duckduckgo.com`.

### Corregido

- Si el servidor de correo rechazaba una búsqueda al sincronizar, Carta daba la carpeta por vacía y quitaba sus correos de la lista y del número de la barra lateral, sin avisar. Ahora los conserva y lo dice como error de la cuenta.

## 1.3.1 - 2026-12-30

### Cambiado

- Las ayudas de «Abrir en twb» llaman al MCP por su nombre, «el MCP de Carta», en lugar de «el MCP del correo».
- Con un diálogo abierto, como el de los botones de twb, mover o posponer, «atrás» en el móvil lo cierra y te deja donde estabas, en lugar de cerrar también el correo. En el de twb, si hay una lista desplegada, cierra primero la lista.

## 1.3.0 - 2026-12-30

### Añadido

- Licencia Apache 2.0: se puede usar, modificar y distribuir Carta si se conservan los avisos de `NOTICE`, con el autor y el enlace al repositorio.

### Cambiado

- «Abrir en twb» usa el diálogo del propio twb, con sus listas, sus mascotas y sus colores, claro u oscuro como Carta. Pide primero la carpeta, entre las de todas las máquinas conectadas, y después la máquina, entre las que la tienen: propone la menos cargada, y junto a cada una se ven sus tareas en curso y su límite. De cada cuenta se recuerda la carpeta, ya no la máquina. El destino de los botones de twb se elige con el mismo diálogo, y los que ya tienes no cambian. Hace falta twb 1.58 o posterior, y que el navegador pueda abrirlo: si entras en él con otra dirección que la del servidor del correo, escríbela en Ajustes › twb.
- Los gestos de la lista se ven: al eliminar o archivar, la conversación sale y se cierra el hueco; al fijarla, viaja hasta su sitio; al marcarla o dejarla sin leer, la marca aparece cuando la fila vuelve. Con los botones y al deshacer, las demás también se recolocan poco a poco. Si el sistema pide menos movimiento, no hay animaciones.

### Corregido

- Las imágenes incrustadas en un correo, como las de las firmas, salen todas a la vez y antes, en lugar de una detrás de otra.
- Al eliminar, archivar, mover o posponer una conversación, deslizándola o con los botones, ya no vuelve a salir en la lista unos segundos mientras el servidor de correo termina. Se notaba sobre todo en el móvil, al deslizar varias seguidas. Tampoco vuelve un borrador que se está enviando.
- Al marcar una conversación o darla por leída o no leída, ya no vuelve un momento a como estaba. Al fijarla, sube a su sitio al instante.
- Después de deslizar una conversación, se abre al primer toque. Antes, el primero no hacía nada.

## 1.2.0 - 2026-12-26

### Añadido

- Posponer una conversación: sale de la bandeja de entrada y vuelve arriba y sin leer el día y a la hora que elijas, o antes si te responden. Al leerla, va a su sitio por su fecha. Desde la lista, el lector, la tecla B o deslizando (se elige en Ajustes). En «Pospuestos», en la barra lateral, se ven las que faltan por volver, y se puede cambiar su hora o devolverlas ya. Solo es cosa de Carta: en Outlook o Gmail siguen en la bandeja.

## 1.1.0 - 2026-12-25

### Añadido

- Los borradores, las carpetas y las etiquetas llevan un número: los correos sin leer, en negrita, o, si no queda ninguno, cuántos hay. Las bandejas de entrada, solo los que están sin leer. Cuentan los que hay en Carta: los de los últimos 90 días y los más antiguos que hayas cargado.
- Mover una conversación a otra carpeta de su cuenta, desde el lector, la lista o con la tecla V, y deshacerlo. En Gmail le pone la etiqueta y la quita de la bandeja de entrada.
- Crear carpetas (en Gmail, etiquetas) desde la barra lateral o al mover un correo. Las etiquetas de Gmail sin correos recientes también salen.
- Borrar carpetas y etiquetas desde la barra lateral. En Gmail los correos solo pierden la etiqueta y, si no tienen otra, vuelven a la bandeja de entrada (se puede desmarcar); en las demás cuentas van a Elementos eliminados.
- Cargar correos de hace más de 90 días: al final de cada bandeja, carpeta o etiqueta, un botón trae la siguiente tanda del servidor, y se queda en Carta. Lo que ya está en Carta se va cargando solo al bajar por la lista.
- Atajos de teclado como los de Gmail para escribir, responder, reenviar, eliminar, archivar, mover y enviar. Se cambian en Ajustes › Atajos. También funcionan después de pulsar dentro de un correo.
- Programar el envío de un correo para un día y una hora, con la flecha junto a «Enviar». Lo envía el servidor aunque la app esté cerrada. En «Programados», en la barra lateral, se ven los que están por salir, y se pueden editar, cambiar de hora, enviar ya o eliminar. Si uno no sale, ahí se dice por qué.
- Saber si abren tus correos: con «Saber si lo abren», en «Más», en el editor, o en todos si se activa en Ajustes › Seguimiento. El panel «Seguimiento» enseña cuántos envías, cuántos se responden y se abren, a qué horas, y el detalle de cada uno. Es opcional y necesita una dirección pública para la imagen: se explica en el README.
- Insertar imágenes en el texto con el botón «Imagen», además de pegarlas o arrastrarlas. Las fotos grandes se reducen. Al pulsar una imagen salen unos tiradores para cambiar su tamaño y botones para alinearla. Lo que se suelta fuera del texto se adjunta.
- En el móvil, el botón de atrás abre el menú lateral desde la lista de correos. Pulsado otra vez, sale de la app.
- Los adjuntos se pueden abrir mientras se escribe: los PDF, las imágenes y los textos, en otra pestaña; los demás se descargan.
- Las reacciones con emojis que llegan por correo desde Gmail y Outlook salen bajo el correo al que responden, con quién las puso, y no como correos sueltos del hilo. Al pulsarlas se ve el correo original. Las que se ponen entre buzones de Microsoft 365 no se ven: no llegan por IMAP.

### Cambiado

- La barra del editor, en una fila: «Enviar», con la programación en su flecha, y «Más», con firmar, cifrar, saber si lo abren y descartar. Lo que está activado se ve bajo el asunto. Adjuntar, insertar imágenes y el formato quedan junto al texto; en el móvil, el formato se abre con un botón.
- En el tema oscuro, los correos ya no salen sobre un fondo blanco, ni al leerlos ni al escribirlos. El texto que no se leería se aclara, y los fondos de color de los boletines se respetan. Solo cambia cómo se ven: lo que se envía y lo que se imprime queda igual.
- Un correo se guarda en Borradores en cuanto se empieza a escribir, y también al salir de la app, sin esperar a que se deje de teclear.

### Corregido

- La cuenta desde la que se envía se puede cambiar también cuando el correo ya se ha guardado en Borradores: el borrador pasa a la otra cuenta. Las respuestas siguen saliendo de la cuenta que recibió el correo.
- Seguridad: un correo preparado a propósito podía bloquear Carta durante minutos al recibirlo, responderlo o reenviarlo. También podía dejar una carpeta sin recibir más correos.
- El texto de los correos deja siempre un margen con los bordes de la pantalla, aunque el correo pida lo contrario. En el móvil se notaba más.
- Al recargar la app varias veces seguidas o tenerla abierta en muchas pestañas, ya no se queda sin cargar las cuentas.

## 1.0.0 - 2026-12-23

### Añadido

- Primera versión pública de Carta: PWA para leer, escribir y enviar desde todas tus cuentas, y servidor MCP para que Claude lea el correo y prepare borradores, sin poder enviarlos.
- Aviso de versiones nuevas: una franja en la app, la versión al pie de la barra lateral y la opción de no buscarlas en Ajustes › Acerca de.
