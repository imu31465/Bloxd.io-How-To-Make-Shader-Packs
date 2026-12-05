# Lighting

> Target API: 5 · Status: Verified (ported to the current API — on-device re-check recommended)
## Contrast S-curve

```wgsl
fn pack_scurve(c: vec3f, strength: f32) -> vec3f {
    let c01 = clamp(c, vec3f(0.0), vec3f(1.0));
    return mix(c01, c01 * c01 * (vec3f(3.0) - 2.0 * c01), strength);
}
```

## Distance haze (custom fog)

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

## Night (skyLight-driven blue shift + lamp protection)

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

## Pitch-dark caves (darken skyless areas further)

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

> `skyLight` arrives post-lift (section 10), so shallow occlusion (e.g. under trees: raw 0.87 → lifted 0.97) barely darkens with this method. It works for caves (raw 0). To sharpen "tree shade", use the lift-inversion + threshold method in R9.12.

## Blue night ambience

> In this API, `bloxdSunDirection()` is zero when the sky has no sun. The following is not directional moonlight, just a faint blue ambient added when the sky is dark. Moon direction itself is available via `-bloxdSunDirection()` (day/night-cycle worlds only — [The sun and the moon](../internals/sun-and-moon.md)).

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

## Sunset warmth (tint by sun elevation)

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

## Full engine-output replacement (simplest relighting)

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

## The integrated lighting architecture

The recipes above are single effects. A realism pack's light hook is a **pipeline** — game light in, one graded colour out — and the order of its stages is where most of the quality hides. This section documents the reference pack's pipeline stage by stage; each stage is a small, replaceable piece, and the numbers are that pack's calibration (re-tune, don't inherit).

The pipeline, in the order the code runs:

1. **`lighting()`** — re-weight the game's light: day/night, shadows, block light, cave/moon tints → one `world` light colour
2. **`faceShade()`** — rebuild the game's per-face shading (fill, contrast, outdoor tints)
3. **`litColour()`** — albedo × face shade × world light, overlays and enchants mixed in
4. **`grade()`** — midtone lift, saturation/vibrance, bright saturation, dark tone, soft clip
5. **`spillAndFog()`** — block-light colour spill by day, then the game's fog, last

### L1. Day and night without a sun

`bloxdSunDirection()` is zero in worlds whose sky has none — a sun-elevation test would call those "midnight" forever. The sky's *colour* knows better: `luma(skyLightColour)` is bright by day, dark at night, in every world:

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

For effects that want the *sun's* height (golden-hour colouring), test the direction — but keep the two notions separate: worlds without a sun still have day and night ([The sun and the moon](../internals/sun-and-moon.md)). The full decision rule — which effects take which signal, and why mirror-world effects deliberately ignore this one — is in [Water recipes W6](water.md).

### L2. Real shadows that keep the game's face shading

`bloxdShadow()` is 0–1 sun/moon reach, but it **also fades as the face turns away from the light** — multiply your colour by it directly and you double-darken faces that were already dark. The reference divides that face-turn component back out, keeping only the geometric shadow, and blends by how confident the facing signal is:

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

The `mix(1.0, unshadowed, smoothstep(0.0, 0.25, facing))` is the honesty clause: where the face barely faces the light (or the light sits at the horizon), the division is noise, so the fragment counts as lit. `packShadeColour` is deliberately blue-ish and pre-divided by the sun's tint so shadow *colour* stays constant as the sun warms.

**Without `bloxdShadow()`** (older builds, or one code path for all): the sky-voxel fallback — decode the lifted `skyLight` back to its 0–15 level and shade under anything overhead:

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

Full treatment of the lift curve and the threshold-cut variant: [R9.12](realism.md) and [Shadows](../guides/shadows.md).

### L3. Warm torches, cool beacons, carried further

