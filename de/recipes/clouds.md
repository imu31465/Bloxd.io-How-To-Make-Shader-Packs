# Rezepte für Wolken

> Ziel-API: 5 · Status: Analyzed (geschrieben gegen den v5-Header; jeder Codeblock besteht einen WGSL-Validator in allen 8 Varianten und wurde in einer Offline-WebGPU-Umgebung gerendert — noch nicht auf dem Gerät verifiziert)

Die Engine zeichnet keine Wolken. Sie gibt dir eine **512×512-Wolkentextur**, die dein Pack einmal backt, drei Funktionen, um sie wieder auszulesen, und `bloxdSetCloudCover`, um die native Sonne, den Mond und die Sterne hinter allem zu verstecken, was du malst. Realistisch aussehende Wolken sind danach vollständig Aufgabe deines Sky-Hooks — diese Seite ist das Spielbuch, von der ersten lesbaren Wolke bis zu einem kompletten, driftenden, schattierten, Schatten werfenden Himmel.

## Wie die Teile zusammenwirken

| Teil | Was es tut | Regeln |
|---|---|---|
| `bloxdCloudTexture`-Hook | backt die Textur, ein `f32` pro Texel, `> 0` = „Wolke“ | läuft einmal pro Texel außerhalb jedes Draw: Noise ja; Accessoren, Ableitungen, `discard`, Frame-Funktionen (`bloxdSeconds`, …) und `bloxdWorldPosition` nein |
| `bloxdCloudTexel(texel)` | liest den gebackenen Wert (mit Wrap alle 512) | braucht den Bake-Hook; überall aufrufbar, wo das Pack läuft |
| `bloxdCloudSignedDistance(texel)` | vorzeichenbehaftete Chebyshev-Distanz in Texeln zum nächsten Texel der anderen Art: −1…−16 innerhalb der Wolke, +1…+16 außerhalb, ±1 über eine Kante hinweg | eine Lesung; „0 heißt, die Engine konnte es nicht berechnen“ |
| `bloxdCloudSignedDistanceAhead(texel, direction)` | dasselbe, zählt aber nur die Texel nach vorn — ein Marsch in diese Richtung kann seine nächsten `abs(r) − 1` Schritte überspringen | für Märsche über die Textur |
| `bloxdSetCloudCover(cover)` | pro Himmel-Pixel: wie viel davon „bedeckt“ ist (0 klar, 1 bedeckt); die Sterne, die Sonne und der Mond zeigen sich nur durch den Anteil, der frei bleibt | nur der Sky-Hook; der letzte Aufruf zählt |

Das Muster, das allem Halt gibt: **ein Feld, drei Orte.**

1. **Der Bake** überführt das Feld per Schwellwert in die Textur — seine vorzeichenbehaftete Distanz ist, was die Engine für dich vorabberechnet.
2. **Der Sky-Hook** malt die Wolken und liest dabei die Textur (und wertet für weiche Kanten zusätzlich dasselbe Noise kontinuierlich aus — es ist deterministisch).
3. **Die Light-Hooks** lesen dieselbe Textur mit derselben Welt→Texel-Abbildung, deshalb liegen Terrainschatten exakt unter den Wolken.

Weil der Bake einmalig passiert (wenn das Pack lädt oder sein Code sich ändert), kommt jede Bewegung — Wind, Formwandel — aus *der Stelle, an der du liest*, nie aus dem Neubacken.

> Die Rezepte für Sonne, Mond und Sterne und der Cover-Mechanismus sind in [Rezepte für Himmel, Sonne und Mond](sky.md) erklärt; diese Seite benutzt `bloxdSetCloudCover`, um die nativen Himmelskörper hinter Wolken zu verstecken.

## C1. Grundlegende Wolken

Das Minimum, das sich noch als „Wolken“ liest: ein periodischer Noise-Aufruf, in die Textur gebacken, auf einer flachen Ebene über der Kamera gemalt, deckend genug, um die native Sonne dahinter zu verstecken.

```wgsl
// --- the bake: thresholded periodic noise ------------------------------
// Gradient noise 2D periodic tiles exactly every period; with p scaled so
// one period spans 512 texels, the texture is seamless.
fn bloxdCloudTexture(texel: vec2i) -> f32 {
    let p = vec2f(texel) * (16.0 / 512.0);          // 16 noise cells across the texture
    let n = bloxdGradientNoise2dPeriodic(p, vec2f(16.0), vec2i(0, 0));
    return select(-1.0, 1.0, n.x > 0.60);
}

// --- the sky: paint the pattern on a flat layer ------------------------
const packCloudHeight = 192.0;   // world Y of the layer
const packCloudScale = 8.0;      // blocks per texel (pattern repeats every 4096 blocks)

fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    var out = bloxdDefaultSkyLight(sky);
    // Only where the layer is above the camera and in front of us.
    if (sky.direction.y > 0.02) {
        let cam = bloxdWorldPosition(bloxdEyePosition());
        let t = (packCloudHeight - cam.y) / sky.direction.y;
        let hit = cam.xz + sky.direction.xz * t;
        let texel = vec2i(hit / packCloudScale);
        if (bloxdCloudTexel(texel) > 0.0) {
            // Opaque enough to hide the native sun, moon and stars behind it.
            bloxdSetCloudCover(0.95);
            out.colour = vec3f(0.97, 0.97, 0.99);
        }
    }
    return out;
}
```

Zwei Dinge lassen das richtig aussehen, und es sind dieselben zwei Dinge, die jede Wolkenschicht braucht:

- **Eine Ebene, keine Kuppel.** Den Sichtstrahl mit einer flachen Ebene auf Höhe `packCloudHeight` zu schneiden schenkt dir die Perspektive: Wolken verdichten sich zum Horizont, und eine bewegte Kamera bewegt sie mit korrekter Parallaxe.
- **Eine in der Welt verankerte Abbildung.** `hit` liegt in Weltblöcken, deshalb ist das Wolkenmuster an der Welt fixiert (`bloxdWorldPosition(bloxdEyePosition())` ist die Weltposition der Kamera; Frame-Funktionen sind im Sky-Hook erlaubt — die Regel „keine Frame-Funktionen“ gehört zum Bake).

