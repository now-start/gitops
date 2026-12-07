# Portainer GitOps 스택과 공통 CI

이 저장소는 Portainer가 동기화하는 Docker Swarm 스택과 Java/Python 애플리케이션의
공통 CI 워크플로우를 관리하는 기준 저장소입니다. 아래에 나열된 스택 디렉터리는
각각 독립적으로 배포됩니다.

## 애플리케이션 공통 CI

애플리케이션은 `now-start/gitops@main`의
`.github/workflows/reusable-java-app.yaml` 또는
`.github/workflows/reusable-python-app.yaml`을 호출합니다.
입력값, 시크릿, 호출 설정은 [공통 워크플로우 안내](docs/shared-workflows.md)와
`examples/`를 참고하세요.

풀 리퀘스트(PR)에서는 애플리케이션 테스트를 실행합니다. `main`에 푸시하면
새 버전 태그에 대해 불변 버전 이미지와 릴리스를 발행합니다. 태그는 있지만
릴리스가 없다면 기존 이미지를 검증한 뒤 재빌드 없이 누락된 릴리스를 복구합니다.
체크아웃 대상과 이미지·릴리스의 소유 저장소는 호출한 애플리케이션 저장소입니다.

`Validate Workflows`는 워크플로우, 테스트, 예제, Renovate 설정이 변경되면
actionlint와 기존 Bats 계약 테스트를 실행합니다. 로컬에서도
`bash tests/run_tests.sh`로 같은 검사를 실행할 수 있습니다
(actionlint, Bats, Ruby, jq 필요).
기존 `now-start/workflow` 저장소는 이관 호환성을 위해 보존하며,
새로 연결하는 애플리케이션은 이 저장소를 사용해야 합니다.

## 저장소 구성

| 스택 | Compose 경로 | 용도 | 의존성 |
| --- | --- | --- | --- |
| `portainer` | `portainer/docker-compose.yml` | Portainer CE 기반 Swarm 관리 | `edge_public`, Synology Docker 볼륨 경로, NFS |
| `grafana` | `grafana/docker-compose.yml` | Grafana LGTM 기반 관측·모니터링; [PostgreSQL 이전 절차](docs/grafana-postgresql-migration.md) | `platform_default`, `edge_public`, PostgreSQL `grafana` DB, 텔레메트리는 노드 로컬 디스크(NFS 사용 안 함) |
| `platform` | `platform/docker-compose.yml` | Config, Eureka, Admin, Gateway | 공통 overlay 생성, `edge_public` |
| `chzzk` | `chzzk/docker-compose.yml` | nyang-nyang-bot | `platform_default`, Config Server의 Google 키 JSON |
| `barosteel` | `barosteel/docker-compose.yml` | Barosteel 회원·견적·포인트 서비스; [배포 입력값](barosteel/README.md) | `platform_default`, 기존 DB 시크릿 |
| `postgres` | `postgres/docker-compose.yml` | Patroni 기반 PostgreSQL 18, HAProxy와 pgAdmin | `platform_default`, pgAdmin용 `edge_public`, 노드별 로컬 디스크(NFS 사용 안 함) |
| `edge` | `edge/docker-compose.yml` | Cloudflare Tunnel 커넥터, Traefik 내부 라우터, 조회 전용 Docker API 프록시 | Cloudflare 원격 관리 터널, 매니저 Docker 소켓; `edge_public` 생성 |
| `evergreen` | `evergreen/docker-compose.yml` | 로또·코인 서비스 | `platform_default` |
| `bitwarden` | `bitwarden/docker-compose.yml` | Vaultwarden; [PostgreSQL 이전 절차](docs/bitwarden-postgresql-migration.md) | `edge_public`, `platform_default`, PostgreSQL `bitwarden` DB(NFS 사용 안 함) |
| `flame` | `flame/docker-compose.yml` | Flame 대시보드 | `edge_public`, NFS |
| `renovate` | `renovate/docker-compose.yml` | 이미지 태그와 GitHub Actions 의존성을 갱신하는 자체 호스팅 Renovate | 없음 |

## 새 스택 템플릿

`_template/docker-compose.yml`은 어느 서비스에도 복사해 사용할 수 있는 Docker Swarm용
공통 기본형입니다. 종료 유예와 배포 정책은 앵커로 공유하고, 이미지·포트·환경변수·볼륨·
복제 수는 서비스에 맞게 지정합니다. 상태 검사는 검증된 명령이 있을 때만 활성화합니다.
네트워크는 MTU 1200의 overlay, 볼륨은 NFS v4 hard 마운트를 기본으로 제공합니다.
NFS 기본값은 `100.100.1.1:/volume1/docker/app`이며, `app`은 서비스별로 바꿉니다.
시간대와 Spring 상태 검사는 주석 처리한 `TZ`·`THC_PORT`·`THC_PATH` 예제로 제공합니다.
외부 네트워크와 사용자 권한은 서비스에 맞게 지정합니다.
복사·수정·검증 방법과 선택 항목은 [템플릿 안내](_template/README.md)를 참고하세요.

공통 정책은 상태 검사 시작 유예 시간 5분, 업데이트·롤백 감시 시간 5분,
태스크 간 교체 대기 10초, 업데이트 실패 시 자동 롤백, 재시작 조건 `any`를 사용합니다.
상태 검사 명령만 서비스별로 다르게 지정합니다. 이미지에 사용할 수 있는
검사 도구가 없는 스택도 상태 검사 없이 동일한 배포 정책을 사용합니다.

YAML은 Prettier 3.6.2 기본 형식과 LF 줄바꿈을 사용합니다.
여러 서비스에서 반복되는 배포 정책은 파일 상단의 `x-deploy-defaults`에,
반복되는 환경 변수는 `environment-defaults` 앵커에 모읍니다.
서로 다른 스택은 독립 배포되므로 다른 파일의 앵커에 의존하지 않습니다.

```bash
npx --yes prettier@3.6.2 --check '**/*.{yaml,yml}' '.github/**/*.yaml'
```

모든 서비스와 새 스택 템플릿의 종료 유예시간은 `stop_grace_period: 5m`입니다.
이 값은 `deploy`가 아닌 서비스 수준에 선언하며, 모든 스택은
파일별 `x-service-defaults`에서 상속합니다. 정상 종료를 최대 5분
기다린 뒤 강제 종료하며, 프로세스가 먼저 종료되면 즉시 다음 단계로 진행합니다.

대부분의 서비스는 복제 태스크 하나를 실행합니다. `platform` 스택의
`config`, `eureka`, `admin`, `gateway`는 global 모드를 사용하므로,
Swarm이 멀티플랫폼 이미지를 이용해 배치 가능한 모든 노드에 태스크를 하나씩 실행합니다.
`admin`은 Hazelcast로 인스턴스 이벤트를 공유합니다.

Eureka 2.5.0은 공유 오버레이 네트워크의 `tasks.platform_eureka`를 통해 개별 피어를
발견하고 10초마다 복제 대상 피어를 갱신합니다. 배치 가능한 노드를 추가해도
피어 URL을 수정할 필요가 없습니다. 클라이언트는
`http://eureka:8761/eureka/`를 계속 사용하며, 호스트 포트나 노드별 DNS 항목은
필요하지 않습니다. 설정된 태스크 DNS 이름과 일치하도록 스택 이름은
`platform`이어야 합니다. 서비스 탐색 설정은 Compose 환경 변수가 아닌
플랫폼 Config Server의 `config/eureka/eureka.yaml`에서 관리합니다.
이 Compose 변경을 배포하기 전에 플랫폼의 Eureka 2.5.0 이미지와
Config Server 설정을 먼저 발행해야 합니다.

