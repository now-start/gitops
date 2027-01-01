# edge 스택: Cloudflare Tunnel과 Traefik

`edge` 스택은 Cloudflare Tunnel 커넥터(`cloudflared`), 클러스터 내부 라우터(Traefik),
Traefik 관리 화면과 scrcpy용 SSO 인증(`oauth2-proxy`), Traefik 전용 Docker API 프록시(`socket-proxy`)를 매니저마다 하나씩 실행합니다.
커넥터가 Cloudflare로 바깥 방향 연결을 만들므로 공유기 포트포워딩·DDNS 없이 외부 요청을 받고,
매니저 하나가 중단되어도 남은 커넥터로 요청이 들어옵니다. 네 서비스 모두 포트를 공개하지 않습니다.
`edge`는 다른 스택에 의존하지 않으므로 가장 먼저 배포합니다.

```text
사용자 → Cloudflare 엣지(TLS) → cloudflared → Traefik → 서비스
                                  (edge_public)   │
                                                  ├─ edge_public: platform_gateway, grafana, portainer, bitwarden, flame, pgadmin
                                                  ├─ edge_private: scrcpy
                                                  └─ edge_socket(내부 전용): socket-proxy → 매니저 Docker 소켓
```

| 네트워크 | 연결 대상 | 용도 |
| --- | --- | --- |
| `edge_public` | cloudflared, Traefik, Portainer 서버, `edge` 뒤에 배포하는 공개 서비스 | 공개 서비스용. `edge` 스택이 이름을 고정해 생성 |
| `edge_private` | Traefik, scrcpy 등 관리 서비스 | edge가 생성하는 관리 서비스 공용 overlay |
| `edge_socket` | Traefik, socket-proxy | 외부 연결이 없는 내부 전용 overlay |

- cloudflared는 `edge_public`에만 연결합니다. 데이터베이스 등 공개하지 않는 서비스에는 닿지 않습니다.
- Traefik은 Docker 소켓을 직접 마운트하지 않습니다. 소켓의 `:ro` 마운트는 API 쓰기 호출을 막지 못하므로,
  socket-proxy가 `GET`·`HEAD`만 통과시키고 Traefik swarm provider가 쓰는 버전·서비스·태스크·네트워크·노드
  조회만 허용합니다.
- 공개 서비스는 `edge_public`에 연결합니다. Portainer는 서버만 `edge_public`에 연결하고,
  각 노드의 Docker를 제어하는 agent는 `portainer_default`에만 둡니다.
- `platform`의 gateway와 `grafana`는 내부 통신용 `platform_default`를 유지하고 `edge_public`을 추가로 연결합니다.
  gateway는 HOSTNAME이 IPv4 두 개로 풀리므로 Config Server와 같은 대역의 주소를 골라 Hazelcast에
  사용하고 그 주소에만 바인딩합니다(platform 저장소 `docs/network-address-selection.md`).
- Traefik은 `edge_public`, `edge_private`, `edge_socket`에만 연결합니다. 앱이 있는 `platform_default`와 DB 망(`postgres_client`·`postgres_backend`)에는 닿지 않고,
  `edge`는 다른 스택의 네트워크에 의존하지 않습니다.

## 처음 설정

1. Cloudflare 대시보드 Networking → Tunnels에서 원격 관리 터널을 만들고, 설치 명령의 `--token` 뒤
   문자열을 `CLOUDFLARE_TUNNEL_TOKEN`에 넣습니다. 이미 사용 중인 터널의 토큰을 재사용해도 됩니다.
2. 다른 스택보다 먼저 `edge` 스택을 배포하고,
   터널 화면에서 커넥터가 매니저 수만큼 연결됐는지 확인합니다.
3. 터널 route는 `*.nowstart.org` → `HTTP` / `edge_traefik:80` 하나만 둡니다.
   호스트별 개별 route는 두지 않고 Traefik 라벨로 관리합니다.

와일드카드 DNS는 다음을 확인합니다.

- 명시적 DNS 레코드는 와일드카드보다 우선합니다. Traefik으로 공개할 이름에 DDNS 주소를 가리키는
  A·CNAME 레코드가 있으면 지우거나 터널 대상 CNAME으로 바꿉니다.
