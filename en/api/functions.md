# Functions

> Target API: 5 · Type: Technical reference

Every function the header provides. The texture API (`bloxdTexel` / `bloxdTextureSize` / `bloxdTexelNeighbourhood` / `bloxdTextureId*`) is covered in [Texture API](texture-api.md), including the special function `bloxdOpaqueBehind`.

## Frame functions (same value for the entire frame)

The header's own note: *"These functions return the same value for the entire frame."* They read the `bloxdPackInputs` uniform, so they are callable from vertex hooks and module-scope functions too.

### bloxdEyePosition

```wgsl
fn bloxdEyePosition() -> vec3f
```

- **Returns**: the camera's render position
- **Callable from**: all hooks + module-scope functions
- **Uses**: view vectors (`normalize(l.position - bloxdEyePosition())`), rim light, distance math

### bloxdRenderOffset

```wgsl
fn bloxdRenderOffset() -> vec3i
```

- **Returns**: an offset in whole blocks. **Render position + this offset = world position**
- **Meaning**: changes as the player travels; the mechanism that keeps render positions near 0,0,0
- **Uses**: `bloxdWorldPosition()` reads it internally

### bloxdSunDirection

```wgsl
// The unit vector towards the sun, in world orientation; 0 when there's no sun.
// At night the sun is below the horizon (y < 0). A zero vector means no sun direction is available.
fn bloxdSunDirection() -> vec3f
```

- **Returns**: unit vector toward the sun in world orientation; **zero when the world has no sun**.
- **Facts**:
  - When this function returns a nonzero vector, the moon's direction is `-bloxdSunDirection()`. A zero return does not reveal the moon's actual direction.
  - **Never pass a zero vector to `normalize`**. Check `dot(d, d) < 1e-8` and use a constant fallback direction.
  - The engine does not provide an automatic day/night cycle. The default Earth sky keeps the sun near `(−0.56, 0.81, −0.18)` (elevation ≈ 54°); a world can implement its own cycle by updating `inclination`, which changes the sun and moon directions.
- **Uses**: color temperature, light direction, sun gating, and ambient moonlight effects.

### bloxdShadowDirection

```wgsl
fn bloxdShadowDirection() -> vec3f
```

- **Returns**: unit vector of the direction the light that casts `bloxdShadow`'s shadows travels (world orientation). From the sun by day (or the skybox), the moon by night. **Never points upwards** (0 when the sun is on the horizon)
- **Uses**: lighting that keeps shadows and light aligned — [Shadows](../guides/shadows.md)

### bloxdSeconds

```wgsl
fn bloxdSeconds() -> f32
```

- **Returns**: seconds since the page loaded
- **Precision**: as an f32, sub-millisecond for the first 4.5 hours
- **Uses**: animation; recurring timers via `bloxdSeconds() % period`
- **Note**: unlike v2's `bloxdTime()` (wraps at 3600 s), it never wraps

### bloxdLit

```wgsl
// Whether block and sky lighting is on. When it's off, BloxdLightIn's
// blockLight and heldLight are 0, and its skyLight and light colours are 1.
fn bloxdLit() -> bool
```

- **Returns**: whether block and sky lighting is enabled
- **New in v5**: the runtime test that replaces v4's `#ifdef BLOXD_LIGHTING` compile-time split
- **Guarantees when off** (header note): `blockLight` and `heldLight` are 0, `skyLight` and the light colours (`ambientLightColour` / `skyLightColour`) are 1
- **Uses**: gate lighting code:

```wgsl
fn bloxdTerrainLight(surface: BloxdSurface, light: BloxdLightIn) -> BloxdLight {
    if (!bloxdLit()) { return bloxdDefaultLight(surface, light); }
    var out = bloxdDefaultLight(surface, light);
    // ... lighting-enabled processing
    return out;
}
```

Using `BLOXD_LIGHTING` produces *"BLOXD_LIGHTING was removed in apiVersion 5; test bloxdLit() in code instead."*

## Coordinate transforms

### bloxdWorldPosition

```wgsl
// Convert a render position to a world position, with possible f32 inaccuracy.
fn bloxdWorldPosition(position: vec3f) -> vec3f
```

- **Argument**: a render position
- **Returns**: the world position (`position + vec3f(bloxdRenderOffset())`)
- **Note**: f32 has finite precision, so distant coordinates can carry error (header note: *"with possible f32 inaccuracy"*)

### `bloxdFragmentBlockPosition`

```wgsl
fn bloxdFragmentBlockPosition(position: vec3f, normal: vec3f) -> vec3i
```

This function is **no longer part of the documented header** (it was through v4), but the engine still accepts it and keeps injecting a definition:

