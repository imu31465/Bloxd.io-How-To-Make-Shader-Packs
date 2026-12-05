# 얼음 레시피

> 대상 API: 5 · 상태: Analyzed (「Ultra」 레퍼런스 팩 `preset_ultra` 에서 기법을 추출해 작성. 모든 코드 블록은 8개 베리언트 전부에서 WGSL 검증기를 통과 — 실기기 검증은 아직)

엔진은 얼음을 다른 블록과 똑같이 비춘다. 팩이 더할 수 있는 것: 하프 벡터에서 나오는 **방향성 반광 (sheen)**, **고정된 텍셀 위에서 몇 초씩 통째로 켜지는** 글린트 (기어다니는 반짝임이 아니라), 그리고 밝은 얼음을 하얀 플라스틱이 아니라 창백하고 짙은 언 물로 읽히게 만드는 하얘짐. 레퍼런스 팩은 반투명 `ice` 텍스처만 특별히 다루고 `ice_brick` (불투명 블록) 은 평범한 조명으로 남겨 둔다 — 둘 다 [텍스처 카탈로그](../api/texture-catalog.md)에 `bloxdTextureIdIce` / `bloxdTextureIdIceBrick` 로 있다.

여기의 모든 것은 terrain light 훅 작업이다: 얼음은 블록이므로 그 훅은 `textureId` 로 분기하는 terrain 훅이다.

## I1. 얼음 텍스처로 분기하기

**효과.** 반투명 얼음 블록에만 얼음 전용 셰이딩, 나머지는 그대로 둔다.

```wgsl
fn bloxdTerrainLight(surface: BloxdSurface, light: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(surface, light);
    if (light.textureId == bloxdTextureIdIce) {
        // ice-specific colour (the sections below fill this in)
        out.colour *= vec3f(0.808, 1.036, 0.944);
    }
    return out;
}
```

**제약.** `textureId` 는 **대부분의 모델 면에서 0**이다 (모델 소유 텍스처) — 모델 훅은 이것으로 분기하면 안 된다; terrain 훅은 아틀라스 id 를 본다. `ice_brick` 은 *다른* 텍스처이고 일부러 특별 취급하지 않는다: 불투명하고, 얼음처럼 비춰진 불투명 벽돌은 밤에 빛날 것이다. 이름 상수로 비교할 것, 숫자로는 절대 ([텍스처 레지스트리 작동 방식](../internals/texture-registry.md)).

## I2. 얼음 면 라이팅: 배율이 아니라 곡선

**효과.** 유리질의, 방향 의존적인 외관을 유지하는 얼음: 햇빛 받는 면은 밝되 *선형보다 빠르게* 어두워진다 — 게임의 directional 항 위에 거듭제곱 곡선을 얹고 환경광에 배율을 곱한 것.

**수학적 원리.** 엔진의 `directional` (합산 Lambert) 은 선형으로 반응한다; 1 미만의 거듭제곱을 하면 (`pow(directional, 0.876)`) 중간 대역이 *뜬다* — 「태양을 향함」과 「측면으로 삐딱함」 사이의 면은 보이고, 삐딱한 면은 여전히 떨어진다. 레퍼런스는 곡선과 게인이 독립적인 다이얼이 되도록 먼저 고정 면광을 곱하고 (`0.483 · directional^0.876`), 안쪽 면이 회색으로 죽지 않게 환경광을 1.18 배한다.

```wgsl
const packIceFaceLight = 0.483;   // directional light on ice: this
const packIceFaceCurve = 0.876;   // times it, raised to this power
const packIceAmbient = 1.179;     // ambient light times this
const packIceTint = vec3f(0.808, 1.036, 0.944);

fn bloxdTerrainLight(surface: BloxdSurface, light: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(surface, light);
    if (light.textureId == bloxdTextureIdIce && bloxdLit()) {
        var faces = light;
        faces.directional = packIceFaceLight
            * pow(max(light.directional, 1e-6), packIceFaceCurve);
        faces.ambient = light.ambient * packIceAmbient;
        // Re-light the albedo with the rebuilt face terms (engine path).
        out.colour = surface.colour * packIceTint
            * saturate(faces.ambient + faces.directional * faces.diffuse
                + faces.emissive);
        out.colour = bloxdApplyFog(out.colour, light);
    }
    return out;
}
```