`blockLight` arrives as RGB (the engine's coloured light — torches warm, beacons cyan). The reference's treatment, beyond R9.1's tint: detect **warm** (red over blue) and **cool** (blue over both) light, tint warm light towards torch-colour by a `warmth` factor, *whiten and brighten* cool light so cyan beacons don't look weak, and stretch every light's **reach** — `1 − (1 − strength)^reach` re-brightens mid-range falloff without pushing past 1 at the source:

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

White light (equal channels) passes untouched; the channel-difference detectors are what keep *saturated* colours from double-tinting. `warmth` lower for held light because a hand-held torch lighting its holder warm-red reads as sunburn.

### L4. The whole light in one struct

The engine composes light with `max` (never sum — see [Lighting internals](../internals/lighting-internals.md)), so a pack that wants block light to *fill* what sky light leaves dark must build its own composition. The reference's: sky light tinted by shadows; at night, the moon's tint and gain; in caves, ambient tinted and lifted; and the dark that *neither* sky nor block light fills is what the final light subtracts back:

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

(Stubs stand in for the L2/L3 pieces so the block compiles alone; in the assembled pack the real functions fill them.) The key move is the last two lines: instead of `max(sky, block)` (the engine's rule — one light wins), dark = what's left after *both*, so a torch in a cave brightens what the sky missed without ever blowing past what ambient already gave.

### L5. Face shading rebuilt

The engine's face shading — `ambient + directional × diffuse + emissive`, saturated — is flat ambient fill plus Lambert. The reference reshapes it: less fill, more contrast, and (outdoors, by day) a warm tint on faces the light lands on and a cool tint on faces it doesn't:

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

`packFaceContrast` > 1 darkens the *unlit* end (the `1 − x` form means it only ever darkens, never brightens); glowing faces (`emissive` — torches, full-bright models) are excluded from the outdoor tint so they don't glow *more* at noon. `litColour` then mixes the overlay and enchant colours around this base (see [Structures](../api/structures.md)); the reference's exact order is overlay → shade → enchant.

### L6. The grade: lift, vibrance, bright saturation, dark tone, soft clip

One colour transform for the whole pack, applied after lighting and before fog. Five moves in order, each with a reason:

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

Why each move exists: **midtone lift** (`4k·x²(1−x)²`, zero at both ends) raises terrain out of mud without touching sky-white or cave-black; **vibrance** measures *dullness* by channel spread so grey stone saturates and saturated flowers don't; **bright saturation around the peak** is the anti-clipping rule — pushing channels apart *around the max channel* cannot create a channel above it, so sand and snow deepen without a white blowout; **dark tone** tints only the dark end (night shadows go slightly blue); **soft clip** (from the [Math toolbox](math.md)) replaces the hard clamp so glints ease to white instead of cutting to flat colour.

### L7. Block light spill by day

By full daylight, block light has no room to *brighten* anything — its contribution is a colour, not a light. The reference leans into that: near a torch at noon, colours bend a little towards the torch's colour, strongest at the source and falling off with the game's own block light:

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

Gate on `skyLight × day` — a torch in a cave at midnight should *light*, not *tint* (L4's job). And note what this is not: it is not bloom; there is no neighbourhood of the screen to sample. It reads as *coloured warmth around the flame*.

### L8. The order the code runs (and where fog goes)

The assembled pipeline, one hook, in order — with the water/ice special cases branching *inside* it rather than replacing it:

```text
bloxdTerrainLight / bloxdModelLight
  ├─ lighting(light)              L4: day, sunlit, block, world
  ├─ [ice? iceColour(...)         Ice recipes: its own face curve,
  │    else solidColour(...)]     then the same grade below
  │     ├─ faceShade(light, day)  L5
  │     ├─ litColour(...)         albedo × shade × world, overlay/enchant
  │     └─ grade(colour, day)     L6
  └─ spillAndFog(colour, light)   L7 spill, then bloxdApplyFog — last
```

Two rules worth repeating: the **grade precedes fog** (fog colour is the game's, not yours to grade) and **`bloxdApplyFog` is always the last call** in a light hook that replaces the engine colour — its return value is what goes on screen. The reference also early-outs where `fogAlpha ≥ 0.98` (the fog won; nothing you compute is visible) — a free win at the horizon.

### L9. Performance notes for the pipeline

- `lighting()` is computed **once per fragment** and shared by every consumer — the `PackLighting` struct is the memo. Ice, water and terrain all call the same function; none re-derives day/night.
- The grade is ~2 luma dots, a few `pow`s and one `softClip` — cheap enough for every fragment, but it *is* every fragment: keep `pow` exponents as constants so drivers can fold them.
- Shadows (`bloxdShadow()`) cost a texture read; the reference reads it once per fragment inside `lighting()`, never per effect.
- Night saturation, vibrance and midtone lift are pure arithmetic — the "expensive-looking" grade is the cheapest part of the pipeline.

## Related

- [Shadows](../guides/shadows.md) — the real shadow API and the sky-voxel fallback, end to end
- [Realism recipes](realism.md) — R9.1 (warm×cool), R9.12 (threshold shadows), R9.10 (fog), R9.11 (grading basics)
- [Ice recipes](ice.md) — a material that plugs its own face lighting into this pipeline
- [Water recipes](water.md) — the liquid branch of the same pipeline
- [Lighting internals](../internals/lighting-internals.md) — what the engine's own composition does (and why a pack rebuilds it)
