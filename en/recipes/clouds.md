# Cloud recipes

> Target API: 5 · Status: Analyzed (written against the v5 header; every code block passes a WGSL validator in all 8 variants and was rendered in an offline WebGPU harness — not yet verified on device)

The engine does not draw clouds. It gives you a **512×512 cloud texture** your pack bakes once, three functions to read it back with, and `bloxdSetCloudCover` to hide the native sun, moon and stars behind whatever you paint. Real-looking clouds are then entirely your sky hook's job — this page is the playbook, from a first readable cloud to a full drifting, shaded, shadow-casting sky.

## How the pieces fit

| Piece | What it does | Rules |
|---|---|---|
| `bloxdCloudTexture` hook | bakes the texture, one `f32` per texel, `> 0` = "cloud" | runs once per texel outside any draw: noise yes; accessors, derivatives, `discard`, frame functions (`bloxdSeconds`, …) and `bloxdWorldPosition` no |
| `bloxdCloudTexel(texel)` | reads the baked value (wraps every 512) | needs the bake hook; callable wherever the pack runs |
| `bloxdCloudSignedDistance(texel)` | signed Chebyshev distance in texels to the nearest opposite kind: −1…−16 inside cloud, +1…+16 outside, ±1 across an edge | one read; "0 means the engine couldn't work it out" |
| `bloxdCloudSignedDistanceAhead(texel, direction)` | the same, counting only texels ahead — a march that way can skip its next `abs(r) − 1` steps | for marches across the texture |
| `bloxdSetCloudCover(cover)` | per sky pixel: how much of it is "covered" (0 clear, 1 covered); the stars, sun and moon show only through the share left clear | Sky hook only; the last call counts |

The pattern that makes it all cohere: **one field, three places.**

1. **The bake** thresholds the field into the texture — its signed distance is what the engine precomputes for you.
2. **The sky hook** paints the clouds, reading the texture (and, for smooth edges, re-evaluating the same noise continuously — it is deterministic).
3. **The light hooks** read the same texture with the same world→texel mapping, so terrain shadows sit exactly under the clouds.

Because the bake happens once (when the pack loads or its code changes), all motion — wind, morphing — comes from *where you read*, never from rebaking.

> The sun/moon/star recipes and the cover mechanism are explained in [Sky, sun and moon recipes](sky.md); this page uses `bloxdSetCloudCover` to make the native bodies hide behind clouds.

## C1. Basic clouds

The minimum that still reads as "clouds": one periodic-noise call baked into the texture, painted on a flat layer above the camera, opaque enough to hide the native sun behind it.

```wgsl
// --- the bake: thresholded periodic noise ------------------------------
// Gradient noise 2D periodic tiles exactly every period; with p scaled so
// one period spans 512 texels, the texture is seamless.
fn bloxdCloudTexture(texel: vec2i) -> f32 {
    let p = vec2f(texel) * (16.0 / 512.0);          // 16 noise cells across the texture
    let n = bloxdGradientNoise2dPeriodic(p, vec2f(16.0), vec2i(0, 0));
    return select(-1.0, 1.0, n.x > 0.60);
}

// --- the sky: paint the pattern on a flat layer ------------------------
const packCloudHeight = 192.0;   // world Y of the layer
const packCloudScale = 8.0;      // blocks per texel (pattern repeats every 4096 blocks)

fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    var out = bloxdDefaultSkyLight(sky);
    // Only where the layer is above the camera and in front of us.
    if (sky.direction.y > 0.02) {
        let cam = bloxdWorldPosition(bloxdEyePosition());
        let t = (packCloudHeight - cam.y) / sky.direction.y;
        let hit = cam.xz + sky.direction.xz * t;
        let texel = vec2i(hit / packCloudScale);
        if (bloxdCloudTexel(texel) > 0.0) {
            // Opaque enough to hide the native sun, moon and stars behind it.
            bloxdSetCloudCover(0.95);
            out.colour = vec3f(0.97, 0.97, 0.99);
        }
    }
    return out;
}
```

