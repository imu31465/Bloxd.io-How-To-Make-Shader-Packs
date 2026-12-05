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

The last line is the bit-idiom that turns a hash into a number: `v >> vec3u(8)` keeps each channel's top 24 bits (enough spread, already avalanched), and `/ 16777216.0` — that is, ÷2²⁴ — maps them to 0–1.

### One hash, many streams: salted cells

The three randoms of one `hashCell` call are independent of *each other*, but two effects that hash the **same cell** would receive the *same* three values — the texel that glints would always foam at the same moment. The fix is the reference pack's salt idiom: give each effect its own fixed offset and hash the salted cell. **One hash function, as many independent random streams as you need:**

```wgsl
let glint = pack_hashCell(texel + vec3i(5, 0, 37));      // water's texel glints
let foam  = pack_hashCell(texel + vec3i(0, 77, 0));      // shore foam grain
let white = pack_hashCell(texel + vec3i(0, 1048576, 0)).x; // a 4th value for ice
```

Any **distinct integer offset** gives a decorrelated stream: PCG3D is a permutation hash, so different integer inputs avalanche independently — the reference salts with small offsets (5, 0, 37) and (0, 77, 0) exactly as freely as with a far one. A far offset like (0, 1048576, 0) ("a texel far above") is belt-and-braces: it can never collide with a real neighbouring cell some other effect might hash, and it reads as deliberate in the source. What you must *not* do is reuse one salt for two effects — that is the collision the idiom exists to prevent.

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

## select(): the ternary WGSL doesn't have

WGSL has **no `?:` operator**. Every "this value depends on a condition" is `select()`, and its argument order is the classic bug — **the false value comes first**:

```wgsl
select(falseValue, trueValue, condition)   // = condition ? trueValue : falseValue
```

```wgsl
// The sun's direction, or the moon's (exactly opposite) at night — no branch.
let halfway = toEye + select(sun, -sun, moon);
```

The scalar form replaces a ternary. The **vector form is a per-component select**, and that is where it earns its keep:

```wgsl
// Each axis steps by its own sign — one line for four branch combinations.
let forward = delta > vec2f(0.0);                    // vec2<bool>
let texelStep = select(vec2f(-1.0), vec2f(1.0), forward);
// texelStep.x = delta.x > 0 ? 1 : -1, independently of texelStep.y
```

That is the step of a texel-by-texel march ([Cloud recipes C7](clouds.md)): cross the next edge in x or in z, each axis deciding for itself. In GLSL you would write two ternaries or an if-chain; `select` does the whole vector in one expression. More shapes from the reference pack:

```wgsl
select(through, depth, top)        // top face ? drop to the floor : along the eye ray
select(0.0, fade, share < 1.0)     // cloud cover: 0 unless a cloud is really there
select(byDay, byNight, moonward)   // the sun's glint colour, or the moon's
select(1.0, unshadowed, smoothstep(0.0, 0.25, facing))  // honesty-clause blend
```

**Why branchless matters** is not speed (short branches flatten anyway): `select` *reads as a value*. A colour built from nested `select`s is one expression per quantity — no `var` mutated down a chain of `if`s, no fall-through, nothing to get out of order — which is why the reference pack can keep a whole shading pipeline readable. Conditions compose normally (`select(a, b, c1 && c2)`).

**Fine print.** The condition must be `bool` (or `vecN<bool>` matching the operands' length — no implicit numeric truth); both values must have the same type; and there is no multi-way form — a switch among N values is a chain of two-way `select`s, or an array indexed by an `i32`.

## Where the maths rounds: f32(), i32() and expression shape

Two facts about floating-point WGSL decide where a calculation rounds, and the reference pack comments both deliberately ("only set how the maths rounds" — twice).

**1. Const expressions round once, at the end.** Arithmetic among literals in a `const` initializer evaluates in WGSL's AbstractFloat — ideal reals — and the result is rounded to f32 once, where the value materializes. The same arithmetic on **runtime values** rounds at **every operation**. So `const X = 0.1 * 0.7;` (the ideal reals multiplied exactly, rounded once) and `let x = a * 0.7;` with `a` carrying the bits of `f32(0.1)` (both operands already rounded, the multiplication rounds again) can land a last-bit apart. An explicit `f32(...)` pins the boundary — the value becomes a 32-bit float *at the cast*, and everything around it is unambiguous f32 arithmetic. The reference wraps its settings in casts where they feed expressions, and comments the intent twice — "only set how the maths rounds":

```wgsl
let height = f32(RING_STRENGTH) * 0.04 * (0.6 + 0.4 * f32(WIND_STRENGTH));
let gain = 1.0 + blue * (f32(COOL_GAIN) - 1.0);
```

**2. f32 arithmetic is not associative.** Two algebraically equal expressions round differently: the reference computes a ring's outward vector as `away = world - source` where `source = world + lean * 9.0` — *not* the equivalent `-lean * 9.0` — and notes the choice is only about rounding. The long way, every subtraction happens between values already rounded the same way the rest of the function rounds.

**Rules of thumb.**

- Pin rounding (`f32(K)` early) where a value feeds a **decision** — a `step`/`smoothstep` threshold, a hash input, an exact comparison. ULP differences there can flip a texel; in colour math they never show.
- `i32(x)` **truncates toward zero** — right for "how many whole texels" (`i32(ahead)`), wrong when negatives should round down (`floor` first).
- Integer operands must line up: the reference writes `bloxdRenderOffset() * i32(BLOCK_TEXELS)` — `vec3i × i32`, not `vec3i × f32`.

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
