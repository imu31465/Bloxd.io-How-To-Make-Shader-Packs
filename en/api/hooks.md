# Shader hooks

> Target API: 5 · Status: Verified

Packs can define **10 hooks**. Three of the four render targets (programs) — Terrain / Liquid / Model — combine with the 3 pipeline stages, all optional (undefined means engine default); the fourth, Sky, is a single hook. A dedicated `bloxdCloudTexture` hook bakes the cloud texture (optional).

## 10 hooks + the cloud texture hook

| Hook | Program | Stage | Arguments | Returns | Run condition |
|---|---|---|---|---|---|
| `bloxdTerrainVertex` | Terrain | vertex | `BloxdVertexIn` | `BloxdVertex` | allow variants only (**defining it in strict is itself an error**) |
| `bloxdTerrainSurface` | Terrain | surface | `BloxdSurfaceIn` | `BloxdSurface` | always |
| `bloxdTerrainLight` | Terrain | light | `BloxdSurface`, `BloxdLightIn` | `BloxdLight` | always |
| `bloxdLiquidVertex` | Liquid | vertex | `BloxdVertexIn` | `BloxdVertex` | allow only |
| `bloxdLiquidSurface` | Liquid | surface | `BloxdSurfaceIn` | `BloxdSurface` | always |
| `bloxdLiquidLight` | Liquid | light | `BloxdSurface`, `BloxdLightIn` | `BloxdLight` | always |
| `bloxdModelVertex` | Model | vertex | `BloxdVertexIn` | `BloxdVertex` | allow only |
| `bloxdModelSurface` | Model | surface | `BloxdSurfaceIn` | `BloxdSurface` | always |
| `bloxdModelLight` | Model | light | `BloxdSurface`, `BloxdLightIn` | `BloxdLight` | always |
| `bloxdSkyLight` | Sky | sky | `BloxdSkyIn` | `BloxdSky` | always |
| `bloxdCloudTexture` | (cloud texture bake) | — | `vec2i` | `f32` | required to use the cloud texture functions |

## What each program draws

| Program | Draws | Water when no Liquid hook exists |
|---|---|---|
| **Terrain** | every block except water and block models | — |
| **Liquid** | water | **no Terrain hook runs on water either** (water keeps its default look) |
| **Model** | block models (slabs, stairs, plants, crops, cobwebs), held/dropped/thrown items, players, mobs, NPCs, armour, cosmetics | — |
| **Sky** | the Earth sky (the sky most games show). Skyboxes and the sun, moon and stars are **not hooked** | — |

Packs without a Liquid hook run **neither Terrain nor Liquid hooks on water** (the v4-era "terrain covers water" behaviour is gone).

## Stage roles

- **Vertex** — move vertex positions (grass sway, waves). Vertex animation disables the whole pack in strict games, so `#ifndef BLOXD_STRICT` is mandatory
- **Surface** — the material output: `colour` / `alpha` (conditional) / `emission` / `enchantColour` / `overlayColour`
- **Light** — the final color; takes the surface output plus `BloxdLightIn`. Its return value is the on-screen color
- **Sky** — the sky's color, computed from `BloxdSkyIn` (see below)

## Signatures

Types must match exactly (argument names are free):

```wgsl
fn bloxdTerrainVertex(vertex: BloxdVertexIn) -> BloxdVertex {
    return bloxdDefaultVertex(vertex);
}

fn bloxdTerrainSurface(surface: BloxdSurfaceIn) -> BloxdSurface {
    return bloxdDefaultSurface(surface);
}

fn bloxdTerrainLight(surface: BloxdSurface, light: BloxdLightIn) -> BloxdLight {
    return bloxdDefaultLight(surface, light);
}
// bloxdLiquid* / bloxdModel* take the same argument and return types

fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    return bloxdDefaultSkyLight(sky);
}

fn bloxdCloudTexture(texel: vec2i) -> f32 {
    // bake the cloud texture one texel at a time (see below)
    return 0.0;
}
```