- **Validator**: it is still on the live signature table, so name validation passes in every hook (including vertex hooks)
- **Runtime**: the code generator still injects a definition into the terrain/liquid modules and both model programs — terrain/liquid get `vec3i(floor(position - normal * 0.5)) + bloxdRenderOffset()`, models get a 1/64-block offset variant that snaps placed block models to their cell
- **Caution**: it is a private internal function and may disappear without notice in a future version — use `bloxdWorldPosition()` for continuous values and `flags` for "which block" (for the header exclusion see [Version history: v5](../history/v5.md))

Packs written for v4 that call it keep working. Do not adopt it in new code.

## Default functions (the engine's own behaviour)

### bloxdDefaultVertex

```wgsl
fn bloxdDefaultVertex(vertex: BloxdVertexIn) -> BloxdVertex
// impl: return BloxdVertex(vertex.position);
```

### bloxdDefaultSurface

```wgsl
fn bloxdDefaultSurface(surface: BloxdSurfaceIn) -> BloxdSurface
```

Passes `colour` through, passes `enchantColour` / `overlayColour` unmodified, zeroes `emission` (and passes `alpha` in `BLOXD_ALPHA` variants). **Output structures can only be built through this function.**

### bloxdDefaultLight

```wgsl
fn bloxdDefaultLight(surface: BloxdSurface, light: BloxdLightIn) -> BloxdLight
// impl:
//   let lit = bloxdLitColour(surface, light);
//   return BloxdLight(bloxdApplyFog(lit + surface.emission, light));
```

Literally "apply the engine's recipe, then fog the emission-added result".

### bloxdDefaultSkyLight

```wgsl
fn bloxdDefaultSkyLight(sky: BloxdSkyIn) -> BloxdSky
```

