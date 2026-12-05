# Ice recipes

> Target API: 5 · Status: Analyzed (techniques extracted from the "Ultra" reference pack, `preset_ultra`; every code block passes a WGSL validator in all 8 variants — not yet verified on device)

The engine lights ice like any other block. What a pack can add: a **directional sheen** from the half-vector, glints that **switch on for whole seconds at a time, on fixed texels** (not crawling shimmer), and a whitening that makes bright ice read as pale, dense frozen water rather than white plastic. The reference pack treats the translucent `ice` texture specially and leaves `ice_brick` (an opaque block) with ordinary lighting — both live in the [texture catalog](../api/texture-catalog.md) as `bloxdTextureIdIce` / `bloxdTextureIdIceBrick`.

Everything here is terrain-light-hook work: ice is a block, so its hooks are the terrain hooks, branched by `textureId`.

## I1. Branching on the ice texture

**What it achieves.** Ice-specific shading for the translucent ice block only, everything else untouched.

```wgsl
fn bloxdTerrainLight(surface: BloxdSurface, light: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(surface, light);
    if (light.textureId == bloxdTextureIdIce) {
        // ice-specific colour (the sections below fill this in)
        out.colour *= vec3f(0.808, 1.036, 0.944);
    }
    return out;
}
```

**Constraints.** `textureId` is **0 for most model faces** (model-owned textures) — model hooks should not branch on it; the terrain hook sees the atlas ids. `ice_brick` is a *different* texture and deliberately not special-cased: it is opaque, and opaque bricks lit as ice would glow at night. Compare by name constant, never by number ([How the texture registry works](../internals/texture-registry.md)).

## I2. Ice face lighting: a curve, not a scale

**What it achieves.** Ice that keeps its glassy, direction-dependent look: bright on sun-facing faces, but falling off *faster than linear* — a power curve on the game's directional term plus a scaled ambient.

**Mathematical principle.** The engine's `directional` (summed Lambert) responds linearly; raising it to a power < 1 (`pow(directional, 0.876)`) *lifts* the mid-range — faces between "facing the sun" and "edge-on" stay visible, edge-on faces still drop. The reference multiplies by a fixed face light first (`0.483 · directional^0.876`) so the curve and the gain are independent dials, and scales ambient by 1.18 to keep interior faces from going grey.

```wgsl
const packIceFaceLight = 0.483;   // directional light on ice: this
const packIceFaceCurve = 0.876;   // times it, raised to this power
const packIceAmbient = 1.179;     // ambient light times this
const packIceTint = vec3f(0.808, 1.036, 0.944);

fn bloxdTerrainLight(surface: BloxdSurface, light: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(surface, light);
    if (light.textureId == bloxdTextureIdIce && bloxdLit()) {
        var faces = light;
        faces.directional = packIceFaceLight
            * pow(max(light.directional, 1e-6), packIceFaceCurve);
        faces.ambient = light.ambient * packIceAmbient;
        // Re-light the albedo with the rebuilt face terms (engine path).
        out.colour = surface.colour * packIceTint
            * saturate(faces.ambient + faces.directional * faces.diffuse
                + faces.emissive);
        out.colour = bloxdApplyFog(out.colour, light);
    }
    return out;
}
```

**Tuning.** `packIceFaceLight` sets overall brightness (0.4–0.6); `packIceFaceCurve` the falloff shape — 1.0 is the game's own linear response, lower (0.8–0.9) is glassier, higher (1.1–1.3) is harder like stone. These three numbers are the reference pack's calibration for *its* grade (L7 in [Lighting recipes](lighting.md)); re-tune after your own grading.

**Failures and fixes.** Ice dark at noon: your grade multiplies twice — apply face lighting *or* the engine default, not both (the reference rebuilds from `surface.colour`, discarding `litColour` for ice only). `max(directional, 1e-6)` matters: `pow` of 0 to a fractional power is undefined-ish territory that some drivers treat as 0, others as NaN.

## I3. The wide sheen

**What it achieves.** A soft highlight that travels across the ice as you walk — the broad cousin of a specular lobe, cheap and stable enough to run on every ice fragment.