Two things make this look right, and they are the same two things every cloud layer needs:

- **A plane, not a dome.** Intersecting the view ray with a flat layer at height `packCloudHeight` gives perspective for free: clouds compress toward the horizon, and moving the camera moves them with correct parallax.
- **A world-anchored mapping.** `hit` is in world blocks, so the cloud pattern is fixed to the world (`bloxdWorldPosition(bloxdEyePosition())` is the camera's world position; frame functions are fine in the Sky hook — the "no frame functions" rule is the bake's).

## C2. Realistic cumulus

The upgrade: multi-scale noise for organic puffs, the field re-evaluated continuously for smooth (non-blocky) edges, the baked texture's signed distance for interior shading, and a sun-side sample so cloud edges face the light. This is the recipe to steal from.

```wgsl
const packCloudHeight = 192.0;   // world Y of the layer
const packCloudScale = 6.0;      // blocks per texel: the pattern spans 512 * 6 = 3072 blocks
const packCloudThreshold = 0.60;

// The cloud field: > packCloudThreshold is cloud. Three octaves of tiling
// periodic noise. Scaling p by 2 halves the feature size; every period
// divides its octave's range across the texture, so all three tile exactly.
fn pack_cloudField(p: vec2f) -> f32 {
    // p maps the texture to [0, 16); one p unit = 16 texels = 96 blocks.
    let region = bloxdGradientNoise2dPeriodic(p * 0.5, vec2f(8.0), vec2i(0, 0));     // patches: ~45 texels
    let puff = bloxdGradientNoise2dPeriodic(p, vec2f(16.0), vec2i(40, 40));          // puffs: ~22 texels
    let detail = bloxdGradientNoise2dPeriodic(p * 2.0, vec2f(32.0), vec2i(120, 120)); // grain: ~11 texels
    let patchMask = smoothstep(0.40, 0.62, region.x);
    return puff.x * mix(0.84, 1.10, patchMask) + 0.15 * (detail.x - 0.5);
}

// World XZ -> continuous noise coordinates (one p unit = 512 * scale / 16 blocks).
fn pack_cloudCoords(worldXZ: vec2f) -> vec2f {
    return worldXZ / vec2f(packCloudScale * 16.0);
}

// --- the bake: the same field, thresholded into the texture ------------
fn bloxdCloudTexture(texel: vec2i) -> f32 {
    let p = vec2f(texel) / vec2f(f32(bloxdCloudTextureSize)) * vec2f(16.0);
    return select(-1.0, 1.0, pack_cloudField(p) > packCloudThreshold);
}

// --- the sky: soft cumulus with sun-side lighting ----------------------
fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    var out = bloxdDefaultSkyLight(sky);
    let sunLen = length(bloxdSunDirection());
    let horizonFade = smoothstep(0.02, 0.14, sky.direction.y);
    if (horizonFade <= 0.0) { return out; }

    let cam = bloxdWorldPosition(bloxdEyePosition());
    let t = (packCloudHeight - cam.y) / sky.direction.y;
    let hit = cam.xz + sky.direction.xz * t;

    // 1. Smooth coverage from the continuous field (no texel stair-steps).
    let v = pack_cloudField(pack_cloudCoords(hit));
    let coverage = smoothstep(packCloudThreshold, packCloudThreshold + 0.07, v);

    // 2. Interior shading from the baked texture's signed distance.
    let texel = vec2i(hit / packCloudScale);
    let d = bloxdCloudSignedDistance(texel);          // -16..-1 inside, +1..+16 outside
    let depth = clamp(-d, 0.0, 16.0);                 // 1 at the edge, 16+ deep inside

    // 3. Sun-side lighting: is the texel toward the sun clear?
    var sunFacing = 0.5;
    if (sunLen > 0.0) {
        let sunDir = bloxdSunDirection() / sunLen;
        let sunAz = normalize(vec2f(sunDir.x, sunDir.z) + vec2f(1e-5, 0.0));
        let dLit = bloxdCloudSignedDistance(texel + vec2i(sunAz * vec2f(6.0 / packCloudScale)));
        sunFacing = select(1.0, 0.0, dLit < 0.0);
    }

    // 4. Colour: bright sunlit edges, blue-grey bases, warm when the sun is low.
    let sunY = select(0.0, bloxdSunDirection().y / sunLen, sunLen > 0.0);
    let lowness = 1.0 - clamp(sunY * 3.0, 0.0, 1.0);
    let lit = mix(0.72, 1.02, sunFacing);
    let core = mix(1.0, 0.80, smoothstep(3.0, 14.0, depth));
    var cloudColour = vec3f(0.99, 0.99, 1.00) * (lit * core);
    cloudColour = mix(cloudColour, cloudColour * vec3f(1.05, 0.75, 0.55), lowness * 0.6);

    // 5. Compose, and let the native sun, moon and stars show only through gaps.
    let alpha = coverage * horizonFade;
    out.colour = mix(out.colour, cloudColour, alpha);
    bloxdSetCloudCover(alpha);
    return out;
}
```

