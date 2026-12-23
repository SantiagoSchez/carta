#!/usr/bin/env bash
# Despliega una rama o un tag ya subidos: mueve a su commit la rama «deploy», que es la que sigue el servidor.
#
#   scripts/deploy.sh [rama|tag]      por defecto, la rama actual
set -euo pipefail
cd "$(dirname "$0")/.."

git fetch --quiet --prune --tags origin
ref=${1:-$(git branch --show-current)}
if git rev-parse --quiet --verify "refs/tags/$ref" >/dev/null; then
  full="refs/tags/$ref"
elif git rev-parse --quiet --verify "refs/remotes/origin/$ref" >/dev/null; then
  full="refs/remotes/origin/$ref"
  if local_sha=$(git rev-parse --quiet --verify "refs/heads/$ref") && [ "$local_sha" != "$(git rev-parse "$full")" ]; then
    echo "La rama «$ref» no coincide con la de GitHub: súbela antes" >&2
    exit 1
  fi
else
  echo "«$ref» no es un tag ni una rama subida a GitHub" >&2
  exit 1
fi
sha=$(git rev-parse "$full^{commit}")
git push --quiet --force origin "$sha:refs/heads/deploy"
echo "Desplegando $ref ($sha). Listo cuando /api/version devuelva ese commit."
