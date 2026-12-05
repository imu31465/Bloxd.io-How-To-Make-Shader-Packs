# 물 레시피

> 대상 API: 5 · 상태: Analyzed (「Ultra」 레퍼런스 팩 `preset_ultra` 에서 기법을 추출해 작성. 모든 코드 블록은 8개 베리언트 전부에서 WGSL 검증기를 통과 — 실기기 검증은 아직)

이 페이지의 모든 것은 **유사 렌더링**이다: 이 API는 씬의 색을 샘플링할 수 없으므로 스크린 스페이스 반사도 굴절도 없다. 팩이 *할 수 있는* 것은 **해석적 기울기**를 가진 파도를 층층이 쌓아 움직이는 수면을 만들고, 반사 광선을 따라 프라이빗 하늘색을 비추며, **고정된 텍셀 위에 안정적인 글린트**를 놓고, 액체 한정 깊이 읽기 `bloxdOpaqueBehind()` 가 닿는 곳에서는 물가를 따라 **해안 거품**을 깔아 넣는 것이다. 기초 (프레넬, 파도 하나, 첫 글린트) 는 [물을 자연스럽게 보이게 하기](../guides/water.md)에, 연못 전체에 걸리는 간단한 효과는 [액체 레시피](liquids.md)에 있다. 이 페이지는 완전한 시스템이다.

레퍼런스 팩은 물을 여러 소스 파일로 나눠 놓았다 (수면은 `waves.wgsl`, 셰이딩은 `water.wgsl`, 해안은 `foam.wgsl`). 그 나누기는 저작 시점의 것일 뿐이다 — 모듈 분할이 로더가 읽는 단일 파일 팩과 어떤 관계인지는 [팩 아키텍처](../guides/architecture.md)를 볼 것.

## 레이어 시스템 한눈에 보기

| 레이어 | 축척 | 속도 | 공급 대상 | 기울기 가중치 |
|---|---|---|---|---|
| **`waves`** (너울 4 + 잔물결 2) | 0.85–24 rad/블록 | ×1 흐름 | 글린트, 마루 글로우, 물보라, 거품 밀림 | 가장 강함 |
| **`rough`** | 0.07 | 매우 느림 | 잔물결과 물보라가 모이는 곳 (돌풍) | — |
| **`drift`** | 0.55 | 느림 | 드리프트 거품 얼룩 | 중간 |
| **`chop`** | 2.4 | 빠름 | 거품 결, 가는 잔물결 기울기 | 미세 |

각 레이어는 같은 해석적 기울기 밸류 노이즈 (또는 파도 합) 호출 하나이므로, 표면 전체의 비용은 프래그먼트당 해시 평가 몇 회다 — 텍스처 읽기는 전혀 없다.

## W1. 해시, 밸류 노이즈와 그 해석적 기울기

**효과.** 해시 값 4개에서 매끄러운 2D 노이즈와 그 정확한 기울기까지 — 기울기가 나중에 물을 기울이는 것이므로, 노이즈를 수치 미분하는 일은 없다.

**수학적 원리.** 해시는 정수 셀마다 무작위지만 안정적인 값을 돌려준다 (Dave Hoskins 의 *Hash without Sine* — 삼각 함수가 없으므로 큰 좌표에서 정밀도 손실도 없다). 밸류 노이즈는 이어서 셀의 네 모서리 해시를 보간한다. **5차** 이징 `w(f) = f³(f(6f−15)+10)` 을 쓰면 보간이 2번 미분 가능하고 그 도함수 `w'(f) = 30f²(f(f−2)+1)` 는 정확하다 — 그러므로 노이즈의 기울기는 같은 해시 4개에서 공짜로 나온다. 이것은 엔진의 `bloxdValueNoise2dSlope` (노이즈 텍스처를 읽고 256마다 반복) 의 팩 쪽 쌍둥이다: 자기만의 축척을 원하거나 하나의 해시가 여러 효과를 먹이게 하려면 직접 만들어 쓰면 된다.

```wgsl
// Dave Hoskins' Hash without Sine (https://www.shadertoy.com/view/4djSRW).
// One random value in 0-1 per 2D point; stable, no trig.
fn pack_hash2(cell: vec2f) -> f32 {
    var p3 = fract(cell.xyx * 0.1031);
    p3 = p3 + dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
}

// Value noise in 0-1 between hash values at whole points (cubic ease).
fn pack_valueNoise(position: vec2f) -> f32 {
    let i = floor(position);
    let f = fract(position);
    let w = f * f * (3.0 - 2.0 * f);
    let a = pack_hash2(i);
    let b = pack_hash2(i + vec2f(1.0, 0.0));
    let c = pack_hash2(i + vec2f(0.0, 1.0));
    let d = pack_hash2(i + vec2f(1.0, 1.0));
    return mix(mix(a, b, w.x), mix(c, d, w.x), w.y);
}

// Value noise with quintic easing plus its exact slope: (value, d/dx, d/dy).
// The bilinear form a + (b-a)wx + (c-a)wy + k·wx·wy differentiates cleanly:
// d/dx = w'x·(b - a + k·wy),  d/dy = w'y·(c - a + k·wx),  k = a-b-c+d.
fn pack_valueNoiseSlope(position: vec2f) -> vec3f {
    let i = floor(position);
    let f = fract(position);
    let w = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
    let dw = 30.0 * f * f * (f * (f - 2.0) + 1.0);
    let a = pack_hash2(i);
    let b = pack_hash2(i + vec2f(1.0, 0.0));
    let c = pack_hash2(i + vec2f(0.0, 1.0));
    let d = pack_hash2(i + vec2f(1.0, 1.0));
    let k = a - b - c + d;
    let value = a + (b - a) * w.x + (c - a) * w.y + k * w.x * w.y;
    return vec3f(value, dw * vec2f(b - a + k * w.y, c - a + k * w.x));
}

// A cheap tour: ripples from the slope alone.
fn bloxdLiquidSurface(s: BloxdSurfaceIn) -> BloxdSurface {
    var out = bloxdDefaultSurface(s);
    let world = bloxdWorldPosition(s.position);
    let t = bloxdSeconds();
    let n = pack_valueNoiseSlope(world.xz * 2.4 + vec2f(t * 0.7, t * 0.45));
    // A flat top face tilts by the noise's slope; sides stay as they are.
    if (normalize(s.normal).y >= 0.5) {
        out.colour = out.colour * (0.9 + 0.2 * n.x);
    }
    return out;
}
```

**훅.** surface 아니면 light — 헬퍼들은 순수 수학이라 어디서든 호출할 수 있다 (접근자는 금지하지만 산술은 금지하지 않는 구름 텍스처 굽기 포함).

**증상과 해결.** 격자 주름이 보인다면 이징이 매끄러움을 잃었다는 뜻이다 — 기울기를 읽으면서 3차 `w` 로 후퇴한 것이다; 위의 5차 쌍을 쓸 것. 스폰에서 멀리 날아갔을 때 노이즈가 *미끄러진다*면 렌더 위치를 해시했다는 뜻이다 — 먼저 `bloxdWorldPosition()` 으로 변환할 것.

## W2. 어떤 마루도 곧게 뻗지 않도록 워프한 이동 너울

**효과.** 하나의 바람 방향을 둘러싼 너울 열차 4개와 가는 잔물결 2개. 각각은 **월드 x · z 방향의 기울기가 해석적인** 이동 사인파이고, 패턴 전체의 정의역은 노이즈로 휘어 놓아 마루가 지평선까지 직선을 긋는 대신 휘고 배회한다.

**수학적 원리.** 파도 하나는 `sin(dot(world, heading)·frequency + t·speed)·height` 이고, 위상을 미분하면 기울기 벡터 `heading·cos(phase)·height·frequency` 가 나오며 함수는 높이와 함께 이를 반환한다. 여러 주파수와 방향의 열차를 더하면 간섭 무늬가 만들어진다. **도메인 워핑**은 파도를 평가하기 전에 샘플 점을 *느린 노이즈 자신의 기울기의 수직 방향* (`vec2f(-s.y, s.x)`) 만큼 밀어 놓아 마루가 노이즈를 따라 휘게 만든다; 바람×시간을 더하면 필드 전체가 바람 아래쪽으로 흐른다.

```wgsl
fn pack_hash2(cell: vec2f) -> f32 {
    var p3 = fract(cell.xyx * 0.1031);
    p3 = p3 + dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
}
fn pack_valueNoiseSlope(position: vec2f) -> vec3f {
    let i = floor(position);
    let f = fract(position);
    let w = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
    let dw = 30.0 * f * f * (f * (f - 2.0) + 1.0);
    let a = pack_hash2(i);
    let b = pack_hash2(i + vec2f(1.0, 0.0));
    let c = pack_hash2(i + vec2f(0.0, 1.0));
    let d = pack_hash2(i + vec2f(1.0, 1.0));
    let k = a - b - c + d;
    let value = a + (b - a) * w.x + (c - a) * w.y + k * w.x * w.y;
    return vec3f(value, dw * vec2f(b - a + k * w.y, c - a + k * w.x));
}

// One travelling sine wave: returns (height, slope along x, slope along z).
fn pack_wave(world: vec2f, time: f32, heading: vec2f, frequency: f32,
    speed: f32, height: f32) -> vec3f {
    let phase = dot(world, heading) * frequency + time * speed;
    return vec3f(sin(phase) * height,
        heading * (cos(phase) * height * frequency));
}

const packWindAngle = 45.0;   // degrees from +x towards +z
const packFlowSpeed = 1.5;    // blocks a second the swells stream downwind
const packWaveSpeed = 0.65;   // overall animation rate

// Four swells around the wind, two fine ripples, on a warped, streaming domain.
// `bend` (a slow noise slope) curves the field; the warp uses its perpendicular.
fn pack_waveSum(world: vec2f, time: f32, bend: vec2f) -> vec3f {
    let wind = vec2f(cos(radians(packWindAngle)), sin(radians(packWindAngle)));
    let t = time * packWaveSpeed;
    let swirl = pack_valueNoiseSlope(world * 0.28 + vec2f(t * 0.035, t * 0.03)).yz;
    let warp = vec2f(-swirl.y, swirl.x) * 0.84;
    let bent = vec2f(-bend.y, bend.x) * 2.5;
    let warped = world + warp * 1.1 + bent + wind * (t * 0.035);
    let flowing = warped + wind * (packFlowSpeed * time);
    var w = pack_wave(flowing, t, wind, 1.4, 1.35, 0.38)
        + pack_wave(flowing, t, normalize(wind + vec2f(0.32, -0.38)), 2.2, 1.7, 0.26)
        + pack_wave(flowing, t, normalize(wind + vec2f(-0.5, 0.22)), 3.5, 2.2, 0.16)
        + pack_wave(flowing, t, vec2f(-wind.y, wind.x), 0.85, 0.75, 0.10);
    w = w + pack_wave(warped, t, vec2f(0.1, 0.99), 17.5, 6.0, 0.02)
        + pack_wave(warped, t, vec2f(-0.34, 0.94), 24.0, 7.5, 0.012);
    return w;
}

fn bloxdLiquidSurface(s: BloxdSurfaceIn) -> BloxdSurface {
    var out = bloxdDefaultSurface(s);
    if (normalize(s.normal).y >= 0.5) {
        let world = bloxdWorldPosition(s.position).xz;
        let w = pack_waveSum(world, bloxdSeconds() % 3600.0, vec2f(0.0));
        out.colour = out.colour * (0.88 + 0.24 * w.x);
    }
    return out;
}
```

