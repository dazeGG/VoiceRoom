#!/usr/bin/env bash
# Resolve the exact source and base inputs used by the delivery Docker targets.
set -euo pipefail

target=$1
case "$target" in
  api) paths=(apps/api packages/shared config) ;;
  web) paths=(apps/web packages scripts/build Caddyfile config/caddy) ;;
  admin) paths=(apps/admin packages config/caddy/admin-csp.caddy) ;;
  widget) paths=(apps/widget packages scripts/build apps/web/scripts/emit-caddy-csp.ts) ;;
  *) exit 2 ;;
esac
paths+=(Dockerfile .dockerignore scripts/build/normalize-docker-manifests.mts
  scripts/cd/delivery-inputs.sh scripts/cd/find-delivery-build.sh
  .github/workflows/images.yml package.json package-lock.json)
for app in api web widget admin site meet; do paths+=("apps/$app/package.json"); done
for package in shared ui ui-kit call; do paths+=("packages/$package/package.json"); done

base_args=(NODE_IMAGE)
if [ "$target" = web ]; then base_args+=(CADDY_BUILD_IMAGE CADDY_RUNTIME_IMAGE); fi
build_args=()
for arg in "${base_args[@]}"; do
  image=$(sed -n "s/^ARG $arg=//p" Dockerfile)
  digest=$(docker buildx imagetools inspect "$image" --format '{{json .Manifest}}' | jq -er .digest)
  [[ "$digest" =~ ^sha256:[a-f0-9]{64}$ ]]
  build_args+=("$arg=$image@$digest")
done

digest=$(
  {
    printf '%s\0' "$target" linux/amd64 "${build_args[@]}"
    git ls-tree -r -z HEAD -- "${paths[@]}"
  } | sha256sum | cut -d' ' -f1
)
printf 'key=%s\n' "$digest"
printf 'build-args<<DELIVERY_BUILD_ARGS\n%s\nDELIVERY_BUILD_ARGS\n' "$(printf '%s\n' "${build_args[@]}")"
