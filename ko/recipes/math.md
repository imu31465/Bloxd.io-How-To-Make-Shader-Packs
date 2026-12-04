# 수식 도구 상자

> 대상 API: 5 · 상태: Verified (현재 API로 이식됨 — 실기기 재확인 권장)

```wgsl
// Smooth quantization of 0..1 (n steps)
fn pack_bands(x: f32, n: f32) -> f32 { return floor(x * n) / n; }

// 2-level threshold (toon shadow): ±0.02 around the threshold makes steps
// let shadow = smoothstep(0.35, 0.37, level);

// 3-level toon
// let b1 = smoothstep(0.20, 0.24, level);
// let b2 = smoothstep(0.55, 0.59, level);
// let toon = 0.45 + 0.05 * b1 + 0.5 * b2;

// Luma (BT.601)
fn pack_luma(c: vec3f) -> f32 { return dot(c, vec3f(0.299, 0.587, 0.114)); }

// Smooth pulse
fn pack_pulse(d: f32, radius: f32) -> f32 {
    return pow(clamp(1.0 - d / radius, 0.0, 1.0), 2.0);
}

// Triangle wave (0..1..0)
fn pack_triangle(x: f32) -> f32 { return abs(fract(x) * 2.0 - 1.0); }

// Seconds → "slow phase" (for effects that ignore the 3600 s wrap)
// let phase = t * 0.15;
```

## 안정적인 랜덤과 노이즈

엔진은 노이즈 텍스처를 읽는 여덟 개의 노이즈 함수 ([함수](../api/functions.md)) 를 내장한다. 그럼에도 **팩 쪽** 해시와 노이즈가 필요한 상황은 두 가지다: 텍스처의 256 주기가 깔끔하게 담지 못하는 축척을 원하거나, 아니면 — 더 흔한 이유 — 여러 효과에 *같은* 랜덤 값을 먹여야 할 때 (글린트를 내는 텍셀이 거품을 내는 바로 그 텍셀이어야 한다). 아래는 레퍼런스 팩의 빌딩 블록들이며, 전부 검증을 거친 팩 쪽 수학이다:

### 사인 없는 해시 (2D, 값 하나)

