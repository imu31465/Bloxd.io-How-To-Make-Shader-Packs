# 구름 레시피

> 대상 API: 5 · 상태: Analyzed (v5 헤더에 맞춰 작성. 모든 코드 블록은 8개 베리언트 전부에서 WGSL 검증기를 통과했고 오프라인 WebGPU 환경에서 렌더링까지 확인 — 실기기 검증은 아직)

엔진은 구름을 그리지 않는다. 대신 팩이 한 번 굽는 **512×512 구름 텍스처**, 그것을 다시 읽는 함수 3개, 그리고 네이티브 태양·달·별을 당신이 그린 것 뒤로 숨기는 `bloxdSetCloudCover` 가 주어진다. 그러므로 리얼해 보이는 구름은 전적으로 당신의 Sky 훅이 그리는 몫이다 — 이 페이지는 그 플레이북이다. 처음으로 「구름으로 읽히는」 형태부터, 흐르고 음영 있고 그림자를 드리우는 완전한 하늘까지.

## 부품들이 맞물리는 방식

| 부품 | 하는 일 | 규칙 |
|---|---|---|
| `bloxdCloudTexture` 훅 | 텍스처를 텍셀당 `f32` 하나로 굽는다. `> 0` 이 「구름」 | 모든 그리기 바깥에서 텍셀마다 한 번 실행: 노이즈는 가능; 접근자, 도함수, `discard`, 프레임 함수 (`bloxdSeconds`, …), `bloxdWorldPosition` 은 불가 |
| `bloxdCloudTexel(texel)` | 구운 값을 읽는다 (512 주기로 래핑) | 굽기 훅이 필요. 팩이 도는 곳이라면 어디서나 호출 가능 |
| `bloxdCloudSignedDistance(texel)` | 가장 가까운 「반대 종류」 텍셀까지의 텍셀 단위 부호 있는 체비쇼프 거리: 구름 안은 −1…−16, 밖은 +1…+16, 가장자리를 넘으면 ±1 | 읽기 1 회. 「0 은 엔진이 계산해 내지 못했다는 뜻」 |
| `bloxdCloudSignedDistanceAhead(texel, direction)` | 같은 값을 「앞쪽 텍셀만」 세어 얻는다 — 그 방향으로의 마치는 다음 `abs(r) − 1` 걸음을 건너뛸 수 있다 | 텍스처 위를 짚어 가는 마치용 |
| `bloxdSetCloudCover(cover)` | 하늘 픽셀마다: 그중 얼마가 「덮였는가」 (0 맑음, 1 완전히 덮음). 별·태양·달은 남은 맑은 몫으로만 보인다 | Sky 훅 전용. 마지막 호출이 유효 |

이 모든 것을 하나로 묶는 패턴은 **하나의 필드, 세 곳에서 쓰기**다.

1. **굽기** 는 그 필드를 임계값으로 텍스처에 새긴다 — 그 부호 있는 거리를 엔진이 대신 미리 계산해 준다.
2. **Sky 훅** 은 구름을 그린다. 텍스처를 읽고, (가장자리를 매끈하게 하려면) 같은 노이즈를 연속적으로 다시 평가한다 — 노이즈는 결정적이므로 재현된다.
3. **light 훅** 들은 같은 텍스처를 같은 world→texel 사상으로 읽는다. 그래서 지형의 그림자는 정확히 구름 바로 아래에 떨어진다.

굽기는 (팩이 로드될 때 또는 코드가 바뀔 때) 한 번만 일어나므로, 모든 움직임 — 바람, 형태 변화 — 은 *어디를 읽는가* 에서 나온다. 다시 굽는 일로는 절대 나오지 않는다.

> 태양·달·별 레시피와 cover 메커니즘은 [하늘·태양·달 레시피](sky.md)에서 설명한다. 이 페이지에서도 `bloxdSetCloudCover` 를 써서 네이티브 천체를 구름 뒤로 숨긴다.

## C1. 기본 구름

그래도 「구름」으로 읽히는 최소 구성: 주기 노이즈 호출 하나를 텍스처에 굽고, 카메라 위의 평평한 층에 그리고, 네이티브 태양을 뒤로 숨길 만큼은 불투명하게 만든다.

