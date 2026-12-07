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

- 평소에는 Traefik을 거쳐 `https://portainer.nowstart.org`로 접속합니다. 서버만 `edge_public`에 연결하고
  에이전트는 `portainer_default`에만 둡니다.
- 호스트 포트는 공개하지 않습니다. edge 장애로 웹 화면에 접속할 수 없으면 매니저에서 `docker` CLI로 `edge` 스택을 복구합니다.
- Portainer 데이터는 NFS(`100.100.1.1:/volume1/docker/portainer`)에 둡니다.
  서버 태스크가 배치될 매니저는 이 경로를 NFSv4로 마운트할 수 있어야 합니다.
