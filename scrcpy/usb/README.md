# Backup의 USB 연결

Backup에 데이터 케이블로 폰을 연결하고 [개발자 옵션 → USB 디버깅](https://developer.android.com/tools/adb?hl=ko#Enabling)을 켠다. 폰을 잠금 해제하고 해당 서버의 디버깅 연결인지 확인한 후 허용한다. 신뢰하는 전용 폰이라면 항상 허용을 선택할 수 있다. 승인하지 않은 기기를 강제로 연결하지 않는다.

[기존 웹](https://scrcpy.nowstart.org)에 로그인하면 보통 두 번의 5초 조회 주기 안에 기기가 나타난다. 새 IP 입력, 무선 디버깅 페어링과 휴대폰의 TCP 디버깅 포트가 필요 없다. 물리적인 USB 연결은 계속 자동 연결 대상이다. 중지하려면 케이블을 분리하거나 폰의 USB 디버깅을 끈다.

## 배치

```text
Backup
  Android USB ff/42/01
    ↕
  scrcpy-usb-backup   네트워크 없음
    ↕ scrcpy_usb_run 볼륨의 Unix 소켓
  scrcpy_usb-relay    전용 내부 오버레이만 연결
    ↕ scrcpy_usb_link
NOW_START
  scrcpy_scrcpy       127.0.0.1 기기별 리스너 → 기존 ADB → 기존 웹
```

- [Swarm 서비스](https://docs.docker.com/reference/cli/docker/service/create/)에는 동적으로 바뀌는 USB 장치 번호에 대한 [장치 제어 규칙](https://docs.docker.com/reference/cli/docker/container/run/#using-dynamically-created-devices---device-cgroup-rule)을 지정할 수 없다. Backup에서 로컬 컨테이너를 한 번 설치하고 재부팅 시 Docker가 재시작하도록 한다. 스택 이름은 `scrcpy`로 고정한다.
- 호스트 컨테이너만 USB 장치 파일을 읽고 쓸 수 있다. Linux usbfs 장치 번호 189에 대한 읽기·쓰기 규칙은 같은 종류의 다른 USB 장치도 포함한다. 따라서 신뢰하는 노드에서만 사용한다. 프로그램은 ADB의 벌크 인터페이스만 열고 다른 드라이버를 분리하지 않는다. 한 번에 최대 16대를 탐색한다.
- 컨테이너는 UID 0, GID 1000으로 실행하며 모든 Linux capability를 내린다. 루트 파일시스템을 읽기 전용으로 두고 Unix 소켓에만 그룹 쓰기를 허용한다. 웹과 중계기는 Docker 소켓과 장치 파일에 접근하지 않는다. 노드에 포트를 게시하지 않는다. 전용 내부망에는 다른 서비스를 연결하지 않는다. 노드 간 전송은 기존 Tailscale 경로를 전제로 한다.
- [ADB의 USB 전송 규칙](https://android.googlesource.com/platform/packages/modules/adb/+/refs/heads/main/docs/dev/zero_length_packet.md)을 따라 헤더와 본문을 구분하고 필요한 경우 길이 0인 패킷을 보낸다. 인증 교환을 포함한 패킷을 그대로 전달한다. ADB 키와 사용자 DB는 기존 웹에서 관리한다. 중계기는 일련번호를 로그에 남기지 않는다.
- USB 리스너는 웹 컨테이너의 루프백에만 바인딩한다. 무선 재연결 루프는 이 주소를 무시한다. 동일한 폰의 무선과 USB 연결을 동시에 사용하면 웹이 같은 일련번호에 마지막으로 본 주소를 저장할 수 있어, USB를 분리한 뒤 무선 주소를 다시 입력해야 할 수 있다.

## 초기 설치와 점검

리뷰한 동일한 Git 리비전의 `agent.py`, `install.sh`를 Backup의 같은 디렉터리에 두고 그 위치에서 실행한다. 기본 설치는 기존 이름의 다른 컨테이너를 교체하지 않는다. Python 이미지는 다이제스트로 고정하며 호스트에 Python을 설치하지 않는다.

```sh
sudo sh install.sh
sudo sh install.sh status
```

스택 업데이트가 완료된 뒤 Backup에서 다음 명령으로 확인한다.

```sh
sudo docker service ls --filter name=scrcpy_
sudo docker inspect -f '{{.State.Health.Status}}' scrcpy-usb-backup
relay=$(sudo docker ps -q --filter label=com.docker.swarm.service.name=scrcpy_usb-relay)
sudo docker exec "$relay" node /usb.mjs status
web=$(sudo docker service ps --filter desired-state=running --no-trunc -q scrcpy_scrcpy | head -1)
sudo docker service logs --raw "$web" 2>&1 | grep '\[usb\]' | tail -1
```

- 웹 로그는 상태가 바뀔 때만 기록된다. 현재 실행 중인 웹 태스크의 마지막 USB 로그와 중계기의 실시간 응답을 함께 확인한다.
- `status`가 `attached=0`이면 소켓을 통해 연결했고 현재 인식한 USB 디버깅 인터페이스가 없다. 릴레이의 자체 상태 검사는 리스너만 확인하므로 이 명령과 구분한다.
- `relay unavailable`이면 호스트 컨테이너, 볼륨 이름, 소켓 권한과 전용 오버레이를 확인한다. 세 번 연속 실패하면 USB 연결만 정리하고 이후 다시 시도한다. 이 경로가 없어도 기존 무선 연결은 계속 관리한다.
- `authorization`은 승인 대기, `ready`는 ADB 연결 상태다. `ready` 상태에서도 웹 영상과 제어는 기기에서 별도로 확인한다. `EBUSY`는 다른 프로세스가 장치를 사용하는 경우다. 자동으로 강제 점유하지 않는다.
- 기기 한 대의 화면과 제어를 확인한 뒤 분리, 재연결, 두 대 동시 사용과 기존 무선 기기를 확인한다. 디버깅을 승인하지 않은 상태에서도 제어되지 않아야 한다.

## 업데이트와 철회

`usb.mjs` 변경 시 Swarm config 이름과 두 참조를 함께 올린다. 호스트 에이전트 변경 시 기존 스크립트로 `sudo sh install.sh remove`를 실행한 뒤 새 리비전으로 다시 설치한다. 제거 명령은 관리 라벨을 확인하고 해당 컨테이너 하나만 중지·삭제한다. 전체 철회 시 스택 PR을 되돌리고 호스트 에이전트를 제거한다. 기존 무선 기기 DB와 ADB 키 볼륨을 삭제하지 않는다.
