# 함수

> 대상 API: 5 · 유형: 기술 참조

헤더가 제공하는 모든 함수를 다룬다. 텍스처 API (`bloxdTexel` / `bloxdTextureSize` / `bloxdTexelNeighbourhood` / `bloxdTextureId*`) 와 특수 함수 `bloxdOpaqueBehind` 는 [텍스처 API](texture-api.md) 에서 다룬다.

## 프레임 함수 (프레임 전체에서 같은 값)

헤더 자신의 주석: *"These functions return the same value for the entire frame."* `bloxdPackInputs` uniform 을 읽으므로, 버텍스 훅과 모듈 스코프 함수에서도 호출할 수 있다.

### bloxdEyePosition

```wgsl
fn bloxdEyePosition() -> vec3f
```

- **반환값**: 카메라의 렌더 위치
- **호출 가능 범위**: 모든 훅 + 모듈 스코프 함수
- **용도**: 시선 벡터 (`normalize(l.position - bloxdEyePosition())`), 림 라이트, 거리 계산

### bloxdRenderOffset

```wgsl
fn bloxdRenderOffset() -> vec3i
```

- **반환값**: 블록 단위 정수 오프셋. **렌더 위치 + 이 오프셋 = 월드 위치**
- **의미**: 플레이어가 이동하면 함께 변한다. 렌더 위치를 0,0,0 근처로 유지하는 장치다
- **용도**: `bloxdWorldPosition()` 이 내부에서 읽는다

### bloxdSunDirection

```wgsl
fn bloxdSunDirection() -> vec3f
```
- **반환값**: 월드 좌표계에서 태양을 향하는 단위 벡터. **월드에 태양이 없으면 영벡터**를 반환한다.
- **중요한 사실**:
  - 이 함수가 영벡터가 아닌 값을 반환하면 달의 방향은 `-bloxdSunDirection()`이다. 영벡터를 반환하면 실제 달의 방향을 알 수 없다.
  - **영벡터를 `normalize`에 넘기지 않는다**. `dot(d, d) < 1e-8`인지 확인하고, 필요하면 고정된 대체 방향을 사용한다.
  - 엔진은 자동 낮밤 주기를 제공하지 않는다. 기본 Earth 하늘에서는 태양이 `(−0.56, 0.81, −0.18)` 부근(고도 약 54°)에 고정되어 있다. 월드에서 `inclination`을 직접 갱신하면 자체 낮밤 주기를 구현해 태양과 달의 방향을 바꿀 수 있다.
- **용도**: 색온도와 광원 방향 조정, 태양 유무 판정, 환경광을 이용한 달빛 효과.

### bloxdShadowDirection

```wgsl
fn bloxdShadowDirection() -> vec3f
```

- **반환값**: `bloxdShadow`의 그림자를 드리우는 빛이 진행하는 방향의 단위 벡터(월드 좌표계). 낮에는 태양(또는 스카이박스), 밤에는 달에서 온다. **절대 위를 향하지 않는다**(태양이 지평선에 있을 때는 0).
- **용도**: 그림자와 빛의 방향을 맞춘 라이팅 — [그림자](../guides/shadows.md)

### bloxdSeconds

```wgsl
fn bloxdSeconds() -> f32
```

- **반환값**: 페이지가 로드된 후의 경과 초
- **정밀도**: f32 이므로 처음 4.5시간 동안은 밀리초 미만 정밀도다
- **용도**: 애니메이션. `bloxdSeconds() % period` 로 되풀이 타이머
- **주의**: v2 의 `bloxdTime()` (3600초에서 랩) 과 달리 절대 랩하지 않는다

### bloxdLit

```wgsl
// Whether block and sky lighting is on. When it's off, BloxdLightIn's
// blockLight and heldLight are 0, and its skyLight and light colours are 1.
fn bloxdLit() -> bool
```

- **반환값**: 블록·하늘 라이팅이 켜져 있는지 여부
- **v5 신규**: v4 의 `#ifdef BLOXD_LIGHTING` 컴파일 시점 분기를 대체하는 런타임 검사다
- **꺼져 있을 때의 보증** (헤더 주석): `blockLight` 과 `heldLight` 는 0, `skyLight` 과 라이트 색 (`ambientLightColour` / `skyLightColour`) 은 1
- **용도**: 라이팅 코드를 게이트한다:

```wgsl
fn bloxdTerrainLight(surface: BloxdSurface, light: BloxdLightIn) -> BloxdLight {
    if (!bloxdLit()) { return bloxdDefaultLight(surface, light); }
    var out = bloxdDefaultLight(surface, light);
    // ... lighting-enabled processing
    return out;
}
```