**튜닝.** `packIceFaceLight` 은 전체 밝기 (0.4–0.6); `packIceFaceCurve` 는 감쇠 모양 — 1.0 은 게임 자신의 선형 응답, 낮게 (0.8–0.9) 하면 더 유리질, 높게 (1.1–1.3) 하면 돌처럼 단단해진다. 이 세 숫자는 레퍼런스 팩이 *자기* 그레이딩에 맞춘 보정값이다 ([라이팅 레시피](lighting.md)의 L7); 자기 그레이딩을 마친 뒤 다시 조정할 것.

**증상과 해결.** 정오인데 얼음이 어둡다: 그레이딩이 두 번 곱해진 것이다 — 면 라이팅 *이나* 엔진 기본값 중 하나만 적용할 것 (레퍼런스는 `surface.colour` 에서 다시 만들며, 얼음에 한해서만 `litColour` 를 버린다). `max(directional, 1e-6)` 은 중요하다: 0 의 분수 거듭제곱 `pow` 는 애매한 영역이라 어떤 드라이버는 0 으로, 다른 드라이버는 NaN 으로 취급한다.

## I3. 넓은 반광

**효과.** 걸어 다니면 얼음 위를 가로지르는 부드러운 하이라이트 — 스페큘러 로브의 넓은 사촌으로, 얼음 프래그먼트 전부에서 돌릴 만큼 싸고 안정적이다.

**수학적 원리.** Blinn 하프 벡터 방향 — `dot(normal, normalize(toEye + sunDir))` — 에 *낮은* 거듭제곱 (4), 그리고 세 갈래 게이트: 태양이 떠 있다 (`smoothstep(0, 0.2, sun.y)`), 하늘이 열려 있다 (`smoothstep(0.45, 0.98, skyLight)`), (실제 그림자가 있는 경우) 프래그먼트가 그림자 밖에 있다. 반광은 태양 자신의 틴트가 아니라 **엔진의 skyLightColour** 를 쓰므로, 게임 (또는 다른 팩의 하늘) 이 보여 주는 하늘이 무엇이든 그것을 따라간다.

```wgsl
const packIceSheen = 0.1377;      // the sun's sheen strength
const packIceSheenFocus = 4.0;    // higher is narrower

fn bloxdTerrainLight(surface: BloxdSurface, light: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(surface, light);
    if (light.textureId == bloxdTextureIdIce && bloxdLit()) {
        let sunDirection = bloxdSunDirection();
        let eye = bloxdEyePosition();
        let halfway = normalize(eye - light.position) + sunDirection;
        let facing = saturate(dot(light.normal, halfway)
            / max(length(halfway), 1e-4));
        let shown = smoothstep(0.0, 0.2, sunDirection.y)
            * smoothstep(0.45, 0.98, light.skyLight);
        // Sunlit: with real shadows, multiply by bloxdShadow() here (I4).
        out.colour += light.skyLightColour * shown * packIceSheen
            * pow(facing, packIceSheenFocus);
        out.colour = bloxdApplyFog(out.colour, light);
    }
    return out;
}
```

**튜닝.** `packIceSheenFocus` 2–8: 낮으면 반광으로, 높으면 스팟으로 읽힌다. 반광 색: `skyLightColour` 는 하늘을 따른다; 황금빛 저녁 얼음을 원하면 태양 틴트 (`sunColour` 스타일, [물 레시피 W6](water.md) 참조) 로 바꿀 것.

## I4. 안정적인 월드 텍셀 글린트