**Mathematical principle.** Blinn half-vector facing — `dot(normal, normalize(toEye + sunDir))` — raised to a *low* power (4), gated three ways: the sun is up (`smoothstep(0, 0.2, sun.y)`), the sky is open (`smoothstep(0.45, 0.98, skyLight)`), and (with real shadows) the fragment is out of shadow. The sheen uses the **engine's skyLightColour** rather than the sun's own tint, so it follows whatever sky the game (or another pack's sky) shows.

```wgsl
const packIceSheen = 0.1377;      // the sun's sheen strength
const packIceSheenFocus = 4.0;    // higher is narrower

fn bloxdTerrainLight(surface: BloxdSurface, light: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(surface, light);
    if (light.textureId == bloxdTextureIdIce && bloxdLit()) {
        let sunDirection = bloxdSunDirection();
        let eye = bloxdEyePosition();
        let halfway = normalize(eye - light.position) + sunDirection;
        let facing = saturate(dot(light.normal, halfway)
            / max(length(halfway), 1e-4));
        let shown = smoothstep(0.0, 0.2, sunDirection.y)
            * smoothstep(0.45, 0.98, light.skyLight);
        // Sunlit: with real shadows, multiply by bloxdShadow() here (I4).
        out.colour += light.skyLightColour * shown * packIceSheen
            * pow(facing, packIceSheenFocus);
        out.colour = bloxdApplyFog(out.colour, light);
    }
    return out;
}
```

**Tuning.** `packIceSheenFocus` 2–8: low reads as sheen, high as a spot. Sheen colour: `skyLightColour` follows the sky; swap for a sun tint (`sunColour`-style, see [Water recipes W6](water.md)) if you want golden-evening ice.

## I4. Stable world-texel glints

**What it achieves.** The centrepiece: sparkles that belong to the *ice* — each glint lives on one fixed texel, switches fully on for a moment every 5–10 seconds, then rests. The field twinkles; no pixel crawls.

**Mathematical principle.** Four ideas, all from the same 3D hash.

1. **World-stable texel identity** — `floor(position·8 − normal·0.5)` is the texel just inside the face; `+ renderOffset·8` moves it to world coordinates so the same crystal of ice keeps the same random values wherever you stand. (The `− normal·0.5` bias keeps boundary pixels from flipping between two texels' hashes — see [Water recipes W8](water.md).)
2. **Whole-texel evaluation** — the highlight is evaluated **at the texel's centre**, not at the fragment's position. The whole texel then faces the light or doesn't, as one: that is the difference between "glinting texels" and per-pixel shimmer.
3. **Sparse picking** — `random.z >= 1 − share·highlight`: only a share of texels *inside the highlight* are candidates, so the sun's reflection path sparkles densely and the rest of the ice stays quiet.
4. **Duty-cycled blinking** — a wrap-safe hourly cycle (`hourCycle`, [Math toolbox](math.md)) with a *per-texel* random period (5–10 s) and phase; the glint is on for a fixed share of its cycle. And the whiteness amount is a *fourth* random value — hashed from a texel far above (`texel + (0, 1048576, 0)`) so it is independent of the first three without another hash design.

```wgsl
fn pack_hashCell(cell: vec3i) -> vec3f {
    // PCG3D (Jarzynski & Olano, "Hash Functions for GPU Rendering"):
    // three random values per whole-number cell.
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
// 0-1 through a cycle that runs a whole number of times per hour, so
// bloxdSeconds()'s 3600 s wrap never jumps.
fn pack_hourCycle(cyclesPerHour: f32, offset: f32) -> f32 {
    let hour = (bloxdSeconds() % 3600.0) / 3600.0;
    return fract(hour * floor(cyclesPerHour) + offset);
}

const packBlockTexels = 8.0;      // texels along a block's texture
const packIceGlintShare = 0.34;   // share of texels that can glint
const packIceGlintFocus = 4.0;    // highlight tightness for the picking
const packIceGlintFloor = 0.4;    // wider floor so edges get candidates
const packIceGlintOn = 0.15;      // share of its 5-10 s cycle a glint is on
const packIceGlintColour = vec3f(0.92, 1.0, 1.0);

// How much this texel glints right now (0 or a whitening amount).
fn pack_iceGlint(light: BloxdLightIn, sunlit: f32) -> f32 {
    let sunDirection = bloxdSunDirection();
    let eye = bloxdEyePosition();

    // World-stable texel identity.
    let texel = floor(light.position * packBlockTexels - light.normal * 0.5);
    let worldTexel = vec3i(texel) + bloxdRenderOffset() * i32(packBlockTexels);
    let random = pack_hashCell(worldTexel);

    // The highlight at the texel's centre, so it glints or doesn't as a whole.
    let centre = (texel + 0.5 + light.normal * 0.5) / packBlockTexels;
    let centreHalfway = normalize(eye - centre) + sunDirection;
    let centreFacing = saturate(dot(light.normal, centreHalfway)
        / max(length(centreHalfway), 1e-4));
    let highlight = max(pow(centreFacing, packIceGlintFocus),
        centreFacing * packIceGlintFloor);

    // Sparse candidates inside the highlight, each on its own 5-10 s cycle.
    let picked = random.z >= 1.0 - packIceGlintShare * highlight;
    let cycle = pack_hourCycle(360.0 + random.x * 360.0, random.y);
    let on = picked && cycle < packIceGlintOn;
    if (!on) {
        return 0.0;
    }

    // A fourth random value: the hash of a texel far above.
    let whiteness = pack_hashCell(worldTexel + vec3i(0, 1048576, 0)).x;
    let shown = smoothstep(0.0, 0.2, sunDirection.y)
        * smoothstep(0.45, 0.98, light.skyLight) * sunlit;
    return shown * whiteness;
}

fn bloxdTerrainLight(surface: BloxdSurface, light: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(surface, light);
    if (light.textureId == bloxdTextureIdIce && bloxdLit()) {
        let glint = pack_iceGlint(light, 1.0);
        // The glint colour: ice tinted towards its own pale colour.
        out.colour = mix(surface.colour * vec3f(0.808, 1.036, 0.944),
            packIceGlintColour * max(surface.colour.r,
                max(surface.colour.g, surface.colour.b)), glint);
        out.colour = bloxdApplyFog(out.colour, light);
    }
    return out;
}
```

**Tuning.** `packIceGlintShare` 0.2–0.5 with `packIceGlintOn` 0.1–0.25: more texels on longer, or fewer and brighter — the second reads colder. The cycle spread `360 + random·360` gives 5–10 s periods; widen for lazier ice. The `1048576` offset can be any distinct integer — see [salted cells](math.md) — the far cell is just belt-and-braces.

**Failures and fixes.**
- **Glints crawl with the camera** — you hashed render texels without `bloxdRenderOffset()·8`.
- **Glints shimmer within one texel** — you evaluated `facing` at the fragment instead of the texel centre.
- **All texels blink in sync** — you shared one cycle; the period and phase must both come from the texel's own hash.
- **Glints under roofs / at night** — the `shown` gates (sun height, skyLight, shadow) are missing.
- **The whole highlight lights up instead of sparkling** — `picked` is always true: the share multiplies the *highlight* (`share·highlight`), so candidates exist mainly inside it.

**Performance.** One PCG3D (plus a second for whiteness, only on `on` texels) and one `pow` per ice fragment. Not free, but bounded: gate it off beyond viewing distance, and remember `textureId == ice` already excludes most of the world.

## I5. AO-preserving glints and brightness whitening

**What it achieves.** Two integration problems solved: glints that *dim into corners* instead of lighting them up (preserving ambient occlusion), and bright ice that turns **pale and desaturated** — like compressed snow — instead of clipping to white plastic.

**Mathematical principle.** Ambient occlusion lives in `surface.colour` (it is texture × tint × AO). Ice texels are near-white (peak 0.97–1) *before* AO, so AO shows as a reduced peak — meaning: scaling the glint colour by the texel's own peak channel (`peak(colour)`), with a power curve on the face's directional term for extra depth, keeps the occlusion. Whitening: judge "how bright would this be outdoors by day" by re-shading with `skyLight = 1` (so the judgement is the same in caves and at night), then `smoothstep` from a brightness range into a mix towards `vec3f(peak)` — grey in the sense of *equal channels*, which reads as pale, not saturated-to-white.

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
fn pack_hourCycle(cyclesPerHour: f32, offset: f32) -> f32 {
    let hour = (bloxdSeconds() % 3600.0) / 3600.0;
    return fract(hour * floor(cyclesPerHour) + offset);
}
fn pack_peak(colour: vec3f) -> f32 {
    return max(colour.r, max(colour.g, colour.b));
}

const packBlockTexels = 8.0;
const packTopFaceLight = 0.9;      // the game's directional light on top faces
const packIceGlintShare = 0.34;
const packIceGlintFocus = 4.0;
const packIceGlintFloor = 0.4;
const packIceGlintOn = 0.15;
const packIceGlintCurve = 0.735;   // glints dim on dim faces: a power
const packIceTint = vec3f(0.808, 1.036, 0.944);
const packIceGlintColour = vec3f(0.92, 1.0, 1.0);
const packIcePaleFrom = 0.928;     // paler from this brightness
const packIcePaleTo = 1.031;       // fully by this
const packIcePale = 0.346;         // this far towards grey
const packIceSheen = 0.1377;
const packIceSheenFocus = 4.0;
const packIceSheenLift = 0.469;    // sheen brightens by it times this
const packIceSheenPale = 2.583;    // and pales by it times this

fn pack_iceGlintAmount(light: BloxdLightIn) -> f32 {
    let sunDirection = bloxdSunDirection();
    let eye = bloxdEyePosition();
    let texel = floor(light.position * packBlockTexels - light.normal * 0.5);
    let worldTexel = vec3i(texel) + bloxdRenderOffset() * i32(packBlockTexels);
    let random = pack_hashCell(worldTexel);
    let centre = (texel + 0.5 + light.normal * 0.5) / packBlockTexels;
    let centreHalfway = normalize(eye - centre) + sunDirection;
    let centreFacing = saturate(dot(light.normal, centreHalfway)
        / max(length(centreHalfway), 1e-4));
    let highlight = max(pow(centreFacing, packIceGlintFocus),
        centreFacing * packIceGlintFloor);
    let picked = random.z >= 1.0 - packIceGlintShare * highlight;
    let cycle = pack_hourCycle(360.0 + random.x * 360.0, random.y);
    if (!(picked && cycle < packIceGlintOn)) {
        return 0.0;
    }
    let whiteness = pack_hashCell(worldTexel + vec3i(0, 1048576, 0)).x;
    return smoothstep(0.0, 0.2, sunDirection.y)
        * smoothstep(0.45, 0.98, light.skyLight) * whiteness;
}

fn bloxdTerrainLight(surface: BloxdSurface, light: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(surface, light);
    if (light.textureId == bloxdTextureIdIce && bloxdLit()) {
        // 1. The sheen (I3), and the glint amount (I4).
        let sunDirection = bloxdSunDirection();
        let eye = bloxdEyePosition();
        let halfway = normalize(eye - light.position) + sunDirection;
        let facing = saturate(dot(light.normal, halfway)
            / max(length(halfway), 1e-4));
        let shown = smoothstep(0.0, 0.2, sunDirection.y)
            * smoothstep(0.45, 0.98, light.skyLight);
        let sheen = light.skyLightColour * shown * packIceSheen
            * pow(facing, packIceSheenFocus);
        let glint = pack_iceGlintAmount(light);

        // 2. AO-preserving glints: dim with the face's own light. Ice texels'
        // brightest channel is 0.97-1 before AO, so scaling the glint colour
        // by it keeps the occlusion.
        let faceLit = pow(saturate(light.directional / packTopFaceLight),
            packIceGlintCurve);
        let glinted = mix(surface.colour * packIceTint,
            packIceGlintColour * pack_peak(surface.colour), glint * faceLit);

        // 3. Paler where brightest, judged outdoors by day (so the judgement
        // is the same anywhere), and in the sheen.
        let lift = sheen * packIceSheenLift;
        var outdoors = light;
        outdoors.skyLight = 1.0;
        let outdoorPeak = pack_peak(glinted * saturate(
            outdoors.ambient * 1.179 + outdoors.directional
            * outdoors.diffuse) + lift);
        let edge = smoothstep(packIcePaleFrom, packIcePaleTo, outdoorPeak)
            * packIcePale;

        // 4. Light, then whiten past the peak.
        var faces = light;
        faces.directional = 0.483 * pow(max(light.directional, 1e-6), 0.876);
        faces.ambient = light.ambient * 1.179;
        let lit = glinted * saturate(faces.ambient
            + faces.directional * faces.diffuse + faces.emissive) + lift;
        let pale = saturate(edge + pack_peak(sheen) * packIceSheenPale);
        var colour = mix(lit, vec3f(pack_peak(lit)), pale);
        out.colour = bloxdApplyFog(colour, light);
    }
    return out;
}
```

(The reference applies its own `faceShade`/`grade` chain between steps 3 and 4 — the full integration, with shadows and grading, is [Lighting recipes](lighting.md); the block above is the ice-specific essence, self-contained.)

**Tuning.** `packIcePaleFrom/To` bracket "bright but not clipping" — 0.9→1.05 whitens only near-white texels; 0.5→0.8 whitens half the block (slush). `packIcePale` is the mix amount: 0.3 subtle, 0.7 is snowfield. `packIceGlintCurve` 0.6–0.9: how strongly corners swallow glints.

**Failures and fixes.**
- **Ice like white plastic** — you clamped or scaled RGB uniformly; the fix *is* the `mix` towards `vec3f(peak)`: equal channels, never past the original peak.
- **Glints light up dark corners** — the `faceLit` scaling is missing or computed from `ambient` (flat) instead of `directional` (face-dependent).
- **Whitening flickers as day turns** — the brightness judgement must be *outdoors by day by construction* (the `skyLight = 1` trick), not read from the live light.

## Performance notes

- All per-fragment costs are hashes and `pow`s — no texture reads. The heavy parts (glint hash) only run on `textureId == ice` faces.
- The second hash (`whiteness`) runs only when a glint is `on` — keep it inside the early-out.
- Whitening's re-shade (`outdoors`) reuses the same `light` struct; it is arithmetic, not an API call.

## Related

- [Lighting recipes](lighting.md) — the face-shading and grading chain ice plugs into
- [Water recipes](water.md) — texel-stable glints on water, the same hash family
- [Math toolbox](math.md) — `pack_hashCell` (PCG3D), `hourCycle`, `peak`
- [How the texture registry works](../internals/texture-registry.md) — named texture constants
