# Android 단일 모듈 빌드

호출 저장소는 Gradle Wrapper와 표준 debug/release 변형을 제공한다. workflow_call 호출 시 contents: read 만 부여하고 검토한 GitOps 커밋 SHA로 고정한다. 기본값은 app, JDK 17, API 35, Build Tools 35.0.0이다. module, java, platform, build-tools 입력으로 지정할 수 있다.

- reusable-android-ci.yaml은 lintDebug, testDebugUnitTest, assembleDebug, assembleRelease를 실행한다. module/build/outputs/apk/release/*-unsigned.apk 한 개를 unsigned.apk로 올리고 artifact 출력으로 이름을 반환한다. 보존 기간은 3일이다.
- reusable-android-release.yaml은 기본 브랜치의 workflow_dispatch에서만 빌드와 서명을 진행한다. application-id, version-name, version-code(숫자), certificate-sha256(구분자 없는 64자리 16진수)을 지정한다. 신뢰할 수 있는 호출자가 별도 키를 준비하고 KEYSTORE_BASE64, STORE_PASSWORD, KEY_ALIAS, KEY_PASSWORD를 명시적으로 매핑한다. secrets: inherit 사용을 피한다.
- 서명 작업은 코드를 체크아웃하지 않는다. 검증 후 dist/release.apk와 dist/SHA256SUMS를 7일간 보관한다. 공개 저장소의 아티팩트는 열람될 수 있다. 서명 실행 전 배포 범위를 확인한다. 태그 생성, GitHub Release 게시, 설치 및 프로젝트별 메타데이터 생성은 포함하지 않는다.