**튜닝.** `packWindAngle` 이 모든 열차가 흩어지는 기준 방향을 정한다 — 0° 부터 360° 까지. 네 높이 (레퍼런스에서 0.38 / 0.26 / 0.16 / 0.10) 는 내려가는 수열이다: 열차마다 대략 절반씩 줄일 것, 아니면 간섭이 죽이 된다. 주파수 1.4→3.5 는 너울을 펼치고; 17.5 / 24 의 잔물결 둘은 기울이기만 하므로 (W4) 높이는 아주 작게 (≤ 0.02) 유지할 것, 아니면 표면이 웅웅거린다.

**증상과 해결.** 마루가 지평선까지 직선이다: 워프가 너무 약하다 — `0.84`/`1.1` 쌍을 올리거나, W3 처럼 `bend` 에 진짜 노이즈 기울기를 먹일 것. 파도가 스크롤 텍스처처럼 눈에 띄게 *평행 이동*한다: 바람 이류를 두 번 넣은 것이다 — 레퍼런스는 `flowing` 으로만 흐르게 한다; `warped` 에도 바람을 더하면 두 배가 된다.

**퍼포먼스.** 프래그먼트당 사인/코사인 6개와 노이즈 기울기 (해시 4개) 1개; 텍스처 읽기는 없다. 이 개수라면 모바일에서도 충분히 싸다 — 필요하면 ~70 블록 밖에서 잔물결 열차 2개를 게이트해서 끌 것.

## W3. 네 개의 레이어: 너울을 둘러싼 rough · drift · chop

**효과.** 이후 레시피에 필요한 모든 것을 실은 구조체 하나: 너울 합에, 축척과 속도가 다른 노이즈 레이어 3개 — *rough* (잔물결이 모이는 곳), *drift* (느린 거품 얼룩), *chop* (파도와 함께 실려 가는 가는 결).

**수학적 원리.** 각 레이어는 같은 `pack_valueNoiseSlope` 를 자기 축척으로, 자기 속도로 이류시킨 것이다 (drift 는 너울보다 느리고, chop 은 샘플 점에 `wind × time` 를 더해 너울과 *함께* 실려 간다 — 애니메이션이 아니라 이류). 구조체는 값과 기울기를 함께 담아 노멀 (W4) 과 거품 레시피 (W9, W11) 가 평가 한 번을 읽게 한다.

```wgsl
fn pack_hash2(cell: vec2f) -> f32 {
    var p3 = fract(cell.xyx * 0.1031);
    p3 = p3 + dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
}
fn pack_valueNoiseSlope(position: vec2f) -> vec3f {
    let i = floor(position);
    let f = fract(position);
    let w = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
    let dw = 30.0 * f * f * (f * (f - 2.0) + 1.0);
    let a = pack_hash2(i);
    let b = pack_hash2(i + vec2f(1.0, 0.0));
    let c = pack_hash2(i + vec2f(0.0, 1.0));
    let d = pack_hash2(i + vec2f(1.0, 1.0));
    let k = a - b - c + d;
    let value = a + (b - a) * w.x + (c - a) * w.y + k * w.x * w.y;
    return vec3f(value, dw * vec2f(b - a + k * w.y, c - a + k * w.x));
}

// Each vec3f is (value or height, slope along x, slope along z).
struct PackWaterLayers {
    waves: vec3f,
    rough: f32,   // big slow patches where ripples and whitecaps gather
    drift: vec3f, // slow foam blotches
    chop: vec3f,  // fine grain, carried with the swells
}

const packWindAngle = 45.0;
const packFlowSpeed = 1.5;
const packChopFlow = 0.5;   // chop advects at this share of the swell flow

fn pack_layers(world: vec2f, time: f32) -> PackWaterLayers {
    let wind = vec2f(cos(radians(packWindAngle)), sin(radians(packWindAngle)));
    let rough = pack_valueNoiseSlope(world * 0.07
        + vec2f(time * 0.03, -time * 0.02));
    let drift = pack_valueNoiseSlope(world * 0.55
        + vec2f(time * 0.15, -time * 0.11));
    let carried = world + wind * (packFlowSpeed * packChopFlow * time);
    let chop = pack_valueNoiseSlope(carried * 2.4
        + vec2f(time * 0.7, time * 0.45));
    // (The reference puts the swell sum here too; this block shows the layers.)
    return PackWaterLayers(vec3f(0.0), rough.x,
        vec3f(drift.x, drift.yz * 0.55), vec3f(chop.x, chop.yz * 2.4));
}

fn bloxdLiquidSurface(s: BloxdSurfaceIn) -> BloxdSurface {
    var out = bloxdDefaultSurface(s);
    if (normalize(s.normal).y >= 0.5) {
        let world = bloxdWorldPosition(s.position).xz;
        let layers = pack_layers(world, bloxdSeconds() % 3600.0);
        out.colour = out.colour * (0.9 + 0.2 * layers.chop.x);
    }
    return out;
}
```

**튜닝.** 축척 배수 (0.07 / 0.55 / 2.4) 는 블록 단위의 패치 크기를 정한다 — rough 패치는 약 14 블록 폭, chop 은 약 반 블록. 기울기 재축척 (`0.55`, `2.4`) 은 축척 배수에서 오는 연쇄 법칙을 되돌려 기울기 세기를 서로 비슷하게 유지한다; 바꿀 때는 축척과 함께 바꿀 것.

## W4. 잔물결 노멀: 레이어들로 수면 기울이기

**효과.** 평평한 윗면의 노멀을 레이어 기울기의 합으로 기울인 것 — 높이를 비출 수 있는 지오메트리로 바꾸는 단계다.

**수학적 원리.** 높이 필드 h(x,z) 의 표면 노멀은 `normalize(vec3f(-dh/dx, 1, -dh/dz))` 이다. 레퍼런스는 부호를 기울기 가중치 안에 접어 넣고 레이어별 세기로 레이어들의 기울기를 더하며, **돌풍** — rough 레이어의 값 — 으로 축척해 같은 chop 도 rough 패치 안에서는 생기 있고 그 사이에서는 잔잔해지게 한다. 옆면 (`normal.y < 0.5`) 은 손대지 않는다.

```wgsl
fn pack_hash2(cell: vec2f) -> f32 {
    var p3 = fract(cell.xyx * 0.1031);
    p3 = p3 + dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
}
fn pack_valueNoiseSlope(position: vec2f) -> vec3f {
    let i = floor(position);
    let f = fract(position);
    let w = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
    let dw = 30.0 * f * f * (f * (f - 2.0) + 1.0);
    let a = pack_hash2(i);
    let b = pack_hash2(i + vec2f(1.0, 0.0));
    let c = pack_hash2(i + vec2f(0.0, 1.0));
    let d = pack_hash2(i + vec2f(1.0, 1.0));
    let k = a - b - c + d;
    let value = a + (b - a) * w.x + (c - a) * w.y + k * w.x * w.y;
    return vec3f(value, dw * vec2f(b - a + k * w.y, c - a + k * w.x));
}
// One travelling sine wave: (height, slope along x, slope along z).
fn pack_wave(world: vec2f, time: f32, heading: vec2f, frequency: f32,
    speed: f32, height: f32) -> vec3f {
    let phase = dot(world, heading) * frequency + time * speed;
    return vec3f(sin(phase) * height,
        heading * (cos(phase) * height * frequency));
}
const packWindAngle = 45.0;
const packFlowSpeed = 1.5;
const packWaveSpeed = 0.65;
const packChopFlow = 0.5;

// Each vec3f is (value or height, slope along x, slope along z).
struct PackWaterLayers {
    waves: vec3f,
    rough: f32,   // big slow patches where ripples and whitecaps gather
    drift: vec3f, // slow foam blotches
    chop: vec3f,  // fine grain, carried with the swells
}

// W2's swell sum: four trains on a warped, streaming domain.
fn pack_waveSum(world: vec2f, time: f32, bend: vec2f) -> vec3f {
    let wind = vec2f(cos(radians(packWindAngle)), sin(radians(packWindAngle)));
    let t = time * packWaveSpeed;
    let swirl = pack_valueNoiseSlope(world * 0.28 + vec2f(t * 0.035, t * 0.03)).yz;
    let warp = vec2f(-swirl.y, swirl.x) * 0.84;
    let bent = vec2f(-bend.y, bend.x) * 2.5;
    let warped = world + warp * 1.1 + bent + wind * (t * 0.035);
    let flowing = warped + wind * (packFlowSpeed * time);
    var w = pack_wave(flowing, t, wind, 1.4, 1.35, 0.38)
        + pack_wave(flowing, t, normalize(wind + vec2f(0.32, -0.38)), 2.2, 1.7, 0.26)
        + pack_wave(flowing, t, normalize(wind + vec2f(-0.5, 0.22)), 3.5, 2.2, 0.16)
        + pack_wave(flowing, t, vec2f(-wind.y, wind.x), 0.85, 0.75, 0.10);
    w = w + pack_wave(warped, t, vec2f(0.1, 0.99), 17.5, 6.0, 0.02)
        + pack_wave(warped, t, vec2f(-0.34, 0.94), 24.0, 7.5, 0.012);
    return w;
}

fn pack_layers(world: vec2f, time: f32) -> PackWaterLayers {
    let wind = vec2f(cos(radians(packWindAngle)), sin(radians(packWindAngle)));
    let rough = pack_valueNoiseSlope(world * 0.07
        + vec2f(time * 0.03, -time * 0.02));
    let drift = pack_valueNoiseSlope(world * 0.55
        + vec2f(time * 0.15, -time * 0.11));
    let carried = world + wind * (packFlowSpeed * packChopFlow * time);
    let chop = pack_valueNoiseSlope(carried * 2.4
        + vec2f(time * 0.7, time * 0.45));
    return PackWaterLayers(vec3f(0.0), rough.x,
        vec3f(drift.x, drift.yz * 0.55), vec3f(chop.x, chop.yz * 2.4));
}

const packWaveTilt = 0.06;    // how far the swells tilt the water
const packDriftTilt = 0.09;   // the drift layer
const packChopTilt = 0.018;   // and the chop

fn pack_rippleNormal(normal: vec3f, layers: PackWaterLayers) -> vec3f {
    if (normal.y < 0.5) {
        return normal;
    }
    let gusts = 0.65 + 0.7 * layers.rough;
    let tilt = (layers.waves.yz * packWaveTilt + layers.chop.yz * packChopTilt)
        * gusts + layers.drift.yz * packDriftTilt;
    return normalize(vec3f(tilt.x, 1.0, tilt.y));
}

fn bloxdLiquidLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(s, l);
    let n = normalize(l.normal);
    if (n.y >= 0.5 && bloxdLit()) {
        let world = bloxdWorldPosition(l.position).xz;
        let time = bloxdSeconds() % 3600.0;
        var layers = pack_layers(world, time);
        layers.waves = pack_waveSum(world, time, vec2f(layers.rough * 0.3));
        let rippled = pack_rippleNormal(n, layers);
        // A cheap use of the tilted normal: shade by how much it faces up.
        out.colour *= 0.82 + 0.36 * rippled.y;
    }
    return out;
}
```

