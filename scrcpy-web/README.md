# Android 화면 원격 조작

[ws-scrcpy-web](https://github.com/bilbospocketses/ws-scrcpy-web) 공개 이미지를 사용한다.
Traefik이 웹, API, WebSocket 요청에 기존 대시보드의 ForwardAuth를 적용한다.
로그인 경로 /oauth2/는 OAuth2 Proxy가 처리한다. 앱은 전용 edge_scrcpy 네트워크에만
연결하며 호스트에 포트를 게시하지 않는다.

## 배포

1. [edge SSO 설정](../edge/README.md)에 따라 기존 Synology OIDC 앱에
   `https://scrcpy-web.nowstart.org/oauth2/callback`을 추가한다. 대시보드 콜백은 유지한다.
2. edge 스택을 먼저 갱신한다. Cloudflare Tunnel에서 scrcpy-web.nowstart.org가
   Traefik으로 연결되는지 확인하고 HTTPS로만 접근한다.
3. Portainer에서 스택 이름 scrcpy-web, 경로 scrcpy-web/docker-compose.yml을 지정한다.
   SCRCPY_NODE에는 태블릿에 접근 가능한 Linux x86_64 노드의 Swarm 호스트명을 넣는다.
   최초 실행 시 ADB 다운로드를 위해 인터넷 연결이 필요하다.
4. https://scrcpy-web.nowstart.org 와 대시보드에서 각각 로그아웃 상태로 SSO 리디렉션을 확인한다.
   Synology administrators 그룹만 접근할 수 있는지 확인한다.
5. 앱 자체 관리자 설정이 필요할 때만 SCRCPY_SETUP=1로 배포한다.
   이때 SSO를 통과하면 앱 로그인 없이 관리자 설정을 바꿀 수 있다.
   Settings → Users에서 관리자 계정과 비밀번호를 만들고 로그인을 활성화한 뒤
   SCRCPY_SETUP=0으로 재배포한다. 기본값은 0이다.

## 무선 연결

Android 11 이상에서 개발자 옵션 → 무선 디버깅 → 페어링 코드로 기기 페어링을 연다.
웹에서 태블릿의 IP, 페어링 포트와 코드를 입력해 페어링한다.
연결할 때는 무선 디버깅 기본 화면의 연결 포트를 사용한다.
Docker 네트워크에서는 자동 검색이 제한될 수 있다. 재부팅 후에는 포트 변경 여부를 확인한다.

앱 설정, 계정과 ADB 키는 해당 노드의 data 볼륨(/data)에 저장된다.
호스트명 변경 시 SSO 콜백, edge의 호스트 규칙과 허용 목록, 앱의 Traefik 라벨과 초기화 명령을 수정한다. 기존 볼륨에서는
/data/config.json의 allowedHosts도 변경하고 앱을 재시작한다.
