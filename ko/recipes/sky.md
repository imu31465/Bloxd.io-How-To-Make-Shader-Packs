# 하늘·태양·달 레시피

> 대상 API: 5 · 상태: Analyzed (v5 헤더에 맞춰 작성. 모든 코드 블록은 8개 베리언트 전부에서 WGSL 검증기를 통과했고 오프라인 WebGPU 환경에서 렌더링까지 확인 — 실기기 검증은 아직)

Sky 훅이 칠할 수 있는 것은 지구 하늘의 색뿐이며, 하늘이 팩에게 주는 캔버스도 그것뿐이다. 엔진 자신의 태양·달·별은 **훅 대상이 아니다**. 이들은 텍스처를 입힌 빌보드로, 엔진은 이들을 당신의 하늘색 *뒤에*, 포그보다 위에 그린다. 대신 팩이 쓸 수 있는 레버는 두 개이고, 둘을 합치면 하늘 전체를 뜯어고치기에 충분하다:

1. **하늘을 다시 칠한다** — `bloxdSkyLight` 는 픽셀마다 색을 하나 출력한다. 입력은 `sky.direction`, 게임의 하늘 설정, 태양·달·별의 불투명도 ([Sky 훅](../api/hooks.md)).
2. **cover 를 설정한다** — `bloxdSetCloudCover(cover)` 를 픽셀마다 호출한다 (Sky 훅 전용). 엔진은 별·태양·달을 「남겨 둔 맑은 몫만큼」 그리므로 cover 1 이면 그 픽셀에서는 셋 다 숨는다 — 당신이 그린 구름, 스카이라인, 또는 이제 그리려는 대체 태양 뒤에.

엔진이 무엇을 어느 순서로 그리는지는 먼저 [태양과 달](../internals/sun-and-moon.md)을 읽을 것. 구름 레시피는 별도 페이지에 있다: [구름 레시피](clouds.md).

## 네이티브 태양 숨기기 (핵심 트릭)

```wgsl
// 태양 방향에 수직인, 안정적인 「오른쪽」 벡터.
fn pack_sunRight(sunDir: vec3f) -> vec3f {
    let up = select(vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), abs(sunDir.y) < 0.99);
    return normalize(cross(up, sunDir));
}

// 네이티브 태양의 각 반폭: 1x1 빌보드 평면을 거리의 12% 너비로.
// atan(0.12 / 2) = 0.0599.
const packSunHalfWidth = 0.0599;

// 네이티브 태양을 숨기는 cover: 빌보드는 반폭 packSunHalfWidth 인
// 정사각형이므로 네 모서리는 그 sqrt(2) 배 거리에 있다. 반지름 약 1.05 배의
// 원반을 부드럽게 깔면 정사각형이 어떤 방향으로 놓여도 완전히 덮는다.
fn pack_hideSunCover(u: f32, v: f32) -> f32 {
    let r = length(vec2f(u, v)) / (packSunHalfWidth * 1.4142);
    return 1.0 - smoothstep(1.03, 1.15, r);
}
```

아래의 모든 형상 레시피가 공유하는 패턴은 이것이다. 이 픽셀의 태양으로부터의 각 오프셋 `(u, v)` 를 구하고, cover 원반으로 네이티브 빌보드를 가린 뒤, 같은 자리에 자기 형상을 하늘색으로 그린다. 전부에 `sky.sunOpacity` 를 곱해 자기 태양이 게임 자신의 낮밤 가시성을 따르게 하고, `bloxdSunDirection()` 이 0 이 아닌지로 가드한다.

## S1. 따뜻한 틴트 (한 줄 다시 칠하기)

기본형: `bloxdDefaultSkyLight` 에서 출발해 틴트를 입힌다. 아래의 모든 것은 이것의 변주다.

```wgsl
fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    var out = bloxdDefaultSkyLight(sky);
    let warm = 1.0 - smoothstep(0.35, 0.0, sky.direction.y);   // 지평선 근처에서 강하게
    out.colour = mix(out.colour, out.colour * vec3f(1.04, 0.94, 0.86), warm * 0.5);
    return out;
}
```

