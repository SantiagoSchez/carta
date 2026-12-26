# AGENTS.md

Instrucciones para los agentes que trabajan en este repositorio. Qué es y cómo funciona, en [README.md](README.md).

## Siempre

- **El repositorio es público.** Nunca escribas en un fichero, un commit, un issue o una PR nombres de máquinas, direcciones IP, dominios, cuentas de correo, organizaciones ni datos personales de quien lo usa (salvo el nombre del autor en `NOTICE` y en «Licencia» de README.md). En ejemplos y tests, nombres inventados y dominios `.example`.
- Commits en inglés, con Conventional Commits. Interfaz, comentarios y documentación, en español.
- Antes de dar un cambio por terminado, en `servicio/`: `npm run typecheck && npm test`. Si toca la PWA, compruébalo también en el navegador.
- Lo que note quien usa la app se apunta en «Sin publicar» de [CHANGELOG.md](CHANGELOG.md).
- Un destino de red nuevo se dice al terminar: el servidor puede filtrar las salidas.

## Después de cada cambio

Un push a `main` no despliega nada: el servidor sigue a la rama `deploy`.

1. Con el cambio verificado y con commit en su rama, sube la rama.
2. **Pregunta si se despliega para probarlo**, cada vez: un sí anterior no vale para el siguiente. Avisa si el cambio modifica el formato de lo que se guarda en el directorio de datos. Con el sí, `scripts/deploy.sh <rama>`, y espera a que `/api/version` devuelva ese commit.
3. Cuando lo dé por bueno, llévalo a `main`. Si no se queda, vuelve a desplegar lo que había: `scripts/deploy.sh <tag o rama>`.
4. Propón una versión cuando haya algo que publicar, con su número y lo que lleva. `scripts/release.sh X.Y.Z` solo con un sí.