**튜닝.** 기울기 가중치 세 개가 외관 다이얼의 *전부*다: `packWaveTilt` 0.03–0.10 은 잔잔함부터 산들바람까지로 읽힌다; 0.15 를 넘으면 글린트 (W7) 가 노이즈로 부서진다. 돌풍 범위 `0.65 + 0.7·rough` 는 잔잔한 0.65 부터 생기 있는 1.35 까지다.

**증상과 해결.** 파도 방향과 글린트 줄이 어긋난다: 도메인은 휘어 놓았지만 글린트는 그러지 않았거나, `packWindAngle` 을 한 곳에서만 바꾼 것이다 — 바람은 어디서나 같은 상수여야 한다. 물과 함께 움직이지 않는 반짝이는 「고정 잡음」: 기울기 대신 *값* (차분) 으로 노멀을 만든 것이다 — W1 의 해석적 기울기로 돌아갈 것.

## W5. 퍼져 나가는 고리

**효과.** 스스로 배회하는 몇 개의 발원점에서 퍼져 나가는 동심원 잔물결 — 빗방울, 혹은 물고기 — 물고기 없이.

**수학적 원리.** 고리 하나는 `sin(radius·3.5 − time·4.2) · exp(−radius·0.35)` 다: 거리로 감쇠되며 바깥으로 이동하는 사인파. 발원점은 각각 `world + lean·9` 에 있는데, `lean` 도 — 또다시 — 느린 노이즈의 *기울기*라서 방출점이 표류한다. 고리가 표면에 더하는 것은 방사형이다: `normalize(world − source)` 광선을 따른 기울기 × 고리의 도함수; 세 발원점의 합은 light 훅 안에서 잔물결 노멀 (W4) 에 더해진다.

```wgsl
fn pack_hash2(cell: vec2f) -> f32 {
    var p3 = fract(cell.xyx * 0.1031);
    p3 = p3 + dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
}
fn pack_valueNoiseSlope(position: vec2f) -> vec3f {
    let i = floor(position);
    let f = fract(position);
    let w = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
    let dw = 30.0 * f * f * (f * (f - 2.0) + 1.0);
    let a = pack_hash2(i);
    let b = pack_hash2(i + vec2f(1.0, 0.0));
    let c = pack_hash2(i + vec2f(0.0, 1.0));
    let d = pack_hash2(i + vec2f(1.0, 1.0));
    let k = a - b - c + d;
    let value = a + (b - a) * w.x + (c - a) * w.y + k * w.x * w.y;
    return vec3f(value, dw * vec2f(b - a + k * w.y, c - a + k * w.x));
}

const packRingStrength = 0.35;   // overall ring amplitude
const packWindStrength = 0.66;   // scales rings with the wind

// The slope the rings add to the surface, from three wandering sources.
fn pack_rings(world: vec2f, time: f32) -> vec2f {
    let height = packRingStrength * 0.04
        * (0.6 + 0.4 * packWindStrength);
    var slope = vec2f(0.0);
    for (var i = 0; i < 3; i++) {
        let seed = f32(i) * 17.3;
        let offset = vec2f(time * 0.02 + seed, seed * 0.3);
        let lean = pack_valueNoiseSlope(world * 0.08 + offset).yz;
        let source = world + lean * 9.0;
        let away = world - source;
        let radius = length(away);
        let ring = sin(radius * 3.5 - time * 4.2 + seed)
            * exp(-radius * 0.35);
        if (radius > 0.001) {
            slope += normalize(away) * (ring * height * 3.5);
        }
    }
    return slope;
}

fn bloxdLiquidLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(s, l);
    let n = normalize(l.normal);
    if (n.y >= 0.5 && bloxdLit()) {
        let world = bloxdWorldPosition(l.position).xz;
        let time = bloxdSeconds() % 3600.0;
        let ring = pack_rings(world, time);
        let rippled = normalize(vec3f(n.x + ring.x, n.y, n.z + ring.y));
        out.colour *= 0.82 + 0.36 * rippled.y;
    }
    return out;
}
```

**튜닝.** `radius·3.5` 는 블록 단위의 고리 파장 (≈1.8); `time·4.2` 는 확장 속도 (≈0.7 고리/초); `exp(−radius·0.35)` 는 ~10 블록에서 고리를 죽인다. `f32(i)·17.3` 시드는 세 발원점의 위상을 어긋나게 한다.

**퍼포먼스.** 루프 세 바퀴, 그 안에 노이즈 기울기 하나: 대략 W2 의 워프 비용이다. 필요하다면 거리로 게이트할 것.

## W6. 물이 비추게 할 프라이빗 하늘

**효과.** 상수 3개와 태양만으로 계산하는 반사색 — 천정은 머리 위, 지평선은 낮게, 어두워진 뒤에는 밤, 노을 무렵에는 따뜻한 띠, 태양 주위에는 글로우 — 프래그먼트마다 `bloxdSky()` 를 부르는 것보다 훨씬 싸고, 게임의 하늘과 독립적으로 조정할 수 있다.

**수학적 원리.** 반사 광선의 높이 `direction.y` (0–1 로 클램프한 뒤 `pow ·0.6` 으로 지평선 띠를 넓게 가중) 이 지평선과 천정을 섞는다. 노을 몫은 태양 고도에서 나온다 — `golden(height)` 은 지평선 바로 위에서 정점 — 그리고 두 항짜리 글로우 (`pow(d, 8)·0.45 + pow(d, 64)·0.6`) 가 `dot(direction, sun)` 주위의 넓은 무리와 밝은 코어를 근사한다.

```wgsl
const packSkyZenith = vec3f(0.24, 0.47, 0.88);
const packSkyHorizon = vec3f(0.77, 0.81, 0.97);
const packNightSky = vec3f(0.12, 0.1, 0.2);
const packSunTint = vec3f(1.0, 0.88, 0.68);    // sun high
const packSunsetTint = vec3f(1.0, 0.5, 0.22);  // sun at the horizon

fn pack_hasSun(sun: vec3f) -> bool {
    return dot(sun, sun) > 0.25;
}
// Most golden just above the horizon.
fn pack_golden(height: f32) -> f32 {
    let rising = smoothstep(-0.14, 0.02, height);
    return rising * (1.0 - smoothstep(0.04, 0.45, height)) * 1.2;
}
fn pack_sunColour(height: f32) -> vec3f {
    return mix(packSunTint, packSunsetTint, pack_golden(height));
}
// 1 in full daylight, 0 at night; worlds without a sun count as day.
fn pack_dayBySun(sun: vec3f) -> f32 {
    if (!pack_hasSun(sun)) {
        return 1.0;
    }
    return smoothstep(-0.08, 0.18, sun.y);
}

// The sky colour a reflected ray sees. `day` is pack_dayBySun(sun).
fn pack_skyColour(direction: vec3f, sun: vec3f, day: f32) -> vec3f {
    let zenith = mix(packNightSky, packSkyZenith, day);
    var sunset = 0.0;
    if (pack_hasSun(sun)) {
        sunset = pack_golden(sun.y) * 0.6;
    }
    let horizon = mix(mix(packNightSky, packSkyHorizon, day),
        packSunsetTint, sunset);
    let up = pow(clamp(direction.y, 0.0, 1.0), 0.6);
    var colour = mix(horizon, zenith, up);
    if (pack_hasSun(sun)) {
        let toSun = max(dot(direction, sun), 0.0);
        let glow = pow(toSun, 8.0) * 0.45 + pow(toSun, 64.0) * 0.6;
        colour = colour + pack_sunColour(sun.y) * (glow * day);
    }
    return colour;
}

fn bloxdLiquidLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(s, l);
    let n = normalize(l.normal);
    if (n.y >= 0.5) {
        let toEye = normalize(bloxdEyePosition() - l.position);
        let mirrored = reflect(-toEye, n);
        let sun = bloxdSunDirection();
        let day = pack_dayBySun(sun);
        // Fresnel (Schlick): water mirrors more at grazing angles.
        let cosTheta = clamp(abs(dot(n, toEye)), 0.0, 1.0);
        let fresnel = 0.02 + 0.98 * pow(1.0 - cosTheta, 5.0);
        let sky = pack_skyColour(mirrored, sun, day)
            * mix(0.2, 1.0, l.skyLight);
        out.colour = mix(out.colour, sky, clamp(fresnel * 0.6, 0.0, 1.0));
    }
    return out;
}
```