```wgsl
// --- 굽기: 임계값 처리한 주기 노이즈 ------------------------------------
// Gradient noise 2D periodic 는 period 마다 정확히 타일링된다. p 의
// 축척을 「1 주기 = 512 텍셀」 로 맞추면 텍스처는 이음매가 없다.
fn bloxdCloudTexture(texel: vec2i) -> f32 {
    let p = vec2f(texel) * (16.0 / 512.0);          // 텍스처에 노이즈 셀 16 개
    let n = bloxdGradientNoise2dPeriodic(p, vec2f(16.0), vec2i(0, 0));
    return select(-1.0, 1.0, n.x > 0.60);
}

// --- 하늘: 패턴을 평평한 층에 그린다 ------------------------------------
const packCloudHeight = 192.0;   // 층의 월드 Y
const packCloudScale = 8.0;      // 텍셀당 블록 수 (패턴은 4096 블록마다 반복)

fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    var out = bloxdDefaultSkyLight(sky);
    // 층이 카메라보다 위에 있고 시선 앞에 있을 때만.
    if (sky.direction.y > 0.02) {
        let cam = bloxdWorldPosition(bloxdEyePosition());
        let t = (packCloudHeight - cam.y) / sky.direction.y;
        let hit = cam.xz + sky.direction.xz * t;
        let texel = vec2i(hit / packCloudScale);
        if (bloxdCloudTexel(texel) > 0.0) {
            // 네이티브 태양·달·별을 뒤로 숨길 만큼은 불투명하게.
            bloxdSetCloudCover(0.95);
            out.colour = vec3f(0.97, 0.97, 0.99);
        }
    }
    return out;
}
```

이것이 제대로 보이는 데는 두 가지가 관여하며, 그것은 모든 구름 층이 갖춰야 할 같은 두 가지다:

- **돔이 아니라 평면.** 시선 광선과 높이 `packCloudHeight` 의 평평한 층의 교점을 구하면 원근감은 공짜로 따라온다. 구름은 지평선을 향해 빽빽하게 모이고, 카메라를 움직이면 올바른 시차로 함께 움직인다.
- **월드에 고정된 사상.** `hit` 는 월드 블록 좌표이므로 구름 패턴은 월드에 붙어 있다 (`bloxdWorldPosition(bloxdEyePosition())` 이 카메라의 월드 위치. 프레임 함수는 Sky 훅에서 써도 된다 — 「프레임 함수 금지」는 굽기 훅의 규칙이다).

## C2. 사실적인 적운

본격적인 업그레이드다. 유기적인 뭉치에는 멀티스케일 노이즈, 매끈한 (계단 없는) 가장자리에는 필드의 연속 재평가, 내부 음영에는 구운 텍스처의 부호 있는 거리, 그리고 구름 가장자리가 빛을 향하게 하는 태양 쪽 샘플. 훔쳐 올 거라면 이 레시피에서 훔쳐라.

```wgsl
const packCloudHeight = 192.0;   // 층의 월드 Y
const packCloudScale = 6.0;      // 텍셀당 블록 수: 패턴은 512 * 6 = 3072 블록
const packCloudThreshold = 0.60;

// 구름 필드: packCloudThreshold 를 넘으면 구름. 이음매 없이 타일링되는
// 3옥타브 주기 노이즈. p 를 2 배로 하면 특징 크기는 절반이 된다. 각
// period 는 그 옥타브의 텍스처 범위를 나누어떨어뜨리므로 셋 다 정확히 타일링된다.
fn pack_cloudField(p: vec2f) -> f32 {
    // p 는 텍스처를 [0, 16) 에 대응시킨다. p 1 단위 = 텍셀 16 개 = 블록 96 개.
    let region = bloxdGradientNoise2dPeriodic(p * 0.5, vec2f(8.0), vec2i(0, 0));     // 구름판: ~45 텍셀
    let puff = bloxdGradientNoise2dPeriodic(p, vec2f(16.0), vec2i(40, 40));          // 뭉치: ~22 텍셀
    let detail = bloxdGradientNoise2dPeriodic(p * 2.0, vec2f(32.0), vec2i(120, 120)); // 결: ~11 텍셀
    let patchMask = smoothstep(0.40, 0.62, region.x);
    return puff.x * mix(0.84, 1.10, patchMask) + 0.15 * (detail.x - 0.5);
}

// 월드 XZ -> 연속 노이즈 좌표 (p 1 단위 = 512 * scale / 16 블록).
fn pack_cloudCoords(worldXZ: vec2f) -> vec2f {
    return worldXZ / vec2f(packCloudScale * 16.0);
}

// --- 굽기: 같은 필드를 임계값으로 텍스처에 --------------------------------
fn bloxdCloudTexture(texel: vec2i) -> f32 {
    let p = vec2f(texel) / vec2f(f32(bloxdCloudTextureSize)) * vec2f(16.0);
    return select(-1.0, 1.0, pack_cloudField(p) > packCloudThreshold);
}

// --- 하늘: 태양 쪽 라이팅이 붙은 부드러운 적운 ---------------------------
fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    var out = bloxdDefaultSkyLight(sky);
    let sunLen = length(bloxdSunDirection());
    let horizonFade = smoothstep(0.02, 0.14, sky.direction.y);
    if (horizonFade <= 0.0) { return out; }

    let cam = bloxdWorldPosition(bloxdEyePosition());
    let t = (packCloudHeight - cam.y) / sky.direction.y;
    let hit = cam.xz + sky.direction.xz * t;

    // 1. 연속 필드에서 얻는 매끈한 피복 (텍셀 계단 없음).
    let v = pack_cloudField(pack_cloudCoords(hit));
    let coverage = smoothstep(packCloudThreshold, packCloudThreshold + 0.07, v);

    // 2. 구운 텍스처의 부호 있는 거리로 내부 음영.
    let texel = vec2i(hit / packCloudScale);
    let d = bloxdCloudSignedDistance(texel);          // 안 -16..-1, 밖 +1..+16
    let depth = clamp(-d, 0.0, 16.0);                 // 가장자리 1, 깊은 곳 16 이상

    // 3. 태양 쪽 라이팅: 태양 방향의 텍셀은 맑은가?
    var sunFacing = 0.5;
    if (sunLen > 0.0) {
        let sunDir = bloxdSunDirection() / sunLen;
        let sunAz = normalize(vec2f(sunDir.x, sunDir.z) + vec2f(1e-5, 0.0));
        let dLit = bloxdCloudSignedDistance(texel + vec2i(sunAz * vec2f(6.0 / packCloudScale)));
        sunFacing = select(1.0, 0.0, dLit < 0.0);
    }

    // 4. 색: 밝게 빛나는 가장자리, 청회색 밑면, 낮은 태양 아래에서는 난색으로.
    let sunY = select(0.0, bloxdSunDirection().y / sunLen, sunLen > 0.0);
    let lowness = 1.0 - clamp(sunY * 3.0, 0.0, 1.0);
    let lit = mix(0.72, 1.02, sunFacing);
    let core = mix(1.0, 0.80, smoothstep(3.0, 14.0, depth));
    var cloudColour = vec3f(0.99, 0.99, 1.00) * (lit * core);
    cloudColour = mix(cloudColour, cloudColour * vec3f(1.05, 0.75, 0.55), lowness * 0.6);

    // 5. 합성하고, 네이티브 태양·달·별은 틈으로만 보여 준다.
    let alpha = coverage * horizonFade;
    out.colour = mix(out.colour, cloudColour, alpha);
    bloxdSetCloudCover(alpha);
    return out;
}
```