## C2. Realistische Cumuluswolken

Das Upgrade: Multi-Skalen-Noise für organische Quellwolken, das kontinuierlich neu ausgewertete Feld für weiche (nicht klötzchige) Kanten, die vorzeichenbehaftete Distanz der gebackenen Textur für die Schattierung des Inneren und eine Abtastung zur Sonnenseite, sodass die Wolkenkanten dem Licht zugewandt sind. Dies ist das Rezept zum Kopieren.

```wgsl
const packCloudHeight = 192.0;   // world Y of the layer
const packCloudScale = 6.0;      // blocks per texel: the pattern spans 512 * 6 = 3072 blocks
const packCloudThreshold = 0.60;

// The cloud field: > packCloudThreshold is cloud. Three octaves of tiling
// periodic noise. Scaling p by 2 halves the feature size; every period
// divides its octave's range across the texture, so all three tile exactly.
fn pack_cloudField(p: vec2f) -> f32 {
    // p maps the texture to [0, 16); one p unit = 16 texels = 96 blocks.
    let region = bloxdGradientNoise2dPeriodic(p * 0.5, vec2f(8.0), vec2i(0, 0));     // patches: ~45 texels
    let puff = bloxdGradientNoise2dPeriodic(p, vec2f(16.0), vec2i(40, 40));          // puffs: ~22 texels
    let detail = bloxdGradientNoise2dPeriodic(p * 2.0, vec2f(32.0), vec2i(120, 120)); // grain: ~11 texels
    let patchMask = smoothstep(0.40, 0.62, region.x);
    return puff.x * mix(0.84, 1.10, patchMask) + 0.15 * (detail.x - 0.5);
}

// World XZ -> continuous noise coordinates (one p unit = 512 * scale / 16 blocks).
fn pack_cloudCoords(worldXZ: vec2f) -> vec2f {
    return worldXZ / vec2f(packCloudScale * 16.0);
}

// --- the bake: the same field, thresholded into the texture ------------
fn bloxdCloudTexture(texel: vec2i) -> f32 {
    let p = vec2f(texel) / vec2f(f32(bloxdCloudTextureSize)) * vec2f(16.0);
    return select(-1.0, 1.0, pack_cloudField(p) > packCloudThreshold);
}

// --- the sky: soft cumulus with sun-side lighting ----------------------
fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    var out = bloxdDefaultSkyLight(sky);
    let sunLen = length(bloxdSunDirection());
    let horizonFade = smoothstep(0.02, 0.14, sky.direction.y);
    if (horizonFade <= 0.0) { return out; }

    let cam = bloxdWorldPosition(bloxdEyePosition());
    let t = (packCloudHeight - cam.y) / sky.direction.y;
    let hit = cam.xz + sky.direction.xz * t;

    // 1. Smooth coverage from the continuous field (no texel stair-steps).
    let v = pack_cloudField(pack_cloudCoords(hit));
    let coverage = smoothstep(packCloudThreshold, packCloudThreshold + 0.07, v);

    // 2. Interior shading from the baked texture's signed distance.
    let texel = vec2i(hit / packCloudScale);
    let d = bloxdCloudSignedDistance(texel);          // -16..-1 inside, +1..+16 outside
    let depth = clamp(-d, 0.0, 16.0);                 // 1 at the edge, 16+ deep inside

    // 3. Sun-side lighting: is the texel toward the sun clear?
    var sunFacing = 0.5;
    if (sunLen > 0.0) {
        let sunDir = bloxdSunDirection() / sunLen;
        let sunAz = normalize(vec2f(sunDir.x, sunDir.z) + vec2f(1e-5, 0.0));
        let dLit = bloxdCloudSignedDistance(texel + vec2i(sunAz * vec2f(6.0 / packCloudScale)));
        sunFacing = select(1.0, 0.0, dLit < 0.0);
    }

    // 4. Colour: bright sunlit edges, blue-grey bases, warm when the sun is low.
    let sunY = select(0.0, bloxdSunDirection().y / sunLen, sunLen > 0.0);
    let lowness = 1.0 - clamp(sunY * 3.0, 0.0, 1.0);
    let lit = mix(0.72, 1.02, sunFacing);
    let core = mix(1.0, 0.80, smoothstep(3.0, 14.0, depth));
    var cloudColour = vec3f(0.99, 0.99, 1.00) * (lit * core);
    cloudColour = mix(cloudColour, cloudColour * vec3f(1.05, 0.75, 0.55), lowness * 0.6);

    // 5. Compose, and let the native sun, moon and stars show only through gaps.
    let alpha = coverage * horizonFade;
    out.colour = mix(out.colour, cloudColour, alpha);
    bloxdSetCloudCover(alpha);
    return out;
}
```

Warum es funktioniert, Stück für Stück:

- **Nahtloses Kacheln.** Die Textur muss sich alle 512 Texel wiederholen, sonst bekommst du eine Naht alle `512 × scale` Blöcke. Zwei Regeln: Mit der Textur auf `p ∈ [0, 16)` abgebildet muss jede Periode von `bloxdGradientNoise2dPeriodic` den Bereich ihrer Oktave teilen (8 teilt 8, 16 teilt 16, 32 teilt 32 — wo die Oktave `p * 2` liest, ist ihr Bereich 32); und `bloxdValueNoise2d`/`Lattice` kacheln nur auf Halb-Texel-Skala (Strukturen von 1–2 Texeln), alles Gröbere muss das periodische Gradient-Noise benutzen.
- **Die Strukturgröße ist die p-Skala, nicht die Periode.** Eine p-Einheit sind `512 × scale / 16` Blöcke; eine Gradient-Noise-Struktur misst ~0.7 p-Einheiten. Die Periode legt nur fest, wie viele Wiederholungen in die Textur passen. Um eine Oktave feiner zu werden, multipliziere `p` (und die Periode) mit 2 — erhöhe nicht bloß die Periode.
- **Seeds dürfen nicht verwandt sein.** Bei Perioden bis 64 geben Seeds, die mindestens das Doppelte der größeren Periode auseinanderliegen (mod 256), unabhängiges Noise; näher liegende Seeds können verschobene Kopien liefern. `(0,0)`, `(40,40)`, `(120,120)` oben sind gegenseitig sicher.
- **Der Schwellwert stellt die Bedeckung ein.** Gradient-Noise ist um 0.5 zentriert und liegt meist innerhalb von 0.2–0.8, deshalb fahren Schwellwerte in 0.55–0.66 die Bedeckung von ~40% hinunter zu verstreuten Quellwolken. `packCloudThreshold + 0.07` ist die Kantenweichheit.
- **Cover folgt dem Alpha.** Das Alpha der Malerei an `bloxdSetCloudCover` zu übergeben lässt die native Sonne hinter dünner Wolke verblassen und hinter dicker verschwinden — der größte einzelne Realismusgewinn am ganzen Himmel.

## C3. Dünne Cirrusstreifen

Anisotropes Noise — entlang einer Achse gequetscht, entlang der anderen gestreckt — plus eine höhere Ebene und ein niedrigeres Alpha. Tausche Feld und Malerei; alles andere ist C2.

```wgsl
const packCirrusHeight = 320.0;
const packCirrusScale = 5.0;      // blocks per texel: the pattern spans 2560 blocks

// Streaks: p.x squeezed, p.y stretched. The period (8, 64) divides the
// texture's span at those scales, so it tiles.
fn pack_cirrusField(p: vec2f) -> f32 {
    let q = vec2f(p.x * 0.5, p.y * 4.0);
    let streak = bloxdGradientNoise2dPeriodic(q, vec2f(8.0, 64.0), vec2i(0, 0));
    let breakUp = bloxdGradientNoise2dPeriodic(q, vec2f(8.0, 64.0), vec2i(60, 60));
    return streak.x * 0.8 + breakUp.y * 0.2;
}

fn pack_cirrusCoords(worldXZ: vec2f) -> vec2f {
    return worldXZ / vec2f(packCirrusScale * 16.0);
}

fn bloxdCloudTexture(texel: vec2i) -> f32 {
    let p = vec2f(texel) / vec2f(f32(bloxdCloudTextureSize)) * vec2f(16.0);
    return select(-1.0, 1.0, pack_cirrusField(p) > 0.60);
}

fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    var out = bloxdDefaultSkyLight(sky);
    let horizonFade = smoothstep(0.02, 0.18, sky.direction.y);
    if (horizonFade <= 0.0) { return out; }

    let cam = bloxdWorldPosition(bloxdEyePosition());
    let t = (packCirrusHeight - cam.y) / sky.direction.y;
    let hit = cam.xz + sky.direction.xz * t;

    // Thin, feathered coverage: never fully opaque.
    let v = pack_cirrusField(pack_cirrusCoords(hit));
    let coverage = smoothstep(0.60, 0.78, v) * 0.55;

    // Faint brightness at the thin fringes (signed distance), no heavy shading.
    let texel = vec2i(hit / packCirrusScale);
    let d = bloxdCloudSignedDistance(texel);
    let thin = 1.0 - smoothstep(1.0, 8.0, -d);      // brighter at the fringes

    let colour = mix(vec3f(0.96, 0.97, 1.00), vec3f(1.0), thin * 0.4);
    let alpha = coverage * horizonFade;
    out.colour = mix(out.colour, colour, alpha);
    // Cirrus is thin: keep only a little cover (the sun still glows through).
    bloxdSetCloudCover(alpha * 0.5);
    return out;
}
```

## C4. Schattierung: Beleuchtung zur Sonnenseite, Silbersäume, blaugraue Basen

C2s Schattierung weiter getrieben, als vollständiger Drop-in-Sky-Hook (dasselbe Feld und derselbe Bake wie C2 — tausche nur den Hook, um den Unterschied zu sehen). Die drei Zutaten bilden sich eins zu eins auf `bloxdCloudSignedDistance` ab:

- **Tiefe** (`-d`, 1 an der Kante, 16+ tief innen) — Basen werden blaugrau, je dicker die Wolke;
- **die Abtastung zur Sonnenseite** (`d` bei `texel + step` Richtung Sonnenazimut) — Kanten, deren Sonnenseite frei ist, werden beleuchtet;
- **Silbersaum** — Tiefe nahe null *auf* einer sonnenzugewandten Kante: das Leuchten des Rands.