**`bloxdSky()` 를 선호할 때.** 진짜 함수는 게임의 실제 하늘 (다른 팩이 다시 칠한 것 포함) 을 따라간다; 위의 프라이빗 하늘은 더 싸고 안정적이며 물의 분위기가 하늘과 달라지게 둘 수 있다. 둘 다 *색* 반사다 — 지형, 플레이어, 구름은 어느 쪽도 비출 수 없다; 샘플링할 씬색이 없다. 함께 외치자: **SSR 은 없다**.

**두 개의 낮 신호, 두 개의 역할.** 위의 하늘이 — 그리고 하류의 모든 거울세계 효과 (글린트 색, 파도 꼭대기 글로우, 흰 파도와 거품 색) — **태양의 높이**인 `dayBySun(sun)`으로 도는 반면, 조명 파이프라인 ([조명 레시피 L1](lighting.md))은 **하늘색의 루마**인 `daylight(light)`로 돌고 있음에 주목하라. 레퍼런스는 이 점을 명시한다 ("Sky, glints, glow and foam here go by the sun, not daylight()"). 규칙은:

- **`daylight()`**는 "이 프래그먼트의 세계가 얼마나 밝은가"에 답한다 — `skyLightColour`를 읽으므로 그늘에서 어두워지고, 커스텀 하늘을 따라가고, 태양 없는 월드에서도 동작한다. *비추는* 모든 것 — 그레이드, 블록 광, 스플 — 이 이것을 원한다.
- **`dayBySun()`**은 "하늘에서 태양은 어디에 있는가"에 답한다 — 반사는 프래그먼트 자체의 빛이 아니라 *거울이 보는 장면*을 묘사하므로, 모든 프래그먼트에서 같은 값이다. 절반 그늘에 놓인 연못이 서로 다른 하늘 둘을 비춰서는 안 된다. 그 하늘도 글린트도 거품 색도 단 하나의 태양을 따른다.
- 둘이 만나는 곳은 **가시성**뿐이다: 프래그먼트의 `skyLight`는 효과가 보일지의 게이트로 남는다 (비친 하늘에 `mix(0.2, 1.0, skyLight)`, 광택에 `open`) — 거울은 그늘에서 어두워지지만, 결코 *장면을 바꾸지*는 않는다.

**튜닝.** 하늘 상수 3개는 게임의 것이 아니라 레퍼런스 팩의 것이다 — 당신의 하늘 레시피 ([하늘·태양·달 레시피](sky.md)) 에 맞추거나 일부러 어긋나게 놓을 것 (따뜻한 하늘 아래의 차가운 물은 「깊다」로 읽힌다). `pow(direction.y, 0.6)` 은 지평선 띠를 넓힌다; 0.45–0.8.

## W7. 태양과 달 글린트

**효과.** 태양 (밤에는 달) 이 잔물결 친 표면에 반사되는 밝은 줄: 기울어진 노멀 위의 **날카로운 로브**와 그 주위의 **부드러운 로브** — 여기에 낮밤 인계, 틴팅, 그리고 태양이 높아져도 글린트가 색을 유지하게 하는 높이 상한이 붙는다.

**수학적 원리.** *잔물결* 노멀에 대한 하프 벡터 스페큘러: `facing = dot(rippled, normalize(toEye + toLight))`, 이어 `pow(facing, 400)·8` (샤프) + `pow(facing, 48)·0.2` (소프트). 달은 태양의 정확히 반대편에 있다 (`-sun` — 엔진이 거기에 놓는다), 그리고 달의 글린트는 자기 색을 가진 일부 (`MOON_GLINT`) 다. 레퍼런스는 *틴트* 평가 높이를 `GLINT_SUN_HEIGHT` 로 잘라 낮은 태양은 황금색이 되면서도 정오에 줄 전체가 주황으로 물들지 않게 한다; 1 을 넘는 글린트 광은 황금으로 그레이딩되지 않고 흰색으로 블렌드된다.

```wgsl
const packSkyZenith = vec3f(0.24, 0.47, 0.88);
const packSunTint = vec3f(1.0, 0.88, 0.68);    // sun high
const packSunsetTint = vec3f(1.0, 0.5, 0.22);  // sun at the horizon

fn pack_hasSun(sun: vec3f) -> bool {
    return dot(sun, sun) > 0.25;
}
fn pack_golden(height: f32) -> f32 {
    let rising = smoothstep(-0.14, 0.02, height);
    return rising * (1.0 - smoothstep(0.04, 0.45, height)) * 1.2;
}
fn pack_sunColour(height: f32) -> vec3f {
    return mix(packSunTint, packSunsetTint, pack_golden(height));
}
// 1 in full daylight, 0 at night; worlds without a sun count as day.
fn pack_dayBySun(sun: vec3f) -> f32 {
    if (!pack_hasSun(sun)) {
        return 1.0;
    }
    return smoothstep(-0.08, 0.18, sun.y);
}

const packSunGlint = 0.5;             // sharp+soft lobe strength
const packGlintSunHeight = 0.16;      // sun tint caps here
const packMoonGlint = 0.5;            // moon glint share of the sun's
const packMoonGlintColour = vec3f(0.65, 0.78, 1.0);

// The glint from a light the view mirrors towards: sharp on the rippled
// surface, a soft one around it.
fn pack_glintsTowards(mirrored: vec3f, toLight: vec3f) -> f32 {
    let along = max(dot(mirrored, toLight), 0.0);
    let sharp = pow(along, 400.0) * 8.0 * packSunGlint;
    return sharp + pow(along, 48.0) * 0.2 * packSunGlint;
}

fn bloxdLiquidLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(s, l);
    let n = normalize(l.normal);
    let top = n.y >= 0.5;
    if (!top || !bloxdLit()) {
        return out;
    }
    // A placeholder ripple normal (swap in W4's in the full system).
    let rippled = n;
    let toEye = normalize(bloxdEyePosition() - l.position);
    let mirrored = reflect(-toEye, rippled);
    let sun = bloxdSunDirection();
    if (!pack_hasSun(sun)) {
        return out;
    }
    let day = pack_dayBySun(sun);
    let reaching = l.skyLight;   // and sunlit, with real shadows (W12)
    let moonward = dot(mirrored, sun) < 0.0;
    let toLight = select(sun, -sun, moonward);
    let glint = pack_glintsTowards(mirrored, toLight);
    let sunTint = pack_sunColour(min(sun.y, packGlintSunHeight));
    let byDay = sunTint * (glint * day * reaching);
    let byNight = packMoonGlintColour
        * (glint * packMoonGlint * (1.0 - day) * reaching);
    out.colour = out.colour + select(byDay, byNight, moonward);
    // Light well past 1 turns white, not graded gold.
    let brightest = max(out.colour.r, max(out.colour.g, out.colour.b));
    out.colour = mix(out.colour, vec3f(brightest),
        clamp(brightest - 1.0, 0.0, 1.0));
    return out;
}
```

**튜닝.** 지수 400 ≈ 살짝 기울어진 물 위의 몇 도짜리 태양; 파도 기울기가 강하면 (240–300 으로) 낮출 것, 아니면 줄이 산산조각 난다. `·8` 샤프 게인이 이것을 빛나는 것이 아니라 *반짝이는* 것으로 만든다 — 소프트 로브 `0.2` 와 짝지을 것. `packMoonGlint` 0.3–0.8.

**증상과 해결.** 글린트가 동굴/밤에도 전력으로 살아 있다: `reaching` (하늘광 × 그림자) 을 건너뛴 것이다. 정오에 연못 전체가 빛난다: `pow(along, 48)` 로브가 너무 넓다 — 게인을 0.1 로 낮출 것. 정오에 황금 줄: `sun.y` 를 자르지 않고 `pack_sunColour` 에 넣은 것이다.

## W8. 스파클과 고정 텍셀 글린트

**효과.** 낮게 걸린 태양이 물에 만드는 반짝임 길: **고정된 비율의 텍셀**만 켜지고 (월드 안정 해시로 골라 카메라가 움직여도 기어다니지 않는다) 태양 길의 나머지는 물로 남는다 — 여기에 표류하는 노이즈 봉우리가 만드는 근거리 글리터가 더해진다.

**수학적 원리.** 세 개의 생각이 쌓인다. (1) **텍셀 항등성**: 면의 텍셀 격자는 블록당 텍셀 8개 (`BLOCK_TEXELS`) 다; `floor(position·8 − normal·0.5)` 은 면 *바로 안쪽*의 텍셀이다 — `−normal·0.5` 가 두 텍셀 해시 사이의 경계 뒤집기를 막는다 — 그리고 `renderOffset·8` 을 더하면 월드 안정이 된다. (2) **3D 해시** (PCG3D, [수학 도구 상자](math.md) 참조) 가 텍셀 좌표를 무작위값으로 바꾼다; `step(1 − share, random)` 이 희소한 당첨자를 고른다. (3) **잔물결 노멀 위의 하프 벡터**가 당첨 텍셀이 빛을 향하는지를 정한다; **텍셀 중심**에서 평가하면 텍셀 전체가 하나로 켜지거나 꺼지고, 그것이 픽셀 단위 반짝임이 아니라 「글린트 치는 텍셀」로 읽히는 차이다.

텍셀 중심 자체는 스냅된 위치를 면의 평면에 다시 투영한 것이다: `centre − normal·dot(centre − position, normal)`.

