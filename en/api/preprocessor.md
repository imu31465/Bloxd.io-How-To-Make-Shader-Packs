# Preprocessor

> Target API: 5 · Status: Analyzed (restored from the live validator)

Conditional compilation supports only `#define NAME` (no value) / `#ifdef` / `#ifndef` / `#else` / `#endif`. The `#` goes at the start of a line (inside functions is fine). Flag-name matching is case-insensitive; a wrong `#ifdef` name makes the error message list the official set.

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

## Defined macros (3)

| Macro | Defined in | Typical use |
|---|---|---|
| `BLOXD_STRICT` | strict-game variants (strict.terrain / strict.liquid / strict.model) | `#ifndef BLOXD_STRICT` around whole vertex hooks and `discard` |
| `BLOXD_ALPHA` | variants where `BloxdSurface.alpha` exists — all liquid + non-strict terrain/model | wrap alpha-touching code |
| `BLOXD_SCENE_DEPTH` | all liquid variants | wrap `bloxdOpaqueBehind()` calls |

## Macro × variant matrix

| Variant | `BLOXD_STRICT` | `BLOXD_ALPHA` | `BLOXD_SCENE_DEPTH` |
|---|---|---|---|
| `allow.terrain` | – | ✓ | – |
| `allow.liquid` | – | ✓ | ✓ |
| `allow.model` | – | ✓ | – |
| `allow.sky` | – | ✓ | – |
| `strict.terrain` | ✓ | – | – |
| `strict.liquid` | ✓ | ✓ | ✓ |
| `strict.model` | ✓ | – | – |
| `strict.sky` | ✓ | – | – |

Terrain / liquid / model / sky differences are **separate programs, not macros** — `#ifdef BLOXD_TERRAIN` does not exist.

## Removed macros

- **`BLOXD_LIGHTING`** — removed in v5. Lighting state is a runtime question for [`bloxdLit()`](lighting.md#bloxdlit--the-gate), not a compile branch. Using it fails validation with:

> *"BLOXD_LIGHTING was removed in apiVersion 5; test bloxdLit() in code instead."*

v4 migration pattern:

```wgsl
// v4 (fails validation on v5)
#ifdef BLOXD_LIGHTING
fn bloxdTerrainLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight { ... }
#endif

// v5 (migrated)
fn bloxdTerrainLight(surface: BloxdSurface, light: BloxdLightIn) -> BloxdLight {
    if (!bloxdLit()) { return bloxdDefaultLight(surface, light); }
    // ... lighting-enabled processing
}
```

## Example

```wgsl
fn bloxdTerrainSurface(s: BloxdSurfaceIn) -> BloxdSurface {
    var out = bloxdDefaultSurface(s);
    out.colour = out.colour * vec3f(1.0, 0.9, 0.8);
    #ifdef BLOXD_ALPHA                          // terrain has alpha only in allow
    out.alpha = s.alpha;
    #endif
    return out;
}

#ifndef BLOXD_STRICT                            // vertex hooks always need this guard
fn bloxdTerrainVertex(v: BloxdVertexIn) -> BloxdVertex {
    var out = bloxdDefaultVertex(v);
    out.position.y += sin(bloxdSeconds()) * 0.05;
    return out;
}
#endif
```

## Macros shape the structs

- `BloxdSurface.alpha` exists only inside `#ifdef BLOXD_ALPHA`
- `bloxdOpaqueBehind()` is callable only inside `#ifdef BLOXD_SCENE_DEPTH`

See [Structures](structures.md#conditional-fields--macros).

## Related

- [Getting Started: Variants](../getting-started/variants.md) · [Engine Internals: Shader Validation](../internals/shader-validation.md)
