#!/usr/bin/env bash
# Local verification stack (DECISIONS.md): Postgres 16 + pgvector + PostgREST 13.0.4 + tests/sql/supabase_mock.sql
# + tests/rls/local-proxy.mjs. For tests only; synthetic credentials, never use against a real project.
#   scripts/local-stack.sh up     start containers, apply mock + migrations, start the proxy, seed two users
#   scripts/local-stack.sh env    print the env vars the rls/integration tests need
#   scripts/local-stack.sh down   stop and remove everything this script created
set -euo pipefail
cd "$(dirname "$0")/.."
PG=hp-test-pg; REST=hp-test-rest; NET=hp-test; DB=hp_test
JWT_SECRET="local-test-jwt-secret-0123456789abcdef-xyz"
A=11111111-1111-4111-8111-111111111111; B=22222222-2222-4222-8222-222222222222
PIDFILE=.local-stack-proxy.pid

case "${1:-}" in
up)
  docker info >/dev/null 2>&1 || { echo "Docker daemon is not running (open -a Docker)"; exit 1; }
  docker network create $NET >/dev/null 2>&1 || true
  docker rm -f $PG $REST >/dev/null 2>&1 || true
  docker run -d --name $PG --network $NET -e POSTGRES_PASSWORD=pgpw -p 127.0.0.1:54330:5432 pgvector/pgvector:pg16 >/dev/null
  for _ in $(seq 1 30); do docker exec $PG pg_isready -U postgres >/dev/null 2>&1 && break; sleep 2; done
  docker exec $PG psql -U postgres -q -c "create database $DB"
  for f in tests/sql/supabase_mock.sql supabase/migrations/*.sql; do
    docker exec -i $PG psql -U postgres -d $DB -v ON_ERROR_STOP=1 -q < "$f"
  done
  docker exec $PG psql -U postgres -d $DB -q -c "insert into auth.users(id,email) values ('$A','a@test.local'),('$B','b@test.local')"
  docker run -d --name $REST --network $NET -p 127.0.0.1:3002:3000 \
    -e PGRST_DB_URI="postgres://authenticator:authpw@$PG:5432/$DB" -e PGRST_DB_SCHEMAS=public -e PGRST_DB_ANON_ROLE=anon \
    -e PGRST_JWT_SECRET="$JWT_SECRET" postgrest/postgrest:v13.0.4 >/dev/null
  [ -f $PIDFILE ] && kill "$(cat $PIDFILE)" 2>/dev/null || true
  PROXY_PORT=54399 POSTGREST_URL=http://127.0.0.1:3002 nohup node tests/rls/local-proxy.mjs >/dev/null 2>&1 &
  echo $! > $PIDFILE
  sleep 3
  echo "audit_privileges rows (expect none):"; docker exec $PG psql -U postgres -d $DB -tAc "select * from public.audit_privileges()"
  echo "stack up. Run: eval \"\$(scripts/local-stack.sh env)\""
  ;;
env)
  JWT=$(node -e '
    const c=require("node:crypto"),b=(x)=>Buffer.from(x).toString("base64url");
    const h=b(JSON.stringify({alg:"HS256",typ:"JWT"})),p=b(JSON.stringify({role:"service_role",exp:Math.floor(Date.now()/1000)+86400}));
    console.log(h+"."+p+"."+c.createHmac("sha256",process.argv[1]).update(h+"."+p).digest("base64url"))' "$JWT_SECRET")
  echo "export SUPABASE_URL=http://127.0.0.1:54399 TEST_JWT_SECRET=$JWT_SECRET TEST_USER_A_ID=$A TEST_USER_B_ID=$B TEST_SERVICE_JWT=$JWT"
  ;;
down)
  [ -f $PIDFILE ] && kill "$(cat $PIDFILE)" 2>/dev/null || true; rm -f $PIDFILE
  docker rm -f $PG $REST >/dev/null 2>&1 || true
  docker network rm $NET >/dev/null 2>&1 || true
  echo "stack removed"
  ;;
*) echo "usage: $0 up|env|down"; exit 2 ;;
esac
