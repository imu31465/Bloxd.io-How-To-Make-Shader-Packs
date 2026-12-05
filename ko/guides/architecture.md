# 팩 아키텍처

> 대상 API: 5 · 유형: 기술 참조

*큰* 셰이더 팩이 어떻게 하나로 묶여 있는가: 기능 스위치, 소스 분할, 공유 함수, surface→light 인계, 그리고 각 선택의 비용. 「Ultra」 레퍼런스 팩 (`preset_ultra`) — 진짜 그림자, 반짝이는 물과 얼음, 해안 거품, 3D 구름을 갖춘 풀 기능 팩 — 의 구조를 따라 썼지만, 이 패턴들은 코드 두어 화면을 넘어서는 모든 팩에 통한다.

## 하나의 팩, 하나의 파일, 여러 소스

로더는 zip 안의 **모든 `.wgsl` 파일** (더해 `pack.json`) 을 읽고, 그것들을 **경로순**으로 하나의 모듈로 이어 붙인다 — `#include` 도, 특별한 진입 파일도 없다. `pack.wgsl` 은 진입점의 *관례*일 뿐이고 (엔진 자신의 기본 팩이 그 이름을 쓴다), 로더는 어떤 특별 대우도 하지 않는다. 레퍼런스 자신의 zip 에서 경로순은 그것을 여섯 번째, `light.wgsl` 과 `water.wgsl` 사이에 놓는다. 그런데도 아무것도 망가지지 않는다. 이유는 둘: WGSL 모듈 스코프 선언은 순서와 무관하다는 것, 그리고 **전처리기 플래그는 팩 전역**이라는 것 — 모든 `#define` 은 어떤 `#ifdef` 가 평가되기 전에 모든 파일로부터 수거되므로, `light.wgsl` 은 정렬이 앞서는데도 `pack.wgsl` 이 정의하는 `#ifdef SHADOWS` 를 검사할 수 있다 ([전처리기](../api/preprocessor.md)). 순서가 의미를 갖는 유일한 지점은 모듈 스코프 `var` 의 초기화다 ([팩 구조](../getting-started/pack-structure.md)).

```
pack.wgsl        기능 스위치 (#define), 튜닝 상수, 훅
common.wgsl      해시, softClip, 태양/골든아워 헬퍼 — 수학만
waves.wgsl       수면: 파도열, 레이어, 노멀, 고리
water.wgsl       물 셰이딩: 하늘 거울, 글린트, 거품, 깊이
foam.wgsl        해안 거품 (물 뒤 지오메트리)
ice.wgsl         얼음 머티리얼: 면 라이팅, 글린트, 하얘짐
light.wgsl       조명 파이프라인: 그림자, 블록 라이트, 그레이드
clouds.wgsl      구름 굽기 + 하늘 마치
```

**책임 분할.** 수학은 `common` 에; 파일당 머티리얼 하나; 모든 머티리얼이 호출하는 조명 파이프라인은 `light` 에; 지오메트리와 무관한 대기는 `clouds` 에; 그리고 엔진이 유일하게 의견을 갖는 코드인 훅은 `pack` 에. 두 머티리얼이 쓰는 함수는 한 단계 아래로 내려간다. 그 보상은 diff 하기 쉬움과 재사용이다: 얼음의 글린트와 물의 글린트는 `hashCell` 과 `hourCycle` 을 공유하되, 어느 머티리얼도 상대가 존재하는 줄 모른다.

빌드 단계는 단순하고 눈에 보이게 유지하라 (스크립트 속의 `cat` 하나, 또는 에디터의 내보내기 함수); 한 번의 명령으로 소스에서 다시 조립되지 않는 팩은 일주일 안에 소스와 어긋난다.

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

## 기능 스위치: 나만의 `#define`

레퍼런스의 팩은 여섯 개의 스위치로 시작한다:

```wgsl
// Switches: put // before one to turn it off, or remove it to turn it on.
#define SHADOWS        // Real shadows, not shade under cover
#define SCENE_DEPTH    // Water deepens over its floor, with shore foam
#define SPARKLES       // Glitter in water's glint, and texels that catch light
#define RINGS          // Rings spreading on water
#define ICE_GLINTS     // Ice texels glint now and then
#define CLOUDS         // Clouds as blocks in the sky
```

하류의 모든 것은 이 스위치들에 맞춰 가드된다: 고리 함수 *그리고* 고리 상수 *그리고* 노멀 속의 고리 항을 둘러싼 `#ifdef RINGS`. 요점은 **기능 단위 제거**다: 한 줄을 주석 처리하면 그 기능 전체 — 코드, 상수, 비용 — 가 컴파일된 팩의 모든 베리언트에서 사라진다.