Why it works, piece by piece:

- **Seamless tiling.** The texture must repeat every 512 texels or you get a seam every `512 × scale` blocks. Two rules: with the texture mapped to `p ∈ [0, 16)`, every `bloxdGradientNoise2dPeriodic` period must divide its octave's range (8 divides 8, 16 divides 16, 32 divides 32 — where the octave reads `p * 2`, its range is 32); and `bloxdValueNoise2d`/`Lattice` only tile at half-texel scale (features of 1–2 texels), so anything coarser must use the periodic gradient noise.
- **Feature size is the p-scale, not the period.** One p unit is `512 × scale / 16` blocks; a gradient-noise feature is ~0.7 p units. The period only sets how many repeats fit in the texture. To go one octave finer, multiply `p` (and the period) by 2 — do not just raise the period.
- **Seeds must be unrelated.** For periods up to 64, seeds at least twice the larger period apart (mod 256) give unrelated noise; closer seeds can give shifted copies. `(0,0)`, `(40,40)`, `(120,120)` above are mutually safe.
- **The threshold dials coverage.** Gradient noise is centred on 0.5 and mostly within 0.2–0.8, so thresholds in 0.55–0.66 sweep coverage from ~40% down to scattered puffs. `packCloudThreshold + 0.07` is the edge feather.
- **Cover follows alpha.** Passing the paint's alpha to `bloxdSetCloudCover` makes the native sun fade behind thin cloud and vanish behind thick — the single biggest realism win in the whole sky.

## C3. Thin cirrus streaks

Anisotropic noise — squeezed along one axis, stretched along the other — plus a higher layer and a lower alpha. Swap the field and paint; everything else is C2.

```wgsl
const packCirrusHeight = 320.0;
const packCirrusScale = 5.0;      // blocks per texel: the pattern spans 2560 blocks

// Streaks: p.x squeezed, p.y stretched. The period (8, 64) divides the
// texture's span at those scales, so it tiles.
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

    // Thin, feathered coverage: never fully opaque.
    let v = pack_cirrusField(pack_cirrusCoords(hit));
    let coverage = smoothstep(0.60, 0.78, v) * 0.55;

    // Faint brightness at the thin fringes (signed distance), no heavy shading.
    let texel = vec2i(hit / packCirrusScale);
    let d = bloxdCloudSignedDistance(texel);
    let thin = 1.0 - smoothstep(1.0, 8.0, -d);      // brighter at the fringes

    let colour = mix(vec3f(0.96, 0.97, 1.00), vec3f(1.0), thin * 0.4);
    let alpha = coverage * horizonFade;
    out.colour = mix(out.colour, colour, alpha);
    // Cirrus is thin: keep only a little cover (the sun still glows through).
    bloxdSetCloudCover(alpha * 0.5);
    return out;
}
```

## C4. Shading: sun-side lighting, silver linings, blue-grey bases