**효과.** 이 페이지의 핵심: *얼음에게 속한* 반짝임 — 글린트 하나하나가 고정된 텍셀 하나에 살고, 5–10 초마다 잠깐 완전히 켜졌다가 쉰다. 면 전체가 반짝이되, 기어가는 픽셀은 없다.

**수학적 원리.** 네 개의 생각, 전부 같은 3D 해시에서 나온다.

1. **월드 안정 텍셀 항등성** — `floor(position·8 − normal·0.5)` 은 면 바로 안쪽의 텍셀; `+ renderOffset·8` 이 그것을 월드 좌표로 옮겨, 서 있는 곳이 어디든 같은 얼음 결정이 같은 무작위값을 유지하게 한다. (`− normal·0.5` 바이어스는 경계 픽셀이 두 텍셀의 해시 사이에서 뒤집히지 않게 한다 — [물 레시피 W8](water.md) 참조.)
2. **텍셀 단위 평가** — 하이라이트를 프래그먼트 위치가 아니라 **텍셀의 중심**에서 평가한다. 그러면 텍셀 전체가 하나로서 빛을 향하거나 향하지 않는다: 그것이 「글린트 치는 텍셀」과 픽셀 단위 반짝임의 차이다.
3. **희소 뽑기** — `random.z >= 1 − share·highlight`: *하이라이트 안쪽* 텍셀 중 일부만 후보가 되어, 태양의 반사 경로는 촘촘하게 반짝이고 얼음의 나머지는 조용히 있는다.
4. **듀티 사이클 점멸** — 감김 안전한 시간당 주기 (`hourCycle`, [수학 도구 상자](math.md)) 에 *텍셀별* 무작위 주기 (5–10 초) 와 위상; 글린트는 자기 주기의 고정 비율만큼 켜진다. 그리고 하얘짐 양은 *네 번째* 무작위값이다 — 훨씬 위에 있는 텍셀 (`texel + (0, 1048576, 0)`) 에서 해시해서, 다른 해시 설계 없이 첫 세 값과 무관하게 만든다.

```wgsl
fn pack_hashCell(cell: vec3i) -> vec3f {
    // PCG3D (Jarzynski & Olano, "Hash Functions for GPU Rendering"):
    // three random values per whole-number cell.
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
// 0-1 through a cycle that runs a whole number of times per hour, so
// bloxdSeconds()'s 3600 s wrap never jumps.
fn pack_hourCycle(cyclesPerHour: f32, offset: f32) -> f32 {
    let hour = (bloxdSeconds() % 3600.0) / 3600.0;
    return fract(hour * floor(cyclesPerHour) + offset);
}

const packBlockTexels = 8.0;      // texels along a block's texture
const packIceGlintShare = 0.34;   // share of texels that can glint
const packIceGlintFocus = 4.0;    // highlight tightness for the picking
const packIceGlintFloor = 0.4;    // wider floor so edges get candidates
const packIceGlintOn = 0.15;      // share of its 5-10 s cycle a glint is on
const packIceGlintColour = vec3f(0.92, 1.0, 1.0);

// How much this texel glints right now (0 or a whitening amount).
fn pack_iceGlint(light: BloxdLightIn, sunlit: f32) -> f32 {
    let sunDirection = bloxdSunDirection();
    let eye = bloxdEyePosition();

    // World-stable texel identity.
    let texel = floor(light.position * packBlockTexels - light.normal * 0.5);
    let worldTexel = vec3i(texel) + bloxdRenderOffset() * i32(packBlockTexels);
    let random = pack_hashCell(worldTexel);

    // The highlight at the texel's centre, so it glints or doesn't as a whole.
    let centre = (texel + 0.5 + light.normal * 0.5) / packBlockTexels;
    let centreHalfway = normalize(eye - centre) + sunDirection;
    let centreFacing = saturate(dot(light.normal, centreHalfway)
        / max(length(centreHalfway), 1e-4));
    let highlight = max(pow(centreFacing, packIceGlintFocus),
        centreFacing * packIceGlintFloor);

    // Sparse candidates inside the highlight, each on its own 5-10 s cycle.
    let picked = random.z >= 1.0 - packIceGlintShare * highlight;
    let cycle = pack_hourCycle(360.0 + random.x * 360.0, random.y);
    let on = picked && cycle < packIceGlintOn;
    if (!on) {
        return 0.0;
    }

    // A fourth random value: the hash of a texel far above.
    let whiteness = pack_hashCell(worldTexel + vec3i(0, 1048576, 0)).x;
    let shown = smoothstep(0.0, 0.2, sunDirection.y)
        * smoothstep(0.45, 0.98, light.skyLight) * sunlit;
    return shown * whiteness;
}

fn bloxdTerrainLight(surface: BloxdSurface, light: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(surface, light);
    if (light.textureId == bloxdTextureIdIce && bloxdLit()) {
        let glint = pack_iceGlint(light, 1.0);
        // The glint colour: ice tinted towards its own pale colour.
        out.colour = mix(surface.colour * vec3f(0.808, 1.036, 0.944),
            packIceGlintColour * max(surface.colour.r,
                max(surface.colour.g, surface.colour.b)), glint);
        out.colour = bloxdApplyFog(out.colour, light);
    }
    return out;
}
```