```wgsl
const packCloudHeight = 192.0;
const packCloudScale = 6.0;

fn pack_cloudField(p: vec2f) -> f32 {
    let region = bloxdGradientNoise2dPeriodic(p * 0.5, vec2f(8.0), vec2i(0, 0));
    let puff = bloxdGradientNoise2dPeriodic(p, vec2f(16.0), vec2i(40, 40));
    let detail = bloxdGradientNoise2dPeriodic(p * 2.0, vec2f(32.0), vec2i(120, 120));
    let patchMask = smoothstep(0.40, 0.62, region.x);
    return puff.x * mix(0.84, 1.10, patchMask) + 0.15 * (detail.x - 0.5);
}

const packCloudThreshold = 0.60;

fn pack_cloudCoords(worldXZ: vec2f) -> vec2f {
    return worldXZ / vec2f(packCloudScale * 16.0);
}

fn bloxdCloudTexture(texel: vec2i) -> f32 {
    let p = vec2f(texel) / vec2f(f32(bloxdCloudTextureSize)) * vec2f(16.0);
    return select(-1.0, 1.0, pack_cloudField(p) > packCloudThreshold);
}

fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    var out = bloxdDefaultSkyLight(sky);
    let sunLen = length(bloxdSunDirection());
    let horizonFade = smoothstep(0.02, 0.14, sky.direction.y);
    if (horizonFade <= 0.0) { return out; }

    let cam = bloxdWorldPosition(bloxdEyePosition());
    let t = (packCloudHeight - cam.y) / sky.direction.y;
    let hit = cam.xz + sky.direction.xz * t;
    let texel = vec2i(hit / packCloudScale);

    let v = pack_cloudField(pack_cloudCoords(hit));
    let coverage = smoothstep(packCloudThreshold, packCloudThreshold + 0.07, v);

    // Shading inputs.
    let d = bloxdCloudSignedDistance(texel);              // -16..-1 inside
    let depth = clamp(-d, 0.0, 16.0);                     // 1 at the edge
    var sunAz = vec2f(1.0, 0.0);
    var sunUp = 1.0;
    if (sunLen > 0.0) {
        let sunDir = bloxdSunDirection() / sunLen;
        sunAz = normalize(vec2f(sunDir.x, sunDir.z) + vec2f(1e-5, 0.0));
        sunUp = sunDir.y;
    }

    // 1. Sun-side lighting: the texel toward the sun.
    let step = vec2i(sunAz * vec2f(6.0 / packCloudScale));
    let dLit = bloxdCloudSignedDistance(texel + step);
    let sunFacing = select(1.0, 0.0, dLit < 0.0);
    // 2. Silver lining: just inside the sun-facing edge.
    let silver = sunFacing * (1.0 - smoothstep(0.0, 4.0, depth));
    // 3. Blue-grey bases: darker the deeper and the higher the sun (thicker look).
    let base = mix(1.0, 0.72, smoothstep(2.0, 16.0, depth) * clamp(sunUp * 2.0, 0.0, 1.0));
    // 4. Distance haze: clouds melt into the horizon band.
    let haze = horizonFade;

    var shade = mix(base, 1.04, sunFacing * 0.5);
    var cloudColour = vec3f(0.99, 0.99, 1.00) * shade;
    cloudColour += vec3f(1.00, 0.97, 0.88) * silver * 0.35;          // warm rim light
    cloudColour = mix(cloudColour, out.colour, (1.0 - haze) * 0.6);  // haze toward the horizon

    let alpha = coverage * haze;
    out.colour = mix(out.colour, cloudColour, alpha);
    bloxdSetCloudCover(alpha);
    return out;
}
```

> Der Schritt `6.0 / packCloudScale` bedeutet „schaue ~6 Blöcke zur Sonne“ — ein Texel bei der Standardskala. Ein größerer Schritt beleuchtet dickere Platten; zwei Abtastungen bei ±step geben eine weichere, zweitonige Schattierung.

## C5. Wandernde Wolken und ihre Schatten

Die Textur wird einmal gebacken, Bewegung ist also *dort, wo du liest*. Zwei Regeln halten Himmel und Boden synchron:

- **Eine geteilte Abbildungsfunktion.** `pack_cloudTexelAt(worldXZ)` wendet den Wind-Offset an; der Sky-Hook und jeder Light-Hook rufen sie auf, deshalb liegt ein Schatten immer unter der Wolke, die ihn wirft.
- **Entgegen dem Wind offsetten.** Bei `worldXZ - wind × t` zu lesen lässt das Muster *mit* dem Wind ziehen.

```wgsl
const packCloudHeight = 192.0;
const packCloudScale = 6.0;
const packCloudThreshold = 0.60;

fn pack_cloudField(p: vec2f) -> f32 {
    let region = bloxdGradientNoise2dPeriodic(p * 0.5, vec2f(8.0), vec2i(0, 0));
    let puff = bloxdGradientNoise2dPeriodic(p, vec2f(16.0), vec2i(40, 40));
    let detail = bloxdGradientNoise2dPeriodic(p * 2.0, vec2f(32.0), vec2i(120, 120));
    let patchMask = smoothstep(0.40, 0.62, region.x);
    return puff.x * mix(0.84, 1.10, patchMask) + 0.15 * (detail.x - 0.5);
}

fn pack_cloudCoords(worldXZ: vec2f) -> vec2f {
    return worldXZ / vec2f(packCloudScale * 16.0);
}

// Wind: 4 blocks/s along +x, 1 block/s along +z. The one shared mapping
// every hook reads through.
fn pack_cloudTexelAt(worldXZ: vec2f) -> vec2i {
    let wind = vec2f(4.0, 1.0) * bloxdSeconds();
    return vec2i((worldXZ - wind) / vec2f(packCloudScale));
}

fn bloxdCloudTexture(texel: vec2i) -> f32 {
    let p = vec2f(texel) / vec2f(f32(bloxdCloudTextureSize)) * vec2f(16.0);
    return select(-1.0, 1.0, pack_cloudField(p) > packCloudThreshold);
}

// --- the sky: the pattern now drifts with the wind ---------------------
fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    var out = bloxdDefaultSkyLight(sky);
    let horizonFade = smoothstep(0.02, 0.14, sky.direction.y);
    if (horizonFade <= 0.0) { return out; }

    let cam = bloxdWorldPosition(bloxdEyePosition());
    let t = (packCloudHeight - cam.y) / sky.direction.y;
    let hit = cam.xz + sky.direction.xz * t;

    // The continuous field also evaluates at the drifted position.
    let v = pack_cloudField(pack_cloudCoords(hit - vec2f(4.0, 1.0) * bloxdSeconds()));
    let coverage = smoothstep(packCloudThreshold, packCloudThreshold + 0.07, v);

    let texel = pack_cloudTexelAt(hit);
    let d = bloxdCloudSignedDistance(texel);
    let depth = clamp(-d, 0.0, 16.0);
    let core = mix(1.0, 0.84, smoothstep(3.0, 14.0, depth));

    let alpha = coverage * horizonFade;
    out.colour = mix(out.colour, vec3f(0.99, 0.99, 1.0) * core, alpha);
    bloxdSetCloudCover(alpha);
    return out;
}

// --- the terrain: shadows that match the clouds above ------------------
// How lit a world point is: 1 in sunlight, less under cloud.
fn pack_sunlight(worldPos: vec3f) -> f32 {
    let sunLen = length(bloxdSunDirection());
    if (sunLen <= 0.0) { return 1.0; }
    let sunDir = bloxdSunDirection() / sunLen;
    if (sunDir.y <= 0.05) { return 1.0; }               // sun too low for cloud shadows
    // Where the sun's ray through this point crosses the cloud layer.
    let t = (packCloudHeight - worldPos.y) / sunDir.y;
    if (t < 0.0) { return 1.0; }                        // layer below: no shadow
    let hit = worldPos.xz + sunDir.xz * t;
    let d = bloxdCloudSignedDistance(pack_cloudTexelAt(hit));
    // Soft shadow edge; keep a sky-scatter floor so it never goes black.
    return mix(0.55, 1.0, smoothstep(-2.0, 2.0, d));
}

fn bloxdTerrainLight(surface: BloxdSurface, light: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(surface, light);
    if (bloxdLit()) {
        out.colour *= pack_sunlight(bloxdWorldPosition(light.position));
    }
    return out;
}
```

