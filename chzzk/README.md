# chzzk 스택: 냥냥봇

`platform_default`에 연결되므로 `platform` 스택을 먼저 배포합니다.

## Google 서비스 계정 키

`google.spreadsheet.key`는 파일 경로가 아니라 서비스 계정 JSON 본문입니다(냥냥봇 5.9.12부터).
Config Server 저장소에는 JSON 전체를 기존 `/encrypt` API로 암호화한 `{cipher}` 값으로 저장합니다.
앱은 복호화된 JSON을 메모리에서 읽으며 NFS 파일이나 Docker secret을 사용하지 않습니다.

- 암호화 요청은 `Content-Type: text/plain`으로 보내고 본문에 `{plain}` 접두어를 붙입니다.
  JSON의 중괄호를 암호화 옵션 접두어로 해석하지 않게 하기 위해서입니다.
- 응답이 순수 암호문인지 확인하고 복호화 결과를 원본 JSON과 비교합니다.
- 원본 JSON과 복호화된 설정은 Git·로그에 남기지 않습니다.

예전 파일 방식에서 쓰던 Docker secret `chzzk_google_sheet_key`는 더 이상 쓰지 않습니다.
클러스터에 남아 있으면 `docker secret rm chzzk_google_sheet_key`로 정리합니다.
