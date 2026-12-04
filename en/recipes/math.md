# Math toolbox

> Target API: 5 · Status: Verified (ported to the current API — on-device re-check recommended)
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

## Stable random and noise

The engine ships eight noise functions ([Functions](../api/functions.md)) reading its noise texture. Two situations still call for **pack-side** hash and noise: you want a scale the texture's 256-period doesn't cover neatly, or — the usual reason — you need *the same* random values feeding several effects (a texel that glints is the same texel that foams). These are the reference pack's building blocks, all validated pack-side math:

### Hash without Sine (2D, one value)

Dave Hoskins' hash ([shadertoy.com/view/4djSRW](https://www.shadertoy.com/view/4djSRW)). No trigonometry, so it keeps its properties at large coordinates — the classic `fract(sin(dot(...)))` hash loses them.

```wgsl
// One random value in 0-1 per 2D point.
fn pack_hash2(cell: vec2f) -> f32 {
    var p3 = fract(cell.xyx * 0.1031);
    p3 = p3 + dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
}
```

### PCG3D (3D, three values)

From Jarzynski and Olano, *Hash Functions for GPU Rendering* (JCGT 2020). Three random values per whole-number **cell** — the workhorse for "this texel picks its own behaviour": glint share, cycle phase, foam grain. Feed it *integer* cells (`vec3i`); the bitcast is the whole point.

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

Need a **fourth** independent value from the same cell? Hash a far-away cell: `pack_hashCell(cell + vec3i(0, 1048576, 0)).x`. The offset is arbitrary but must be large — small offsets correlate with the base hash.

### Value noise and its analytic gradient

Value noise interpolates the four corner hashes of a cell. With **quintic** easing the interpolation is twice differentiable and the derivative is exact, so the noise's slope comes out of the same four hashes — no finite differencing, no extra texture reads. `(value, d/dx, d/dy)` triples are what tilt water ([Water recipes](water.md)) and warp wave domains.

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

The engine's `bloxdValueNoise2dSlope` gives the same `(value, slope)` shape from the noise texture — prefer it when its 256-period and quantization suit you; roll your own (as above) when several effects must share one hash, or when you need arbitrary scale. **Domain warping** — displacing the sample point by another noise's slope before evaluating — turns straight bands into wandering ones; worked examples in [Water recipes W2](water.md).

## Wrap-safe cycles on the hourly timer

`bloxdSeconds()` wraps every 3600 seconds. Animate straight from it and your effect jumps once an hour. The fix: run **exactly a whole number of cycles per hour**, so the wrap falls between cycles:

```wgsl
// 0-1 through a cycle that repeats floor(cyclesPerHour) times an hour.
fn pack_hourCycle(cyclesPerHour: f32, offset: f32) -> f32 {
    let hour = (bloxdSeconds() % 3600.0) / 3600.0;
    return fract(hour * floor(cyclesPerHour) + offset);
}
// 7-second lapping: pack_hourCycle(3600.0 / 7.0, 0.0)
// Per-texel 5-10 s glint cycle: pack_hourCycle(360.0 + random.x * 360.0, random.y)
```

The `floor` matters: a non-integer cycle count leaves a partial cycle at the hour boundary — a smaller jump, still a jump. The offset (a per-texel random, say) stagges phases so nothing blinks in unison. ([Animation recipes](animation.md) covers the wrap itself; cycles that *must* be non-integral should read `bloxdSeconds()` and accept the seam, or drive from `bloxdSunDirection()` when they mean "time of day".)

## Luminance: two standards, one decision

```wgsl
// BT.601 — the older video standard (what most shader examples use)
fn pack_luma601(c: vec3f) -> f32 { return dot(c, vec3f(0.299, 0.587, 0.114)); }
// BT.709 — relative luminance, the perceptually-current one (the reference pack's)
fn pack_luma709(c: vec3f) -> f32 { return dot(c, vec3f(0.2126, 0.7152, 0.0722)); }
```

For saturation and exposure work prefer 709 (it is what "luminance" means in colour science); 601 is fine for anything that only needs "roughly how bright". The difference is small but systematic — pick one per pack so your grades don't disagree with each other.

## Peak channel

```wgsl
fn pack_peak(c: vec3f) -> f32 { return max(c.r, max(c.g, c.b)); }
```

The brightest channel. Use it (not luma) wherever the question is *"can this get brighter without clipping?"* — opacity floors, whitening (`mix(colour, vec3f(pack_peak(colour)), amount)` desaturates *towards* its own peak, reading as pale rather than white), and soft clipping below.

## Soft clip: easing past 1 while keeping the hue

Hard `clamp` turns overbright glints into flat coloured patches. A soft clip scales the **whole colour** down as its peak passes a knee, easing it towards 1 along a hyperbola — so channels keep their ratios and the hue survives:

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

`knee` 0.85–0.95: where the easing starts. Values far past 1 (a glint of 8) come down to ~1 without ever flattening to a pure white rectangle. This is the "tone map" half of a grade; the saturation/midtone half is [Lighting recipes](lighting.md).

## Related

- [Functions](../api/functions.md) — the engine's eight noise functions
- [Water recipes](water.md) — noise slopes, warping and hashes at work
- [Ice recipes](ice.md) — per-texel hashing and duty cycles
- [Animation recipes](animation.md) — the 3600 s wrap and other time facts
