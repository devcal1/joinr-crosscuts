# Talks to the helper inside run.js over a local socket (bash's own /dev/tcp, so no process is
# started). Each call has its own connection: calls in pipelines and background jobs don't mix.
# Sourced by fast.sh and bin/docker.

# cc_call COMMAND ARG... -> CC_RC, CC_OUT (with its trailing newlines), CC_BIN (a file instead of
# CC_OUT when the output is binary). Error text goes to stderr.
cc_call() {
  local fd kind nl file="$SMOKE_LOCAL_RUN/r/$BASHPID"
  CC_RC=97 CC_OUT='' CC_BIN=''
  if ! { exec {fd}<>"/dev/tcp/127.0.0.1/$SMOKE_LOCAL_HELPER"; } 2>/dev/null; then
    echo "smoke-local: the helper is gone" >&2
    return 0
  fi
  printf '%s\0' "$SMOKE_LOCAL_TOKEN" "$file" "$#" "$@" >&"$fd"
  IFS= read -r -d '' CC_RC <&"$fd" || CC_RC=97
  IFS= read -r -d '' kind <&"$fd" || kind=lost
  IFS= read -r -d '' nl <&"$fd" || nl=''
  case $kind in
    inline) CC_OUT=$nl ;;
    file)
      CC_OUT=$(<"$file.out")
      CC_OUT+=$nl ;;
    binary) CC_BIN=$file.out ;;
    *) echo "smoke-local: no answer from the helper for: $1 ${2:0:100}" >&2 ;;
  esac
  IFS= read -r -d '' kind <&"$fd" || kind=''
  exec {fd}>&-
  [ -z "$kind" ] || printf '%s' "$(<"$file.err")"$'\n' >&2
  return 0
}

cc_print() {
  if [ -n "$CC_BIN" ]; then cat "$CC_BIN"; else printf '%s' "$CC_OUT"; fi
}

docker() {
  cc_call docker "$@"
  cc_print
  return "$CC_RC"
}