Returns the Earth sky's colour at `sky.position`, computed from the game's sky settings (`luminance` through `tint`) exactly as the engine draws it. To make a sky of your own, start from this return value and overwrite the colour ([Shader hooks: the Sky hook](hooks.md#the-sky-hook-bloxdskylight)).

## Lighting recipe functions

The engine's own lighting recipe, documented as callable WGSL — compose or override the stages individually. Explanations and the flow diagram: [Lighting](lighting.md).

| Function | Signature | Role |
|---|---|---|
| `bloxdShading` | `(light: BloxdLightIn) -> vec3f` | how the face's material & angle light it (Lambert × diffuse + emissive + ambient, clamped 0–1) |
| `bloxdWorldLight` | `(light: BloxdLightIn) -> vec3f` | the world's light here (brightest of block/sky/held, floored by `ambientLightColour`) |
| `bloxdLitColour` | `(surface: BloxdSurface, light: BloxdLightIn) -> vec3f` | the surface's color lit as the engine does (before emission and fog) |
| `bloxdApplyFog` | `(colour: vec3f, light: BloxdLightIn) -> vec3f` | apply this fragment's fog (`mix(colour, fogColour, fogAlpha)`) |

## Shadow functions

The API v5 added the engine's real sun/moon shadow system to the pack API — projected, sun-following shadows cast by blocks, players, mobs and items. `bloxdShadow`, `bloxdAirShadow` and `bloxdAirShadowSteps` are **injected into every pack's compiled module** (like `bloxdFragmentBlockPosition`) and documented in the validator's function table, but are not part of the readable header text.

### bloxdShadow

```wgsl
fn bloxdShadow() -> f32
```

- **Returns**: sunlight or moonlight reaching this fragment — **0 in shadow, 1 lit** — *new in API v5*
- What casts them: **blocks, players, mobs and items** (the engine also excludes the first-person held item — the body you're in would shade it as you turn)
- Behavior (verbatim from the validator's description):
  - fades to 0 as the sun or moon sets, or as the face turns away from the light
  - **1 on `flags.emissive` faces** (a face lit by its own light has no shadow)
  - the light travels along `bloxdShadowDirection()`, so shadows show under a sky with no sun too
- **Callable from**: surface / light hooks
- Recipe: `let sun = mix(shadowColour, litColour, bloxdShadow());` — see [Shadows](../guides/shadows.md)

### bloxdAirShadow

```wgsl
fn bloxdAirShadow(t: f32) -> f32
```

- **Returns**: like `bloxdShadow()`, but at a point **between the camera (t = 0) and this fragment (t = 1)** — *new in API v5* — for light shafts and volumetric rays
- **Facts** (verbatim from the validator's description):
  - **only blocks cast these shadows** (players and mobs do not), **blurred to whole blocks**
  - `t` is clamped to 0–1
- Recipe: sample several `t` values along the view ray and accumulate — [Shadows](../guides/shadows.md)

### bloxdAirShadowSteps

```wgsl
fn bloxdAirShadowSteps(offset: f32, count: u32) -> f32
```

- **Returns**: the mean of `bloxdAirShadow((i + offset) / count)` for `i = 0 to count - 1`, **in one call** — the shorthand for light shafts
- Argument clamping (verbatim from the validator's description): `offset` is clamped to 0–1, `count` to 1 to 2²⁴
- **Callable from**: surface / light hooks
- Recipe: split the view ray into `count` steps and let one `bloxdAirShadowSteps` call do the sampling — simpler than several `bloxdAirShadow` calls

## Sky, clouds and noise

### bloxdSky

```wgsl
fn bloxdSky(direction: vec3f) -> vec3f
```

- **Returns**: the sky's colour in a direction — e.g. for reflections. What `bloxdSkyLight` returns under the Earth sky, or the skybox's colour in games with one. It has the Earth sky's small sun disc, but not the sun, moon, stars or fog drawn over the sky (in UI previews, one daytime colour)
- **Note**: where `bloxdSkyLight` discards, so does the caller
- **Callable from**: surface / light hooks (**other than `bloxdSkyLight`**) and functions those hooks call

### bloxdSetCloudCover

```wgsl
fn bloxdSetCloudCover(cover: f32)
```

- **Meaning**: sets how much of this sky pixel is covered, from 0 (clear, the default) to 1; the last call counts. The stars, sun and moon show only through the share left clear
- **Callable from**: the sky hook only (it does nothing through `bloxdSky`)
- **Recipes**: [hiding the native sun behind a replacement](../recipes/sky.md), [clouds that own the sun](../recipes/clouds.md)

### Noise functions (8)

The header provides noise functions reading the noise texture (`bloxdNoiseTexture` / `bloxdNoiseSampler` — bound by the engine). Callable from every hook and module-scope functions:

| Function | Signature | Characteristics |
|---|---|---|
| `bloxdValueNoise2d` | `(p: vec2f) -> vec4f` | smooth value noise; 4 independent channels (each 0–1); repeats every 256 in x and y |
| `bloxdValueNoise2dLattice` | `(point: vec2i) -> vec4f` | random values at integer coordinates (256 levels); a cheap hash; repeats every 256 |
| `bloxdValueNoise3d` | `(p: vec3f) -> vec4f` | 3D value noise; repeats every 256 along x, y and z |
| `bloxdValueNoise2dSlope` | `(p: vec2f) -> vec3f` | `bloxdValueNoise2d(p).x` and its slope (d/dx, d/dy) in one read |
| `bloxdGradientNoise2d` | `(p: vec2f) -> f32` | simplex (gradient) noise, centred on 0.5, 0–1; repeats about every 209 along slanted directions |
| `bloxdGradientNoise2dPeriodic` | `(p: vec2f, period: vec2f, seed: vec2i) -> vec2f` | 2D simplex tiling every period (both > 0); 2 independent channels; seamless loops |
| `bloxdGradientNoise3d` | `(p: vec3f) -> f32` | 3D simplex; shortest repeat about 34 along slanted directions |
| `bloxdGradientNoise4d` | `(p: vec4f) -> f32` | 4D simplex; seamless 2D loops with time on a circle in z and w |

### Cloud texture reads (3)

Read the cloud texture defined by the `bloxdCloudTexture` hook (unusable without it):

| Function | Signature | Role |
|---|---|---|
| `bloxdCloudTexel` | `(texel: vec2i) -> f32` | the cloud texture's value at that texel (wrapping) |
| `bloxdCloudSignedDistance` | `(texel: vec2i) -> f32` | signed distance, in texels, to the nearest texel of the other kind (capped at ±16) |
| `bloxdCloudSignedDistanceAhead` | `(texel: vec2i, direction: vec2f) -> f32` | `bloxdCloudSignedDistance` counting only the texels ahead — a march that way can skip its next `|r| - 1` steps |

Working recipes for all of these — bake, sky paint, ground shadows — live in [Cloud recipes](../recipes/clouds.md).

## Special functions

### bloxdOpaqueBehind

```wgsl
fn bloxdOpaqueBehind() -> BloxdOpaqueBehind
```

- **Returns**: `BloxdOpaqueBehind` (`hit: bool`, `position: vec3f`, `distance: f32`)
- **Callable from**: surface / light hooks only (the depth texture is FRAGMENT-only)
- **Guard**: wrap in `#ifdef BLOXD_SCENE_DEPTH` (defined in liquid variants)
- **Meaning**: the opaque surface behind this fragment (terrain seen through water); `hit == false` on sky
- **Renamed from v2**: `found` → `hit`
- **In depth**: [Version history: v3](../history/v3.md), "bloxdOpaqueBehind: the exact implementation", and [Engine internals](../internals/rendering-pipeline.md)

## Related

- Using the lighting functions and their order → [Lighting](lighting.md)
- Texture functions → [Texture API](texture-api.md)
- The `bloxdPackInputs` uniform layout → [Pack format](pack-format.md)