받아들이기 전에 세부 사항을 읽어라:

- 이것들은 **저작 스위치**이지 런타임 옵션이 아니다. 각 조합은 서로 다른 팩으로 컴파일되며, 배포되는 팩에서는 전부 고정되어 있다. 런타임 베리언트 시스템은 엔진 자신의 매크로 (`BLOXD_STRICT` / `BLOXD_ALPHA` / `BLOXD_SCENE_DEPTH`) 다 — 당신의 스위치는 그 *안에* 중첩된다 ([전처리기](../api/preprocessor.md)).
- *가산 항* 하나만 지우는 스위치는 대부분 겉치레다 — 죽은 코드는 어차피 컴파일러가 잘라 낸다. 중요한 스위치는 **루프와 텍스처 읽기** (고리의 노이즈 루프, 섀도 API) 또는 훅 전체 (CLOUDS 는 `bloxdSkyLight` 를 통째로 제거해 기본 하늘을 되돌린다) 를 지우는 것이다.
- 스위치에 딸린 상수도 함께 가드해야 한다 (`#ifdef RINGS const RING_STRENGTH ... #endif`) — 스위치를 끄는 순간 검증기는 쓰이지도 않으면서 정의되지 않은 참조를 거부한다. 가끔씩 모든 스위치를 끈 채로 팩을 테스트 컴파일하라; 전부 켜야만 컴파일되는 팩에는 스위치가 없고 장식만 있다.

## surface → light 인계

파이프라인은 **surface 훅은 셰이더 중간에, light 훅은 같은 프래그먼트의 끝에서** 호출한다 ([훅 호출의 내부](../internals/hook-invocation.md)). 그래서 모듈 스코프 `var<private>` 가 「surface 가 알아낸 것을 light 가 필요로 한다」를 전달하는 자연스러운 통로가 된다:

```wgsl
#define SPARKLES   // (the pack's own feature switch, defined in pack.wgsl)

// What the surface hook leaves the light hook.
struct PackWaterLayers {
    waves: vec3f,
    rough: f32,
    drift: vec3f,
    chop: vec3f,
}
struct PackWaterSurface {
    layers: PackWaterLayers,
    rippled: vec3f,   // the normal, tilted by the layers
    thickness: f32,   // of the water the eye looks through
    foam: f32,        // with BLOXD_SCENE_DEPTH, else 0
#ifdef SPARKLES
    glint: vec2f,     // texelGlint()
#else
    sheen: f32,       // sheenTowards()
#endif
}
var<private> packWater: PackWaterSurface;
```

이것을 안전하게 유지하는 규칙들:

- **제로 초기화가 보장된다.** `var<private>` 는 0 으로 시작한다; surface 훅이 없거나 조기 반환하는 베리언트는 쓰레기값이 아니라 건전한 0 을 읽는다.
- **어떤 조기 반환보다 먼저 써라.** 이유는 둘: 자기 light 훅이 지난 프래그먼트의 값을 읽어서는 안 되고, 더 날카롭게는 — **도함수는 이웃 픽셀을 읽는다**: 헬퍼 인보케이션이 `bloxdOpaqueBehind()` 기반 값을 계산하는 줄에 다다르기 전에 조기 탈출하면, 쿼드가 공유하는 `dpdx`/`dpdy` 는 오염된다 (전체 이야기는 [물 레시피 W11](../recipes/water.md)에 있다).
- **조건부 필드는 엔진의 패턴을 비춘다.** 자기 구조체 안의 `#ifdef` 는 `BloxdSurface.alpha` 가 존재하는 방식 그대로다; 그것이 기능 꺼짐 베리언트의 컴파일을 지킨다.
- **이것은 메모리가 아니라 프래그먼트 단위 상태다.** 프래그먼트 사이, 드로우 사이, 프레임 사이에 남는 것은 없다. *vertex* 훅에서도 프래그먼트 단위 데이터가 필요하다면 — 그것은 별개의 호출이다; 다시 계산하라.

같은 메커니즘이 API 가 전달하지 않는 데이터를 넘긴다: `bloxdOpaqueBehind()` 는 두 훅 어디서나 호출할 수 있지만, *재구성한 뒷면 노멀* (도함수 트릭) 은 surface 훅에서 한 번 계산해 넘겨진다.

## 조명 파이프라인 하나, 머티리얼 여럿