부품별로, 왜 동작하는가:

- **이음매 없는 타일링.** 텍스처는 512 텍셀마다 반복되어야 한다. 아니면 `512 × scale` 블록마다 이음매가 보인다. 규칙은 둘: 텍스처를 `p ∈ [0, 16)` 에 대응시켰을 때 `bloxdGradientNoise2dPeriodic` 의 period 는 각 옥타브의 범위를 나누어떨어뜨릴 것 (8 은 8 을, 16 은 16 을, 32 는 32 를 나눈다 — `p * 2` 를 읽는 옥타브의 범위는 32). 그리고 `bloxdValueNoise2d` / `Lattice` 는 반 텍셀 축척 (특징 1–2 텍셀) 에서만 타일링되므로, 그보다 굵은 것은 주기 그래디언트 노이즈로 만들 것.
- **특징 크기는 period 가 아니라 p 축척이 정한다.** p 1 단위는 `512 × scale / 16` 블록이고, 그래디언트 노이즈의 특징은 약 0.7 p 단위다. period 는 텍스처에 반복이 몇 번 들어가는지만 정한다. 한 옥타브 더 곱게 하려면 `p` (와 period) 에 2 를 곱하라 — period 만 늘리지 말 것.
- **시드는 서로 무관해야 한다.** period 64 까지는 (큰 쪽 period 의 2 배 이상 떨어진 시드 (mod 256)) 이면 무관한 노이즈가 나온다. 가까운 시드는 밀린 복제를 만들 수 있다. 위의 `(0,0)`, `(40,40)`, `(120,120)` 은 서로 안전하다.
- **임계값이 구름량 다이얼이다.** 그래디언트 노이즈는 0.5 를 중심으로 대부분 0.2–0.8 에 있으므로, 임계값 0.55–0.66 으로 약 40% 에서 흩어진 뭉치까지 쓸어간다. `packCloudThreshold + 0.07` 이 가장자리의 부드러움 폭이다.
- **cover 는 alpha 를 따른다.** 그림의 alpha 를 그대로 `bloxdSetCloudCover` 에 넘기면 네이티브 태양은 얇은 구름 뒤에서 흐려지고 두꺼운 구름 뒤에서 사라진다 — 하늘 전체의 리얼함에 가장 크게 기여하는 한 줄이다.

## C3. 얇은 권운 줄무늬

비등방성 노이즈 — 한 축으로는 누르고 다른 축으로는 늘인다 — 에 더 높은 층과 낮은 alpha 를 얹는다. 필드와 그림만 바꾸면 나머지는 전부 C2 다.

