# evergreen 스택: 로또·코인 서비스

`platform_default`에 연결되므로 `platform` 스택을 먼저 배포합니다. DB를 쓰는 `coin`만 `postgres_client`에도 연결되므로
`postgres` 스택도 먼저 있어야 합니다.

## coin

`coin`(`ghcr.io/now-start/evergreen`)만 `node.hostname == NOW_START`에 고정하고,
`lotto`는 공통 스케줄링 기본값을 유지합니다. 해당 노드를 사용할 수 없거나
drain 상태로 전환하면 `coin`은 다른 노드로 장애 조치할 수 없습니다.
노드의 외부 통신용 공인 IP가 Upbit API 키의 허용 목록에 있는지 확인하세요.
호스트 이름에 따른 배치만으로 고정 IP가 보장되지는 않습니다.

Python으로 작성된 `coin`은 Spring 빌드팩 적용 대상이 아니므로 상태 검사를 두지 않습니다.

`coin`은 Config Server에서 받는 접속 정보로 PostgreSQL `evergreen` DB를 사용합니다. 업데이트가 실패하면 공통 정책대로
자동 롤백하지만 DB 변경은 되돌리지 않으므로, 스키마가 바뀌는 버전은 이전 버전과 호환되는지 확인한 뒤 배포합니다
([공통 배포 정책](../docs/deploy-policy.md#업데이트롤백재시작)).

## lotto

`lotto`는 Paketo health-checker로 상태를 검사하며, 브라우저 실행에 필요한 Playwright run image를 유지합니다.
공통 시작 유예 5분을 상속하고, 검사 간격 30초·제한 30초·연속 실패 3회, 업데이트·롤백 감시 5분을 유지합니다.
시작 유예 중 계속 실패하면 unhealthy 판정이 업데이트 감시 종료 이후에 발생할 수 있습니다.

두 서비스 모두 `TZ: UTC`로 실행합니다([시간대 규칙](../_template/README.md#시간대)).