## The Sky hook (`bloxdSkyLight`)

Runs when the Earth sky (the sky most games show) is drawn. The default Earth sky is exactly what `bloxdDefaultSkyLight(sky)` returns, computed from the game's sky settings (`luminance` / `turbidity` / `rayleigh` / `tint`, …). To make a sky of your own, start from that return value and overwrite the colour.

- **Not hooked**: skyboxes (`gloomy` / `interstellar` / `space_*`, …) and the sun, moon and stars. They are drawn after the hook, showing only through the share left clear by `bloxdSetCloudCover`
- **Overlays**: fog, then the day/night cycle's stars, then its sun and moon are drawn over the sky after this hook (their opacities are in `BloxdSkyIn`)
- **The sky for reflections**: surface / light hooks can read the sky's colour in any direction with [`bloxdSky(direction)`](functions.md#bloxdsky)
- **Recipes**: [Sky, sun and moon](../recipes/sky.md) — hiding the native bodies behind `bloxdSetCloudCover` and painting replacements

## The cloud texture hook (`bloxdCloudTexture`)

Required to use `bloxdCloudTexel` / `bloxdCloudSignedDistance` / `bloxdCloudSignedDistanceAhead`. The cloud texture is 512×512 (`bloxdCloudTextureSize`), baked once per texel outside any draw (to move a pattern, offset the texels you read; for no seam, make the hook repeat every `bloxdCloudTextureSize`).

Inside this hook you **may read the noise functions**, but not accessors (`bloxdTexel`, …), derivatives, `discard`, the functions that return the same value for the entire frame (`bloxdEyePosition`, …), nor `bloxdWorldPosition`.

Recipes that bake and read it — cumulus, cirrus, drift, ground shadows — live in [Cloud recipes](../recipes/clouds.md).

## Special-function call restrictions

The engine's validator restricts which hooks may reach certain functions (violations fail with dedicated "reaches" diagnostics):

| Function | Callable from | Guard |
|---|---|---|
| `bloxdTexel` | surface / light hooks only | — |
| `bloxdTextureSize` | surface / light hooks only | — |
| `bloxdTexelNeighbourhood` | surface / light hooks only | — |
| `bloxdSky` | surface / light hooks only (other than `bloxdSkyLight`) | — |
| `bloxdOpaqueBehind` | surface / light hooks (meaningful in liquid variants) | `#ifdef BLOXD_SCENE_DEPTH` |
| `bloxdSetCloudCover` | the sky hook only | — |

> `bloxdFragmentBlockPosition` is no longer in the documented header, but the engine still injects and accepts it — see [Functions: bloxdFragmentBlockPosition](functions.md#bloxdfragmentblockposition). It was the one special function callable from vertex hooks; for new code prefer `flags` for "which block is this".

## Fallbacks and sharing

- Undefined hook → that stage behaves as the engine default (`bloxdDefaultVertex` / `bloxdDefaultSurface` / `bloxdDefaultLight` / `bloxdDefaultSkyLight`)
- **Share processing across hooks** with a module-scope function called from both:

```wgsl
fn sharedSurface(s: BloxdSurfaceIn) -> BloxdSurface {
    var out = bloxdDefaultSurface(s);
    out.colour *= vec3f(1.02);
    return out;
}

fn bloxdTerrainSurface(surface: BloxdSurfaceIn) -> BloxdSurface {
    return sharedSurface(surface);
}

fn bloxdModelSurface(surface: BloxdSurfaceIn) -> BloxdSurface {
    return sharedSurface(surface);
}
```

## Related

- The official default template with all 10 hooks → [Getting Started: Shader hooks](../getting-started/hooks.md)
- Every field of each struct → [Input/output structures](structures.md)
- Noise functions and cloud texture reads → [Functions](functions.md)
- Hook invocation internals → [Engine internals: Hook Invocation](../internals/hook-invocation.md)