레퍼런스의 light 훅은 하나의 파이프라인 위에 얹힌 얇은 어댑터 셋이다:

```wgsl
// The pipeline's shared analysis (Lighting recipes L4): day, sunlit,
// block light and the composed world light, computed once per fragment.
struct PackLighting {
    day: f32,
    sunlit: f32,
    block: vec3f,
    world: vec3f,
}
fn pack_lighting(light: BloxdLightIn) -> PackLighting {
    let day = smoothstep(0.35, 0.85,
        dot(light.skyLightColour, vec3f(0.2126, 0.7152, 0.0722)));
    return PackLighting(day, 1.0, vec3f(0.0), vec3f(1.0));
}

// The hooks are thin adapters over it.
fn bloxdTerrainLight(surface: BloxdSurface, light: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(surface, light);
    let lit = pack_lighting(light);          // once per fragment
    var colour: vec3f;
    if (light.textureId == bloxdTextureIdIce) {
        colour = surface.colour * lit.world; // (material branch: ice)
    } else {
        colour = surface.colour * lit.world; // (the solid path)
    }
    out.colour = bloxdApplyFog(colour, light);
    return out;
}

fn bloxdModelLight(surface: BloxdSurface, light: BloxdLightIn) -> BloxdLight {
    // Models: the same solid path.
    var out = bloxdDefaultLight(surface, light);
    let lit = pack_lighting(light);
    out.colour = bloxdApplyFog(surface.colour * lit.world, light);
    return out;
}
```

머티리얼 분기점은 `textureId` (terrain 한정 — 모델 면은 0 을 싣는다) 또는 `flags` (`surface.flags.emissive` 는 용암과 발광 블록을 물 경로에서 통째로 빼낸다) 다. 머티리얼과 무관한 모든 것 — 낮과 밤, 그림자, 블록 라이트, 그레이드, 포그 — 은 파이프라인에 있고, 머티리얼 고유의 모든 것은 같은 형태의 함수 뒤에 있다: `(surface, light, lit) -> vec3f`.

**메모가 요점이다.** `pack_lighting(light)` 는 얼음·물·지형이 모두 소비하는 구조체 (`day`, `sunlit`, `block`, `world`) 를 반환한다; `bloxdShadow()` 는 그 안에서, 프래그먼트당 정확히 한 번 읽힌다. 구조체가 없다면 팩은 프래그먼트마다 낮과 밤을 세 번 다시 유도하고 섀도맵을 세 번 읽는다.

## 상수를 튜닝 표로 쓰기

레퍼런스의 `pack.wgsl` 은 3분의 1이 상수이고, 각 상수에는 그것이 하는 일과 (자명하지 않은 경우) 대략적인 범위를 적은 줄 주석이 붙는다:

```wgsl
const WHITECAP_STRENGTH = 0.08;         // On tall, rough crests.
const CREST_GLOW_STRENGTH = 0.5;        // Sunlight through wave tops.
const DRIFT_FOAM_STRENGTH = 0.32;
const FOAM_WIDTH = 0.7;                 // Blocks out from the shore,
const FOAM_SOLID = 0.45;                // solid this share, then fading.
```

이 값들은 **그 팩의 캘리브레이션**이지 표준값이 아니다: 그 수치들은 그 팩의 하늘색, 파도 높이, 그레이드에 맞춰 조정된 것이다. 기법을 가져올 때는 그 *구조*를 가져오고 수치는 자기 하늘과 그레이드에 맞춰 다시 조정하라 — [물](../recipes/water.md), [얼음](../recipes/ice.md), [구름](../recipes/clouds.md) 레시피가 바로 그 때문에 각 상수를 작동 범위와 함께 실어 둔다. 상수 표를 정직하게 유지하는 두 가지 훈련:

- **하나의 상수, 하나의 의미.** `WIND_STRENGTH` 가 고리와 드리프트 거품 *그리고* 하늘의 아지랑이까지 스케일한다면, 바람을 조정하는 순간 하늘도 다시 조정해야 한다 — 직교하는 다이얼은 직교하게 두거나, 그 결합을 문서로 남겨라.
- **유도 상수는 유도가 보이게.** `SHADE_COLOUR = vec3f(...) / (SUN_TINT * 1.25)` 는 태양 틴트와의 관계를 스스로 서술한다; 그 자리에 매직 넘버를 넣으면 태양을 다시 조정할 때 소리 없이 깨진다.

## 큰 팩에서의 strict / allow

