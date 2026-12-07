# 공통 배포 정책

모든 상시 서비스와 [`_template`](../_template/README.md)이 따르는 Swarm 배포 정책과 Compose 작성 규칙입니다.
운영 기동 시간을 측정한 최적값이 아닌 공통 시작 기준입니다.

## 업데이트·롤백·재시작

| 항목 | 공통값 | 의미 |
| --- | --- | --- |
| healthcheck | 30초 간격 / 30초 제한 / 연속 3회 실패 / 시작 유예 5분 | 검증된 검사 도구가 있는 서비스에 적용 |
| update_config | parallelism 1 / stop-first / failure_action rollback / monitor 5m / delay 10s | 한 개씩 교체, 다음 태스크 교체 전 10초 대기, 실패 시 이전 서비스 설정으로 복귀 |
| rollback_config | parallelism 1 / stop-first / failure_action pause / monitor 5m / delay 10s | 복구도 한 개씩, 다음 태스크 복구 전 10초 대기, 복구 실패 시 진행 중단 |
| restart_policy | condition any / delay 5s | 상시 서비스는 정상 종료·실패 후 다시 실행, 횟수 제한 없음 |
| stop_grace_period | 5m | 정상 종료를 최대 5분 기다린 뒤 강제 종료. 먼저 종료되면 즉시 다음 단계로 진행 |

- `stop-first`는 공유 데이터·호스트 포트·단일 실행 작업의 중첩을 방지하는 공통값입니다. replica 1개에서는 배포와 롤백 중 중단이 발생합니다. `start-first`는 구·신 버전의 동시 실행과 자원 여유, 트래픽 전환을 별도로 검증해야 하므로 공통값으로 쓰지 않습니다.
- `delay 10s`는 새 태스크가 healthy가 된 뒤 다음 태스크를 멈추기 전까지 기다리는 시간입니다. 태스크가 여러 개인 서비스에서 새 태스크의 Eureka 등록이 Gateway에 전파되기 전에 남은 태스크가 내려가 모든 요청이 실패하는 구간을 막습니다. Platform의 Eureka·Gateway 캐시 설정으로 줄인 전파 지연 최대 5초에 Eureka 피어 복제 지연 여유를 더한 값이며, Gateway 재시도 없이 이 구간을 막는 것을 전제로 합니다. replica 1개 서비스의 중단 시간에는 영향이 없고, 태스크 수만큼 배포 시간이 늘어납니다.
- 시작 유예는 실패 횟수만 유예하며, 그 안에 첫 성공이 발생하면 이후 실패는 집계됩니다. 검사 완료 후 30초 뒤에 다음 검사를 실행합니다. 정상 운영 중 연속 실패 감지는 검사 소요 시간과 장애 발생 시점에 따라 대략 60~180초 걸릴 수 있습니다. 업데이트·롤백 감시 시간은 5분이며, 시작 유예와 검사 지연이 겹치면 실패 판정이 감시 종료 이후에 발생할 수 있습니다. `monitor`는 readiness 확인이나 트래픽 전환을 보장하지 않습니다.
- 새 버전 태스크가 업데이트 감시 중 실패하면 롤백합니다. 감시가 끝난 뒤 발생한 장애는 재시작 정책의 대상이며 항상 자동 롤백되는 것은 아닙니다. 롤백도 실패하면 롤백 진행이 멈추고 운영자 확인이 필요합니다.
- 서비스 설정 롤백은 DB 마이그레이션·볼륨·외부 시스템 변경을 되돌리지 않습니다. 데이터 형식이 바뀌는 업그레이드는 이전 이미지와의 호환성을 확인해야 합니다.
- 헬스체크가 없는 서비스는 실행 중 응답 불능을 이 설정만으로 감지할 수 없습니다.
- 상시 서비스 재시작에 횟수 제한이 없으므로 반복 실패는 별도 모니터링이 필요합니다. 재시작만으로 설정 오류가 해결되지는 않습니다.

대부분의 서비스는 복제 태스크 하나를 실행합니다. 노드마다 실행해야 하는 서비스(`platform`의 네 서비스,
`edge`, `postgres`의 HAProxy, Portainer 에이전트)는 global 모드를 사용합니다.

기준: [Docker 배포 설정](https://docs.docker.com/reference/compose-file/deploy/), [Docker HEALTHCHECK](https://docs.docker.com/reference/dockerfile/#healthcheck).

## 상태 검사

상태 검사(healthcheck)는 이미지에 검증된 검사 도구가 있을 때만 활성화합니다.
검사 도구가 없는 스택도 상태 검사 없이 같은 배포 정책을 사용합니다.

- Vaultwarden과 Grafana는 이미지 내장 스크립트, Flame은 Node.js를 사용합니다.
- Spring 빌드팩 기본 Tiny 이미지에는 셸이 없으므로 셸 기반 검사를 사용하지 않습니다.
  `barosteel`, `platform`의 config/eureka/admin/gateway, `chzzk`의 냥냥봇, `evergreen`의 lotto는
  Paketo health-checker로 검사합니다.
- 검사 포트 8081과 `/actuator/health/readiness` 경로는 각 Spring 서비스의 Compose 환경 변수 `THC_PORT`, `THC_PATH`로 지정합니다.
  `BPE_DEFAULT_THC_PORT`·`BPE_DEFAULT_THC_PATH` 기본값은 사용하지 않으며, 검사 대상 변경은 배포 환경의 `THC_PORT`, `THC_PATH`에서 관리합니다.
- GitOps는 `/workspace/health-check`를 직접 실행해 검사 때마다 launcher의 JVM 메모리 계산·인증서 초기화가 반복되지 않도록 합니다.
- health-checker 빌드팩과 `BP_HEALTH_CHECKER_ENABLED=true`는 공통 Java Docker 워크플로가 기본 제공하므로
  앱 Gradle에는 두지 않습니다([공통 워크플로우 안내](shared-workflows.md#java-멀티-아키텍처-이미지)).
- 의도적으로 검사하지 않는 서비스(cloudflared, etcd·Patroni 멤버 등)와 그 이유는 각 스택 README에 적습니다.

## Compose 작성 규칙

- 새 스택은 [`_template`](../_template/README.md)을 복사해 시작합니다.
- YAML은 Prettier 3.6.2 기본 형식과 LF 줄바꿈을 사용합니다.

  ```bash
  npx --yes prettier@3.6.2 --check '**/*.{yaml,yml}' '.github/**/*.yaml'
  ```

- 여러 서비스에서 반복되는 배포 정책은 파일 상단의 `x-deploy-defaults`에, 반복되는 환경 변수는
  `environment-defaults` 앵커에 모읍니다. `stop_grace_period`는 `deploy`가 아닌 서비스 수준에 선언하며
  파일별 `x-service-defaults`에서 상속합니다.
- 서로 다른 스택은 독립 배포되므로 다른 파일의 앵커에 의존하지 않습니다.
- 스택이 소유하는 overlay 네트워크는 MTU `1200`을 사용합니다(Tailscale 위 VXLAN).
- 호스트 포트(`ports`)는 공개하지 않습니다. HTTP 서비스는 Traefik으로 공개합니다([새 서비스 공개하기](../edge/README.md#새-서비스-공개하기)).
  HTTP가 아니어서 호스트 포트가 꼭 필요하면, 먼저 Swarm `ingress` 네트워크를 같은 MTU로 다시 만듭니다.

  ```sh
  docker network rm ingress
  docker network create --driver overlay --ingress \
    --opt com.docker.network.driver.mtu=1200 ingress
  ```
