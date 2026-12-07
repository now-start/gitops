# platform 스택: Config, Eureka, Admin, Gateway

`platform` 스택은 Spring Cloud 공통 서비스를 실행하고, 다른 스택이 함께 쓰는 MTU 1200의
`platform_default` overlay를 만듭니다. `grafana`, `postgres`, `barosteel`, `chzzk`, `evergreen`, `bitwarden`은
이 네트워크를 외부 네트워크로 사용하므로 `platform`을 먼저 배포합니다.
스택 이름은 반드시 `platform`이어야 합니다. 태스크 DNS 이름(`tasks.platform_*`)과 네트워크 이름이 여기서 정해집니다.

## 배치

`config`, `eureka`, `admin`, `gateway`는 global 모드로 매니저 노드마다 태스크를 하나씩 실행합니다.
멀티플랫폼 이미지를 사용하므로 노드 아키텍처와 관계없이 배치됩니다.
Gateway만 호스트 포트 `8000`을 공개하고, 외부 요청은 `edge_public`의 Traefik이 `spring.nowstart.org`로 받습니다.

## Eureka 피어 탐색

Eureka는 공유 오버레이 네트워크의 `tasks.platform_eureka`를 통해 개별 피어를
발견하고 10초마다 복제 대상 피어를 갱신합니다. 배치 가능한 노드를 추가해도
피어 URL을 수정할 필요가 없습니다. 클라이언트는
`http://eureka:8761/eureka/`를 계속 사용하며, 호스트 포트나 노드별 DNS 항목은
필요하지 않습니다. 서비스 탐색 설정은 Compose 환경 변수가 아닌
플랫폼 Config Server의 `config/eureka/eureka.yaml`에서 관리합니다.

배포 후에는 노드 추가·제거, 태스크 재시작(IP 변경), 공통 클라이언트 URL을 통한
서비스 등록으로 피어 탐색과 레지스트리의 일치 여부를 확인합니다.
각 태스크의 `/eureka/apps`를 직접 조회해 복제를 확인하세요.
Compose 검증만으로는 노드 간 DNS나 복제를 확인할 수 없습니다.
현재 업데이트 정책에는 애플리케이션 준비 상태 검사가 없으므로
업데이트 중 레지스트리에 중단 없이 접근할 수 있다고 보장하지 않습니다.

## Admin과 Gateway 클러스터

Admin은 Hazelcast로 인스턴스 이벤트를 공유하며 `tasks.platform_admin`으로 피어를 탐색합니다.
중앙 설정의 `app.cluster.local-address=${HOSTNAME}`으로 Docker 호스트명의 overlay 주소를 사용합니다.
Gateway는 `platform_default`와 `edge_public`에 함께 연결되어 HOSTNAME이 IPv4 두 개로 풀리므로,
Config Server와 같은 대역의 주소를 골라 Hazelcast에 사용합니다(platform 저장소 `docs/network-address-selection.md`).

공통 overlay로 옮긴 과정과 검증 기준은 [공통 overlay 이전 기록](../docs/archive/shared-overlay-migration.md)에 있습니다.

## 상태 검사

네 서비스 모두 Paketo health-checker로 `THC_PORT`(8081)의 `/actuator/health/readiness`를 검사합니다.
Spring Boot Admin용 Actuator HTTP/JMX 전체 노출 및 접근 허용, probes와 info 항목은 Config Server의 공통 설정에서 관리합니다.
자세한 규칙은 [공통 배포 정책](../docs/deploy-policy.md#상태-검사)을 봅니다.
