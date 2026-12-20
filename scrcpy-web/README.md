# Android 화면 원격 조작

[ws-scrcpy-web](https://github.com/bilbospocketses/ws-scrcpy-web) 공개 이미지를 사용한다.
앱은 스택 전용 네트워크에서만 수신한다. edge_public에는 Basic 인증을 담당하는 Nginx만 연결한다.
호스트에 포트를 게시하지 않는다.

## 배포

1. edge 스택을 먼저 배포한다. Cloudflare Tunnel에서 scrcpy-web.nowstart.org가
   Traefik으로 연결되는지 확인하고 HTTPS로만 접근한다.
2. Swarm 매니저에서 전용 비밀번호를 설정한다. htpasswd는 apache2-utils에 포함된다.

   ```sh
   htpasswd -nB admin | docker secret create scrcpy_htpasswd -
   ```

3. Portainer에서 스택 이름 scrcpy-web, 경로 scrcpy-web/docker-compose.yml을 지정한다.
   SCRCPY_NODE에는 태블릿에 접근 가능한 Linux x86_64 노드의 Swarm 호스트명을 넣는다.
   최초 실행 시 ADB 다운로드를 위해 인터넷 연결이 필요하다.
4. https://scrcpy-web.nowstart.org 에서 admin으로 인증한다.
   앱 자체 로그인도 사용하려면 초기 설정 시에만 SCRCPY_SETUP=1로 배포한다.
   이때 프록시 인증을 통과하면 앱 로그인 없이 관리자 설정을 바꿀 수 있다.
   Settings → Users에서 관리자 계정과 비밀번호를 만들고 로그인을 활성화한 뒤
   SCRCPY_SETUP=0으로 재배포한다. 기본값은 0이다.

## 무선 연결

Android 11 이상에서 개발자 옵션 → 무선 디버깅 → 페어링 코드로 기기 페어링을 연다.
웹에서 태블릿의 IP, 페어링 포트와 코드를 입력해 페어링한다.
연결할 때는 무선 디버깅 기본 화면의 연결 포트를 사용한다.
Docker 네트워크에서는 자동 검색이 제한될 수 있다. 재부팅 후에는 포트 변경 여부를 확인한다.

앱 설정, 계정과 ADB 키는 해당 노드의 data 볼륨(/data)에 저장된다.
호스트명 변경 시 Traefik 라벨과 초기화 명령을 수정한다. 기존 볼륨에서는
/data/config.json의 allowedHosts도 변경하고 앱을 재시작한다.