> 기본 하늘은 `luminance` / `turbidity` / `rayleigh` / `tint` 를 읽는 Preetham 계열 산란 모델이다. `colour` 를 덮어쓰면 그 전체가 교체된다. 기본 하늘 자신의 작은 태양 원반 (약 0.5 도. 빌보드가 아니라 하늘색의 일부) 도 `bloxdDefaultSkyLight` 에서 출발하지 않는 한 함께 사라진다.

## S2. 다이아몬드 태양

「어느 팩에서 봤다」는 클래식 효과다. 엔진의 사각 태양을 다이아몬드로 바꾼다. 숨기고, 그린다.

```wgsl
// 태양 방향에 수직인, 안정적인 「오른쪽」 벡터.
fn pack_sunRight(sunDir: vec3f) -> vec3f {
    let up = select(vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), abs(sunDir.y) < 0.99);
    return normalize(cross(up, sunDir));
}

// 네이티브 태양의 각 반폭 (atan(0.12 / 2)).
const packSunHalfWidth = 0.0599;

// 네 모서리까지 덮는 불투명 원반으로 네이티브 태양을 숨기는 cover.
fn pack_hideSunCover(u: f32, v: f32) -> f32 {
    let r = length(vec2f(u, v)) / (packSunHalfWidth * 1.4142);
    return 1.0 - smoothstep(1.03, 1.15, r);
}

fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    var out = bloxdDefaultSkyLight(sky);
    let sunLen = length(bloxdSunDirection());
    if (sunLen > 0.0 && sky.sunOpacity > 0.0) {
        let sunDir = bloxdSunDirection() / sunLen;
        let right = pack_sunRight(sunDir);
        let trueUp = cross(sunDir, right);
        // 태양 중심으로부터의 각 오프셋 (라디안).
        let u = dot(sky.direction, right);
        let v = dot(sky.direction, trueUp);

        // 1. 그리려는 형상의 뒤로 네이티브 빌보드 태양을 숨긴다.
        bloxdSetCloudCover(pack_hideSunCover(u, v));

        // 2. 대체를 그린다: 다이아몬드 |u| + |v| < 1 (반폭 단위).
        let d = (abs(u) + abs(v)) / packSunHalfWidth;
        let diamond = 1.0 - smoothstep(0.86, 1.0, d);
        // 가장자리 안쪽의 따뜻한 림.
        let rim = smoothstep(0.55, 0.86, d) * diamond;
        let sunColour = mix(vec3f(1.00, 0.99, 0.92), vec3f(1.00, 0.82, 0.45), rim);
        out.colour = mix(out.colour, sunColour, diamond * sky.sunOpacity);
    }
    return out;
}
```

`packMoonHalfWidth = 0.0500` 과 `-bloxdSunDirection()` 을 쓰면 같은 구조로 달을 바꾼다 (S5 참조).

## S3. 형상 라이브러리

마스크만 갈아끼운다 — 나머지는 S2 그대로. 거리는 네이티브 반폭 단위 (1.0 = 네이티브 태양의 반폭) 이고, 어느 마스크든 안쪽 1 · 바깥쪽 0, 가장자리는 부드럽다.

```wgsl
fn pack_shapeDisc(u: f32, v: f32, radius: f32) -> f32 {
    return 1.0 - smoothstep(radius * 0.92, radius, length(vec2f(u, v)));
}

fn pack_shapeSquare(u: f32, v: f32, half: f32) -> f32 {
    let d = max(abs(u), abs(v)) / half;
    return 1.0 - smoothstep(0.92, 1.0, d);
}

fn pack_shapeDiamond(u: f32, v: f32, half: f32) -> f32 {
    let d = (abs(u) + abs(v)) / half;
    return 1.0 - smoothstep(0.86, 1.0, d);
}

// 네 갈래 별: 허리보다 끝이 더 멀리 뻗는 다이아몬드.
fn pack_shapeStar4(u: f32, v: f32, tip: f32, waist: f32) -> f32 {
    let d = (abs(u) + abs(v)) / mix(waist, tip, abs(abs(v) - abs(u)) / max(abs(u) + abs(v), 1e-5));
    return 1.0 - smoothstep(0.86, 1.0, d);
}
```

## S4. 글로우와 색

할로는 태양과의 각도에 대한 smoothstep 하나로 거의 공짜고, 색은 태양의 높이에 연동해 낮게 걸린 주황 태양을 만들 수 있다.

