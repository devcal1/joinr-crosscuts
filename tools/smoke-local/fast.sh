# Fast mode: sourced by the adapted smoke.sh after its helpers. On Windows every process costs 40 to
# 120 ms, so curl, jq and docker become functions that ask the helper in run.js, and the four
# busiest helpers of ci/smoke.sh are written without subshells. They must do exactly what the
# originals do; adapt.js checks that the originals haven't changed.
source "$SMOKE_LOCAL_TOOLS/client.sh"

curl() {
  cc_call curl "$@"
  if [ "$CC_RC" = fallback ]; then
    command curl "$@"
    return
  fi
  cc_print
  return "$CC_RC"
}

jq() {
  local a in='' need=1 skip=0 filter=0
  for a in "$@"; do
    if [ "$skip" -gt 0 ]; then skip=$((skip - 1)); continue; fi
    case $a in
      --arg | --argjson) skip=2 ;;
      --) ;;
      -*n*) need=0 ;;
      -*) ;;
      *) if [ "$filter" = 0 ]; then filter=1; else need=0; fi ;;
    esac
  done
  if [ "$need" = 1 ]; then in=$(</dev/stdin); fi
  cc_call jq "$in" "$@"
  cc_print
  return "$CC_RC"
}

# As bin/date, without starting a shell for it.
date() {
  if [ "${TZ:-}" = Australia/Sydney ]; then
    TZ=$SMOKE_LOCAL_SYDNEY /usr/bin/date "$@"
  elif [ "$*" = +%s ]; then
    printf '%(%s)T\n' -1
  else
    /usr/bin/date "$@"
  fi
}

req() {
  local method=$1 path=$2 jar=${3:-} data=${4:-}
  local -a args=(-s -o "$BODY_FILE" -D "$HDR_FILE" -w '%{http_code}' -X "$method" -H "Origin: $REQ_ORIGIN")
  if [ -n "$jar" ]; then args+=(-b "$jar" -c "$jar"); fi
  if [ -n "$data" ]; then args+=(-H 'Content-Type: application/json' --data "$data"); fi
  LAST_REQ="$method $path"
  cc_call curl "${args[@]}" "$BASE$path"
  if [ "$CC_RC" = fallback ]; then
    STATUS=$(command curl "${args[@]}" "$BASE$path")
  else
    STATUS=$CC_OUT
    [ "$CC_RC" = 0 ] || return "$CC_RC"
  fi
  BODY=$(<"$BODY_FILE")
}

hdr() {
  local line
  while IFS= read -r line; do
    line=${line%$'\r'}
    if [[ ${line,,} == "${1,,}:"* ]]; then
      line=${line#*:}
      printf '%s\n' "${line#"${line%%[![:space:]]*}"}"
      return 0
    fi
  done <"$HDR_FILE"
}

jqr() {
  cc_call jq "$BODY" -r "$1"
  cc_print
  return "$CC_RC"
}

expect_jq() {
  local filter=$1 what=${2:-$LAST_REQ}
  cc_call jq "$BODY" -e "$filter"
  [ "$CC_RC" = 0 ] || fail "$what: jq '$filter' is not true for: ${BODY:0:600}"
  ok
}
