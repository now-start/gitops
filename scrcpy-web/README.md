# Android 화면 원격 조작

공식 scrcpy 4.0 Linux x86_64 바이너리와 noVNC를 사용한다. 한 스택에서 폰 한 대를 제어한다.
브라우저를 닫아도 폰의 앱은 계속 실행된다. 충전 중에는 화면이 켜져 있을 수 있다.

1. main 반영 후 Build scrcpy-web 워크플로우가 GHCR에 이미지를 게시했는지 확인한다.
   비공개 패키지라면 Portainer에 GHCR 읽기 권한을 등록한다.
2. Swarm 매니저에서 아래 명령으로 전용 비밀번호를 설정한다. htpasswd는 apache2-utils에 포함된다.
   비밀번호와 ADB 키는 Git에 넣지 않는다.

   ```sh
   htpasswd -nB admin | docker secret create scrcpy_htpasswd -
   ```

3. edge 배포 후 Portainer에 스택 이름 scrcpy-web, 경로 scrcpy-web/docker-compose.yml을 등록한다.
   SCRCPY_NODE에는 폰에 접근 가능한 Linux x86_64 노드의 Swarm 호스트명을 입력한다.
   SCRCPY_PHONE에는 Android 11 이상 개발자 옵션 → 무선 디버깅 기본 화면의 IP:연결포트를 입력한다.
   SCRCPY_RES는 선택 사항이며 폰 해상도에 맞춰 1080x2400x24 등의 값을 쓴다.
4. 폰에서 ‘페어링 코드로 기기 페어링’을 열고 Portainer의 컨테이너 콘솔에서 아래 명령을 실행한다.
   첫 명령에만 팝업의 페어링 포트를 사용한다. 안내가 나오면 코드를 입력한다.

   ```sh
   adb pair <폰IP>:<페어링포트>
   adb connect "$PHONE"
   adb -s "$PHONE" get-state
   ```

   device가 표시되면 자동으로 화면 연결을 시도한다. 키는 해당 노드의 adb_keys 볼륨에 보존된다.
   재부팅이나 Wi-Fi 변경으로 연결 포트가 바뀌면 SCRCPY_PHONE을 갱신하고 재배포한다.
5. Cloudflare Tunnel에서 scrcpy-web.nowstart.org가 기존 Traefik으로 연결되는지 확인한다.
   https://scrcpy-web.nowstart.org 에서 admin 계정으로 로그인한다.
   웹과 WebSocket은 Nginx Basic 인증을 사용한다. HTTPS로만 접근하고 ADB 포트를 인터넷에 공개하지 않는다.
   호스트명 변경 시 Compose 라벨과 nginx.conf의 Origin 검사도 함께 변경하고 이미지를 다시 빌드한다.

헬스체크는 웹 및 VNC 프로세스를 확인한다. 폰 연결 상태는 adb devices로 별도 확인한다.
