# portainer 스택: Portainer CE와 Swarm 에이전트

`portainer` 스택은 Git 연동 스택으로 만들지 않고 매니저에서 수동으로 관리합니다.
Portainer가 자기 자신을 업데이트하다 실패하면 다른 스택의 관리 기능까지 함께 멈추기 때문입니다.
이 Compose 파일은 수동 업데이트 때 적용할, 검토된 목표 상태입니다.
Renovate가 버전 변경 PR을 만들 수 있지만 병합해도 자동으로 배포되지 않습니다.

Portainer가 없는 새 클러스터에서는 `edge`를 먼저 배포한 뒤 매니저에서 `docker stack deploy`로 배포합니다.

```sh
docker stack deploy -c portainer/docker-compose.yml portainer
```

## 에이전트

에이전트는 Swarm 역할별로 나뉩니다. `agent`는 매니저에서,
`agent-worker`는 워커에서 실행됩니다.
Portainer의 진입점은 `agent`이므로 Docker API 협상 버전은 매니저만을 기준으로
결정되며, 모든 노드가 해당 버전을 지원해야 합니다.
현재 매니저의 최대 API 버전은 1.43이고 최신 워커 엔진도 이를 지원하므로,
워커가 더 최신 엔진을 사용해도 환경 연결이 깨지지 않습니다.
두 에이전트 서비스는 항상 같은 이미지 태그를 사용해야 합니다.
모든 노드가 같은 Docker API 버전을 지원하면 하나의 `agent` 서비스로 통합합니다.

모든 Swarm 노드는 Portainer Agent용 Docker 볼륨을 `/volume1/@docker/volumes`에 노출해야 합니다.

## 접속과 저장소

- 평소에는 Traefik과 Synology SSO를 거쳐 `https://portainer.nowstart.org`로 접속합니다([SSO](#sso)).
  서버만 `edge_public`에 연결하고 에이전트는 `portainer_default`에만 둡니다.
- 호스트 포트는 공개하지 않습니다. edge 장애로 웹 화면에 접속할 수 없으면 매니저에서 `docker` CLI로 `edge` 스택을 복구합니다.
- Portainer 데이터는 NFS(`100.100.1.1:/volume1/docker/portainer`)에 둡니다.
  서버 태스크가 배치될 매니저는 이 경로를 NFSv4로 마운트할 수 있어야 합니다.

## SSO

Portainer 로그인은 두 단계입니다.

1. `edge`의 `oauth2-proxy-portainer`가 `portainer.nowstart.org`로 들어오는 모든 요청을 ForwardAuth로 먼저 검사합니다.
   Synology SSO에 로그인한 `administrators` 그룹만 통과합니다.
2. 그다음 Portainer 로그인 화면에서 Portainer에 설정한 Synology OAuth나 내부 계정으로 로그인합니다.

Portainer의 OAuth 설정은 저장소가 아니라 Portainer 데이터(`portainer_data`)에 저장되므로 Settings → Authentication에서 확인합니다.
Portainer OAuth만으로는 로그인 화면이 잠기지 않아 앞에 ForwardAuth를 둡니다.

- OAuth를 켜도 초기 관리자의 비밀번호 로그인과 로그인 API가 남아 있습니다. ForwardAuth가 없으면 둘 다 인터넷에 그대로 노출됩니다.
- CE는 SSO 그룹으로 접근을 제한하거나 관리자 권한을 주지 못합니다. 그룹 기반 팀 자동 배정은 Business Edition 기능이라
  `administrators` 그룹 제한은 ForwardAuth가 맡습니다.
- ForwardAuth가 있으면 비밀번호 대입이나 로그인 전 단계의 취약점에 닿기 전에 SSO부터 통과해야 합니다.

이 스택은 `edge`가 정의한 `portainer-auth` 미들웨어를 참조합니다.
미들웨어가 없으면 Traefik이 이 router를 만들지 않습니다. 그러면 Portainer는 `404`로 응답하고, SSO 없이 열리는 대신 접속이 끊깁니다.
그래서 다음 순서로 적용합니다.

1. Synology SSO Server에 ForwardAuth용 OIDC 앱을 새로 등록합니다([edge 안내](../edge/README.md#관리-화면-sso)).
   Portainer 자체 OAuth가 쓰는 앱과는 따로 둡니다.
2. Portainer의 `edge` 스택 환경 변수에 `PORTAINER_SSO_CLIENT_ID`, `PORTAINER_SSO_CLIENT_SECRET`, `PORTAINER_SSO_COOKIE_SECRET`을 넣습니다.
3. 변경을 `main`에 병합하고, `edge_oauth2-proxy-portainer`가 매니저마다 실행 중인지 확인합니다.
4. 매니저에서 이 스택을 다시 배포합니다. 바뀐 것은 `deploy.labels`뿐이라 Portainer 태스크는 재시작되지 않습니다.

```sh
docker service ps edge_oauth2-proxy-portainer
docker stack deploy -c portainer/docker-compose.yml portainer
```

배포 후 시크릿 창에서 다음을 확인합니다.

- `https://portainer.nowstart.org/`가 Synology SSO로 이동하고, 관리자 로그인 후 Portainer 로그인 화면이 나옵니다.
- Portainer 로그인 화면의 Synology OAuth 로그인이 이어서 성공합니다.
- `administrators`가 아닌 계정은 SSO 단계에서 거부됩니다.
- 로그인 전 API 호출(`curl -s -o /dev/null -w '%{http_code}\n' -H 'Accept: application/json' https://portainer.nowstart.org/api/status`)이 `401`입니다.
- 컨테이너 콘솔과 로그 스트리밍(WebSocket)이 동작합니다.

운영 중 주의할 점입니다.

- SSO 세션은 1시간 후 끝납니다. 그 뒤에는 화면의 API 호출이 `401`로 실패해 Portainer 로그인 화면으로 돌아갑니다.
  이때 페이지를 새로고침하면 SSO로 이동합니다.
- 외부에서 액세스 토큰(`X-API-Key`)이나 웹훅 URL로 Portainer API를 호출할 수 없습니다.
  GitOps 자동 업데이트는 Portainer가 GitHub를 폴링하는 바깥 방향 연결이라 영향이 없습니다.
  웹훅이나 외부 API 호출이 필요해지면 해당 경로만 예외로 둘지 따로 검토합니다.
- 이 인증은 Traefik을 거쳐 들어오는 요청만 막습니다. `edge_public`에 연결된 다른 서비스는 Portainer 서버의 9000 포트에
  직접 닿으므로, Portainer 자체 로그인에는 계속 강한 비밀번호를 씁니다.
- SSO나 `edge` 장애로 웹 화면에 들어갈 수 없으면 매니저에서 `docker` CLI로 `edge` 스택을 복구합니다.
  미들웨어 라벨을 지워 SSO 없이 여는 방식으로 우회하지 않습니다.
