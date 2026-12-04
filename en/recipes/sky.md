# Sky, sun and moon recipes

> Target API: 5 · Status: Analyzed (written against the v5 header; every code block passes a WGSL validator in all 8 variants and was rendered in an offline WebGPU harness — not yet verified on device)

The Sky hook paints the Earth sky's colour — and that is the only canvas the sky gives you. The engine's own sun, moon and stars are **not hookable**: they are textured billboards the engine draws *after* your sky colour, on top of the fog. What a pack *can* do is twofold, and together the two levers are enough to reshape the whole sky:

1. **Paint over the sky** — `bloxdSkyLight` outputs a colour per pixel, with `sky.direction`, the game's sky settings and the sun/moon/star opacities as inputs ([The Sky hook](../api/hooks.md)).
2. **Set cloud cover** — `bloxdSetCloudCover(cover)` per pixel (Sky hook only). The engine draws the stars, sun and moon *"by the share left clear"*, so cover 1 hides them there: behind your clouds, a painted skyline, or the replacement sun you are about to draw.

For what the engine draws and in what order, read [The sun and the moon](../internals/sun-and-moon.md) first. Cloud recipes live on their own page: [Clouds](clouds.md).

## Hiding the native sun (the key trick)

```wgsl
// A stable "right" vector perpendicular to the sun direction.
fn pack_sunRight(sunDir: vec3f) -> vec3f {
    let up = select(vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), abs(sunDir.y) < 0.99);
    return normalize(cross(up, sunDir));
}

// The native sun's angular half-width: a 1x1 billboard plane, 12% of its
// distance wide. atan(0.12 / 2) = 0.0599.
const packSunHalfWidth = 0.0599;

// Cover that hides the native sun: the billboard is a square of half-width
// packSunHalfWidth, so its corners sit at sqrt(2) x that. A disc of ~1.05 x
// that radius, feathered, covers every orientation of the square.
fn pack_hideSunCover(u: f32, v: f32) -> f32 {
    let r = length(vec2f(u, v)) / (packSunHalfWidth * 1.4142);
    return 1.0 - smoothstep(1.03, 1.15, r);
}
```

The pattern every shape recipe below shares: work out this pixel's angular offset `(u, v)` from the sun, hide the native billboard behind a cover disc, then paint your own shape into the sky colour at the same spot. Multiply everything by `sky.sunOpacity` so your sun follows the game's own day/night visibility, and guard on `bloxdSunDirection()` being non-zero.

## S1. A warm tint (the one-line repaint)

The baseline: start from `bloxdDefaultSkyLight` and tint. Everything below is a variation on this.

```wgsl
fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    var out = bloxdDefaultSkyLight(sky);
    let warm = 1.0 - smoothstep(0.35, 0.0, sky.direction.y);   // stronger near the horizon
    out.colour = mix(out.colour, out.colour * vec3f(1.04, 0.94, 0.86), warm * 0.5);
    return out;
}
```

> The default sky is a Preetham-style scattering model reading `luminance` / `turbidity` / `rayleigh` / `tint`. Overwriting `colour` replaces all of it; the default's own small sun disc (about half a degree, part of the sky colour — not the billboard) goes away with it unless you start from `bloxdDefaultSkyLight`.

## S2. A diamond sun

The classic "I saw a pack do this" effect: the engine's square sun replaced by a diamond. Hide, then paint.

```wgsl
// A stable "right" vector perpendicular to the sun direction.
fn pack_sunRight(sunDir: vec3f) -> vec3f {
    let up = select(vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), abs(sunDir.y) < 0.99);
    return normalize(cross(up, sunDir));
}

// The native sun's angular half-width (atan(0.12 / 2)).
const packSunHalfWidth = 0.0599;

// Cover that hides the native sun behind an opaque disc over its corners.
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
        // Angular offsets from the sun's centre, in radians.
        let u = dot(sky.direction, right);
        let v = dot(sky.direction, trueUp);

        // 1. Hide the native billboard sun behind the shape we paint.
        bloxdSetCloudCover(pack_hideSunCover(u, v));

        // 2. Paint the replacement: a diamond |u| + |v| < 1 (in half-widths).
        let d = (abs(u) + abs(v)) / packSunHalfWidth;
        let diamond = 1.0 - smoothstep(0.86, 1.0, d);
        // A warm rim just inside the edge.
        let rim = smoothstep(0.55, 0.86, d) * diamond;
        let sunColour = mix(vec3f(1.00, 0.99, 0.92), vec3f(1.00, 0.82, 0.45), rim);
        out.colour = mix(out.colour, sunColour, diamond * sky.sunOpacity);
    }
    return out;
}
```

The same structure with `packMoonHalfWidth = 0.0500` and `-bloxdSunDirection()` replaces the moon (see S5).

## S3. A shape library