배포 후에는 노드 추가·제거, 태스크 재시작(IP 변경), 공통 클라이언트 URL을 통한
서비스 등록으로 피어 탐색과 레지스트리의 일치 여부를 확인합니다.
각 태스크의 `/eureka/apps`를 직접 조회해 복제를 확인하세요.
Compose 검증만으로는 노드 간 DNS나 복제를 확인할 수 없습니다.
현재 업데이트 정책에는 애플리케이션 준비 상태 검사가 없으므로
업데이트 중 레지스트리에 중단 없이 접근할 수 있다고 보장하지 않습니다.

`evergreen` 스택에서는 `coin`만 `node.hostname == NOW_START`에 고정하고,
`lotto`는 공통 스케줄링 기본값을 유지합니다. 해당 노드를 사용할 수 없거나
drain 상태로 전환하면 `coin`은 다른 노드로 장애 조치할 수 없습니다.
노드의 외부 통신용 공인 IP가 Upbit API 키의 허용 목록에 있는지 확인하세요.
호스트 이름에 따른 배치만으로 고정 IP가 보장되지는 않습니다.

## 상태 검사

상태 검사(healthcheck)는 이미지에 검증된 검사 도구가 있을 때만 활성화합니다.
Vaultwarden과 Grafana는 내장 스크립트, Flame은 Node.js를 사용합니다.
Spring 빌드팩 기본 Tiny 이미지에는 셸이 없으므로 셸 기반 검사를 사용하지 않습니다.
`barosteel`, `platform`의 config/eureka/admin/gateway, `chzzk`의 냥냥봇,
`evergreen`의 lotto는 Paketo health-checker를 포함한 새 이미지로 교체한 뒤 검사합니다.
Lotto는 브라우저 실행에 필요한 Playwright run image를 유지합니다.
Python으로 작성된 `evergreen`의 coin은 Spring 빌드팩 적용 대상이 아닙니다.

검사 포트 8081과 `/actuator/health/readiness` 경로는 각 Spring 서비스의 Compose 환경 변수 `THC_PORT`, `THC_PATH`로 지정합니다.
GitOps는 `/workspace/health-check`를 직접 실행해 검사 때마다 launcher의 JVM 메모리 계산·인증서 초기화가 반복되지 않도록 합니다.
health-checker 빌드팩(`:latest`)과 `BP_HEALTH_CHECKER_ENABLED=true`는 [Java Docker 워크플로](.github/workflows/reusable-java-docker.yaml)가 `HEALTH_CHECKER_IMAGE`로 기본 제공하므로 앱 Gradle에는 두지 않습니다.
앱이 `buildpacks`를 직접 지정하면 그 목록이 기본값을 대신하므로 health-checker도 직접 포함해야 하며, health-checker가 없는 이미지는 push 전에 거부됩니다.
`BPE_DEFAULT_THC_PORT`·`BPE_DEFAULT_THC_PATH` 기본값은 사용하지 않습니다.
검사 대상 변경은 배포 환경의 `THC_PORT`, `THC_PATH`에서 관리합니다.
Spring Boot Admin용 Actuator HTTP/JMX 전체 노출 및 접근 허용, probes와 info 항목은 Platform의 공통 설정에서 관리합니다.

프로젝트 패치 버전 변경을 main에 반영하면 CI가 이미지를 발행하고, Renovate가 이 저장소의 이미지 태그를 갱신합니다.
Config Server 공통 설정과 새 이미지가 먼저 반영되고 Renovate의 태그 갱신이 적용된 뒤 배포해야 합니다.
현재 선언된 기존 태그가 이 변경을 포함한다는 뜻이 아니며, 그 전에는 변경된 Compose를 배포하지 마세요.

Admin은 `tasks.platform_admin`으로 Hazelcast 피어를 탐색하며, 중앙 설정의 `app.cluster.local-address=${HOSTNAME}`으로 Docker 호스트명의 overlay 주소를 사용합니다. 플랫폼·앱·Grafana는 `platform_default` overlay를 공유합니다. Gateway와 Grafana는 공개용 `edge_public`에도 연결합니다.

Lotto도 공통 시작 유예 5분을 상속합니다. 직접 검사 방식과 검사 간격 30초·제한 30초·연속 실패 3회, 업데이트·롤백 감시 5분은 유지합니다. 시작 유예 중 계속 실패하면 unhealthy 판정이 업데이트 감시 종료 이후에 발생할 수 있습니다.

## 공통 업데이트·롤백·재시작 정책

상시 서비스와 `_template`은 아래 값을 동일하게 사용한다. 운영 기동 시간을 측정한 최적값이 아닌 공통 시작 기준이다.

| 항목 | 공통값 | 의미 |
| --- | --- | --- |
| healthcheck | 30초 간격 / 30초 제한 / 연속 3회 실패 / 시작 유예 5분 | 검증된 검사 도구가 있는 서비스에 적용 |
| update_config | parallelism 1 / stop-first / failure_action rollback / monitor 5m / delay 10s | 한 개씩 교체, 다음 태스크 교체 전 10초 대기, 실패 시 이전 서비스 설정으로 복귀 |
| rollback_config | parallelism 1 / stop-first / failure_action pause / monitor 5m / delay 10s | 복구도 한 개씩, 다음 태스크 복구 전 10초 대기, 복구 실패 시 진행 중단 |
| restart_policy | condition any / delay 5s | 상시 서비스는 정상 종료·실패 후 다시 실행, 횟수 제한 없음 |

- `stop-first`는 공유 데이터·호스트 포트·단일 실행 작업의 중첩을 방지하는 공통값이다. replica 1개에서는 배포와 롤백 중 중단이 발생한다. `start-first`는 구·신 버전의 동시 실행과 자원 여유, 트래픽 전환을 별도로 검증해야 하므로 공통값으로 쓰지 않는다.
- `delay 10s`는 새 태스크가 healthy가 된 뒤 다음 태스크를 멈추기 전까지 기다리는 시간이다. 태스크가 여러 개인 서비스에서 새 태스크의 Eureka 등록이 Gateway에 전파되기 전에 남은 태스크가 내려가 모든 요청이 실패하는 구간을 막는다. Platform의 Eureka·Gateway 캐시 설정으로 줄인 전파 지연 최대 5초에 Eureka 피어 복제 지연 여유를 더한 값이며, Gateway 재시도 없이 이 구간을 막는 것을 전제로 한다. replica 1개 서비스의 중단 시간에는 영향이 없고, 태스크 수만큼 배포 시간이 늘어난다.
- 시작 유예는 실패 횟수만 유예하며, 그 안에 첫 성공이 발생하면 이후 실패는 집계된다. 검사 완료 후 30초 뒤에 다음 검사를 실행한다. 정상 운영 중 연속 실패 감지는 검사 소요 시간과 장애 발생 시점에 따라 대략 60~180초 걸릴 수 있다. 업데이트·롤백 감시 시간은 5분이며, 시작 유예와 검사 지연이 겹치면 실패 판정이 감시 종료 이후에 발생할 수 있다. `monitor`는 readiness 확인이나 트래픽 전환을 보장하지 않는다.
- 새 버전 태스크가 업데이트 감시 중 실패하면 롤백한다. 감시가 끝난 뒤 발생한 장애는 재시작 정책의 대상이며 항상 자동 롤백되는 것은 아니다. 롤백도 실패하면 롤백 진행이 멈추고 운영자 확인이 필요하다.
- 서비스 설정 롤백은 DB 마이그레이션·볼륨·외부 시스템 변경을 되돌리지 않는다. 데이터 형식이 바뀌는 업그레이드는 이전 이미지와의 호환성을 확인해야 한다.
- 헬스체크가 없는 서비스는 실행 중 응답 불능을 이 설정만으로 감지할 수 없다. PostgreSQL 스택의 etcd와 Patroni 멤버는 초기 클러스터 구성 교착을 피하기 위해 Docker healthcheck를 두지 않는다.
- 상시 서비스 재시작에 횟수 제한이 없으므로 반복 실패는 별도 모니터링이 필요하다. 재시작만으로 설정 오류가 해결되지는 않는다.