```wgsl
fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    var out = bloxdDefaultSkyLight(sky);
    let sunLen = length(bloxdSunDirection());
    if (sunLen > 0.0 && sky.sunOpacity > 0.0) {
        let sunDir = bloxdSunDirection() / sunLen;
        let angle = acos(clamp(dot(sky.direction, sunDir), -1.0, 1.0));

        let halo = pow(1.0 - smoothstep(0.0, 0.5, angle), 2.0);       // 넓고 부드럽게
        let core = pow(1.0 - smoothstep(0.0, 0.09, angle), 1.5);      // 좁은 코어
        let glow = (halo * 0.35 + core * 0.65) * sky.sunOpacity;
        // 태양이 지평선에 가까울수록 주황으로.
        let lowness = 1.0 - clamp(sunDir.y * 3.0, 0.0, 1.0);
        let glowColour = mix(vec3f(1.00, 0.95, 0.80), vec3f(1.00, 0.55, 0.25), lowness);
        out.colour += glow * glowColour * (1.0 - out.colour);
        out.colour = clamp(out.colour, vec3f(0.0), vec3f(1.0));
    }
    return out;
}
```

## S5. 직접 그린 달

네이티브 달은 흐린 사각 빌보드 (거리의 10% 너비, 반폭은 `atan(0.10 / 2) = 0.05`) 로, 항상 태양의 반대편에 있다. 같은 방법으로 숨기고 초승달 — 또는 해시로 「바다」를 넣은 보름달과 옅은 할로 — 을 그린다.

```wgsl
// 어떤 방향에도 수직인, 안정적인 「오른쪽」 벡터.
fn pack_sunRight(sunDir: vec3f) -> vec3f {
    let up = select(vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), abs(sunDir.y) < 0.99);
    return normalize(cross(up, sunDir));
}

const packMoonHalfWidth = 0.0500;   // 네이티브 달의 반폭 (atan(0.10 / 2))

fn pack_hideMoonCover(u: f32, v: f32) -> f32 {
    let r = length(vec2f(u, v)) / (packMoonHalfWidth * 1.4142);
    return 1.0 - smoothstep(1.03, 1.15, r);
}

fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    var out = bloxdDefaultSkyLight(sky);
    let sunLen = length(bloxdSunDirection());
    if (sunLen > 0.0 && sky.moonOpacity > 0.0) {
        let moonDir = -bloxdSunDirection() / sunLen;      // 달은 태양의 반대편
        let right = pack_sunRight(moonDir);
        let trueUp = cross(moonDir, right);
        let u = dot(sky.direction, right) / packMoonHalfWidth;    // 반폭 단위
        let v = dot(sky.direction, trueUp) / packMoonHalfWidth;

        bloxdSetCloudCover(pack_hideMoonCover(u, v));

        // 보름달 원반에서……
        let disc = 1.0 - smoothstep(0.92, 1.0, length(vec2f(u, v)));
        // ……왼쪽 위로 치우친 원반을 뺀다: 초승달.
        let bite = 1.0 - smoothstep(0.92, 1.0, length(vec2f(u - 0.55, v - 0.35)));
        let moonMask = disc * (1.0 - bite * 0.92);

        // 표면 디테일: 노이즈 격자로 만든 값싼 「바다」.
        let cell = bloxdValueNoise2dLattice(vec2i(i32(u * 8.0), i32(v * 8.0)) + vec2i(190, 88));
        let maria = smoothstep(0.35, 0.65, cell.x);
        let moonColour = mix(vec3f(0.93, 0.93, 0.90), vec3f(0.70, 0.71, 0.74), maria);

        let halo = pow(1.0 - smoothstep(0.0, 0.25, length(vec2f(u, v))), 2.0);
        out.colour = mix(out.colour, moonColour, moonMask * sky.moonOpacity);
        out.colour += halo * 0.06 * vec3f(0.85, 0.88, 1.00) * sky.moonOpacity;
        out.colour = clamp(out.colour, vec3f(0.0), vec3f(1.0));
    }
    return out;
}
```

> 해 뜰 녘·해 질 녘에 두 천체가 모두 보이는 게임에서도 태양과 달은 하늘의 반대편에 있으므로, 두 cover 원반이 서로 충돌하는 일은 없다. cover 는 별·태양·달을 **함께** 숨긴다 — 달 크기 원반 뒤로 숨기는 것이 바로 원하는 결과다.