```wgsl
fn pack_hash2(cell: vec2f) -> f32 {
    var p3 = fract(cell.xyx * 0.1031);
    p3 = p3 + dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
}
fn pack_valueNoise(position: vec2f) -> f32 {
    let i = floor(position);
    let f = fract(position);
    let w = f * f * (3.0 - 2.0 * f);
    let a = pack_hash2(i);
    let b = pack_hash2(i + vec2f(1.0, 0.0));
    let c = pack_hash2(i + vec2f(0.0, 1.0));
    let d = pack_hash2(i + vec2f(1.0, 1.0));
    return mix(mix(a, b, w.x), mix(c, d, w.x), w.y);
}
// PCG3D (Jarzynski & Olano, "Hash Functions for GPU Rendering"):
// three random values per whole-number cell.
fn pack_hashCell(cell: vec3i) -> vec3f {
    var v = bitcast<vec3u>(cell) * 1664525 + 1013904223;
    v.x += v.y * v.z;
    v.y += v.z * v.x;
    v.z += v.x * v.y;
    v ^= v >> vec3u(16);
    v.x += v.y * v.z;
    v.y += v.z * v.x;
    v.z += v.x * v.y;
    return vec3f(v >> vec3u(8)) / 16777216.0;
}
fn pack_hasSun(sun: vec3f) -> bool { return dot(sun, sun) > 0.25; }

const packTexelGlints = 0.24;       // lit-texel brightness
const packTexelGlintShare = 0.3;    // share of texels that can light up
const packTexelGlintFocus = 450.0;  // lower is wider
const packGlintSunHeight = 0.16;

// Glitter: two drifting noise layers whose rare highest peaks light up,
// twinkling in place. Close-range garnish for the glint.
fn pack_sparkle(world: vec2f, time: f32) -> f32 {
    let x = world.x;
    let z = world.y;
    let turned = vec2f(x * 0.8 - z * 0.6, x * 0.6 + z * 0.8);
    let a = pack_valueNoise(turned * 3.75 + vec2f(time * 1.6, -time * 1.0));
    let b = pack_valueNoise(world * 6.875 + vec2f(-time * 1.2, time * 1.8) + 31.0);
    return smoothstep(0.70, 0.88, a * 0.55 + b * 0.45);
}

// x = the glint (sparse texels), y = a wide sheen that ignores the ripples.
fn pack_texelGlint(rippled: vec3f, normal: vec3f, toEye: vec3f, texel: vec3i)
    -> vec2f {
    let sun = bloxdSunDirection();
    if (!pack_hasSun(sun)) {
        return vec2f(0.0);
    }
    let moon = sun.y < 0.0;
    let halfway = toEye + select(sun, -sun, moon);
    let invLength = 1.0 / max(length(halfway), 1e-4);
    let facing = saturate(dot(rippled, halfway) * invLength);
    let random = pack_hashCell(texel + vec3i(5, 0, 37)).x;
    let sparse = step(1.0 - packTexelGlintShare, random);
    let sunUp = smoothstep(0.0, 0.25, min(sun.y, packGlintSunHeight));
    let up = select(sunUp, smoothstep(0.0, 0.25, -sun.y) * 0.5, moon);
    let glint = pow(facing, packTexelGlintFocus) * sparse;
    let sheen = pow(saturate(dot(normal, halfway) * invLength), 28.0);
    return vec2f(glint, sheen) * up;
}

const packBlockTexels = 8.0;   // texels along a block's texture

fn bloxdLiquidLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(s, l);
    let n = normalize(l.normal);
    if (n.y < 0.5 || !bloxdLit()) {
        return out;
    }
    // The texel just inside the face, in world texel coordinates.
    let inside = floor(l.position * packBlockTexels - n * 0.5);
    let texel = vec3i(inside) + bloxdRenderOffset() * i32(packBlockTexels);
    // (Swap in W4's rippled normal in the full system.)
    let toEye = normalize(bloxdEyePosition() - l.position);
    let g = pack_texelGlint(n, n, toEye, texel);
    let open = smoothstep(0.45, 0.98, l.skyLight);
    out.colour += vec3f(1.0, 0.92, 1.0) * (g.x * packTexelGlints) * open;
    return out;
}
```

**튜닝.** `packTexelGlintShare` 0.15–0.5: 0.15 아래에서는 길이 어두워지고 0.5 위에서는 얼룩이 된다. `packTexelGlintFocus` 300–700 은 파도 기울기와 반비례한다. 두 번째 스파클 노이즈의 `+31.0` 오프셋은 두 레이어의 해시를 분리하고; 회전 (`turned`) 은 정렬을 막는다.

**증상과 해결.** 카메라가 움직일 때 글린트가 기어가거나 뒤바뀐다: `bloxdRenderOffset()·8` 을 더하지 않고 *렌더* 텍셀 좌표를 해시한 것이다. 글린트가 한 텍셀 안에서 픽셀마다 반짝인다: 텍셀 중심 대신 프래그먼트 위치에서 `facing` 을 평가한 것이다. 정오에 사방에서 스파클: `smoothstep(0.70, 0.88, …)` 임계값이 일을 하고 있다는 뜻이다 — 올릴 것.

## W9. 마루 글로우, 물보라, 드리프트 거품

**효과.** 「여기 물 자체가 하얗다」의 세 층: 물결 마루를 *통과하는* 햇빛 (청록 글로우), 거칠게 솟은 마루의 물보라, 그리고 창백한 드리프트 거품 얼룩 — 전부 W3 레이어로 구동되므로 정확히 파도가 있는 자리에 놓인다.

**수학적 원리.** 각각은 레이어 값의 가중 블렌드 위에 `smoothstep` 하나다. 마루 글로우는 너울 높이만으로 키가 들어간다. 물보라는 swell + chop + rough (`0.62 / 0.48 / 0.22`) 를 섞는다 — 마루 높이에는 *여러 레이어의 에너지*가 필요하고, 그래서 물보라는 패치로 온다 — 여기에 더 밝고 짧게 사는 스플래시 항이 붙는다. 드리프트 거품은 drift + chop + |swell| 을 섞고 바람 세기로 축척된다; 전부 하늘광으로 게이트되어 실내나 밤에 조절 없이 살아 남는 것이 없다 (낮 밝기는 `mix(0.4, 1.05, day)` 로 섞는다).

```wgsl
const packWhitecapStrength = 0.08;
const packCrestGlowStrength = 0.5;
const packDriftFoamStrength = 0.32;
const packWindStrength = 0.66;

// layers: the W3 struct. swell = layers.waves.x, chop = layers.chop.x, rough =
// layers.rough, drift = layers.drift.x. Returns foam to mix over the colour.
fn pack_foamLayers(layers: vec4f, day: f32, skyLight: f32) -> vec3f {
    let swell = layers.x;
    let chop = layers.y;
    let rough = layers.z;
    let drift = layers.w;

    // Sunlight shining through the tops of the waves.
    let crest = smoothstep(0.15, 0.95, swell);
    var shaded = vec3f(0.04, 0.30, 0.32)
        * (crest * packCrestGlowStrength * 0.35 * day * skyLight);

    // Whitecaps on tall crests, gathered where ripples are roughest,
    // and bright splashes.
    let gusts = 0.55 + 0.55 * rough;
    let caps = smoothstep(0.72, 0.96,
        swell * 0.62 + chop * 0.48 + rough * 0.22);
    let splash = smoothstep(0.88, 0.99, swell * 0.5 + chop * 0.7) * gusts;
    let foam = vec3f(0.60, 0.95, 1.0) * mix(0.40, 1.05, day);
    shaded = mix(shaded, foam, caps * packWhitecapStrength * skyLight);
    shaded = shaded + foam * (splash * 0.45 * packWhitecapStrength * skyLight);

    // Drift foam: pale blotches from the drift layer, with the chop's grain.
    let gathered = drift * 0.5 + chop * 0.35 + abs(swell) * 0.4;
    let driftFoam = smoothstep(0.55, 0.9, gathered) * packWindStrength;
    let pale = vec3f(0.62, 0.80, 1.0) * mix(0.5, 1.05, day);
    return mix(shaded, pale,
        driftFoam * packDriftFoamStrength * skyLight * 0.7);
}

fn bloxdLiquidLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(s, l);
    if (normalize(l.normal).y >= 0.5 && bloxdLit()) {
        // Stand-in layer values; feed W3's pack_layers here.
        let layers = vec4f(0.0);
        let sun = bloxdSunDirection();
        let day = select(1.0, smoothstep(-0.08, 0.18, sun.y),
            dot(sun, sun) > 0.25);
        out.colour += pack_foamLayers(layers, day, l.skyLight);
    }
    return out;
}
```

**튜닝.** `packWhitecapStrength` 0.08 은 일부러 절제된 값이다 — 0.2 는 폭풍으로 읽힌다; 올린 `packWindStrength` 와 짝지을 것. 마루 글로우의 `vec3f(0.04, 0.30, 0.32)` 는 물 덩어리를 통과하는 빛을 흉내 내기 *때문에* 청록이다; 흰 틴트는 거품으로 읽힌다.

**증상과 해결.** 호수 전체가 균일하게 거품이다: 물보라 임계값이 레이어 블렌드의 범위 밑으로 떨어진 것이다 — `smoothstep(0.72, 0.96, …)` 을 `swell·0.62 + chop·0.48 + rough·0.22` 가 실제로 도달하는 곳에 다시 맞출 것 (한 번 색에 찍어서 확인할 것). 실내에 거품: `skyLight` 게이트가 빠졌다.

## W10. 깊이: 흡수, 불투명도, strict 바닥

**효과.** 실제 바닥 위에서 어두워지고 불투명해지는 물: 얕은 여울은 녹청을 유지하고 깊은 중심은 파랑으로 간다 — 액체 한정 깊이 읽기를 사용한다. `BLOXD_SCENE_DEPTH` 가 없는 곳 (terrain 계열 베리언트에는 절대 없다) 에서는 상수 가정 깊이가 같은 코드 경로를 유지한다.

**수학적 원리.** Beer–Lambert 흡수 `1 − exp(−thickness·k)`: 「깊은」 틴트의 비율은 눈이 통과해 보는 물의 양과 함께 커진다. 두께는 `bloxdOpaqueBehind()` 에서 나온다: 윗면에서는 바닥까지의 낙차 (`position.y − behind.position.y`); 옆면에서는 시선 광선을 따른 남은 거리 (`behind.distance − distance(eye, position)`); 빗나감 (`behind.hit == false`, 뒤가 하늘) 은 큰 상수로 후퇴한다. 게임 자신의 모서리 음영 (물에 대한 버텍스 AO) 은 기본 물색을 나눠 걷어내고 살린다: `surface.colour / DEFAULT_WATER` 는 당신의 틴트에 곱할 순수 음영 항을 남긴다. 불투명도는 깊이와 함께 (두 알파 사이에서) — 그리고 일부러 *프레넬이 아니라* — 스치는 각도로 균일하게 커지고, strict 게임에서는 엔진 자신의 알파보다 투명한 물이 절대 나오지 않는다.

