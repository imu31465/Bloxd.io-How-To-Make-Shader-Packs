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

마지막 줄이 해시를 숫자로 바꾸는 비트 관용구다: `v >> vec3u(8)`는 각 채널의 상위 24비트를 남기고 (충분한 산포, 이미 avalanche됨), `/ 16777216.0` — 즉 ÷2²⁴ — 이것을 0–1로 사상한다.

### 해시 하나, 스트림 여럿: 솔트 셀

`hashCell` 한 번의 난수 3개는 *서로* 독립이지만, **같은 셀**을 해시하는 두 효과는 *똑같은* 3개의 값을 받게 된다 — 반짝이는 텍셀이 늘 같은 순간에 거품을 일으키는 식이다. 해결은 레퍼런스 팩의 솔트 관용구다: 효과마다 고유한 고정 오프셋을 주고 솔트된 셀을 해시한다. **해시 함수 하나로, 필요한 만큼의 독립 난수 스트림을:**

```wgsl
let glint = pack_hashCell(texel + vec3i(5, 0, 37));      // 물의 텍셀 글린트
let foam  = pack_hashCell(texel + vec3i(0, 77, 0));      // 해안 거품 결
let white = pack_hashCell(texel + vec3i(0, 1048576, 0)).x; // 얼음용 4번째 값
```

**서로 다른 정수 오프셋**이면 무엇이든 비상관 스트림이 된다: PCG3D는 순열 해시라서 다른 정수 입력은 독립적으로 avalanche한다 — 레퍼런스는 작은 오프셋 (5, 0, 37)과 (0, 77, 0)을 먼 것과 똑같이 아무렇지 않게 쓴다. (0, 1048576, 0) 같은 먼 오프셋 ("한참 위의 텍셀")은 만약을 위한 것이다: 다른 효과가 해시할 법한 실제 이웃 셀과 절대 충돌하지 않고, 소스에서도 의도적인 것으로 읽힌다. 하면 *안 되는* 것은 하나의 솔트를 두 효과에 재사용하는 것 — 그것이야말로 이 관용구가 막으려는 충돌이다.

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

## select(): WGSL에 없는 삼항 연산자

WGSL에는 **`?:` 연산자가 없다**. "이 값은 조건에 따른다"의 전부가 `select()`이고, 그 인자 순서가 단골 버그다 — **거짓 값이 먼저**다:

```wgsl
select(falseValue, trueValue, condition)   // = condition ? trueValue : falseValue
```

```wgsl
// 태양의 방향, 밤에는 달의 (정확히 반대) — 분기 없이.
let halfway = toEye + select(sun, -sun, moon);
```

스칼라 형태는 삼항 연산자를 대신한다. **벡터 형태는 성분별 선택**이고, 여기서 제몫을 한다:

```wgsl
// 각 축이 자기 부호로 나아간다 — 네 가지 분기 조합을 한 줄로.
let forward = delta > vec2f(0.0);                    // vec2<bool>
let texelStep = select(vec2f(-1.0), vec2f(1.0), forward);
// texelStep.x = delta.x > 0 ? 1 : -1, texelStep.y 와는 무관
```

이것이 텍셀 단위 행진 ([구름 레시피 C7](clouds.md))의 스텝이다: 다음 경계를 x로 건널지 z로 건널지, 각 축이 스스로 정한다. GLSL이었다면 삼항 연산자 두 개나 if 사슬을 쓸 자리에서 `select`는 벡터 전체를 표현식 하나로 처리한다. 레퍼런스 팩의 다른 형태들:

```wgsl
select(through, depth, top)        // 윗면 ? 바닥까지 낙차 : 시선을 따른 거리
select(0.0, fade, share < 1.0)     // 구름 커버: 실제로 구름이 있을 때만
select(byDay, byNight, moonward)   // 태양의 글린트 색, 아니면 달의 것
select(1.0, unshadowed, smoothstep(0.0, 0.25, facing))  // 정직성 조항 블렌드
```

