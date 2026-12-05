<!-- audit2-sha256: 47b0dcbb9a2a4b82b477751542c632b05e2e886a224b2bc7986d21bf51bb505a -->
<!-- @pre -->
## Pack-defined flags

`#define NAME` declares a flag **of your own**; test it with `#ifdef` / `#ifndef` anywhere in the pack — including from a *different file*:

```wgsl
// light.wgsl — tests SHADOWS, which pack.wgsl defines
#ifdef SHADOWS
fn packSunShadow() -> f32 { return bloxdShadow(); }
#endif
```

**Flags are defined for the whole pack.** The preprocessor gathers every `#define` from every file *before* it evaluates any `#ifdef`, so file order never matters for flags. The reference pack defines its six switches in `pack.wgsl` and `light.wgsl` — which sorts *before* `pack.wgsl` in the loader's path-ordered concatenation — tests `#ifdef SHADOWS` all the same ([Pack structure](../getting-started/pack-structure.md)). A switch lives wherever it reads best; it does not have to precede its uses.

An `#ifdef` on a flag your pack never defines simply evaluates **false** — that is precisely how a feature switch turns a feature off (comment out the `#define`, every guarded block vanishes). The exception is reserved names: the `bloxd` prefix is engine-only, so testing a `bloxd`-spelled name that is not one of the three official macros fails validation and the message lists the official set.

The rules, in the validator's own words:

- **No values.** *"#define takes only a flag name; values use const."* A flag is on/off; a `const` carries the number.
- **Engine names are off-limits.** *"Names starting with bloxd, in any case, are reserved for the engine, so packs can't #define them."*
- **No defines inside conditionals.** *"#define can't be inside #ifdef, #ifndef or #else; flags are defined for the whole pack."* A flag cannot be conditional, and there is no `#undef` and no `#elif`.
- **Only the five directives exist.** Any other `#` line: *"A line starting with # must be #define, #ifdef, #ifndef, #else or #endif."* / *"`<name>` isn't supported; packs can use #define, #ifdef, #ifndef, #else and #endif."*
- **One `#else` per block.** A second: *"This #ifdef or #ifndef already has an #else."* A stray `#else`/`#endif`: *"… has no #ifdef or #ifndef to belong to."*

> The reference pack turns each of its six features into a flag (`SHADOWS`, `SCENE_DEPTH`, `SPARKLES`, `RINGS`, `ICE_GLINTS`, `CLOUDS`) so that code, constants and cost vanish together when one line is commented out ([Pack architecture](../guides/architecture.md)).

<!-- @archnew -->
The loader reads **every `.wgsl` file in the zip** (plus `pack.json`) and concatenates them into a single module, in **path order** — there is no `#include` and no special entry file. `pack.wgsl` is only the *convention* for the entry (the engine's own default pack uses that name); the loader gives it no special treatment, and in the reference's own zip path order puts it sixth, between `light.wgsl` and `water.wgsl`. Nothing breaks, for two reasons: WGSL module-scope declarations are order-independent, and **preprocessor flags are pack-global** — every `#define` is gathered from every file before any `#ifdef` is evaluated, so `light.wgsl` can test `#ifdef SHADOWS` that `pack.wgsl` defines even though it sorts earlier ([Preprocessor](../api/preprocessor.md)). The only order that matters is the initialization of module-scope `var`s ([Pack structure](../getting-started/pack-structure.md)).

<!-- @hooks -->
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

<!-- @psnew -->
- Multiple `.wgsl` files are concatenated into a single module, so you can split code across files and subdirectories. File names are unrestricted. Files are concatenated in **lexicographic order by path** (module-scope declarations are order-independent; the only order-sensitive code is the initialization of module-scope `var`s — never `#define`/`#ifdef`, because preprocessor flags are gathered from the whole pack before any conditional is evaluated, see [Preprocessor](../api/preprocessor.md)). Non-`.wgsl` files (such as README files) are ignored.

<!-- @manifest -->
## The smallest manifest that loads

`apiVersion` plus `name` is all validation requires — the optional fields are optional in practice, not just in schema. The reference "Ultra" pack ships a manifest of exactly three fields and 64 bytes:

```json
{ "apiVersion": 5, "name": "Ultra Preset", "author": "Bloxd" }
```

No `description` (the settings UI simply shows nothing extra), and no `keepCircleShadows` — so in games that cast entity sun shadows, the pack's use of `bloxdShadow()` makes the engine drop the circular blob shadows under players and mobs, which is the look that pack wants anyway ([Shadows](../guides/shadows.md)). Every field you omit is a behaviour you accept the default for; the minimal manifest is a statement, not a shortcut.

<!-- @stack -->
**The full opacity stack, in the reference's order.** The listing above shows the depth core; the shipped `bloxdLiquidSurface` composes five terms, one per feature, in one place: the depth body (`SHALLOW_ALPHA`→`DEEP_ALPHA` by thickness) → the even grazing mix → with `SPARKLES` the fixed texels **add** opacity (`+ glint.x · TEXEL_GLINT · TEXEL_GLINT_ALPHA` — glinting texels read as light sitting *on* the surface, not a decal under it, W8) → with `BLOXD_SCENE_DEPTH` shore foam **maxes** it (`max(alpha, foam · FOAM_OPACITY)` — foam is never see-through, W11) → and only then the strict floor and the clamp. Add-then-max, never nested mixes: each feature contributes exactly one term and can be switched off without touching the others.

<!-- @rownew -->
| `TEXEL_GLINT_SHARE` / `TEXEL_GLINT_FOCUS` / `TEXEL_GLINT_ALPHA` | 0.3 / 450 / 0.6 | 0.15–0.5 / 300–700 / 0.3–0.8 | sparse glinting texels / their width / the opacity they add |