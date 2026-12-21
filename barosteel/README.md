# barosteel 스택: 바로스틸 통합 앱

하나의 이미지와 DB를 사용한다. 모든 인스턴스가 모든 업무와 외부 API를 제공하며 Eureka 이름은 `barosteel`이다.
Spring Gateway discovery 라우팅을 쓰며 별도 Nginx·업무별 라우트·내부 HTTP 설정은 사용하지 않는다.

Config Server의 `barosteel.yaml`에서 DB(`postgres_haproxy`의 `barosteel` DB)와 `app.session.shared: true`를 제공한다.
앱 통신은 `platform_default`, DB 접속은 `postgres_client`를 쓴다. 0.4.0부터 세션을 DB에 두어 인스턴스끼리 통신하지 않으므로
망을 더 붙여도 앱 설정을 바꾸지 않는다.
공유 세션·로그인 제한·업로드 파일은 동일 DB에 저장된다. 푸시는 DB 작업 선점과 lease를 사용한다.
외부 발송 후 프로세스가 종료되는 경우 재전송 가능성이 있으므로 정확히 한 번 발송을 보장하지는 않는다.

`docker service scale barosteel_barosteel=3`으로 통합 앱을 증설하고 Compose의 `deploy.replicas`도 함께 맞춘다.
DB 연결 풀과 DB 처리 용량은 전체 인스턴스 수에 맞게 산정한다.

## 생존 및 준비 상태 검사

Config Server 공통 설정의 `management.endpoint.health.probes.enabled: true`로
`/actuator/health/liveness`와 `/actuator/health/readiness`를 활성화한다.
Docker healthcheck는 Compose의 `THC_PORT`(8081)·`THC_PATH`(`/actuator/health/readiness`)를
셸 없이 `/workspace/health-check`로 직접 검사하며, 관리 포트는 외부에 공개하지 않는다.
공통 규칙은 [상태 검사 정책](../docs/deploy-policy.md#상태-검사)을 따른다.

readiness는 기본적으로 앱의 요청 수락 상태를 나타내며 DB 등 외부 의존성을 자동 포함하지 않는다.
현재 Gateway/Eureka 구성에 readiness 기반 트래픽 제외가 연동됐다는 뜻은 아니다.
그 연동과 반복 배포 검증은 [barosteel #25](https://github.com/now-start/barosteel/issues/25)에서 관리한다.
별도 관리 포트 검사이므로 서비스 포트의 모든 장애를 감지하지는 못한다.