Dave Hoskins 의 해시 ([shadertoy.com/view/4djSRW](https://www.shadertoy.com/view/4djSRW)). 삼각함수가 없으므로 큰 좌표에서도 성질을 유지한다 — 고전적인 `fract(sin(dot(...)))` 해시는 그러지 못한다.

```wgsl
// One random value in 0-1 per 2D point.
fn pack_hash2(cell: vec2f) -> f32 {
    var p3 = fract(cell.xyx * 0.1031);
    p3 = p3 + dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
}
```

### PCG3D (3D, 값 세 개)

Jarzynski 와 Olano 의 *Hash Functions for GPU Rendering* (JCGT 2020) 에서. 정수 **셀** 하나당 랜덤 값 세 개 — 「이 텍셀은 자기만의 행동을 고른다」의 주력기: 글린트 몫, 사이클 위상, 거품 결. *정수* 셀 (`vec3i`) 을 먹여라; bitcast 가 이 함수의 존재 이유다.

```wgsl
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
```

같은 셀에서 **네 번째** 독립 값이 필요한가? 먼 곳의 셀을 해시하면 된다: `pack_hashCell(cell + vec3i(0, 1048576, 0)).x`. 오프셋은 임의지만 커야 한다 — 작은 오프셋은 기본 해시와 상관관계를 만든다.

### 밸류 노이즈와 그 해석적 기울기

밸류 노이즈는 셀의 네 모서리 해시를 보간한다. **5차** 이징으로 보간하면 두 번 미분 가능하고 도함수가 정확해지므로, 노이즈의 기울기가 같은 해시 4개에서 나온다 — 유한 차분도 없고, 추가 텍스처 읽기도 없다. `(value, d/dx, d/dy)` 트리플이 물을 기울이고 ([물 레시피](water.md)) 파도 정의역을 워프한다.

```wgsl
// One random value in 0-1 per 2D point.
fn pack_hash2(cell: vec2f) -> f32 {
    var p3 = fract(cell.xyx * 0.1031);
    p3 = p3 + dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
}

// Value noise in 0-1, cubic ease (smooth enough for looks).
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
// Bilinear form: a + (b-a)wx + (c-a)wy + k·wx·wy, k = a-b-c+d, so
// d/dx = w'x·(b - a + k·wy) and d/dy = w'y·(c - a + k·wx).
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
```

엔진의 `bloxdValueNoise2dSlope` 는 노이즈 텍스처에서 같은 `(value, slope)` 형태를 준다 — 256 주기와 양자화가 어울리면 그쪽을 쓰고; 여러 효과가 하나의 해시를 공유해야 하거나 임의의 축척이 필요하면 (위처럼) 직접 만들어 쓰라. **정의역 워핑** — 평가 전에 샘플 점을 다른 노이즈의 기울기로 치우치는 것 — 은 곧은 띠를 배회하는 띠로 바꾼다; 작동 예는 [물 레시피 W2](water.md)에 있다.

## 시간 타이머에서 감김 안전한 주기

`bloxdSeconds()` 는 3600초마다 감긴다. 여기서 직접 애니메이션하면 효과는 한 시간에 한 번 뛴다. 수정책: **정확히 매시간 정수 개의 주기**를 돌려, 감김이 주기와 주기 사이에 떨어지게 한다:

```wgsl
// 0-1 through a cycle that repeats floor(cyclesPerHour) times an hour.
fn pack_hourCycle(cyclesPerHour: f32, offset: f32) -> f32 {
    let hour = (bloxdSeconds() % 3600.0) / 3600.0;
    return fract(hour * floor(cyclesPerHour) + offset);
}
// 7-second lapping: pack_hourCycle(3600.0 / 7.0, 0.0)
// Per-texel 5-10 s glint cycle: pack_hourCycle(360.0 + random.x * 360.0, random.y)
```

`floor` 가 중요하다: 주기 수가 정수가 아니면 시간 경계에 부분 주기가 남는다 — 작아진 도약이지만 여전히 도약이다. 오프셋 (텍셀마다의 랜덤 따위) 은 위상을 엇갈리게 놓아 아무것도 일제히 깜빡이지 않게 한다. (감김 자체는 [애니메이션 레시피](animation.md)에서 다룬다; *반드시* 비정수여야 하는 주기는 `bloxdSeconds()` 를 읽고 이음매를 감수하거나, 「하루 중 시각」을 뜻한다면 `bloxdSunDirection()` 로 구동하라.)

## 루마: 두 표준, 하나의 결정

```wgsl
// BT.601 — the older video standard (what most shader examples use)
fn pack_luma601(c: vec3f) -> f32 { return dot(c, vec3f(0.299, 0.587, 0.114)); }
// BT.709 — relative luminance, the perceptually-current one (the reference pack's)
fn pack_luma709(c: vec3f) -> f32 { return dot(c, vec3f(0.2126, 0.7152, 0.0722)); }
```

채도와 노출 작업에는 709 를 쓰라 (색과학에서 「루미넌스」가 뜻하는 것이 그것이다); 「대략 얼마나 밝은가」만 필요하다면 601 로 충분하다. 차이는 작지만 체계적이다 — 팩마다 하나를 골라 그레이드끼리 서로 어긋나지 않게 하라.

## 피크 채널

```wgsl
fn pack_peak(c: vec3f) -> f32 { return max(c.r, max(c.g, c.b)); }
```

가장 밝은 채널. 「*이것이 클리핑 없이 더 밝아질 수 있는가?*」가 질문인 곳에서는 (루마가 아니라) 이것을 쓰라 — 불투명도 바닥, 하얘짐 (`mix(colour, vec3f(pack_peak(colour)), amount)` 는 자기 자신의 피크 *쪽으로* 탈색하므로 흰색이 아니라 창백함으로 읽힌다), 그리고 아래의 소프트 클립.

## 소프트 클립: 색조를 지키며 1 을 넘어서 완화하기

딱딱한 `clamp` 는 과밝은 글린트를 납작한 색 조각으로 만든다. 소프트 클립은 피크가 무릎을 넘어설 때 **색 전체**를 스케일 다운해, 쌍곡선을 따라 1 로 완화한다 — 그래서 채널 비율이 유지되고 색조가 살아남는다:

```wgsl
fn pack_peak(c: vec3f) -> f32 { return max(c.r, max(c.g, c.b)); }

fn pack_softClip(colour: vec3f, knee: f32) -> vec3f {
    let top = pack_peak(colour);
    if (top <= knee) {
        return colour;
    }
    let room = 1.0 - knee;
    let squeezed = knee + room * (1.0 - 1.0 / (1.0 + (top - knee) / room));
    return colour * (squeezed / top);
}
```

`knee` 0.85–0.95: 완화가 시작되는 지점. 1 을 크게 넘긴 값 (8 짜리 글린트) 도 순백의 사각형으로 납작해지는 일 없이 ~1 로 내려온다. 이것이 그레이드의 「톤맵」 반쪽이다; 채도/중간톤 반쪽은 [라이팅 레시피](lighting.md)에 있다.

## 관련 문서

- [함수](../api/functions.md) — 엔진의 여덟 노이즈 함수
- [물 레시피](water.md) — 실전의 노이즈 기울기, 워핑, 해시
- [얼음 레시피](ice.md) — 텍셀 단위 해싱과 듀티 사이클
- [애니메이션 레시피](animation.md) — 3600초 감김과 그 밖의 시간 사실들
