# 셰이더 훅

> 대상 API: 5 · 상태: Verified

팩은 **10개의 훅**을 정의할 수 있다. 4개의 렌더 대상 (프로그램) 중 3개인 Terrain / Liquid / Model 은 3개의 파이프라인 단계와 조합되며, 모두 선택 사항이다 (정의하지 않으면 엔진 기본값). 남은 하나 Sky 는 단독 훅이다. 여기에 구름 텍스처를 굽는 전용 훅 `bloxdCloudTexture` 가 있다 (선택 사항).

## 10개 훅 + 구름 텍스처 훅

| 훅 | 프로그램 | 단계 | 인수 | 반환 | 실행 조건 |
|---|---|---|---|---|---|
| `bloxdTerrainVertex` | Terrain | 버텍스 | `BloxdVertexIn` | `BloxdVertex` | allow 베리언트만 (**strict 에서 정의 자체가 오류**) |
| `bloxdTerrainSurface` | Terrain | 서피스 | `BloxdSurfaceIn` | `BloxdSurface` | 항상 |
| `bloxdTerrainLight` | Terrain | 라이트 | `BloxdSurface`, `BloxdLightIn` | `BloxdLight` | 항상 |
| `bloxdLiquidVertex` | Liquid | 버텍스 | `BloxdVertexIn` | `BloxdVertex` | allow 만 |
| `bloxdLiquidSurface` | Liquid | 서피스 | `BloxdSurfaceIn` | `BloxdSurface` | 항상 |
| `bloxdLiquidLight` | Liquid | 라이트 | `BloxdSurface`, `BloxdLightIn` | `BloxdLight` | 항상 |
| `bloxdModelVertex` | Model | 버텍스 | `BloxdVertexIn` | `BloxdVertex` | allow 만 |
| `bloxdModelSurface` | Model | 서피스 | `BloxdSurfaceIn` | `BloxdSurface` | 항상 |
| `bloxdModelLight` | Model | 라이트 | `BloxdSurface`, `BloxdLightIn` | `BloxdLight` | 항상 |
| `bloxdSkyLight` | Sky | 스카이 | `BloxdSkyIn` | `BloxdSky` | 항상 |
| `bloxdCloudTexture` | (구름 텍스처 베이크) | — | `vec2i` | `f32` | 구름 텍스처 함수를 쓰려면 필수 |

## 각 프로그램이 그리는 것

| 프로그램 | 그리는 것 | Liquid 훅이 없을 때의 물 |
|---|---|---|
| **Terrain** | 물과 블록 모델을 제외한 모든 블록 | — |
| **Liquid** | 물 | **물 위에서는 Terrain 훅도 돌지 않는다** (물은 기본 외관을 유지) |
| **Model** | 블록 모델 (반 블록, 계단, 식물, 작물, 거미줄), 손에 든/떨어진/던진 아이템, 플레이어, 몹, NPC, 방어구, 화장품 | — |
| **Sky** | 지구 하늘 (대부분의 게임이 보여주는 하늘). 스카이박스와 태양·달·별은 **훅 대상이 아니다** | — |

Liquid 훅이 없는 팩은 물에 **Terrain 훅도 Liquid 훅도 돌지 않는다** (v4 시대의 「terrain 이 물을 대신 그린다」 동작은 사라졌다).

## 단계의 역할

- **버텍스 (Vertex)** — 정점 위치를 움직인다 (풀 흔들림, 파도). 정점 애니메이션은 strict 게임에서 팩 전체를 비활성화하므로, `#ifndef BLOXD_STRICT` 이 필수다
- **서피스 (Surface)** — 머티리얼 출력: `colour` / `alpha` (조건부) / `emission` / `enchantColour` / `overlayColour`
- **라이트 (Light)** — 최종 색. 서피스 출력에 `BloxdLightIn` 이 더해져 들어온다. 반환값이 화면에 찍히는 색이다
- **스카이 (Sky)** — 하늘의 색. `BloxdSkyIn` 에서 계산한다 (아래 참조)

## 시그니처

형까지 정확히 일치해야 한다 (인수 이름은 자유):

```wgsl
fn bloxdTerrainVertex(vertex: BloxdVertexIn) -> BloxdVertex {
    return bloxdDefaultVertex(vertex);
}

fn bloxdTerrainSurface(surface: BloxdSurfaceIn) -> BloxdSurface {
    return bloxdDefaultSurface(surface);
}

fn bloxdTerrainLight(surface: BloxdSurface, light: BloxdLightIn) -> BloxdLight {
    return bloxdDefaultLight(surface, light);
}
// bloxdLiquid* / bloxdModel* take the same argument and return types

fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    return bloxdDefaultSkyLight(sky);
}

fn bloxdCloudTexture(texel: vec2i) -> f32 {
    // bake the cloud texture one texel at a time (see below)
    return 0.0;
}
```

## Sky 훅 (`bloxdSkyLight`)

