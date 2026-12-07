# Bitwarden PostgreSQL 이전과 NFS 제거 절차

`bitwarden` 스택의 Vaultwarden 금고 DB를 NFS 위의 SQLite(`/volume1/docker/bitwarden/db.sqlite3`)에서
Patroni PostgreSQL의 `bitwarden` DB로 옮기는 절차입니다.
[Vaultwarden 위키의 SQLite → PostgreSQL 절차](https://github.com/dani-garcia/vaultwarden/wiki/Using-the-PostgreSQL-Backend)를
이 클러스터에 맞춘 것입니다. 위키는 이 방법을 지원 대상이 아니라고(unsupported) 밝히고
PostgreSQL 16·Vaultwarden 1.34.3에서만 시험했으므로, 반드시 백업을 먼저 만들고 진행합니다.

같은 작업에서 NFS 볼륨도 뺍니다. 이전이 끝나면 Vaultwarden은 NOW_START의 NFS를 쓰지 않습니다.

| `/data` 항목 | 이전 후 |
| --- | --- |
| 금고 DB(`db.sqlite3`) | PostgreSQL `bitwarden` DB |
| `rsa_key.pem` | Portainer 변수 `BITWARDEN_RSA_KEY_B64`를 받아 시작할 때마다 씁니다. 같은 키라 기존 로그인 세션이 유지됩니다. |
| 첨부 파일, 파일 Send | 업로드를 막습니다(`USER_ATTACHMENT_LIMIT`·`ORG_ATTACHMENT_LIMIT`·`USER_SEND_LIMIT` = 0). 공식 이미지에는 S3 저장 기능이 없습니다. |
| 아이콘 캐시, 임시 파일 | 노드마다 따로 생기는 로컬 볼륨 `bitwarden_cache`에 둡니다. 사라지면 다시 받습니다. |

**기존 첨부 파일이 있으면 이 절차로 옮길 수 없습니다.** 4단계에서 확인하고, 있으면 그 자리에서 멈춥니다.

## 진행 순서

3단계에서 Vaultwarden을 멈추고 7단계에서 다시 띄우므로 그동안 접속할 수 없습니다.

GitOps 변경(PostgreSQL 접속, `platform_default` 연결, NFS 볼륨 제거)은 6단계까지 끝난 뒤 7단계에서 반영합니다.
먼저 반영하면 Vaultwarden이 빈 DB로 시작해 그 사이 SSO 첫 로그인이 새 계정을 만들 수 있고,
뒤이은 데이터 적재(`data only`)가 그 행과 충돌합니다.

## 1. DB와 롤 만들기

[PostgreSQL 애플리케이션 DB 추가](../../postgres/README.md#애플리케이션-db-추가)와 같이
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
  done
  printf "file-sends %s\n" "$(sqlite3 /vw/db.sqlite3 "SELECT count(*) FROM sends WHERE atype = 1;")"'
```

첫 줄이 `delete`이고 `db.sqlite3-wal`, `db.sqlite3-shm` 파일이 남아 있지 않아야 합니다.

- `attachments`가 0이 아니면 **여기서 멈춥니다.** 이전 후에는 첨부 파일을 보관할 곳이 없습니다.
  `docker service scale bitwarden_bitwarden=1`로 되돌리고, 첨부 파일을 내려받아 다른 곳에 옮긴 뒤 항목에서 지우고 처음부터 다시 진행합니다.
- `file-sends`가 0이 아니면 그 파일 Send는 이전 후 열리지 않습니다. 텍스트 Send는 DB와 함께 옮겨집니다.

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

1. 이 변경을 `main`에 머지합니다.
   Portainer에 `BITWARDEN_DB_PASSWORD`·`BITWARDEN_RSA_KEY_B64`가 아직 없으므로 자동 배포는 필수 변수 오류로 거부되고,
   서비스는 멈춘 상태로 남습니다.
2. NOW_START에서 기존 서명 키를 한 줄 base64로 출력합니다. 출력이 곧 비밀값이므로 Portainer 외에는 붙여 넣지 않습니다.

   ```sh
   docker run --rm -v /volume1/docker/bitwarden:/vw:ro alpine:3.22 base64 -w0 /vw/rsa_key.pem
   ```

3. Portainer의 `bitwarden` 스택에 두 변수를 넣고 다시 배포합니다. 복제본이 1개로 돌아옵니다.
   - `BITWARDEN_DB_PASSWORD`: 1단계의 비밀번호
   - `BITWARDEN_RSA_KEY_B64`: 2번의 출력
4. 다음을 확인합니다.
   - `docker service logs bitwarden_bitwarden`에 DB·키 오류가 없는지
   - 이미 로그인한 기기가 다시 로그인하지 않고 동기화되는지(같은 서명 키가 들어갔다는 뜻입니다)
   - 이메일·마스터 비밀번호 로그인과 SSO 로그인이 되는지
   - 항목, 폴더, 조직이 보이는지
   - 아래 출력에 NFS 옵션이 없고 `bitwarden_bitwarden_cache`만 보이는지

   ```sh
   docker service inspect bitwarden_bitwarden --format '{{json .Spec.TaskTemplate.ContainerSpec.Mounts}}'
   ```

머지 전에 Portainer 변수만 넣고 다시 배포하면 이전 compose로 SQLite에 다시 붙습니다.
그 뒤 저장한 항목은 PostgreSQL에 없으므로 순서를 지킵니다.

## 롤백

- 변경을 되돌리고 Portainer에서 다시 배포하면 원래 `db.sqlite3`로 돌아갑니다.
  이전 작업은 SQLite 데이터를 바꾸지 않습니다(WAL 설정만 바뀝니다).
- 전환 후 저장한 항목은 PostgreSQL에만 있으므로 롤백하면 사라집니다. 문제가 있으면 전환 직후에 판단합니다.
- 되돌리면 NFS 볼륨 정의도 함께 돌아와 기존 `/volume1/docker/bitwarden`을 다시 씁니다.
- 안정될 때까지 `db.sqlite3`와 3단계 백업을 지우지 않습니다.

## 정리

안정된 뒤 다음을 정리합니다.

- 예전 볼륨을 지웁니다. 노드마다 `docker volume ls`로 `bitwarden_bitwarden_data`를 찾아 `docker volume rm`으로 지웁니다.
  NFS 정의만 담은 볼륨이라 NAS의 파일은 지워지지 않습니다.
- NAS의 `/volume1/docker/bitwarden`은 3단계 백업을 보관한 뒤 정리합니다.

## 남은 제약

- 첨부 파일과 파일 Send를 쓸 수 없습니다. 다시 쓰려면 S3 기능을 넣은 이미지를 직접 빌드해 S3 호환 저장소를 붙이거나,
  공유 볼륨을 다시 둬야 합니다.
- 아이콘 캐시는 노드마다 따로 쌓이므로 다른 노드로 옮겨 가면 아이콘을 다시 받습니다.
- `BITWARDEN_RSA_KEY_B64`를 바꾸면 모든 기기에서 다시 로그인해야 합니다.
- Patroni 장애 전환 중에는 연결이 끊겨 잠시 요청이 실패합니다.
  `postgres` 스택 이미지 업데이트로 세 멤버가 함께 재시작할 때도 짧게 중단됩니다.
