# Android 화면 원격 조작

[ws-scrcpy-web](https://github.com/bilbospocketses/ws-scrcpy-web) 공개 이미지를 사용한다.
edge의 `private` 진입점이 웹, API, WebSocket 연결 요청에 공통 ForwardAuth를 적용한다.
로그인 경로 /oauth2/는 OAuth2 Proxy가 처리한다. 앱은 관리 서비스용 edge_private 네트워크에만
연결하며 호스트에 포트를 게시하지 않는다.

## 배포

1. [edge SSO 설정](../edge/README.md)에 따라 기존 Synology OIDC 앱에
   `https://scrcpy-web.nowstart.org/oauth2/callback`을 추가한다. 대시보드 콜백은 유지한다.
2. 최초 한 번만 private 진입점이 포함된 edge를 배포한다. Cloudflare Tunnel에서 scrcpy-web.nowstart.org가
   Traefik으로 연결되는지 확인하고 HTTPS로만 접근한다.
3. NOW_START에 `/volume1/docker/scrcpy-web`을 준비한다. ADB 개인키를 보관하므로
   컨테이너 UID/GID 1000:1000이 읽고 쓸 수 있도록 소유권과 접근 권한을 제한한다(권장 0700).
   배치 대상인 모든 Linux x86_64 매니저에서 `100.100.1.1`의 NFSv4 공유와 태블릿의
   무선 ADB 포트에 접근할 수 있어야 한다. 최초 ADB 다운로드에는 인터넷 연결도 필요하다.
4. Portainer에서 스택 이름 scrcpy-web, 경로 scrcpy-web/docker-compose.yml을 지정한다.
   매니저 중 한 대에 복제본 하나를 실행한다. 별도 환경 변수와 노드 라벨은 필요 없다.
5. https://scrcpy-web.nowstart.org 와 대시보드에서 각각 로그아웃 상태로 SSO 리디렉션을 확인한다.
   Synology administrators 그룹만 접근할 수 있는지 확인한다.

## 무선 연결

Android 11 이상에서 개발자 옵션 → 무선 디버깅 → 페어링 코드로 기기 페어링을 연다.
웹에서 태블릿의 IP, 페어링 포트와 코드를 입력해 페어링한다.
연결할 때는 무선 디버깅 기본 화면의 연결 포트를 사용한다.
Docker 네트워크에서는 자동 검색이 제한될 수 있다. 재부팅 후에는 포트 변경 여부를 확인한다.

## 매니저 재배치

- `/shared/.android`는 NAS의 NFS 볼륨이다. 매니저가 바뀌어도 ADB 키를 재사용한다.
  기존 로컬 키로 이미 페어링했다면 이전 배포를 중지한 뒤 키를 이전하거나 다시 페어링한다.
- `/data`는 노드 로컬 볼륨이다. 앱이 사용하는 [SQLite WAL](https://sqlite.org/wal.html)은
  네트워크 파일시스템을 지원하지 않는다. 다른 매니저에 배치되면 해당 노드의 앱 설정과 DB를
  사용하므로 기기 주소, 계정과 설정을 다시 입력해야 할 수 있다. SSO는 edge가 계속 적용한다.
- NAS에 연결할 수 없으면 새 태스크가 시작되지 않을 수 있다. 복제본은 한 개로 유지한다.

호스트명 변경 시 SSO 콜백, 앱의 Traefik 라벨과 초기화 명령을 수정한다. 기존 볼륨에서는
/data/config.json의 allowedHosts도 변경하고 앱을 재시작한다.
