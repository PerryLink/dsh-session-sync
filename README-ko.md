# dsh-session-sync

> 세션 저장소를 내가 직접 통제하는 git 저장소로 미러링하세요—기기 간 동기화, 충돌 시 양쪽 모두 보존, 단 한 턴도 유실하지 않습니다.

[简体中文](README.md) · [English](README-en.md) · [繁體中文](README-zh-TW.md) · [日本語](README-ja.md) · [한국어](README-ko.md) · [हिन्दी](README-hi.md) · [Español](README-es.md) · [Português](README-pt.md) · [Français](README-fr.md) · [Deutsch](README-de.md) · [Русский](README-ru.md)

```sh
dsh plugin --profile web add dsh-session-sync
```

> 커뮤니티 플러그인이며 DeepSeek 공식 프로젝트와 무관합니다. 공식 업스트림 저장소: `PerryLink/dsh-session-sync` (Gitee 미러 제공).

![dsh-session-sync 실제 DSH Web UI 스크린샷: Plugins → Installed 상세 페이지에서 Session Sync와 1 total · 1 running 상태 표시](docs/assets/dsh-session-sync-plugins-card-2026-12-13.png)

*실제 DSH Web UI 캡처(2026-12-13, DSH `dsh-v0.3.0-rc.1`): Plugins → Installed 상세 페이지와 실행 중 컴포넌트 상태.*

### 설치 직후 첫 실행 예시

> `/sync status`를 입력해 미러 브랜치, 원격 동기화 상태, 미커밋 변경 사항을 확인하거나 `sync_status` 도구로 구조화된 요약을 조회하세요.

## 소개

`dsh-session-sync`는 DeepSeek Harness용 호스트 전용 크로스 디바이스 세션 동기화 플러그인입니다. `$DSH_HOME/sessions`를 불투명 바이트 그대로 전용 git 워크트리에 미러링하고 직접 통제하는 비공개 git 원격 저장소와 동기화합니다. 분기 충돌 시 append-only 3-way 병합으로 양쪽 버전을 모두 보존(원격 버전은 fork 파일로 저장)하며, 선택적 `age` 원격 암호화와 크로스 플랫폼 `cwdMap` 경로 투영을 지원합니다.

## 빠른 시작

1. 대상 프로파일에 플러그인을 설치합니다:

```sh
dsh plugin --profile web add dsh-session-sync
```

2. 프로파일 패치에 비공개 git 원격 주소를 지정합니다:

```yaml
- insert:
    - id: session-sync
      name: dsh-session-sync
      config:
        remote: git@github.com:you/your-dsh-sessions.git
```

3. 프로파일을 재시작한 뒤 `/sync status`로 상태를 확인하고 필요에 따라 `/sync pull` 또는 `/sync push`를 실행합니다.

> **사전 인증 안내**: 내부 git 서브프로세스는 `GIT_TERMINAL_PROMPT=0` 비대화형 모드로 실행되므로 `/sync pull` / `/sync push` 전에 비대화형 SSH 키 또는 Git Credential Manager와 `remote` 설정을 먼저 확인하세요.

## 핵심 기능

- **불투명 바이트 미러링**: JSONL/zstd 내용을 파싱하지 않고 물리 바이트를 그대로 동기화해 향후 포맷 변화에도 호환되며 추가 모델 호출 비용이 없습니다.
- **append-only 3-way 병합(Keep-Both + Fork)**: 충돌 시 로컬은 원래 경로를 유지하고 원격 버전은 `<basename>.remote-fork-<UTC>-<device8>`로 저장하며, 조용한 덮어쓰기나 `force-push`를 절대 수행하지 않습니다.
- **선택적 `age` 원격 암호화**: `backend: encrypted` 활성화 시 커밋 전 `encrypted/**/*.age`로 암호화합니다. `age`나 키가 없으면 명시적으로 경고하고 평문 git으로 폴백합니다.
- **크로스 플랫폼 `cwdMap` 및 자동 모드**: Windows ↔ Linux 경로 접두사 투영 복원과 시작 시 pull, 턴 종료 시 자동 push(`ctx.sessions.flush` 장벽 포함), 주기적 pull을 지원합니다.

## 작동 원리

![dsh-session-sync 워크플로: 기기 A가 확인 게이트를 거쳐 자체 git 원격에 push하고 기기 B가 pull 후 3-way 병합과 fork 보존을 수행](docs/assets/dsh-session-sync-flow-v5-light.svg)

모든 쓰기 동기화(`pull` / `push` / `prune --apply`)는 확인 게이트(`userQuestions` 또는 `approval`, 응답자 없을 시 fail-closed)를 거칩니다. 전용 워크트리는 독립 초기화되며 git 서브프로세스는 `GIT_TERMINAL_PROMPT=0` 및 타임아웃 경계 내에서 실행됩니다.

## 명령어, 도구 및 UI