**튜닝.** `packIceGlintShare` 0.2–0.5 와 `packIceGlintOn` 0.1–0.25: 더 많은 텍셀을 더 오래, 아니면 더 적고 더 밝게 — 후자가 더 차갑게 읽힌다. 주기 폭 `360 + random·360` 은 5–10 초 주기를 준다; 더 느긋한 얼음에는 넓힐 것. `1048576` 오프셋은 서로 다른 정수라면 무엇이든 된다 — 자세한 것은 [솔트 셀](math.md) 참조. 먼 셀은 만약을 위한 것일 뿐이다.

**증상과 해결.**
- **글린트가 카메라와 함께 기어간다** — `bloxdRenderOffset()·8` 없이 렌더 텍셀을 해시했다.
- **한 텍셀 안에서 글린트가 반짝인다** — 텍셀 중심 대신 프래그먼트에서 `facing` 을 평가했다.
- **모든 텍셀이 동시에 깜빡인다** — 주기를 하나 공유했다; 주기와 위상 모두 텍셀 자신의 해시에서 와야 한다.
- **지붕 아래 / 밤에도 글린트가 있다** — `shown` 게이트 (태양 높이, skyLight, 그림자) 가 빠졌다.
- **반짝이는 대신 하이라이트 전체가 켜진다** — `picked` 가 항상 참이다: share 는 *하이라이트* 에 곱해진다 (`share·highlight`), 그래서 후보는 주로 그 안쪽에 생긴다.

**퍼포먼스.** 얼음 프래그먼트당 PCG3D 1회 (하얘짐용 두 번째는 `on` 인 텍셀에서만) 와 `pow` 1회. 공짜는 아니지만 한정되어 있다: 시야 거리 밖에서 게이트해서 끌 것, 그리고 `textureId == ice` 가 이미 세계의 대부분을 걸러 낸다는 점을 기억하라.

## I5. AO 를 보존하는 글린트와 밝기 하얘짐

**효과.** 통합의 두 문제를 푼다: 구석을 밝히는 대신 *구석으로 어두워지는* 글린트 (앰비언트 오클루전 보존), 그리고 하얀 플라스틱으로 클리핑되는 대신 **창백하고 채도 낮은** — 다져진 눈 같은 — 얼음이 되는 밝은 얼음.

