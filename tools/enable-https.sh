#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
if [ ! -f .env ]; then echo 'Run npm run init first.'; exit 1; fi
# Only read the public contact address here; never echo deployment secrets.
email=$(sed -n 's/^CERTBOT_EMAIL=//p' .env | head -n 1)
if [ -n "$email" ]; then
 docker compose --profile certificate run --rm certbot certonly --webroot -w /var/www/certbot -d gold.darvishipioneers.com --agree-tos --no-eff-email --email "$email"
else
 docker compose --profile certificate run --rm certbot certonly --webroot -w /var/www/certbot -d gold.darvishipioneers.com --agree-tos --register-unsafely-without-email
fi
python3 - <<'PY'
from pathlib import Path
p=Path('.env');rows=p.read_text().splitlines();rows=[r for r in rows if not r.startswith('NGINX_CONFIG=')];rows.append('NGINX_CONFIG=./deploy/nginx/https.conf');p.write_text('\n'.join(rows)+'\n');p.chmod(0o600)
PY
docker compose --profile edge --profile tls up -d nginx certificate-renewal
printf 'HTTPS enabled for https://gold.darvishipioneers.com\n'
