#!/usr/bin/env bash
set -u -o pipefail
shopt -s lastpipe

if [ "$#" -ne 2 ]; then
  printf 'Usage: %s SOFTWARE_ROOT ICON_ROOT\n' "$0" >&2
  exit 2
fi

for command in wrestool icotool msiinfo; do
  command -v "$command" >/dev/null 2>&1 || {
    printf 'Missing required command: %s\n' "$command" >&2
    exit 127
  }
done

source_root=$(cd -- "$1" && pwd -P) || {
  printf 'Cannot resolve software root: %s\n' "$1" >&2
  exit 2
}
mkdir -p -- "$2" || exit 2
icon_root=$(cd -- "$2" && pwd -P) || exit 2

skip() {
  printf 'Skipping icon extraction: %s\n' "$1" >&2
}

status=0
work=
temp=
scan=
problem() {
  printf 'Icon generation error: %s\n' "$1" >&2
  [ "$status" -ne 0 ] || status=1
}

cleanup() {
  local report=${1:-1}
  if [ -n "$temp" ] && ! rm -f -- "$temp"; then
    [ "$report" -eq 0 ] || problem "cannot remove $temp"
  fi
  temp=
  if [ -n "$work" ] && ! rm -rf -- "$work"; then
    [ "$report" -eq 0 ] || problem "cannot remove $work"
  fi
  work=
  if [ -n "$scan" ] && ! rm -f -- "$scan"; then
    [ "$report" -eq 0 ] || problem "cannot remove $scan"
  fi
  scan=
}
trap 'cleanup 0' EXIT
trap 'cleanup 0; exit 130' INT
trap 'cleanup 0; exit 143' TERM
trap 'cleanup 0; exit 129' HUP

invalidate() {
  local target=$1
  if { [ -e "$target" ] || [ -L "$target" ]; } && ! rm -f -- "$target"; then
    problem "cannot remove $target"
  fi
}

abandon() {
  skip "$1"
  invalidate "$2"
  cleanup
}

find_icon() {
  local directory=$1 list="$work/icons.list"
  ico=
  find "$directory" -type f -iname '*.ico' -print0 >"$list" || return 2
  while IFS= read -r -d '' ico; do break; done <"$list"
  [ -n "$ico" ]
}

extract_group_icon() {
  local input=$1 output=$2
  mkdir -p -- "$output" || return 2
  wrestool -x -t 14 -o "$output" "$input" || return 1
  find_icon "$output"
}

render_icon() {
  local ico=$1 png_dir=$2 list="$work/png.list" found size best_size=0
  candidate=
  mkdir -p -- "$png_dir" || return 2
  icotool -x -o "$png_dir" "$ico" || return 1
  find "$png_dir" -type f -iname '*.png' -print0 >"$list" || return 2
  while IFS= read -r -d '' found; do
    [ -s "$found" ] || continue
    size=$(wc -c <"$found") || return 2
    if [ "$size" -gt "$best_size" ]; then
      candidate=$found
      best_size=$size
    fi
  done <"$list"
  [ -n "$candidate" ]
}

process_package() {
  local source=$1 relative target target_dir stream stream_file header result source_state current_state stamp
  relative=${source#"$source_root"/}
  target="$icon_root/$relative.png"
  [ -e "$target" ] && ! [ "$target" -ot "$source" ] && return 0
  target_dir=$(dirname -- "$target")
  mkdir -p -- "$target_dir" || {
    problem "$source"
    abandon "$source" "$target"
    return 0
  }
  work=$(mktemp -d "${TMPDIR:-/tmp}/package-icon.XXXXXX") || {
    problem "$source"
    abandon "$source" "$target"
    return 0
  }
  source_state=$(stat -c '%s:%y' -- "$source") || {
    abandon "$source" "$target"
    return 0
  }
  stamp="$work/source-time"
  touch -r "$source" "$stamp" || {
    problem "$source"
    abandon "$source" "$target"
    return 0
  }

  if [[ $source == *.[eE][xX][eE] ]]; then
    extract_group_icon "$source" "$work/exe"
    result=$?
    if [ "$result" -ne 0 ]; then
      [ "$result" -eq 1 ] || problem "$source"
      abandon "$source" "$target"
      return 0
    fi
  else
    stream=$(msiinfo export "$source" Property | awk -F '\t' '$1 == "ARPPRODUCTICON" { print $2; exit }')
    if [ -z "$stream" ]; then
      abandon "$source" "$target"
      return 0
    fi
    stream_file="$work/stream"
    msiinfo extract "$source" "Icon.$stream" >"$stream_file" || {
      abandon "$source" "$target"
      return 0
    }
    header=$(od -An -tx1 -N4 -- "$stream_file" | tr -d ' \n') || {
      problem "$source"
      abandon "$source" "$target"
      return 0
    }
    case "$header" in
      00000100*) ico=$stream_file;;
      4d5a*)
        extract_group_icon "$stream_file" "$work/msi"
        result=$?
        if [ "$result" -ne 0 ]; then
          [ "$result" -eq 1 ] || problem "$source"
          abandon "$source" "$target"
          return 0
        fi
        ;;
      *)
        abandon "$source" "$target"
        return 0
        ;;
    esac
  fi

  render_icon "$ico" "$work/png"
  result=$?
  if [ "$result" -ne 0 ]; then
    [ "$result" -eq 1 ] || problem "$source"
    abandon "$source" "$target"
    return 0
  fi
  temp=$(mktemp "$target_dir/.icon.XXXXXX") || {
    problem "$source"
    abandon "$source" "$target"
    return 0
  }
  cp -- "$candidate" "$temp" || {
    problem "$source"
    abandon "$source" "$target"
    return 0
  }
  chmod 0644 -- "$temp" || {
    problem "$source"
    abandon "$source" "$target"
    return 0
  }
  touch -r "$stamp" "$temp" || {
    problem "$source"
    abandon "$source" "$target"
    return 0
  }
  current_state=$(stat -c '%s:%y' -- "$source") || {
    abandon "$source" "$target"
    return 0
  }
  if [ "$current_state" != "$source_state" ]; then
    abandon "$source" "$target"
    return 0
  fi
  mv -f -- "$temp" "$target" || {
    problem "$source"
    abandon "$source" "$target"
    return 0
  }
  temp=
  cleanup
  return 0
}

scan=$(mktemp "${TMPDIR:-/tmp}/package-icons.XXXXXX") || {
  problem "cannot create package scan"
  exit "$status"
}
find "$source_root" -type f \( -iname '*.exe' -o -iname '*.msi' \) -print0 >"$scan"
scan_status=$?
while IFS= read -r -d '' source; do
  process_package "$source"
done <"$scan"
if [ "$scan_status" -ne 0 ]; then
  printf 'Icon scan failed: %s\n' "$source_root" >&2
  [ "$status" -ne 0 ] || status=$scan_status
fi
cleanup
exit "$status"
