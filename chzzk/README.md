# chzzk 스택: 냥냥봇

`platform_default`와 DB 접속용 `postgres_client`에 연결되므로 `platform`과 `postgres` 스택을 먼저 배포합니다.
Config Server에서 받는 접속 정보로 `postgres` 스택의 PostgreSQL `nyang_nyang_bot` DB를 사용합니다.
업데이트가 실패하면 공통 정책대로 자동 롤백하지만 DB 변경은 되돌리지 않으므로, 스키마가 바뀌는 버전은
이전 버전과 호환되는지 확인한 뒤 배포합니다([공통 배포 정책](../docs/deploy-policy.md#업데이트롤백재시작)).

## Google 서비스 계정 키

`google.spreadsheet.key`는 파일 경로가 아니라 서비스 계정 JSON 본문입니다.
Config Server 저장소에는 JSON 전체를 `/encrypt` API로 암호화한 `{cipher}` 값으로 저장합니다.
앱은 복호화된 JSON을 메모리에서 읽으며 NFS 파일이나 Docker secret을 사용하지 않습니다.

- 암호화 요청은 `Content-Type: text/plain`으로 보내고 본문에 `{plain}` 접두어를 붙입니다.
  JSON의 중괄호를 암호화 옵션 접두어로 해석하지 않게 하기 위해서입니다.
- 응답이 순수 암호문인지 확인하고 복호화 결과를 원본 JSON과 비교합니다.
- 원본 JSON과 복호화된 설정은 Git·로그에 남기지 않습니다.