Die Schattenmathematik ist eine einzige Ebenen-Intersection: Vom Weltpunkt aus gehe *zur Sonne*, bis du die Höhe der Schicht erreichst; das Texel dort entscheidet zwischen Sonne und Schatten. Weil beide Hooks `pack_cloudTexelAt` teilen, gleitet der Schatten genauso über den Boden wie seine Wolke darüber — derselbe Wind, dieselben Sekunden.

## C6. Der komplette Himmel

Alles kombiniert — Multi-Skalen-Feld, Drift, Schattierung zur Sonnenseite, Silbersäume, Bodenschatten auf Terrain *und* Modellen und ein Himmel, der auch dann richtig aussieht, wenn du über der Schicht fliegst. Verschiffe das, dann tune.

```wgsl
const packCloudHeight = 192.0;
const packCloudScale = 6.0;
const packCloudThreshold = 0.60;

fn pack_cloudField(p: vec2f) -> f32 {
    let region = bloxdGradientNoise2dPeriodic(p * 0.5, vec2f(8.0), vec2i(0, 0));
    let puff = bloxdGradientNoise2dPeriodic(p, vec2f(16.0), vec2i(40, 40));
    let detail = bloxdGradientNoise2dPeriodic(p * 2.0, vec2f(32.0), vec2i(120, 120));
    let patchMask = smoothstep(0.40, 0.62, region.x);
    return puff.x * mix(0.84, 1.10, patchMask) + 0.15 * (detail.x - 0.5);
}

fn pack_cloudCoords(worldXZ: vec2f) -> vec2f {
    return worldXZ / vec2f(packCloudScale * 16.0);
}

// Wind and the one shared texel mapping every hook agrees on.
fn pack_cloudTexelAt(worldXZ: vec2f) -> vec2i {
    let wind = vec2f(4.0, 1.0) * bloxdSeconds();
    return vec2i((worldXZ - wind) / vec2f(packCloudScale));
}

fn bloxdCloudTexture(texel: vec2i) -> f32 {
    let p = vec2f(texel) / vec2f(f32(bloxdCloudTextureSize)) * vec2f(16.0);
    return select(-1.0, 1.0, pack_cloudField(p) > packCloudThreshold);
}

// --- the sky --------------------------------------------------------------
fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    var out = bloxdDefaultSkyLight(sky);
    let sunLen = length(bloxdSunDirection());
    let cam = bloxdWorldPosition(bloxdEyePosition());

    // Works both below and above the layer: the fade uses the ray's rise
    // toward the layer from wherever the camera is.
    let toLayer = packCloudHeight - cam.y;
    let rising = sky.direction.y * select(f32(1.0), f32(-1.0), toLayer < 0.0);
    let horizonFade = smoothstep(0.02, 0.14, rising);
    if (horizonFade <= 0.0) { return out; }

    let t = toLayer / sky.direction.y;
    let hit = cam.xz + sky.direction.xz * t;
    let texel = pack_cloudTexelAt(hit);

    // Coverage: the continuous field, at the drifted position.
    let v = pack_cloudField(pack_cloudCoords(hit - vec2f(4.0, 1.0) * bloxdSeconds()));
    let coverage = smoothstep(packCloudThreshold, packCloudThreshold + 0.07, v);

    // Shading: depth, sun side, silver lining.
    let d = bloxdCloudSignedDistance(texel);
    let depth = clamp(-d, 0.0, 16.0);
    var sunAz = vec2f(1.0, 0.0);
    var sunUp = 0.5;
    if (sunLen > 0.0) {
        let sunDir = bloxdSunDirection() / sunLen;
        sunAz = normalize(vec2f(sunDir.x, sunDir.z) + vec2f(1e-5, 0.0));
        sunUp = sunDir.y;
    }
    let dLit = bloxdCloudSignedDistance(texel + vec2i(sunAz * vec2f(6.0 / packCloudScale)));
    let sunFacing = select(1.0, 0.0, dLit < 0.0);
    let silver = sunFacing * (1.0 - smoothstep(0.0, 4.0, depth));

    let lowness = 1.0 - clamp(sunUp * 3.0, 0.0, 1.0);
    let lit = mix(0.74, 1.03, sunFacing * 0.5 + 0.5 * clamp(1.0 - depth / 6.0, 0.0, 1.0));
    let core = mix(1.0, 0.78, smoothstep(3.0, 14.0, depth));
    var cloudColour = vec3f(0.99, 0.99, 1.00) * (lit * core);
    cloudColour += vec3f(1.00, 0.97, 0.88) * silver * 0.30;
    cloudColour = mix(cloudColour, cloudColour * vec3f(1.05, 0.75, 0.55), lowness * 0.6);

    let alpha = coverage * horizonFade;
    out.colour = mix(out.colour, cloudColour, alpha);
    bloxdSetCloudCover(alpha);
    return out;
}

// --- the ground: shadows that follow the same clouds -----------------------
fn pack_sunlight(worldPos: vec3f) -> f32 {
    let sunLen = length(bloxdSunDirection());
    if (sunLen <= 0.0) { return 1.0; }
    let sunDir = bloxdSunDirection() / sunLen;
    if (sunDir.y <= 0.05) { return 1.0; }
    let t = (packCloudHeight - worldPos.y) / sunDir.y;
    if (t < 0.0) { return 1.0; }
    let hit = worldPos.xz + sunDir.xz * t;
    let d = bloxdCloudSignedDistance(pack_cloudTexelAt(hit));
    return mix(0.58, 1.0, smoothstep(-2.0, 2.0, d));
}

fn bloxdTerrainLight(surface: BloxdSurface, light: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(surface, light);
    if (bloxdLit()) {
        out.colour *= pack_sunlight(bloxdWorldPosition(light.position));
    }
    return out;
}

fn bloxdModelLight(surface: BloxdSurface, light: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(surface, light);
    if (bloxdLit()) {
        out.colour *= pack_sunlight(bloxdWorldPosition(light.position));
    }
    return out;
}
```

