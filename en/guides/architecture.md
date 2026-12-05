# Pack architecture

> Target API: 5 · Type: technical reference

How a *large* shader pack holds together: feature switches, source split, shared functions, the surface→light handoff, and what each choice costs. Written from the structure of the "Ultra" reference pack (`preset_ultra`) — a full-featured pack with real shadows, glinting water and ice, shore foam and 3D clouds — but the patterns apply to any pack past a couple of screens of code.

## One pack, one file, many sources

The loader reads **every `.wgsl` file in the zip** (plus `pack.json`) and concatenates them into a single module, in **path order** — there is no `#include` and no special entry file. `pack.wgsl` is only the *convention* for the entry (the engine's own default pack uses that name); the loader gives it no special treatment, and in the reference's own zip path order puts it sixth, between `light.wgsl` and `water.wgsl`. Nothing breaks, for two reasons: WGSL module-scope declarations are order-independent, and **preprocessor flags are pack-global** — every `#define` is gathered from every file before any `#ifdef` is evaluated, so `light.wgsl` can test `#ifdef SHADOWS` that `pack.wgsl` defines even though it sorts earlier ([Preprocessor](../api/preprocessor.md)). The only order that matters is the initialization of module-scope `var`s ([Pack structure](../getting-started/pack-structure.md)).

```
pack.wgsl        feature switches (#define), tuning constants, the hooks
common.wgsl      hashes, softClip, sun/golden helpers — math only
waves.wgsl       the water surface: wave trains, layers, normals, rings
water.wgsl       water shading: sky mirror, glints, foam, depth
foam.wgsl        shore foam (behind-water geometry)
ice.wgsl         ice material: face lighting, glints, whitening
light.wgsl       the lighting pipeline: shadows, block light, grade
clouds.wgsl      the cloud bake + the sky march
```

**Responsibility split.** Math lives in `common`; one *material* per file; the lighting pipeline — which every material calls — in `light`; geometry-independent atmosphere in `clouds`; and the hooks, the only code the engine has opinions about, in `pack`. If a function is used by two materials, it moves down a level. The payoff is diff-ability and reuse: ice's glints and water's glints share `hashCell` and `hourCycle` without either material knowing the other exists.

Keep your build step trivial and visible (a `cat` in a script, or the export function of your editor); a pack that can't be reassembled from source in one command will drift from its source within a week.

## Which hooks the reference overrides

A pack can define ten render hooks plus the cloud bake; the reference implements exactly six, and each absence is a decision too:

| Hook | Lives in | Why
|---|---|---|
| `bloxdTerrainLight` | `pack.wgsl` | the dispatcher: ice vs. the solid path
| `bloxdModelLight` | `pack.wgsl` | one line — `return solidLight(surface, light);` — models share the terrain's solid grade, so mobs, items and players never look pasted onto the world
| `bloxdLiquidSurface` | `pack.wgsl` | wave normals, depth colour, the opacity stack
| `bloxdLiquidLight` | `pack.wgsl` | mirrored sky, glints, foam, grading, fog
| `bloxdSkyLight` | `pack.wgsl` | the cloud layer, behind `#ifdef CLOUDS`
| `bloxdCloudTexture` | `clouds.wgsl` | the cloud bake, with its helpers

The five that stay at engine defaults: all three **vertex hooks** (the pack moves waves into normals, not geometry — the strictest rule satisfied by not playing), **`bloxdTerrainSurface`** (no per-texel terrain distortion) and **`bloxdModelSurface`** (models keep the engine's own surface treatment). Every hook you write is a variant you must test; a hook you don't need is a hook you don't write.

## Feature switches: `#define` your own

The reference's pack starts with six switches:

```wgsl
// Switches: put // before one to turn it off, or remove it to turn it on.
#define SHADOWS        // Real shadows, not shade under cover
#define SCENE_DEPTH    // Water deepens over its floor, with shore foam
#define SPARKLES       // Glitter in water's glint, and texels that catch light
#define RINGS          // Rings spreading on water
#define ICE_GLINTS     // Ice texels glint now and then
#define CLOUDS         // Clouds as blocks in the sky
```

Everything downstream guards on them: `#ifdef RINGS` around the ring function *and* the ring constants *and* the ring term in the normal. The point is **feature-level removal**: comment out one line and the whole feature — code, constants and cost — vanishes from every variant of the compiled pack.

Read the fine print before adopting this:

- These are **authoring switches**, not runtime options. Each combination compiles to a different pack; the shipped pack has them all fixed. The engine's own macros (`BLOXD_STRICT` / `BLOXD_ALPHA` / `BLOXD_SCENE_DEPTH`) are the runtime variant system — your switches nest *inside* it ([Preprocessor](../api/preprocessor.md)).
- A switch that only removes an *additive term* is mostly cosmetic discipline — dead code is stripped by the compiler anyway. The switches that matter remove **loops and texture reads** (rings' noise loop, the shadow API) or whole hooks (CLOUDS removes `bloxdSkyLight` entirely, restoring the default sky).
- Constants behind a switch must be guarded too (`#ifdef RINGS const RING_STRENGTH ... #endif`) — the validator rejects unused-but-undefined references the moment you flip the switch off. Test-compile your pack with every switch off occasionally; a pack that only compiles with everything on has no switches, only decoration.

## The surface → light handoff

The pipeline calls your **surface hook mid-shader and your light hook at the end, in the same fragment** ([Hook invocation internals](../internals/hook-invocation.md)). That makes a module-scope `var<private>` the natural channel for "what the surface learned, the light needs":

```wgsl
#define SPARKLES   // (the pack's own feature switch, defined in pack.wgsl)

// What the surface hook leaves the light hook.
struct PackWaterLayers {
    waves: vec3f,
    rough: f32,
    drift: vec3f,
    chop: vec3f,
}
struct PackWaterSurface {
    layers: PackWaterLayers,
    rippled: vec3f,   // the normal, tilted by the layers
    thickness: f32,   // of the water the eye looks through
    foam: f32,        // with BLOXD_SCENE_DEPTH, else 0
#ifdef SPARKLES
    glint: vec2f,     // texelGlint()
#else
    sheen: f32,       // sheenTowards()
#endif
}
var<private> packWater: PackWaterSurface;
```

The rules that keep it safe:

- **Zero-init is guaranteed.** A `var<private>` starts zeroed; a variant whose surface hook is absent or early-returns reads sane zeros, never garbage.
- **Write before any early return.** Two reasons: your own light hook shouldn't read last fragment's values, and — sharper — **derivatives read neighbouring pixels**: if helper invocations early-out before the line that computes `bloxdOpaqueBehind()`-based values, the quad's shared `dpdx`/`dpdy` is poison ([Water recipes W11](../recipes/water.md) has the full story).
- **Conditional fields mirror the engine's pattern.** `#ifdef` inside your own structs is exactly how `BloxdSurface.alpha` exists; it keeps feature-off variants compiling.
- **It is per-fragment state, not memory.** Nothing survives between fragments, draws or frames. If you need per-fragment data in the *vertex* hook too — that is a different invocation; recompute.

The same mechanism passes data the API doesn't: `bloxdOpaqueBehind()` is callable from both hooks, but the *reconstructed behind-normal* (a derivative trick) is computed once, in the surface hook, and handed over.

## One lighting pipeline, many materials

The reference's light hooks are three thin adapters over one pipeline:

```wgsl
// The pipeline's shared analysis (Lighting recipes L4): day, sunlit,
// block light and the composed world light, computed once per fragment.
struct PackLighting {
    day: f32,
    sunlit: f32,
    block: vec3f,
    world: vec3f,
}
fn pack_lighting(light: BloxdLightIn) -> PackLighting {
    let day = smoothstep(0.35, 0.85,
        dot(light.skyLightColour, vec3f(0.2126, 0.7152, 0.0722)));
    return PackLighting(day, 1.0, vec3f(0.0), vec3f(1.0));
}

// The hooks are thin adapters over it.
fn bloxdTerrainLight(surface: BloxdSurface, light: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(surface, light);
    let lit = pack_lighting(light);          // once per fragment
    var colour: vec3f;
    if (light.textureId == bloxdTextureIdIce) {
        colour = surface.colour * lit.world; // (material branch: ice)
    } else {
        colour = surface.colour * lit.world; // (the solid path)
    }
    out.colour = bloxdApplyFog(colour, light);
    return out;
}

fn bloxdModelLight(surface: BloxdSurface, light: BloxdLightIn) -> BloxdLight {
    // Models: the same solid path.
    var out = bloxdDefaultLight(surface, light);
    let lit = pack_lighting(light);
    out.colour = bloxdApplyFog(surface.colour * lit.world, light);
    return out;
}
```

The material branch point is `textureId` (terrain only — model faces carry 0) or `flags` (`surface.flags.emissive` routes lava and glowing blocks out of the water path entirely). Everything material-independent — day/night, shadows, block light, the grade, fog — lives in the pipeline; everything material-specific lives behind a function with the same shape: `(surface, light, lit) -> vec3f`.

**The memo is the point.** `pack_lighting(light)` returns a struct (`day`, `sunlit`, `block`, `world`) that ice, water and terrain all consume; `bloxdShadow()` is read exactly once per fragment, inside it. Without the struct, a pack re-derives day/night three times per fragment and reads the shadow map three times.

## Constants as a tuning table

The reference's `pack.wgsl` is a third constants, each with a line comment naming what it does and (where it isn't obvious) its rough range:

```wgsl
const WHITECAP_STRENGTH = 0.08;         // On tall, rough crests.
const CREST_GLOW_STRENGTH = 0.5;        // Sunlight through wave tops.
const DRIFT_FOAM_STRENGTH = 0.32;
const FOAM_WIDTH = 0.7;                 // Blocks out from the shore,
const FOAM_SOLID = 0.45;                // solid this share, then fading.
```

Treat these as **that pack's calibration**, not as standard values: they were tuned against that pack's sky colours, wave heights and grade. When you lift a technique, lift its *structure* and re-tune the numbers against your own sky and grade — the [Water](../recipes/water.md), [Ice](../recipes/ice.md) and [Cloud](../recipes/clouds.md) recipes list each constant with its working range for exactly this reason. Two disciplines keep a constant table honest:

- **One constant, one meaning.** If `WIND_STRENGTH` scales rings, drift foam *and* the sky's haze, tuning the wind means retuning the sky — keep orthogonal dials orthogonal, or document the coupling.
- **Derived constants derive visibly.** `SHADE_COLOUR = vec3f(...) / (SUN_TINT * 1.25)` states its relationship to the sun's tint; a magic number there breaks silently when you retune the sun.

## strict / allow in a big pack

The variant matrix ([Preprocessor](../api/preprocessor.md)) means one pack compiles eight ways. In practice, in a pack of this shape:

- **Vertex hooks**: none at all (the reference moves its waves into normals, not geometry) — the strictest rule satisfied by not playing.
- **`BLOXD_ALPHA`**: only the liquid surface hook writes alpha; it guards the strict floor: `#ifdef BLOXD_STRICT alpha = max(alpha, surface.alpha)` — strict games never get water more see-through than the engine's own.
- **`BLOXD_SCENE_DEPTH`**: every `bloxdOpaqueBehind()` call, and the foam that depends on it, sits behind `#ifdef BLOXD_SCENE_DEPTH` with an `#else` path (assumed depth, no foam) — so the terrain-side variants compile with the same source.
- **Feature switches compose with variant macros.** `#ifdef SPARKLES` inside `#ifdef BLOXD_ALPHA` is fine; what you cannot do is test a variant macro to *decide behaviour* beyond the documented field-visibility facts — the macros say which fields exist, not which game you're in.

## What each feature costs

No measurements here — cost *shape*, to guide where to reach first when FPS drops (see [Performance](performance.md) for method):

| Feature | Per-fragment cost | Notes |
|---|---|---|
| The lighting pipeline (L-sections) | ~2 luma dots, a `pow` chain, one shadow read | runs on *every* fragment — the floor cost |
| Water layers | 4–6 noise-slopes (16–24 hashes), 6 sines | no texture reads; distance-gate the extras |
| Texel glints / sparkles | 1 PCG3D + 1–2 value noise, ice only / water tops | the second hash only on lit texels |
| Shore foam | geometry math + 2 PCG3D | only where `behind.hit` under water tops |
| Rings | 3 noise-slopes in a loop | the most cuttable water feature |
| The cloud march | 2–4 signed-distance reads per *sky* pixel | skip-ahead does the heavy lifting |
| The cloud bake | once, off the frame path | spend freely |

Two structural wins bigger than any micro-optimisation: the `fogAlpha` early-out (skip all liquid shading when fog has won — free horizon water) and `bloxdSetCloudCover` only from the sky hook (it is a no-op elsewhere, so don't waste other hooks' time computing it).

## Checklist for growing a pack

1. Start from the hooks outward: defaults first, one effect, measure.
2. Introduce `pack_lighting()` the moment a second material wants day/night.
3. Add a feature switch per feature, with its constants, and test-compile with it off.
4. Move any function used twice into the shared layer; name constants for what they tune.
5. Keep the single-file assembly one command; verify the shipped file compiles in all 8 variants before distributing ([Testing](testing.md)).

## Related

- [Shader hooks](../api/hooks.md) · [Preprocessor](../api/preprocessor.md) · [Hook invocation internals](../internals/hook-invocation.md)
- [Water recipes](../recipes/water.md) — the handoff and derivative rules in context
- [Performance](performance.md) · [Testing](testing.md)
