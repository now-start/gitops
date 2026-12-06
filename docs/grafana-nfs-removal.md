# Grafana NFS 제거와 로그인 폼 전환 절차

`grafana` 스택의 `/data`를 NOW_START의 NFS(`/volume1/docker/grafana`)에서 노드 로컬 볼륨 `grafana_lgtm_data`로 옮기고,
SSO 버튼과 함께 로컬 `admin` 계정의 로그인 폼을 여는 절차입니다. 이전이 끝나면 Grafana는 NFS를 쓰지 않으며,
Synology SSO가 멈춰도 `admin`으로 로그인할 수 있습니다.

`grafana/otel-lgtm` 이미지는 Grafana와 Prometheus·Loki·Tempo·Pyroscope를 한 컨테이너에서 실행하고, 모두 `/data` 아래에 씁니다.
전체를 그대로 복사하므로 대시보드·사용자·알림 규칙과 이전 텔레메트리 기록이 유지됩니다.

| `/data` 항목 | 내용 |
| --- | --- |
| `grafana/data/grafana.db` | Grafana DB(SQLite): 사용자, 대시보드, 폴더, 알림 규칙, 연락처 |
| `grafana/plugins` | 설치한 플러그인 |
| `prometheus`, `loki`, `tempo`, `pyroscope` | 메트릭, 로그, 트레이스, 프로파일 |

텔레메트리가 노드 로컬 디스크에 있어 다른 노드로 옮겨 가면 기록이 따라가지 않으므로, Grafana는 `GRAFANA_NODE`(기본값 `NOW_START`)
한 노드에 고정합니다. NOW_START는 메모리 예약 2.5G를 받을 여유가 있는 노드이고, NFS 원본이 그 노드의 로컬 경로라 복사가 노드 안에서 끝납니다.
지금도 NOW_START가 멈추면 NFS가 함께 멈추므로 가용성은 이전과 같습니다.

## 진행 순서

3단계에서 Grafana를 멈추고 5단계에서 다시 띄우므로 그동안 대시보드를 열 수 없고, 앱이 보내는 텔레메트리도 받지 못합니다.

GitOps 변경은 먼저 머지해도 됩니다. Portainer에 `GRAFANA_ADMIN_PASSWORD`가 아직 없으므로 자동 배포는 필수 변수 오류로 거부되고,
기존 서비스가 NFS를 쓰는 그대로 계속 실행됩니다. 변수는 4단계 복사가 끝난 뒤 넣습니다.
먼저 넣으면 빈 볼륨으로 시작해 새 DB가 만들어집니다. 원본 NFS 데이터는 그대로 남으므로 그때는 3단계부터 다시 진행합니다.

## 1. admin 비밀번호 바꾸기

로그인 폼이 닫혀 있던 동안 로컬 `admin` 계정은 쓰이지 않았으므로 설치할 때의 기본 비밀번호 `admin`이 남아 있을 수 있습니다.
로그인 폼을 열기 전에 바꿉니다. Grafana의 API 기본 인증(basic auth)은 로그인 폼과 별개로 기본값이 켜짐이라,
비밀번호가 기본값이었다면 그동안에도 `admin:admin`으로 API를 쓸 수 있었습니다.

1. `openssl rand -hex 24`로 비밀번호를 만들어 보관합니다. 5단계의 `GRAFANA_ADMIN_PASSWORD`에도 같은 값을 넣습니다.
2. 지금 Grafana에 SSO 관리자(`administrators` 그룹)로 로그인해 `https://grafana.nowstart.org/admin/users`를 엽니다.
3. `admin`의 마지막 활동 시각을 확인합니다. 쓴 적이 없는데 최근 활동이 있으면 이전을 멈추고 먼저 조사합니다.
4. `admin`을 열어 비밀번호를 1번 값으로 바꿉니다.
   `admin`이 없으면 로컬 사용자를 새로 만들고 Grafana 서버 관리자 권한을 줍니다.
   `GRAFANA_ADMIN_PASSWORD`는 기존 DB에 계정을 만들거나 비밀번호를 바꾸지 않습니다.

## 2. GitOps 반영하기

이 변경을 `main`에 머지합니다. 자동 배포가 거부되어 기존 서비스가 그대로인지 확인합니다.

```sh
docker service ps grafana_grafana
```

## 3. Grafana 멈추기

매니저에서 서비스를 멈춥니다. Prometheus와 Loki가 디스크에 다 쓰고 끝나도록 반드시 멈춘 뒤 복사합니다.

```sh
docker service scale grafana_grafana=0
docker service ps grafana_grafana
```

실행 중(`Running`)인 태스크가 없어야 합니다.

## 4. NOW_START에서 데이터 복사하기

NOW_START에서 실행합니다. 원본은 읽기 전용으로 붙이므로 바뀌지 않으며, 그대로 롤백 지점이 됩니다.

```sh
ls /volume1/docker/grafana
```

`grafana`, `prometheus`, `loki` 등이 보여야 합니다.

스택이 만들 이름과 같은 볼륨을 스택 라벨을 붙여 먼저 만들고, 원본 전체를 복사합니다.
이미 `grafana_lgtm_data`가 있으면(변수를 먼저 넣어 빈 DB로 시작한 경우) `docker volume rm grafana_lgtm_data`로 지운 뒤 만듭니다.