```wgsl
const packDefaultWater = vec3f(0.5, 0.5, 0.8); // the game's water colour
const packShallowTint = vec3f(0.2, 0.7, 0.72);
const packDeepTint = vec3f(0.07, 0.2, 0.58);
const packDeepening = 0.2;       // per block: 18% deep at 1 block
const packShallowAlpha = 0.45;   // opacity head-on, shallow
const packDeepAlpha = 0.82;      // and deep
const packAlphaFade = 0.6;       // one to the other per block
const packGrazingAlpha = 0.5;    // grazing: this far towards opaque

fn bloxdLiquidSurface(s: BloxdSurfaceIn) -> BloxdSurface {
    var out = bloxdDefaultSurface(s);
    if (s.flags.emissive) {
        return out;   // lava and other glowing liquids: leave them alone
    }
    let normal = normalize(s.normal);
    let top = normal.y >= 0.5;
    let eye = bloxdEyePosition();

    // How much water the eye looks through.
    #ifdef BLOXD_SCENE_DEPTH
    let behind = bloxdOpaqueBehind();
    let through = behind.distance - length(eye - s.position);
    let depth = select(through, s.position.y - behind.position.y, top);
    let thickness = select(64.0, max(depth, 0.0), behind.hit);
    #else
    const packAssumedDepth = 3.0;   // blocks, everywhere
    let thickness = packAssumedDepth;
    #endif

    // Deeper water is bluer; keep the game's corner shading.
    let deep = 1.0 - exp(-thickness * packDeepening);
    let corner = s.colour / packDefaultWater;
    out.colour = mix(packShallowTint, packDeepTint, deep) * corner;

    // More opaque when deeper, and evenly towards grazing (not by fresnel).
    #ifdef BLOXD_ALPHA
    let toEye = normalize(eye - s.position);
    let grazing = 1.0 - saturate(abs(dot(normal, toEye)));
    var alpha = mix(packShallowAlpha, packDeepAlpha,
        1.0 - exp(-thickness * packAlphaFade));
    alpha = mix(alpha, 1.0, grazing * packGrazingAlpha);
    #ifdef BLOXD_STRICT
    // Strict games: never easier to see through than the game's water.
    alpha = max(alpha, s.alpha);
    #endif
    out.alpha = clamp(alpha, 0.0, 1.0);
    #endif
    return out;
}
```

**레퍼런스의 순서로 보는 불투명도 스택 전체.** 위 목록은 수심 코어만 보여준다. 배포되는 `bloxdLiquidSurface` 는 다섯 항을 — 기능마다 하나씩 — 한 곳에서 쌓는다: 수심 바디 (`SHALLOW_ALPHA`→`DEEP_ALPHA`, 두께에 따라) → 균일한 그레이징 믹스 → `SPARKLES` 가 켜지면 고정 텍셀이 불투명도를 **더한다** (`+ glint.x · TEXEL_GLINT · TEXEL_GLINT_ALPHA` — 빛나는 텍셀은 밑에 붙은 데칼이 아니라 표면 *위에* 얹힌 빛으로 읽힌다. W8) → `BLOXD_SCENE_DEPTH` 가 켜지면 물가 거품이 **max** 를 건다 (`max(alpha, foam · FOAM_OPACITY)` — 거품은 결코 투명하지 않다. W11) → 그다음에야 strict 바닥과 클램프. 더한 다음에 max, 중첩 mix 는 없다 — 각 기능은 정확히 하나의 항만 기여하고, 나머지를 건드리지 않은 채 꺼질 수 있다.

**제약.** `bloxdOpaqueBehind()` 는 surface/light 훅에서만, 그리고 `BLOXD_SCENE_DEPTH` 가 정의된 곳에서만 호출할 수 있다 — 언제나 liquid 베리언트, terrain 은 절대 아니다. 다른 깊이 버퍼는 없다: 이것으로 지형 위 지형 소프트 그림자도, 피사계 심도도 안 된다.

**튜닝.** `packDeepening` 0.15–0.35 (0.2 ≈ 5 블록에서 63% 깊음). 알파 두 개는 게임 자신의 것을 양쪽에서 끼고 있어야 한다, 아니면 strict 바닥이 둘 중 하나를 거짓으로 만든다; 게임 안에서 `s.alpha` 를 확인할 것. `packGrazingAlpha` 가 존재하는 이유는 프레넬 구동 불투명도가 먼 물을 거울로 만들기 때문이다 — 균일한 스치기 항이 더 물답게 읽힌다.

**증상과 해결.** 바닥 위의 물이 검다: 윗면에 수직 낙차가 필요한 자리에 `through` (거리) 를 쓴 것이다 — `select` 를 유지할 것. 거품 없는 해안은 멀쩡한데 돌출부 *아래*의 해안이 깊게 번쩍인다: 그곳의 `behind.position` 은 돌출부의 밑면이다; W11 의 깊이 페이드가 처리한다.

## W11. 해안 거품

**효과.** 물가에 달라붙는 거품 띠 — *해안의 모양*을 따라가고, 밀려들었다 빠져나가고, 텍셀마다 고유한 결 (grain) 과 고유한 거품 주기를 가진다 — `bloxdOpaqueBehind()` 외에는 해안에 관한 어떤 정보도 없이.

**수학적 원리.** 물 텍셀을 지나는 시선 광선은 그 뒤의 불투명 면에 닿는다: 블록 **옆면** (정수 x 또는 z), 둑 **윗면** (정수 y, 물 바로 아래), 또는 바닥. 어느 것인지 분류하면 (정수 오프셋 `abs(behind − round(behind)) < 0.05`, 동점은 뒷면 노멀로 판정) 해안 평면이 어디인지 알 수 있다; 그 평면까지의 텍셀 거리를 **시선 광선을 따라 원근 축약**한 것 (`gap = reach · max(along/across, 1)`) 이 눈이 실제로 보는 해안 거리다. 그 간격 위의 `smoothstep` 띠가 거품이다; 광선이 둑 *아래*로 닿아야 하는 곳에서는 사라지고 (`deepest` 항), 해안을 따라 위상이 진행되는 사인으로 출렁이며, 텍셀마다 고정 해시 (`grain`) 와 느린 거품 사인으로 도달 거리를 흔든다. 파도 높이가 가장자리를 밀어 거품이 너울과 함께 숨쉬게 한다.

```wgsl
// (pack_hashCell as in W8; pack_valueNoiseSlope's family not needed here)
fn pack_hashCell(cell: vec3i) -> vec3f {
    var v = bitcast<vec3u>(cell) * 1664525 + 1013904223;
    v.x += v.y * v.z;
    v.y += v.z * v.x;
    v.z += v.x * v.y;
    v ^= v >> vec3u(16);
    v.x += v.y * v.z;
    v.y += v.z * v.x;
    v.z += v.x * v.y;
    return vec3f(v >> vec3u(8)) / 16777216.0;
}
// 0-1 through a cycle that runs a whole number of times an hour, so the
// timer's hourly wrap never jumps (bloxdSeconds() wraps at 3600 s).
fn pack_hourCycle(cyclesPerHour: f32, offset: f32) -> f32 {
    let hour = (bloxdSeconds() % 3600.0) / 3600.0;
    return fract(hour * floor(cyclesPerHour) + offset);
}

const packBlockTexels = 8.0;
const packFoamWidth = 0.7;        // blocks out from the shore
const packFoamSolid = 0.45;       // solid this share, then fading
const packFoamGrain = 0.3;        // each texel's reach varies by
const packFoamBubble = 0.08;      // and swings by, each 7.5-15 s
const packFoamLap = 0.15;         // share of width it laps by
const packFoamLapSeconds = 7.0;   // every this many seconds
const packShoreDepth = 0.8;       // bank depth where foam is gone

// Foam on a top texel, by how far its centre is from the shore its eye ray
// meets under water. Models never sit on whole blocks, so get none.
fn pack_shoreFoam(centre: vec3f, behind: vec3f, behindNormal: vec3f,
    waveHeight: f32, texel: vec3i) -> f32 {
    let view = normalize(centre - bloxdEyePosition());
    if (view.y >= 0.0) {
        return 0.0;
    }

    // What's behind is a side at a whole x or z, or the bank's top at a
    // whole y; its facing, unreliable at edges, only breaks ties.
    let below = centre.y - behind.y;
    let off = abs(behind - round(behind));
    let facing = abs(behindNormal);
    let sideX = off.x < 0.05;
    let sideZ = off.z < 0.05;
    let level = off.y < 0.05;
    let bank = level && below < 0.3;
    let side = (sideX || sideZ) && (!level || max(facing.x, facing.z) > 0.9);
    if (!bank && !side) {
        return 0.0;
    }

    // The side's plane; for the bank's top, its edge's: the nearer of the
    // whole x and z.
    let alongX = select(sideX && (!sideZ || facing.x >= facing.z),
        off.x <= off.z, bank);
    let reach = select(abs(centre.z - round(behind.z)),
        abs(centre.x - round(behind.x)), alongX);
    let across = max(select(abs(view.z), abs(view.x), alongX), 1e-4);
    let along = select(abs(view.x), abs(view.z), alongX);
    let gap = reach * max(along / across, 1.0);

    // Fades by how deep the ray from the texel's far side meets the side,
    // gone by packShoreDepth, so no ray reaches under the bank to the floor.
    let deepest = (reach + 0.5 / packBlockTexels) * -view.y / across;
    let shown = saturate(1.0 - deepest / packShoreDepth);

    // The band laps in and out, a little later further along the shore, and
    // each texel's reach has a fixed grain and bubbles on their own cycles.
    let random = pack_hashCell(texel + vec3i(0, 77, 0));
    let world = (vec3f(texel) + 0.5) / packBlockTexels;
    let lapCycle = pack_hourCycle(3600.0 / packFoamLapSeconds, 0.0);
    let lap = 1.0
        + packFoamLap * sin(bloxdTau * lapCycle + (world.x + world.z) * 0.6);
    let band = packFoamWidth * lap;
    let bubbleCycle = pack_hourCycle(240.0 + random.y * 240.0, random.z);
    let bubble = sin(bloxdTau * bubbleCycle);
    let edge = gap + (random.x - 0.5) * packFoamGrain + bubble * packFoamBubble
        - waveHeight * 0.05;
    return (1.0 - smoothstep(band * packFoamSolid, band, edge)) * shown;
}

// Wiring it in (surface hook; the light hook mixes FOAM_COLOUR by water.foam).
const packFoamOpacity = 0.9;
const packFoamColour = vec3f(0.93, 0.97, 1.0);
var<private> packFoam: f32 = 0.0;

fn bloxdLiquidSurface(s: BloxdSurfaceIn) -> BloxdSurface {
    var out = bloxdDefaultSurface(s);
    #ifdef BLOXD_SCENE_DEPTH
    if (!s.flags.emissive && normalize(s.normal).y >= 0.5) {
        let behind = bloxdOpaqueBehind();
        if (behind.hit) {
            // The facing of what's behind, from its slope across the screen.
            // Sign-independent: only abs() is ever used (see the note below).
            let across = cross(dpdx(behind.position), dpdy(behind.position));
            let behindNormal = across / max(length(across), 1e-12);
            let normal = normalize(s.normal);
            let centre = s.position;   // (the texel centre: see W8)
            let inside = floor(s.position * packBlockTexels - normal * 0.5);
            let texel = vec3i(inside)
                + bloxdRenderOffset() * i32(packBlockTexels);
            packFoam = pack_shoreFoam(centre, behind.position, behindNormal,
                0.0, texel);
            #ifdef BLOXD_ALPHA
            out.alpha = clamp(max(out.alpha,
                packFoam * packFoamOpacity), 0.0, 1.0);
            #endif
        }
    }
    #endif
    return out;
}
```