| 진입점 | 읽기 전용 | 확인 필요 | 설명 |
|---|---|---|---|
| `/sync` (`status` / `diff` / `log`) | 예 | 아니오 | 브랜치, 마스킹된 원격, ahead/behind, 미커밋 변경, fork 목록 및 로그 조회 |
| `/sync` (`pull` / `push` / `prune`) | 아니오 | 예 | 3-way 병합 pull(keep-both), 미러 커밋/push, 오래된 fork 미리보기/정리 |
| `sync_status` | 예 | 아니오 | 모델이 호출할 수 있는 미러 상태 조회 도구 |
| `sync_pull` / `sync_push` / `sync_prune` | 아니오 | 예 | 턴 내에서 호출하는 pull, push, fork 정리 도구 |

## 구성

가장 자주 쓰는 8개 핵심 설정 키입니다. 전체 27개 설정 키와 암호화/투영 가이드는 [docs/configuration.md](docs/configuration.md)를 참고하세요.

| 설정 키 | 기본값 | 설명 |
|---|---|---|
| `remote` | `''` | 비공개 git 원격 주소(`pull`/`push` 전 필수) |
| `backend` | `'git'` | 동기화 백엔드: `git`(평문 미러) 또는 `encrypted`(`age` 암호화) |
| `branch` | `'main'` | 원격 브랜치 이름 |
| `autoPushOnTurnEnd` | `false` | 각 종료된 턴 이후 자동 push |
| `pullIntervalMinutes` | `0` | N분마다 주기적 pull(`0` 비활성화, 최대 `10080`) |
| `cwdMap` | `[]` | 복원 시 크로스 플랫폼 cwd 접두사 투영 테이블 `[{from, to}]` |
| `forkRetentionDays` | `0` | 커밋된 오래된 fork 보관 일수(`0` 영구 보관) |
| `confirmVia` | `'auto'` | 확인 채널: `auto` / `userQuestions` / `approval` |

## 보안 경계, 권한 및 알려진 제한 사항

- **선언 권한**: `filesystem:read`, `filesystem:write`, `session-log:read`, `network:git-remote`, `subprocess:git`, `credentials:none`.
- **자격 증명 및 마스킹**: git이나 `age` 키를 저장하지 않으며 모델 출력과 로그의 원격 자격 증명/키 필드를 마스킹합니다. 심볼릭 링크 및 루트 외부 경로도 차단합니다.
- **암호화 경계**: `backend: encrypted`는 세션 본문을 보호하지만 git 메타데이터(커밋 시각, 경로 구조, `encrypted/.enc-manifest.json` 해시)는 원격에서 볼 수 있으므로 반드시 비공개 저장소를 사용하세요.
- **확인 게이트 전제**: `/sync`는 턴 사이에서 실행되므로 열린 턴이 없다면 `confirmVia: userQuestions`를 사용하거나 턴 안에서 `sync_*` 도구를 호출하세요.

## 호환성

DSH `>=0.4.0-rc.1 <0.5.0-0`(`0.4.1-alpha.1` PTC 기본 모드 정렬: 읽기 전용 `sync_status`에 `isConcurrencySafe` 표시) · Node `^24.22.3 || >=26.13.1` · 프로토콜 `harness-profile` · 라이선스 `Apache-2.0` · 최근 검증 `dsh-v0.4.1-alpha.1`(2026-12-29)

## 확장 및 고급 활용

- **크로스 OS 협업**: `cwdMap`으로 Windows와 Linux 경로 접두사를 매핑하면 pull 시 로컬 복사본에 자동 투영하고 push 시 원본 헤더 바이트를 복원해 불필요한 분기를 방지합니다.
- **오래된 fork 정리**: `forkRetentionDays: 30` 또는 `/sync prune --older-than 30 --apply`로 오래된 fork 파일을 정리할 수 있으며 과거 바이트는 git 이력에 보존됩니다.

## FAQ

**Q: 두 기기에서 같은 세션을 동시에 수정하면 덮어쓰기 유실이 발생하나요?**
아니요. append-only 3-way 병합이 로컬 원본 경로를 유지하고 원격 버전을 `.remote-fork-*`로 저장하며 `force-push`, `reset`, `rebase`는 수행하지 않습니다.

**Q: `backend: encrypted`에서 `age`가 없으면 조용히 평문으로 업로드되나요?**
명시적으로 경고한 뒤 평문 git으로 폴백하며 암호화된 척하지 않습니다. `/sync status`로 경고가 없는지 먼저 확인하세요.

## 생태계 및 상호운용성

`dsh-session-sync`는 PerryLink DSH 플러그인 패밀리의 일원으로 메모리, 백업, 워크플로 플러그인과 함께 사용할 수 있습니다. 전체 목록은 [docs/family.md](docs/family.md)에서 확인하세요.

## 개발 및 라이선스

```sh
pnpm install
pnpm run check
```

[Apache-2.0](LICENSE) 라이선스로 공개되어 있습니다.