## C7. Wolken aus Blöcken (die Textur marschieren)

C1–C6 malen Wolken auf Ebenen mit kontinuierlichen Feldern. Die andere Schule, aus dem Referenz-Pack „Ultra“: Behandle die Wolkentextur **als Geometrie** — Wolken, die sichtbar aus quadratischen Texeln gebaut sind, mit ausgeprägten **Böden und Seiten**, einer **dicken Schicht**, die der Blick kreuzt, statt einer Ebene, die er streift, und einer **gewölbten** Abbildung, sodass Wolken am Horizont nicht zu unendlich dünnen Bändern zerlaufen. Die Wolken der Engine selbst sehen so aus; ein Pack kann sie nachbauen.

Drei Techniken machen das funktionieren:

1. **Ein auf Bedeckung kalibrierter Bake.** Noise bei einem rohen Wert zu schwellen sagt dir nicht, wie viel Himmel übrig bleibt. Die Referenz bildet ihr Zwei-Oktaven-Feld affin ab — `saturate(0.90913·(coarse + 0.5·fine) − 0.18585)` —, sodass die Schwellwertsetzung bei `CLOUD_THRESHOLD` nach Konstruktion etwa ein Drittel des Himmels bedeckt lässt, nicht nach Augenmaß. (Simplex-Strukturen sind klein, deshalb wird das Feld 2,68× größer ausgewertet als das Texel-Gitter — die Strukturgröße in Texeln, nicht in Blöcken, ist es, was ein Schwellwert sieht.)
2. **Ein Strahlen-Marsch über Texel, beschleunigt durch `bloxdCloudSignedDistanceAhead`.** Der Blick tritt bei `bottom` in die Schicht ein und verlässt sie bei `top` (eine Schicht*tiefe*, keine Ebene). Dieses Segment Texel für Texel zu gehen ist eine 2D-DDA: hinübertreten in das nächste Texel über x oder z, je nachdem, welche Kante zuerst kommt. Die vorzeichenbehaftete Distanz nach vorn ist der Beschleuniger — wo sie `r` zurückgibt, sind die nächsten `r − 1` Texel von derselben Art wie dieses, der Marsch kann sie also überspringen.
3. **Böden und Seiten teilen unterschiedlich.** Ein Texel, in dem der Marsch *startet*, ist ein Wolkenboden (er sieht Himmel unter sich): `SKY_IN_CLOUDS`. Ein Texel, das durch eine Kantenüberquerung betreten wird, zeigt seine Seite (Himmel neben ihm): `SKY_IN_SIDES`. Der Himmelsanteil, den jeder zurückgibt, malt die Unterseite der Schicht heller und ihre Wände dunkler — der Look „aus Blöcken gebaut“.

