# 조명

> 대상 API: 5 · 상태: Verified (현재 API로 이식됨 — 실기기 재확인 권장)

## 콘트라스트 S자 커브

```wgsl
fn pack_scurve(c: vec3f, strength: f32) -> vec3f {
    let c01 = clamp(c, vec3f(0.0), vec3f(1.0));
    return mix(c01, c01 * c01 * (vec3f(3.0) - 2.0 * c01), strength);
}
```

## 거리 헤이즈 (독자 포그)

```wgsl
fn bloxdTerrainLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(s, l);
    let dist = distance(bloxdEyePosition(), l.position);
    // add 0..0.35 of custom fog from 64 to 192 blocks
    let haze = clamp((dist - 64.0) / 128.0, 0.0, 1.0) * 0.35;
    out.colour = mix(out.colour, l.fogColour, haze);
    return out;
}
```

## 밤의 푸른빛과 조명 보호

```wgsl
fn bloxdTerrainLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(s, l);
    if (bloxdLit()) {
        let sky = clamp(l.skyLight, 0.0, 1.0);
        out.colour = mix(out.colour, out.colour * vec3f(0.55, 0.68, 1.0), sky * 0.55);
        let blockAmt = max(l.blockLight.r, max(l.blockLight.g, l.blockLight.b));
        out.colour += vec3f(1.0, 0.72, 0.38) * blockAmt * 0.30;
}
    return out;
}
```

## 동굴 어둡게 하기

```wgsl
fn bloxdTerrainLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(s, l);
    if (bloxdLit()) {
        let sky = clamp(l.skyLight, 0.0, 1.0);
        let underground = 1.0 - sky;
        out.colour *= mix(1.0, 0.35, underground * underground);
}
    return out;
}
```

> `skyLight` 는 리프트 후의 값 (10장) 이므로, 옅은 가림 (나무 밑 등. 생값 0.87 → 리프트 후 0.97) 은 이 방법으로는 거의 어두워지지 않는다. 동굴 (생값 0) 에는 통한다. 「숲그늘」 을 또렷하게 하고 싶으면 R9.12 의 리프트 역변환 + 임계값 방식을 쓴다.

## 밤의 푸른 환경광

> 이 API에서는 태양 없는 하늘의 `bloxdSunDirection()` 은 제로이다. 방향성 달빛이 아니라, 어두운 하늘에 희미한 파란 환경광을 더할 뿐이다. 단 달의 방향 자체는 `-bloxdSunDirection()` 으로 얻을 수 있다 (낮밤 사이클 월드 한정 — [태양과 달](../internals/sun-and-moon.md) 참조).

```wgsl
fn bloxdTerrainLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(s, l);
    if (bloxdLit()) {
        let sunPresent = smoothstep(0.0, 0.5, length(bloxdSunDirection()));
        let night = 1.0 - sunPresent;
        let sky = clamp(l.skyLight, 0.0, 1.0);
        let upward = clamp(l.normal.y, 0.0, 1.0);
        out.colour += vec3f(0.025, 0.04, 0.075) * night * sky * upward;
}
    return out;
}
```

## 노을의 따뜻한 색감

```wgsl
fn bloxdTerrainLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(s, l);
    let sunLen = length(bloxdSunDirection());
    if (sunLen > 0.5) {
        let sunDir = bloxdSunDirection() / sunLen;
        let lowness = clamp(1.0 - sunDir.y, 0.0, 1.0);   // 1 at horizon / 0 overhead
        let sunset = lowness * lowness;
        out.colour = mix(out.colour, out.colour * vec3f(1.12, 0.88, 0.72), sunset * 0.55);
    }
    return out;
}
```

## 엔진 출력 교체

```wgsl
fn bloxdTerrainLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight {
    if (bloxdLit()) {
        // NOTE: direct BloxdLight(...) construction is prohibited; rewrite colour from default
        var out = bloxdDefaultLight(s, l);
        let sky = clamp(l.skyLight, 0.0, 1.0);
        let block = max(l.blockLight.r, max(l.blockLight.g, l.blockLight.b));
        let level = clamp(sky * 0.7 + block, 0.0, 1.0);
        // discard engineColour (the engine lighting result) and use "base color × self-computed brightness"
        var col = clamp(s.colour, vec3f(0.0), vec3f(1.0)) * level;
        col = mix(l.fogColour, col, (1.0 - l.fogAlpha));   // discarded engineColour, so fog redo is required
        out.colour = col + s.emission * (1.0 - l.fogAlpha);   // add emission yourself too (required)
        return out;
} else {
        return bloxdDefaultLight(s, l);
}
}
```