**수학적 원리.** 앰비언트 오클루전은 `surface.colour` 안에 산다 (texture × tint × AO 이다). 얼음 텍셀은 AO *이전에* 거의 흰색 (피크 0.97–1) 이므로 AO 는 낮아진 피크로 나타난다 — 즉, 글린트 색을 텍셀 자신의 피크 채널 (`peak(colour)`) 로 축척하고 (깊이를 더하려고 면의 directional 항에 거듭제곱 곡선까지 얹어) 오클루전을 유지한다. 하얘짐: 「낮 실외에서라면 얼마나 밝을까」를 `skyLight = 1` 로 다시 셰이딩해서 판정하고 (그래서 동굴에서도 밤에도 판정이 같다), 밝기 범위에서 `vec3f(peak)` 를 향한 믹스로 `smoothstep` 한다 — *세 채널이 같다*는 의미의 회색이고, 이것은 하얗게 채도가 죽은 것이 아니라 창백함으로 읽힌다.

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
fn pack_hourCycle(cyclesPerHour: f32, offset: f32) -> f32 {
    let hour = (bloxdSeconds() % 3600.0) / 3600.0;
    return fract(hour * floor(cyclesPerHour) + offset);
}
fn pack_peak(colour: vec3f) -> f32 {
    return max(colour.r, max(colour.g, colour.b));
}

const packBlockTexels = 8.0;
const packTopFaceLight = 0.9;      // the game's directional light on top faces
const packIceGlintShare = 0.34;
const packIceGlintFocus = 4.0;
const packIceGlintFloor = 0.4;
const packIceGlintOn = 0.15;
const packIceGlintCurve = 0.735;   // glints dim on dim faces: a power
const packIceTint = vec3f(0.808, 1.036, 0.944);
const packIceGlintColour = vec3f(0.92, 1.0, 1.0);
const packIcePaleFrom = 0.928;     // paler from this brightness
const packIcePaleTo = 1.031;       // fully by this
const packIcePale = 0.346;         // this far towards grey
const packIceSheen = 0.1377;
const packIceSheenFocus = 4.0;
const packIceSheenLift = 0.469;    // sheen brightens by it times this
const packIceSheenPale = 2.583;    // and pales by it times this

fn pack_iceGlintAmount(light: BloxdLightIn) -> f32 {
    let sunDirection = bloxdSunDirection();
    let eye = bloxdEyePosition();
    let texel = floor(light.position * packBlockTexels - light.normal * 0.5);
    let worldTexel = vec3i(texel) + bloxdRenderOffset() * i32(packBlockTexels);
    let random = pack_hashCell(worldTexel);
    let centre = (texel + 0.5 + light.normal * 0.5) / packBlockTexels;
    let centreHalfway = normalize(eye - centre) + sunDirection;
    let centreFacing = saturate(dot(light.normal, centreHalfway)
        / max(length(centreHalfway), 1e-4));
    let highlight = max(pow(centreFacing, packIceGlintFocus),
        centreFacing * packIceGlintFloor);
    let picked = random.z >= 1.0 - packIceGlintShare * highlight;
    let cycle = pack_hourCycle(360.0 + random.x * 360.0, random.y);
    if (!(picked && cycle < packIceGlintOn)) {
        return 0.0;
    }
    let whiteness = pack_hashCell(worldTexel + vec3i(0, 1048576, 0)).x;
    return smoothstep(0.0, 0.2, sunDirection.y)
        * smoothstep(0.45, 0.98, light.skyLight) * whiteness;
}

