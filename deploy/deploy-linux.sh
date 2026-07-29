#!/usr/bin/env bash
set -Eeuo pipefail

repository_url=
branch=main
source_root=/opt/nginx-file-ui-src
app_root=/srv/nginx-file-ui
software_root=
listen_address=0.0.0.0
listen_port=8080
server_name=_

usage() {
  cat <<'EOF'
Usage: deploy-linux.sh --repository-url URL --software-root PATH [options]

Required:
  --repository-url URL   Git repository cloned for deployment
  --software-root PATH   Absolute directory containing software packages

Options:
  --branch NAME          Git branch (default: main)
  --source-root PATH     Deployment checkout (default: /opt/nginx-file-ui-src)
  --app-root PATH        Frontend installation (default: /srv/nginx-file-ui)
  --listen-address IP    IPv4 listen address (default: 0.0.0.0)
  --listen-port PORT     HTTP listen port (default: 8080)
  --server-name NAME     Nginx server_name (default: _)
  --help                 Show this help
EOF
}

die() {
  printf 'deploy-linux.sh: %s\n' "$*" >&2
  exit 2
}

need_value() {
  [ "$#" -ge 2 ] && [ -n "$2" ] || die "$1 requires a value"
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --repository-url) need_value "$@"; repository_url=$2; shift 2 ;;
    --software-root) need_value "$@"; software_root=$2; shift 2 ;;
    --branch) need_value "$@"; branch=$2; shift 2 ;;
    --source-root) need_value "$@"; source_root=$2; shift 2 ;;
    --app-root) need_value "$@"; app_root=$2; shift 2 ;;
    --listen-address) need_value "$@"; listen_address=$2; shift 2 ;;
    --listen-port) need_value "$@"; listen_port=$2; shift 2 ;;
    --server-name) need_value "$@"; server_name=$2; shift 2 ;;
    --help|-h) usage; exit 0 ;;
    *) die "unknown option: $1" ;;
  esac
done

