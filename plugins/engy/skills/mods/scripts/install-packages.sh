#!/usr/bin/env bash
# Installs the packages of a mod inside bwrap: only the mod folder is writable, no home, no other repo.
set -euo pipefail

usage="Usage: install-packages.sh <mod folder> [--update]"
fail() {
  echo "$1" >&2
  exit 1
}

mod_arg=""
update=false
for arg in "$@"; do
  case "$arg" in
    --update) update=true ;;
    -*) fail "$usage" ;;
    *) mod_arg="$arg" ;;
  esac
done
[[ -n "$mod_arg" ]] || fail "$usage"
command -v bwrap >/dev/null || fail "bwrap is not installed. Install bubblewrap (sudo apt install bubblewrap). Do not install packages without it."

mod_dir="$(realpath -e -- "$mod_arg")"
home_dir="$(realpath -e -- "$HOME")"
[[ "$home_dir/" != "${mod_dir%/}/"* ]] || fail "$mod_dir holds your home folder. Give a mod folder."
for secret in .ssh .gnupg .aws .config .claude .codex .local .engy/auth-token; do
  [[ "$mod_dir/" != "$home_dir/$secret/"* ]] || fail "$mod_dir is inside $home_dir/$secret. Give a mod folder."
done
[[ -f "$mod_dir/mod.json" && -f "$mod_dir/package.json" ]] || fail "$mod_dir needs mod.json and package.json."

if [[ -f "$mod_dir/pnpm-lock.yaml" ]]; then
  manager=pnpm
elif [[ -f "$mod_dir/yarn.lock" ]]; then
  manager=yarn
elif [[ -f "$mod_dir/package-lock.json" ]]; then
  manager=npm
elif $update; then
  manager=npm
else
  fail "No lock file in $mod_dir. Run again with --update to make one."
fi

case "$manager" in
  pnpm)
    command_line=(pnpm install --ignore-scripts --ignore-pnpmfile --store-dir /tmp/pnpm-store --package-import-method copy)
    if $update; then command_line+=(--no-frozen-lockfile); else command_line+=(--frozen-lockfile); fi
    ;;
  yarn)
    command_line=(yarn install --ignore-scripts)
    $update || command_line+=(--frozen-lockfile)
    ;;
  npm)
    if $update; then command_line=(npm install --ignore-scripts); else command_line=(npm ci --ignore-scripts); fi
    ;;
esac

# Binds the install folder of a program that is outside /usr, never a folder that holds secrets.
binds=()
sandbox_path=()
bind_program() {
  local found dir root
  found="$(command -v "$1")" || fail "$1 was not found."
  for dir in "$(realpath -e -- "$(dirname "$found")")" "$(dirname "$(realpath -e -- "$found")")"; do
    sandbox_path+=("$dir")
    [[ "$dir/" != /usr/* ]] || continue
    root="$dir"
    [[ "$(basename "$dir")" != bin ]] || root="$(dirname "$dir")"
    if [[ "$home_dir/" == "${root%/}/"* || "$root" == "$home_dir/.local" ]]; then root="$dir"; fi
    [[ "$home_dir/" != "${root%/}/"* ]] || fail "$1 is installed directly in your home folder."
    binds+=(--ro-bind "$root" "$root")
  done
}
bind_program node
bind_program "$manager"

links=()
for dir in /bin /sbin /lib /lib32 /lib64; do
  if [[ -L "$dir" ]]; then
    links+=(--symlink "$(readlink "$dir")" "$dir")
  elif [[ -d "$dir" ]]; then
    links+=(--ro-bind "$dir" "$dir")
  fi
done
resolv="$(realpath -e /etc/resolv.conf)"
path_value="$(IFS=:; echo "${sandbox_path[*]}"):/usr/bin:/bin"

# env -i: the environment of bwrap itself stays readable inside the sandbox.
exec env -i PATH=/usr/bin:/bin bwrap \
  --unshare-all --share-net --die-with-parent --new-session --clearenv \
  --setenv PATH "$path_value" --setenv HOME "$home_dir" --setenv TERM "${TERM:-dumb}" \
  --setenv LANG "${LANG:-C.UTF-8}" --setenv COREPACK_ENABLE_DOWNLOAD_PROMPT 0 \
  --ro-bind /usr /usr --ro-bind /etc /etc "${links[@]}" \
  --ro-bind-try "$resolv" "$resolv" \
  --proc /proc --dev /dev --tmpfs /tmp --tmpfs "$home_dir" \
  "${binds[@]}" \
  --bind "$mod_dir" "$mod_dir" \
  --chdir "$mod_dir" -- "${command_line[@]}"
