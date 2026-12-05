# Rezepte für Eis

> Ziel-API: 5 · Status: Analyzed (Techniken aus dem Referenz-Pack „Ultra“ extrahiert, `preset_ultra`; jeder Codeblock besteht einen WGSL-Validator in allen 8 Varianten — noch nicht auf dem Gerät verifiziert)

Die Engine beleuchtet Eis wie jeden anderen Block. Was ein Pack hinzufügen kann: einen **gerichteten Glanz** vom Halbvektor, Glints, die **auf festen Texeln für ganze Sekunden angehen** (kein kriechendes Schimmern), und eine Weißung, die helles Eis als blasses, dichtes gefrorenes Wasser lesen lässt statt als weißes Plastik. Das Referenz-Pack behandelt die transluzente `ice`-Textur speziell und lässt `ice_brick` (einen opaken Block) bei gewöhnlicher Beleuchtung — beide leben als `bloxdTextureIdIce` / `bloxdTextureIdIceBrick` im [Texturkatalog](../api/texture-catalog.md).

Alles hier ist Arbeit im Terrain-Light-Hook: Eis ist ein Block, also sind seine Hooks die Terrain-Hooks, verzweigt nach `textureId`.

## I1. Auf die Eis-Textur verzweigen

**Was es bewirkt.** Eis-spezifisches Shading nur für den transluzenten Eisblock, alles andere unberührt.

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

**Einschränkungen.** `textureId` ist **für die meisten Modell-Flächen 0** (Modell-eigene Texturen) — Modell-Hooks sollten nicht darauf verzweigen; der Terrain-Hook sieht die Atlas-IDs. `ice_brick` ist eine *andere* Textur und bewusst nicht sonderbehandelt: Sie ist opak, und opake Ziegel, die als Eis beleuchtet würden, würden nachts leuchten. Vergleiche über die Namenskonstante, nie über die Zahl ([Funktionsweise der Textur-Registry](../internals/texture-registry.md)).

## I2. Eis-Flächenlicht: eine Kurve, keine Skala

**Was es bewirkt.** Eis, das seinen glasigen, richtungsabhängigen Look behält: hell auf sonnenzugewandten Flächen, aber *schneller als linear* abfallend — eine Potenzkurve auf dem richtungsabhängigen Term des Spiels plus ein skaliertes Ambient.

**Mathematisches Prinzip.** Das `directional` der Engine (summiertes Lambert) reagiert linear; es auf eine Potenz < 1 zu heben (`pow(directional, 0.876)`), *hebt* den Mittelsbereich — Flächen zwischen „der Sonne zugewandt“ und „mit der Kante zur Sonne“ bleiben sichtbar, Flächen mit der Kante zur Sonne fallen weiter ab. Das Referenz-Pack multipliziert zuerst mit einem festen Flächenlicht (`0.483 · directional^0.876`), damit Kurve und Gain unabhängige Regler sind, und skaliert Ambient mit 1.18, damit Innenflächen nicht grau werden.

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

**Tuning.** `packIceFaceLight` setzt die Gesamthelligkeit (0.4–0.6); `packIceFaceCurve` die Form des Abfalls — 1.0 ist die eigene lineare Antwort des Spiels, niedriger (0.8–0.9) ist glasiger, höher (1.1–1.3) ist härter wie Stein. Diese drei Zahlen sind die Kalibrierung des Referenz-Packs für *sein* Grading (L7 in [Beleuchtung](lighting.md)); stimm nach deinem eigenen Grading neu ab.

**Fehler und Abhilfen.** Eis dunkel am Mittag: Dein Grading multipliziert doppelt — wende Flächenlicht *oder* den Engine-Default an, nicht beides (das Referenz-Pack baut aus `surface.colour` neu auf und verwirft `litColour` nur für Eis). `max(directional, 1e-6)` zählt: `pow` von 0 auf eine gebrochene Potenz ist ein halb undefiniertes Gebiet, das manche Treiber als 0 behandeln, andere als NaN.

## I3. Der breite Glanz

**Was es bewirkt.** Ein weiches Highlight, das beim Laufen über das Eis wandert — der breite Vetter einer Specular-Keule, billig und stabil genug, um auf jedem Eis-Fragment zu laufen.

