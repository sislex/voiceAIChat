#!/usr/bin/env bash
# Prepares the Identity of the public sites on the production host: its own database and role, a
# read-only role for production accounts, a session secret and the component configuration.
# Repeat runs keep existing secrets. Secrets go to private files only, never to the terminal.
#   identity-public-provision.sh <directory> <identity image> <public site URL> <host> <client addresses>
set -euo pipefail
dir=${1:?directory}; image=${2:?image}; site=${3:?site url}; host=${4:?host}; clients=${5:?clients}
pg=${VC_PG_CONTAINER:-voiceaichat-postgres-1}; prod=${VC_IDENTITY_CONTAINER:-voiceaichat-identity-1}
umask 077
mkdir -p "$dir/state/identity/provider"
env_file="$dir/state/.env"; touch "$env_file"
value() { sed -n "s/^$1=//p" "$env_file" | tail -1; }
put() { local rest; rest=$(grep -v "^$1=" "$env_file" || true); printf '%s\n%s=%s\n' "$rest" "$1" "$2" | sed '/^$/d' > "$env_file.new"; mv "$env_file.new" "$env_file"; }
of_prod() { docker inspect "$prod" --format '{{range .Config.Env}}{{println .}}{{end}}' | sed -n "s/^$1=//p"; }

home_db=$(of_prod IDENTITY_DATABASE_URL | sed -E 's#.*/([^/?]+).*#\1#')
[ -n "$home_db" ] || { echo 'Production Identity has no PostgreSQL database' >&2; exit 1; }
[ -n "$(value OWNER_PASSWORD)" ] || put OWNER_PASSWORD "$(openssl rand -hex 24)"
[ -n "$(value READER_PASSWORD)" ] || put READER_PASSWORD "$(openssl rand -hex 24)"
sql() { docker exec -i "$pg" sh -c 'psql -v ON_ERROR_STOP=1 -q -U "$POSTGRES_USER" -d "$1"' sh "$1"; }
sql "$home_db" <<SQL
DO \$\$ BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'identity_public') THEN CREATE ROLE identity_public LOGIN; END IF;
 IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'identity_home_reader') THEN CREATE ROLE identity_home_reader LOGIN; END IF;
END \$\$;
ALTER ROLE identity_public PASSWORD '$(value OWNER_PASSWORD)';
ALTER ROLE identity_home_reader PASSWORD '$(value READER_PASSWORD)';
ALTER ROLE identity_home_reader SET default_transaction_read_only = on;
-- Without USAGE PostgreSQL reports the table as missing.
GRANT USAGE ON SCHEMA public TO identity_home_reader;
GRANT SELECT (name, email, password_hash, role, blocked, locked_until, totp_secret, must_change_password) ON users TO identity_home_reader;
SELECT 'CREATE DATABASE identity_public OWNER identity_public' WHERE NOT EXISTS (SELECT 1 FROM pg_database WHERE datname = 'identity_public') \gexec
SQL
put IDENTITY_PUBLIC_IMAGE "$image"
put IDENTITY_PUBLIC_SITE_URL "$site"
put IDENTITY_PUBLIC_HOST "$host"
put IDENTITY_PUBLIC_CLIENTS "$clients"
put IDENTITY_PUBLIC_DB_URL "postgres://identity_public:$(value OWNER_PASSWORD)@postgres:5432/identity_public"
put IDENTITY_HOME_DB_URL "postgres://identity_home_reader:$(value READER_PASSWORD)@postgres:5432/$home_db"
# Mail goes out through the production mailbox; run the script again after its password changes.
put VC_SMTP_URL "$(of_prod VC_SMTP_URL)"
put VC_MAIL_FROM "$(of_prod VC_MAIL_FROM)"
[ -s "$dir/state/identity/session.secret" ] || openssl rand -hex 32 > "$dir/state/identity/session.secret"
cat > "$dir/state/identity/config.json" <<'JSON'
{
  "schemaVersion": 1,
  "environmentId": "public",
  "registryDirectory": "/run/sislexa/provider",
  "grants": [
    { "consumerId": "core", "maxTtlSeconds": 31536000, "scopes": ["identity.verify", "identity.session", "identity.store", "identity.events", "identity.delegation.introspect", "identity.delegation.audience.core"] },
    { "consumerId": "billing", "maxTtlSeconds": 31536000, "scopes": ["identity.verify", "identity.delegation.billing-admission"] }
  ],
  "legacyScopes": [],
  "dependencies": []
}
JSON
chown -R 1000:1000 "$dir/state/identity"
echo "Prepared $dir (production accounts are read from database $home_db)"