```wgsl
const packCirrusHeight = 320.0;
const packCirrusScale = 5.0;      // 텍셀당 블록 수: 패턴은 2560 블록

// 줄무늬: p.x 를 압축하고 p.y 를 늘인다. period (8, 64) 는 그 축척에서의
// 텍스처 범위를 나누므로 타일링된다.
fn pack_cirrusField(p: vec2f) -> f32 {
    let q = vec2f(p.x * 0.5, p.y * 4.0);
    let streak = bloxdGradientNoise2dPeriodic(q, vec2f(8.0, 64.0), vec2i(0, 0));
    let breakUp = bloxdGradientNoise2dPeriodic(q, vec2f(8.0, 64.0), vec2i(60, 60));
    return streak.x * 0.8 + breakUp.y * 0.2;
}

fn pack_cirrusCoords(worldXZ: vec2f) -> vec2f {
    return worldXZ / vec2f(packCirrusScale * 16.0);
}

fn bloxdCloudTexture(texel: vec2i) -> f32 {
    let p = vec2f(texel) / vec2f(f32(bloxdCloudTextureSize)) * vec2f(16.0);
    return select(-1.0, 1.0, pack_cirrusField(p) > 0.60);
}

fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    var out = bloxdDefaultSkyLight(sky);
    let horizonFade = smoothstep(0.02, 0.18, sky.direction.y);
    if (horizonFade <= 0.0) { return out; }

    let cam = bloxdWorldPosition(bloxdEyePosition());
    let t = (packCirrusHeight - cam.y) / sky.direction.y;
    let hit = cam.xz + sky.direction.xz * t;

    // 얇고 부드러운 피복: 완전한 불투명으로는 만들지 않는다.
    let v = pack_cirrusField(pack_cirrusCoords(hit));
    let coverage = smoothstep(0.60, 0.78, v) * 0.55;

    // 가는 가장자리의 옅은 밝기 (부호 있는 거리). 짙은 음영은 넣지 않는다.
    let texel = vec2i(hit / packCirrusScale);
    let d = bloxdCloudSignedDistance(texel);
    let thin = 1.0 - smoothstep(1.0, 8.0, -d);      // 가장자리에서 밝게

    let colour = mix(vec3f(0.96, 0.97, 1.00), vec3f(1.0), thin * 0.4);
    let alpha = coverage * horizonFade;
    out.colour = mix(out.colour, colour, alpha);
    // 권운은 얇다: cover 는 조금만 (태양은 아직 빛나 보인다).
    bloxdSetCloudCover(alpha * 0.5);
    return out;
}
```

## C4. 음영: 태양 쪽 라이팅, 은색 테, 청회색 구름 밑면

C2 의 음영을 더 밀어붙여, 그대로 끼워 넣을 수 있는 완전한 Sky 훅으로 잘라낸 것 (필드와 굽기는 C2 와 동일 — 훅만 바꿔 끼우면 차이가 보인다). 세 재료는 `bloxdCloudSignedDistance` 와 일대일로 대응한다:

- **깊이** (`-d`. 가장자리에서 1, 내부에서 16 이상) — 두께가 커질수록 밑면이 청회색으로;
- **태양 쪽 샘플** (태양 방위로 `texel + step` 나아간 곳의 `d`) — 태양 쪽이 맑은 가장자리가 밝아진다;
- **은색 테** — 태양을 향한 가장자리 위에서 깊이가 0 에 가까운 곳: 림 글로우.