베리언트 행렬 ([전처리기](../api/preprocessor.md)) 은 하나의 팩이 여덟 가지로 컴파일됨을 뜻한다. 실전에서, 이 형태의 팩은:

- **vertex 훅**: 아예 없다 (레퍼런스는 파도를 지오메트리가 아니라 노멀로 옮긴다) — 가장 엄격한 규칙을 「참가하지 않음」으로 만족한다.
- **`BLOXD_ALPHA`**: alpha 를 쓰는 것은 액체 surface 훅 하나뿐이며, 그것이 strict 바닥을 지킨다: `#ifdef BLOXD_STRICT alpha = max(alpha, surface.alpha)` — strict 게임에서 물이 엔진 자신보다 더 투명해지는 일은 없다.
- **`BLOXD_SCENE_DEPTH`**: 모든 `bloxdOpaqueBehind()` 호출과 그것에 의존하는 거품은 `#else` 경로 (깊이 가정, 거품 없음) 를 딸린 `#ifdef BLOXD_SCENE_DEPTH` 뒤에 있다 — 그래서 terrain 쪽 베리언트도 같은 소스로 컴파일된다.
- **기능 스위치는 베리언트 매크로와 합성된다.** `#ifdef BLOXD_ALPHA` 안의 `#ifdef SPARKLES` 는 문제없다; 하면 안 되는 것은 베리언트 매크로를 검사해 문서화된 필드 가시성 사실 너머의 *행동을 결정*하는 것이다 — 매크로는 어느 필드가 존재하는지를 말할 뿐, 어느 게임에 있는지를 말하지 않는다.

## 각 기능의 비용

여기에는 측정값이 없다 — FPS 가 떨어질 때 어디부터 손댈지 이끄는 비용의 *형태*다 (방법은 [퍼포먼스](performance.md) 참조):

| 기능 | 프래그먼트당 비용 | 메모 |
|---|---|---|
| 조명 파이프라인 (L 절들) | 루마 내적 ~2 회, `pow` 체인, 섀도 읽기 1 회 | *모든* 프래그먼트에서 돈다 — 바닥 비용 |
| 물 레이어 | 노이즈 기울기 4–6 개 (해시 16–24 개), 사인 6 개 | 텍스처 읽기 없음; 추가분은 거리로 게이트 |
| 텍셀 글린트 / 스파클 | PCG3D 1 회 + 밸류 노이즈 1–2 회, 얼음 한정 / 물 마루 | 두 번째 해시는 비춰진 텍셀에서만 |
| 해안 거품 | 지오메트리 수학 + PCG3D 2 회 | 물 마루 아래 `behind.hit` 인 곳만 |
| 고리 | 루프 속 노이즈 기울기 3 개 | 가장 잘라 내기 쉬운 물 기능 |
| 구름 마치 | *하늘* 픽셀당 부호 거리 읽기 2–4 회 | skip-ahead 가 무거운 짐을 진다 |
| 구름 굽기 | 한 번, 프레임 경로 밖 | 아낌없이 써도 된다 |

어떤 마이크로 최적화보다 큰 두 가지 구조적 승리: `fogAlpha` 조기 탈출 (포그가 이겨 버린 프래그먼트의 액체 셰이딩을 전부 건너뛴다 — 거의 공짜인 지평선의 물) 과 sky 훅에서만 부르는 `bloxdSetCloudCover` (다른 훅에서는 no-op 이므로, 다른 훅의 시간을 들여 계산하지 말 것).

## 팩을 키우는 체크리스트

1. 훅에서 바깥으로 시작한다: 먼저 기본값, 효과 하나, 측정.
2. 두 번째 머티리얼이 낮과 밤을 원하는 순간 `pack_lighting()` 을 도입한다.
3. 기능마다 기능 스위치를, 그 상수들과 함께 추가하고, 끈 채로 테스트 컴파일한다.
4. 두 번 쓰이는 함수는 공유 레이어로 옮긴다; 상수 이름은 그것이 조정하는 대상을 말하게 짓는다.
5. 단일 파일 조립은 한 번의 명령으로 유지한다; 배포 전에 조립된 파일이 8개 베리언트 전부에서 컴파일되는지 확인한다 ([게임 내 테스트 체크리스트](testing.md)).

## 관련 문서

- [셰이더 훅](../api/hooks.md) · [전처리기](../api/preprocessor.md) · [훅 호출의 내부](../internals/hook-invocation.md)
- [물 레시피](../recipes/water.md) — 맥락 속의 인계와 도함수 규칙
- [퍼포먼스](performance.md) · [게임 내 테스트 체크리스트](testing.md)