**도함수 노멀 주의사항.** `cross(dpdx(p), dpdy(p))` 는 뒷면의 노멀을 재구성한다 — 그러나 엔진의 분석기는 **`dpdy` 를 뒤집는다** (화면 y 는 아래를 향한다), 그래서 외적이 면 바깥이 아니라 면 안쪽을 가리킬 수 있다. 레퍼런스 팩은 그 *절댓값*만 사용한다 (분류의 동점 판정). 부호 있는 방향이 필요하면 위가 위임이 알려진 지오메트리에서 `select(n, -n, dot(n, vec3f(0.0, 1.0, 0.0)) < 0.0)` 로 뒤집을 것 — 아니면 안 해도 된다: `abs()` 만으로 레퍼런스는 충분했다. 또한 emissive 분기 포함 **어떤 조기 `return` 보다도 먼저** 계산할 것: 도함수는 이웃 픽셀의 값을 읽으므로, `behind` 를 계산하기 전에 조기 반환하는 헬퍼 호출이 있으면 쿼드가 공유하는 도함수가 쓰레기가 된다.

**왜 `hourCycle` 인가?** `bloxdSeconds()` 는 3600 에서 감긴다. 날것의 초에 연동된 출렁임 사인은 한 시간에 한 번 뛴다; `fract(hour · floor(cyclesPerHour))` 에 연동하면 한 시간에 *정확히* 정수 번의 주기를 돌아 감김이 보이지 않는다. (패턴과 대안: [수학 도구 상자](math.md).)

**튜닝.** `packFoamWidth` 0.4–1.5 블록; `packFoamSolid` 0.3–0.6 은 가장자리 모양을 정한다 (단단한 코어, 빠른 페이드). `packFoamGrain` 0.3 은 텍셀의 도달 거리가 ±0.15 블록 변한다는 뜻이다 — 자갈 해안에는 올릴 것. `packShoreDepth` 를 작게 (0.5) 하면 가파른 둑에서 거품을 걷어 낸다.

**증상과 해결.** 거품이 해안이 아니라 *카메라*를 따라간다: `centre` 에는 렌더 위치를, 해시에는 월드 텍셀을 쓴 것이다 — 좌표계를 섞으면 해안이 흔들린다; 일관되게 쓸 것 (지오메트리에는 렌더 위치, 해시에는 월드 텍셀이 실제로 동작하는 조합이다). 보트/플레이어 아래의 거품: 그들은 모델이다 — `behind` 는 그 뒤의 지형이므로 거품이 비쳐 보인다; 감수할 만하다. 섬을 두르는 거품의 폭이 균일하다: 그게 요점이다 — *띠*는 균일하고 결은 그렇지 않다; `packFoamGrain`/`packFoamBubble` 을 올릴 것.

## W12. surface → light 인계

**효과.** surface 훅의 분석 전부 — 레이어, 잔물결 노멀, 두께, 거품, 글린트 — 를, **같은 프래그먼트에서** 뒤이어 실행되는 light 훅에, 아무것도 다시 계산하지 않고 전달한다.

**수학적 원리.** 두 훅은 같은 프래그먼트 셰이더에 접목된다: surface 훅은 중간 (포그 믹스 직전), light 훅은 끝에 ([훅 호출의 내부](../internals/hook-invocation.md)). 따라서 surface 훅이 쓴 모듈 스코프 `var<private>` (WGSL 에서 0 으로 초기화) 를 light 훅이 같은 프래그먼트에서 읽을 수 있다. 구조체 안의 조건부 필드 (`#ifdef`) 가 strict 베리언트와 기능 꺼짐 베리언트의 컴파일을 지킨다.

```wgsl
// ---- helpers: hash + noise (W1), layers + normal (W3-W4) ----
fn pack_hash2(cell: vec2f) -> f32 {
    var p3 = fract(cell.xyx * 0.1031);
    p3 = p3 + dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
}
fn pack_valueNoiseSlope(position: vec2f) -> vec3f {
    let i = floor(position);
    let f = fract(position);
    let w = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
    let dw = 30.0 * f * f * (f * (f - 2.0) + 1.0);
    let a = pack_hash2(i);
    let b = pack_hash2(i + vec2f(1.0, 0.0));
    let c = pack_hash2(i + vec2f(0.0, 1.0));
    let d = pack_hash2(i + vec2f(1.0, 1.0));
    let k = a - b - c + d;
    let value = a + (b - a) * w.x + (c - a) * w.y + k * w.x * w.y;
    return vec3f(value, dw * vec2f(b - a + k * w.y, c - a + k * w.x));
}
// PCG3D, for the shore foam's per-texel random.
fn pack_hashCell(cell: vec3i) -> vec3f {
    var v = bitcast<vec3u>(cell) * 1664525 + 1013904223;
    v.x += v.y * v.z;
    v.y += v.z * v.x;
    v.z += v.x * v.y;
    v ^= v >> vec3u(16);
    v.x += v.y * v.z;
    v.y += v.z * v.x;
    v.z += v.x * v.y;
    return vec3f(v >> vec3u(8)) / 16777216.0;
}
fn pack_hourCycle(cyclesPerHour: f32, offset: f32) -> f32 {
    let hour = (bloxdSeconds() % 3600.0) / 3600.0;
    return fract(hour * floor(cyclesPerHour) + offset);
}

const packWindAngle = 45.0;
const packFlowSpeed = 1.5;
const packWaveSpeed = 0.65;
const packChopFlow = 0.5;
const packWaveTilt = 0.06;
const packDriftTilt = 0.09;
const packChopTilt = 0.018;
const packFoamWidth = 0.7;
const packFoamSolid = 0.45;
const packFoamGrain = 0.3;
const packFoamBubble = 0.08;
const packFoamLap = 0.15;
const packFoamLapSeconds = 7.0;
const packShoreDepth = 0.8;

struct PackWaterLayers {
    waves: vec3f,
    rough: f32,
    drift: vec3f,
    chop: vec3f,
}
fn pack_layers(world: vec2f, time: f32) -> PackWaterLayers {
    let wind = vec2f(cos(radians(packWindAngle)), sin(radians(packWindAngle)));
    let rough = pack_valueNoiseSlope(world * 0.07
        + vec2f(time * 0.03, -time * 0.02));
    let drift = pack_valueNoiseSlope(world * 0.55
        + vec2f(time * 0.15, -time * 0.11));
    let carried = world + wind * (packFlowSpeed * packChopFlow * time);
    let chop = pack_valueNoiseSlope(carried * 2.4
        + vec2f(time * 0.7, time * 0.45));
    let t = time * packWaveSpeed;
    let swirl = pack_valueNoiseSlope(world * 0.28 + vec2f(t * 0.035, t * 0.03)).yz;
    let warped = world + vec2f(-swirl.y, swirl.x) * 0.84 + wind * (t * 0.035);
    let flowing = warped + wind * (packFlowSpeed * time);
    let phase = dot(flowing, wind) * 1.4 + t * 1.35;
    let waves = vec3f(sin(phase) * 0.38, wind * (cos(phase) * 0.38 * 1.4));
    return PackWaterLayers(waves, rough.x,
        vec3f(drift.x, drift.yz * 0.55), vec3f(chop.x, chop.yz * 2.4));
}
fn pack_rippleNormal(normal: vec3f, layers: PackWaterLayers) -> vec3f {
    if (normal.y < 0.5) {
        return normal;
    }
    let gusts = 0.65 + 0.7 * layers.rough;
    let tilt = (layers.waves.yz * packWaveTilt + layers.chop.yz * packChopTilt)
        * gusts + layers.drift.yz * packDriftTilt;
    return normalize(vec3f(tilt.x, 1.0, tilt.y));
}
// Shore foam (W11, abridged: full version above).
fn pack_shoreFoam(centre: vec3f, behind: vec3f, behindNormal: vec3f,
    waveHeight: f32, texel: vec3i) -> f32 {
    let view = normalize(centre - bloxdEyePosition());
    if (view.y >= 0.0) {
        return 0.0;
    }
    let off = abs(behind - round(behind));
    let facing = abs(behindNormal);
    let sideX = off.x < 0.05;
    let sideZ = off.z < 0.05;
    let level = off.y < 0.05;
    let bank = level && (centre.y - behind.y) < 0.3;
    let side = (sideX || sideZ) && (!level || max(facing.x, facing.z) > 0.9);
    if (!bank && !side) {
        return 0.0;
    }
    let alongX = select(sideX && (!sideZ || facing.x >= facing.z),
        off.x <= off.z, bank);
    let reach = select(abs(centre.z - round(behind.z)),
        abs(centre.x - round(behind.x)), alongX);
    let across = max(select(abs(view.z), abs(view.x), alongX), 1e-4);
    let along = select(abs(view.x), abs(view.z), alongX);
    let gap = reach * max(along / across, 1.0);
    let deepest = (reach + 0.5 / 8.0) * -view.y / across;
    let shown = saturate(1.0 - deepest / packShoreDepth);
    let random = pack_hashCell(texel + vec3i(0, 77, 0));
    let lapCycle = pack_hourCycle(3600.0 / packFoamLapSeconds, 0.0);
    let band = packFoamWidth
        * (1.0 + packFoamLap * sin(bloxdTau * lapCycle));
    let bubbleCycle = pack_hourCycle(240.0 + random.y * 240.0, random.z);
    let edge = gap + (random.x - 0.5) * packFoamGrain
        + sin(bloxdTau * bubbleCycle) * packFoamBubble - waveHeight * 0.05;
    return (1.0 - smoothstep(band * packFoamSolid, band, edge)) * shown;
}

const packReflectivity = 0.6;

// What the surface hook leaves the light hook.
struct PackWaterSurface {
    layers: PackWaterLayers,
    centre: vec3f,    // of the fragment's texel
    toEye: vec3f,     // from there
    rippled: vec3f,   // the normal, tilted by the layers
    thickness: f32,   // of the water the eye looks through
    foam: f32,        // with BLOXD_SCENE_DEPTH, else 0
    sheen: f32,
}
var<private> packWater: PackWaterSurface;

const packBlockTexels = 8.0;

// The centre of the texel a point on a face is in, on the face's plane.
fn pack_texelCentre(position: vec3f, normal: vec3f) -> vec3f {
    let texel = floor(position * packBlockTexels - normal * 0.5);
    let centre = (texel + 0.5) / packBlockTexels;
    return centre - normal * dot(centre - position, normal);
}

fn bloxdLiquidSurface(s: BloxdSurfaceIn) -> BloxdSurface {
    var out = bloxdDefaultSurface(s);
    #ifdef BLOXD_SCENE_DEPTH
    // Before any return, as derivatives read neighbouring pixels: helper
    // invocations must reach this line too (see the W11 caveat).
    let behind = bloxdOpaqueBehind();
    let across = cross(dpdx(behind.position), dpdy(behind.position));
    let behindNormal = across / max(length(across), 1e-12);
    #endif
    if (s.flags.emissive) {
        return out;
    }
    let normal = normalize(s.normal);
    let top = normal.y >= 0.5;
    let centre = pack_texelCentre(s.position, normal);
    let world = centre + vec3f(bloxdRenderOffset());

    var layers = PackWaterLayers(vec3f(0.0), 0.0, vec3f(0.0), vec3f(0.0));
    if (top) {
        layers = pack_layers(world.xz, bloxdSeconds() % 3600.0);
    }
    let eye = bloxdEyePosition();
    #ifdef BLOXD_SCENE_DEPTH
    let through = behind.distance - length(eye - s.position);
    let depth = select(through, s.position.y - behind.position.y, top);
    let thickness = select(64.0, max(depth, 0.0), behind.hit);
    var foam = 0.0;
    if (top && behind.hit) {
        let inside = floor(s.position * packBlockTexels - normal * 0.5);
        let texel = vec3i(inside)
            + bloxdRenderOffset() * i32(packBlockTexels);
        foam = pack_shoreFoam(centre, behind.position, behindNormal,
            layers.waves.x, texel);
    }
    #else
    let thickness = 3.0;
    let foam = 0.0;
    #endif
    let toEye = normalize(eye - centre);
    let rippled = pack_rippleNormal(normal, layers);
    packWater = PackWaterSurface(layers, centre, toEye, rippled,
        thickness, foam, 0.0);
    out.colour = s.colour;
    #ifdef BLOXD_ALPHA
    out.alpha = mix(0.45, 0.82, 1.0 - exp(-thickness * 0.6));
    #ifdef BLOXD_SCENE_DEPTH
    out.alpha = clamp(max(out.alpha, foam * 0.9), 0.0, 1.0);
    #endif
    #endif
    return out;
}

const packFoamColour = vec3f(0.93, 0.97, 1.0);

fn bloxdLiquidLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight {
    if (l.flags.emissive) {
        // Glowing liquids (lava) light themselves: plain solid lighting.
        return bloxdDefaultLight(s, l);
    }
    var out = bloxdDefaultLight(s, l);
    // Almost fully fogged: the game's colour will do.
    if (1.0 - l.fogAlpha < 0.02) {
        return out;
    }
    // Only on faces seen from outside the water.
    if (dot(normalize(l.normal), packWater.toEye) > 0.0) {
        let n = packWater.rippled;
        let mirrored = reflect(-packWater.toEye, n);
        out.colour = out.colour * 0.9 + mirrored * 0.1 * packReflectivity;
        #ifdef BLOXD_SCENE_DEPTH
        out.colour = mix(out.colour, packFoamColour, packWater.foam);
        #endif
    }
    return out;
}
```