**브랜치리스가 중요한 이유**는 속도가 아니다 (짧은 분기는 어차피 평탄화된다): `select`는 *값으로 읽힌다*는 점이다. 중첩 `select`로 조립한 색은 양마다 표현식 하나 — if 사슬을 따라 변형되는 `var`도, 폴스루도, 순서가 어긋날 것도 없다 — 그래서 레퍼런스 팩은 셰이딩 파이프라인 전체를 읽기 쉽게 유지할 수 있다. 조건은 보통처럼 합성된다 (`select(a, b, c1 && c2)`).

**세부 사항.** 조건은 `bool` (또는 피연산자 길이에 맞는 `vecN<bool>` — 수치의 암시적 참거짓은 없음)이어야 하고, 두 값은 같은 타입이어야 하며, 다중 분기 형태는 없다 — N개 값 중 선택은 2-way `select`의 사슬이거나 `i32`로 인덱싱하는 배열이다.

## 수학이 반올림되는 지점: f32(), i32()와 식의 형태

부동소수점 WGSL의 두 사실이 계산이 어디서 반올림되는지를 정하고, 레퍼런스 팩은 둘 다 일부러 주석을 달아둔다 ("only set how the maths rounds" — 두 번).

**1. const 식은 마지막에 한 번만 반올림된다.** `const` 초기화자 안의 리터럴끼리의 연산은 WGSL의 AbstractFloat — 이상적인 실수 — 로 평가되고, 결과는 값이 구체화되는 지점에서 단 한 번 f32로 반올림된다. **런타임 값**에 대한 같은 연산은 **연산마다** 반올림된다. 그래서 `const X = 0.1 * 0.7;` (이상적 실수의 정확한 곱, 한 번 반올림)과 `f32(0.1)`의 비트를 가진 `a`로 하는 `let x = a * 0.7;` (두 피연산자는 이미 반올림됐고 곱셈에서 다시 반올림)는 마지막 비트에서 갈라질 수 있다. 명시적 `f32(...)`가 경계를 못박는다 — 값은 *캐스트 지점에서* 32비트 float가 되고, 그 주위는 명백한 f32 연산이다. 레퍼런스는 설정이 식에 들어가는 곳에 캐스트를 끼워 넣고 의도를 두 번 주석으로 남겼다 — "반올림 방식만 정할 뿐":

```wgsl
let height = f32(RING_STRENGTH) * 0.04 * (0.6 + 0.4 * f32(WIND_STRENGTH));
let gain = 1.0 + blue * (f32(COOL_GAIN) - 1.0);
```

**2. f32 연산은 결합법칙을 따르지 않는다.** 대수적으로 같은 두 식도 반올림은 다르다: 레퍼런스는 파문의 바깥 벡터를 `away = world - source` (`source = world + lean * 9.0`)로 계산한다 — 동치인 `-lean * 9.0`이 아니라 — 고 그 선택이 반올림에 관한 것뿐이라고 적어뒀다. 긴 경로에서는 모든 뺄셈이 함수의 나머지와 같은 방식으로 이미 반올림된 값들 사이에서 일어난다.

**경험칙.**

- 값이 **판단**에 쓰이는 곳 — `step`/`smoothstep` 임계값, 해시 입력, 정확한 비교 — 에서는 반올림을 고정하라 (`f32(K)`를 일찍). 거기서의 ULP 차이는 텍셀을 뒤집을 수 있지만, 색 수학에서는 절대 드러나지 않는다.
- `i32(x)`는 **0을 향해 자른다** — "몇 텍셀인가" (`i32(ahead)`)에는 맞고, 음수를 내림해야 할 때는 (`floor` 먼저) 틀리다.
- 정수 피연산자는 타입이 맞아야 한다: 레퍼런스는 `bloxdRenderOffset() * i32(BLOCK_TEXELS)`라고 쓴다 — `vec3i × i32`, `vec3i × f32`가 아니다.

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
