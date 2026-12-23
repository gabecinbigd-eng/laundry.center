#!/bin/bash
# Receive one exact, previously checked Git archive over the authenticated SSH channel.
set -euo pipefail
umask 077
name=$1
revision=$2
digest=$3
case "$name" in dev|staging|master) ;; *) exit 2;; esac
[[ "$revision" =~ ^[a-f0-9]{40}$ && "$digest" =~ ^[a-f0-9]{64}$ ]] || exit 2
root="$HOME/apps/lc-$name"
cd "$root"
exec 9>.delivery.lock
flock -n 9
grep -Fxq "LC_PREVIEW=$name" .env
grep -Fxq "DB_NAME=${USER}_lc$name" .env
grep -Fxq "PUBLIC_URL=https://$name.laundry.center" .env
mkdir -p releases tmp
incoming=$(mktemp -d "$root/.incoming.XXXXXXXX")
trap 'rm -rf "$incoming"' EXIT
cat >"$incoming/app.tar"
echo "$digest  $incoming/app.tar" | sha256sum -c -
[[ $(git get-tar-commit-id < "$incoming/app.tar") == "$revision" ]]
mkdir "$incoming/app"
tar -xf "$incoming/app.tar" -C "$incoming/app"
cmp package-lock.json "$incoming/app/package-lock.json"
cmp schema.sql "$incoming/app/schema.sql"
test -f "$incoming/app/preview.mjs"
if [[ ! -d "releases/$revision" ]]; then
  mv "$incoming/app" "releases/$revision"
else
  diff -qr "$incoming/app" "releases/$revision"
fi
old=$(readlink current || true)
switch_version() {
  ln -s "$1" "$incoming/switch"
  mv -Tf "$incoming/switch" current
  touch tmp/restart.txt
}
if [[ ! -e passenger.cjs ]]; then
  cat >passenger.cjs <<'JS'
const fs=require('node:fs');
const path=require('node:path');
const root=fs.realpathSync(path.join(__dirname,'current'));
process.env.ENV_FILE=path.join(__dirname,'.env');
process.loadEnvFile(process.env.ENV_FILE);
if(!['dev','staging','master'].includes(process.env.LC_PREVIEW)) throw Error('Missing preview configuration');
process.env.LC_BUILD=path.basename(root);
import(path.join(root,'app.mjs')).catch(err=>{ console.error(err); process.exit(1); });
JS
fi
switch_version "releases/$revision"
web="$HOME/public_html/$name.laundry.center"
if [[ ! -e "$web/.htaccess" ]]; then
  cat > "$incoming/htaccess" <<END
PassengerAppRoot "$root"
PassengerBaseURI "/"
PassengerNodejs "/opt/alt/alt-nodejs24/root/usr/bin/node"
PassengerAppType node
PassengerStartupFile passenger.cjs
PassengerAppLogFile "$root/passenger.log"
RewriteEngine On
RewriteOptions IgnoreInherit
RewriteCond %{HTTPS} !=on
RewriteCond %{REQUEST_URI} !^/\.well-known/
RewriteRule ^ https://$name.laundry.center%{REQUEST_URI} [R=301,L]
RewriteRule ^ - [L]
END
  chmod 644 "$incoming/htaccess"
  mv "$incoming/htaccess" "$web/.htaccess"
fi
url="https://$name.laundry.center"
for attempt in {1..8};do
  if curl -fsS --max-time 8 -D "$incoming/headers" "$url/healthz" -o "$incoming/health" &&
     grep -Fq '"status":"ok"' "$incoming/health" &&
     grep -iq "^x-laundry-environment: $name" "$incoming/headers" &&
     grep -iq "^x-laundry-build: $revision" "$incoming/headers" &&
     curl -fsS --max-time 8 "$url/" -o "$incoming/home" &&
     grep -Fq "environment-$name" "$incoming/home" &&
     curl -fsS --max-time 8 "$url/catalog" -o "$incoming/catalog" &&
     grep -Fq "environment-$name" "$incoming/catalog" &&
     [[ $(curl -sS --max-time 8 -o /dev/null -w '%{http_code}' "$url/admin/agents") == 404 ]]; then
    echo "$(date -u +%FT%TZ) $name $revision $digest OK" | tee -a deployments.log
    exit 0
  fi
  sleep 3
done
echo "$(date -u +%FT%TZ) $name $revision $digest FAIL" >>deployments.log
if [[ -n "$old" ]]; then
  switch_version "$old"
  sleep 5
  curl -fsS --max-time 10 -D "$incoming/rollback" "$url/healthz" -o /dev/null
  grep -iq "^x-laundry-build: ${old##*/}" "$incoming/rollback"
  echo "Restored $old"
else
  unlink current
  touch tmp/restart.txt
fi
exit 1
