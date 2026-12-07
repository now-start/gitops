# renovate 스택: 이미지 버전과 의존성 업데이트

## 이미지 버전 관리 책임

이미지 이름과 배포 태그는 Git으로 추적하는 각 `docker-compose.yml`에 직접 선언합니다.
이를 Portainer의 로컬 환경 변수로 옮기면 GitOps 검토에서 실행 버전을 확인할 수
없으므로 옮기지 않습니다.

애플리케이션 파이프라인은 불변 태그를 빌드·푸시하지만 운영 배포 버전을 선택하지는 않습니다.
Renovate가 더 최신 SemVer 이미지 태그를 감지하고 이 저장소의 해당 `image:`를 변경합니다.
변경이 `main`에 병합되면 Portainer가 폴링으로 감지해 변경된 Swarm 서비스만
순차적으로 업데이트합니다.

```text
애플리케이션 main → 테스트 → 이미지:{version} → 릴리스
                                  ↓
Renovate 검사 → PR → Compose 검증 → 자동 병합(마이너·패치)
                                → 담당자 검토·병합(메이저)
                                  ↓
Portainer 폴링 → Docker Swarm 순차 업데이트
```

## 동작

`renovate` 스택에서 자체 호스팅 Renovate를 실행해 이 저장소(`now-start/gitops`)만 주기적으로 검사합니다.
한 번의 실행이 끝나면 60초를 기다린 뒤 다음 검사를 시작합니다. 이 저장소에 변경을 기록하는
Renovate는 이 스택 하나뿐이어야 합니다. Mend 호스팅 앱이나 Dependabot을 함께 켜지 않습니다.
정책은 저장소 루트의 [`renovate.json`](../renovate.json)에 있습니다.

Docker Compose의 모든 이미지에는 자체 레지스트리 여부와 관계없이 같은 정책을 적용합니다.
마이너·패치 업데이트는 PR에서 `.github/workflows/validate-compose.yaml`이
모든 배포 대상 Compose 파일을 렌더링해 검증하면 자동으로 병합됩니다.
메이저 업데이트는 설정 변경이 함께 필요할 수 있으므로 담당자가 검토할 때까지 PR을 열어 둡니다.

`github-actions` 관리자는 `.github/workflows/`의 액션과 재사용 워크플로우 참조도
갱신합니다. Docker Compose와 마찬가지로 마이너·패치 업데이트는
`Validate Workflows`와 해당 변경에 필요한 검사를 통과하면 자동 병합됩니다.
메이저 업데이트와 다이제스트만 바뀌는 업데이트는 수동 검토·병합용 PR을 만듭니다.

워크플로의 `# renovate:` 주석으로 Python 테스트의 uv 기본 버전과 워크플로 검사에 쓰는 actionlint 버전도 갱신합니다.
Java 이미지 빌더와 health-checker 빌드팩은 고정하지 않고 빌드마다 `latest`를 받으므로 Renovate 대상이 아닙니다
([공통 워크플로우 안내](../docs/shared-workflows.md#java-멀티-아키텍처-이미지)).

`platformAutomerge`가 꺼져 있으므로 자동 병합 대상은 검사 통과 후 Renovate가 직접 병합합니다.
따라서 자동 병합은 PR을 만든 검사 회차가 아닌 다음 검사 회차에서 이루어지며,
60초 대기 간격으로 인해 대략 1분이 추가됩니다.

- `_template`은 검사에서 제외합니다.
- 배포와 롤백 범위를 서비스 하나로 한정할 수 있도록 이미지 업데이트는 각각 독립적인 변경으로 유지합니다.
- 마이너·패치 업데이트의 병합 조건은 사람의 검토가 아닌 CI 통과입니다.
  Portainer Agent와 Server의 호환성을 사람이 확인해야 한다면 해당 두 이미지를 자동 병합에서 제외하는 규칙을 추가합니다.
- `postgres` 스택의 Spilo와 etcd는 세 멤버가 함께 재시작되므로 자동 병합에서 제외합니다.
  Spilo 태그(`4.1-p2`)는 `-p` 뒤 숫자를 패치 버전으로 해석하도록 별도 버전 규칙을 사용합니다.
- `renovate/renovate` 자신의 업데이트는 0–5시(Asia/Seoul)에만 만듭니다.

## 반영 시간

전체 반영 시간은 일반적으로 10분 이내입니다. 반복 실행 루프는 매 실행이 끝난 뒤
60초를 기다리므로 실제 검사 간격은 실행 시간에 60초를 더한 값입니다.
마이너·패치 업데이트는 한 번의 검사로 PR을 만들고 이후 검사에서 병합하며,
그다음 Portainer가 5분 이내에 폴링합니다.
이는 일반적인 예상치일 뿐 최대 소요 시간을 보장하지 않습니다.
실행 지연, 재시도, 처리 대기, 검사 실패나 실행 실패가 있으면 더 오래 걸립니다.

## 배포 실패 시 되돌리기

배포에 실패하면 GitOps의 버전 변경 커밋을 되돌립니다.
Swarm의 `failure_action: rollback`은 실행 중인 태스크를 복구할 수 있지만,
Git에 기록된 버전까지 바꾸지는 않습니다.
Renovate가 같은 버전을 즉시 다시 제안하지 않도록 커밋을 되돌리기 전에
실패한 이미지 버전을 제외하는 임시 `packageRules` 항목을 추가합니다.

```json
{
  "packageRules": [
    {
      "matchPackageNames": ["ghcr.io/now-start/gateway"],
      "allowedVersions": "!/^6\\.1\\.1$/"
    }
  ]
}
```

## 설정 변경 확인 (dry run)

`renovate.json`을 크게 바꾸기 전에는 일회성 컨테이너로 결과를 먼저 확인합니다.
태그는 `renovate/docker-compose.yml`과 같은 값을 씁니다.

```bash
docker run --rm \
  -e RENOVATE_TOKEN="$RENOVATE_TOKEN" \
  -e RENOVATE_PLATFORM=github \
  -e RENOVATE_REPOSITORIES=now-start/gitops \
  -e RENOVATE_AUTODISCOVER=false \
  -e RENOVATE_DRY_RUN=full \
  renovate/renovate:<compose와 같은 태그>
```

`Dependency extraction complete` 로그에 docker-compose 파일 수와 의존성 수가 표시되고,
설정 경고가 없는지 확인합니다. 간단한 동작 확인을 위해 실행할 때도 `RENOVATE_DRY_RUN`을 생략하지 마세요.
토큰이 있으면 실제로 브랜치를 푸시하고 PR을 생성합니다.