- `mail`, `sso`, DSM·Photos 등 Synology 앱처럼 터널 Traefik으로 보내지 않을 이름은 명시적 레코드로 남깁니다.
- 와일드카드 레코드(`*`)는 대시보드가 자동으로 바꾸지 않을 수 있으므로 터널 대상으로 직접 수정합니다.
- 라벨이 없는 이름으로 들어온 요청은 Traefik이 `404`로 응답합니다.

## 공개 중인 서비스

| 호스트 | 서비스 | Traefik 연결 네트워크 | 컨테이너 포트 |
| --- | --- | --- | --- |
| `spring.nowstart.org` | `platform_gateway` | `edge_public` | `8000` |
| `grafana.nowstart.org` | `grafana_grafana` | `edge_public` | `3000` |
| `portainer.nowstart.org` | `portainer_portainer` | `edge_public` | `9000`(HTTP) |
| `bitwarden.nowstart.org` | `bitwarden_bitwarden` | `edge_public` | `80` |
| `scrcpy.nowstart.org` | `scrcpy_scrcpy` | `edge_private` | `8000` |
| `flame.nowstart.org` | `flame_flame` | `edge_public` | `5005` |
| `pgadmin.nowstart.org` | `postgres_pgadmin` | `edge_public` | `80` |
| `traefik.nowstart.org` | Traefik 관리 화면(`api@internal`) | 해당 없음 | 해당 없음 |

## Traefik 관리 화면과 scrcpy SSO

Traefik 관리 화면과 API, scrcpy은 `oauth2-proxy`의 ForwardAuth로 Synology SSO 인증을 거치며,
`administrators` 그룹만 접근할 수 있습니다. 로그인/콜백 경로인 `/oauth2/`만 인증 프록시로 직접 보냅니다.
터널은 기존 `edge_traefik:80`을 유지합니다. `web` 진입점에서 등록된 관리 호스트의 요청을 다음 순서로 처리합니다.

1. 각 스택의 SSO 라우터(우선순위 100)는 `/oauth2/` 요청을 OAuth2 Proxy로 직접 보내 인증 루프를 방지합니다.
2. 각 스택의 진입 라우터(우선순위 90)는 나머지 관리 요청의 Host를 유지해 Traefik의 `private` 진입점(8081)으로 전달합니다.
3. `private`은 모든 연결 라우터에 `private-auth@swarm`을 적용합니다. 인증에 실패하거나
   OAuth2 Proxy가 응답하지 않으면 백엔드로 전달하지 않습니다. 8081은 호스트에 게시하지 않습니다.
4. ForwardAuth의 GET 요청은 같은 Traefik 컨테이너의 `authcheck` 진입점(`127.0.0.1:4180`)에서
   `private-auth-check` 라우터를 거쳐 기존 `traefik-sso@swarm`으로 갑니다.
   로그인 콜백과 같은 Swarm 태스크 목록을 사용하므로 매 요청에서 `oauth2-proxy` 이름을 따로 조회하지 않습니다.
   이 진입점은 루프백 연결의 전달 헤더만 신뢰합니다. `web`과 `private`의 접근 정책은 유지합니다.

이미 운영 중인 스택에서는 모든 매니저의 Traefik이 `authcheck`로 시작된 뒤 ForwardAuth 주소를 전환합니다.
되돌릴 때는 먼저 인증 라우터와 ForwardAuth 주소를 함께 이전 설정으로 복구합니다.
인증을 요청하는 태스크가 남아 있을 때 진입점을 제거하면 로그인할 수 없습니다.

일반 서비스는 기본 진입점 `web`을 사용하며 이 인증을 거치지 않습니다.

Synology SSO의 동일한 OIDC 앱에 두 콜백 URL을 등록합니다.
OAuth2 Proxy는 전달된 호스트와 /oauth2/callback 경로로 HTTPS 콜백을 구성합니다.

- `https://traefik.nowstart.org/oauth2/callback`
- `https://scrcpy.nowstart.org/oauth2/callback`

`openid email groups` 범위를 사용하고, issuer·인증·토큰 주소는 모두 HTTPS입니다.
Synology는 `email_verified`를 제공하지 않아 이메일 검증 여부 검사는 생략하지만,
토큰 서명·issuer·nonce 검증과 `administrators` 그룹 검사는 유지합니다.

