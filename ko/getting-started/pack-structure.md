# 팩 구조

> 대상 API: 5 · 상태: Verified

## 배포 형식

- **형식**: 단일 `.zip`, 또는 폴더 (폴더 로드는 데스크톱 브라우저만)
- **내용물**: `pack.json` 하나 (팩 최상위에. 대소문자를 구분하지 않음) + 1–256개 `.wgsl` 파일
- 여러 `.wgsl` 파일은 하나의 모듈로 이어 붙이므로, 코드를 여러 파일과 하위 디렉터리로 나눠도 된다. 파일 이름에는 제한이 없다. 파일은 **경로의 사전순**으로 연결된다 (모듈 범위 선언은 순서와 무관하다. 순서에 민감한 코드는 모듈 스코프 `var` 의 초기화뿐 — `#define`/`#ifdef` 는 절대 아니다. 전처리기 플래그는 어떤 조건식보다도 먼저 팩 전체에서 수거되기 때문이다. [전처리기](../api/preprocessor.md) 참조). `.wgsl`이 아닌 파일(README 등)은 무시된다.

## 크기·형식 제한

| 항목 | 제한 | 초과 시 메시지 |
|---|---|---|
| zip 크기 | 32 MB | `The zip is over 32 MB.` |
| zip 엔트리 수 | 1,024 | `The zip has more than 1024 entries.` |
| `pack.json` 크기 | 64 KB (UTF-8) | `pack.json is over 64 KB.` |
| `.wgsl` 파일 수 | 256 | `The pack has more than 256 .wgsl files.` |
| `.wgsl` 소스 총량 | 256 KB (UTF-8) | `The pack's .wgsl files are over 256 KB in total.` |
| zip 형태 | zip64 / 분할 / 암호화 금지. store 또는 deflate. 중복 경로 금지 | 각각 전용 메시지로 거부 |

모든 파일은 유효한 UTF-8 이어야 한다.

## zip 묶기 팁

모든 내용물을 한 공통 루트 폴더 아래에 저장한 zip 은 그 접두사가 자동으로 벗겨진다 (macOS 「Compress」 는 그대로 통한다. `__MACOSX`, `._` 접두 파일과 `.DS_Store` 는 자동 제외된다). 루트 레벨에 흩어진 파일은 최상위 탐지를 깨뜨리므로, 가장 안전한 방법은 `pack.json` 과 `.wgsl` 파일을 직접 zip 하는 것이다 (`pack.json` 이 zip 루트에 있는지 확인하라).