```wgsl
const packCloudHeight = 192.0;
const packCloudScale = 6.0;

fn pack_cloudField(p: vec2f) -> f32 {
    let region = bloxdGradientNoise2dPeriodic(p * 0.5, vec2f(8.0), vec2i(0, 0));
    let puff = bloxdGradientNoise2dPeriodic(p, vec2f(16.0), vec2i(40, 40));
    let detail = bloxdGradientNoise2dPeriodic(p * 2.0, vec2f(32.0), vec2i(120, 120));
    let patchMask = smoothstep(0.40, 0.62, region.x);
    return puff.x * mix(0.84, 1.10, patchMask) + 0.15 * (detail.x - 0.5);
}

const packCloudThreshold = 0.60;

fn pack_cloudCoords(worldXZ: vec2f) -> vec2f {
    return worldXZ / vec2f(packCloudScale * 16.0);
}

fn bloxdCloudTexture(texel: vec2i) -> f32 {
    let p = vec2f(texel) / vec2f(f32(bloxdCloudTextureSize)) * vec2f(16.0);
    return select(-1.0, 1.0, pack_cloudField(p) > packCloudThreshold);
}

fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    var out = bloxdDefaultSkyLight(sky);
    let sunLen = length(bloxdSunDirection());
    let horizonFade = smoothstep(0.02, 0.14, sky.direction.y);
    if (horizonFade <= 0.0) { return out; }

    let cam = bloxdWorldPosition(bloxdEyePosition());
    let t = (packCloudHeight - cam.y) / sky.direction.y;
    let hit = cam.xz + sky.direction.xz * t;
    let texel = vec2i(hit / packCloudScale);

    let v = pack_cloudField(pack_cloudCoords(hit));
    let coverage = smoothstep(packCloudThreshold, packCloudThreshold + 0.07, v);

    // 음영 입력.
    let d = bloxdCloudSignedDistance(texel);              // 안 -16..-1
    let depth = clamp(-d, 0.0, 16.0);                     // 가장자리에서 1
    var sunAz = vec2f(1.0, 0.0);
    var sunUp = 1.0;
    if (sunLen > 0.0) {
        let sunDir = bloxdSunDirection() / sunLen;
        sunAz = normalize(vec2f(sunDir.x, sunDir.z) + vec2f(1e-5, 0.0));
        sunUp = sunDir.y;
    }

    // 1. 태양 쪽 라이팅: 태양 방향의 텍셀.
    let step = vec2i(sunAz * vec2f(6.0 / packCloudScale));
    let dLit = bloxdCloudSignedDistance(texel + step);
    let sunFacing = select(1.0, 0.0, dLit < 0.0);
    // 2. 은색 테: 빛을 향한 가장자리의 바로 안쪽.
    let silver = sunFacing * (1.0 - smoothstep(0.0, 4.0, depth));
    // 3. 청회색 밑면: 깊을수록, 태양이 높을수록 어둡게 (두꺼워 보이게).
    let base = mix(1.0, 0.72, smoothstep(2.0, 16.0, depth) * clamp(sunUp * 2.0, 0.0, 1.0));
    // 4. 거리 아지랑이: 구름은 지평선 띠에 녹아든다.
    let haze = horizonFade;

    var shade = mix(base, 1.04, sunFacing * 0.5);
    var cloudColour = vec3f(0.99, 0.99, 1.00) * shade;
    cloudColour += vec3f(1.00, 0.97, 0.88) * silver * 0.35;          // 따뜻한 림 라이트
    cloudColour = mix(cloudColour, out.colour, (1.0 - haze) * 0.6);  // 지평선을 향해 아지랑이

    let alpha = coverage * haze;
    out.colour = mix(out.colour, cloudColour, alpha);
    bloxdSetCloudCover(alpha);
    return out;
}
```

> `6.0 / packCloudScale` 의 step 은 「태양 방향으로 약 6 블록 앞을 본다」는 뜻이고, 기본 축척에서는 텍셀 하나다. step 을 크게 하면 더 두꺼운 판에 빛이 들고, ±step 두 곳을 샘플하면 더 부드러운 2색 음영이 된다.

## C5. 움직이는 구름과 그림자

텍스처는 한 번만 굽기 때문에, 움직임은 전적으로 *어디를 읽는가* 이다. 하늘과 지면을 동기로 유지하는 규칙은 둘:

- **사상 함수는 하나만 공유한다.** `pack_cloudTexelAt(worldXZ)` 가 바람 오프셋을 적용하고, Sky 훅과 모든 light 훅이 그것을 호출한다. 그래서 그림자는 언제나 그것을 드리운 구름의 바로 아래에 놓인다.
- **바람의 반대로 오프셋한다.** `worldXZ - wind × t` 를 읽으면 패턴은 바람 *과 함께* 흐른다.