## 통합 조명 아키텍처

위의 레시피들은 낱개의 효과다. 리얼리즘 팩의 light 훅은 **파이프라인**이다 — 게임 라이트가 들어가고, 그레이딩된 색 하나가 나온다 — 그리고 그 품질의 대부분은 스테이지의 순서에 숨어 있다. 이 절은 레퍼런스 팩의 파이프라인을 스테이지별로 기록한다; 각 스테이지는 작고 교체 가능한 조각이며, 수치는 그 팩의 캘리브레이션이다 (물려받지 말고 다시 조정하라).

코드가 도는 순서대로 적은 파이프라인:

1. **`lighting()`** — 게임 라이트를 다시 가중치: 낮밤, 그림자, 블록 라이트, 동굴/달 틴트 → `world` 라이트 색 하나
2. **`faceShade()`** — 게임의 면별 셰이딩 재구축 (필, 콘트라스트, 야외 틴트)
3. **`litColour()`** — 알베도 × 면 셰이드 × world 라이트, 오버레이와 인챈트 혼합
4. **`grade()`** — 중간톤 리프트, 채도/바이브런스, 밝은 채도, 어두운 톤, 소프트 클립
5. **`spillAndFog()`** — 낮의 블록 라이트 색 번짐, 이어 게임의 포그, 맨 마지막

### L1. 태양 없는 낮과 밤

`bloxdSunDirection()` 은 하늘에 태양이 없는 월드에서는 제로다 — 태양 고도 검사는 그런 월드를 영원히 「자정」이라 부를 것이다. 하늘의 *색* 은 더 잘 안다: `luma(skyLightColour)` 은 어떤 월드에서도 낮에는 밝고 밤에는 어둡다:

```wgsl
fn pack_luma709(c: vec3f) -> f32 { return dot(c, vec3f(0.2126, 0.7152, 0.0722)); }

// 1 by day or with lighting off, 0 at night — from the sky's colour.
fn pack_daylight(light: BloxdLightIn) -> f32 {
    return smoothstep(0.35, 0.85, pack_luma709(light.skyLightColour));
}

fn bloxdTerrainLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(s, l);
    if (bloxdLit()) {
        out.colour *= mix(vec3f(0.72, 0.78, 1.0), vec3f(1.0), pack_daylight(l));
    }
    return out;
}
```

*태양의* 높이가 필요한 효과 (골든 아워 채색) 는 방향을 검사하라 — 단 두 개념은 분리해 둘 것: 태양 없는 월드에도 낮과 밤은 있다 ([태양과 달](../internals/sun-and-moon.md)). 어떤 효과가 어느 신호를 취하고, 왜 거울세계 효과가 이것을 의도적으로 무시하는지에 관한 완전한 판단 규칙은 [물 레시피 W6](water.md)에 있다.

### L2. 게임의 면 셰이딩을 지키는 진짜 그림자

`bloxdShadow()` 는 0–1 의 태양/달 도달량이지만, **면이 빛에서 돌아서면 함께 페이드된다** — 색에 그대로 곱하면 이미 어두웠던 면을 이중으로 어둡게 만든다. 레퍼런스는 그 면 회전 성분을 다시 나누어 빼내 기하 그림자만 남기고, 면향 신호가 얼마나 확실한가에 따라 블렌드한다:

```wgsl
// How much of the sun or moon reaches the fragment past what's in its way,
// with bloxdShadow's face-turn fade divided back out.
fn pack_sunReaching(light: BloxdLightIn) -> f32 {
    let toLight = -bloxdShadowDirection();
    let towards = dot(normalize(light.normal), toLight);
    let risen = smoothstep(0.0, 0.1, toLight.y);
    let facing = risen * smoothstep(0.0, 0.5, towards);
    let unshadowed = saturate(bloxdShadow() / max(facing, 1e-3));
    return mix(1.0, unshadowed, smoothstep(0.0, 0.25, facing));
}

const packShadowStrength = 0.5;   // 0 none, 1 full
const packShadeColour = vec3f(0.56, 0.62, 0.78) / (vec3f(1.0, 0.88, 0.68) * 1.25);

fn bloxdTerrainLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(s, l);
    if (bloxdLit()) {
        let shade = (1.0 - pack_sunReaching(l)) * packShadowStrength;
        out.colour *= mix(vec3f(1.0), packShadeColour, shade);
    }
    return out;
}
```