**Mathematisches Prinzip.** Blinn-Halbvektor-Ausrichtung — `dot(normal, normalize(toEye + sunDir))` — auf eine *niedrige* Potenz (4) erhoben, dreifach gegated: die Sonne steht auf (`smoothstep(0, 0.2, sun.y)`), der Himmel ist offen (`smoothstep(0.45, 0.98, skyLight)`), und (mit echten Schatten) das Fragment liegt außerhalb des Schattens. Der Glanz benutzt das **skyLightColour der Engine** statt des eigenen Tints der Sonne und folgt damit welchem Himmel auch immer das Spiel (oder der Himmel eines anderen Packs) zeigt.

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

**Tuning.** `packIceSheenFocus` 2–8: niedrig liest sich als Glanz, hoch als Spot. Glanzfarbe: `skyLightColour` folgt dem Himmel; tausche sie gegen einen Sonnen-Tint (`sunColour`-artig, siehe [Rezepte für Wasser, W6](water.md)), wenn du goldenes Abend-Eis willst.

## I4. Stabile Welt-Texel-Glints

**Was es bewirkt.** Das Herzstück: Funkeln, das zum *Eis* gehört — jeder Glint lebt auf einem festen Texel, geht alle 5–10 Sekunden für einen Moment vollständig an und ruht dann. Das Feld funkelt; kein Pixel kriecht.

**Mathematisches Prinzip.** Vier Ideen, alle aus demselben 3D-Hash.

1. **Weltstabile Texel-Identität** — `floor(position·8 − normal·0.5)` ist das Texel knapp innerhalb der Fläche; `+ renderOffset·8` verschiebt es in Weltkoordinaten, sodass dasselbe Eiskristall dieselben Zufallswerte behält, wo auch immer du stehst. (Der `− normal·0.5`-Bias hindert Rand-Pixel daran, zwischen den Hashes zweier Texel zu flippen — siehe [Rezepte für Wasser, W8](water.md).)
2. **Ganzes-Texel-Auswertung** — das Highlight wird **im Zentrum des Texels** ausgewertet, nicht an der Position des Fragments. Das ganze Texel steht dann dem Licht zugewandt oder nicht, als eines: Das ist der Unterschied zwischen „glintenden Texeln“ und Pixel-Schimmern.
3. **Spärliche Auswahl** — `random.z >= 1 − share·highlight`: Nur ein Anteil der Texel *innerhalb des Highlights* sind Kandidaten, sodass der Reflexionspfad der Sonne dicht funkelt und der Rest des Eises ruhig bleibt.
4. **Tastgetaktetes Blinken** — ein wrap-sicherer Stundencyklus (`hourCycle`, [Mathe-Tricks](math.md)) mit einer *pro Texel* zufälligen Periode (5–10 s) und Phase; der Glint ist für einen festen Anteil seines Zyklus an. Und die Weißheitsmenge ist ein *vierter* Zufallswert — gehasht von einem Texel weit oben (`texel + (0, 1048576, 0)`), sodass sie ohne ein weiteres Hash-Design von den ersten dreien unabhängig ist.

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

**Tuning.** `packIceGlintShare` 0.2–0.5 mit `packIceGlintOn` 0.1–0.25: mehr Texel länger an, oder weniger und dafür heller — das zweite liest sich kälter. Die Zyklus-Streuung `360 + random·360` gibt Perioden von 5–10 s; weite sie für trägeres Eis. Der Offset `1048576` kann jede verschiedene Ganzzahl sein — siehe [gesalzene Zellen](math.md); die weite Zelle ist nur die doppelte Sicherheit.

**Fehler und Abhilfen.**
- **Glints kriechen mit der Kamera** — du hast Render-Texel ohne `bloxdRenderOffset()·8` gehasht.
- **Glints schimmern innerhalb eines Texels** — du hast `facing` am Fragment statt am Texel-Zentrum ausgewertet.
- **Alle Texel blinken synchron** — du hast einen Zyklus geteilt; Periode und Phase müssen beide aus dem Hash des eigenen Texels kommen.
- **Glints unter Dächern / nachts** — die `shown`-Gates (Sonnenhöhe, skyLight, Schatten) fehlen.
- **Das ganze Highlight leuchtet auf, statt zu funkeln** — `picked` ist immer wahr: Der Anteil multipliziert das *Highlight* (`share·highlight`), deshalb existieren Kandidaten hauptsächlich darin.

