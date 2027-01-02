# Android 화면 원격 조작

[ws-scrcpy-web](https://github.com/bilbospocketses/ws-scrcpy-web) 공개 이미지를 사용한다.
edge의 `private` 진입점이 웹, API, WebSocket 연결 요청에 공통 ForwardAuth를 적용한다.
로그인 경로 /oauth2/는 OAuth2 Proxy가 처리한다. Traefik은 `edge_private`를 통해 웹에 접근한다.
웹은 USB 중계기와 통신하기 위해 전용 내부망 `scrcpy_usb_link`에도 연결한다. 호스트에 포트를 게시하지 않는다.

## 웹 시작과 영상 진단

이미지가 앱 계정으로 전환한 후 [start-web.sh](start-web.sh)가 공유 ADB 경로를 확인하고, 최초 접속 설정과 로컬 로그 경로를 준비한다. 스크립트를 변경하면 스택의 `start_web_vN` 번호도 올린다.

웹 서버에만 [첫 영상 패킷 보존 패치](media/README.md)를 적용한다. **새 Swarm에서 복구할 때는 스택 배포 전에 외부 config를 준비해야 한다.** 기존 Swarm의 재시작과 재배포에서는 같은 config를 재사용한다. 이미지 버전을 변경할 때는 이 패치의 제거 조건도 확인한다.

0.5.13은 기존 볼륨에 `/data/logs`를 만들 때 소유자가 root로 남을 수 있다. 앱이 쓸 수 없는 빈 디렉터리만 같은 위치에 다시 만든다. 파일이 있으면 보존하고 경고 후 기동한다. 심볼릭 링크는 교체하지 않는다.

검은 화면이 나타나면 스트림을 닫은 뒤 웹 컨테이너에서 `grep 'stream summary after' /data/logs/ws-scrcpy-web.log | tail -3`으로 첫 설정 패킷과 키프레임의 도착 시각을 확인한다. 둘 다 수신했다면 브라우저의 디코딩 결과도 대조한다. 기기 식별 정보가 포함될 수 있는 원본 로그는 공유하지 않는다.

## 태블릿에서 타워봇 업데이트

1. [scrcpy 웹](https://scrcpy.nowstart.org/)에서 관리자 계정으로 로그인한다. 새 기기라면 Android 무선 디버깅에서 이 서버와 먼저 페어링하고 연결한다.
2. 연결된 **SM-X236N** 카드에서 **타워봇 업데이트**를 누른다. 설치 버전과 최신 정식 버전을 조회한다. 같은 버전이면 APK 다운로드와 앱 중지 없이 끝난다.
3. 새 버전이 있으면 **업데이트 적용**을 누른다. 연속 전투 중이면 게임을 화면에 둔다. 진행 중인 판의 기록이 저장될 때까지 최대 6시간 기다린다. 전투 대기 중에는 15초마다 기기 상태를 확인한다. 설치 직전까지 **업데이트 취소**가 가능하다. 태블릿에서 취소 응답을 받지 못하면 오류가 표시된다. 이때는 전투가 끝나면 봇이 멈출 수 있으므로 기기에서 상태를 확인한다.
4. 설치와 기록 확인 후 진행 중이던 연속 전투만 재개한다. 정지 상태로 시작했다면 그대로 둔다. 수동 중지, 한 판 실행, 연결 변경, 저장 오류가 있으면 자동 진행을 중단한다. 앱 교체 후 기기가 잠겼거나 다른 앱이 열려 있으면 전투를 자동 재개하지 않는다.

버튼은 등록된 무선 태블릿용이다. USB 중계 기기와 다른 모델에는 표시하지 않는다. 타워봇 1.6.31 이하는 기존 저장소(ID `1503233292`)의 `docs/deploy-ko.md`에 있는 첫 교체 절차를 먼저 거쳐야 한다. 게임 자체는 업데이트하지 않는다.

연결이 잠시 끊기거나 게이트웨이가 응답하지 않으면 관리자 권한, 버전, 작업 상태 조회만 한 번 다시 시도한다. 로그인 요청, 권한 거부, 유효 기간 만료, 서버가 반환한 오류 정보는 그대로 처리한다. **적용과 취소는 자동으로 다시 보내지 않는다.** 응답이 없으면 새로고침 후 같은 계정으로 로그인해 **타워봇 업데이트**에서 먼저 현재 상태를 확인한다.

### 배포 및 확인

- 기존 이미지에 읽기 전용 Swarm config로 대시보드 HTML과 클라이언트를 넣는다. 0.5.13의 `/app/dist/public` 경로와 기존 번들 이름, 기기 카드 구조를 사용한다. 이미지 버전을 올릴 때 이 세 항목과 실제 스트리밍을 확인한다. 스크립트나 HTML을 고칠 때는 해당 config의 버전도 올린다.
- `/_towerbot/`만 전용 내부 리스너로 전달한다. 기존 private ForwardAuth에 더해 내부 Traefik의 `/oauth2/userinfo`와 로컬 scrcpy의 `/api/auth/me`로 SSO 및 인스턴스 쿠키와 관리자 역할을 확인한다. POST에는 같은 출처, 전용 헤더와 JSON이 필요하다. 업데이트 확인 후 2분 내 같은 세션과 기기에서 한 번만 적용할 수 있다.
- 설치에 사용하는 파일은 [타워봇 정식 릴리스](https://api.github.com/repositories/1503233292/releases/latest)로 고정한다. 저장소 이름 변경 전후 모두 ID `1503233292`의 릴리스와 자산 API만 사용한다. 릴리스의 JSON과 APK 해시, 패키지, 공개 인증서 지문 필드를 확인하고 APK를 `/data/towerbot-cache`에 보관한다. 캐시를 읽을 때와 설치용 사본을 만들 때 다시 해시를 확인한다. APK 자체의 서명 호환성은 Android 패키지 관리자가 기존 앱을 교체할 때 검사한다. 기기 일련번호와 전송 ID, 설치 전후의 버전·해시·기록 수·마지막 전투 ID도 확인한다.
- 적용 요청은 서버 메모리에서 진행된다. 브라우저를 닫아도 적용은 계속된다. 로그인이 만료되면 새로고침 후 같은 SSO 계정과 scrcpy 관리자 계정으로 다시 로그인한다. **타워봇 업데이트**를 누르면 진행 상태를 확인하고 설치 전까지 취소할 수 있다. 진행 중인 작업은 두 계정의 식별자에서 계산한 해시로 구분한다. 아직 적용하지 않은 확인 토큰은 이전 세션에서만 유효하다. 스택 재시작 후에는 다시 로그인해 버전과 전투 상태를 확인한다. 설치 여부가 불명확하면 앱을 지우지 않는다.
- 배포 후 관리자로 접속해 기기 목록, 태블릿 카드에서 버전 조회, 기존 스트림을 확인한다. 컨테이너 상태 검사는 기존 `/api/config` 정상 응답과 쿠키 없는 업데이트 접근 거부를 함께 확인한다. 롤백 시 이전 Compose 및 config를 사용하고 기존 볼륨은 유지한다.

## 같은 스택에서 서비스 키만 변경하는 경우

이미 `scrcpy` 스택에서 `scrcpy_app`을 실행 중이면 볼륨을 복사하지 않는다.
서비스 이름이 바뀌면 `stop-first`만으로 동시 실행을 막을 수 없다.

1. Portainer에서 이 스택의 Git 자동 업데이트를 잠시 끈다.
2. 매니저에서 `docker service scale scrcpy_app=0`을 실행한다.
   `docker service ps scrcpy_app`에서 실행 중인 태스크가 없고 NOW_START에서
   `docker ps -q --filter label=com.docker.swarm.service.name=scrcpy_app` 출력이 비었는지 확인한다.
3. 새 Compose를 배포한 뒤 `scrcpy_scrcpy`가 1/1이고 기존 데이터와 기기가 보이는지 확인한다.
   이전 서비스가 0/0으로 남았다면 `docker service rm scrcpy_app`으로 서비스만 제거한다.
   `scrcpy_data`와 `scrcpy_shared`는 유지한다.
4. Git 자동 업데이트를 다시 켠다.

## 기존 스택 이름 변경 시 데이터 이전

신규 설치는 이 절차를 건너뛴다. 기존 `scrcpy-web` 스택은 이름을 바꾸면 로컬 볼륨과
NFS 경로가 모두 달라진다. 먼저 아래 배포 절차의 SSO 콜백을 추가하고 이전 주소는 검증까지 유지한다.

1. Portainer에서 이전 스택의 Git 자동 업데이트를 멈추고 NOW_START에서
   `docker service scale scrcpy-web_app=0`으로 기존 태스크를 종료한다. 실행 중인 태스크가
   없는지 확인하고 원본 볼륨과 NAS 키를 백업한다.
2. 새 볼륨 `scrcpy_data`와 NAS 경로 `/volume1/docker/scrcpy`가 비어 있는지 확인한다.
   이미 데이터가 있으면 덮어쓰지 않는다. NOW_START에서 `docker volume create --label com.docker.stack.namespace=scrcpy scrcpy_data`를 실행한다.
   이전 볼륨 `scrcpy-web_data`는 읽기 전용, 새 볼륨은 쓰기 가능으로 임시 컨테이너에 마운트해
   원본 전체를 숨김 파일과 소유권까지 보존하며 복사한다. SQLite의 WAL 파일도 함께 복사한다.
3. NAS에서 `/volume1/docker/scrcpy-web/.android`를 `/volume1/docker/scrcpy/.android`로
   복사한다. UID/GID 1000:1000과 디렉터리 권한 0700을 확인하고 개인키를 출력하지 않는다.
4. 복사본의 `/data/config.json`에서 `allowedHosts`의 이전 호스트만 `scrcpy.nowstart.org`로
   교체한다. 기존 파일이 있으면 시작 스크립트가 자동으로 변경하지 않는다.
5. 새 스택을 아래 경로로 등록하고 관리자 로그인, 기기 목록과 화면 연결을 확인한 뒤
   이전 스택을 정리한다. 문제가 있으면 새 스택을 중지하고 이전 Git 리비전과 원본 볼륨으로 복구한다.

## 배포

1. [edge SSO 설정](../edge/README.md)에 따라 기존 Synology OIDC 앱에
   `https://scrcpy.nowstart.org/oauth2/callback`을 추가한다. 대시보드 콜백은 유지한다.
2. 최초 한 번만 private 진입점이 포함된 edge를 배포한다. Cloudflare Tunnel에서 scrcpy.nowstart.org가
   Traefik으로 연결되는지 확인하고 HTTPS로만 접근한다.
3. NOW_START에 `/volume1/docker/scrcpy`을 준비한다. ADB 개인키를 보관하므로
   컨테이너 UID/GID 1000:1000이 읽고 쓸 수 있도록 소유권과 접근 권한을 제한한다(권장 0700).
   NOW_START에서 `100.100.1.1`의 NFSv4 공유와 태블릿의
   무선 ADB 포트에 접근할 수 있어야 한다. 최초 ADB 다운로드에는 인터넷 연결도 필요하다.
4. Portainer에서 스택 이름 scrcpy, 경로 scrcpy/docker-compose.yml을 지정한다.
   웹과 무선 탐색은 NOW_START, USB 릴레이는 Backup에서 한 개씩 실행한다. 추가 환경 변수와 노드 라벨은 필요 없다.
5. https://scrcpy.nowstart.org 와 대시보드에서 각각 로그아웃 상태로 SSO 리디렉션을 확인한다.
   Synology administrators 그룹만 접근할 수 있는지 확인한다.
6. USB를 사용하려면 Backup에서 [호스트 에이전트 설치](usb/README.md#초기-설치와-점검)를 한 번 실행한다.
   스택이 정상이어도 에이전트가 없으면 USB 기기를 감지할 수 없다.

## 앱 관리자 최초 설정

Synology SSO는 Traefik 접근을 제어한다. 앱 자체 로그인까지 활성화해야 원격에서
설정·사용자·의존성을 관리할 수 있다. 새 로컬 DB에서는 기본적으로 관리자 작업이 403으로 거부된다.
[공식 컨테이너 초기 설정](https://github.com/bilbospocketses/ws-scrcpy-web/blob/v0.5.13/SECURITY.md#containers)에 따라
아래 작업 중에만 원격 관리를 허용한다. 상시 Compose 설정에 이 옵션을 넣지 않는다.

1. 위의 SSO 차단 검증을 먼저 마친다. 초기 설정 중에는 앱 로그인 없이도 직접 연결한 클라이언트가
   관리자가 될 수 있으므로 `edge_private`에 신뢰하는 서비스만 있는지 확인한다.
2. Swarm 매니저에서 임시 원격 관리를 켠다. 아래 명령은 같은 셸에서 실행한다.

   ```sh
   svc=scrcpy_scrcpy
   docker service update --env-add WS_SCRCPY_ALLOW_REMOTE_ADMIN=1 "$svc"
   ```

3. SSO로 접속한 뒤 **Settings → Users**에서 비밀번호가 있는 관리자 계정을 만들고
   앱 로그인(Sign-in)을 켜서 저장한다. 새 브라우저 세션에서 앱 관리자 로그인을 확인한다.
4. **실패하거나 중단해도 즉시** 다음 명령으로 임시 권한을 제거한다.
   최종 출력에서 원격 관리 변수가 없고 NOW_START 배치 조건이 유지되는지 확인한다.

   ```sh
   docker service update --env-rm WS_SCRCPY_ALLOW_REMOTE_ADMIN "$svc"
   docker service inspect "$svc" --format '{{json .Spec.TaskTemplate.ContainerSpec.Env}} {{json .Spec.TaskTemplate.Placement.Constraints}}'
   ```

5. 앱 로그인 후 설정을 열 수 있는지 확인한다. 기존 계정이 있는 DB에서는 다시 초기화하지 않는다.

## USB 연결

[Backup USB 에이전트 설치 및 점검](usb/README.md)을 한 번 완료한다. 이후 데이터 케이블로 Backup에 폰을 꽂고 최초 USB 디버깅을 승인하면 기존 웹에 자동으로 표시된다. 웹에서 IP 주소를 입력할 필요가 없다.

## 무선 연결

Android 11 이상에서 개발자 옵션 → 무선 디버깅 → 페어링 코드로 기기 페어링을 연다.
웹에서 태블릿의 IP, 페어링 포트와 코드를 입력해 페어링한다.
연결할 때는 무선 디버깅 기본 화면의 연결 포트를 사용한다.

### 실행 중 자동 재연결

앱 API가 준비되면 `reconnect.mjs`가 로컬 DB를 읽기 전용으로 열어 이전에 확인한 기기의
일련번호와 마지막 사설 IPv4 주소·포트를 읽는다. NAS의 기존 ADB 키로 연결하고
`get-state`와 일련번호를 확인한다. 새로 연결된 기기의 일련번호가 다르면 연결을 끊는다.

- 점검이 끝나면 10초 후 다시 확인한다. 연결 중인 기기는 그대로 두고, 수동으로 끊어도
  DB에 남은 기기는 재연결한다. 계속 제외하려면 앱에서 저장된 기기를 삭제한다.
- NOW_START의 discovery 서비스가 호스트 네트워크에서 10초마다 무선 디버깅 연결용
  mDNS 광고를 조회한다. 앱은 읽기 전용 공유 볼륨에서 최근 30초 이내의 결과를 읽고
  저장된 IP와 일련번호가 일치하는 새 포트를 먼저 시도한다. 광고가 없으면 마지막 주소를 사용한다.
  discovery에는 ADB 키와 앱 DB를 마운트하지 않는다.
- discovery는 웹 서버를 실행하지 않으므로 상태 검사에서 `/discovery/lan.json`을 확인한다.
  30초 이내에 갱신된 JSON 배열이면 기기가 없어도 정상이다. 파일이 없거나 오래됐거나
  읽을 수 없으면 검사에 실패한다. 시작 유예 시간은 30초이며 15초 간격으로 3회 연속
  실패하면 Swarm이 태스크를 교체한다.
- `docker service logs scrcpy_scrcpy --since 5m`에서 `[reconnect]` 로그를 확인한다.
  IP 변경, 무선 디버깅 비활성화, 페어링 해제는 직접 확인한다. 포트 스캔과 신규 페어링은 하지 않는다.
- 스크립트 수정 시 해당 Swarm config의 이름과 참조를 함께 올린다 (`reconnect_v4`, `discovery_v2`, `usb_v1`).
  로컬 테스트는 Node.js 24 이상에서 `node --test --test-concurrency=1 scrcpy/*.test.mjs`와 `python3 -B -m unittest discover -s scrcpy/usb`로 실행한다.

## 배치와 저장소

- 웹과 무선 탐색 서비스는 태블릿과 같은 LAN에 있는 NOW_START 매니저에 배치한다. USB 릴레이는 Backup에 배치한다. 노드가 중단되면 다른 노드로 자동 이전하지 않는다.
- `/shared/.android`에는 NAS의 NFS 볼륨으로 ADB 키를 유지한다.
- `/data`는 NOW_START의 로컬 볼륨이다. 앱이 사용하는 [SQLite WAL](https://sqlite.org/wal.html)은
  네트워크 파일시스템을 지원하지 않는다. 앱 계정과 기기 설정은 이 로컬 볼륨에 저장한다.

호스트명 변경 시 SSO 콜백, 앱의 Traefik 라벨과 초기화 명령을 수정한다. 기존 볼륨에서는
/data/config.json의 allowedHosts도 변경하고 앱을 재시작한다.