```wgsl
const packCloudHeight = 192.0;
const packCloudScale = 6.0;
const packCloudThreshold = 0.60;

fn pack_cloudField(p: vec2f) -> f32 {
    let region = bloxdGradientNoise2dPeriodic(p * 0.5, vec2f(8.0), vec2i(0, 0));
    let puff = bloxdGradientNoise2dPeriodic(p, vec2f(16.0), vec2i(40, 40));
    let detail = bloxdGradientNoise2dPeriodic(p * 2.0, vec2f(32.0), vec2i(120, 120));
    let patchMask = smoothstep(0.40, 0.62, region.x);
    return puff.x * mix(0.84, 1.10, patchMask) + 0.15 * (detail.x - 0.5);
}

fn pack_cloudCoords(worldXZ: vec2f) -> vec2f {
    return worldXZ / vec2f(packCloudScale * 16.0);
}

// 바람: +x 방향으로 초당 4 블록, +z 방향으로 초당 1 블록.
// 모든 훅이 통과해 읽는, 유일한 공유 사상.
fn pack_cloudTexelAt(worldXZ: vec2f) -> vec2i {
    let wind = vec2f(4.0, 1.0) * bloxdSeconds();
    return vec2i((worldXZ - wind) / vec2f(packCloudScale));
}

fn bloxdCloudTexture(texel: vec2i) -> f32 {
    let p = vec2f(texel) / vec2f(f32(bloxdCloudTextureSize)) * vec2f(16.0);
    return select(-1.0, 1.0, pack_cloudField(p) > packCloudThreshold);
}

// --- 하늘: 이제 패턴이 바람과 함께 흐른다 -------------------------------
fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    var out = bloxdDefaultSkyLight(sky);
    let horizonFade = smoothstep(0.02, 0.14, sky.direction.y);
    if (horizonFade <= 0.0) { return out; }

    let cam = bloxdWorldPosition(bloxdEyePosition());
    let t = (packCloudHeight - cam.y) / sky.direction.y;
    let hit = cam.xz + sky.direction.xz * t;

    // 연속 필드도 흘러간 위치에서 평가한다.
    let v = pack_cloudField(pack_cloudCoords(hit - vec2f(4.0, 1.0) * bloxdSeconds()));
    let coverage = smoothstep(packCloudThreshold, packCloudThreshold + 0.07, v);

    let texel = pack_cloudTexelAt(hit);
    let d = bloxdCloudSignedDistance(texel);
    let depth = clamp(-d, 0.0, 16.0);
    let core = mix(1.0, 0.84, smoothstep(3.0, 14.0, depth));

    let alpha = coverage * horizonFade;
    out.colour = mix(out.colour, vec3f(0.99, 0.99, 1.0) * core, alpha);
    bloxdSetCloudCover(alpha);
    return out;
}

// --- 지형: 머리 위의 구름과 일치하는 그림자 ------------------------------
// 월드 위의 한 점이 얼마나 양지인가: 직사광이면 1, 구름 아래에서는 줄어든다.
fn pack_sunlight(worldPos: vec3f) -> f32 {
    let sunLen = length(bloxdSunDirection());
    if (sunLen <= 0.0) { return 1.0; }
    let sunDir = bloxdSunDirection() / sunLen;
    if (sunDir.y <= 0.05) { return 1.0; }               // 태양이 너무 낮아 구름 그림자 없음
    // 이 점을 지나는 태양 광선이 구름 층과 만나는 지점.
    let t = (packCloudHeight - worldPos.y) / sunDir.y;
    if (t < 0.0) { return 1.0; }                        // 층이 아래에 있음: 그림자 없음
    let hit = worldPos.xz + sunDir.xz * t;
    let d = bloxdCloudSignedDistance(pack_cloudTexelAt(hit));
    // 부드러운 그림자 가장자리. 하늘 산란광 바닥을 남겨 완전히 검게 되지 않게 한다.
    return mix(0.55, 1.0, smoothstep(-2.0, 2.0, d));
}

fn bloxdTerrainLight(surface: BloxdSurface, light: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(surface, light);
    if (bloxdLit()) {
        out.colour *= pack_sunlight(bloxdWorldPosition(light.position));
    }
    return out;
}
```

그림자 계산은 평면 교차 하나다. 월드 위의 점에서 *태양을 향해* 걸어 층의 높이에 닿을 때까지; 그 지점의 텍셀이 양지인지 그늘인지를 정한다. 두 훅이 `pack_cloudTexelAt` 를 공유하므로, 그림자는 머리 위의 구름과 정확히 같은 속도로 지면을 미끄러진다 — 같은 바람, 같은 초.

## C6. 완성된 하늘

전부를 합친 것 — 멀티스케일 필드, 흐름, 태양 쪽 음영, 은색 테, 지형*과* 모델 양쪽에 드리우는 지상 그림자, 그리고 층 위로 날아올라도 무너지지 않는 하늘. 이것을 싣고, 다음에 다듬어라.

