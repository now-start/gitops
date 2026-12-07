# Portainer GitOps 스택과 공통 CI

이 저장소는 두 가지를 관리합니다.

- Portainer가 `main`을 폴링해 배포하는 Docker Swarm 스택. 스택마다 디렉터리 하나와 `docker-compose.yml` 하나를 둡니다.
- Java/Python 애플리케이션 저장소가 호출하는 공통 CI 워크플로(`.github/workflows/reusable-*.yaml`).

스택 설정은 Git만을 기준으로 관리합니다. Portainer에서 직접 수정한 내용은
다음 Git 가져오기에서 덮어써지므로, 구조와 버전 변경은 이 저장소의 PR로 반영합니다.

## 저장소 구성

| 경로 | 내용 |
| --- | --- |
| `<스택>/docker-compose.yml` | 스택 정의. Portainer 스택 이름은 디렉터리 이름과 같습니다 |
| `<스택>/README.md` | 스택별 운영 안내 |
| `<스택>/.env.example` | Portainer에 넣을 시크릿 변수 이름 |
| [`_template/`](_template/README.md) | 새 스택 기본형 |
| `.github/workflows/reusable-*.yaml`, `examples/`, `gradle/` | 앱 저장소가 쓰는 공통 CI와 호출 예제 |
| `.github/workflows/validate-*.yaml`, `tests/` | 이 저장소 자체의 검사 |
| [`renovate.json`](renovate.json) | Renovate 정책 ([안내](renovate/README.md)) |
| `docs/` | 여러 스택에 걸친 문서([목록](#문서)). `docs/archive/`는 끝난 이전 작업 기록 |

- 앱 저장소는 `now-start/gitops@main`의 `.github/workflows/`와 `gradle/coverage.init.gradle` 경로를 직접 참조하므로 이 경로는 옮기지 않습니다.
- Portainer는 스택마다 Compose 경로를 저장합니다. 스택 디렉터리나 파일 이름을 바꾸면 저장소만 바꿔서는 반영되지 않고,
  Portainer 스택의 경로를 고치거나 스택을 다시 만들어야 합니다.

## 스택

배포 순서대로 나열했습니다.

| 스택 | 용도 | 의존성 | 안내 |
| --- | --- | --- | --- |
| `edge` | Cloudflare Tunnel 커넥터, Traefik 내부 라우터, 조회 전용 Docker API 프록시 | Cloudflare 원격 관리 터널, 매니저 Docker 소켓. `edge_public` 생성 | [edge](edge/README.md) |
| `portainer` | Portainer CE 기반 Swarm 관리(수동 관리) | `edge_public`, Synology Docker 볼륨 경로, NFS | [portainer](portainer/README.md) |
| `platform` | Config, Eureka, Admin, Gateway | `edge_public`. 공통 overlay `platform_default` 생성 | [platform](platform/README.md) |
| `postgres` | Patroni 기반 PostgreSQL 18, HAProxy와 pgAdmin | `platform_default`, pgAdmin용 `edge_public`, 노드별 로컬 디스크 | [postgres](postgres/README.md) |
| `grafana` | Grafana LGTM 기반 관측·모니터링 | `platform_default`, `edge_public`, PostgreSQL `grafana` DB, 텔레메트리는 노드 로컬 디스크 | [사전 준비](#swarm-사전-준비-사항) |
| `barosteel` | Barosteel 회원·견적·포인트 서비스 | `platform_default`, 기존 DB 시크릿 | [barosteel](barosteel/README.md) |
| `chzzk` | nyang-nyang-bot | `platform_default`, Config Server의 Google 키 JSON | [chzzk](chzzk/README.md) |
| `evergreen` | 로또·코인 서비스 | `platform_default` | [evergreen](evergreen/README.md) |
| `bitwarden` | Vaultwarden | `edge_public`, `platform_default`, PostgreSQL `bitwarden` DB | [사전 준비](#swarm-사전-준비-사항) |
| `flame` | Flame 대시보드 | `edge_public`, NFS | — |
| `renovate` | 이미지 태그와 GitHub Actions 의존성을 갱신하는 자체 호스팅 Renovate | 없음 | [renovate](renovate/README.md) |

## 배포 (Portainer GitOps)

1. `grafana`, `platform`, `chzzk`, `postgres`, `edge`, `evergreen`, `bitwarden`, `flame`을 Git 연동 스택으로 생성합니다.
   `barosteel`은 첫 배포 전에 검증된 이미지와 암호화된 Config Server 설정이 필요합니다([배포 안내](barosteel/README.md)).
   `portainer`는 자체 업데이트 실패로 관리 기능까지 중단되지 않도록 수동으로 관리합니다([안내](portainer/README.md)).
2. 브랜치는 `main`, 스택 이름은 디렉터리 이름, Compose 경로는 `<스택>/docker-compose.yml`입니다.
3. 각 `.env.example`의 변수에 해당하는 값을 Portainer 스택 환경 변수에 입력합니다.
   실제 `.env` 파일은 커밋하지 않습니다.
4. 최초 수동 배포를 완료하고 정상 동작을 확인합니다.
5. GitOps 자동 업데이트를 활성화하고 폴링 간격을 5분으로 설정합니다.
   애플리케이션 배포는 불변 이미지 태그 변경으로 수행하므로
   **Re-pull image and redeploy**(이미지 다시 받기 및 재배포)와
   **Force redeployment**(강제 재배포)는 비활성화합니다.

### 배포 순서

`edge`는 다른 스택에 의존하지 않습니다. `portainer`·`platform`·`grafana`·`bitwarden`·`flame`은 `edge`가 만든
`edge_public`을, 애플리케이션 스택은 `platform`이 만든 `platform_default`를,
`grafana`·`bitwarden`은 `postgres`의 DB를 사용하므로 다음 순서로 배포합니다.

1. `edge`
2. `portainer`(수동), `platform`
3. `postgres`
4. `grafana`, `barosteel`, `chzzk`, `evergreen`
5. `bitwarden`, `flame`

Portainer가 없는 새 클러스터에서는 `edge`, `portainer`를 매니저에서 `docker stack deploy`로 먼저 배포합니다.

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
- `portainer`, `platform`, `grafana`, `bitwarden`, `flame`을 배포하기 전에 `edge` 스택이 생성한 `edge_public`이 존재해야 합니다.
- `grafana`, `postgres`, `barosteel`, `chzzk`, `evergreen`, `bitwarden`을 배포하기 전에 `platform` 스택이 생성한 `platform_default`가 존재해야 합니다.
- `bitwarden`을 배포하기 전에 `postgres` 스택에 `bitwarden` DB와 롤이 있어야 합니다
  ([DB 추가](postgres/README.md#애플리케이션-db-추가), [SQLite 이전 기록](docs/archive/bitwarden-postgresql-migration.md)).
- `grafana`를 배포하기 전에 `postgres` 스택에 `grafana` DB와 롤이 있어야 합니다
  ([DB 추가](postgres/README.md#애플리케이션-db-추가), [SQLite 이전 기록](docs/archive/grafana-postgresql-migration.md)).
  Grafana는 매니저에서 실행하며, 텔레메트리는 노드 로컬 볼륨에 있어 다른 노드로 옮겨 가면 새로 쌓입니다.
  로그인 폼과 SSO를 함께 열며, SSO 장애 때는 로컬 관리자 `admin`으로 로그인합니다.
- `chzzk`를 배포하기 전에 Config Server의 `google.spreadsheet.key`에 암호화된 서비스 계정 JSON이 반영되어 있어야 합니다.
- NFS를 쓰는 스택(`portainer`, `flame`)의 태스크가 배치될 노드는 `NOW_START`의 Tailscale 주소 `100.100.1.1`에서
  NFSv4를 마운트할 수 있어야 합니다. DSM NFS 권한은 Tailscale 클라이언트 대역 `100.64.0.0/10`을 허용해야 합니다.
- 비공개 이미지를 사용하려면 매니저에서 `ghcr.io` 인증을 완료해야 합니다.
- 공개 포트 `8000`(platform gateway), `9443`(portainer 비상 경로)을 사용할 수 있어야 합니다.

Tailscale 기반 Swarm을 새로 초기화했다면, 포트를 공개하는 서비스를 배포하기 전에
라우팅 메시 네트워크를 같은 MTU로 다시 생성합니다.

```sh
docker network rm ingress
docker network create --driver overlay --ingress \
  --opt com.docker.network.driver.mtu=1200 ingress
```

## 공통 배포 정책

상시 서비스는 같은 업데이트·롤백·재시작 정책을 사용합니다. 한 개씩 stop-first로 교체하고, 업데이트가 실패하면
자동으로 롤백하며, 감시 시간은 5분, 재시작 조건은 `any`, 종료 유예는 5분입니다.
상태 검사는 이미지에 검증된 검사 도구가 있을 때만 켭니다.
값과 그 이유, Compose 작성 규칙은 [공통 배포 정책](docs/deploy-policy.md)을 봅니다.

## 이미지 버전과 Renovate

이미지 태그는 각 `docker-compose.yml`에 직접 적고, 자체 호스팅 Renovate가 새 태그로 바꾸는 PR을 만듭니다.
마이너·패치는 Compose 검증을 통과하면 자동 병합하고, 메이저는 사람이 검토합니다.
병합되면 Portainer가 폴링으로 감지해 바뀐 서비스만 순차적으로 업데이트합니다.
배포가 실패하면 버전 변경 커밋을 되돌리고, 같은 버전을 다시 제안하지 않도록 `renovate.json`에 임시 제외 규칙을 넣습니다.
자세한 정책은 [renovate 안내](renovate/README.md)를 봅니다.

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

기존 `now-start/workflow` 저장소는 이관 호환성을 위해 보존하며,
새로 연결하는 애플리케이션은 이 저장소를 사용해야 합니다.

## 검증

PR에서는 두 워크플로가 검사합니다.

- `Validate Compose`: 배포 대상 Compose 파일을 모두 `docker stack config`로 렌더링합니다.
  시크릿 변수에는 임시 값을 넣습니다. 새 스택을 추가하면 이 워크플로의 목록과 임시 값에도 추가합니다.
- `Validate Workflows`: 워크플로, 테스트, 예제, Renovate 설정이 바뀌면 actionlint와 Bats 계약 테스트를 실행합니다.

로컬에서는 같은 워크플로 검사를 다음 명령으로 실행합니다(actionlint, Bats, Ruby, jq 필요).

```bash
bash tests/run_tests.sh
```

Compose 하나를 확인할 때는 그 스택의 `.env.example`에 있는 변수에 운영용이 아닌 임시 값을 넣고 렌더링합니다.

```bash
FLAME_PASSWORD=test docker stack config -c flame/docker-compose.yml >/dev/null
```

YAML 형식 검사(Prettier)는 [Compose 작성 규칙](docs/deploy-policy.md#compose-작성-규칙)을 봅니다.

배포 후에는 실제 스케줄러와 네트워크 상태를 확인합니다.

```sh
docker stack services STACK_NAME
docker stack ps --no-trunc STACK_NAME
docker network inspect platform_default
docker service ps --no-trunc portainer_agent
```

문법 검증만으로는 NFS 가용성, 레지스트리 인증, 서비스 준비 상태,
노드 간 오버레이 연결을 확인할 수 없습니다.

## 문서

- [공통 배포 정책](docs/deploy-policy.md): 업데이트·롤백·재시작, 상태 검사, Compose 작성 규칙
- [공통 워크플로우 안내](docs/shared-workflows.md): 앱 CI 입력값, 릴리스 정책, Java 멀티 아키텍처 이미지, JaCoCo 커버리지
- [새 스택 템플릿](_template/README.md): 복사·수정 방법, 시간대 규칙
- [후속 작업: DEV·STG·PRD 환경 분리](docs/environment-split-plan.md)
- 스택별 안내: [edge](edge/README.md), [portainer](portainer/README.md), [platform](platform/README.md),
  [postgres](postgres/README.md), [barosteel](barosteel/README.md), [chzzk](chzzk/README.md),
  [evergreen](evergreen/README.md), [renovate](renovate/README.md)
- 끝난 작업 기록(`docs/archive/`):
  [Vaultwarden PostgreSQL 이전](docs/archive/bitwarden-postgresql-migration.md),
  [Grafana PostgreSQL 이전](docs/archive/grafana-postgresql-migration.md),
  [Evergreen DB 조사](docs/archive/evergreen-db-inventory-2026-11-18.md),
  [Evergreen PostgreSQL 전환 결과](docs/archive/evergreen-postgresql-migration.md),
  [공통 overlay 이전](docs/archive/shared-overlay-migration.md),
  [Swarm 메모리 측정 (2026-11-05)](docs/archive/swarm-memory-review-2026-11-05.md)
