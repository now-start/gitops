# Grafana PostgreSQL 이전과 NFS 제거 절차

`grafana` 스택의 Grafana DB를 NFS 위의 SQLite(`/volume1/docker/grafana/grafana/data/grafana.db`)에서
Patroni PostgreSQL의 `grafana` DB로 옮기고, NFS 볼륨을 노드 로컬 볼륨으로 바꾸는 절차입니다.
같은 작업에서 SSO 버튼과 함께 로컬 관리자 `grafana-admin`의 로그인 폼을 엽니다.
이전이 끝나면 Grafana는 NFS 없이 A 지역 매니저(NOW_START, Worker) 어디서든 같은 대시보드로 뜨고,
Synology SSO가 멈춰도 `grafana-admin`으로 로그인할 수 있습니다.

| `/data` 항목 | 이전 후 |
| --- | --- |
| `grafana/data/grafana.db`: 대시보드, 폴더, 알림 규칙, 연락처, 사용자 | PostgreSQL `grafana` DB로 옮깁니다. |
| `prometheus`, `loki`, `tempo`, `pyroscope`: 메트릭, 로그, 트레이스, 프로파일 | 옮기지 않습니다. 노드 로컬 볼륨 `grafana_telemetry_data`에 새로 쌓이고, 다른 노드로 옮겨 가면 그 노드에서 다시 쌓입니다. |
| `grafana/plugins` | 노드 로컬 볼륨에 둡니다. 화면에서 설치한 플러그인은 `GF_PLUGINS_PREINSTALL`에 적어야 다른 노드에서도 설치됩니다. |