`mix(1.0, unshadowed, smoothstep(0.0, 0.25, facing))` 은 정직성 조항이다: 면이 빛을 거의 향하지 않는 곳 (또는 빛이 지평선에 붙어 있는 곳) 에서는 나눗셈이 노이즈이므로, 그 프래그먼트는 비춰진 것으로 친다. `packShadeColour` 는 의도적으로 푸른빛이고 태양의 틴트로 미리 나뉘어, 태양이 따뜻해져도 그림자의 *색* 이 일정하게 유지된다.

**`bloxdShadow()` 없이** (구형 빌드, 또는 모두가 쓰는 하나의 코드 경로): 하늘 복셀 폴백 — 리프트된 `skyLight` 를 0–15 레벨로 되돌려 디코딩하고, 머리 위에 뭐가 있든 그 아래를 음영 처리한다:

```wgsl
// The sky light level, 0-15, from the lifted value the hooks receive:
// the game's lift is y = 1 - (1 - x/(3 - 2x))^3; this runs it backwards.
fn pack_skyLevel(skyLight: f32) -> f32 {
    let curved = max(1.0 - clamp(skyLight, 0.0, 1.0), 0.0);
    let base = 1.0 - pow(curved, 1.0 / 3.0);
    return 45.0 * base / max(1.0 + 2.0 * base, 0.0001);
}

const packFakeShadowStrength = 0.4;

// Shade under anything overhead: full from sky light level 14 down, none at 15.
fn pack_shadeUnderCover(light: BloxdLightIn) -> f32 {
    let sky = light.skyLight;
    if (sky >= 1.0) {
        return 0.0;
    }
    var covered = 1.0;
    if (sky > 0.99) {   // sky light 0.99 is level 13.7
        covered = 1.0 - smoothstep(14.0, 15.0, pack_skyLevel(sky));
    }
    return covered * smoothstep(0.0, 0.35, sky) * packFakeShadowStrength;
}
```

리프트 곡선과 임계값 절단 베리언트의 완전한 다룸: [R9.12](realism.md) 와 [그림자](../guides/shadows.md).

### L3. 따뜻한 횃불, 차가운 신호기, 더 멀리

`blockLight` 는 RGB 로 도착한다 (엔진의 색 라이트 — 횃불은 따뜻하게, 신호기는 청록). R9.1 의 틴트를 넘어선 레퍼런스의 처방: **따뜻한** (파랑보다 큰 빨강) 빛과 **차가운** (둘 다보다 큰 파랑) 빛을 감지하고, 따뜻한 빛을 `warmth` 계수만큼 횃불색으로 틴트하며, 차가운 빛은 *하얗고 밝게* 만들어 청록 신호기가 약해 보이지 않게 하고, 모든 빛의 **도달거리**를 늘린다 — `1 − (1 − strength)^reach` 는 원천에서 1 을 넘기지 않으면서 중간 거리의 감쇠를 다시 밝힌다:

```wgsl
fn pack_peak(c: vec3f) -> f32 { return max(c.r, max(c.g, c.b)); }

const packBlockLightReach = 1.2;             // above 1, light carries further
const packTorchTint = vec3f(1.23, 1.03, 0.76);
const packCoolWhiten = 0.4;                  // blue light turns this far white
const packCoolGain = 1.1;                    // and this much brighter
const packHeldWarmth = 0.6;                  // share of the tint held light takes

fn pack_tintedBlockLight(raw: vec3f, warmth: f32) -> vec3f {
    let strength = min(pack_peak(raw), 1.0);
    if (strength <= 0.0) {
        return vec3f(0.0);
    }
    let invStrength = 1.0 / strength;
    let blue = saturate((raw.b - max(raw.r, raw.g)) * invStrength * 3.0);
    let warm = saturate((raw.r - raw.b) * invStrength * 4.0) * warmth;
    let reached = (1.0 - pow(1.0 - strength, packBlockLightReach)) * invStrength;
    let gain = 1.0 + blue * (packCoolGain - 1.0);
    let whitened = mix(raw, vec3f(strength), blue * packCoolWhiten) * gain;
    return whitened * mix(vec3f(1.0), packTorchTint, warm) * reached;
}

fn bloxdTerrainLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(s, l);
    if (bloxdLit()) {
        // The brighter of block and held light, per channel.
        let block = max(pack_tintedBlockLight(l.blockLight, 1.0),
            pack_tintedBlockLight(l.heldLight, packHeldWarmth));
        out.colour += block * 0.5;
    }
    return out;
}
```

