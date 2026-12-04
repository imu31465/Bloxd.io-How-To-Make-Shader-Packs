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
// --- der Bake: periodisches Noise mit Schwellwert ------------------------
// Periodisches 2D-Gradient-Noise kachelt exakt jede Periode; mit p so
// skaliert, dass eine Periode 512 Texel überspannt, ist die Textur nahtlos.
fn bloxdCloudTexture(texel: vec2i) -> f32 {
    let p = vec2f(texel) * (16.0 / 512.0);          // 16 Noise-Zellen über die Textur
    let n = bloxdGradientNoise2dPeriodic(p, vec2f(16.0), vec2i(0, 0));
    return select(-1.0, 1.0, n.x > 0.60);
}

// --- der Himmel: das Muster auf eine flache Ebene malen -------------------
const packCloudHeight = 192.0;   // Welt-Y der Ebene
const packCloudScale = 8.0;      // Blöcke pro Texel (das Muster wiederholt sich alle 4096 Blöcke)

fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    var out = bloxdDefaultSkyLight(sky);
    // Nur wo die Ebene über der Kamera und vor uns liegt.
    if (sky.direction.y > 0.02) {
        let cam = bloxdWorldPosition(bloxdEyePosition());
        let t = (packCloudHeight - cam.y) / sky.direction.y;
        let hit = cam.xz + sky.direction.xz * t;
        let texel = vec2i(hit / packCloudScale);
        if (bloxdCloudTexel(texel) > 0.0) {
            // Deckend genug, um die native Sonne, den Mond und die Sterne dahinter zu verstecken.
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
const packCloudHeight = 192.0;   // Welt-Y der Ebene
const packCloudScale = 6.0;      // Blöcke pro Texel: das Muster überspannt 512 * 6 = 3072 Blöcke
const packCloudThreshold = 0.60;

// Das Wolkenfeld: > packCloudThreshold ist Wolke. Drei Oktaven kachelnden
// periodischen Noises. p mit 2 zu skalieren halbiert die Strukturgröße;
// jede Periode teilt den Bereich ihrer Oktave über die Textur, deshalb
// kacheln alle drei exakt.
fn pack_cloudField(p: vec2f) -> f32 {
    // p bildet die Textur auf [0, 16) ab; eine p-Einheit = 16 Texel = 96 Blöcke.
    let region = bloxdGradientNoise2dPeriodic(p * 0.5, vec2f(8.0), vec2i(0, 0));     // Flecken: ~45 Texel
    let puff = bloxdGradientNoise2dPeriodic(p, vec2f(16.0), vec2i(40, 40));          // Quellwolken: ~22 Texel
    let detail = bloxdGradientNoise2dPeriodic(p * 2.0, vec2f(32.0), vec2i(120, 120)); // Körnung: ~11 Texel
    let patchMask = smoothstep(0.40, 0.62, region.x);
    return puff.x * mix(0.84, 1.10, patchMask) + 0.15 * (detail.x - 0.5);
}

// Welt-XZ -> kontinuierliche Noise-Koordinaten (eine p-Einheit = 512 * scale / 16 Blöcke).
fn pack_cloudCoords(worldXZ: vec2f) -> vec2f {
    return worldXZ / vec2f(packCloudScale * 16.0);
}

// --- der Bake: dasselbe Feld, per Schwellwert in die Textur --------------
fn bloxdCloudTexture(texel: vec2i) -> f32 {
    let p = vec2f(texel) / vec2f(f32(bloxdCloudTextureSize)) * vec2f(16.0);
    return select(-1.0, 1.0, pack_cloudField(p) > packCloudThreshold);
}

// --- der Himmel: weiche Cumuluswolken mit Beleuchtung zur Sonnenseite ----
fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    var out = bloxdDefaultSkyLight(sky);
    let sunLen = length(bloxdSunDirection());
    let horizonFade = smoothstep(0.02, 0.14, sky.direction.y);
    if (horizonFade <= 0.0) { return out; }

    let cam = bloxdWorldPosition(bloxdEyePosition());
    let t = (packCloudHeight - cam.y) / sky.direction.y;
    let hit = cam.xz + sky.direction.xz * t;

    // 1. Weiche Bedeckung aus dem kontinuierlichen Feld (keine Texel-Stufen).
    let v = pack_cloudField(pack_cloudCoords(hit));
    let coverage = smoothstep(packCloudThreshold, packCloudThreshold + 0.07, v);

    // 2. Schattierung des Inneren aus der vorzeichenbehafteten Distanz der gebackenen Textur.
    let texel = vec2i(hit / packCloudScale);
    let d = bloxdCloudSignedDistance(texel);          // -16..-1 innen, +1..+16 außen
    let depth = clamp(-d, 0.0, 16.0);                 // 1 an der Kante, 16+ tief innen

    // 3. Beleuchtung zur Sonnenseite: Ist das Texel zur Sonne hin frei?
    var sunFacing = 0.5;
    if (sunLen > 0.0) {
        let sunDir = bloxdSunDirection() / sunLen;
        let sunAz = normalize(vec2f(sunDir.x, sunDir.z) + vec2f(1e-5, 0.0));
        let dLit = bloxdCloudSignedDistance(texel + vec2i(sunAz * vec2f(6.0 / packCloudScale)));
        sunFacing = select(1.0, 0.0, dLit < 0.0);
    }

    // 4. Farbe: helle, beschienene Kanten, blaugraue Basen, warm bei tiefer Sonne.
    let sunY = select(0.0, bloxdSunDirection().y / sunLen, sunLen > 0.0);
    let lowness = 1.0 - clamp(sunY * 3.0, 0.0, 1.0);
    let lit = mix(0.72, 1.02, sunFacing);
    let core = mix(1.0, 0.80, smoothstep(3.0, 14.0, depth));
    var cloudColour = vec3f(0.99, 0.99, 1.00) * (lit * core);
    cloudColour = mix(cloudColour, cloudColour * vec3f(1.05, 0.75, 0.55), lowness * 0.6);

    // 5. Komponieren — die native Sonne, der Mond und die Sterne scheinen nur durch Lücken.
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
const packCirrusScale = 5.0;      // Blöcke pro Texel: das Muster überspannt 2560 Blöcke

// Streifen: p.x gequetscht, p.y gestreckt. Die Periode (8, 64) teilt die
// Spannweite der Textur bei diesen Skalen, deshalb kachelt sie.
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

    // Dünne, weich auslaufende Bedeckung: nie ganz deckend.
    let v = pack_cirrusField(pack_cirrusCoords(hit));
    let coverage = smoothstep(0.60, 0.78, v) * 0.55;

    // Blasse Helligkeit an den dünnen Rändern (vorzeichenbehaftete Distanz), keine schwere Schattierung.
    let texel = vec2i(hit / packCirrusScale);
    let d = bloxdCloudSignedDistance(texel);
    let thin = 1.0 - smoothstep(1.0, 8.0, -d);      // an den Rändern heller

    let colour = mix(vec3f(0.96, 0.97, 1.00), vec3f(1.0), thin * 0.4);
    let alpha = coverage * horizonFade;
    out.colour = mix(out.colour, colour, alpha);
    // Cirren sind dünn: nur etwas Cover behalten (die Sonne glüht noch durch).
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

    // Eingaben der Schattierung.
    let d = bloxdCloudSignedDistance(texel);              // -16..-1 innen
    let depth = clamp(-d, 0.0, 16.0);                     // 1 an der Kante
    var sunAz = vec2f(1.0, 0.0);
    var sunUp = 1.0;
    if (sunLen > 0.0) {
        let sunDir = bloxdSunDirection() / sunLen;
        sunAz = normalize(vec2f(sunDir.x, sunDir.z) + vec2f(1e-5, 0.0));
        sunUp = sunDir.y;
    }

    // 1. Beleuchtung zur Sonnenseite: das Texel zur Sonne hin.
    let step = vec2i(sunAz * vec2f(6.0 / packCloudScale));
    let dLit = bloxdCloudSignedDistance(texel + step);
    let sunFacing = select(1.0, 0.0, dLit < 0.0);
    // 2. Silbersaum: knapp innerhalb der sonnenzugewandten Kante.
    let silver = sunFacing * (1.0 - smoothstep(0.0, 4.0, depth));
    // 3. Blaugraue Basen: dunkler, je tiefer und je höher die Sonne (dickerer Eindruck).
    let base = mix(1.0, 0.72, smoothstep(2.0, 16.0, depth) * clamp(sunUp * 2.0, 0.0, 1.0));
    // 4. Distanz-Dunst: Wolken verschmelzen mit dem Horizontband.
    let haze = horizonFade;

    var shade = mix(base, 1.04, sunFacing * 0.5);
    var cloudColour = vec3f(0.99, 0.99, 1.00) * shade;
    cloudColour += vec3f(1.00, 0.97, 0.88) * silver * 0.35;          // warmes Kantenlicht
    cloudColour = mix(cloudColour, out.colour, (1.0 - haze) * 0.6);  // Dunst Richtung Horizont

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

// Wind: 4 Blöcke/s entlang +x, 1 Block/s entlang +z. Die eine geteilte
// Abbildung, durch die jeder Hook liest.
fn pack_cloudTexelAt(worldXZ: vec2f) -> vec2i {
    let wind = vec2f(4.0, 1.0) * bloxdSeconds();
    return vec2i((worldXZ - wind) / vec2f(packCloudScale));
}

fn bloxdCloudTexture(texel: vec2i) -> f32 {
    let p = vec2f(texel) / vec2f(f32(bloxdCloudTextureSize)) * vec2f(16.0);
    return select(-1.0, 1.0, pack_cloudField(p) > packCloudThreshold);
}

// --- der Himmel: das Muster driftet jetzt mit dem Wind --------------------
fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    var out = bloxdDefaultSkyLight(sky);
    let horizonFade = smoothstep(0.02, 0.14, sky.direction.y);
    if (horizonFade <= 0.0) { return out; }

    let cam = bloxdWorldPosition(bloxdEyePosition());
    let t = (packCloudHeight - cam.y) / sky.direction.y;
    let hit = cam.xz + sky.direction.xz * t;

    // Das kontinuierliche Feld wird auch an der gedrifteten Stelle ausgewertet.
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

// --- das Terrain: Schatten, die zu den Wolken oben passen ------------------
// Wie stark ein Weltpunkt beleuchtet ist: 1 in der Sonne, weniger unter Wolke.
fn pack_sunlight(worldPos: vec3f) -> f32 {
    let sunLen = length(bloxdSunDirection());
    if (sunLen <= 0.0) { return 1.0; }
    let sunDir = bloxdSunDirection() / sunLen;
    if (sunDir.y <= 0.05) { return 1.0; }               // Sonne zu tief für Wolkenschatten
    // Wo der Sonnenstrahl durch diesen Punkt die Wolkenschicht kreuzt.
    let t = (packCloudHeight - worldPos.y) / sunDir.y;
    if (t < 0.0) { return 1.0; }                        // Schicht darunter: kein Schatten
    let hit = worldPos.xz + sunDir.xz * t;
    let d = bloxdCloudSignedDistance(pack_cloudTexelAt(hit));
    // Weiche Schattenkante; einen Himmelsstreuungs-Floor behalten, damit es nie schwarz wird.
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

// Wind und die eine geteilte Texel-Abbildung, auf die sich jeder Hook einigt.
fn pack_cloudTexelAt(worldXZ: vec2f) -> vec2i {
    let wind = vec2f(4.0, 1.0) * bloxdSeconds();
    return vec2i((worldXZ - wind) / vec2f(packCloudScale));
}

fn bloxdCloudTexture(texel: vec2i) -> f32 {
    let p = vec2f(texel) / vec2f(f32(bloxdCloudTextureSize)) * vec2f(16.0);
    return select(-1.0, 1.0, pack_cloudField(p) > packCloudThreshold);
}

// --- der Himmel --------------------------------------------------------------
fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    var out = bloxdDefaultSkyLight(sky);
    let sunLen = length(bloxdSunDirection());
    let cam = bloxdWorldPosition(bloxdEyePosition());

    // Funktioniert unter und über der Schicht: Der Fade nutzt den Anstieg des
    // Strahls zur Schicht, von wo auch immer die Kamera steht.
    let toLayer = packCloudHeight - cam.y;
    let rising = sky.direction.y * select(f32(1.0), f32(-1.0), toLayer < 0.0);
    let horizonFade = smoothstep(0.02, 0.14, rising);
    if (horizonFade <= 0.0) { return out; }

    let t = toLayer / sky.direction.y;
    let hit = cam.xz + sky.direction.xz * t;
    let texel = pack_cloudTexelAt(hit);

    // Bedeckung: das kontinuierliche Feld, an der gedrifteten Stelle.
    let v = pack_cloudField(pack_cloudCoords(hit - vec2f(4.0, 1.0) * bloxdSeconds()));
    let coverage = smoothstep(packCloudThreshold, packCloudThreshold + 0.07, v);

    // Schattierung: Tiefe, Sonnenseite, Silbersaum.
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

// --- der Boden: Schatten, die denselben Wolken folgen -------------------------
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