배포 전에 Portainer의 edge 환경 변수에 다음 값을 설정합니다.

- `OAUTH2_PROXY_CLIENT_ID`: 등록한 Synology OIDC 앱의 Client ID
- `OAUTH2_PROXY_CLIENT_SECRET`: 등록한 Synology OIDC 앱의 Client Secret
- `OAUTH2_PROXY_COOKIE_SECRET`: `openssl rand -base64 32 | tr '+/' '-_'`로 만든 쿠키 암호화 키. 모든 복제본에 같은 값을 사용합니다.

쿠키는 HTTPS 전용·HttpOnly이며, 호스트마다 별도로 발급되고 1시간 후 만료됩니다.
쿠키 키 교체 시 기존 세션도 무효화됩니다.

같은 호스트에서 탭을 여러 개 열거나 로그인 도중 다른 요청이 들어오면 각 요청이 별도의
로그인을 시작할 수 있습니다. PKCE 검증값이 서로 덮이지 않도록
[요청별 CSRF 쿠키](https://oauth2-proxy.github.io/oauth2-proxy/configuration/overview/#cookie-options)를
사용합니다. 새 로그인을 시작할 때 기존 임시 쿠키가 5개를 넘으면 오래된 것부터 정리합니다.
세션 쿠키 이름은 `__Host-traefik_sso`로 유지합니다.

배포 후 로그아웃 상태에서 `/dashboard/`와 `/api/overview`가 HTTPS SSO로 이동하는지,
관리자 로그인은 성공하고 비관리자는 거부되는지 확인합니다.
scrcpy는 같은 브라우저의 두 탭에서 로그아웃 상태로 각각 로그인 화면을 연 뒤 먼저 연 탭에서
로그인합니다. `/oauth2/callback`에서 500 없이 원래 화면으로 돌아오는지 확인합니다.
쿠키 없이 scrcpy 홈에 접근하면 로그인 화면으로 이동하고, `/_towerbot/access`에
`Accept: application/json`을 보내면 401을 받아야 합니다. 빈 500 응답은 정상적인 인증 거부가 아닙니다.

## 새 서비스 공개하기

새로 공개할 서비스는 `edge_public`에 연결하고 `deploy.labels`에 라벨 두 개를 답니다.
컨테이너 `labels`가 아닙니다. 라벨을 단 서비스는 곧바로 인터넷에 공개됩니다.

| 라벨 | 의미 |
| --- | --- |
| `traefik.enable=true` | 공개 대상으로 지정합니다. 이 라벨이 없는 서비스는 공개하지 않습니다. |
| `traefik.http.services.<스택 이름>.loadbalancer.server.port=<컨테이너 포트>` | 요청을 보낼 컨테이너 포트입니다. Swarm에서는 생략할 수 없습니다. |

- 호스트 이름은 Traefik 기본 규칙에 따라 `<스택 이름>.nowstart.org`가 되고, 진입점은 `web`을 씁니다.
  스택 이름은 Portainer 스택 이름이자 디렉터리 이름입니다.
- 다른 호스트 이름이 필요하거나 한 스택에서 서비스 두 개 이상을 공개하면 router rule 라벨을 추가합니다.
  예: ``traefik.http.routers.platform-gateway.rule=Host(`spring.nowstart.org`)``
- 서비스 이름(`<스택 이름>` 자리)은 모든 스택에서 겹치지 않아야 합니다. 같은 이름을 쓰면 서로 다른 서비스가
  하나의 부하 분산 대상으로 합쳐집니다.
- 일반 공개 서비스는 `edge_public`에 연결합니다.
- 관리 서비스는 외부 네트워크 `edge_private`을 사용하고 `deploy.labels`에
  `traefik.swarm.network=edge_private`를 지정합니다. [scrcpy 예시](../scrcpy/docker-compose.yml)를 참고하세요.
  같은 망의 서비스끼리는 Traefik을 거치지 않고 직접 통신할 수 있으므로 서로 신뢰하는 서비스만 연결합니다.
  태블릿 연결과 의존성 다운로드를 위해 외부로 나가는 통신은 허용합니다.
- 새 관리 서비스는 아래 세 라우터를 해당 스택의 `deploy.labels`에 선언합니다.
  [scrcpy](../scrcpy/docker-compose.yml)의 라우터 이름과 Host, 앱 서비스 이름 및 포트를 바꿔 사용합니다.
  - `web`에서 해당 Host와 `/oauth2/` 경로 접두사가 일치하면 `traefik-sso@swarm`으로 전달합니다(우선순위 100).
  - `web`에서 해당 Host의 나머지 요청을 `private-ingress@swarm`으로 전달합니다(우선순위 90).
  - 앱 백엔드로 연결하는 라우터에는 `entrypoints=private`만 지정합니다. 네트워크 연결만으로는 SSO가 적용되지 않습니다.
- 최초 edge 갱신 후에는 새 서비스의 HTTPS `/oauth2/callback`을 Synology OIDC 앱에 등록하고
  서비스 스택만 배포합니다. 기존 와일드카드 터널을 사용하며 edge 재배포는 필요 없습니다.
  새 호스트의 로그인 복귀 경로는 상대 경로로 처리하며 도메인 전체를 리디렉션 허용 목록에 추가하지 않습니다.
- `bitwarden`, `flame`처럼 서비스가 하나뿐인 스택은 스택 자체 네트워크 없이 `edge_public`을 기본 네트워크로 씁니다.
  `bitwarden`은 `postgres_haproxy`에 접속하려고 `postgres_client`도 연결합니다. `grafana`도 설정 DB 접속에 `postgres_client`를 씁니다.
- 앱과 DB처럼 내부 통신이 있는 스택은 기본 네트워크를 유지하고, 공개할 서비스에만 `edge_public`을 추가합니다.
  DB 등 공개하지 않는 서비스는 `edge_public`에 연결하지 않습니다.

서비스가 하나뿐인 스택(스택 이름 `app` → `app.nowstart.org`):

```yaml
services:
  app:
    deploy:
      labels:
        - traefik.enable=true
        - traefik.http.services.app.loadbalancer.server.port=8080

networks:
  default:
    external: true
    name: edge_public
```

내부 서비스가 함께 있는 스택:

```yaml
services:
  app:
    networks:
      - default
      - edge
    deploy:
      labels:
        - traefik.enable=true
        - traefik.http.services.app.loadbalancer.server.port=8080
  db:
    image: postgres:18

networks:
  default:
    driver: overlay
    driver_opts:
      com.docker.network.driver.mtu: "1200"
  edge:
    external: true
    name: edge_public
```

`loadbalancer.server.port`는 컨테이너 내부 포트이며 생략할 수 없습니다. Traefik의 Swarm provider는
컨테이너 포트를 알아내지 못하므로 이 라벨이 없는 서비스는 건너뜁니다. 같은 이유로 `edge_public`에 연결만 하고
라벨 없이 자동 공개하는 방식은 쓰지 않으며, `traefik.enable=true`로 공개 대상을 명시합니다.

Traefik이 overlay로 직접 연결하므로 서비스에 `ports`가 필요 없으며, 호스트 포트를 공개하는 서비스는 없습니다.
`deploy.labels`만 바꾸면 태스크는 재시작되지 않지만, 네트워크나 공개 포트를 바꾸면 태스크가 다시 생성됩니다.

## 참고 사항

- 방문자 쪽 TLS는 Cloudflare Universal SSL이 처리하며 한 단계 서브도메인(`*.nowstart.org`)까지만 적용됩니다.
- Traefik은 `10.0.0.0/8`에서 온 `X-Forwarded-*`를 신뢰하므로 앱에 `X-Forwarded-Proto: https`가 전달됩니다.
  실제 클라이언트 IP는 `CF-Connecting-IP` 헤더로 받습니다.
- Traefik은 `web` 진입점에서 다른 헤더 이름의 별칭(`X_Forwarded_For` 등)으로 온 헤더를 지워 위조를 막습니다.
- Cloudflare 무료 플랜은 요청 본문을 100MB로 제한합니다.
- Portainer·pgAdmin 같은 관리 화면은 SSO나 Cloudflare Access 같은 인증을 앞에 두고 공개합니다.
- Traefik과 socket-proxy는 상태 검사를 사용하며 healthy 태스크만 요청을 받습니다.
  cloudflared는 이미지에 셸과 검사 도구가 없어 상태 검사를 두지 않으며, oauth2-proxy도 상태 검사 없이 실행합니다.