흰 빛 (채널이 같은 빛) 은 손대지 않고 지나간다; *포화된* 색이 이중으로 틴트되는 것을 막는 것은 채널 차이 검출기들이다. 손에 든 불빛의 `warmth` 가 더 낮은 이유는, 손에 든 횃불이 든 사람을 따뜻한 빨강으로 비추면 햇볕에 탄 것처럼 읽히기 때문이다.

### L4. 하나의 구조체에 담은 라이트 전체

엔진은 라이트를 `max` 로 합성한다 (절대 덧셈이 아니다 — [라이팅 내부](../internals/lighting-internals.md) 참조). 그러므로 블록 라이트가 하늘 빛이 남겨둔 어둠을 *채우게* 만들고 싶은 팩은 자기만의 합성을 지어야 한다. 레퍼런스의 것: 그림자로 틴트된 하늘 빛; 밤에는 달의 틴트와 게인; 동굴에서는 틴트되고 리프트된 앰비언트; 그리고 하늘 빛도 블록 라이트도 *채우지 못하는* 어둠을 최종 라이트가 다시 빼낸다:

```wgsl
fn pack_luma709(c: vec3f) -> f32 { return dot(c, vec3f(0.2126, 0.7152, 0.0722)); }
fn pack_peak(c: vec3f) -> f32 { return max(c.r, max(c.g, c.b)); }
// (plus pack_sunReaching / pack_shadeUnderCover from L2, pack_tintedBlockLight
//  from L3)

const packMoonTint = vec3f(0.86, 0.96, 1.28);
const packMoonGain = 1.15;
const packCaveTint = vec3f(0.98, 0.99, 1.05);
const packCaveLift = 1.23;
const packShadowStrength = 0.5;
const packShadeColour = vec3f(0.56, 0.62, 0.78) / (vec3f(1.0, 0.88, 0.68) * 1.25);

// Everything the hooks re-derive from the game's light, once.
struct PackLighting {
    day: f32,     // pack_daylight()
    sunlit: f32,  // pack_sunReaching(), 1 without shadows
    block: vec3f, // block + held light, tinted
    world: vec3f, // all light reaching the fragment, before face shading
}

fn pack_lighting(light: BloxdLightIn) -> PackLighting {
    let day = smoothstep(0.35, 0.85, pack_luma709(light.skyLightColour));
    let sunlit = 1.0;   // pack_sunReaching(light) with real shadows
    let shade = 0.0;    // (1.0 - sunlit) * packShadowStrength
    let block = vec3f(0.0);   // L3's tinted block light
    let shadowed = mix(vec3f(1.0), packShadeColour, shade);
    if (!bloxdLit()) {
        return PackLighting(day, sunlit, block, shadowed);
    }
    let cave = 1.0 - smoothstep(0.05, 0.5, light.skyLight);
    let ambient = light.ambientLightColour
        * mix(vec3f(1.0), packCaveTint * packCaveLift, cave);
    let night = mix(packMoonTint * packMoonGain, vec3f(1.0), day);
    let sky = mix(ambient, light.skyLightColour * night * shadowed,
        light.skyLight);
    // Block light fills what sky light leaves dark, up to 1.
    let withBlock = ambient + block * max(vec3f(1.0) - ambient, vec3f(0.0));
    let dark = (vec3f(1.0) - min(sky, vec3f(1.0)))
        * (vec3f(1.0) - min(withBlock, vec3f(1.0)));
    return PackLighting(day, sunlit, block, vec3f(1.0) - dark);
}

fn bloxdTerrainLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(s, l);
    let lit = pack_lighting(l);
    out.colour = s.colour * lit.world;
    out.colour = bloxdApplyFog(out.colour, l);
    return out;
}
```