```wgsl
// --- the bake: two octaves, affine-remapped so the threshold calibrates ----
const packCloudSize = vec2f(9.0, 13.0);   // texels across a cloud, x and z
const packCloudThreshold = 0.57;          // ~34% coverage, by construction

fn bloxdCloudTexture(texel: vec2i) -> f32 {
    let size = 2.6833 * packCloudSize;
    let p = (vec2f(texel) + 0.5) / size;
    let period = f32(bloxdCloudTextureSize) / size;
    let coarse = bloxdGradientNoise2dPeriodic(p, period, vec2i(187, 209)).x;
    let fine = bloxdGradientNoise2dPeriodic(
        2.5 * p, 2.5 * period, vec2i(27, 231)).y;
    let density = saturate(0.90913 * (coarse + 0.5 * fine) - 0.18585);
    return density - packCloudThreshold;
}

// --- the march: how much sky a view crossing the layer keeps ---------------
// SKY_IN_CLOUDS = sky share at a cloud's bottom, SKY_IN_SIDES at its side,
// 1.0 for open sky. `bottom`/`top` are the entry/exit points, in texels.
const packSkyInClouds = 0.5;
const packSkyInSides = 0.25;

// blockShare's walk, reading every texel's density — the fallback when the
// engine couldn't work out the distance ahead (it returns 0).
fn pack_walkShare(bottom: vec2f, top: vec2f) -> f32 {
    let delta = top - bottom;
    let forward = delta > vec2f(0.0);
    let texelStep = select(vec2f(-1.0), vec2f(1.0), forward);
    let perTexel = 1.0 / max(abs(delta), vec2f(1e-6));
    var next = select(fract(bottom), 1.0 - fract(bottom), forward) * perTexel;
    var texel = floor(bottom);
    let crossings = abs(floor(top) - texel);
    let last = i32(crossings.x + crossings.y);
    var share = packSkyInClouds;
    for (var i = 0; i <= last; i++) {
        if (bloxdCloudTexel(vec2i(texel)) > 0.0) {
            return share;
        }
        if (next.x < next.y) {
            texel.x += texelStep.x;
            next.x += perTexel.x;
        } else {
            texel.y += texelStep.y;
            next.y += perTexel.y;
        }
        share = packSkyInSides;
    }
    return 1.0;
}

fn pack_blockShare(bottom: vec2f, top: vec2f) -> f32 {
    let span = abs(floor(top) - floor(bottom));
    let delta = top - bottom;
    var texel = floor(bottom);
    let ahead = bloxdCloudSignedDistanceAhead(vec2i(texel), delta);
    if (ahead > max(span.x, span.y) + 1.0) {
        return 1.0;   // clear longer than the crossing: open sky
    }
    if (ahead == 0.0) {
        return pack_walkShare(bottom, top);
    }
    if (ahead < 0.0) {
        return packSkyInClouds;   // the march starts inside cloud
    }
    let forward = delta > vec2f(0.0);
    let texelStep = select(vec2f(-1.0), vec2f(1.0), forward);
    let perTexel = 1.0 / max(abs(delta), vec2f(1e-6));
    var next = select(fract(bottom), 1.0 - fract(bottom), forward) * perTexel;
    let last = i32(span.x + span.y);
    var readAt = i32(ahead);
    for (var i = 1; i <= last; i++) {
        // Step into the next texel across x or z, so we'd see its side.
        if (next.x < next.y) {
            texel.x += texelStep.x;
            next.x += perTexel.x;
        } else {
            texel.y += texelStep.y;
            next.y += perTexel.y;
        }
        if (i >= readAt) {
            let r = bloxdCloudSignedDistanceAhead(vec2i(texel), delta);
            if (r < 0.0) {
                return packSkyInSides;
            }
            readAt = i + i32(r);   // skip the next r - 1 texels
        }
    }
    return 1.0;
}

// --- the sky: a thick, drifting, domed layer -------------------------------
const packCloudHeight = 300.0;   // blocks above the camera
const packCloudDepth = 16.0;     // blocks from bottom to top
const packCloudTexel = 16.0;     // blocks across a cloud texel
const packDome = 0.125;          // curves into a dome. 0 = flat
const packCloudDrift = vec2f(0.0, 2.5);  // blocks a second, x and z
const packHorizonFade = 0.2;     // fade out near the horizon
const packDayCloud = vec3f(1.0, 1.0, 1.0);
const packNightCloud = vec3f(0.4, 0.3, 0.4);

fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    var out = bloxdDefaultSkyLight(sky);
    if (sky.direction.y <= 0.0) {
        return out;
    }
    // World coordinates, so the clouds stay put as the camera moves, and
    // drift. The dome term curves the flat mapping: slope/(up + DOME).
    let eye = bloxdWorldPosition(bloxdEyePosition()).xz;
    let drifted = eye - packCloudDrift * bloxdSeconds();
    let slope = sky.direction.xz / (sky.direction.y + packDome);
    let bottom = (drifted + slope * packCloudHeight) / packCloudTexel;
    let top = (drifted + slope * (packCloudHeight + packCloudDepth))
        / packCloudTexel;
    let share = pack_blockShare(bottom, top);

    // Far clouds are small on screen and would flicker: fade them out.
    let fade = smoothstep(0.0, packHorizonFade, sky.direction.y);
    let day = smoothstep(-0.1, 0.1, bloxdSunDirection().y);
    let cloud = mix(packNightCloud, packDayCloud, day);
    out.colour = mix(out.colour, cloud, (1.0 - share) * fade);
    bloxdSetCloudCover(select(0.0, fade, share < 1.0));
    return out;
}
```

**Wie die DDA funktioniert.** `perTexel = 1/|delta|` ist die Überquerungs*zeit* pro Texel in jeder Achse; `next` ist, wann das Segment die nächste Texel-Kante kreuzt. Welche Kante zuerst kommt, ist das Texel, in das du trittst — und die Richtung, in die du getreten bist, entscheidet, ob du seine Seite sehen würdest. Die anfängliche `ahead`-Prüfung macht dasselbe für den *Start*: Eine Distanz nach vorn, die länger ist als die gesamte Überquerung, bedeutet, dass das Segment diese freie Strecke nie verlässt.

**Die Kuppel.** Eine flache Abbildung dividiert `direction.xz` durch `direction.y`, was zum Horizont explodiert — die unendliche Distanz der Ebene, in wenige Pixel gepresst, sodass Wolken zu Splittern zerlaufen und flackern. Stattdessen durch `direction.y + packDome` zu dividieren deckelt die Steigung, die die Abbildung je verwendet: Der ferne Himmel bildet sich ab, als läge er auf einer Kuppel, die Wolken behalten ihre scheinbare Größe, und `packHorizonFade` blendet den Rest aus.

**Tuning.** `packCloudDepth` 8–32: Dünne Schichten lesen sich als Dunstbänder, dicke als Cumulus-Decken. `packSkyInClouds/Sides` 0.4–0.7 / 0.15–0.3: der Kontrast zwischen Unterseite und Wänden — starker Kontrast ist der Look „aus Blöcken gebaut“; beide auf 1.0 schmilzt die Schicht zurück in eine flache Ebene. `packCloudTexel` setzt die Blockgröße (8–24 Blöcke).

**Fehler und Abhilfen.** Wolken, die am Horizont zu Ringen zerlaufen: `packDome` zu klein oder `packHorizonFade` zu spät. Der Marsch liefert Himmel innerhalb einer Wolke: Du bist in x getreten, als die Kante in z lag — der Vergleich `next.x < next.y` muss in jeder Iteration das *aktualisierte* `next` benutzen. Wolken poppen, wenn der Wind ein Texel überquert: Der Drift liegt in der *Abbildung* (`drifted`), nie im Bake.

