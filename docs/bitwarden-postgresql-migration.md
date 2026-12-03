# Bitwarden PostgreSQL 이전 절차

`bitwarden` 스택의 Vaultwarden 금고 DB를 NFS 위의 SQLite(`/volume1/docker/bitwarden/db.sqlite3`)에서
Patroni PostgreSQL의 `bitwarden` DB로 옮기는 절차입니다.
[Vaultwarden 위키의 SQLite → PostgreSQL 절차](https://github.com/dani-garcia/vaultwarden/wiki/Using-the-PostgreSQL-Backend)를
이 클러스터에 맞춘 것입니다. 위키는 이 방법을 지원 대상이 아니라고(unsupported) 밝히고
PostgreSQL 16·Vaultwarden 1.34.3에서만 시험했으므로, 반드시 백업을 먼저 만들고 진행합니다.

이전 후에도 첨부 파일, Send 파일, `rsa_key`, 아이콘 캐시는 `/data`(NFS)에 남습니다.
이 작업만으로 NOW_START NFS 의존이 없어지지는 않습니다.

## 진행 순서

3단계에서 Vaultwarden을 멈추고 7단계에서 다시 띄우므로 그동안 접속할 수 없습니다.

GitOps 변경(`DATABASE_URL`, `platform_default` 연결)은 6단계까지 끝난 뒤 7단계에서 반영합니다.
먼저 반영하면 Vaultwarden이 빈 DB로 시작해 그 사이 SSO 첫 로그인이 새 계정을 만들 수 있고,
뒤이은 데이터 적재(`data only`)가 그 행과 충돌합니다.

## 1. DB와 롤 만들기

[PostgreSQL 애플리케이션 DB 추가](../README.md#postgresql-애플리케이션-db-추가)와 같이
pgAdmin Query Tool에서 `postgres` 계정으로 한 문장씩 실행합니다.
비밀번호는 `openssl rand -hex 24`로 만듭니다. hex 문자만 쓰므로 접속 URL에서 인코딩할 필요가 없습니다.

```sql
SET log_statement = 'none';
CREATE ROLE bitwarden LOGIN PASSWORD 'generated-password' CONNECTION LIMIT 20;
CREATE DATABASE bitwarden OWNER bitwarden;
REVOKE ALL ON DATABASE bitwarden FROM PUBLIC;
```

Vaultwarden의 기본 연결 풀은 10개(`DATABASE_MAX_CONNS`)라서 `CONNECTION LIMIT 20` 안에 들어갑니다.

compose는 사용자와 비밀번호를 뺀 주소를 `DATABASE_URL`로 씁니다. libpq가 빠진 값을 환경 변수에서 읽으므로
사용자는 `PGUSER=bitwarden`, 비밀번호는 Portainer 변수 `BITWARDEN_DB_PASSWORD`를 받은 `PGPASSWORD`로 넘깁니다.
Spilo는 SSL 연결만 받으므로 `sslmode=require`를 붙입니다.

```text
postgresql://postgres_haproxy:5432/bitwarden?sslmode=require
```

## 2. 빈 DB에 스키마 만들기

compose와 같은 이미지 태그로 Vaultwarden을 한 번 띄워 마이그레이션이 스키마를 만들게 합니다.
`platform_default`는 attachable 네트워크가 아니므로 일회성 서비스로 실행합니다.
Vaultwarden은 영구 볼륨 없이 시작하면 종료하므로 `I_REALLY_WANT_VOLATILE_STORAGE=true`를 줍니다.
이 인스턴스의 `/data`는 컨테이너 안에만 있다가 서비스와 함께 사라집니다.

```sh
docker service create --name bitwarden-schema --restart-condition none \
  --network platform_default \
  -e I_REALLY_WANT_VOLATILE_STORAGE=true \
  -e 'DATABASE_URL=postgresql://postgres_haproxy:5432/bitwarden?sslmode=require' \
  -e PGUSER=bitwarden -e PGPASSWORD=generated-password \
  vaultwarden/server:1.37.5
docker service logs -f bitwarden-schema
```

로그에 `Rocket has launched`가 나오면 스키마가 만들어진 것입니다. 다른 작업은 하지 않고 바로 지웁니다.
서비스 정의에 비밀번호가 남으므로 오래 두지 않습니다.

```sh
docker service rm bitwarden-schema
```

## 3. 기존 Vaultwarden 멈추고 백업하기

매니저에서 서비스를 멈춥니다.

```sh
docker service scale bitwarden_bitwarden=0
```

NOW_START에서 데이터 폴더 전체를 백업합니다. DB, `rsa_key`, 첨부 파일이 모두 들어 있습니다.

```sh
umask 077
tar -czf /volume1/docker/bitwarden-backup-$(date +%Y%m%d%H%M).tar.gz -C /volume1/docker bitwarden
```

## 4. SQLite WAL 끄고 행 수 기록하기

위키는 적재 전에 원본 SQLite의 WAL을 끄도록 합니다. Vaultwarden 1.37.5는 WAL을 기본으로 켭니다(`ENABLE_DB_WAL=true`).
NOW_START에서 실행하며, 6단계 검증에 쓸 행 수도 함께 기록합니다.

```sh
docker run --rm -v /volume1/docker/bitwarden:/vw alpine:3.22 sh -ec '
  apk add --no-cache sqlite >/dev/null
  sqlite3 /vw/db.sqlite3 "PRAGMA journal_mode=delete;"
  for t in users ciphers folders organizations attachments; do
    printf "%s %s\n" "$t" "$(sqlite3 /vw/db.sqlite3 "SELECT count(*) FROM $t;")"
  done'
```

첫 줄이 `delete`이고 `db.sqlite3-wal`, `db.sqlite3-shm` 파일이 남아 있지 않아야 합니다.

## 5. pgloader로 데이터 적재하기

NOW_START에 접근 권한을 제한한 작업 폴더를 만들고 적재 파일을 씁니다. 파일에 비밀번호가 들어갑니다.

```sh
install -d -m 700 /volume1/docker/bitwarden-migrate
umask 077
vi /volume1/docker/bitwarden-migrate/bitwarden.load
```

적재 파일은 위키와 같고 원본 경로와 접속 주소만 바꿉니다. pgloader에는 위키 형식대로 사용자와 비밀번호를 URL에 넣습니다.
`ALTER SCHEMA 'bitwarden'` 줄도 위키 그대로 둡니다.

```text
load database
     from sqlite:///vw/db.sqlite3
     into postgresql://bitwarden:generated-password@postgres_haproxy:5432/bitwarden?sslmode=require
     WITH data only, include no drop, reset sequences
     EXCLUDING TABLE NAMES LIKE '__diesel_schema_migrations'
     ALTER SCHEMA 'bitwarden' RENAME TO 'public'
;
```

bind mount 경로가 NOW_START에만 있으므로 그 노드에 고정한 일회성 서비스로 실행합니다.
위키가 최신 3.x를 요구하므로 `ghcr.io/dimitri/pgloader`의 최신 버전 태그 3.6.9를 씁니다.

```sh
docker service create --name bitwarden-pgloader --restart-condition none \
  --constraint node.hostname==NOW_START \
  --network platform_default \
  --mount type=bind,source=/volume1/docker/bitwarden,target=/vw \
  --mount type=bind,source=/volume1/docker/bitwarden-migrate,target=/migrate \
  ghcr.io/dimitri/pgloader:3.6.9 pgloader /migrate/bitwarden.load
docker service logs -f bitwarden-pgloader
```

경고는 나올 수 있지만 마지막 요약에 오류가 없어야 합니다. 확인 후 서비스와 작업 폴더를 지웁니다.

```sh
docker service rm bitwarden-pgloader
rm -rf /volume1/docker/bitwarden-migrate
```

인증 방식이나 SSL 때문에 접속에서 실패하면 여기서 멈추고
`docker service scale bitwarden_bitwarden=1`로 기존 SQLite 그대로 되돌립니다.

## 6. 적재 결과 확인하기

pgAdmin Query Tool에서 `bitwarden` DB로 바꿔 4단계에서 기록한 행 수와 비교합니다.

```sql
SELECT 'users', count(*) FROM users
UNION ALL SELECT 'ciphers', count(*) FROM ciphers
UNION ALL SELECT 'folders', count(*) FROM folders
UNION ALL SELECT 'organizations', count(*) FROM organizations
UNION ALL SELECT 'attachments', count(*) FROM attachments;
```

## 7. GitOps 반영하기

1. `DATABASE_URL`과 `platform_default` 연결을 담은 변경을 `main`에 머지합니다.
   Portainer에 `BITWARDEN_DB_PASSWORD`가 아직 없으므로 자동 배포는 필수 변수 오류로 거부되고, 서비스는 멈춘 상태로 남습니다.
2. Portainer의 `bitwarden` 스택에 `BITWARDEN_DB_PASSWORD`로 1단계의 비밀번호를 넣고 다시 배포합니다. 복제본이 1개로 돌아옵니다.
3. 다음을 확인합니다.
   - `docker service logs bitwarden_bitwarden`에 DB 오류가 없는지
   - 이메일·마스터 비밀번호 로그인과 SSO 로그인이 되는지
   - 항목, 폴더, 조직, 첨부 파일이 보이는지

머지 전에 Portainer 변수만 넣고 다시 배포하면 이전 compose로 SQLite에 다시 붙습니다.
그 뒤 저장한 항목은 PostgreSQL에 없으므로 순서를 지킵니다.

## 롤백

- 변경을 되돌리고 Portainer에서 다시 배포하면 원래 `db.sqlite3`로 돌아갑니다.
  이전 작업은 SQLite 데이터를 바꾸지 않습니다(WAL 설정만 바뀝니다).
- 전환 후 저장한 항목은 PostgreSQL에만 있으므로 롤백하면 사라집니다. 문제가 있으면 전환 직후에 판단합니다.
- 안정될 때까지 `db.sqlite3`와 3단계 백업을 지우지 않습니다.

## 남은 제약

- 첨부 파일, Send, `rsa_key`, 아이콘 캐시는 NFS에 남으므로 NOW_START가 멈추면 Vaultwarden도 멈춥니다.
  NFS까지 빼려면 첨부 파일용 다른 공유 저장소가 필요하고, `rsa_key`는 Portainer 변수에서 파일로 써 넣어야 합니다.
- Patroni 장애 전환 중에는 연결이 끊겨 잠시 요청이 실패합니다.
  `postgres` 스택 이미지 업데이트로 세 멤버가 함께 재시작할 때도 짧게 중단됩니다.
