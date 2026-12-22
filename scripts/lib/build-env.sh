# shellcheck shell=bash
# Source from build scripts: exports the compile-time defaults the shells bake in via option_env!
# (VOLTIP_ASR_URL / VOLTIP_ASR_TOKEN / VOLTIP_ASR_MODEL / VOLTIP_RELAY_URL / …) from the git-ignored
# .env.build at the repo root. CI sets the same variables from GitHub Environment variables/secrets
# instead of this file. Values already present in the environment win, so a caller can override a
# single one.
#
#   VOLTIP_WITH_BUILTIN_REFINE=1   bake in the built-in AI polish of VOLTIP_REFINE_* (see below)
voltip_load_build_env() {
  local file=${VOLTIP_BUILD_ENV:-.env.build}
  [ -f "$file" ] || {
    echo "build-env: no $file — building without built-in engine defaults (users must configure engines)"
    voltip_leave_out_builtin_refine
    return 0
  }
  local line key value
  while IFS= read -r line || [ -n "$line" ]; do
    case "$line" in ''|'#'*) continue ;; esac
    key=${line%%=*}; value=${line#*=}
    case "$key" in VOLTIP_*) ;; *) continue ;; esac
    if [ -z "${!key:-}" ]; then export "$key=$value"; fi
  done < "$file"
  echo "build-env: loaded $(grep -cE '^VOLTIP_[A-Z_]+=' "$file") defaults from $file (values not shown)"
  voltip_leave_out_builtin_refine
}

# The apps carry no built-in AI polish (docs/dictation.md §3.19): VOLTIP_REFINE_URL, _MODEL and
# _API_KEY of an .env.build filled in earlier, or of the environment, do not reach the build. Whoever
# builds an app of their own around their own service keeps them with VOLTIP_WITH_BUILTIN_REFINE=1.
voltip_leave_out_builtin_refine() {
  local names=("${!VOLTIP_REFINE_@}")
  [ "${#names[@]}" -gt 0 ] || return 0
  if [ "${VOLTIP_WITH_BUILTIN_REFINE:-0}" = "1" ]; then
    echo "build-env: kept the built-in AI polish (VOLTIP_WITH_BUILTIN_REFINE=1)"
    return 0
  fi
  unset "${names[@]}"
  echo "build-env: left out the built-in AI polish (VOLTIP_REFINE_*); VOLTIP_WITH_BUILTIN_REFINE=1 keeps it"
}

# One setting from the environment, else from the build env file (empty when neither has it), for
# a script that needs a single value rather than every compile-time default:
#   ssh_spec=$(voltip_build_env_value VOLTIP_WINDOWS_SSH)
voltip_build_env_value() {
  local key=$1 file=${VOLTIP_BUILD_ENV:-.env.build}
  if [ -n "${!key:-}" ]; then printf '%s' "${!key}"; return 0; fi
  [ -f "$file" ] || return 0
  sed -n "s/^$key=//p" "$file" | tail -n 1
}
