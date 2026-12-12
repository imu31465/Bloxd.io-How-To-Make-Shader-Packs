# Recipes

Code examples organized by goal. For explanations of the underlying mechanisms, see [Guides](../guides/). Examples use API v5 terminology (`flags`, `bloxdLit()`, `fogAlpha`, `bloxdSeconds()`) and include guards for all 8 variants (strict / allow × terrain / liquid / model / sky).

## Map

| Page | Contents |
|---|---|
| [Color recipes](colors.md) | tint, saturation, color temperature, sepia, altitude gradients |
| [Lighting recipes](lighting.md) | S-curves, custom fog, night, caves, sunset |
| [Emission recipes](emission.md) | pulsing lights, glowing ores, fireflies |
| [Coordinate recipes](coordinates.md) | world/block coords, checkers, hashes, view vectors |
| [Animation recipes](animation.md) | day cycles, wobble, aurora |
| [Liquid recipes](liquids.md) | ripples, alpha, underwater murk |
| [Water recipes](water.md) | the layered wave system, glints, sparkles, depth absorption, shore foam |
| [Ice recipes](ice.md) | ice face lighting, stable texel glints, AO-preserving sparkle, whitening |
| [Cloud recipes](clouds.md) | the cloud texture, cumulus/cirrus, shading, drift, ground shadows |
| [Sky, sun and moon recipes](sky.md) | hide-and-repaint the native bodies, shapes, glow, stars, sunsets |
| [Vertex recipes (allow only)](vertices.md) | grass sway, waves, pulsing terrain |
| [Math toolbox](math.md) | hashes, noise and its analytic gradient, wrap-safe cycles, soft clip, luma, select(), rounding |
| [Realism recipes](realism.md) | warm×cool, specular, ACES, projected shadows |
| [Model shaders](model-shaders.md) | v5 — held items, skins, plant sway |
| [Enchant effects](enchant-effects.md) | v5 — removing, boosting, recoloring the glint |

> Target API: 5 · Status: Verified (v5 ports of the original recipes — still verify with in-game compilation before distributing)