Grafana는 SQLite에서 PostgreSQL로 옮기는 공식 도구를 제공하지 않습니다. Grafana가 만든 PostgreSQL 스키마에
[pgloader](https://pgloader.readthedocs.io/)로 데이터만 채우고, 테이블별 행 수를 비교해 확인합니다.
원본 `grafana.db`는 바꾸지 않으므로 실패하면 되돌리고 다시 진행합니다.

## 진행 순서

4단계에서 Grafana를 멈추고 8단계에서 다시 띄우므로 그동안 대시보드를 열 수 없고, 앱이 보내는 텔레메트리도 받지 못합니다.
5단계에서는 스키마를 만들려고 빈 Grafana가 잠깐 뜹니다.

GitOps 변경은 먼저 머지해도 됩니다. Portainer에 `GRAFANA_DB_PASSWORD`·`GRAFANA_ADMIN_PASSWORD`가 아직 없으므로
자동 배포는 필수 변수 오류로 거부되고, 기존 서비스가 NFS의 SQLite를 쓰는 그대로 계속 실행됩니다. 변수는 5단계에서 넣습니다.

## 1. DB와 롤 만들기

[PostgreSQL 애플리케이션 DB 추가](../README.md#postgresql-애플리케이션-db-추가)와 같이
pgAdmin Query Tool에서 `postgres` 계정으로 한 문장씩 실행합니다.
비밀번호는 `openssl rand -hex 24`로 만듭니다. 5단계의 `GRAFANA_DB_PASSWORD`와 6단계의 적재 파일에 씁니다.

```sql
SET log_statement = 'none';
CREATE ROLE grafana LOGIN PASSWORD 'generated-password' CONNECTION LIMIT 20;
CREATE DATABASE grafana OWNER grafana;
REVOKE ALL ON DATABASE grafana FROM PUBLIC;
```

compose는 연결 풀을 `GF_DATABASE_MAX_OPEN_CONN=10`으로 제한하므로 `CONNECTION LIMIT 20` 안에 들어갑니다.

## 2. 로컬 관리자 계정 정리하기

로그인 폼이 닫혀 있던 동안 로컬 `admin` 계정은 쓰이지 않았으므로 설치할 때의 기본 비밀번호 `admin`이 남아 있을 수 있습니다.
Grafana의 API 기본 인증(basic auth)은 로그인 폼과 별개로 기본값이 켜짐이라, 비밀번호가 기본값이었다면 그동안에도
`admin:admin`으로 API를 쓸 수 있었습니다. 로그인 폼을 열기 전에 이름과 비밀번호를 바꿉니다.
이 DB가 그대로 PostgreSQL로 옮겨지므로 지금 바꾼 값이 이전 후에도 쓰입니다.

1. `openssl rand -hex 24`로 비밀번호를 만들어 보관합니다. 5단계의 `GRAFANA_ADMIN_PASSWORD`에도 같은 값을 넣습니다.
2. 지금 Grafana에 SSO 관리자(`administrators` 그룹)로 로그인해 `https://grafana.nowstart.org/admin/users`를 엽니다.
3. `admin`의 마지막 활동 시각을 확인합니다. 쓴 적이 없는데 최근 활동이 있으면 이전을 멈추고 먼저 조사합니다.
4. `admin`을 열어 사용자명을 `grafana-admin`으로, 비밀번호를 1번 값으로 바꿉니다.
   이메일은 Synology 사용자의 이메일과 겹치지 않게 둡니다(기본값 `admin@localhost`).

로컬 관리자는 SSO 계정과 따로 둡니다. 대시보드와 알림 규칙은 사용자가 아니라 조직에 속하므로 두 계정이 같은 내용을 봅니다.
계정별로 다른 것은 즐겨찾기, 홈 대시보드 같은 개인 설정뿐입니다.

- SSO로 만든 계정에는 비밀번호를 줄 수 없습니다. SSO가 켜져 있으면 Grafana가 외부 계정의 비밀번호 변경을 거부합니다.
- Generic OAuth는 이름으로 기존 계정을 찾지 않습니다. 로컬 계정의 사용자명이나 이메일이 Synology 사용자와 같으면
  합쳐지지 않고, 그 사용자의 SSO 첫 로그인이 계정 생성 충돌로 실패합니다.
- 이메일로 합치는 `oauth_allow_insecure_email_lookup`은 켜지 않습니다. Synology 사용자가 자기 이메일을 다른 사람의 것으로 바꾸면
  그 사람의 Grafana 계정으로 들어올 수 있습니다.

## 3. GitOps 반영하기

이 변경을 `main`에 머지합니다. 자동 배포가 거부되어 기존 서비스가 그대로인지 확인합니다.

```sh
docker service ps grafana_grafana
```

## 4. Grafana 멈추고 SQLite 복사하기

매니저에서 서비스를 멈춥니다. 실행 중(`Running`)인 태스크가 없어야 합니다.

```sh
docker service scale grafana_grafana=0
docker service ps grafana_grafana
```

NOW_START에서 접근 권한을 제한한 작업 폴더에 DB를 복사합니다. 원본은 그대로 롤백 지점이 됩니다.

```sh
install -d -m 700 /volume1/docker/grafana-migrate
cp /volume1/docker/grafana/grafana/data/grafana.db /volume1/docker/grafana-migrate/
```

복사본을 검사하고 테이블별 행 수를 기록합니다. 마이그레이션 기록 테이블(`migration_log`, `*_migration_log`)은
Grafana가 PostgreSQL에 따로 만들므로 옮기지도 세지도 않습니다.

```sh
docker run --rm -i -v /volume1/docker/grafana-migrate:/m alpine:3.22 sh -e <<'EOF' | tee /volume1/docker/grafana-migrate/sqlite-counts.txt
apk add --no-cache sqlite >/dev/null
sqlite3 /m/grafana.db 'PRAGMA integrity_check;' >&2
sqlite3 /m/grafana.db "SELECT 'SELECT ''' || name || ''', count(*) FROM \"' || name || '\";' FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '%migration_log' ORDER BY name;" | sqlite3 -separator ' ' /m/grafana.db
EOF
```

처음에 `ok`가 나오고, 이어서 `테이블 행수` 목록이 나와야 합니다. `dashboard`, `alert_rule`, `user` 행 수가 화면에서 보던 것과 맞는지 봅니다.

## 5. 새 구성으로 스키마 만들기

Portainer의 `grafana` 스택에 변수를 넣고 다시 배포합니다. 복제본이 1개로 돌아옵니다.

- `GRAFANA_DB_PASSWORD`: 1단계의 DB 비밀번호
- `GRAFANA_ADMIN_PASSWORD`: 2단계의 관리자 비밀번호

Grafana가 빈 `grafana` DB에 스키마를 만들고, 기본 조직과 `grafana-admin`을 만듭니다.
태스크가 healthy가 되고 로그에 마이그레이션 오류가 없는지 확인한 뒤 바로 멈춥니다.
그 사이 SSO로 로그인해 생긴 계정은 6단계에서 지워지므로 이 화면에서는 아무것도 만들지 않습니다.

```sh
docker service ps grafana_grafana
docker service logs grafana_grafana 2>&1 | grep -i -E 'migrat|error' | tail -20
docker service scale grafana_grafana=0
```

## 6. pgloader로 데이터 채우기

NOW_START의 작업 폴더에 적재 파일을 씁니다. 파일에 DB 비밀번호가 들어갑니다.

```sh
umask 077
vi /volume1/docker/grafana-migrate/grafana.load
```

`truncate`가 5단계에서 Grafana가 넣은 행을 비우고 SQLite의 행으로 채웁니다. 마이그레이션 기록 테이블은 PostgreSQL 것을 그대로 둡니다.
Grafana는 이 기록을 보고 실행할 마이그레이션을 정하므로, 5단계에서 이 DB에 실제로 실행한 기록이 남아 있어야 합니다.

```text
load database
     from sqlite:///m/grafana.db
     into postgresql://grafana:generated-password@postgres_haproxy:5432/grafana?sslmode=require
     WITH data only, truncate, reset sequences
     EXCLUDING TABLE NAMES LIKE '%migration_log'
;
```

bind mount 경로가 NOW_START에만 있으므로 그 노드에 고정한 일회성 서비스로 실행합니다.

```sh
docker service create --name grafana-pgloader --restart-condition none \
  --constraint node.hostname==NOW_START \
  --network platform_default \
  --mount type=bind,source=/volume1/docker/grafana-migrate,target=/m \
  ghcr.io/dimitri/pgloader:3.6.9 pgloader /m/grafana.load
docker service logs -f grafana-pgloader
```

경고는 나올 수 있지만 마지막 요약의 `errors` 열이 모두 0이어야 합니다. 확인 후 서비스를 지웁니다.

```sh
docker service rm grafana-pgloader
```

접속이나 형 변환에서 실패하면 여기서 멈추고, 3단계 변경을 되돌린 뒤 다시 배포해 기존 SQLite로 돌아갑니다.

## 7. 적재 결과 확인하기

pgAdmin Query Tool에서 `grafana` DB로 바꿔 4단계의 `sqlite-counts.txt`와 비교합니다. 모든 테이블의 행 수가 같아야 합니다.

```sql
SELECT table_name,
       (xpath('/row/c/text()',
              query_to_xml(format('SELECT count(*) AS c FROM public.%I', table_name), false, true, '')))[1]::text::bigint AS rows
FROM information_schema.tables
WHERE table_schema = 'public'
  AND table_type = 'BASE TABLE'
  AND table_name NOT LIKE '%migration_log'
ORDER BY table_name;
```

## 8. 다시 띄우고 확인하기

```sh
docker service scale grafana_grafana=1
```

- 태스크가 NOW_START나 Worker에서 실행되고, 시작 유예 5분 안에 healthy가 되는지 확인합니다.
- 아래 출력에 NFS 옵션(`type: nfs`)이 없고 `grafana_telemetry_data`만 보이는지 확인합니다.

  ```sh
  docker service inspect grafana_grafana --format '{{json .Spec.TaskTemplate.ContainerSpec.Mounts}}'
  ```

- 사생활 보호 창에서 `https://grafana.nowstart.org/login`에 로그인 폼과 SSO 버튼이 함께 보이고,
  `grafana-admin`과 2단계 비밀번호, SSO 둘 다 로그인되는지 확인합니다.
- 대시보드, 폴더, 알림 규칙, 연락처가 그대로인지 확인합니다. 연락처의 테스트 전송으로 SMTP 알림도 확인합니다.
- 앱의 메트릭·로그·트레이스가 새로 들어오는지 확인합니다. 전환 전 기록은 옮기지 않았으므로 보이지 않습니다.

## 롤백

- 변경을 되돌리고 Portainer에서 다시 배포하면 NFS 볼륨과 원래 `grafana.db`로 돌아갑니다. 로그인 폼도 다시 닫힙니다.
  이전 작업은 원본을 바꾸지 않습니다. 2단계의 사용자명·비밀번호 변경은 원본에 남습니다.
- 전환 뒤 바꾼 대시보드와 알림 규칙은 PostgreSQL에만 있으므로 롤백하면 사라집니다. 문제가 있으면 전환 직후에 판단합니다.
- 안정될 때까지 `/volume1/docker/grafana`를 지우지 않습니다.

## 정리

안정된 뒤 다음을 정리합니다.

- NOW_START의 작업 폴더를 지웁니다. DB 복사본과 비밀번호가 든 적재 파일이 있습니다.

  ```sh
  rm -rf /volume1/docker/grafana-migrate
  ```

- 예전 볼륨을 지웁니다. 매니저 노드마다 `docker volume ls`로 `grafana_grafana_data`를 찾아 `docker volume rm`으로 지웁니다.
  NFS 정의만 담은 볼륨이라 NAS의 파일은 지워지지 않습니다.
- NAS의 `/volume1/docker/grafana`는 보관 기간이 지나면 정리합니다.

## 남은 제약

- Grafana가 다른 노드로 옮겨 가면 텔레메트리는 그 노드에서 새로 쌓입니다. 노드 장애뿐 아니라 이미지 업데이트로 다시 배치될 때도 옮겨 갈 수 있습니다.
  이전 노드의 `grafana_telemetry_data`는 그대로 남습니다. 이미지의 Loki 설정에 보존 기간이 없어 로그가 계속 쌓이므로,
  Grafana가 돌지 않는 노드의 볼륨은 지웁니다.
- Worker의 사용 가능 메모리는 약 4.3G라 Grafana가 한도 2.5G 가까이 쓰면 다른 서비스의 여유가 줄어듭니다.
- NOW_START와 Worker가 모두 멈추면 Grafana도 멈춥니다. Backup은 B 지역이라 배치 대상에서 뺐습니다.
- Patroni 장애 전환 중에는 DB 연결이 끊겨 잠시 화면과 알림 평가가 실패합니다.
  `postgres` 스택 이미지 업데이트로 세 멤버가 함께 재시작할 때도 짧게 중단됩니다.
- PostgreSQL 복제는 백업이 아닙니다. `postgres` 스택에는 아직 WAL-G 백업이 없으므로 Grafana DB도 따로 백업되지 않습니다.
- `GRAFANA_ADMIN_PASSWORD`는 DB에 사용자가 하나도 없을 때만 쓰입니다. 화면에서 `grafana-admin` 비밀번호를 바꾸면 Portainer 값도 같이 바꿔 둡니다.