C2's shading pushed further, as a complete drop-in Sky hook (same field and bake as C2 — swap only the hook to see the difference). The three ingredients map one-to-one onto `bloxdCloudSignedDistance`:

- **depth** (`-d`, 1 at the edge, 16+ deep in) — bases go blue-grey as thickness grows;
- **the sun-side sample** (`d` at `texel + step` toward the sun's azimuth) — edges whose sun side is clear are lit;
- **silver lining** — depth near zero *on* a sun-facing edge: the rim glow.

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

    // Shading inputs.
    let d = bloxdCloudSignedDistance(texel);              // -16..-1 inside
    let depth = clamp(-d, 0.0, 16.0);                     // 1 at the edge
    var sunAz = vec2f(1.0, 0.0);
    var sunUp = 1.0;
    if (sunLen > 0.0) {
        let sunDir = bloxdSunDirection() / sunLen;
        sunAz = normalize(vec2f(sunDir.x, sunDir.z) + vec2f(1e-5, 0.0));
        sunUp = sunDir.y;
    }

    // 1. Sun-side lighting: the texel toward the sun.
    let step = vec2i(sunAz * vec2f(6.0 / packCloudScale));
    let dLit = bloxdCloudSignedDistance(texel + step);
    let sunFacing = select(1.0, 0.0, dLit < 0.0);
    // 2. Silver lining: just inside the sun-facing edge.
    let silver = sunFacing * (1.0 - smoothstep(0.0, 4.0, depth));
    // 3. Blue-grey bases: darker the deeper and the higher the sun (thicker look).
    let base = mix(1.0, 0.72, smoothstep(2.0, 16.0, depth) * clamp(sunUp * 2.0, 0.0, 1.0));
    // 4. Distance haze: clouds melt into the horizon band.
    let haze = horizonFade;

    var shade = mix(base, 1.04, sunFacing * 0.5);
    var cloudColour = vec3f(0.99, 0.99, 1.00) * shade;
    cloudColour += vec3f(1.00, 0.97, 0.88) * silver * 0.35;          // warm rim light
    cloudColour = mix(cloudColour, out.colour, (1.0 - haze) * 0.6);  // haze toward the horizon

    let alpha = coverage * haze;
    out.colour = mix(out.colour, cloudColour, alpha);
    bloxdSetCloudCover(alpha);
    return out;
}
```

> The `6.0 / packCloudScale` step is "look ~6 blocks toward the sun" — one texel at the default scale. A bigger step lights thicker slabs; two samples at ±step give a softer, two-tone shading.

## C5. Moving clouds and their shadows

The texture is baked once, so motion is *where you read it*. Two rules keep the sky and the ground in sync:

- **One shared mapping function.** `pack_cloudTexelAt(worldXZ)` applies the wind offset; the sky hook and every light hook call it, so a shadow always sits under the cloud that casts it.
- **Offset against the wind.** Reading at `worldXZ - wind × t` makes the pattern travel *with* the wind.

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

// Wind: 4 blocks/s along +x, 1 block/s along +z. The one shared mapping
// every hook reads through.
fn pack_cloudTexelAt(worldXZ: vec2f) -> vec2i {
    let wind = vec2f(4.0, 1.0) * bloxdSeconds();
    return vec2i((worldXZ - wind) / vec2f(packCloudScale));
}

fn bloxdCloudTexture(texel: vec2i) -> f32 {
    let p = vec2f(texel) / vec2f(f32(bloxdCloudTextureSize)) * vec2f(16.0);
    return select(-1.0, 1.0, pack_cloudField(p) > packCloudThreshold);
}

// --- the sky: the pattern now drifts with the wind ---------------------
fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    var out = bloxdDefaultSkyLight(sky);
    let horizonFade = smoothstep(0.02, 0.14, sky.direction.y);
    if (horizonFade <= 0.0) { return out; }

    let cam = bloxdWorldPosition(bloxdEyePosition());
    let t = (packCloudHeight - cam.y) / sky.direction.y;
    let hit = cam.xz + sky.direction.xz * t;

    // The continuous field also evaluates at the drifted position.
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

// --- the terrain: shadows that match the clouds above ------------------
// How lit a world point is: 1 in sunlight, less under cloud.
fn pack_sunlight(worldPos: vec3f) -> f32 {
    let sunLen = length(bloxdSunDirection());
    if (sunLen <= 0.0) { return 1.0; }
    let sunDir = bloxdSunDirection() / sunLen;
    if (sunDir.y <= 0.05) { return 1.0; }               // sun too low for cloud shadows
    // Where the sun's ray through this point crosses the cloud layer.
    let t = (packCloudHeight - worldPos.y) / sunDir.y;
    if (t < 0.0) { return 1.0; }                        // layer below: no shadow
    let hit = worldPos.xz + sunDir.xz * t;
    let d = bloxdCloudSignedDistance(pack_cloudTexelAt(hit));
    // Soft shadow edge; keep a sky-scatter floor so it never goes black.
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

The shadow maths is one plane intersection: from the world point, walk *toward the sun* until you reach the layer's height; the texel there decides sun or shade. Because both hooks share `pack_cloudTexelAt`, the shadow slides along the ground exactly as its cloud slides overhead — same wind, same seconds.

## C6. The complete sky

Everything combined — multi-scale field, drift, sun-side shading, silver linings, ground shadows on terrain *and* models, and a sky that still looks right when you fly above the layer. Ship this, then tune.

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

// Wind and the one shared texel mapping every hook agrees on.
fn pack_cloudTexelAt(worldXZ: vec2f) -> vec2i {
    let wind = vec2f(4.0, 1.0) * bloxdSeconds();
    return vec2i((worldXZ - wind) / vec2f(packCloudScale));
}

fn bloxdCloudTexture(texel: vec2i) -> f32 {
    let p = vec2f(texel) / vec2f(f32(bloxdCloudTextureSize)) * vec2f(16.0);
    return select(-1.0, 1.0, pack_cloudField(p) > packCloudThreshold);
}

// --- the sky --------------------------------------------------------------
fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    var out = bloxdDefaultSkyLight(sky);
    let sunLen = length(bloxdSunDirection());
    let cam = bloxdWorldPosition(bloxdEyePosition());

    // Works both below and above the layer: the fade uses the ray's rise
    // toward the layer from wherever the camera is.
    let toLayer = packCloudHeight - cam.y;
    let rising = sky.direction.y * select(f32(1.0), f32(-1.0), toLayer < 0.0);
    let horizonFade = smoothstep(0.02, 0.14, rising);
    if (horizonFade <= 0.0) { return out; }

    let t = toLayer / sky.direction.y;
    let hit = cam.xz + sky.direction.xz * t;
    let texel = pack_cloudTexelAt(hit);

    // Coverage: the continuous field, at the drifted position.
    let v = pack_cloudField(pack_cloudCoords(hit - vec2f(4.0, 1.0) * bloxdSeconds()));
    let coverage = smoothstep(packCloudThreshold, packCloudThreshold + 0.07, v);

    // Shading: depth, sun side, silver lining.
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

// --- the ground: shadows that follow the same clouds -----------------------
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

## C7. Clouds built from blocks (marching the texture)

C1–C6 paint clouds on planes with continuous fields. The other school, from the "Ultra" reference pack: treat the cloud texture **as the geometry** — clouds that are visibly made of square texels, with distinct **bottoms and sides**, a **thick layer** the view crosses rather than a plane it touches, and a **domed** mapping so clouds don't stretch into infinitely thin bands at the horizon. The engine's own clouds look like this; a pack can match them.

Three techniques make it work:

1. **A coverage-calibrated bake.** Thresholding noise at a raw value doesn't tell you how much sky survives. The reference remaps its two-octave field affinely — `saturate(0.90913·(coarse + 0.5·fine) − 0.18585)` — so that thresholding at `CLOUD_THRESHOLD` leaves about a third of the sky covered, by construction rather than by eyeballing. (Simplex features are small, so the field is evaluated 2.68× larger than the texel grid — feature size in texels, not blocks, is what a threshold sees.)
2. **A ray march across texels, accelerated by `bloxdCloudSignedDistanceAhead`.** The view enters the layer at `bottom` and leaves at `top` (a layer *depth*, not a plane). Walking that segment texel by texel is a 2D DDA: step into the next texel across x or z, whichever edge comes first. The signed distance ahead is the accelerator — where it returns `r`, the next `r − 1` texels are the same kind as this one, so the march can skip them.
3. **Bottoms and sides share differently.** A texel the march *starts inside* is a cloud bottom (it sees sky below it): `SKY_IN_CLOUDS`. A texel entered by crossing an edge shows its side (sky beside it): `SKY_IN_SIDES`. The share of sky each returns paints the layer's underside lighter and its walls darker — the block-built look.

```wgsl
// --- the bake: two octaves, affine-remapped so the threshold calibrates ----
const packCloudSize = vec2f(9.0, 13.0);   // texels across a cloud, x and z
const packCloudThreshold = 0.57;          // ~34% coverage, by construction