**Performance.** Der Marsch läuft nur auf aufwärts gerichteten Himmel-Pixeln, und das Skip-Ahead macht ihn typischerweise zu 2–4 Distanz-Lesungen pro Pixel (der Fallback-Walk ist der Worst Case, eine Lesung pro überquertem Texel — begrenze `packCloudDepth/packCloudTexel`, damit `last` klein bleibt). Der Bake ist, wie immer, einmalig.

## Tuning-Tabelle

| Regler | Wirkung | Bereich, der als Wolken liest |
|---|---|---|
| `packCloudThreshold` | Bedeckung | 0.55 (stark bewölkt, ~40%) → 0.66 (verstreute Quellwolken) |
| `packCloudScale` | Weltgröße des Musters | 4–10 Blöcke/Texel; die Wiederholung sind `512 × scale` Blöcke |
| `packCloudHeight` | Höhe der Schicht | 150–250; mit der Bauhöhe der Welt anheben |
| Oktaven-Perioden | Strukturgrößen | Flecken ≈ 3 × Quellwolken liest sich natürlich |
| der Windvektor | Geschwindigkeit und Richtung | 2–8 Blöcke/s; denselben Vektor in Feld und Abbildung behalten |
| der Cover-Multiplikator | wie viel Licht die nativen Himmelskörper verlieren | 1.0 hinter Wolke; ×0.5 für Cirren |

## Einschränkungen und Kleingedrucktes

- **Der Bake ist eingefroren.** `bloxdCloudTexture` läuft einmal pro Texel, wenn das Pack lädt (oder wenn sich sein Code ändert). Jede Art von Bewegung oder Verwandlung — Wind, Wachsen, Auflösen — muss aus dem Verschieben *der Lesestelle* kommen. Der Bake kann `bloxdSeconds()` oder irgendeine Frame-Funktion überhaupt nicht lesen.
- **Die Textur wiederholt sich alle 512 Texel.** Die Welt sieht eine `512 × scale`-Block-Kachel. Mit den standardmäßigen 6 Blöcken/Texel sind das 3.072 Blöcke — weiter als die meisten Sichtweiten; senkst du die Skala, achte auf den Horizont.
- **Value-Noise kachelt nicht (außer bei 1–2-Texel-Strukturen).** `bloxdValueNoise2d` und `Lattice` wiederholen sich alle 256 Einheiten; auf einer 512-Texel-Textur teilen nur Halb-Texel-Skalen glatt. Gröberes ohne Naht muss aus `bloxdGradientNoise2dPeriodic` kommen.
- **`bloxdCloudSignedDistance` ist auf Texel quantisiert** und auf ±16 gedeckelt. Kanten weichen über ~2 Texel auf; breitere Halbschatten wollen das kontinuierliche Feld, nicht die Distanz.
- **Cover ist pro Pixel, nicht pro Himmelskörper.** Es dämpft Sterne, Sonne und Mond gemeinsam — genau das, was du hinter einer Wolke willst, aber du kannst keine Sterne durch ein Wolkenloch sichtbar behalten, das die Sonne versteckt.
- **Die Schicht ist eine Ebene.** Echte Wolken haben Höhe und Volumen; eine einzelne Ebene kann sich nicht selbst überzeichnen. Zwei Schichten auf verschiedenen Höhen (C5s Muster zweimal mit verschiedenen Feldern) fälschen die Haupteffekte — Parallaxe zwischen den Decken und eine Decke über der Kamera, wenn du fliegst.
- **Die Light-Hooks lesen die Textur; der Himmel liest beides.** Überspringen die Light-Hooks den Wind-Offset (oder wenden einen anderen an), desynchronisieren sich Schatten von den Wolken — gehe immer über eine einzige geteilte Abbildungsfunktion.
- **Die Liquid-Varianten kompilieren die Light-Hooks zweimal** (mit und ohne `BLOXD_ALPHA` / `BLOXD_SCENE_DEPTH`); `pack_sunlight` berührt keins von beiden, deshalb kompiliert es überall ohne Guard.

## Performance-Hinweise

- Der Bake ist zur Laufzeit kostenlos: 262.144 Texel, einmal, außerhalb des Frame-Pfads. Sei dort großzügig — drei Noise-Aufrufe pro Texel kosten später nichts.
- Der Himmel-Pfad ist der heiße Teil: C2/C6 kosten 3 Gradient-Noise-Auswertungen (jede ~1 Textur-Lesung + ALU) plus 2 Lesungen der vorzeichenbehafteten Distanz pro Himmel-Pixel. Auf einem 1080p-Himmel ist das in Ordnung; brauchst du es billiger, lass das kontinuierliche Feld fallen und leite die Bedeckung aus Textur + vorzeichenbehafteter Distanz ab (mit texel-quantisierten Kanten als Preis).
- Light-Hooks laufen auf jedem beleuchteten Fragment: `pack_sunlight` sind 1–2 Textur-Lesungen und eine Handvoll ALU. Der `bloxdLit()`-Guard überspringt es, wo die Beleuchtung aus ist.
- `bloxdCloudSignedDistanceAhead` existiert, um Märsche billig zu machen: Von einem Texel, an dem es `r` zurückgibt, kann ein Marsch entlang dieser Richtung seine nächsten `abs(r) − 1` Schritte überspringen — zu den von der Engine vorgeschlagenen Verwendungen gehören Wolkenschatten-Märsche zur Sonne und das Finden, wie weit die nächste freie Lücke entlang des Winds liegt.

## Verwandte Seiten

- [Rezepte für Himmel, Sonne und Mond](sky.md) — Verstecken und Neumalen, Formen, Sterne, der Cover-Mechanismus
- [Sonne und Mond](../internals/sun-and-moon.md) — was die Engine selbst zeichnet
- [Wolken-Textur-Hook](../api/hooks.md) · [Wolken-Lesungen und `bloxdSetCloudCover`](../api/functions.md) · [Noise-Funktionen](../api/functions.md)
- [Realismus: zwei Schulen](../guides/realism.md) · [Performance](../guides/performance.md)
