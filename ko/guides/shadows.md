# 그림자

> 대상 API: 5 · 유형: 기술 참조

그림자 만들기의 두 시대: 모든 빌드 (v4 이상) 에서 동작하는 고전 `skyLight` 레시피와, API v5 가 API 에 추가한 **진짜 태양/달 그림자** (`bloxdShadow()`). 최신 빌드용 새 팩이라면 진짜 쪽을 택하라.

## 가능 / 불가능 (API v5 기준)

| 효과 | 가능? | 방법 |
|---|---|---|
| 태양을 따라 움직이는 진짜 그림자 (블록, 플레이어, 몹, 아이템) | ◎ | `bloxdShadow()` — [실제 섀도 API](#실제-섀도-api-api-v5) |
| 공기 중의 빛 기둥 / god rays | ◎ | 시선 광선을 따라 샘플링한 `bloxdAirShadow(t)`, 또는 한 번의 호출로 다수의 샘플을 평균 내는 `bloxdAirShadowSteps(offset, count)` (offset 은 0–1 로 클램프, count 는 1–2²⁴) |
| 자체 계산용 태양 정확 셰이딩 방향 | ◎ | `bloxdShadowDirection()` |
| 플레이어 밑의 옛 얼룩 섀도를 진짜 그림자와 함께 유지 | ◎ | `pack.json` → `"keepCircleShadows": true` |
| 섀도 API 없이 나무·지붕 밑을 어둡게 (오래된 빌드) | ◎ | `skyLight` 리프트 역변환 + 임계값 컷 (아래) |
| 그림자가 블록 편집에 실시간 추종 | ◎ | 두 시스템 모두 즉시 재계산 — 자동 |
| 그림자는 냉색 / 양지는 난색 | ◎ | `bloxdShadow()` 로 혼합하는 2색 시프트 |
| 섀도맵 깊이 접근 / 커스텀 섀도 캐스팅 | ✕ | 엔진의 섀도 볼륨은 팩 입력이 아니다; 최종 0-1 계수만이 그렇다 |
| 물리적 반음영 | △ | 블록 섀도 블러는 블록 단위; 하늘 복셀 경로는 BFS 상한 |

## 실제 섀도 API (API v5)

세 가지 추가가 「그림자」를 라이팅 트릭에서 일급 입력으로 바꿔놓았다:

- **`bloxdShadow() -> f32`** — 이 프래그먼트에 닿는 햇빛 또는 달빛: 섀도에서 0, 비치면 1. 블록, 플레이어, 몹, 아이템이 이 섀도를 드리운다 (1인칭 손에 든 아이템은 의도적으로 제외). 태양/달이 지거나 면이 돌아서면 0 으로 페이드; `flags.emissive` 면에서는 1.
- **`bloxdAirShadow(t: f32) -> f32`** — 같은 빛을 카메라 (t = 0) 와 이 프래그먼트 (t = 1) 사이의 한 점에서 샘플링. 드리우는 것은 블록뿐 (블록 단위로 블러) — 빛 기둥용으로 만들어졌다.
- **`bloxdShadowDirection() -> vec3f`** — 이 섀도를 드리우는 빛의 진행 방향 (낮에는 태양, 밤에는 달, 그 외에는 기본 하늘의 태양; `y` 는 절대 0 을 넘지 않는다). 이 때문에 uniform 은 80 바이트로 커졌다 ([팩 형식](../api/pack-format.md)).

최소한의 낮빛 레시피:

```wgsl
fn bloxdTerrainLight(surface: BloxdSurface, light: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(surface, light);
    // 0 in shadow, 1 lit — mix your own two colors
    let sun = mix(vec3f(0.62, 0.66, 0.78), vec3f(1.0), bloxdShadow());
    out.colour *= sun;
    return out;
}
```

빛 기둥: 시선 광선을 따라 몇 개 점에서 `bloxdAirShadow` 를 샘플링해 비친 비율을 누적한 뒤, 안개에 흩뿌린다:

```wgsl
// in a light hook — cheap 4-tap shaft
var shaft = 0.0;
for (var i = 1u; i <= 4u; i++) {
    shaft += bloxdAirShadow(f32(i) / 4.0);
}
let rays = shaft / 4.0;   // 0..1 how open the air is between you and this fragment
out.colour += rayColour * rays * rayStrength;
```

**`keepCircleShadows`**: 게임이 엔티티 태양 섀도를 드리우고 팩의 셰이더가 `bloxdShadow()` 에 도달하면, 엔진은 기본으로 플레이어와 몹 밑의 옛 원형 얼룩 섀도를 버린다 (진짜와 겹쳐 이중이 되기 때문). 둘 다 유지하려면 `pack.json` 에 `"keepCircleShadows": true` 를 설정한다.

## skyLight 은 복셀 섀도맵이다

`l.skyLight` 은 단순한 밝기 파라미터가 아니다. 메셔의 LightEngine 이 마인크래프트식 **「이 장소에서 하늘이 보이는가」 복셀 가림 데이터 = 섀도맵** 을 계산한다:

1. **종열 스캔**: 각 (x,z) 열을 위에서 아래로. 하늘빛은 15 에서 시작해 불투명 블록에서 0 이 되고, `lightFilter` (공기 1 / 물 3 / 불투명 15) 로 감광하며 내려간다
2. **BFS 플러드필**: 6근방으로 옆으로 확산 (1블록에 −1) — 이것이 그림자 가장자리를 부드럽게 하는 정체. 반경 r 가림물 밑의 생값은 (15−r)/15 다
3. blockLight (횃불 등) 는 RGB 3채널 (4bit 팩) 의 별도 BFS 다

나무 밑, 지붕 밑, 실내에서는 값이 이미 낮고, 정점 보간으로 매끄럽게 도착한다. 블록을 놓거나 부수면 즉시 재계산 — **실시간 추종 그림자**.

## 리프트 곡선의 함정

`l.skyLight` 은 **리프트 곡선 적용 후** 로 도착한다 (`y = 1-(1-x/(3-2x))³`, 어두운 값을 끌어올리는 S자 곡선):

| 장소 | 생 복셀값 | 리프트 후 (= l.skyLight) | pow(·, 5.0) |
|---|---|---|---|
| 옥외 | 1.00 | 1.00 | 1.00 |
| 나무 밑 (반경 2) | 0.87 | **0.97** | **0.86** ← 거의 유지 |
| 반경 3 | 0.80 | **0.92** | 0.66 |
| 반경 5 | 0.67 | 0.78 | 0.29 |

**이것이 「감마로 그림자가 어두워지지 않는다」의 입증된 근본 원인이다** — γ=5 로도 나무 밑 0.97 은 0.86 까지밖에 내려가지 않는다.

## 해법: 리프트 역변환 + 임계값 컷

곡선은 단조증가이므로 정확히 역변환된다: `c=(1-y)^(1/3); x=3(1-c)/(3-2c)`. 생값을 복원한 뒤, **`smoothstep` 임계값**으로 이값화한다. LightEngine 의 BFS 확산은 「인접 1블록에 −1」이므로, `th = 1 - r/15` 이 곧 「그림자로 간주하는 가림 반경」 다이얼이다.

전체 구현 (태양 게이팅 + 난색/냉색 분리 + blockLight 통과) 은 [리얼화 레시피](../recipes/realism.md) 에 있다. 핵심 단계:

```wgsl
// 1. restore the raw value (skipping this means shadows never appear)
let skyRaw = sh_unlift(l.skyLight);
// 2. threshold-cut — sunlit 1 / shadow 0
let sky = smoothstep(shTh - shSoft, shTh + shSoft, skyRaw);
// the essence of projection: direct sun only reaches places that see the sky
let lit = sunL * sky;
```

다이얼: **면적** = `shTh` (0.93→반경 1.5 / 0.87→2 / 0.80→3 / 0.67→5). **가장자리 부드러움** = `shSoft`. **핵심 어두움** = 최저 앰비언트와 하늘 산란 2점 시프트. 저녁의 긴 그림자 ≈ `thEff = shTh + 0.10 * (1 - clamp(sunDir.y, 0.0, 1.0))`.

## 솔직한 한계

- 이 한계는 오래된 `skyLight` 방식에만 해당합니다. 이 방식은 **위쪽 하늘**을 기준으로 하므로 **태양을 따라 회전하지 않습니다**. 현재 API의 `bloxdShadow()`는 태양이나 달을 따라갑니다.

- 픽셀 정밀 회전 그림자는 현행 API 밖이다 ([도달할 수 없는 표현](constraints.md))

## 관련 문서

- [리얼화 레시피](../recipes/realism.md) (투영 그림자 전체 레시피) · [라이팅의 내부](../internals/lighting-internals.md) · [디버깅 팁](debugging.md)