지구 하늘 (대부분의 게임의 하늘) 을 그릴 때 실행된다. 기본 지구 하늘은 정확히 `bloxdDefaultSkyLight(sky)` 가 반환하는 값이며, 게임의 하늘 설정 (`luminance` / `turbidity` / `rayleigh` / `tint`, …) 에서 계산된다. 하늘을 직접 만들 때는 이 반환값에서 출발해 색을 덮어쓴다.

- **훅 대상 외**: 스카이박스 (`gloomy` / `interstellar` / `space_*`, …) 와 태양·달·별. 이들은 훅 뒤에 그려지며, `bloxdSetCloudCover` 로 비워둔 만큼만 보인다
- **오버레이**: 포그, 그다음 낮밤 사이클의 별, 그다음 태양과 달이 이 훅 뒤에 하늘 위에 그려진다 (각 불투명도는 `BloxdSkyIn` 에 있다)
- **반사용 하늘**: 서피스 / light 훅에서는 [`bloxdSky(direction)`](functions.md#bloxdsky) 로 어느 방향이든 하늘색을 읽을 수 있다
- **레시피**: [하늘·태양·달](../recipes/sky.md) — `bloxdSetCloudCover` 뒤로 네이티브 천체를 숨기고 대체를 그리는 방법

## 구름 텍스처 훅 (`bloxdCloudTexture`)

`bloxdCloudTexel` / `bloxdCloudSignedDistance` / `bloxdCloudSignedDistanceAhead` 를 쓰려면 필수다. 구름 텍스처는 512×512 (`bloxdCloudTextureSize`) 이며, 텍스처 하나당 한 번, 드로우 바깥에서 굽는다 (패턴을 움직이려면 읽는 텍셀을 오프셋한다. 이음매를 없애려면 이 훅이 `bloxdCloudTextureSize` 주기로 반복되게 쓴다).

이 훅 안에서는 **노이즈 함수를 읽을 수 있지만**, 접근자 (`bloxdTexel`, …), 도함수, `discard`, 프레임 전체에서 같은 값을 반환하는 함수들 (`bloxdEyePosition`, …), `bloxdWorldPosition` 은 쓸 수 없다.

구워 넣고 읽어 쓰는 레시피 (적운·권운·흐름·지상 그림자) 는 [구름 레시피](../recipes/clouds.md)에 있다.

## 특수 함수 호출 제한

엔진의 검증기는 어느 훅이 어느 함수에 도달할 수 있는지 제한한다 (위반은 전용 「reaches」 진단으로 실패한다):

| 함수 | 호출 가능 범위 | 가드 |
|---|---|---|
| `bloxdTexel` | 서피스 / light 훅만 | — |
| `bloxdTextureSize` | 서피스 / light 훅만 | — |
| `bloxdTexelNeighbourhood` | 서피스 / light 훅만 | — |
| `bloxdSky` | 서피스 / light 훅만 (`bloxdSkyLight` 제외) | — |
| `bloxdOpaqueBehind` | 서피스 / light 훅 (액체 베리언트에서 의미 있음) | `#ifdef BLOXD_SCENE_DEPTH` |
| `bloxdSetCloudCover` | Sky 훅만 | — |

> `bloxdFragmentBlockPosition` 은 더 이상 문서화된 헤더에 없지만, 엔진은 여전히 주입하고 받아들인다 — [함수: bloxdFragmentBlockPosition](functions.md#bloxdfragmentblockposition) 참조. 버텍스 훅에서 호출 가능한 유일한 특수 함수였다. 새 코드에서는 「어느 블록인가」에 `flags` 를 쓰는 것이 낫다.

## 폴백과 공유

- 정의하지 않은 훅 → 그 단계는 엔진 기본값으로 동작한다 (`bloxdDefaultVertex` / `bloxdDefaultSurface` / `bloxdDefaultLight` / `bloxdDefaultSkyLight`)
- **훅 간 처리 공유**는 양쪽에서 호출하는 모듈 스코프 함수로 한다:

```wgsl
fn sharedSurface(s: BloxdSurfaceIn) -> BloxdSurface {
    var out = bloxdDefaultSurface(s);
    out.colour *= vec3f(1.02);
    return out;
}

fn bloxdTerrainSurface(surface: BloxdSurfaceIn) -> BloxdSurface {
    return sharedSurface(surface);
}

fn bloxdModelSurface(surface: BloxdSurfaceIn) -> BloxdSurface {
    return sharedSurface(surface);
}
```

## 관련 문서

- 10개 훅 전체를 담은 공식 기본 템플릿 → [시작하기: 셰이더 훅](../getting-started/hooks.md)
- 각 구조체의 모든 필드 → [입출력 구조체](structures.md)
- 노이즈 함수와 구름 텍스처 읽기 → [함수](functions.md)
- 훅 호출의 내부 → [엔진 내부: 훅 호출](../internals/hook-invocation.md)