[ -n "$repository_url" ] || die "--repository-url is required"
[ -n "$software_root" ] || die "--software-root is required"
[[ "$software_root" == /* ]] || die "--software-root must be an absolute path"
[ "$software_root" != / ] || die "--software-root must not be /"
[[ "$listen_port" =~ ^[0-9]+$ ]] && [ "$listen_port" -ge 1 ] && [ "$listen_port" -le 65535 ] ||
  die "--listen-port must be between 1 and 65535"
[[ "$listen_address" =~ ^[0-9.]+$ ]] || die "--listen-address must be an IPv4 address"
[[ "$server_name" =~ ^[A-Za-z0-9._*-]+$ ]] || die "--server-name contains unsupported characters"
[[ "$branch" != -* && "$branch" != *$'\n'* && "$branch" != *$'\r'* ]] ||
  die "--branch contains unsupported characters"
[[ "$repository_url" != -* && "$repository_url" != *$'\n'* && "$repository_url" != *$'\r'* ]] ||
  die "--repository-url contains unsupported characters"
[[ ! "$repository_url" =~ ^https?://[^/@]+@ ]] ||
  die "--repository-url must not contain credentials"

for value in "$source_root" "$app_root" "$software_root"; do
  [[ "$value" == /* ]] || die "deployment paths must be absolute"
  [[ "$value" != *[[:cntrl:]]* && "$value" != *'"'* && "$value" != *\\* &&
     "$value" != *%* && "$value" != *'$'* ]] ||
    die "deployment paths contain unsupported characters"
done

[ "$(id -u)" -eq 0 ] || die "run this script as root"

canonical() {
  realpath -m -- "$1"
}

source_root=$(canonical "$source_root")
app_root=$(canonical "$app_root")
software_root=$(canonical "$software_root")
icon_root="$app_root/icons"

overlaps() {
  [[ "$1" == "$2" || "$1" == "$2/"* || "$2" == "$1/"* ]]
}

overlaps "$software_root" "$source_root" && die "--software-root overlaps --source-root"
overlaps "$software_root" "$app_root" && die "--software-root overlaps --app-root"
overlaps "$source_root" "$app_root" && die "--source-root overlaps --app-root"

. /etc/os-release
case "${ID:-}:${ID_LIKE:-}" in
  *debian*|ubuntu:*) package_manager=apt-get; family=debian ;;
  *rhel*|*fedora*|rocky:*|almalinux:*)
    if command -v dnf >/dev/null 2>&1; then package_manager=dnf; else package_manager=yum; fi
    family=rpm
    ;;
  *) die "unsupported Linux distribution: ${ID:-unknown}" ;;
esac

packages=()
command -v git >/dev/null 2>&1 || packages+=(git)
command -v nginx >/dev/null 2>&1 || packages+=(nginx)
command -v setfacl >/dev/null 2>&1 || packages+=(acl)
if ! command -v wrestool >/dev/null 2>&1 || ! command -v icotool >/dev/null 2>&1; then
  packages+=(icoutils)
fi
command -v msiinfo >/dev/null 2>&1 || packages+=(msitools)

if [ "${#packages[@]}" -gt 0 ]; then
  if [ "$package_manager" = apt-get ]; then
    apt-get update
    DEBIAN_FRONTEND=noninteractive apt-get install -y "${packages[@]}"
  else
    "$package_manager" install -y "${packages[@]}"
  fi
fi

for command in git nginx setfacl wrestool icotool msiinfo; do
  command -v "$command" >/dev/null 2>&1 || die "required command is unavailable after package installation: $command"
done

if [ -e "$source_root" ] && [ ! -d "$source_root/.git" ]; then
  die "--source-root exists but is not a Git checkout: $source_root"
fi

if [ -d "$source_root/.git" ]; then
  [ -z "$(git -C "$source_root" status --porcelain)" ] || die "deployment checkout has local changes: $source_root"
  [ "$(git -C "$source_root" remote get-url origin)" = "$repository_url" ] ||
    die "deployment checkout origin does not match --repository-url"
  git -C "$source_root" fetch --prune origin "$branch"
  git -C "$source_root" checkout -B "$branch" "origin/$branch"
  git -C "$source_root" reset --hard "origin/$branch"
else
  install -d -m 0755 "$(dirname -- "$source_root")"
  git clone --branch "$branch" --single-branch "$repository_url" "$source_root"
fi

for file in index.html styles.css app.js scripts/generate-icons-linux.sh deploy/nginx-file-ui-icons.timer; do
  [ -f "$source_root/$file" ] || die "repository is missing required file: $file"
done

install -d -m 0755 "$software_root" "$app_root" "$app_root/scripts"
getent group nginx-file-ui-icons >/dev/null || groupadd --system nginx-file-ui-icons
id nginx-file-ui-icons >/dev/null 2>&1 ||
  useradd --system --gid nginx-file-ui-icons --home-dir /nonexistent --shell /sbin/nologin nginx-file-ui-icons
install -d -o nginx-file-ui-icons -g nginx-file-ui-icons -m 0755 "$icon_root"
install -m 0644 "$source_root/index.html" "$source_root/styles.css" "$source_root/app.js" "$app_root/"
install -m 0755 "$source_root/scripts/generate-icons-linux.sh" "$app_root/scripts/generate-icons-linux.sh"

setfacl -R -m u:nginx-file-ui-icons:rX "$software_root"
find "$software_root" -type d -exec setfacl -m d:u:nginx-file-ui-icons:r-x {} +

service_candidate=$(mktemp)
site_candidate=$(mktemp)
cleanup() {
  rm -f -- "$service_candidate" "$site_candidate"
}
trap cleanup EXIT

cat >"$service_candidate" <<EOF
[Unit]
Description=Generate nginx-file-ui package icons

[Service]
Type=oneshot
User=nginx-file-ui-icons
Group=nginx-file-ui-icons
NoNewPrivileges=yes
ProtectSystem=strict
ProtectHome=yes
PrivateTmp=yes
ReadWritePaths="$icon_root"
TimeoutStartSec=5min
MemoryMax=512M
CPUQuota=50%
TasksMax=64
TemporaryFileSystem=/tmp:rw,size=512M,mode=1777
ProtectKernelTunables=yes
ProtectKernelModules=yes
ProtectControlGroups=yes
RestrictSUIDSGID=yes
ExecStart=/usr/bin/env bash "$app_root/scripts/generate-icons-linux.sh" "$software_root" "$icon_root"
EOF

install -m 0644 "$service_candidate" /etc/systemd/system/nginx-file-ui-icons.service
install -m 0644 "$source_root/deploy/nginx-file-ui-icons.timer" /etc/systemd/system/nginx-file-ui-icons.timer

cat >"$site_candidate" <<EOF
# nginx-file-ui managed site
server {
    listen $listen_address:$listen_port;
    server_name $server_name;
    root "$app_root";
    index index.html;
    charset utf-8;

    add_header Content-Security-Policy "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'" always;
    add_header Referrer-Policy "no-referrer" always;
    add_header X-Frame-Options "DENY" always;
    add_header X-Content-Type-Options "nosniff" always;

    location = / {
        try_files /index.html =404;
    }

    location ~ ^/(index\\.html|styles\\.css|app\\.js)$ {
        try_files \$uri =404;
    }

    location /icons/ {
        alias "$icon_root/";
        add_header Cache-Control "no-cache" always;
        add_header X-Content-Type-Options "nosniff" always;
        limit_except GET HEAD { deny all; }
    }

    location /api/ {
        alias "$software_root/";
        index __autoindex_only__;
        autoindex on;
        autoindex_format json;
        disable_symlinks on;
        types {}
        default_type application/octet-stream;
        add_header Content-Disposition "attachment" always;
        add_header Content-Security-Policy "sandbox" always;
        add_header X-Content-Type-Options "nosniff" always;
        client_max_body_size 1k;
        limit_except GET HEAD { deny all; }
    }

    location / {
        return 404;
    }
}
EOF

if [ "$family" = debian ]; then
  site_path=/etc/nginx/sites-available/nginx-file-ui.conf
  enabled_path=/etc/nginx/sites-enabled/nginx-file-ui.conf
  install -d -m 0755 /etc/nginx/sites-available /etc/nginx/sites-enabled
else
  site_path=/etc/nginx/conf.d/nginx-file-ui.conf
  enabled_path=
  install -d -m 0755 /etc/nginx/conf.d
fi

backup=
if [ -e "$site_path" ]; then
  backup="$site_path.backup.$$"
  cp -a -- "$site_path" "$backup"
fi
install -m 0644 "$site_candidate" "$site_path"
[ -z "$enabled_path" ] || ln -sfn "$site_path" "$enabled_path"

restore_site() {
  [ -z "$enabled_path" ] || rm -f -- "$enabled_path"
  if [ -n "$backup" ]; then
    mv -f -- "$backup" "$site_path"
    [ -z "$enabled_path" ] || ln -sfn "$site_path" "$enabled_path"
  else
    rm -f -- "$site_path"
  fi
}

if ! nginx -t; then
  restore_site
  die "Nginx configuration test failed; previous site restored"
fi
if ! nginx -T 2>&1 | grep -F '# nginx-file-ui managed site' >/dev/null; then
  restore_site
  die "the active Nginx configuration does not include $site_path"
fi
[ -z "$backup" ] || rm -f -- "$backup"

systemctl daemon-reload
systemctl enable --now nginx
systemctl reload nginx
systemctl enable --now nginx-file-ui-icons.timer
systemctl start nginx-file-ui-icons.service

printf 'nginx-file-ui deployed from %s (%s)\n' "$repository_url" "$branch"
printf 'Software directory: %s\n' "$software_root"
printf 'Open: http://%s:%s/\n' "$listen_address" "$listen_port"
