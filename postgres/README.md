# postgres 스택: PostgreSQL 고가용성 클러스터

Zalando Spilo 이미지(Patroni + PostgreSQL 18), etcd 3개, HAProxy, pgAdmin을 실행합니다.
스택 이름은 `postgres`입니다. DB 접속은 이 스택이 만드는 `postgres_client`, pgAdmin 웹 공개는 `edge_public`을 사용합니다.
HAProxy가 이전 중인 앱을 위해 `platform_default`에도 붙어 있으므로 `platform`과 `edge` 스택을 먼저 배포합니다. DB 손님용 `postgres_client`와 DB 멤버용 `postgres_backend`는
이 스택이 만듭니다([네트워크](#네트워크)).
`.env.example`의 필수 값을 Portainer 스택 환경 변수에 넣고 Git 연동 스택을 만들면
추가 작업 없이 클러스터가 구성됩니다. 필수 값이 비어 있으면 배포가 거부됩니다.

## 멤버 배치

| 멤버 | 기본 노드 | 역할 |
| --- | --- | --- |
| `etcd-a`, `pg-a` | `NOW_START` (A 지역) | 동기 복제 후보, 승격 우선순위 2 |
| `etcd-b`, `pg-b` | `Worker` (A 지역) | 동기 복제 후보, 승격 우선순위 2 |
| `etcd-c`, `pg-c` | `Backup` (B 지역) | 비동기 standby(`nosync`), 승격 우선순위 1 |

노드 hostname이 다르면 `POSTGRES_NODE_A`, `POSTGRES_NODE_B`, `POSTGRES_NODE_C`로 지정합니다.
데이터는 NFS가 아닌 노드 로컬 볼륨에 두며, 노드 간 복제는 Patroni가 담당합니다.

## 네트워크

DB에 닿는 길은 HAProxy 하나로 모읍니다. etcd(`:2379`)와 Patroni REST API(`:8008`)는 인증을 쓰지 않으므로
HAProxy 말고는 멤버에 닿지 못하게 합니다.

| 네트워크 | 만드는 곳 | 붙는 서비스 | 바깥 통신 |
| --- | --- | --- | --- |
| `platform_default` | `platform` 스택 | HAProxy(`barosteel` 이전 전까지) | 가능 |
| `postgres_client` | 이 스택 | HAProxy, pgAdmin, DB를 쓰는 서비스 | 불가(internal) |
| `postgres_backend` | 이 스택 | HAProxy, etcd·pg 멤버 | 불가(internal) |
| `edge_public` | `edge` 스택 | pgAdmin 웹 화면 | 가능 |

- DB를 쓰는 서비스는 `postgres_client`를 external로 추가 연결하고 `postgres_haproxy:5432`로 접속합니다.
  Config·Eureka 같은 앱 통신과 외부 통신은 원래 망을 그대로 씁니다. 현재 `bitwarden`, `grafana`, `chzzk`, `evergreen`의 coin이 연결합니다.
- `barosteel`은 여러 망에 붙으면 주소 선택에 실패하는 Hazelcast 세션을 걷어 낸 0.4.0이 배포된 뒤 옮깁니다.
  그때까지 HAProxy는 `platform_default`에도 남고, 두 망에 모두 붙은 서비스는 어느 쪽 주소로 접속해도 같은 HAProxy에 닿습니다.
  Portainer는 스택마다 따로 Git을 확인하므로, 이 스택이 망을 만드는 변경과 다른 스택이 그 망을 쓰는 변경은
  커밋을 나눠 이 스택이 먼저 배포되게 합니다.

etcd·pg 멤버는 `x-member-defaults`로 `postgres_backend` 하나에만 붙습니다. 멤버 콘솔(`patronictl`, `psql`)은
그대로 쓸 수 있지만, 다른 망의 일회성 컨테이너에서 멤버로 직접 접속할 수는 없습니다.

### 멤버의 망을 바꿀 때

멤버 6개는 서로 같은 망에 있어야 닿으므로 함께 바꾸며, 그동안 DB가 짧게 중단됩니다. 점검 시간에 진행합니다.
Spilo는 컨테이너의 overlay IP를 접속 주소로 쓰므로, 두 망에 동시에 붙여 단계적으로 옮기지 않습니다.

1. WAL-G 백업이 없으므로 `pg-*` 콘솔에서 `pg_dumpall`로 덤프를 받아 노드 밖에 보관합니다.
2. `patronictl -c /run/postgres.yml list`로 primary가 A 지역 멤버이고 standby가 모두 `streaming`인지 확인합니다.
3. `x-member-defaults`의 `networks`를 바꿔 배포합니다.
4. 같은 명령으로 세 멤버가 다시 `streaming`인지 확인하고, 앱과 pgAdmin의 접속을 확인합니다.
   primary가 `pg-c`로 바뀌었으면 [동작](#동작)의 `switchover`로 A 지역 멤버로 되돌립니다.

## 동작

- **첫 배포:** etcd가 정해진 멤버 목록으로 클러스터를 구성하고, 먼저 리더 키를 잡은 Patroni 멤버가
  DB를 초기화합니다. 나머지 멤버는 primary를 복제해 standby가 됩니다. 초기 primary가 `pg-c`가 되면
  아래 명령으로 A 지역 멤버로 전환합니다.
- **장애 전환:** primary가 응답하지 않으면 TTL(30초) 뒤 동기 standby를 승격합니다. 동기 모드에서는
  동기 standby만 자동 승격 대상이므로 A 지역 두 멤버가 모두 없으면 자동으로 승격하지 않습니다.
- **복귀:** 예전 primary는 `pg_rewind`로 되감아 standby로 합류합니다. 되감기에 실패하거나 타임라인이
  갈라지면 데이터를 지우고 새 primary에서 다시 복제합니다.
- **etcd 과반 상실:** `failsafe_mode`를 켜 두었으므로 Patroni 멤버끼리 서로 닿으면 primary를 유지합니다.
  A 지역 전체가 중단되는 경우처럼 과반과 멤버를 함께 잃으면 사람이 승격해야 합니다.
- **상태 검사:** etcd와 Patroni 멤버는 의도적으로 상태 검사를 사용하지 않습니다. healthy 이전 태스크가
  DNS에 나타나지 않아 클러스터 구성이 교착될 수 있고, 멤버 상태는 Patroni가 관리합니다.

클러스터 상태 확인과 수동 전환은 `pg-*` 컨테이너 콘솔에서 실행합니다.

```sh
patronictl -c /run/postgres.yml list
patronictl -c /run/postgres.yml switchover --candidate pg-b --force
```

## 애플리케이션 접속

애플리케이션은 `postgres_client`에서 `postgres_haproxy:5432`로 접속합니다.
아직 옮기지 않은 `barosteel`은 `platform_default`에서 같은 이름으로 접속합니다.
HAProxy는 매니저마다 하나씩 실행하고 Swarm VIP로 접근하며, 호스트 포트는 공개하지 않습니다.
각 멤버의 Patroni `:8008/primary`가 HTTP 200인 경우에만 해당 DB의 5432 포트로 연결합니다.
Docker DNS를 주기적으로 다시 조회하므로 멤버 재생성으로 IP가 바뀌어도 반영합니다.

```text
jdbc:postgresql://postgres_haproxy:5432/DB_NAME?targetServerType=primary&connectTimeout=3
```

primary가 바뀌면 헬스체크 반영 후 새 연결이 새 primary로 전달됩니다. 이전 primary로 향하는
연결은 종료하므로 앱의 연결 풀 재연결과 실패한 트랜잭션 처리가 필요합니다. primary가 없으면
replica로 우회하지 않고 연결에 실패합니다. 추가 환경 변수는 필요하지 않습니다.

Spilo 기본 `pg_hba`는 SSL 연결만 허용합니다. HAProxy는 TLS를 종료하지 않고 그대로 전달하며,
pgJDBC와 pgAdmin의 기본 `sslmode=prefer`로 접속됩니다.
DB와 계정은 pgAdmin이나 `psql`로 만듭니다. `platform_default`는 attachable 네트워크가 아니므로
`docker run --network`로는 붙을 수 없습니다. 일회성 작업은 `docker service create --network platform_default
--restart-condition none ...`으로 실행하거나 `pg-*` 컨테이너 콘솔의 `psql`을 사용합니다.

## pgAdmin

pgAdmin은 `https://pgadmin.nowstart.org`에서 **Synology SSO** 버튼으로 로그인하며, 모든 Synology 계정을 허용합니다.
DB 권한은 pgAdmin 계정이 아니라 접속한 PostgreSQL 롤이 정하므로, 사용자마다 롤을 따로 만들고 `postgres` 계정은 공유하지 않습니다.
Synology에 pgAdmin 전용 OIDC 앱을 등록하고 콜백을 `https://pgadmin.nowstart.org/oauth2/authorize`로 설정한 뒤
발급한 값을 `PGADMIN_SSO_CLIENT_ID`·`PGADMIN_SSO_CLIENT_SECRET`에 넣습니다.
`PGADMIN_EMAIL`·`PGADMIN_PASSWORD`는 SSO 장애에 대비한 비상용 내부 계정이며 SSO 계정과 합쳐지지 않습니다.
서버 목록에는 `primary (HAProxy)` 하나만 자동 등록되며, 복제 상태는 그 아래 Replica Nodes에서 확인합니다.
SSO 사용자는 서버 속성의 사용자명을 자신의 롤로 지정해 접속합니다.
SSO 사용자에게는 마스터 비밀번호를 묻지 않는 대신 DB 비밀번호를 저장하지 않고, LLM(AI) 기능은 외부 전송을 막기 위해 끕니다.
pgAdmin은 상태를 저장하지 않으므로 재시작하면 화면 설정과 직접 등록한 서버가 초기화됩니다.

## 남은 제약

- WAL-G 백업을 구성하지 않았습니다. 복제는 백업이 아니므로 별도 백업이 필요합니다.
- 세 멤버가 같은 이미지 태그를 사용하므로 이미지 업데이트 시 동시에 재시작되어 짧게 중단됩니다.
  Renovate는 Spilo와 etcd 업데이트를 자동 병합하지 않습니다.
- PostgreSQL 메이저 버전 변경은 `pg_upgrade`가 필요하므로 이미지 교체만으로 진행하지 않습니다.
- etcd 멤버 영구 교체(`etcdctl member remove/add`)는 수동으로 진행합니다.

## 애플리케이션 DB 추가

애플리케이션마다 전용 롤과 데이터베이스를 하나씩 만듭니다. PostgreSQL의 데이터베이스는 연결 단위로 분리되므로
다른 앱의 데이터뿐 아니라 테이블 이름도 보이지 않습니다. 한 데이터베이스 안에 앱별 스키마를 두는 방식은
앱 사이에 SQL 조인이 필요할 때만 사용합니다.
PostgreSQL 15부터 `public` 스키마의 소유자는 DB 소유자(`pg_database_owner`)이므로,
DB 소유자를 앱 롤로 지정하면 앱은 추가 설정 없이 `public`에 객체를 만듭니다.

pgAdmin Query Tool에서 `postgres` 계정으로 한 문장씩 실행합니다. `CREATE DATABASE`는 트랜잭션 안에서 실행할 수 없습니다.
Spilo는 `log_statement: 'ddl'`이 기본값이라 `CREATE ROLE ... PASSWORD`의 비밀번호가 CSV 로그에 평문으로 남으므로,
같은 세션에서 `SET log_statement = 'none';`을 먼저 실행합니다. 비밀번호는 `openssl rand -hex 24`로 만듭니다.

```sql
SET log_statement = 'none';
CREATE ROLE app_name LOGIN PASSWORD 'generated-password' CONNECTION LIMIT 20;
CREATE DATABASE app_name OWNER app_name;
REVOKE ALL ON DATABASE app_name FROM PUBLIC;
```

`REVOKE`는 다른 롤의 접속을 막으며, 소유자인 앱 롤은 영향을 받지 않습니다. 애플리케이션은 다음 주소로 접속합니다.

```text
jdbc:postgresql://postgres_haproxy:5432/app_name?targetServerType=primary&connectTimeout=3
```

개발자 조회 권한은 앱마다 그룹 롤을 만들어 부여합니다. 테이블 권한은 해당 DB에 접속한 뒤 부여하며,
앱 롤이 마이그레이션으로 나중에 만드는 테이블에도 적용되도록 `FOR ROLE`을 지정합니다.

```sql
CREATE ROLE app_name_read;
GRANT CONNECT ON DATABASE app_name TO app_name_read;
GRANT app_name_read TO developer_role;
-- app_name DB에 접속한 뒤 실행합니다.
GRANT USAGE ON SCHEMA public TO app_name_read;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO app_name_read;
ALTER DEFAULT PRIVILEGES FOR ROLE app_name IN SCHEMA public GRANT SELECT ON TABLES TO app_name_read;
```

- DB 소유자는 자기 DB를 삭제할 수 있습니다. 앱이 이 권한까지 갖지 않게 하려면 소유·마이그레이션 롤과 실행용 롤을 나눕니다.
- 개발자에게 `pg_read_all_data`를 부여하지 않습니다. 모든 DB에 적용되어 `postgres` DB의 Spilo 로그 테이블까지 읽을 수 있습니다.
- 모든 앱이 CPU, 메모리, 커넥션을 공유합니다. 앱별 커넥션 풀 크기의 합이 `max_connections`(`SHOW max_connections`)를
  넘지 않도록 `CONNECTION LIMIT`과 풀 크기를 맞춥니다.