## S6. 직접 그린 별하늘

엔진의 별 큐브를 전체 cover 로 숨기고, 밸류 노이즈 격자로 자기 별을 흩뿌린다 — 헤더 스스로 제안하는 용법 (「격자의 셀마다 별을 흩뿌린다」) 이다. 정팔면체 맵이 각 방향을 사각 셀 주소로 바꿔 주므로, 별은 하늘 전체에서 대략 둥글고 고르게 유지된다.

```wgsl
fn pack_octa(dir: vec3f) -> vec2f {
    let n = dir / (abs(dir.x) + abs(dir.y) + abs(dir.z));
    var uv = n.xy;
    if (n.z <= 0.0) {
        uv = (vec2f(1.0) - abs(vec2f(n.y, n.x)))
             * vec2f(select(f32(-1.0), f32(1.0), n.x >= 0.0),
                     select(f32(-1.0), f32(1.0), n.y >= 0.0));
    }
    return uv;
}

const packStarGrid = 24.0;   // 정팔면체 한 면의 한 변에 놓이는 별 셀 수

fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    var out = bloxdDefaultSkyLight(sky);
    if (sky.starOpacity > 0.0) {
        // 엔진의 별 큐브를 cover 로 완전히 숨긴다.
        bloxdSetCloudCover(1.0);

        // 정팔면체 격자의 셀마다 별 후보 하나.
        let uv = pack_octa(sky.direction) * packStarGrid;
        let cell = floor(uv);
        let inCell = uv - cell - vec2f(0.5);
        let hash = bloxdValueNoise2dLattice(vec2i(cell));          // 무작위 4채널
        let present = select(0.0, 1.0, hash.x > 0.82);             // 셀의 약 18%
        let jitter = vec2f(hash.y, hash.z) - vec2f(0.5);           // 셀 안의 위치
        let offset = inCell - jitter * vec2f(0.7);
        let star = present * (1.0 - smoothstep(0.0, 0.09, dot(offset, offset)));
        // 반짝임과, 드문드문한 밝은 별.
        let twinkle = 0.72 + 0.28 * sin(bloxdSeconds() * (1.5 + 2.0 * hash.w) + hash.y * bloxdTau);
        let bright = 0.35 + 0.65 * smoothstep(0.82, 1.0, hash.x);
        let col = out.colour + vec3f(0.9, 0.93, 1.0) * star * bright * twinkle * sky.starOpacity;
        out.colour = clamp(col, vec3f(0.0), vec3f(1.0));
    }
    return out;
}
```

[야간 표현 설계](../guides/night.md) (태양이 지평선 아래에 있는 동안 지형을 어둡게 한다) 와 S5 의 달과 조합하라. 태양이 고정된 월드에서는 `starOpacity` 가 0 인 채로 이 훅은 아무것도 하지 않는다 — 그것이 올바르고 안전한 동작이다.

## S7. 일출·일몰 밴드

cover 는 필요 없다 — 태양의 방위와 높이로 구동되는 지평선 그라디언트만으로 성립한다. 단독으로도 잘 읽히고, 어떤 태양 형상 아래에도 겹쳐 쓸 수 있다.

```wgsl
fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    var out = bloxdDefaultSkyLight(sky);
    let sunLen = length(bloxdSunDirection());
    if (sunLen > 0.0 && sky.sunOpacity > 0.0) {
        let sunDir = bloxdSunDirection() / sunLen;
        let horizonness = 1.0 - smoothstep(0.0, 0.35, abs(sunDir.y));          // 태양이 지평선을 스친다
        let cosAzimuth = dot(normalize(vec3f(sky.direction.x, 0.0, sky.direction.z)),
                             normalize(vec3f(sunDir.x, 0.0, sunDir.z)));
        let towardSun = smoothstep(-0.2, 1.0, cosAzimuth);                     // 이 픽셀은 태양 쪽을 향함
        let band = 1.0 - smoothstep(0.0, 0.45, sky.direction.y);               // 지평선에 붙인다

        let warm = horizonness * towardSun * band;
        let cool = horizonness * (1.0 - towardSun) * band * 0.5;
        var col = mix(out.colour, vec3f(1.00, 0.45, 0.18), warm * 0.75);
        col = mix(col, vec3f(0.35, 0.35, 0.55), cool);
        out.colour = col;
    }
    return out;
}
```