**Performance.** Ein PCG3D (plus ein zweites für die Weißheit, nur auf `on`-Texeln) und ein `pow` pro Eis-Fragment. Nicht gratis, aber begrenzt: Schalte es jenseits der Sichtweite ab, und bedenke, dass `textureId == ice` bereits den Großteil der Welt ausschließt.

## I5. AO-bewahrende Glints und Weißung nach Helligkeit

**Was es bewirkt.** Zwei Integrationsprobleme gelöst: Glints, die *in Ecken hinein dunkler* werden, statt sie zu beleuchten (Ambient Occlusion bleibt erhalten), und helles Eis, das **blass und entsättigt** wird — wie verdichteter Schnee —, statt ins weiße Plastik zu clippen.

**Mathematisches Prinzip.** Ambient Occlusion steckt in `surface.colour` (es ist Textur × Tint × AO). Eis-Texel sind nahezu weiß (Peak 0.97–1), *bevor* AO kommt, deshalb zeigt sich AO als reduzierter Peak — das heißt: Die Glint-Farbe mit dem eigenen Spitzenkanal des Texels zu skalieren (`peak(colour)`), dazu eine Potenzkurve auf dem richtungsabhängigen Term der Fläche für extra Tiefe, behält die Verdeckung. Weißung: Beurteile „wie hell wäre das draußen am Tag“, indem du mit `skyLight = 1` neu schattierst (sodass das Urteil in Höhlen und nachts dasselbe ist), dann `smoothstep` aus einem Helligkeitsbereich in eine Mischung Richtung `vec3f(peak)` — grau im Sinne *gleicher Kanäle*, was als blass liest, nicht als weiß-saturiert.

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

(Das Referenz-Pack wendet seine eigene `faceShade`/`grade`-Kette zwischen Schritt 3 und 4 an — die vollständige Integration, mit Schatten und Grading, steht in [Beleuchtung](lighting.md); der Block oben ist das Eis-spezifische Wesentliche, in sich abgeschlossen.)

**Tuning.** `packIcePaleFrom/To` klammern „hell, aber nicht clippend“ ein — 0.9→1.05 weißt nur nahezu weiße Texel ein; 0.5→0.8 weißt den halben Block ein (Schneematsch). `packIcePale` ist die Mischmenge: 0.3 subtil, 0.7 ist Schneefeld. `packIceGlintCurve` 0.6–0.9: wie stark Ecken Glints verschlucken.

**Fehler und Abhilfen.**
- **Eis wie weißes Plastik** — du hast RGB gleichmäßig geklemmt oder skaliert; die Lösung *ist* die `mix`-Mischung Richtung `vec3f(peak)`: gleiche Kanäle, nie über den ursprünglichen Peak hinaus.
- **Glints beleuchten dunkle Ecken** — die `faceLit`-Skalierung fehlt oder ist aus `ambient` (flach) statt aus `directional` (flächenabhängig) berechnet.
- **Die Weißung flackert beim Tageswechsel** — das Helligkeitsurteil muss *konstruktionsbedingt draußen am Tag* sein (der `skyLight = 1`-Trick), nicht aus dem Live-Licht gelesen.

## Performance-Hinweise

- Alle Kosten pro Fragment sind Hashes und `pow`s — keine Textur-Lesungen. Die schweren Teile (der Glint-Hash) laufen nur auf Flächen mit `textureId == ice`.
- Der zweite Hash (`whiteness`) läuft nur, wenn ein Glint `on` ist — halte ihn innerhalb des Early-Outs.
- Das Neu-Schattieren der Weißung (`outdoors`) verwendet dasselbe `light`-Struct erneut; es ist Arithmetik, kein API-Aufruf.

## Verwandte Seiten

- [Beleuchtung](lighting.md) — die Flächen-Shading- und Grading-Kette, in die sich Eis einklinkt
- [Rezepte für Wasser](water.md) — texel-stabile Glints auf Wasser, dieselbe Hash-Familie
- [Mathe-Tricks](math.md) — `pack_hashCell` (PCG3D), `hourCycle`, `peak`
- [Funktionsweise der Textur-Registry](../internals/texture-registry.md) — benannte Textur-Konstanten
