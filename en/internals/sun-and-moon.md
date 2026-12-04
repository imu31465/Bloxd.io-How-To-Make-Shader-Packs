# The sun and the moon

> Target API: 5 · Type: technical reference
`bloxdSunDirection()` reads a sun-direction buffer that is rewritten only when the skybox type changes. The deciding condition is not whether the sky visibly contains a sun, but **whether the skybox is of the `earth` type**.

| Skybox | `bloxdSunDirection()` |
|---|---|
| `default` (procedural sky) | Non-zero (defaults below) |
| `gloomy` / `interstellar` / `space_*` (cube textures) | **Always (0,0,0)** |

When `bloxdSunDirection()` returns a nonzero vector, the moon's direction is `-bloxdSunDirection()` (the engine places it directly opposite the sun). If it returns zero, this function does not reveal the moon's actual direction. Night is judged by the sun's elevation: the moon is above the horizon when `bloxdSunDirection().y < 0` (the sun is below the horizon). In default worlds the sun is static, so the moon is static too; only worlds implementing a day/night cycle see it move.

The default-world sun direction is about `(-0.56, 0.81, -0.18)` (unit vector computed from inclination = −0.2 / azimuth = 0.55, static). Use this value as a reference when estimating highlight directions while testing packs.

The engine does not provide a built-in day/night cycle. The inclination remains static; worlds that implement a moving cycle update it in game logic, and `bloxdSunDirection()` reflects each update.

Terrain uses only two directional lights, both created when the scene starts. Their **direction and intensity stay fixed throughout the day and night**. In other words, terrain brightness does not vary with time; the day/night appearance comes only from the skybox and `bloxdSunDirection()`. Packs that darken terrain at night must estimate the time of day themselves from `bloxdSunDirection()`, as in the `sunPresent` technique in [Designing night looks](../guides/night.md).

## How the engine draws them (and why packs repaint instead)

The sun, moon and stars have **no hooks** — "skyboxes and the sun, moon and stars don't use hooks" is the header's own wording. What the engine draws, from the renderer's sky pipeline:

| Body | What it is | Angular size |
|---|---|---|
| Sun | a camera-facing 1×1 billboard plane, scaled to 12% of its distance, textured `dayNight/sun.png` (8×8: a white square with a yellow rim) | `2 × atan(0.06)` ≈ **6.9°** across |
| Moon | the same construction at 10%, textured `dayNight/moon.png` (8×8: a pale two-tone square) | `2 × atan(0.05)` ≈ **5.7°** across |
| Stars | a luminance cubemap (`dayNight/stars_*.png`) on a large box, additively blended | whole sky |

Positioning is exactly `bloxdSunDirection()` for the sun and its negation for the moon (computed from the same skybox `inclination`/`azimuth`/`up`, or an explicit `sunPosition` when the world sets one), placed at 80% of the camera's far plane and ignoring fog. Their opacities come from the game's day/night settings — the same values your Sky hook receives as `sky.sunOpacity` / `moonOpacity` / `starOpacity` (0 when hidden, otherwise clamped to 0–1).

The draw order over your sky colour, per the `BloxdSkyIn` comment: **fog, then the day/night cycle's stars, then its sun and moon**. So a `bloxdSkyLight` paint always sits *under* the game's fog, while the billboards sit *over* it — a faithful replacement must live with a fogged sun near the horizon.

### The cover pipeline

`bloxdSetCloudCover(cover)` — callable only from the Sky hook — is the bridge between your paint and the native bodies. Per sky pixel it records a cover from 0 (clear, the default) to 1 (fully covered); the last call counts. The engine then draws the stars, sun and moon *"by the share left clear"* (`1 − cover`): cover 1 hides all three behind whatever you painted — clouds, a skyline, a planet, or the replacement sun of [Sky, sun and moon recipes](../recipes/sky.md). Through `bloxdSky` the call does nothing, and only the Sky hook may reach it.

Two consequences worth knowing:

- **Cover is per pixel, not per body.** You cannot hide the sun but keep the stars in the same pixel; all three dim together.
- **The billboards are not fogged** (`applyFog` off, drawn after the fog pass), while your replacement is. A painted sun dissolves into horizon haze where the native one would have stayed crisp.

### The Earth sky's own sun disc

Separate from the billboard, `bloxdDefaultSkyLight`'s Preetham-style scattering has a small sun disc baked into the sky colour (about 0.53° — realistic-sun sized, not billboard-sized), plus the rayleigh/mie glow around the sun direction. Because it is part of the colour, `bloxdSky(direction)` **does** include it (along with anything your hook paints), while the billboard sun, moon, stars and fog are excluded. Overwriting `colour` from `bloxdDefaultSkyLight(sky)` keeps it; painting from scratch loses it.

## R-A. Directional moonlight

Adds bluish-white Lambert and weak specular only while the moon is up. `moonUp` is 0 in static-sun default worlds, so nothing happens there — **moonlight that only fires in day/night-cycle worlds, hence safe**.

```wgsl
fn bloxdTerrainLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(s, l);
    if (bloxdLit()) {
        // The moon is opposite the sun only when the sun direction is nonzero.
        let moonDir = -bloxdSunDirection();
        let moonUp  = smoothstep(0.0, 0.15, moonDir.y);
        if (moonUp > 0.0) {
            let n     = normalize(l.normal);
            let diff  = max(0.0, dot(n, moonDir));
            let view  = normalize(bloxdEyePosition() - l.position);
            let halfV = normalize(moonDir + view);
            let spec  = pow(max(0.0, dot(n, halfV)), 48.0) * 0.25;
            out.colour += vec3f(0.10, 0.14, 0.24) * (diff * 0.6 + spec) * moonUp;
        }
    }
    return out;
}
```

## Related

- [Sky, sun and moon recipes](../recipes/sky.md) — hide-and-repaint the native bodies, shapes, stars, sunsets
- [Cloud recipes](../recipes/clouds.md) — the cloud texture and cover-driven clouds
- [The Sky hook](../api/hooks.md) · [BloxdSkyIn](../api/structures.md) · [bloxdSetCloudCover](../api/functions.md#bloxdsetcloudcover)
