# 첫 영상 패킷 보존

[GitOps #693](https://github.com/now-start/gitops/issues/693) · [ws-scrcpy-web 0.5.13 원본](https://github.com/bilbospocketses/ws-scrcpy-web/tree/e5eb76e10194aa6396a6b250169e3bad283a9abc) · [GPL-3.0-only](https://github.com/bilbospocketses/ws-scrcpy-web/blob/e5eb76e10194aa6396a6b250169e3bad283a9abc/LICENSE)

영상 헤더를 읽고 오디오를 기다리는 동안 초기 설정 정보와 키프레임이 사라질 수 있다. [2027-01-02 수정본과 회귀 검사](first-frame.patch)는 소켓에서 필요한 길이만 읽는다. 영상과 오디오의 수신 콜백을 등록한 뒤 대기 중인 데이터를 소비한다. 설정을 놓치면 재요청하는 기존 복구 동작은 유지한다.

## 배포와 복구

보관 대상은 원본 커밋, 소스 패치, 빌드 절차와 [SHA-256 목록](server.sha256)이다. 빌드한 서버 파일은 **관리자 전용 Swarm config**에 보관한다. 웹 서비스의 `/app/dist/index.js`에 읽기 전용으로 마운트한다. 탐색기, USB 중계기, APK, 웹 클라이언트와 안드로이드 측 서버는 원본을 사용한다.

아래 절차는 새로운 Swarm을 만들거나 해당 config를 복구할 때 사용한다. Linux, Node 24, npm 11, Git과 GNU coreutils를 사용한다. 빈 작업 폴더에서 원본을 고정된 태그로 내려받고 스크립트가 커밋을 재확인한다. 기존 저장소에서 직접 실행하지 않는다.

```sh
# gitops 저장소 최상위에서 시작
recipe="$PWD/scrcpy/media"
build=$(mktemp -d)
git clone --depth 1 --branch v0.5.13 https://github.com/bilbospocketses/ws-scrcpy-web.git "$build"
cd "$build"
sh "$recipe/build.sh"
sha256sum -c "$recipe/server.sha256"
```

두 명령의 성공을 확인한 뒤 대상 Swarm 매니저에서 검증한 파일로 config를 한 번 만든다. 원본은 한 줄이며 마지막에 개행을 추가하지 않는다.

```sh
docker config create scrcpy-web-0513-c7e4d1c8cb37 dist/index.js
```

기존 config는 덮어쓰지 않는다. 변경 시 새 SHA-256 앞 12자를 이름에 사용하고 [스택](../docker-compose.yml)의 참조와 해시 목록의 config 버전을 함께 변경한다. 시작 시 웹 서버와 해당 이미지의 다른 모듈 해시가 하나라도 다르면 실행을 중단한다. 기존 스택은 Swarm의 업데이트 실패 시 롤백을 사용한다.

## 다음 공식 버전과 롤백

- 새 이미지에서는 먼저 같은 태블릿으로 오디오를 켠 H.264 스트림을 두 번 연결한다. `stream summary`에서 첫 설정 패킷과 키프레임이 첫 일반 프레임보다 늦지 않은지, 브라우저에서 영상 재요청 전에 화면이 나오는지 확인한다. 기기 목록, 로그인과 타워봇 업데이트 조회도 확인한다.
- 공식 버전에서 해결되거나 이전 동작으로 복귀하려면 웹 서비스의 두 미디어 관련 마운트와 config 선언, 시작 스크립트의 해시 검사와 전용 테스트, 이 디렉터리를 함께 제거한다. 시작 스크립트의 config 버전을 갱신한다. 직전 배포로 되돌릴 경우 해당 PR을 되돌려도 된다.
- 외부 config는 스택에서 제거해도 유지된다. 필요했던 롤백 기간이 끝나고 어느 서비스도 참조하지 않을 때만 정리한다.
