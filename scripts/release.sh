#!/usr/bin/env bash
# Publica una versión: cierra «Sin publicar» en CHANGELOG.md, sube la versión de package.json, hace el commit y el tag,
# y los despliega. El tag publica la release en GitHub (.github/workflows/release.yml).
#
#   scripts/release.sh X.Y.Z
set -euo pipefail
cd "$(dirname "$0")/.."

fail() { echo "$1" >&2; exit 1; }
version=${1:-}
[[ $version =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || fail "Uso: scripts/release.sh X.Y.Z"
[ "$(git branch --show-current)" = main ] || fail "Las versiones salen de main"
[ -z "$(git status --porcelain)" ] || fail "Hay cambios sin commit"
git fetch --quiet --tags origin
[ "$(git rev-parse HEAD)" = "$(git rev-parse origin/main)" ] || fail "main no está al día con GitHub"
if git rev-parse --quiet --verify "refs/tags/v$version" >/dev/null; then fail "Ya existe v$version"; fi
awk '/^## Sin publicar$/ { s = 1; next } /^## / { s = 0 } s && NF { ok = 1 } END { exit !ok }' CHANGELOG.md ||
  fail "«Sin publicar» está vacío en CHANGELOG.md"

(cd servicio && npm run --silent typecheck && npm test --silent)

(cd servicio && npm version "$version" --no-git-tag-version --allow-same-version >/dev/null)
sed -i.bak "s/^## Sin publicar$/## Sin publicar\\
\\
## $version - $(date +%F)/" CHANGELOG.md
rm CHANGELOG.md.bak
git add CHANGELOG.md servicio/package.json servicio/package-lock.json
git commit --quiet -m "chore(release): $version"
git tag -a "v$version" -m "v$version"
git push --quiet --atomic origin main "v$version"
scripts/deploy.sh "v$version"