**인계의 규칙.**
- light 훅은 *같은 프래그먼트에 한해* surface 훅 뒤에 실행된다 — 프래그먼트나 드로우를 넘어서는 가정하지 말 것.
- `var<private>` 는 0 으로 시작한다: 그 베리언트에 surface 훅이 없는 (또는 쓰기 전에 조기 반환하는) 팩도 무난한 0 을 읽는다.
- 구조체는 어떤 조기 반환보다 **먼저** 쓸 것, 아니면 이후 프래그먼트의 헬퍼 호출이 도함수를 오염시키고 (W11 의 주의사항) 당신의 light 훅은 낡은 0 을 읽는다.
- 조건부 필드: 추가 필드를 엔진 자신의 구조체가 하듯 정확히 `#ifdef` 로 감쌀 것 ([전처리기](../api/preprocessor.md)).

**증상과 해결.** 이전 프레임의 값이 깜빡인다: 모든 프래그먼트에서 실행되지 않는 분기 안에서 전역을 쓴 것이다 — 호출마다 완전한 기본값을 쓸 것. 물 안에서 보니 물이 희다: `dot(normal, toEye) > 0` 바깥쪽 검사가 당신의 노멀 관례에 대해 반대로 되어 있는 것이다.

## 튜닝 표 (레퍼런스값이지 표준이 아니다)

레퍼런스 팩의 물 상수들 — 모든 값은 그 팩의 *선택*이며, 작동 범위와 함께 실어 둔다. 맹목적으로 물려받지 말고 자기 하늘과 바람에 맞춰 다시 조정하라:

| 상수 | 레퍼런스 | 범위 | 제어 대상 |
|---|---|---|---|
| `WAVE_SPEED` / `FLOW_SPEED` | 0.65 / 1.5 | 0.3–1.2 / 0.5–3 | 애니메이션 속도 / 바람 아래 흐름 (블록/초) |
| `WAVE_TILT` / `DRIFT_TILT` / `CHOP_TILT` | 0.06 / 0.09 / 0.018 | 0.03–0.15 | 레이어별 노멀 기울기 |
| `WIND_ANGLE` / `WIND_STRENGTH` | 45° / 0.66 | 0–360° / 0–1 | 바람 방향 / 고리 + 거품 축척 |
| `RING_STRENGTH` | 0.35 | 0–1 | 고리 진폭 |
| `REFLECTIVITY` | 0.6 | 0.3–0.9 | 섞어 들이는 거울 하늘의 몫 |
| `SUN_GLINT` | 0.5 | 0.2–1.0 | 글린트 로브 |
| `TEXEL_GLINT_SHARE` / `TEXEL_GLINT_FOCUS` / `TEXEL_GLINT_ALPHA` | 0.3 / 450 / 0.6 | 0.15–0.5 / 300–700 / 0.3–0.8 | 희소한 글린트 텍셀 / 그 폭 / 더해지는 불투명도 |
| `SHALLOW_TINT` / `DEEP_TINT` / `DEEPENING` | W10 참조 | — | 흡수색과 그 속도 |
| `SHALLOW_ALPHA` / `DEEP_ALPHA` / `GRAZING_ALPHA` | 0.45 / 0.82 / 0.5 | — | 불투명도, 깊이와 스치는 각도 |
| `WHITECAP_STRENGTH` / `CREST_GLOW_STRENGTH` / `DRIFT_FOAM_STRENGTH` | 0.08 / 0.5 / 0.32 | 0–0.3 / 0–1 / 0–0.6 | W9 의 레이어들 |
| `FOAM_WIDTH` / `FOAM_SOLID` / `FOAM_GRAIN` / `FOAM_BUBBLE` / `FOAM_LAP` | W11 참조 | — | 해안 띠 |

## 퍼포먼스 메모

- 완전한 시스템의 비용은 **텍스처 읽기 0회**다: 프래그먼트당 노이즈 기울기당 해시 4개 × 기울기 ~6개 + 사인 6개. 측정 없이 하는 레퍼런스의 조언: 너울과 글린트 하나를 먼저 싣고, 레이어를 더할 때마다 다시 측정하라 ([퍼포먼스](../guides/performance.md)).
- 거리로 게이트하라: 레퍼런스의 스파클 항은 24→70 블록으로 페이드한다 (`near`); 고리와 텍셀 글린트에도 같은 처리를 할 것.
- light 훅의 `fogAlpha` 조기 탈출은 포그가 이미 이겨 버린 프래그먼트의 셰이딩을 전부 건너뛴다 — 거의 공짜인 지평선의 물.
- `#ifdef` 기능 스위치 (`SPARKLES`, `RINGS`, …) 는 *당신을 위한* 저작 스위치다: 그것이 바꾸는 것은 배포하는 팩이 무엇이냐이지 한 팩의 런타임 비용이 아니다 (스위치 위치 하나하나가 다르게 컴파일된 별개의 팩이다).

## 관련 문서

- [물을 자연스럽게 보이게 하기](../guides/water.md) — 이 페이지가 기반으로 삼는 프레넬/글린트 기초
- [액체 레시피](liquids.md) — 연못 전체에 걸리는 간단한 효과
- [수학 도구 상자](math.md) — 여기 쓴 해시, 노이즈, 주기
- [팩 아키텍처](../guides/architecture.md) — 맥락 속의 surface→light 인계
- [하늘·태양·달 레시피](sky.md) — 프라이빗 거울이 흉내 내는 하늘