기준: [Docker 배포 설정](https://docs.docker.com/reference/compose-file/deploy/), [Docker HEALTHCHECK](https://docs.docker.com/reference/dockerfile/#healthcheck).

## Portainer GitOps

`barosteel` 정의는 별도로 준비되어 있으며, 첫 배포 전에 검증된 이미지와
암호화된 Config Server 설정이 필요합니다.
[배포 안내](barosteel/README.md)를 참고하세요.

1. `grafana`, `platform`, `chzzk`, `postgres`, `edge`, `evergreen`,
   `bitwarden`, `flame`을 Git 연동 스택으로 생성합니다.
   `portainer` 스택은 자체 업데이트 실패로 관리 기능까지 중단되지 않도록
   수동으로 관리합니다.
2. 브랜치는 `main`, 스택 이름은 디렉터리 이름, Compose 경로는 위 표의 경로를 사용합니다.
3. 각 `.env.example`의 변수에 해당하는 값을 Portainer 스택 환경 변수에 입력합니다.
   실제 `.env` 파일은 커밋하지 않습니다.
4. 최초 수동 배포를 완료하고 정상 동작을 확인합니다.
5. GitOps 자동 업데이트를 활성화하고 폴링 간격을 5분으로 설정합니다.
   애플리케이션 배포는 불변 이미지 태그 변경으로 수행하므로
   **Re-pull image and redeploy**(이미지 다시 받기 및 재배포)와
   **Force redeployment**(강제 재배포)는 비활성화합니다.

### PostgreSQL 고가용성 클러스터

`postgres` 스택은 Zalando Spilo 이미지(Patroni + PostgreSQL 18), etcd 3개, HAProxy, pgAdmin을 실행합니다.
스택 이름은 `postgres`입니다. DB는 `platform_default`, pgAdmin 웹 공개는 `edge_public`을 사용하므로
`platform`과 `edge` 스택을 먼저 배포합니다.
`.env.example`의 필수 값을 Portainer 스택 환경 변수에 넣고 Git 연동 스택을 만들면
추가 작업 없이 클러스터가 구성됩니다. 필수 값이 비어 있으면 배포가 거부됩니다.

| 멤버 | 기본 노드 | 역할 |
| --- | --- | --- |
| `etcd-a`, `pg-a` | `NOW_START` (A 지역) | 동기 복제 후보, 승격 우선순위 2 |
| `etcd-b`, `pg-b` | `Worker` (A 지역) | 동기 복제 후보, 승격 우선순위 2 |
| `etcd-c`, `pg-c` | `Backup` (B 지역) | 비동기 standby(`nosync`), 승격 우선순위 1 |

노드 hostname이 다르면 `POSTGRES_NODE_A`, `POSTGRES_NODE_B`, `POSTGRES_NODE_C`로 지정합니다.
데이터는 NFS가 아닌 노드 로컬 볼륨에 두며, 노드 간 복제는 Patroni가 담당합니다.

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

애플리케이션은 `platform_default`에서 `postgres_haproxy:5432`로 접속합니다.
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

pgAdmin은 `https://pgadmin.nowstart.org`에서 **Synology SSO** 버튼으로 로그인하며, 모든 Synology 계정을 허용합니다.
DB 권한은 pgAdmin 계정이 아니라 접속한 PostgreSQL 롤이 정하므로, 사용자마다 롤을 따로 만들고 `postgres` 계정은 공유하지 않습니다.
Synology에 pgAdmin 전용 OIDC 앱을 등록하고 콜백을 `https://pgadmin.nowstart.org/oauth2/authorize`로 설정한 뒤
발급한 값을 `PGADMIN_SSO_CLIENT_ID`·`PGADMIN_SSO_CLIENT_SECRET`에 넣습니다.
`PGADMIN_EMAIL`·`PGADMIN_PASSWORD`는 SSO 장애에 대비한 비상용 내부 계정이며 SSO 계정과 합쳐지지 않습니다.
서버 목록에는 `primary (HAProxy)` 하나만 자동 등록되며, 복제 상태는 그 아래 Replica Nodes에서 확인합니다.
SSO 사용자는 서버 속성의 사용자명을 자신의 롤로 지정해 접속합니다.
SSO 사용자에게는 마스터 비밀번호를 묻지 않는 대신 DB 비밀번호를 저장하지 않고, LLM(AI) 기능은 외부 전송을 막기 위해 끕니다.
pgAdmin은 상태를 저장하지 않으므로 재시작하면 화면 설정과 직접 등록한 서버가 초기화됩니다.

남은 제약은 다음과 같습니다.

- WAL-G 백업을 구성하지 않았습니다. 복제는 백업이 아니므로 별도 백업이 필요합니다.
- 세 멤버가 같은 이미지 태그를 사용하므로 이미지 업데이트 시 동시에 재시작되어 짧게 중단됩니다.
  Renovate는 Spilo와 etcd 업데이트를 자동 병합하지 않습니다.
- PostgreSQL 메이저 버전 변경은 `pg_upgrade`가 필요하므로 이미지 교체만으로 진행하지 않습니다.
- etcd 멤버 영구 교체(`etcdctl member remove/add`)는 수동으로 진행합니다.

### PostgreSQL 애플리케이션 DB 추가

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

### chzzk Google 서비스 계정 키

냥냥봇 5.9.12부터 `google.spreadsheet.key`는 파일 경로가 아니라 서비스 계정 JSON 본문입니다.
Config Server 저장소에는 JSON 전체를 기존 `/encrypt` API로 암호화한 `{cipher}` 값으로 저장합니다.
암호화 요청은 `Content-Type: text/plain`으로 보내고 본문에 `{plain}` 접두어를 붙입니다.
이는 JSON의 중괄호를 암호화 옵션 접두어로 해석하지 않게 합니다. 응답이 순수 암호문인지 확인하고 복호화 결과를 원본 JSON과 비교합니다.
앱은 복호화된 JSON을 메모리에서 읽으며 NFS 파일이나 Docker secret을 사용하지 않습니다.
원본 JSON과 복호화된 설정은 Git·로그에 남기지 않습니다.

전환 시 GitOps 폴링을 일시 중지하고 새 이미지 발행과 중앙 설정 변경을 준비합니다.
기존 5.9.11은 JSON을 읽지 못하고 5.9.12는 파일 경로를 읽지 못하므로,
냥냥봇을 중지한 뒤 중앙 설정을 반영하고 Config Server가 새 값을 제공하는지 확인한 후
5.9.12 Compose를 배포합니다. 정상 Google Sheets 동기화를 확인한 뒤 폴링을 재개합니다.
중앙 설정 저장소의 암호문이 Config Server에 반영되고 새 이미지가 발행되기 전에는 배포하지 않습니다.
롤백도 앱 버전과 중앙 설정 값을 함께 되돌리고 이전 Docker secret 마운트를 복구해야 합니다.
기존 `chzzk_google_sheet_key`는 전환 검증과 롤백 기간이 끝난 뒤 삭제합니다.

### Cloudflare Tunnel과 Traefik

`edge` 스택은 Cloudflare Tunnel 커넥터(`cloudflared`), 클러스터 내부 라우터(Traefik),
Traefik 전용 Docker API 프록시(`socket-proxy`)를 매니저마다 하나씩 실행합니다.
커넥터가 Cloudflare로 바깥 방향 연결을 만들므로 공유기 포트포워딩·DDNS 없이 외부 요청을 받고,
매니저 하나가 중단되어도 남은 커넥터로 요청이 들어옵니다. 세 서비스 모두 포트를 공개하지 않습니다.

```text
사용자 → Cloudflare 엣지(TLS) → cloudflared → Traefik → 서비스
                                  (edge_public)   │
                                                  ├─ edge_public: platform_gateway, grafana, portainer, bitwarden, flame, 이후 추가 서비스
                                                  └─ edge_socket(내부 전용): socket-proxy → 매니저 Docker 소켓
```

| 네트워크 | 연결 대상 | 용도 |
| --- | --- | --- |
| `edge_public` | cloudflared, Traefik, Portainer 서버, `edge` 뒤에 배포하는 공개 서비스 | 공개 서비스용. `edge` 스택이 이름을 고정해 생성 |
| `edge_socket` | Traefik, socket-proxy | 외부 연결이 없는 내부 전용 overlay |

- cloudflared는 `edge_public`에만 연결합니다. 데이터베이스 등 공개하지 않는 서비스에는 닿지 않습니다.
- Traefik은 Docker 소켓을 직접 마운트하지 않습니다. 소켓의 `:ro` 마운트는 API 쓰기 호출을 막지 못하므로,
  socket-proxy가 `GET`·`HEAD`만 통과시키고 Traefik swarm provider가 쓰는 버전·서비스·태스크·네트워크·노드
  조회만 허용합니다.
- 공개 서비스는 `edge_public`에 연결합니다. Portainer는 서버만 `edge_public`에 연결하고,
  각 노드의 Docker를 제어하는 agent는 `portainer_default`에만 둡니다.
- `platform`의 gateway와 `grafana`는 내부 통신용 `platform_default`를 유지하고 `edge_public`을 추가로 연결합니다.
  gateway는 HOSTNAME이 IPv4 두 개로 풀리므로 6.2.9부터 Config Server와 같은 대역의 주소를 골라 Hazelcast에
  사용하고 그 주소에만 바인딩합니다(platform 저장소 `docs/network-address-selection.md`).
- Traefik은 `edge_public`과 `edge_socket`에만 연결합니다. DB 등 `platform_default`의 내부 서비스에는 닿지 않고,
  `edge`는 다른 스택의 네트워크에 의존하지 않습니다.

처음 설정은 다음 순서로 진행합니다.

1. Cloudflare 대시보드 Networking → Tunnels에서 원격 관리 터널을 만들고, 설치 명령의 `--token` 뒤
   문자열을 `CLOUDFLARE_TUNNEL_TOKEN`에 넣습니다. 이미 사용 중인 터널의 토큰을 재사용해도 됩니다.
2. 다른 스택보다 먼저 `edge` 스택을 배포하고,
   터널 화면에서 커넥터가 매니저 수만큼 연결됐는지 확인합니다.
3. 터널 route는 `*.nowstart.org` → `HTTP` / `edge_traefik:80` 하나만 둡니다.
   호스트별 개별 route는 지우고 Traefik 라벨로 옮깁니다.
4. 같은 터널로 수동 생성한 임시 `cloudflared` 서비스가 있다면 `docker service rm cloudflared`로 제거합니다.
   임시 커넥터는 `edge_public`에 없어 Traefik에 닿지 못하므로 route를 바꾼 직후 제거합니다.

와일드카드 DNS는 다음을 확인합니다.

- 명시적 DNS 레코드는 와일드카드보다 우선합니다. 터널로 옮길 이름(`bitwarden`, `grafana`, `flame`,
  `portainer` 등)에 DDNS 주소를 가리키는 기존 A·CNAME 레코드가 있으면 지우거나 터널 대상 CNAME으로 바꿉니다.
- `mail`, `sso`, DSM·Photos 등 Synology 앱처럼 터널 Traefik으로 보내지 않을 이름은 명시적 레코드로 남깁니다.
- 기존 와일드카드 레코드(`*`)가 있으면 대시보드가 자동으로 바꾸지 않을 수 있으므로 터널 대상으로 직접 수정합니다.
- 라벨이 없는 이름으로 들어온 요청은 Traefik이 `404`로 응답합니다.

현재 Traefik으로 공개하는 서비스는 다음과 같습니다.

| 호스트 | 서비스 | Traefik 연결 네트워크 | 컨테이너 포트 |
| --- | --- | --- | --- |
| `spring.nowstart.org` | `platform_gateway` | `edge_public` | `8000` |
| `grafana.nowstart.org` | `grafana_grafana` | `edge_public` | `3000` |
| `portainer.nowstart.org` | `portainer_portainer` | `edge_public` | `9000`(HTTP) |
| `bitwarden.nowstart.org` | `bitwarden_bitwarden` | `edge_public` | `80` |
| `flame.nowstart.org` | `flame_flame` | `edge_public` | `5005` |
| `pgadmin.nowstart.org` | `postgres_pgadmin` | `edge_public` | `80` |
| `traefik.nowstart.org` | Traefik 관리 화면(`api@internal`) | 해당 없음 | 해당 없음 |

Traefik 관리 화면과 API는 `oauth2-proxy`의 ForwardAuth로 Synology SSO 인증을 거치며,
`administrators` 그룹만 접근할 수 있습니다. 로그인/콜백 경로인 `/oauth2/`만 인증 프록시로 직접 보냅니다.
인증 서비스 장애 시 대시보드 접근은 차단되며, 다른 서비스에는 이 미들웨어를 적용하지 않습니다.

Synology SSO에 등록한 OIDC 앱의 콜백 URL은 `https://traefik.nowstart.org/oauth2/callback`입니다.
`openid email groups` 범위를 사용하고, issuer·인증·토큰 주소는 모두 HTTPS입니다.
Synology는 `email_verified`를 제공하지 않아 이메일 검증 여부 검사는 생략하지만,
토큰 서명·issuer·nonce 검증과 `administrators` 그룹 검사는 유지합니다.

배포 전에 Portainer의 edge 환경 변수에 다음 값을 설정합니다.

- `OAUTH2_PROXY_CLIENT_ID`: 등록한 Synology OIDC 앱의 Client ID
- `OAUTH2_PROXY_CLIENT_SECRET`: 등록한 Synology OIDC 앱의 Client Secret
- `OAUTH2_PROXY_COOKIE_SECRET`: `openssl rand -base64 32 | tr '+/' '-_'`로 만든 쿠키 암호화 키. 모든 복제본에 같은 값을 사용합니다.

기존 `TRAEFIK_DASHBOARD_USERS`는 더 이상 사용하지 않습니다. 쿠키는 HTTPS 전용·HttpOnly이며,
`traefik.nowstart.org`에만 적용되고 1시간 후 만료됩니다. 쿠키 키 교체 시 기존 세션도 무효화됩니다.

배포 후 로그아웃 상태에서 `/dashboard/`와 `/api/overview`가 HTTPS SSO로 이동하는지,
관리자 로그인은 성공하고 비관리자는 거부되는지 확인합니다. SSO 로그인 전 과정 검증이 끝나기 전에는
전환 완료로 간주하지 않습니다.

새로 공개할 서비스는 `edge_public`에 연결하고 `deploy.labels`에 라벨 두 개를 답니다.
컨테이너 `labels`가 아닙니다. 라벨을 단 서비스는 곧바로 인터넷에 공개됩니다.

| 라벨 | 의미 |
| --- | --- |
| `traefik.enable=true` | 공개 대상으로 지정합니다. 이 라벨이 없는 서비스는 공개하지 않습니다. |
| `traefik.http.services.<스택 이름>.loadbalancer.server.port=<컨테이너 포트>` | 요청을 보낼 컨테이너 포트입니다. Swarm에서는 생략할 수 없습니다. |

- 호스트 이름은 Traefik 기본 규칙에 따라 `<스택 이름>.nowstart.org`가 되고, 진입점은 `web`을 씁니다.
  스택 이름은 Portainer 스택 이름이자 디렉터리 이름입니다.
- 다른 호스트 이름이 필요하거나 한 스택에서 서비스 두 개 이상을 공개하면 router rule 라벨을 추가합니다.
  예: ``traefik.http.routers.platform-gateway.rule=Host(`spring.nowstart.org`)``
- 서비스 이름(`<스택 이름>` 자리)은 모든 스택에서 겹치지 않아야 합니다. 같은 이름을 쓰면 서로 다른 서비스가
  하나의 부하 분산 대상으로 합쳐집니다.
- Traefik은 `edge_public`에만 연결하므로 공개할 서비스는 반드시 `edge_public`에 연결합니다.
  다른 네트워크를 가리키는 `traefik.swarm.network` 라벨은 쓰지 않습니다.

- `bitwarden`, `flame`처럼 서비스가 하나뿐인 스택은 스택 자체 네트워크 없이 `edge_public`을 기본 네트워크로 씁니다.
  `bitwarden`은 `postgres_haproxy`에 접속하려고 `platform_default`도 연결합니다.
- 앱과 DB처럼 내부 통신이 있는 스택은 기본 네트워크를 유지하고, 공개할 서비스에만 `edge_public`을 추가합니다.
  DB 등 공개하지 않는 서비스는 `edge_public`에 연결하지 않습니다.

서비스가 하나뿐인 스택(스택 이름 `app` → `app.nowstart.org`):

```yaml
services:
  app:
    deploy:
      labels:
        - traefik.enable=true
        - traefik.http.services.app.loadbalancer.server.port=8080

networks:
  default:
    external: true
    name: edge_public
```

내부 서비스가 함께 있는 스택:

```yaml
services:
  app:
    networks:
      - default
      - edge
    deploy:
      labels:
        - traefik.enable=true
        - traefik.http.services.app.loadbalancer.server.port=8080
  db:
    image: postgres:18

networks:
  default:
    driver: overlay
    driver_opts:
      com.docker.network.driver.mtu: "1200"
  edge:
    external: true
    name: edge_public
```

기존 `bitwarden_default`, `flame_default`는 두 스택을 이 구성으로 재배포한 뒤 남아 있으면
`docker network rm`으로 정리합니다.

`loadbalancer.server.port`는 컨테이너 내부 포트이며 생략할 수 없습니다. Traefik의 Swarm provider는
컨테이너 포트를 알아내지 못하므로 이 라벨이 없는 서비스는 건너뜁니다. 같은 이유로 `edge_public`에 연결만 하고
라벨 없이 자동 공개하는 방식은 쓰지 않으며, `traefik.enable=true`로 공개 대상을 명시합니다.

Traefik이 overlay로 직접 연결하므로 Traefik으로만 공개하는 서비스에는 `ports`가 필요 없습니다.
`bitwarden`, `flame`, `grafana`의 공개 포트는 제거했습니다. 호스트 IP와 포트로 직접 접속하던 경로도 함께
사라지므로 도메인으로 접속합니다. `portainer`의 `9443`은 edge 장애 때 Tailscale로 접속하는 비상 경로로 남깁니다.
`deploy.labels`만 바꾸면 태스크는 재시작되지 않지만, 네트워크나 공개 포트를 바꾸면 태스크가 다시 생성됩니다.

- 방문자 쪽 TLS는 Cloudflare Universal SSL이 처리하며 한 단계 서브도메인(`*.nowstart.org`)까지만 적용됩니다.
- Traefik은 `10.0.0.0/8`에서 온 `X-Forwarded-*`를 신뢰하므로 앱에 `X-Forwarded-Proto: https`가 전달됩니다.
  실제 클라이언트 IP는 `CF-Connecting-IP` 헤더로 받습니다.
- Traefik은 `web` 진입점에서 다른 헤더 이름의 별칭(`X_Forwarded_For` 등)으로 온 헤더를 지워 위조를 막습니다.
- Cloudflare 무료 플랜은 요청 본문을 100MB로 제한합니다.
- Portainer·pgAdmin 같은 관리 화면은 Cloudflare Access 등 인증을 앞에 두고 공개합니다.
- Traefik과 socket-proxy는 상태 검사를 사용하며 healthy 태스크만 요청을 받습니다.
  cloudflared는 이미지에 셸과 검사 도구가 없어 상태 검사를 두지 않습니다.

### Compose 경로 이전

이 저장소의 모든 스택과 템플릿은 `docker-compose.yml`을 사용합니다.
Portainer는 Git 연동 스택을 만들 때 지정한 Compose 경로를 저장하므로,
저장소의 파일 이름만 바꿔도 기존 스택의 경로가 자동으로 갱신되지는 않습니다.
이름 변경을 병합하기 전에 기존 Git 연동 스택의 폴링을 모두 일시 중지합니다.
병합 후 각 스택의 Compose 경로를 `STACK/compose.yaml`에서
`STACK/docker-compose.yml`로 바꿉니다.
설치된 Portainer 버전에서 경로 수정을 지원하지 않으면 환경 변수 값을 보관한 뒤
새 경로로 스택을 다시 생성합니다. 각 스택을 수동으로 가져와 재배포하고
안정적으로 동작하는지 확인한 후 폴링을 다시 활성화합니다.

`portainer` Compose 파일은 수동 업데이트 시 적용할, 검토된 목표 상태를 정의합니다.
Renovate가 버전 변경을 제안할 수 있지만 해당 변경이 자동으로 배포되지는 않습니다.

에이전트는 Swarm 역할별로 나뉩니다. `agent`는 매니저에서,
`agent-worker`는 워커에서 실행됩니다.
Portainer의 진입점은 `agent`이므로 Docker API 협상 버전은 매니저만을 기준으로
결정되며, 모든 노드가 해당 버전을 지원해야 합니다.
현재 매니저의 최대 API 버전은 1.43이고 최신 워커 엔진도 이를 지원하므로,
워커가 더 최신 엔진을 사용해도 환경 연결이 깨지지 않습니다.
두 에이전트 서비스는 항상 같은 이미지 태그를 사용해야 합니다.
모든 노드가 같은 Docker API 버전을 지원하면 하나의 `agent` 서비스로 통합합니다.

가변 태그(`latest`, `lts`)를 명시적 버전으로 처음 전환할 때는
영향받는 Portainer 스택의 자동 업데이트를 일시 중지합니다.
두 태그가 현재 같은 이미지 다이제스트를 가리켜도 이미지 문자열이 바뀌면
Swarm 태스크가 교체됩니다. 기준 버전 변경을 병합한 뒤 아래 의존 순서에 따라
스택을 하나씩 재배포·검증하고 폴링을 다시 활성화합니다.

`edge`는 다른 스택에 의존하지 않습니다. `portainer`·`platform`·`grafana`·`bitwarden`·`flame`은 `edge`가 만든
`edge_public`을, Grafana와 애플리케이션 스택은 플랫폼이 만든 `platform_default`를 사용하므로 다음 순서로 배포합니다.

1. `edge`
2. `portainer`(수동), `platform`
3. `grafana`, `postgres`
4. `barosteel`, `chzzk`, `evergreen`
5. `bitwarden`, `flame`

Portainer가 없는 새 클러스터에서는 `edge`, `portainer`를 매니저에서 `docker stack deploy`로 먼저 배포합니다.

운영 중인 클러스터에서 Traefik의 `platform_default` 연결을 없앨 때는 gateway 6.2.9와 `edge_public` 연결이 반영된
`platform`·`grafana`를 먼저 배포하고, 두 서비스의 태스크가 `edge_public`에 연결된 것을 확인한 뒤 `edge`를 재배포합니다.
순서가 바뀌면 그 사이 spring·grafana로 가는 요청이 실패합니다.

### `spring`에서 `platform`으로 이전

Portainer 스택 이름은 Swarm 서비스와 기본 네트워크 이름을 결정하므로,
이름 변경은 기존 스택을 그대로 갱신하는 작업이 아닙니다.
이름 변경을 병합하기 전에 `spring`, `chzzk`, `evergreen`의 GitOps 폴링을
비활성화하고 Portainer 환경 변수 값을 보관합니다. 병합 후에는 다음 순서로 진행합니다.

1. `chzzk`, `evergreen` 스택을 제거해 `spring_default` 사용을 해제합니다.
2. 기존 `spring` 스택을 제거합니다.
3. `platform/docker-compose.yml`로 `platform` 스택을 만들고 검증합니다.
4. `chzzk`, `evergreen`을 다시 만듭니다. 이제 `platform_default`에 연결됩니다.
5. 세 스택이 모두 안정적으로 동작하면 폴링을 다시 활성화합니다.

이전 중에는 의존 애플리케이션이 중단됩니다. 실패하면 이름 변경 커밋을 되돌리고
기존 의존 순서에 따라 스택을 다시 만듭니다.

스택 설정은 Git만을 기준으로 관리합니다. Portainer에서 직접 수정한 내용은
다음 Git 가져오기에서 덮어써지므로, 구조와 버전 변경은 이 저장소의 PR로 반영합니다.

## 이미지 버전 관리 책임

이미지 이름과 배포 태그는 Git으로 추적하는 각 `docker-compose.yml`에 직접 선언합니다.
이를 Portainer의 로컬 환경 변수로 옮기면 GitOps 검토에서 실행 버전을 확인할 수
없으므로 옮기지 않습니다.

애플리케이션 파이프라인은 불변 태그를 빌드·푸시하지만 운영 배포 버전을 선택하지는 않습니다.
Renovate가 더 최신 SemVer 이미지 태그를 감지하고 이 저장소의 해당 `image:`를 변경합니다.
변경이 `main`에 병합되면 Portainer가 폴링으로 감지해 변경된 Swarm 서비스만
순차적으로 업데이트합니다.

## Renovate 의존성 업데이트

`renovate` 스택에서 자체 호스팅 Renovate를 실행해 이 저장소를 주기적으로 검사합니다.
한 번의 실행이 끝나면 60초를 기다린 뒤 다음 검사를 시작합니다.
기존에 같은 Docker Compose 파일을 중복 관리하던 Mend 호스팅 Renovate 앱과
Dependabot을 대체합니다.

Docker Compose의 모든 이미지에는 자체 레지스트리 여부와 관계없이 같은 정책을 적용합니다.
마이너·패치 업데이트는 PR에서 `.github/workflows/validate-compose.yaml`이
모든 배포 대상 Compose 파일을 렌더링해 검증하면 자동으로 병합됩니다.
메이저 업데이트는 설정 변경이 함께 필요할 수 있으므로 담당자가 검토할 때까지 PR을 열어 둡니다.

`github-actions` 관리자는 `.github/workflows/`의 액션과 재사용 워크플로우 참조도
갱신합니다. Docker Compose와 마찬가지로 마이너·패치 업데이트는
`Validate Workflows`와 해당 변경에 필요한 검사를 통과하면 자동 병합됩니다.
메이저 업데이트와 다이제스트만 바뀌는 업데이트는 수동 검토·병합용 PR을 만듭니다.

Python 테스트의 uv 기본 버전과 워크플로 검사에 쓰는 actionlint 버전도 Renovate가 갱신합니다.
Java 빌드에 쓰는 Paketo 빌더와 health-checker 빌드팩의 태그와 인덱스 다이제스트는 같은 PR에서 갱신합니다.
`Validate Java Builder`는 두 이미지 모두 레지스트리의 태그가 고정된 다이제스트를 가리키고 Linux AMD64와 ARM64 이미지를 포함하는지 검사합니다.
빌더와 health-checker의 마이너·패치 업데이트도 CI 통과 후 Renovate가 자동 병합합니다.

`platformAutomerge`가 꺼져 있으므로 자동 병합 대상은 검사 통과 후 Renovate가 직접 병합합니다.
따라서 자동 병합은 PR을 만든 검사 회차가 아닌 다음 검사 회차에서 이루어지며,
60초 대기 간격으로 인해 대략 1분이 추가됩니다.

`_template`은 검사에서 제외합니다. 배포와 롤백 범위를 서비스 하나로 한정할 수 있도록
이미지 업데이트는 각각 독립적인 변경으로 유지합니다.
마이너·패치 업데이트의 병합 조건은 사람의 검토가 아닌 CI 통과입니다.
Portainer Agent와 Server의 호환성을 사람이 확인해야 한다면
해당 두 이미지를 자동 병합에서 제외하는 규칙을 추가하세요.
`postgres` 스택의 Spilo와 etcd는 세 멤버가 함께 재시작되므로 자동 병합에서 제외합니다.
Spilo 태그(`4.1-p2`)는 `-p` 뒤 숫자를 패치 버전으로 해석하도록 별도 버전 규칙을 사용합니다.

### Mend 앱에서 이전

이 저장소에 변경을 기록하는 Renovate는 하나만 있어야 하므로,
스택이 변경을 기록하기 전에 Mend 호스팅 앱을 제거해야 합니다.
Compose를 수정하지 않고 먼저 검증할 수 있도록 스택을 시험 실행 모드로 배포하는 대신
다음과 같이 일회성 컨테이너를 사용합니다.

```bash
docker run --rm \
  -e RENOVATE_TOKEN="$RENOVATE_TOKEN" \
  -e RENOVATE_PLATFORM=github \
  -e RENOVATE_REPOSITORIES=now-start/gitops \
  -e RENOVATE_AUTODISCOVER=false \
  -e RENOVATE_DRY_RUN=full \
  renovate/renovate:44.93.5
```

`Dependency extraction complete` 로그에 docker-compose 파일 수와 의존성 수가 표시되고,
설정 경고가 없는지 확인합니다. 그다음 이 저장소에 연결된 Mend 앱을 제거하고,
이후에 `renovate` 스택을 배포합니다.
앱이 남긴 PR은 작성 봇이 다르므로, 새로 만들지 않고 기존 PR을 이어서 관리하려면
한 번의 실행에 한해 `ignorePrAuthor: true`를 설정합니다.

간단한 동작 확인을 위해 실행할 때도 `RENOVATE_DRY_RUN`을 생략하지 마세요.
토큰이 있으면 실제로 브랜치를 푸시하고 PR을 생성합니다.

```text
애플리케이션 main → 테스트 → 이미지:{version} → 릴리스
                                  ↓
Renovate 검사 → PR → Compose 검증 → 자동 병합(마이너·패치)
                                → 담당자 검토·병합(메이저)
                                  ↓
Portainer 폴링 → Docker Swarm 순차 업데이트
```

전체 반영 시간은 일반적으로 10분 이내입니다. 반복 실행 루프는 매 실행이 끝난 뒤
60초를 기다리므로 실제 검사 간격은 실행 시간에 60초를 더한 값입니다.
마이너·패치 업데이트는 한 번의 검사로 PR을 만들고 이후 검사에서 병합하며,
그다음 Portainer가 5분 이내에 폴링합니다.
이는 일반적인 예상치일 뿐 최대 소요 시간을 보장하지 않습니다.
실행 지연, 재시도, 처리 대기, 검사 실패나 실행 실패가 있으면 더 오래 걸립니다.

배포에 실패하면 GitOps의 버전 변경 커밋을 되돌립니다.
Swarm의 `failure_action: rollback`은 실행 중인 태스크를 복구할 수 있지만,
Git에 기록된 버전까지 바꾸지는 않습니다.
Renovate가 같은 버전을 즉시 다시 제안하지 않도록 커밋을 되돌리기 전에
실패한 이미지 버전을 제외하는 임시 `packageRules` 항목을 추가합니다.

```json
{
  "packageRules": [
    {
      "matchPackageNames": ["ghcr.io/now-start/gateway"],
      "allowedVersions": "!/^6\\.1\\.1$/"
    }
  ]
}
```

## Portainer 필수 환경 변수

다음 변수의 실제 값은 커밋하지 않습니다.

| 스택 | 필수 변수 |
| --- | --- |
| `bitwarden` | `BITWARDEN_SSO_CLIENT_SECRET`, `BITWARDEN_DB_PASSWORD`, `BITWARDEN_RSA_KEY_B64` |
| `grafana` | `GRAFANA_OAUTH_CLIENT_SECRET`, `GRAFANA_SMTP_PASSWORD`, `GRAFANA_DB_PASSWORD`, `GRAFANA_ADMIN_PASSWORD` |
| `platform` | `SPRING_ENCRYPT_KEY` |
| `flame` | `FLAME_PASSWORD` |
| `renovate` | `RENOVATE_TOKEN` |
| `postgres` | `POSTGRES_SUPERUSER_PASSWORD`, `POSTGRES_STANDBY_PASSWORD`, `POSTGRES_ADMIN_PASSWORD`, `PGADMIN_EMAIL`, `PGADMIN_PASSWORD`, `PGADMIN_SSO_CLIENT_ID`, `PGADMIN_SSO_CLIENT_SECRET` |
| `edge` | `CLOUDFLARE_TUNNEL_TOKEN`, `OAUTH2_PROXY_CLIENT_ID`, `OAUTH2_PROXY_CLIENT_SECRET`, `OAUTH2_PROXY_COOKIE_SECRET` |

`.env.example` 템플릿에는 시크릿 변수 이름만 기록합니다.
실제 `.env` 파일에는 시크릿만 담고 Git 추적에서 제외하며, 값은 Portainer에서 관리합니다.
이미지, 포트, 도메인, 네트워크·저장소 경로 등 민감하지 않은 설정은
Git으로 추적하는 Compose 파일에 둡니다.
자격 증명을 과거에 커밋했거나 평문으로 공유했다면 배포 전에 교체하세요.

## Swarm 사전 준비 사항

- 선택한 Portainer 환경은 Swarm 매니저여야 합니다.
- 모든 Swarm 노드는 Portainer Agent용 Docker 볼륨을 `/volume1/@docker/volumes`에 노출해야 합니다.
- Portainer 기본 오버레이는 VXLAN 트래픽을 Tailscale에 맞추기 위해 MTU `1200`을 사용합니다.
- 모든 스택 소유 오버레이 네트워크는 MTU `1200`을 사용합니다. 변경된 스택을 재배포하기 전에 기존 네트워크를 다시 생성하세요.
- 포트를 공개하는 서비스를 배포하기 전에 Swarm `ingress` 네트워크를 MTU `1200`으로 다시 생성합니다.
- `grafana`, `postgres`, `barosteel`, `chzzk`, `evergreen`, `bitwarden`을 배포하기 전에 `platform` 스택이 생성한 `platform_default`가 존재해야 합니다.
- `bitwarden`을 배포하기 전에 `postgres` 스택에 `bitwarden` DB와 롤이 있어야 합니다. 기존 SQLite 데이터는 [이전 절차](docs/bitwarden-postgresql-migration.md)로 먼저 옮깁니다.
- `grafana`를 배포하기 전에 `postgres` 스택에 `grafana` DB와 롤이 있어야 합니다. 기존 SQLite 데이터는 [이전 절차](docs/grafana-postgresql-migration.md)로 먼저 옮깁니다.
  Grafana는 A 지역 매니저(NOW_START, Worker)에서 실행하며, 텔레메트리는 노드 로컬 볼륨에 있어 다른 노드로 옮겨 가면 새로 쌓입니다.
  로그인 폼과 SSO를 함께 열며, SSO 장애 때는 로컬 관리자 `grafana-admin`으로 로그인합니다.
- `portainer`, `platform`, `grafana`, `bitwarden`, `flame`을 배포하기 전에 `edge` 스택이 생성한 `edge_public`이 존재해야 합니다.
- `chzzk`를 배포하기 전에 Config Server의 `google.spreadsheet.key`에 암호화된 서비스 계정 JSON이 반영되어 있어야 합니다.
- 배치 가능한 모든 노드는 `NOW_START`의 Tailscale 주소 `100.100.1.1`에서 NFSv4를 마운트할 수 있어야 합니다.
- DSM NFS 권한은 Tailscale 클라이언트 대역 `100.64.0.0/10`을 허용해야 합니다.
- 비공개 이미지를 사용하려면 매니저에서 `ghcr.io` 인증을 완료해야 합니다.
- 공개 포트 `8000`, `9443`을 사용할 수 있어야 합니다.

Tailscale 기반 Swarm을 새로 초기화했다면, 포트를 공개하는 서비스를 배포하기 전에
라우팅 메시 네트워크를 같은 MTU로 다시 생성합니다.

```sh
docker network rm ingress
docker network create --driver overlay --ingress \
  --opt com.docker.network.driver.mtu=1200 ingress
```

## 로컬 검증

운영용이 아닌 임시 값으로 환경 변수 치환을 검증합니다.

```sh
BITWARDEN_SSO_CLIENT_SECRET=test BITWARDEN_DB_PASSWORD=test BITWARDEN_RSA_KEY_B64=test \
  docker stack config -c bitwarden/docker-compose.yml >/dev/null

FLAME_PASSWORD=test docker stack config -c flame/docker-compose.yml >/dev/null

GRAFANA_OAUTH_CLIENT_SECRET=test GRAFANA_SMTP_PASSWORD=test \
GRAFANA_DB_PASSWORD=test GRAFANA_ADMIN_PASSWORD=test \
  docker stack config -c grafana/docker-compose.yml >/dev/null

SPRING_ENCRYPT_KEY=test docker stack config -c platform/docker-compose.yml >/dev/null

docker stack config -c chzzk/docker-compose.yml >/dev/null

docker stack config -c evergreen/docker-compose.yml >/dev/null

docker stack config -c portainer/docker-compose.yml >/dev/null

POSTGRES_SUPERUSER_PASSWORD=test POSTGRES_STANDBY_PASSWORD=test \
POSTGRES_ADMIN_PASSWORD=test PGADMIN_EMAIL=test@example.com PGADMIN_PASSWORD=test \
PGADMIN_SSO_CLIENT_ID=test PGADMIN_SSO_CLIENT_SECRET=test \
  docker stack config -c postgres/docker-compose.yml >/dev/null

CLOUDFLARE_TUNNEL_TOKEN=test OAUTH2_PROXY_CLIENT_ID=test OAUTH2_PROXY_CLIENT_SECRET=test OAUTH2_PROXY_COOKIE_SECRET=test \
  docker stack config -c edge/docker-compose.yml >/dev/null
```

배포 후 실제 스케줄러와 네트워크 상태를 확인합니다.

```sh
docker stack services STACK_NAME
docker stack ps --no-trunc STACK_NAME
docker network inspect platform_default
docker service ps --no-trunc portainer_agent
```

문법 검증만으로는 NFS 가용성, 레지스트리 인증, 서비스 준비 상태,
노드 간 오버레이 연결을 확인할 수 없습니다.

## 후속 작업: DEV·STG·PRD 환경 분리

환경 분리는 추후 진행하며, 현재는 환경별 배포·승인·승격 workflow를 추가하지
않습니다. 공통 CI는 테스트·버전 이미지 발행·GitHub Release 생성을 유지하고,
실제 배포는 Renovate의 이미지 변경 PR과 Portainer GitOps 업데이트로 수행합니다.
아래 항목은 아직 구현되지 않은 후속 작업입니다.

- [ ] GitOps의 애플리케이션 Compose를 DEV·STG·PRD별로 분리합니다.
  예: `platform/dev/docker-compose.yml`, `platform/stg/docker-compose.yml`,
  `platform/prd/docker-compose.yml`. 환경별 프로필, Secret 참조, 네트워크,
  볼륨, 외부 포트와 배포 대상을 정하고 공용 인프라의 분리 범위도 확인합니다.
- [ ] Renovate의 전체 Compose minor·patch 자동 병합 정책을 환경별로 조정합니다.
  애플리케이션 DEV는 새 이미지 업데이트 PR을 받고, STG·PRD는 독립적인 최신
  버전 업데이트를 비활성화하여 검증된 이미지의 승격 PR로만 변경합니다.
  공용 인프라 및 GitHub Actions 의존성 정책은 별도로 관리합니다.
- [ ] Portainer에 환경별 스택을 구성하고 각 Git 브랜치·Compose 경로·배포 대상을
  연결합니다. 예: `platform-dev`, `platform-stg`, `platform-prd`가 `main`의
  각 환경 경로를 참조합니다. 설치된 Portainer의 기능과 polling 설정을 확인합니다.
- [ ] DEV 배포 후 검증한 이미지 참조만 STG로, STG 검증 후 PRD로 복사하는
  승격 PR 절차를 마련합니다. 이미지를 재빌드하거나 환경별로 재태깅하지 않고,
  같은 산출물임을 보장하도록 이미지 digest 고정도 적용합니다.
- [ ] PRD 변경 PR에 필수 리뷰·필수 검사를 강제하는 저장소 보호 규칙을 설정합니다.
  승인 후 병합된 Compose 변경을 Portainer가 배포하도록 합니다.
- [ ] Compose 검증에 모든 환경 경로를 포함하고, 실제 배포 후 상태 확인 및
  smoke test 기준을 마련합니다. CI의 Compose 검사 통과만으로 배포 성공을
  판단하지 않습니다.
- [ ] 초기에는 수동 승격 PR로 운영하고, 필요해지면 배포 검증 결과를 확인해 다음
  환경의 이미지 참조만 변경하는 승격 workflow를 추가합니다. Renovate 설정만으로
  DEV → STG → PRD 검증 순서가 보장되지는 않습니다.
- [ ] 환경별 이전 이미지 참조로 되돌리는 롤백 절차와 실패 버전 재제안 방지 정책을
  확인합니다.

예정된 흐름:

```text
CI 이미지 발행 → Renovate DEV PR → 병합 → Portainer DEV 배포·검증
  → STG 승격 PR → 병합 → Portainer STG 배포·검증
  → PRD 승격 PR → 승인·병합 → Portainer PRD 배포·검증
```

### Java 커버리지

공통 Java CI는 기본 JVM 테스트의 커버리지를 자동으로 측정한다. 공통 측정을 끄려는 작업은 `shared-coverage: false`를 전달한다. PR에서 라인·분기 커버리지와 HTML·XML 산출물을 확인할 수 있다. 최신 `main`의 성공한 측정은 버전 태그가 이미 있어도 서비스 저장소의 `coverage` 브랜치에 게시한다.

`jacoco-coverage-<모듈 또는 root>`와 `jacoco-badge-<모듈 또는 root>` 산출물은 30일 보관한다. 배지 파일은 `jacoco.svg`, `jacoco-branches.svg`이며 `platform`은 각 모듈 디렉터리에 저장한다. [로컬 측정 방법과 공통 설정](docs/shared-workflows.md#jacoco-커버리지)

Java 이미지 빌더는 고정하지 않습니다. [Java Docker 워크플로](.github/workflows/reusable-java-docker.yaml)가 `--builder`를 넘기지 않으므로 앱의 Spring Boot 버전이 정한 기본 빌더의 `latest`를 받고, health-checker 빌드팩도 `HEALTH_CHECKER_IMAGE`에서 `latest`를 받습니다.
2026-10-24에는 빌더 `latest`가 ARM64 단일 manifest를 가리켜 AMD64 빌드가 실패했습니다. 이런 경우 해당 아키텍처 빌드가 push 전에 실패해 이미지가 발행되지 않으므로, upstream manifest가 복구된 뒤 다시 실행합니다.
두 아키텍처 러너는 빌더를 따로 받으므로, 그 사이 `latest`가 바뀌면 한 버전 안에서 아키텍처별 빌더 버전이 다를 수 있습니다.

### 공통 overlay 전환

전환 절차와 검증 기준은 [공통 overlay 이전 안내](docs/shared-overlay-migration.md)를 따릅니다. 전환 이미지는 Admin 2.11.27, Gateway 6.2.7, Eureka 2.5.8, Barosteel 0.2.15입니다. 중앙 설정과 네트워크를 함께 반영해야 합니다.