```wgsl
const packCloudHeight = 192.0;
const packCloudScale = 6.0;
const packCloudThreshold = 0.60;

fn pack_cloudField(p: vec2f) -> f32 {
    let region = bloxdGradientNoise2dPeriodic(p * 0.5, vec2f(8.0), vec2i(0, 0));
    let puff = bloxdGradientNoise2dPeriodic(p, vec2f(16.0), vec2i(40, 40));
    let detail = bloxdGradientNoise2dPeriodic(p * 2.0, vec2f(32.0), vec2i(120, 120));
    let patchMask = smoothstep(0.40, 0.62, region.x);
    return puff.x * mix(0.84, 1.10, patchMask) + 0.15 * (detail.x - 0.5);
}

fn pack_cloudCoords(worldXZ: vec2f) -> vec2f {
    return worldXZ / vec2f(packCloudScale * 16.0);
}

// 바람과, 모든 훅이 합의한 유일한 텍셀 사상.
fn pack_cloudTexelAt(worldXZ: vec2f) -> vec2i {
    let wind = vec2f(4.0, 1.0) * bloxdSeconds();
    return vec2i((worldXZ - wind) / vec2f(packCloudScale));
}

fn bloxdCloudTexture(texel: vec2i) -> f32 {
    let p = vec2f(texel) / vec2f(f32(bloxdCloudTextureSize)) * vec2f(16.0);
    return select(-1.0, 1.0, pack_cloudField(p) > packCloudThreshold);
}

// --- 하늘 --------------------------------------------------------------
fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    var out = bloxdDefaultSkyLight(sky);
    let sunLen = length(bloxdSunDirection());
    let cam = bloxdWorldPosition(bloxdEyePosition());

    // 층 아래에서도 위에서도 동작: 페이드는 카메라 위치에서 층을 향한
    // 광선의 상승으로 판정한다.
    let toLayer = packCloudHeight - cam.y;
    let rising = sky.direction.y * select(f32(1.0), f32(-1.0), toLayer < 0.0);
    let horizonFade = smoothstep(0.02, 0.14, rising);
    if (horizonFade <= 0.0) { return out; }

    let t = toLayer / sky.direction.y;
    let hit = cam.xz + sky.direction.xz * t;
    let texel = pack_cloudTexelAt(hit);

    // 피복: 연속 필드를, 흘러간 위치에서.
    let v = pack_cloudField(pack_cloudCoords(hit - vec2f(4.0, 1.0) * bloxdSeconds()));
    let coverage = smoothstep(packCloudThreshold, packCloudThreshold + 0.07, v);

    // 음영: 깊이, 태양 쪽, 은색 테.
    let d = bloxdCloudSignedDistance(texel);
    let depth = clamp(-d, 0.0, 16.0);
    var sunAz = vec2f(1.0, 0.0);
    var sunUp = 0.5;
    if (sunLen > 0.0) {
        let sunDir = bloxdSunDirection() / sunLen;
        sunAz = normalize(vec2f(sunDir.x, sunDir.z) + vec2f(1e-5, 0.0));
        sunUp = sunDir.y;
    }
    let dLit = bloxdCloudSignedDistance(texel + vec2i(sunAz * vec2f(6.0 / packCloudScale)));
    let sunFacing = select(1.0, 0.0, dLit < 0.0);
    let silver = sunFacing * (1.0 - smoothstep(0.0, 4.0, depth));

    let lowness = 1.0 - clamp(sunUp * 3.0, 0.0, 1.0);
    let lit = mix(0.74, 1.03, sunFacing * 0.5 + 0.5 * clamp(1.0 - depth / 6.0, 0.0, 1.0));
    let core = mix(1.0, 0.78, smoothstep(3.0, 14.0, depth));
    var cloudColour = vec3f(0.99, 0.99, 1.00) * (lit * core);
    cloudColour += vec3f(1.00, 0.97, 0.88) * silver * 0.30;
    cloudColour = mix(cloudColour, cloudColour * vec3f(1.05, 0.75, 0.55), lowness * 0.6);

    let alpha = coverage * horizonFade;
    out.colour = mix(out.colour, cloudColour, alpha);
    bloxdSetCloudCover(alpha);
    return out;
}

// --- 지면: 같은 구름을 따라오는 그림자 ------------------------------------
fn pack_sunlight(worldPos: vec3f) -> f32 {
    let sunLen = length(bloxdSunDirection());
    if (sunLen <= 0.0) { return 1.0; }
    let sunDir = bloxdSunDirection() / sunLen;
    if (sunDir.y <= 0.05) { return 1.0; }
    let t = (packCloudHeight - worldPos.y) / sunDir.y;
    if (t < 0.0) { return 1.0; }
    let hit = worldPos.xz + sunDir.xz * t;
    let d = bloxdCloudSignedDistance(pack_cloudTexelAt(hit));
    return mix(0.58, 1.0, smoothstep(-2.0, 2.0, d));
}

fn bloxdTerrainLight(surface: BloxdSurface, light: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(surface, light);
    if (bloxdLit()) {
        out.colour *= pack_sunlight(bloxdWorldPosition(light.position));
    }
    return out;
}

fn bloxdModelLight(surface: BloxdSurface, light: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(surface, light);
    if (bloxdLit()) {
        out.colour *= pack_sunlight(bloxdWorldPosition(light.position));
    }
    return out;
}
```

## 튜닝 표

| 다이얼 | 효과 | 구름으로 읽히는 범위 |
|---|---|---|
| `packCloudThreshold` | 구름량 | 0.55 (약 40% 깔림) → 0.66 (흩어진 뭉치) |
| `packCloudScale` | 패턴의 월드 크기 | 텍셀당 4–10 블록. 반복 주기는 `512 × scale` 블록 |
| `packCloudHeight` | 층의 고도 | 150–250. 월드의 건축 한도 높이에 맞춰 올린다 |
| 옥타브 period | 특징 크기 | 구름판 ≈ 뭉치의 3 배가 자연스럽다 |
| 바람 벡터 | 속도와 방향 | 초당 2–8 블록. 필드와 사상에서 같은 값을 쓸 것 |
| cover 계수 | 네이티브 천체가 잃는 빛 | 구름 뒤에서는 1.0; 권운에는 ×0.5 |