Swap the mask — the rest of S2 stays. Distances are in native half-widths (1.0 = the native sun's half-width), every mask returns 1 inside and 0 outside, feathered.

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

// A four-point star: a diamond whose tips reach further than its waist.
fn pack_shapeStar4(u: f32, v: f32, tip: f32, waist: f32) -> f32 {
    let d = (abs(u) + abs(v)) / mix(waist, tip, abs(abs(v) - abs(u)) / max(abs(u) + abs(v), 1e-5));
    return 1.0 - smoothstep(0.86, 1.0, d);
}
```

## S4. Glow and colour

A halo costs nothing but a smoothstep over the angle to the sun, and the colour can key off the sun's height for a low, orange sun.

```wgsl
fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    var out = bloxdDefaultSkyLight(sky);
    let sunLen = length(bloxdSunDirection());
    if (sunLen > 0.0 && sky.sunOpacity > 0.0) {
        let sunDir = bloxdSunDirection() / sunLen;
        let angle = acos(clamp(dot(sky.direction, sunDir), -1.0, 1.0));

        let halo = pow(1.0 - smoothstep(0.0, 0.5, angle), 2.0);       // wide, soft
        let core = pow(1.0 - smoothstep(0.0, 0.09, angle), 1.5);      // tight core
        let glow = (halo * 0.35 + core * 0.65) * sky.sunOpacity;
        // More orange the closer the sun is to the horizon.
        let lowness = 1.0 - clamp(sunDir.y * 3.0, 0.0, 1.0);
        let glowColour = mix(vec3f(1.00, 0.95, 0.80), vec3f(1.00, 0.55, 0.25), lowness);
        out.colour += glow * glowColour * (1.0 - out.colour);
        out.colour = clamp(out.colour, vec3f(0.0), vec3f(1.0));
    }
    return out;
}
```

## S5. A moon of your own

The native moon is a pale square billboard (10% of its distance wide, `atan(0.10 / 2) = 0.05` half-width), always opposite the sun. Hide it the same way and paint a crescent — or a full moon with hashed "maria" and a faint halo.

```wgsl
// A stable "right" vector perpendicular to a direction.
fn pack_sunRight(sunDir: vec3f) -> vec3f {
    let up = select(vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), abs(sunDir.y) < 0.99);
    return normalize(cross(up, sunDir));
}

const packMoonHalfWidth = 0.0500;   // the native moon's half-width (atan(0.10 / 2))

fn pack_hideMoonCover(u: f32, v: f32) -> f32 {
    let r = length(vec2f(u, v)) / (packMoonHalfWidth * 1.4142);
    return 1.0 - smoothstep(1.03, 1.15, r);
}

fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    var out = bloxdDefaultSkyLight(sky);
    let sunLen = length(bloxdSunDirection());
    if (sunLen > 0.0 && sky.moonOpacity > 0.0) {
        let moonDir = -bloxdSunDirection() / sunLen;      // the moon is opposite the sun
        let right = pack_sunRight(moonDir);
        let trueUp = cross(moonDir, right);
        let u = dot(sky.direction, right) / packMoonHalfWidth;    // in half-widths
        let v = dot(sky.direction, trueUp) / packMoonHalfWidth;

        bloxdSetCloudCover(pack_hideMoonCover(u, v));

        // Full disc...
        let disc = 1.0 - smoothstep(0.92, 1.0, length(vec2f(u, v)));
        // ...minus a disc shifted up-left: a crescent.
        let bite = 1.0 - smoothstep(0.92, 1.0, length(vec2f(u - 0.55, v - 0.35)));
        let moonMask = disc * (1.0 - bite * 0.92);

        // Surface detail: cheap hashed maria from the noise lattice.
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

> When the game shows both bodies at dawn or dusk, sun and moon sit on opposite sides of the sky, so the two cover discs never fight. Cover hides stars, sun **and** moon together — behind a moon-sized disc that is exactly what you want.

## S6. A star field of your own

Hide the engine's star cube with full cover and scatter your own stars with the value-noise lattice — the header's own suggested use ("per cell of a grid that scatters stars"). An octahedral map turns each direction into a square cell address so stars stay roughly round and even over the whole sky.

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

const packStarGrid = 24.0;   // star cells across one octahedron face edge

fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    var out = bloxdDefaultSkyLight(sky);
    if (sky.starOpacity > 0.0) {
        // Hide the engine's star cube completely behind "cover".
        bloxdSetCloudCover(1.0);

        // One candidate star per cell of the octahedral grid.
        let uv = pack_octa(sky.direction) * packStarGrid;
        let cell = floor(uv);
        let inCell = uv - cell - vec2f(0.5);
        let hash = bloxdValueNoise2dLattice(vec2i(cell));          // 4 random channels
        let present = select(0.0, 1.0, hash.x > 0.82);             // ~18% of cells
        let jitter = vec2f(hash.y, hash.z) - vec2f(0.5);           // position within the cell
        let offset = inCell - jitter * vec2f(0.7);
        let star = present * (1.0 - smoothstep(0.0, 0.09, dot(offset, offset)));
        // Twinkle, and a few bright ones.
        let twinkle = 0.72 + 0.28 * sin(bloxdSeconds() * (1.5 + 2.0 * hash.w) + hash.y * bloxdTau);
        let bright = 0.35 + 0.65 * smoothstep(0.82, 1.0, hash.x);
        let col = out.colour + vec3f(0.9, 0.93, 1.0) * star * bright * twinkle * sky.starOpacity;
        out.colour = clamp(col, vec3f(0.0), vec3f(1.0));
    }
    return out;
}
```

Combine with the [night look](../guides/night.md) (dim the terrain when the sun is below the horizon) and S5's moon. In static-sun worlds `starOpacity` stays 0 and this hook does nothing — which is the correct, safe behaviour.

## S7. Sunrise and sunset band

No cover needed — a horizon gradient keyed to the sun's azimuth and height. It reads well on its own and layers under any sun shape.

```wgsl
fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    var out = bloxdDefaultSkyLight(sky);
    let sunLen = length(bloxdSunDirection());
    if (sunLen > 0.0 && sky.sunOpacity > 0.0) {
        let sunDir = bloxdSunDirection() / sunLen;
        let horizonness = 1.0 - smoothstep(0.0, 0.35, abs(sunDir.y));          // sun grazing the horizon
        let cosAzimuth = dot(normalize(vec3f(sky.direction.x, 0.0, sky.direction.z)),
                             normalize(vec3f(sunDir.x, 0.0, sunDir.z)));
        let towardSun = smoothstep(-0.2, 1.0, cosAzimuth);                     // this pixel faces the sun
        let band = 1.0 - smoothstep(0.0, 0.45, sky.direction.y);               // hug the horizon

        let warm = horizonness * towardSun * band;
        let cool = horizonness * (1.0 - towardSun) * band * 0.5;
        var col = mix(out.colour, vec3f(1.00, 0.45, 0.18), warm * 0.75);
        col = mix(col, vec3f(0.35, 0.35, 0.55), cool);
        out.colour = col;
    }
    return out;
}
```

## Limitations and fine print

- **The native bodies themselves cannot be reshaped.** There is no hook for them; the only way to "change" the sun is hide-and-repaint. Anything a pack shows in the sky is part of the sky colour and inherits everything below.
- **Fog sits above your paint.** The engine draws fog over the sky *after* the hook, then stars, then the sun and moon. A painted sun melts into the horizon haze; the native billboard sun did not (it drew over the fog). You cannot draw after the fog — the hook's output is always pre-fog.
- **Cover is all-or-nothing per pixel.** It dims stars, sun and moon by the same share. You cannot hide the sun but keep the stars in the same pixel; hide-and-repaint must repaint everything you hid.
- **Reflections show your paint, not the billboards.** `bloxdSky(direction)` returns what `bloxdSkyLight` returns — so your painted sun *does* appear in water-mirror reflections, while the engine's billboard sun and moon never did. Usually that is an improvement; be aware of it.
- **`sunOpacity` / `moonOpacity` / `starOpacity` are inputs, not controls.** They are the game's day/night settings; read them so your paint follows the game's cycle.
- **Static-sun worlds:** `bloxdSunDirection()` is a fixed vector in the default world; the recipes still work (the sun simply never moves). In worlds without an Earth skybox the Sky hook does not run at all.
- **UI previews** (the pack browser) do not run the sky; `bloxdSky` there returns one daytime colour. Test skies in-game.
- **Strict mode is irrelevant here** — the Sky hook needs no `#ifndef BLOXD_STRICT` guards (no vertex animation, no `discard`).

## Performance notes

- The sky runs one fragment per sky pixel per frame: keep the per-pixel work to a few dozen ALU ops and 0–2 texture reads. Every recipe above is in that budget.
- `bloxdSetCloudCover` is a write to a private variable (the last call per pixel counts) — it costs nothing by itself, but the engine only re-runs the sky in cover mode when a sky body is actually on screen, so hiding code runs where it matters.
- Star twinkle and cloud drift recompute per pixel; move anything frame-constant (like the wind offset) into `let`s, and prefer one `bloxdValueNoise2dLattice` read over several hashes.

## Related

- [The sun and the moon](../internals/sun-and-moon.md) — what the engine draws, sizes, opacities, the cover pipeline
- [Clouds](clouds.md) — the cloud texture, cover-driven clouds, ground shadows
- [Sky hook](../api/hooks.md) · [BloxdSkyIn / BloxdSky](../api/structures.md) · [bloxdSetCloudCover](../api/functions.md#bloxdsetcloudcover)
- [Night looks](../guides/night.md) · [Realism](../guides/realism.md)
