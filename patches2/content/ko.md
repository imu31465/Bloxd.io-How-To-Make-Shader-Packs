<!-- audit2-sha256: 0684a780ca39b36e26e153deb63beb79a8faf7fba7eff883c98b05c18b9520cc -->
<!-- @pre -->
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

<!-- @archnew -->
로더는 zip 안의 **모든 `.wgsl` 파일** (더해 `pack.json`) 을 읽고, 그것들을 **경로순**으로 하나의 모듈로 이어 붙인다 — `#include` 도, 특별한 진입 파일도 없다. `pack.wgsl` 은 진입점의 *관례*일 뿐이고 (엔진 자신의 기본 팩이 그 이름을 쓴다), 로더는 어떤 특별 대우도 하지 않는다. 레퍼런스 자신의 zip 에서 경로순은 그것을 여섯 번째, `light.wgsl` 과 `water.wgsl` 사이에 놓는다. 그런데도 아무것도 망가지지 않는다. 이유는 둘: WGSL 모듈 스코프 선언은 순서와 무관하다는 것, 그리고 **전처리기 플래그는 팩 전역**이라는 것 — 모든 `#define` 은 어떤 `#ifdef` 가 평가되기 전에 모든 파일로부터 수거되므로, `light.wgsl` 은 정렬이 앞서는데도 `pack.wgsl` 이 정의하는 `#ifdef SHADOWS` 를 검사할 수 있다 ([전처리기](../api/preprocessor.md)). 순서가 의미를 갖는 유일한 지점은 모듈 스코프 `var` 의 초기화다 ([팩 구조](../getting-started/pack-structure.md)).

<!-- @hooks -->
## 레퍼런스가 오버라이드하는 훅

팩이 정의할 수 있는 것은 렌더 훅 10개와 구름 베이크 1개. 레퍼런스가 구현하는 것은 정확히 6개이고, 각각의 부재 역시 하나의 결정이다:

| 훅 | 위치 | 이유
|---|---|---|
| `bloxdTerrainLight` | `pack.wgsl` | 디스패처: 얼음 대 솔리드 경로
| `bloxdModelLight` | `pack.wgsl` | 사실상 한 줄 — `return solidLight(surface, light);` — 모델은 지형과 같은 솔리드 그레이드를 공유해, 몹·아이템·플레이어가 세계에 붙여 넣은 듯 보이지 않게 한다
| `bloxdLiquidSurface` | `pack.wgsl` | 물결 노멀, 수심 색, 불투명도 스택
| `bloxdLiquidLight` | `pack.wgsl` | 거울 하늘, 글린트, 거품, 그레이딩, 안개
| `bloxdSkyLight` | `pack.wgsl` | 구름 층, `#ifdef CLOUDS` 안쪽
| `bloxdCloudTexture` | `clouds.wgsl` | 구름 베이크와 그 조력자들

엔진 기본값에 남는 다섯: 세 **버텍스 훅** 모두 (팩은 물결을 지오메트리가 아니라 노멀에 싣는다 — 가장 엄격한 규칙을 '참가하지 않음'으로 충족), **`bloxdTerrainSurface`** (텍셀 단위 지형 왜곡 없음), **`bloxdModelSurface`** (모델은 엔진 자신의 서피스 처리를 유지). 쓴 훅은 모두 테스트해야 할 베리언트고, 필요 없는 훅은 쓰지 않는 훅이다.

<!-- @psnew -->
- 여러 `.wgsl` 파일은 하나의 모듈로 이어 붙이므로, 코드를 여러 파일과 하위 디렉터리로 나눠도 된다. 파일 이름에는 제한이 없다. 파일은 **경로의 사전순**으로 연결된다 (모듈 범위 선언은 순서와 무관하다. 순서에 민감한 코드는 모듈 스코프 `var` 의 초기화뿐 — `#define`/`#ifdef` 는 절대 아니다. 전처리기 플래그는 어떤 조건식보다도 먼저 팩 전체에서 수거되기 때문이다. [전처리기](../api/preprocessor.md) 참조). `.wgsl`이 아닌 파일(README 등)은 무시된다.

<!-- @manifest -->
## 로드되는 가장 작은 매니페스트

검증이 요구하는 것은 `apiVersion` 과 `name` 뿐이다 — 선택 필드는 스키마에서만이 아니라 실제로도 선택이다. 레퍼런스 "Ultra" 팩이 배포하는 매니페스트는 정확히 세 필드, 64 바이트다:

```json
{ "apiVersion": 5, "name": "Ultra Preset", "author": "Bloxd" }
```

`description` 없음 (설정 UI는 그냥 추가로 보여줄 게 없을 뿐), `keepCircleShadows` 도 없음 — 그래서 엔티티 태양 그림자를 드리우는 게임에서는 팩이 `bloxdShadow()` 를 쓰는 순간 엔진이 플레이어와 몹 발밑의 원형 얼룩 그림자를 덜어낸다. 그것이 이 팩이 의도한 외양 그 자체다 ([그림자](../guides/shadows.md)). 생략한 필드 하나하나는 '그 기본 동작을 받아들인다'는 선언이다. 최소 매니페스트는 성명서지 지름길이 아니다.

<!-- @stack -->
**레퍼런스의 순서로 보는 불투명도 스택 전체.** 위 목록은 수심 코어만 보여준다. 배포되는 `bloxdLiquidSurface` 는 다섯 항을 — 기능마다 하나씩 — 한 곳에서 쌓는다: 수심 바디 (`SHALLOW_ALPHA`→`DEEP_ALPHA`, 두께에 따라) → 균일한 그레이징 믹스 → `SPARKLES` 가 켜지면 고정 텍셀이 불투명도를 **더한다** (`+ glint.x · TEXEL_GLINT · TEXEL_GLINT_ALPHA` — 빛나는 텍셀은 밑에 붙은 데칼이 아니라 표면 *위에* 얹힌 빛으로 읽힌다. W8) → `BLOXD_SCENE_DEPTH` 가 켜지면 물가 거품이 **max** 를 건다 (`max(alpha, foam · FOAM_OPACITY)` — 거품은 결코 투명하지 않다. W11) → 그다음에야 strict 바닥과 클램프. 더한 다음에 max, 중첩 mix 는 없다 — 각 기능은 정확히 하나의 항만 기여하고, 나머지를 건드리지 않은 채 꺼질 수 있다.

<!-- @rownew -->
| `TEXEL_GLINT_SHARE` / `TEXEL_GLINT_FOCUS` / `TEXEL_GLINT_ALPHA` | 0.3 / 450 / 0.6 | 0.15–0.5 / 300–700 / 0.3–0.8 | 희소한 글린트 텍셀 / 그 폭 / 더해지는 불투명도 |