`BLOXD_LIGHTING` 을 쓰면 *"BLOXD_LIGHTING was removed in apiVersion 5; test bloxdLit() in code instead."* 가 나온다.

## 좌표 변환

### bloxdWorldPosition

```wgsl
// Convert a render position to a world position, with possible f32 inaccuracy.
fn bloxdWorldPosition(position: vec3f) -> vec3f
```

- **인수**: 렌더 위치
- **반환값**: 월드 위치 (`position + vec3f(bloxdRenderOffset())`)
- **주의**: f32 는 정밀도가 유한하므로 먼 좌표에는 오차가 있을 수 있다 (헤더 주석: *"with possible f32 inaccuracy"*)

### `bloxdFragmentBlockPosition`

```wgsl
fn bloxdFragmentBlockPosition(position: vec3f, normal: vec3f) -> vec3i
```

이 함수는 **더 이상 문서화된 헤더의 일부가 아니다** (v4 까지는 있었다). 그래도 엔진은 여전히 받아들이고 정의를 계속 주입한다:

- **검증기**: 라이브 시그니처 표에 여전히 실려 있어, 모든 훅 (버텍스 훅 포함) 에서 이름 검증을 통과한다
- **런타임**: 코드 생성기가 terrain/liquid 모듈과 양쪽 모델 프로그램에 정의를 계속 주입한다 — terrain/liquid 는 `vec3i(floor(position - normal * 0.5)) + bloxdRenderOffset()` 을 쓰고, 모델은 1/64 블록 오프셋 변형을 써서 배치된 블록 모델을 셀에 스냅한다
- **주의**: 비공개 내부 함수이므로 예고 없이 미래 버전에서 사라질 수 있다 — 연속 좌표에는 `bloxdWorldPosition()` 을, 「어느 블록인가」에는 `flags` 를 쓰는 것이 낫다 (헤더에서의 제외 경위는 [버전 히스토리: v5](../history/v5.md))

이것을 호출하는 v4 용 팩은 계속 동작한다. 새 코드에서는 채택하지 마라.

## 기본 함수 (엔진 자신의 동작)

### bloxdDefaultVertex

```wgsl
fn bloxdDefaultVertex(vertex: BloxdVertexIn) -> BloxdVertex
// impl: return BloxdVertex(vertex.position);
```

### bloxdDefaultSurface

```wgsl
fn bloxdDefaultSurface(surface: BloxdSurfaceIn) -> BloxdSurface
```

`colour` 를 통과시키고, `enchantColour` / `overlayColour` 를 수정 없이 통과시키며, `emission` 을 0 으로 한다 (`BLOXD_ALPHA` 베리언트에서는 `alpha` 도 통과). **출력 구조체는 이 함수를 통해서만 만들 수 있다.**

### bloxdDefaultLight

```wgsl
fn bloxdDefaultLight(surface: BloxdSurface, light: BloxdLightIn) -> BloxdLight
// impl:
//   let lit = bloxdLitColour(surface, light);
//   return BloxdLight(bloxdApplyFog(lit + surface.emission, light));
```

말 그대로 「엔진의 레시피를 적용한 뒤, emission 을 더한 결과에 포그를 건다」.

### bloxdDefaultSkyLight

```wgsl
fn bloxdDefaultSkyLight(sky: BloxdSkyIn) -> BloxdSky
```