fn bloxdCloudTexture(texel: vec2i) -> f32 {
    let size = 2.6833 * packCloudSize;
    let p = (vec2f(texel) + 0.5) / size;
    let period = f32(bloxdCloudTextureSize) / size;
    let coarse = bloxdGradientNoise2dPeriodic(p, period, vec2i(187, 209)).x;
    let fine = bloxdGradientNoise2dPeriodic(
        2.5 * p, 2.5 * period, vec2i(27, 231)).y;
    let density = saturate(0.90913 * (coarse + 0.5 * fine) - 0.18585);
    return density - packCloudThreshold;
}

// --- the march: how much sky a view crossing the layer keeps ---------------
// SKY_IN_CLOUDS = sky share at a cloud's bottom, SKY_IN_SIDES at its side,
// 1.0 for open sky. `bottom`/`top` are the entry/exit points, in texels.
const packSkyInClouds = 0.5;
const packSkyInSides = 0.25;

// blockShare's walk, reading every texel's density — the fallback when the
// engine couldn't work out the distance ahead (it returns 0).
fn pack_walkShare(bottom: vec2f, top: vec2f) -> f32 {
    let delta = top - bottom;
    let forward = delta > vec2f(0.0);
    let texelStep = select(vec2f(-1.0), vec2f(1.0), forward);
    let perTexel = 1.0 / max(abs(delta), vec2f(1e-6));
    var next = select(fract(bottom), 1.0 - fract(bottom), forward) * perTexel;
    var texel = floor(bottom);
    let crossings = abs(floor(top) - texel);
    let last = i32(crossings.x + crossings.y);
    var share = packSkyInClouds;
    for (var i = 0; i <= last; i++) {
        if (bloxdCloudTexel(vec2i(texel)) > 0.0) {
            return share;
        }
        if (next.x < next.y) {
            texel.x += texelStep.x;
            next.x += perTexel.x;
        } else {
            texel.y += texelStep.y;
            next.y += perTexel.y;
        }
        share = packSkyInSides;
    }
    return 1.0;
}