## 제한과 세부 사항

- **네이티브 천체 자체는 모양을 바꿀 수 없다.** 이들을 위한 훅은 존재하지 않고, 태양을 「바꾸는」 유일한 방법은 숨기고 다시 그리는 것이다. 팩이 하늘에 보여 주는 것은 모두 하늘색의 일부이며, 아래의 모든 사항을 물려받는다.
- **포그는 그림 위에 얹힌다.** 엔진은 훅 *뒤에* 하늘에 포그를 그리고, 이어 별, 이어 태양과 달을 그린다. 그려 넣은 태양은 지평선의 아지랑이에 녹아든다. 네이티브 빌보드 태양은 그러지 않았다 (포그 위에 그려졌으므로). 포그 뒤에 그릴 방법은 없다 — 훅의 출력은 언제나 포그 전이다.
- **cover 는 픽셀 단위로 전부 아니면 전무다.** 별·태양·달을 같은 비율로 감광한다. 같은 픽셀에서 태양만 숨기고 별을 남길 수는 없다. 숨겼으면 숨긴 것 전부를 다시 그려야 한다.
- **반사에는 빌보드가 아니라 그림이 비친다.** `bloxdSky(direction)` 는 `bloxdSkyLight` 가 반환하는 것을 반환한다 — 그래서 그려 넣은 태양은 수면 거울 반사에 *실제로* 나타난다. 엔진의 빌보드 태양과 달은 애초에 나타나지 않았다. 보통은 개선이니 알아는 두자.
- **`sunOpacity` / `moonOpacity` / `starOpacity` 는 입력이지 조절 손잡이가 아니다.** 게임의 낮밤 설정값이다. 읽어서 그림이 게임의 주기를 따르게 하라.
- **태양 고정 월드:** 기본 월드에서 `bloxdSunDirection()` 은 고정 벡터이며, 레시피는 그대로 동작한다 (태양이 움직이지 않을 뿐). 지구 스카이박스가 없는 월드에서는 Sky 훅이 아예 실행되지 않는다.
- **UI 미리보기** (팩 브라우저) 에서는 하늘이 실행되지 않고, 그곳의 `bloxdSky` 는 낮의 단색 하나를 반환한다. 하늘은 게임 안에서 확인하라.
- **strict 모드는 여기서는 무관하다** — Sky 훅에는 `#ifndef BLOXD_STRICT` 가드가 필요 없다 (버텍스 애니메이션도 `discard` 도 없다).

## 퍼포먼스 메모

- 하늘은 하늘 픽셀마다 매 프레임 프래그먼트 하나가 실행된다: 픽셀당 작업은 ALU 수십 회와 텍스처 읽기 0–2 회로 억제하라. 위의 모든 레시피는 그 예산 안에 있다.
- `bloxdSetCloudCover` 는 프라이빗 변수에 대한 쓰기다 (픽셀당 마지막 호출이 유효) — 그 자체로는 비용이 없다. 게다가 엔진은 하늘의 천체가 실제로 화면에 있을 때만 cover 모드로 하늘을 다시 실행하므로, 숨기기 코드는 필요한 곳에서만 돈다.
- 별의 반짝임과 구름의 흐름은 픽셀마다 다시 계산된다. 프레임 내내 변하지 않는 값 (바람 오프셋 등) 은 `let` 으로 끌어올리고, 해시 여러 번보다 `bloxdValueNoise2dLattice` 한 번 읽기를 우선하라.

## 관련 문서

- [태양과 달](../internals/sun-and-moon.md) — 엔진이 그리는 것, 크기, 불투명도, cover 파이프라인
- [구름 레시피](clouds.md) — 구름 텍스처, cover 로 구동되는 구름, 지상 그림자
- [Sky 훅](../api/hooks.md) · [BloxdSkyIn / BloxdSky](../api/structures.md) · [bloxdSetCloudCover](../api/functions.md#bloxdsetcloudcover)
- [야간 표현 설계](../guides/night.md) · [리얼화의 두 유파](../guides/realism.md)