`sky.position` 에서의 지구 하늘 색을, 게임의 하늘 설정 (`luminance` 부터 `tint` 까지) 에서 엔진이 그리는 것과 정확히 같은 방식으로 계산해 반환한다. 하늘을 직접 만들 때는 이 반환값에서 출발해 색을 덮어쓰면 된다 ([셰이더 훅: Sky 훅](hooks.md#sky-훅-bloxdskylight)).

## 라이팅 레시피 함수

엔진 자신의 라이팅 레시피를 호출 가능한 WGSL 로 문서화한 것이다 — 단계별로 조합하거나 덮어쓸 수 있다. 해설과 흐름도는 [라이팅](lighting.md).

| 함수 | 시그니처 | 역할 |
|---|---|---|
| `bloxdShading` | `(light: BloxdLightIn) -> vec3f` | 면의 머티리얼과 각도가 어떻게 비추는가 (Lambert × diffuse + emissive + ambient, 0–1 클램프) |
| `bloxdWorldLight` | `(light: BloxdLightIn) -> vec3f` | 이 장소의 월드 라이트 (block/sky/held 중 최광, `ambientLightColour` 가 바닥) |
| `bloxdLitColour` | `(surface: BloxdSurface, light: BloxdLightIn) -> vec3f` | 면의 색을 엔진 방식으로 비춘 것 (emission·포그 이전) |
| `bloxdApplyFog` | `(colour: vec3f, light: BloxdLightIn) -> vec3f` | 이 프래그먼트의 포그 적용 (`mix(colour, fogColour, fogAlpha)`) |

## 섀도 함수

API v5는 엔진의 실제 태양·달 그림자 시스템을 팩 API에 추가했다. 블록·플레이어·몹·아이템이 드리우는 그림자는 태양을 따라 움직인다. 이 세 함수(`bloxdShadow` / `bloxdAirShadow` / `bloxdAirShadowSteps`)는 `bloxdFragmentBlockPosition`처럼 **컴파일된 각 팩의 모듈에 주입**되며 검증기의 함수표에 기록되지만, 읽을 수 있는 헤더 본문에는 포함되지 않는다.

### bloxdShadow

```wgsl
fn bloxdShadow() -> f32
```

- **반환값**: 이 프래그먼트에 닿는 햇빛 또는 달빛 — **섀도에서 0, 비치면 1** — *API v5 신규*
- 섀도를 드리우는 것: **블록, 플레이어, 몹, 아이템** (1인칭 손에 든 아이템은 의도적으로 제외 — 몸이 돌면 자기가 자기를 가리기 때문)
- 동작 (검증기 설명에서 그대로):
  - 해나 달이 지거나 면이 빛에서 돌아설 때 0으로 페이드
  - **`flags.emissive` 면에서는 1** (스스로 빛나는 면에는 섀도가 없음)
  - 빛은 `bloxdShadowDirection()` 을 따라 이동하므로 태양 없는 하늘 아래에서도 섀도가 생김
- **호출 가능**: surface / light 훅
- 레시피: `let sun = mix(shadowColour, litColour, bloxdShadow());` — [섀도](../guides/shadows.md) 참조

### bloxdAirShadow

```wgsl
fn bloxdAirShadow(t: f32) -> f32
```

- **반환값**: `bloxdShadow()` 와 같지만 **카메라 (t = 0) 와 이 프래그먼트 (t = 1) 사이의 점**에서 평가 — *API v5 신규* — 빛 기둥용
- 특성 (검증기 설명에서 그대로):
  - **블록만 드리움** (플레이어·몹은 제외), **블록 단위로 블러**
  - `t` 는 0–1로 클램프
- 레시피: 시선을 따라 여러 `t` 를 샘플해 누적 — [섀도](../guides/shadows.md)

### bloxdAirShadowSteps

```wgsl
fn bloxdAirShadowSteps(offset: f32, count: u32) -> f32
```

- **반환값**: `i = 0` 부터 `count - 1` 까지의 `bloxdAirShadow((i + offset) / count)` 평균을 **한 번의 호출로** 얻는다 — 빛 기둥용 지름길
- 인수 클램프 (검증기 설명에서 그대로): `offset` 은 0–1, `count` 는 1–2²⁴
- **호출 가능**: surface / light 훅
- 레시피: 시선을 `count` 단계로 나눠 `bloxdAirShadowSteps` 호출 한 번으로 샘플링한다 — `bloxdAirShadow` 를 여러 번 부르는 것보다 간단하다

## 하늘·구름·노이즈

### bloxdSky

```wgsl
fn bloxdSky(direction: vec3f) -> vec3f
```

- **반환값**: 그 방향의 하늘 색 — 예컨대 반사에 쓴다. 지구 하늘에서 `bloxdSkyLight` 가 반환하는 색이고, 스카이박스가 있는 게임에서는 스카이박스의 색이다. 지구 하늘의 작은 태양 원반은 담고 있지만, 하늘 위에 그려지는 태양·달·별·포그는 담지 않는다 (UI 미리보기에서는 낮의 단색)
- **주의**: `bloxdSkyLight` 가 discard 하는 곳에서는 호출자도 discard 한다
- **호출 가능**: surface / light 훅 (**`bloxdSkyLight` 자신은 제외**) 과 그 훅들이 부르는 함수

### bloxdSetCloudCover

```wgsl
fn bloxdSetCloudCover(cover: f32)
```

- **의미**: 이 하늘 픽셀이 구름으로 덮이는 비율을 0 (맑음, 기본값) 부터 1 까지로 정한다. 마지막 호출이 유효하다. 별·태양·달은 비워둔 몫에만 보인다
- **호출 가능**: Sky 훅만 (`bloxdSky` 로는 아무것도 하지 않는다)
- **레시피**: [대체 태양 뒤로 숨기는 방법](../recipes/sky.md), [태양을 좌우하는 구름](../recipes/clouds.md)

### 노이즈 함수 (8)

헤더는 노이즈 텍스처 (`bloxdNoiseTexture` / `bloxdNoiseSampler` — 엔진이 바인딩한다) 를 읽는 노이즈 함수를 제공한다. 모든 훅과 모듈 스코프 함수에서 호출할 수 있다:

| 함수 | 시그니처 | 특징 |
|---|---|---|
| `bloxdValueNoise2d` | `(p: vec2f) -> vec4f` | 매끄러운 밸류 노이즈. 독립된 4채널 (각 0–1). x·y 모두 256 주기로 반복 |
| `bloxdValueNoise2dLattice` | `(point: vec2i) -> vec4f` | 정수 좌표에서의 무작위값 (256 단계). 값싼 해시로 쓸 수 있다. 256 주기로 반복 |
| `bloxdValueNoise3d` | `(p: vec3f) -> vec4f` | 3D 밸류 노이즈. x·y·z 모두 256 주기로 반복 |
| `bloxdValueNoise2dSlope` | `(p: vec2f) -> vec3f` | `bloxdValueNoise2d(p).x` 와 그 기울기 (d/dx, d/dy) 를 한 번의 읽기로 |
| `bloxdGradientNoise2d` | `(p: vec2f) -> f32` | 심플렉스 (그래디언트) 노이즈. 0.5 를 중심으로 0–1. 비스듬한 방향으로 약 209 주기로 반복 |
| `bloxdGradientNoise2dPeriodic` | `(p: vec2f, period: vec2f, seed: vec2i) -> vec2f` | period (양쪽 모두 > 0) 마다 타일하는 2D 심플렉스. 독립된 2채널. 이음매 없는 루프에 |
| `bloxdGradientNoise3d` | `(p: vec3f) -> f32` | 3D 심플렉스. 가장 짧은 반복은 비스듬한 방향으로 약 34 |
| `bloxdGradientNoise4d` | `(p: vec4f) -> f32` | 4D 심플렉스. 시간을 z·w 의 원에 실으면 이음매 없는 2D 루프 |

### 구름 텍스처 읽기 (3)

`bloxdCloudTexture` 훅으로 정의한 구름 텍스처를 읽는다 (정의 없이는 쓸 수 없다):

| 함수 | 시그니처 | 역할 |
|---|---|---|
| `bloxdCloudTexel` | `(texel: vec2i) -> f32` | 그 텍셀에서의 구름 텍스처 값 (래핑 있음) |
| `bloxdCloudSignedDistance` | `(texel: vec2i) -> f32` | 가장 가까운 「다른 종류」 텍셀까지의 부호 있는 거리 (텍셀 단위, ±16 에서 잘림) |
| `bloxdCloudSignedDistanceAhead` | `(texel: vec2i, direction: vec2f) -> f32` | `bloxdCloudSignedDistance` 중 앞쪽 텍셀만 세는 버전 — 그 방향으로의 마치에서 다음 `|r| - 1` 걸음을 건너뛸 수 있다 |

이 모두를 쓰는 실전 레시피 (굽기, 하늘 그리기, 지상 그림자) 는 [구름 레시피](../recipes/clouds.md)에 있다.

## 특수 함수

### bloxdOpaqueBehind

```wgsl
fn bloxdOpaqueBehind() -> BloxdOpaqueBehind
```

- **반환값**: `BloxdOpaqueBehind` (`hit: bool`, `position: vec3f`, `distance: f32`)
- **호출 가능 범위**: 서피스 / light 훅만 (깊이 텍스처가 FRAGMENT 전용이다)
- **가드**: `#ifdef BLOXD_SCENE_DEPTH` 로 감싼다 (액체 베리언트에서 정의)
- **의미**: 이 프래그먼트 뒤의 불투명 서피스 (물 너머로 보이는 지형). 하늘에서는 `hit == false`
- **v2 에서의 개명**: `found` → `hit`
- **심층 해설**: [버전 히스토리: v3](../history/v3.md) 의 «bloxdOpaqueBehind: 정확한 구현» 과 [엔진 내부](../internals/rendering-pipeline.md)

## 관련 문서

- 라이팅 함수의 사용법과 순서 → [라이팅](lighting.md)
- 텍스처 함수 → [텍스처 API](texture-api.md)
- `bloxdPackInputs` uniform 레이아웃 → [팩 형식](pack-format.md)
