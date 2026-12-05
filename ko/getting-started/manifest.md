# pack.json (매니페스트)

> 대상 API: 5 · 상태: Verified

`pack.json` 은 팩의 매니페스트다 — zip 루트에 정확히 하나의 JSON 객체.

```json
{
  "apiVersion": 5,
  "name": "My Pack",
  "author": "your name",
  "description": "A warm, calm look.",
  "keepCircleShadows": false
}
```

## 필드

| 필드 | 형 | 필수 | 설명 |
|---|---|---|---|
| `apiVersion` | number | 필수 | **`5` 와 정확히 같아야 한다** (엄격 `===`). 문자열 `"5"` 나 다른 형은 실패하며, 오류 메시지에는 JSON 표기 그대로 표시된다 |
| `name` | string | 필수 | 트림 후 비어 있지 않을 것. 설정 UI 에 표시된다 |
| `author` | string | 선택 | 생략 가능. 있으면 string 이어야 한다 |
| `description` | string | 선택 | 생략 가능. 있으면 트림 후 비어 있지 않은 string 이어야 한다 |
| `keepCircleShadows` | boolean | 선택 | `true` 로 설정하면 그림자 API 를 쓰는 팩에서도 기존 원형 그림자를 유지한다 ([그림자](../guides/shadows.md)) |

그 외의 모든 필드는 로더가 무시한다.

## 로드되는 가장 작은 매니페스트

검증이 요구하는 것은 `apiVersion` 과 `name` 뿐이다 — 선택 필드는 스키마에서만이 아니라 실제로도 선택이다. 레퍼런스 "Ultra" 팩이 배포하는 매니페스트는 정확히 세 필드, 64 바이트다:

```json
{ "apiVersion": 5, "name": "Ultra Preset", "author": "Bloxd" }
```

`description` 없음 (설정 UI는 그냥 추가로 보여줄 게 없을 뿐), `keepCircleShadows` 도 없음 — 그래서 엔티티 태양 그림자를 드리우는 게임에서는 팩이 `bloxdShadow()` 를 쓰는 순간 엔진이 플레이어와 몹 발밑의 원형 얼룩 그림자를 덜어낸다. 그것이 이 팩이 의도한 외양 그 자체다 ([그림자](../guides/shadows.md)). 생략한 필드 하나하나는 '그 기본 동작을 받아들인다'는 선언이다. 최소 매니페스트는 성명서지 지름길이 아니다.

## API 버전이 맞지 않는 경우

로더는 `manifest.apiVersion !== 5` 를 엄격히 비교해 **로드하는 순간 실패**한다. 메시지, 라이브 i18n 사전에서 그대로:

- `pack.json needs "apiVersion": {{version}}.` — 키가 통째로 없다
- `This pack is shader pack API version {{packVersion}}. Bloxd supports version {{version}}.` — 키는 있지만 5가 아니다

과거에 저장한 구버전 팩은 예외를 던지지 않는다. `{kind: "none", reason: "otherApiVersion"}` 로 귀결되어 **조용히 비활성**이 된다. 이유는 셰이더 팩 설정 탭이 설명한다:

> `This shader pack is for API version {{packVersion}}, so it won't run. Load a version {{version}} pack to replace it.`

v1–v4 에서의 이주는 [버전 히스토리](../history/) 를 보라.