fn bloxdTerrainLight(surface: BloxdSurface, light: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(surface, light);
    if (light.textureId == bloxdTextureIdIce && bloxdLit()) {
        // 1. The sheen (I3), and the glint amount (I4).
        let sunDirection = bloxdSunDirection();
        let eye = bloxdEyePosition();
        let halfway = normalize(eye - light.position) + sunDirection;
        let facing = saturate(dot(light.normal, halfway)
            / max(length(halfway), 1e-4));
        let shown = smoothstep(0.0, 0.2, sunDirection.y)
            * smoothstep(0.45, 0.98, light.skyLight);
        let sheen = light.skyLightColour * shown * packIceSheen
            * pow(facing, packIceSheenFocus);
        let glint = pack_iceGlintAmount(light);

        // 2. AO-preserving glints: dim with the face's own light. Ice texels'
        // brightest channel is 0.97-1 before AO, so scaling the glint colour
        // by it keeps the occlusion.
        let faceLit = pow(saturate(light.directional / packTopFaceLight),
            packIceGlintCurve);
        let glinted = mix(surface.colour * packIceTint,
            packIceGlintColour * pack_peak(surface.colour), glint * faceLit);

        // 3. Paler where brightest, judged outdoors by day (so the judgement
        // is the same anywhere), and in the sheen.
        let lift = sheen * packIceSheenLift;
        var outdoors = light;
        outdoors.skyLight = 1.0;
        let outdoorPeak = pack_peak(glinted * saturate(
            outdoors.ambient * 1.179 + outdoors.directional
            * outdoors.diffuse) + lift);
        let edge = smoothstep(packIcePaleFrom, packIcePaleTo, outdoorPeak)
            * packIcePale;

        // 4. Light, then whiten past the peak.
        var faces = light;
        faces.directional = 0.483 * pow(max(light.directional, 1e-6), 0.876);
        faces.ambient = light.ambient * 1.179;
        let lit = glinted * saturate(faces.ambient
            + faces.directional * faces.diffuse + faces.emissive) + lift;
        let pale = saturate(edge + pack_peak(sheen) * packIceSheenPale);
        var colour = mix(lit, vec3f(pack_peak(lit)), pale);
        out.colour = bloxdApplyFog(colour, light);
    }
    return out;
}
```

(레퍼런스는 3 단계와 4 단계 사이에 자신의 `faceShade`/`grade` 체인을 적용한다 — 그림자와 그레이딩을 갖춘 완전한 통합은 [라이팅 레시피](lighting.md)에 있다; 위 블록은 얼음 고유의 정수만 담은 자립적인 코드다.)

**튜닝.** `packIcePaleFrom/To` 는 「밝지만 클리핑은 아닌」 범위를 끼운다 — 0.9→1.05 는 거의 흰 텍셀만 하얘게; 0.5→0.8 은 블록의 절반을 하얗게 (슬러시). `packIcePale` 은 믹스 양이다: 0.3 은 은은하게, 0.7 은 눈밭. `packIceGlintCurve` 0.6–0.9: 구석이 글린트를 얼마나 삼키는가.

**증상과 해결.**
- **하얀 플라스틱 같은 얼음** — RGB 를 균일하게 클램프하거나 축척했다; 수정은 바로 `vec3f(peak)` 를 향한 `mix` 다: 채널을 같게, 원래 피크를 넘지 않게.
- **글린트가 어두운 구석을 밝힌다** — `faceLit` 축척이 빠졌거나 `directional` (면 의존) 대신 `ambient` (평평) 으로 계산했다.
- **낮이 바뀔 때 하얘짐이 깜빡인다** — 밝기 판정은 *구조적으로 낮 실외* 여야 한다 (`skyLight = 1` 트릭), 살아 있는 라이트에서 읽으면 안 된다.

## 퍼포먼스 메모

- 프래그먼트당 비용은 전부 해시와 `pow` 다 — 텍스처 읽기는 없다. 무거운 부분 (글린트 해시) 은 `textureId == ice` 면에서만 돈다.
- 두 번째 해시 (`whiteness`) 는 글린트가 `on` 일 때만 돈다 — 조기 탈출 안쪽에 둘 것.
- 하얘짐의 재셰이딩 (`outdoors`) 은 같은 `light` 구조체를 재사용한다; API 호출이 아니라 산술이다.

## 관련 문서

- [라이팅 레시피](lighting.md) — 얼음이 끼워 들어가는 면 셰이딩·그레이딩 체인
- [물 레시피](water.md) — 물 위의 텍셀 안정 글린트, 같은 해시 가족
- [수학 도구 상자](math.md) — `pack_hashCell` (PCG3D), `hourCycle`, `peak`
- [텍스처 레지스트리 작동 방식](../internals/texture-registry.md) — 이름 붙은 텍스처 상수
