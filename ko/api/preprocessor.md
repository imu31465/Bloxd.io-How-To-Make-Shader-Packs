# 전처리기

> 대상 API: 5 · 상태: Analyzed (라이브 검증기에서 복원)

조건부 컴파일이 지원하는 것은 `#define NAME` (값 없음) / `#ifdef` / `#ifndef` / `#else` / `#endif` 뿐이다. `#` 은 행 머리에 붙인다 (함수 안도 상관없다). 플래그명 대조는 대소문자를 구별하지 않으며, 틀린 `#ifdef` 이름을 쓰면 오류 메시지가 공식 목록을 보여준다.

## 팩이 정의하는 플래그

`#define NAME` 은 **당신 자신의** 플래그를 선언한다; 팩 어디에서든 — *다른 파일*에서조차 — `#ifdef` / `#ifndef` 로 검사하라:

```wgsl
// light.wgsl — pack.wgsl 이 정의하는 SHADOWS 를 검사
#ifdef SHADOWS
fn packSunShadow() -> f32 { return bloxdShadow(); }
#endif
```

**플래그는 팩 전체에 대해 정의된다.** 전처리기는 어떤 `#ifdef` 하나를 평가하기 *전에* 모든 파일의 모든 `#define` 을 수거한다. 따라서 플래그에게는 파일 순서가 결코 문제되지 않는다. 레퍼런스 팩은 여섯 개의 스위치를 `pack.wgsl` 에 정의하고, 로더의 경로순 연결에서 `pack.wgsl` 보다 *앞에* 정렬되는 `light.wgsl` 이 그래도 `#ifdef SHADOWS` 를 아무 문제 없이 검사한다 ([팩 구조](../getting-started/pack-structure.md)). 스위치는 가장 잘 읽히는 자리에 두면 된다; 사용처보다 앞설 필요는 없다.

팩이 한 번도 정의하지 않는 플래그에 대한 `#ifdef` 는 그냥 **false** 로 평가된다 — 기능 스위치가 기능을 끄는 방식이 정확히 이것이다 (`#define` 줄을 주석 처리하면 보호된 블록 전체가 사라진다). 예외는 예약된 이름이다: `bloxd` 접두사는 엔진 전용이어서, 공식 매크로 3개 중 하나가 아닌 `bloxd` 표기 이름을 검사하면 검증이 실패하고 메시지가 공식 목록을 나열한다.

규칙을, 검증기 자신의 말로:

- **값은 불가.** *"#define takes only a flag name; values use const."* 플래그는 on/off 다. 숫자는 `const` 가 담는다.
- **엔진 이름은 금지.** *"Names starting with bloxd, in any case, are reserved for the engine, so packs can't #define them."*
- **조건부 안에서의 define 은 불가.** *"#define can't be inside #ifdef, #ifndef or #else; flags are defined for the whole pack."* 플래그는 조건부일 수 없고, `#undef` 도 `#elif` 도 존재하지 않는다.
- **존재하는 건 다섯 디렉티브뿐.** 그 외의 `#` 행: *"A line starting with # must be #define, #ifdef, #ifndef, #else or #endif."* / *"`<name>` isn't supported; packs can use #define, #ifdef, #ifndef, #else and #endif."*
- **블록당 `#else` 는 하나만.** 두 번째: *"This #ifdef or #ifndef already has an #else."* 남는 `#else`/`#endif`: *"… has no #ifdef or #ifndef to belong to."*

> 레퍼런스 팩은 여섯 기능 각각을 플래그로 만든다 (`SHADOWS`, `SCENE_DEPTH`, `SPARKLES`, `RINGS`, `ICE_GLINTS`, `CLOUDS`) — 한 줄을 주석 처리하면 코드·상수·비용이 함께 사라지도록 ([팩 아키텍처](../guides/architecture.md)).

## 정의되는 매크로 (3개)

| 매크로 | 정의되는 곳 | 전형적 용도 |
|---|---|---|
| `BLOXD_STRICT` | strict 게임 베리언트 (strict.terrain / strict.liquid / strict.model) | 버텍스 훅 전체와 `discard` 를 `#ifndef BLOXD_STRICT` 로 감싸기 |
| `BLOXD_ALPHA` | `BloxdSurface.alpha` 가 존재하는 베리언트 — 모든 액체 + 비strict 지형/모델 | alpha 를 만지는 코드 감싸기 |
| `BLOXD_SCENE_DEPTH` | 모든 액체 베리언트 | `bloxdOpaqueBehind()` 호출 감싸기 |

## 매크로 × 베리언트 매트릭스

| 베리언트 | `BLOXD_STRICT` | `BLOXD_ALPHA` | `BLOXD_SCENE_DEPTH` |
|---|---|---|---|
| `allow.terrain` | – | ✓ | – |
| `allow.liquid` | – | ✓ | ✓ |
| `allow.model` | – | ✓ | – |
| `allow.sky` | – | ✓ | – |
| `strict.terrain` | ✓ | – | – |
| `strict.liquid` | ✓ | ✓ | ✓ |
| `strict.model` | ✓ | – | – |
| `strict.sky` | ✓ | – | – |

지형 / 액체 / 모델 / 하늘의 차이는 **별개의 프로그램이지 매크로가 아니다** — `#ifdef BLOXD_TERRAIN` 은 존재하지 않는다.

## 제거된 매크로

- **`BLOXD_LIGHTING`** — v5 에서 제거. 라이팅 상태는 컴파일 분기가 아니라 [`bloxdLit()`](lighting.md#bloxdlit--게이트) 의 런타임 질문이다. 쓰면 다음과 함께 검증에 실패한다:

> *"BLOXD_LIGHTING was removed in apiVersion 5; test bloxdLit() in code instead."*

v4 이주 패턴:

```wgsl
// v4 (fails validation on v5)
#ifdef BLOXD_LIGHTING
fn bloxdTerrainLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight { ... }
#endif

// v5 (migrated)
fn bloxdTerrainLight(surface: BloxdSurface, light: BloxdLightIn) -> BloxdLight {
    if (!bloxdLit()) { return bloxdDefaultLight(surface, light); }
    // ... lighting-enabled processing
}
```

## 예시

```wgsl
fn bloxdTerrainSurface(s: BloxdSurfaceIn) -> BloxdSurface {
    var out = bloxdDefaultSurface(s);
    out.colour = out.colour * vec3f(1.0, 0.9, 0.8);
    #ifdef BLOXD_ALPHA                          // terrain has alpha only in allow
    out.alpha = s.alpha;
    #endif
    return out;
}

#ifndef BLOXD_STRICT                            // vertex hooks always need this guard
fn bloxdTerrainVertex(v: BloxdVertexIn) -> BloxdVertex {
    var out = bloxdDefaultVertex(v);
    out.position.y += sin(bloxdSeconds()) * 0.05;
    return out;
}
#endif
```

## 매크로가 구조체를 결정한다

- `BloxdSurface.alpha` 는 `#ifdef BLOXD_ALPHA` 안에서만 존재한다
- `bloxdOpaqueBehind()` 는 `#ifdef BLOXD_SCENE_DEPTH` 안에서만 호출할 수 있다

[구조체](structures.md#조건부-필드--매크로) 를 보라.

## 관련 문서

- [시작하기: 베리언트](../getting-started/variants.md) · [엔진 내부: 셰이더 검증](../internals/shader-validation.md)