```sh
docker volume create --driver local --label com.docker.stack.namespace=grafana grafana_lgtm_data
docker run --rm -v /volume1/docker/grafana:/from:ro -v grafana_lgtm_data:/to alpine:3.22 sh -ec '
  cp -a /from/. /to/
  du -s /from /to
  ls -l /to/grafana/data/grafana.db'
```

`du`의 두 값이 거의 같고 `grafana.db`가 보여야 합니다.

`GRAFANA_NODE`를 NOW_START가 아닌 노드로 정했다면 그 노드에서 볼륨을 만들고 [다른 노드로 옮기기](#다른-노드로-옮기기)처럼 옮깁니다.

## 5. 변수 넣고 다시 배포하기

Portainer의 `grafana` 스택에 변수를 넣고 다시 배포합니다. 복제본이 1개로 돌아옵니다.

- `GRAFANA_ADMIN_PASSWORD`: 1단계의 비밀번호
- `GRAFANA_NODE`: NOW_START가 아닌 노드에 둘 때만 그 노드의 hostname

## 6. 확인하기

- 태스크가 `GRAFANA_NODE`에서 실행되고, 시작 유예 5분 안에 healthy가 되는지 확인합니다.

  ```sh
  docker service ps grafana_grafana
  ```

- 아래 출력에 NFS 옵션(`type: nfs`)이 없고 `grafana_lgtm_data`만 보이는지 확인합니다.

  ```sh
  docker service inspect grafana_grafana --format '{{json .Spec.TaskTemplate.ContainerSpec.Mounts}}'
  ```

- 사생활 보호 창에서 `https://grafana.nowstart.org/login`에 로그인 폼과 SSO 버튼이 함께 보이고,
  `admin`과 1단계 비밀번호, SSO 둘 다 로그인되는지 확인합니다.
- 대시보드와 알림 규칙이 그대로인지, Explore에서 전환 전 시각의 메트릭·로그·트레이스가 조회되는지 확인합니다.
- 전환 뒤 앱의 텔레메트리가 새로 들어오는지 확인합니다.

## 롤백

- 변경을 되돌리고 Portainer에서 다시 배포하면 NFS 볼륨으로 돌아가 `/volume1/docker/grafana`를 씁니다.
  원본은 복사만 했으므로 전환 직전 상태이며, 로그인 폼도 다시 닫힙니다.
- 전환 뒤 쌓인 텔레메트리와 바꾼 대시보드는 로컬 볼륨에만 있습니다. 필요하면 되돌리기 전에 서비스를 멈추고
  4단계와 반대 방향으로 복사합니다.
- 안정될 때까지 `/volume1/docker/grafana`를 지우지 않습니다.

## 정리

안정된 뒤 다음을 정리합니다.

- 예전 볼륨을 지웁니다. 매니저 노드마다 `docker volume ls`로 `grafana_grafana_data`를 찾아 `docker volume rm`으로 지웁니다.
  NFS 정의만 담은 볼륨이라 NAS의 파일은 지워지지 않습니다.
- NAS의 `/volume1/docker/grafana`는 보관 기간이 지나면 정리합니다.

## 다른 노드로 옮기기

1. `docker service scale grafana_grafana=0`으로 멈춥니다.
2. 새 노드에서 4단계와 같이 `grafana_lgtm_data` 볼륨을 만들고, 지금 노드의 볼륨 내용을 옮깁니다.
   두 노드에서 `docker`를 실행할 수 있는 계정으로 진행합니다.

   ```sh
   docker run --rm -v grafana_lgtm_data:/from:ro alpine:3.22 tar -C /from -cf - . \
     | ssh NEW_NODE 'docker run --rm -i -v grafana_lgtm_data:/to alpine:3.22 tar -C /to -xf -'
   ```

3. Portainer에 `GRAFANA_NODE`를 새 노드의 hostname으로 넣고 다시 배포합니다.

옮기지 않고 `GRAFANA_NODE`만 바꾸면 새 노드에서 빈 DB로 시작해 대시보드와 기록이 사라지고,
`admin`은 `GRAFANA_ADMIN_PASSWORD`로 새로 만들어집니다.

## 남은 제약

- Grafana는 `GRAFANA_NODE` 한 노드에서만 실행합니다. 그 노드가 멈추면 위 절차로 옮기기 전까지 Grafana도 멈춥니다.
- 로컬 볼륨은 복제되지 않습니다. NOW_START에서는 `/volume1/@docker/volumes` 아래에 있으며,
  공유 폴더가 아니므로 `/volume1/docker`를 대상으로 한 DSM 스냅숏·Hyper Backup에 들어가지 않습니다.
- `GRAFANA_ADMIN_PASSWORD`는 새 DB를 만들 때만 쓰입니다. 화면에서 `admin` 비밀번호를 바꾸면 Portainer 값도 같이 바꿔 둡니다.
- 이미지의 Loki 설정에 보존 기간이 없어 로그가 계속 쌓입니다. 이전에도 같은 NOW_START 디스크에 쌓였으므로 사용량은 달라지지 않습니다.