fn pack_blockShare(bottom: vec2f, top: vec2f) -> f32 {
    let span = abs(floor(top) - floor(bottom));
    let delta = top - bottom;
    var texel = floor(bottom);
    let ahead = bloxdCloudSignedDistanceAhead(vec2i(texel), delta);
    if (ahead > max(span.x, span.y) + 1.0) {
        return 1.0;   // clear longer than the crossing: open sky
    }
    if (ahead == 0.0) {
        return pack_walkShare(bottom, top);
    }
    if (ahead < 0.0) {
        return packSkyInClouds;   // the march starts inside cloud
    }
    let forward = delta > vec2f(0.0);
    let texelStep = select(vec2f(-1.0), vec2f(1.0), forward);
    let perTexel = 1.0 / max(abs(delta), vec2f(1e-6));
    var next = select(fract(bottom), 1.0 - fract(bottom), forward) * perTexel;
    let last = i32(span.x + span.y);
    var readAt = i32(ahead);
    for (var i = 1; i <= last; i++) {
        // Step into the next texel across x or z, so we'd see its side.
        if (next.x < next.y) {
            texel.x += texelStep.x;
            next.x += perTexel.x;
        } else {
            texel.y += texelStep.y;
            next.y += perTexel.y;
        }
        if (i >= readAt) {
            let r = bloxdCloudSignedDistanceAhead(vec2i(texel), delta);
            if (r < 0.0) {
                return packSkyInSides;
            }
            readAt = i + i32(r);   // skip the next r - 1 texels
        }
    }
    return 1.0;
}