## 제한과 세부 사항

- **굽기는 얼어 있다.** `bloxdCloudTexture` 는 팩이 로드될 때 (또는 코드가 바뀔 때) 텍셀마다 한 번 실행된다. 모든 종류의 움직임이나 변형 — 바람, 성장, 소실 — 은 *읽는 위치* 의 오프셋으로 만들어야 한다. 굽기에서는 `bloxdSeconds()` 를 비롯한 프레임 함수를 전혀 읽을 수 없다.
- **텍스처는 512 텍셀마다 반복된다.** 월드에는 `512 × scale` 블록짜리 타일이 보인다. 기본값인 텍셀당 6 블록이면 3,072 블록 — 대부분의 렌더 거리보다 멀다. scale 을 낮춘다면 지평선을 조심하라.
- **밸류 노이즈는 (1–2 텍셀 특징 외에는) 타일링되지 않는다.** `bloxdValueNoise2d` 와 `Lattice` 는 256 단위마다 반복된다. 512 텍셀 텍스처에서는 반 텍셀 축척만이 나누어떨어진다. 그보다 굵은 이음매는 `bloxdGradientNoise2dPeriodic` 에서 가져와야 한다.
- **`bloxdCloudSignedDistance` 는 텍셀로 양자화되어 있고** ±16 에서 잘린다. 가장자리는 약 2 텍셀에 걸쳐 부드러워진다. 더 넓은 반음영이 필요하면 거리가 아니라 연속 필드를 쓸 것.
- **cover 는 픽셀 단위이지 천체별이 아니다.** 별·태양·달을 함께 감광한다 — 구름 뒤에서는 정확히 원하는 결과지만, 태양을 숨기는 구멍으로 별을 보여 줄 수는 없다.
- **층은 평면 하나다.** 실제 구름에는 높이와 부피가 있다. 평면 하나는 자기 자신을 겹쳐 그릴 수 없다. 서로 다른 높이의 두 층 (C5 의 패턴을 다른 필드로 두 번) 이 주요 효과 — 층 사이의 시차, 그리고 날아오를 때 카메라 위에 남는 층 — 을 흉내 낸다.
- **light 훅은 텍스처를 읽고, 하늘은 둘 다 읽는다.** light 훅이 바람 오프셋을 빼먹거나 (또는 다른 값을 적용하면) 그림자는 구름과 어긋난다 — 반드시 하나의 공유 사상 함수를 통과시켜라.
- **액체 베리언트는 light 훅을 두 번 컴파일한다** (`BLOXD_ALPHA` / `BLOXD_SCENE_DEPTH` 유무 각각). `pack_sunlight` 는 어느 쪽에도 닿지 않으므로 가드 없이 어디서든 컴파일된다.

## 퍼포먼스 메모

- 굽기는 런타임에서 공짜다. 262,144 텍셀을, 한 번, 프레임 경로 밖에서 처리한다. 이곳에는 아낌없이 써도 된다 — 텍셀당 노이즈 호출 3 번도 나중에 비용이 되지 않는다.
- 하늘 경로가 뜨거운 부분이다. C2/C6 는 하늘 픽셀당 그래디언트 노이즈 평가 3 회 (각각 텍스처 읽기 약 1 회 + ALU) 에 부호 있는 거리 읽기 2 회가 든다. 1080p 하늘이라면 문제없다. 더 싸게 하려면 연속 필드를 버리고 텍스처 + 부호 있는 거리에서 피복을 끌어내라 (텍셀 양자화된 가장자리를 감수).
- light 훅은 조명이 켜진 프래그먼트 전부에서 돈다. `pack_sunlight` 는 텍스처 읽기 1–2 회와 약간의 ALU 다. `bloxdLit()` 가드가 조명이 꺼진 곳은 건너뛴다.
- `bloxdCloudSignedDistanceAhead` 는 마치를 싸게 만들려고 존재한다. `r` 을 반환한 텍셀에서 그 방향으로의 마치는 다음 `abs(r) − 1` 걸음을 건너뛸 수 있다 — 엔진이 제안하는 용도로는 태양을 향한 구름 그림자 마치, 바람 방향으로 가장 가까운 맑은 틈까지의 거리 찾기 등이 있다.

## 관련 문서

- [하늘·태양·달 레시피](sky.md) — 숨기고 다시 그리기, 형상, 별, cover 메커니즘
- [태양과 달](../internals/sun-and-moon.md) — 엔진 자신이 무엇을 그리는가
- [구름 텍스처 훅](../api/hooks.md) · [구름 읽기와 `bloxdSetCloudCover`](../api/functions.md) · [노이즈 함수](../api/functions.md)
- [리얼화의 두 유파](../guides/realism.md) · [퍼포먼스](../guides/performance.md)