(블록이 단독으로 컴파일되도록 L2/L3 조각 자리에는 스텁이 들어간다; 조립된 팩에서는 진짜 함수가 채운다.) 핵심 수는 마지막 두 줄이다: `max(sky, block)` (엔진의 규칙 — 한쪽 빛이 이긴다) 대신, dark = *둘 다* 지난 뒤에 남는 것이어서, 동굴 속 횃불은 앰비언트가 이미 준 것을 넘어 터뜨리는 일 없이 하늘이 놓친 부분을 밝힌다.

### L5. 재구축된 면 셰이딩

엔진의 면 셰이딩 — `ambient + directional × diffuse + emissive`, 포화 처리 — 은 평평한 앰비언트 필에 램버트를 얹은 것이다. 레퍼런스는 이것을 다듬는다: 필은 줄이고, 콘트라스트는 높이고, (야외의 낮에는) 빛이 닿는 면에 따뜻한 틴트를, 닿지 않는 면에 차가운 틴트를 얹는다:

```wgsl
const packAmbientScale = 0.95;               // share of ambient light kept
const packFaceContrast = 1.15;               // unlit faces this times as dark
const packLitTint = vec3f(1.0, 1.0, 0.98);   // outdoors by day, lit faces
const packShadeTint = vec3f(0.92, 0.96, 1.12); // and faces turned away

fn pack_faceShade(light: BloxdLightIn, day: f32) -> vec3f {
    let fill = light.ambient * packAmbientScale;
    let base = saturate(fill + light.directional * light.diffuse
        + light.emissive);
    let shaded = max(vec3f(1.0) - (vec3f(1.0) - base) * packFaceContrast,
        vec3f(0.0));
    let open = smoothstep(0.5, 0.95, light.skyLight);
    let outdoors = day * open * (1.0 - saturate(max(light.emissive.r,
        max(light.emissive.g, light.emissive.b))));
    let directLit = smoothstep(0.15, 0.85, light.directional);
    let tint = mix(packShadeTint, packLitTint, directLit);
    return shaded * mix(vec3f(1.0), tint, outdoors);
}

fn bloxdTerrainLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(s, l);
    if (bloxdLit()) {
        let day = smoothstep(0.35, 0.85,
            dot(l.skyLightColour, vec3f(0.2126, 0.7152, 0.0722)));
        out.colour = s.colour * pack_faceShade(l, day);
        out.colour = bloxdApplyFog(out.colour, l);
    }
    return out;
}
```

`packFaceContrast` > 1 은 *비춰지지 않은* 쪽 끝을 어둡게 한다 (`1 − x` 형태라서 어둡게만 하고 밝게는 하지 않는다); 빛나는 면 (`emissive` — 횃불, 풀브라이트 모델) 은 정오에 더 *밝게* 빛나지 않도록 야외 틴트에서 빠진다. 이어 `litColour` 가 이 베이스 둘레에 오버레이와 인챈트 색을 섞는다 ([입출력 구조체](../api/structures.md) 참조); 레퍼런스의 정확한 순서는 overlay → shade → enchant 다.

### L6. 그레이드: 리프트, 바이브런스, 밝은 채도, 어두운 톤, 소프트 클립

팩 전체를 위한 색 변환 하나로, 조명 뒤, 포그 앞에 적용한다. 순서대로 다섯 수, 각각에게 이유가 있다:

```wgsl
fn pack_luma709(c: vec3f) -> f32 { return dot(c, vec3f(0.2126, 0.7152, 0.0722)); }
fn pack_peak(c: vec3f) -> f32 { return max(c.r, max(c.g, c.b)); }

// Mid-tones lifted, black and white untouched: 4·k·x²(1-x)² peaks at x=0.5.
fn pack_midLift(x: f32, k: f32) -> f32 {
    return x + 4.0 * k * x * x * (1.0 - x) * (1.0 - x);
}
fn pack_softClip(colour: vec3f, knee: f32) -> vec3f {
    let top = pack_peak(colour);
    if (top <= knee) {
        return colour;
    }
    let room = 1.0 - knee;
    let squeezed = knee + room * (1.0 - 1.0 / (1.0 + (top - knee) / room));
    return colour * (squeezed / top);
}

const packSaturation = 1.18;         // by day
const packNightSaturation = 1.28;    // and at night
const packVibrance = 0.12;           // extra, for dull colours only
const packBrightSaturation = 1.07;   // at most, for already-bright colours
const packMidLiftAmount = 0.16;      // midtone lift strength
const packKnee = 0.94;               // channels ease to 1 above this
const packDarkTone = vec3f(0.96, 0.99, 1.05); // dark colours times this

fn pack_grade(colour: vec3f, day: f32) -> vec3f {
    // 1. Saturation by day/night, around luminance.
    let saturation = mix(packNightSaturation, packSaturation, day);
    let luminance = max(pack_luma709(colour), 1e-4);
    // 2. Midtone lift: scale the colour so its luminance is the lifted value.
    let x = min(luminance, 1.0);
    let lifted = pack_midLift(x, packMidLiftAmount);
    let raised = colour * (lifted / luminance);
    // 3. Vibrance: dull colours (small channel spread) saturate more.
    let top = pack_peak(raised);
    let spread = top - min(min(raised.r, raised.g), raised.b);
    let dull = 1.0 - saturate(spread * 2.5);
    let amount = max(saturation + packVibrance * dull, 1.0);
    let aroundLuma = vec3f(lifted) + (raised - vec3f(lifted)) * amount;
    // 4. Bright saturation around the *peak* (not luminance) so no channel
    //    passes 1: sand and snow desaturate less than the luma rule allows.
    let bright = max(min(amount, packBrightSaturation), 1.0);
    let aroundPeak = vec3f(top) - (vec3f(top) - raised) * bright;
    let blend = smoothstep(0.6, 0.9, top);
    let saturated = max(mix(aroundLuma, aroundPeak, blend), vec3f(0.0));
    // 5. Dark tone tint, then soft clip at the knee.
    let brightness = smoothstep(0.05, 0.75, pack_luma709(saturated));
    let tone = mix(packDarkTone, vec3f(1.0), brightness);
    return pack_softClip(saturated * tone, packKnee);
}

fn bloxdTerrainLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(s, l);
    if (bloxdLit()) {
        let day = smoothstep(0.35, 0.85,
            dot(l.skyLightColour, vec3f(0.2126, 0.7152, 0.0722)));
        out.colour = pack_grade(out.colour, day);
    }
    return out;
}
```

각 수가 존재하는 이유: **중간톤 리프트** (`4k·x²(1−x)²`, 양 끝에서 0) 은 하늘의 흰색이나 동굴의 검정을 건드리지 않고 지형을 진흙에서 끌어올린다; **바이브런스** 는 채널 퍼짐으로 *무채색감* 을 재므로 회색 돌은 포화되고 이미 포화된 꽃은 그대로다; **피크 둘레의 밝은 채도** 는 안티 클리핑 규칙이다 — *최대 채널 둘레* 로 채널을 밀어내는 것은 그보다 높은 채널을 만들어낼 수 없으므로, 모래와 눈은 흰 폭발 없이 깊어진다; **어두운 톤** 은 어두운 쪽 끝만 틴트한다 (밤 그림자는 살짝 파래진다); **소프트 클립** ([수학 도구 상자](math.md)에서) 은 딱딱한 clamp 를 대체해 글린트가 납작한 색으로 잘리는 대신 흰색으로 완화되게 한다.

### L7. 낮의 블록 라이트 번짐

완전한 낮광 아래에서는 블록 라이트가 뭔가를 *밝게* 할 여지가 없다 — 그 기여는 빛이 아니라 색이다. 레퍼런스는 그것을 받아들인다: 정오의 횃불 곁에서 색은 횃불 색쪽으로 조금 휘고, 원천에서 가장 강하다가 게임 자신의 블록 라이트를 따라 사그라든다:

```wgsl
fn pack_peak(c: vec3f) -> f32 { return max(c.r, max(c.g, c.b)); }
// (pack_tintedBlockLight from L3 supplies `lit.block`)

const packSpill = 0.2;        // by day, colours turn this far towards block light
const packSpillFocus = 4.0;   // falling off by this power of the game's light

fn bloxdTerrainLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(s, l);
    if (bloxdLit()) {
        let day = smoothstep(0.35, 0.85,
            dot(l.skyLightColour, vec3f(0.2126, 0.7152, 0.0722)));
        let raw = max(l.blockLight, l.heldLight);
        let near = pow(min(pack_peak(raw), 1.0), packSpillFocus);
        let spill = packSpill * near * l.skyLight * day;
        if (spill > 0.0) {
            let torch = vec3f(1.23, 1.03, 0.76);
            let towards = torch / pack_peak(torch);
            out.colour = mix(out.colour, towards, spill);
        }
    }
    return out;
}
```

`skyLight × day` 로 게이트하라 — 자정의 동굴 속 횃불은 *틴트* 되어서는 안 되고 *비춰져야* 한다 (그것은 L4 의 몫이다). 그리고 이것이 아닌 것도 적어 두자: 블룸이 아니다; 샘플할 화면의 이웃 같은 것은 없다. 이것은 *불꽃 주위의 색 있는 온기* 로 읽힌다.

### L8. 코드가 도는 순서 (그리고 포그의 자리)

조립된 파이프라인, 훅 하나, 순서대로 — 물/얼음 특수 케이스는 그것을 대체하는 게 아니라 그 *안에서* 갈라진다:

```text
bloxdTerrainLight / bloxdModelLight
  ├─ lighting(light)              L4: day, sunlit, block, world
  ├─ [ice? iceColour(...)         얼음 레시피: 자기만의 면 커브,
  │    else solidColour(...)]     이어 아래의 같은 그레이드
  │     ├─ faceShade(light, day)  L5
  │     ├─ litColour(...)         albedo × shade × world, overlay/enchant
  │     └─ grade(colour, day)     L6
  └─ spillAndFog(colour, light)   L7 번짐, 이어 bloxdApplyFog — 맨 마지막
```

반복할 가치가 있는 두 규칙: **그레이드는 포그보다 앞선다** (포그 색은 게임의 것으로, 당신이 그레이드할 대상이 아니다), 그리고 **엔진 색을 대체하는 light 훅에서는 `bloxdApplyFog` 가 언제나 마지막 호출**이다 — 그 반환값이 화면에 올라가는 것이다. 레퍼런스는 또 `fogAlpha ≥ 0.98` 인 곳에서 조기 탈출한다 (포그가 이겼다; 당신이 계산하는 무엇도 보이지 않는다) — 지평선에서 공짜로 얻는 승리다.

### L9. 파이프라인의 퍼포먼스 메모

- `lighting()` 은 **프래그먼트당 한 번** 계산되어 모든 소비자가 공유한다 — `PackLighting` 구조체가 그 메모다. 얼음, 물, 지형이 모두 같은 함수를 호출한다; 누구도 낮밤을 다시 유도하지 않는다.
- 그레이드는 루마 내적 약 2 회, `pow` 몇 개, `softClip` 1 회다 — 모든 프래그먼트에 쓸 수 있을 만큼 싸지만, 그것이 *모든* 프래그먼트라는 것은 맞다: 드라이버가 접을 수 있도록 `pow` 지수는 상수로 두라.
- 그림자 (`bloxdShadow()`) 는 텍스처 읽기 하나다; 레퍼런스는 `lighting()` 안에서 프래그먼트당 한 번 읽고, 효과마다 읽지 않는다.
- 밤 채도, 바이브런스, 중간톤 리프트는 순수 산술이다 — 「비싸 보이는」 그레이드가 파이프라인에서 가장 싼 부분이다.

## 관련 문서

- [그림자](../guides/shadows.md) — 진짜 섀도 API 와 하늘 복셀 폴백, 처음부터 끝까지
- [리얼화 레시피](realism.md) — R9.1 (난색×냉색), R9.12 (임계값 그림자), R9.10 (포그), R9.11 (그레이딩 기초)
- [얼음 레시피](ice.md) — 자기만의 면 라이팅을 이 파이프라인에 끼워 넣는 머티리얼
- [물 레시피](water.md) — 같은 파이프라인의 액체 가지
- [라이팅 내부](../internals/lighting-internals.md) — 엔진 자신의 합성이 무엇을 하는가 (그리고 팩이 그것을 다시 짓는 이유)