// --- the sky: a thick, drifting, domed layer -------------------------------
const packCloudHeight = 300.0;   // blocks above the camera
const packCloudDepth = 16.0;     // blocks from bottom to top
const packCloudTexel = 16.0;     // blocks across a cloud texel
const packDome = 0.125;          // curves into a dome. 0 = flat
const packCloudDrift = vec2f(0.0, 2.5);  // blocks a second, x and z
const packHorizonFade = 0.2;     // fade out near the horizon
const packDayCloud = vec3f(1.0, 1.0, 1.0);
const packNightCloud = vec3f(0.4, 0.3, 0.4);

fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    var out = bloxdDefaultSkyLight(sky);
    if (sky.direction.y <= 0.0) {
        return out;
    }
    // World coordinates, so the clouds stay put as the camera moves, and
    // drift. The dome term curves the flat mapping: slope/(up + DOME).
    let eye = bloxdWorldPosition(bloxdEyePosition()).xz;
    let drifted = eye - packCloudDrift * bloxdSeconds();
    let slope = sky.direction.xz / (sky.direction.y + packDome);
    let bottom = (drifted + slope * packCloudHeight) / packCloudTexel;
    let top = (drifted + slope * (packCloudHeight + packCloudDepth))
        / packCloudTexel;
    let share = pack_blockShare(bottom, top);

    // Far clouds are small on screen and would flicker: fade them out.
    let fade = smoothstep(0.0, packHorizonFade, sky.direction.y);
    let day = smoothstep(-0.1, 0.1, bloxdSunDirection().y);
    let cloud = mix(packNightCloud, packDayCloud, day);
    out.colour = mix(out.colour, cloud, (1.0 - share) * fade);
    bloxdSetCloudCover(select(0.0, fade, share < 1.0));
    return out;
}
```

**How the DDA works.** `perTexel = 1/|delta|` is the crossing *time* per texel in each axis; `next` is when the segment crosses the next texel edge. Whichever edge comes first is the texel you step into — and the direction you stepped in is whether you'd see its side. The initial `ahead` check does the same for the *start*: a distance ahead longer than the whole crossing means the segment never leaves this clear run.

**The dome.** A flat mapping divides `direction.xz` by `direction.y`, which explodes towards the horizon — the plane's infinite distance, compressed into a few pixels, so clouds stretch into slivers and flicker. Dividing by `direction.y + packDome` instead caps the slope the mapping ever uses: the far sky maps as if onto a dome, clouds keep apparent size, and `packHorizonFade` eases the rest out.

**Tuning.** `packCloudDepth` 8–32: thin layers read as fog bands, thick as cumulus decks. `packSkyInClouds/Sides` 0.4–0.7 / 0.15–0.3: the contrast between underside and walls — strong contrast is the "built from blocks" look; both at 1.0 melts back into a flat plane. `packCloudTexel` sets the block size (8–24 blocks).

**Failures and fixes.** Clouds stretched into rings at the horizon: `packDome` too small or `packHorizonFade` too late. March returns sky inside a cloud: you stepped in x when the edge was in z — the `next.x < next.y` comparison must use the *updated* `next` each iteration. Clouds pop when the wind crosses a texel: the drift is in the *mapping* (`drifted`), never in the bake.

**Performance.** The march runs only on upward sky pixels, and the skip-ahead makes it typically 2–4 distance reads per pixel (the fallback walk is the worst case, one read per texel crossed — cap `packCloudDepth/packCloudTexel` so `last` stays small). The bake is once, as ever.

## Tuning table

| Knob | Effect | Range that reads as clouds |
|---|---|---|
| `packCloudThreshold` | coverage | 0.55 (broken, ~40%) → 0.66 (scattered puffs) |
| `packCloudScale` | world size of the pattern | 4–10 blocks/texel; the repeat is `512 × scale` blocks |
| `packCloudHeight` | layer altitude | 150–250; raise with the world's build height |
| octave periods | feature sizes | patches ≈ 3 × puffs reads naturally |
| the wind vector | speed and direction | 2–8 blocks/s; keep the same vector in field and mapping |
| cover multiplier | how much light the native bodies lose | 1.0 behind cloud; ×0.5 for cirrus |

## Limitations and fine print

- **The bake is frozen.** `bloxdCloudTexture` runs once per texel when the pack loads (or its code changes). Every kind of motion or morph — wind, growth, dissolving — must come from offsetting *where you read*. The bake cannot read `bloxdSeconds()` or any frame function at all.
- **The texture repeats every 512 texels.** The world sees a `512 × scale`-block tile. With the default 6 blocks/texel that is 3,072 blocks — further than most render distances; if you lower the scale, mind the horizon.
- **Value noise does not tile (except at 1–2 texel features).** `bloxdValueNoise2d` and `Lattice` repeat every 256 units; on a 512-texel texture only half-texel scales divide evenly. Coarser seams must come from `bloxdGradientNoise2dPeriodic`.
- **`bloxdCloudSignedDistance` is quantised to texels** and capped at ±16. Edges soften across ~2 texels; wider penumbras want the continuous field, not the distance.
- **Cover is per pixel, not per body.** It dims the stars, sun and moon together — exactly what you want behind a cloud, but you cannot keep stars visible through a cloud hole that hides the sun.
- **The layer is a plane.** Real clouds have height and volume; a single plane cannot overdraw itself. Two layers at different heights (C5's pattern twice with different fields) fake the main effects — parallax between decks, and a deck above the camera when you fly.
- **The light hooks read the texture; the sky reads both.** If the light hooks skip the wind offset (or apply a different one), shadows desynchronise from clouds — always go through one shared mapping function.
- **Liquid variants compile the light hooks twice** (with and without `BLOXD_ALPHA` / `BLOXD_SCENE_DEPTH`); `pack_sunlight` touches neither, so it compiles everywhere unguarded.

## Performance notes

- The bake is free at runtime: 262,144 texels, once, off the frame path. Spend generously there — three noise calls per texel cost nothing later.
- The sky path is the hot part: C2/C6 cost 3 gradient-noise evaluations (each ~1 texture read + ALU) plus 2 signed-distance reads per sky pixel. On a 1080p sky that is fine; if you need it cheaper, drop the continuous field and derive coverage from the texture + signed distance (accepting texel-quantised edges).
- Light hooks run on every lit fragment: `pack_sunlight` is 1–2 texture reads and a handful of ALU. The `bloxdLit()` guard skips it where lighting is off.
- `bloxdCloudSignedDistanceAhead` exists to make marches cheap: from a texel where it returns `r`, a march along that direction can skip its next `abs(r) − 1` steps — the engine's suggested uses include cloud-shadow marches toward the sun and finding how far the nearest clear gap is along the wind.

## Related

- [Sky, sun and moon recipes](sky.md) — hide-and-repaint, shapes, stars, the cover mechanism
- [The sun and the moon](../internals/sun-and-moon.md) — what the engine itself draws
- [Cloud texture hook](../api/hooks.md) · [Cloud reads and `bloxdSetCloudCover`](../api/functions.md) · [Noise functions](../api/functions.md)
- [Realism: two schools](../guides/realism.md) · [Performance](../guides/performance.md)
