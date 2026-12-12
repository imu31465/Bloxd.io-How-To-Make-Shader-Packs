# Funktionen

> Ziel-API: 5 · Typ: technische Referenz

Jede Funktion, die der Header bereitstellt. Die Textur-API (`bloxdTexel` / `bloxdTextureSize` / `bloxdTexelNeighbourhood` / `bloxdTextureId*`) steht samt der Spezialfunktion `bloxdOpaqueBehind` in der [Textur-API](texture-api.md).

## Frame-Funktionen (für das ganze Frame derselbe Wert)

Die Notiz des Headers selbst: *"These functions return the same value for the entire frame."* Sie lesen das `bloxdPackInputs`-Uniform und sind daher auch aus Vertex-Hooks und Modul-Funktionen aufrufbar.

### bloxdEyePosition

```wgsl
fn bloxdEyePosition() -> vec3f
```

- **Rückgabe**: die Render-Position der Kamera
- **Aufrufbar von**: allen Hooks + Modul-Funktionen
- **Einsatz**: Sichtvektoren (`normalize(l.position - bloxdEyePosition())`), Rim-Light, Abstandsberechnungen

### bloxdRenderOffset

```wgsl
fn bloxdRenderOffset() -> vec3i
```

- **Rückgabe**: ein Offset in ganzen Blöcken. **Render-Position + dieser Offset = Weltposition**
- **Bedeutung**: ändert sich, während der Spieler unterwegs ist; der Mechanismus, der Render-Positionen nahe 0,0,0 hält
- **Einsatz**: `bloxdWorldPosition()` liest ihn intern

### bloxdSunDirection

```wgsl
fn bloxdSunDirection() -> vec3f
```
- **Rückgabe**: Einheitsvektor zur Sonne in Welt-Ausrichtung; **Nullvektor, wenn die Welt keine Sonne hat**.
- **Fakten**:
  - Gibt diese Funktion einen Vektor ungleich null zurück, ist die Mondrichtung `-bloxdSunDirection()`. Bei einem Nullvektor lässt sich die tatsächliche Mondrichtung nicht bestimmen.
  - **Den Nullvektor niemals an `normalize` übergeben**. Prüfe `dot(d, d) < 1e-8` und verwende bei Bedarf eine feste Ersatzrichtung.
  - Die Engine stellt keinen automatischen Tag-Nacht-Zyklus bereit. Im Standard-Earth-Himmel bleibt die Sonne nahe `(−0.56, 0.81, −0.18)` (Höhe ≈ 54°) stehen. Eine Welt kann einen eigenen Zyklus implementieren, indem sie `inclination` aktualisiert; dadurch ändern sich Sonnen- und Mondrichtung.
- **Einsatz**: Farbtemperatur, Lichtrichtung, Erkennung der Sonnenverfügbarkeit und Umgebungslicht-Effekte für Mondlicht.

### bloxdShadowDirection

```wgsl
fn bloxdShadowDirection() -> vec3f
```

- **Rückgabe**: Einheitsvektor der Richtung, in der das Licht reist, das `bloxdShadow`s Schatten wirft (Welt-Ausrichtung). Tagsüber von der Sonne (oder der Skybox), nachts vom Mond. **Zeigt nie nach oben** (0, wenn die Sonne am Horizont steht)
- **Einsatz**: Beleuchtung, die Schatten und Licht ausgerichtet hält — [Schatten](../guides/shadows.md)

### bloxdSeconds

```wgsl
fn bloxdSeconds() -> f32
```

- **Rückgabe**: Sekunden seit dem Laden der Seite
- **Präzision**: als f32 sub-millisekundengenau über die ersten 4,5 Stunden
- **Einsatz**: Animation; wiederkehrende Timer per `bloxdSeconds() % period`
- **Hinweis**: anders als das `bloxdTime()` von v2 (wrappt bei 3600 s) läuft der Wert nie über

### bloxdLit

```wgsl
// Whether block and sky lighting is on. When it's off, BloxdLightIn's
// blockLight and heldLight are 0, and its skyLight and light colours are 1.
fn bloxdLit() -> bool
```

- **Rückgabe**: ob Block- und Himmels-Beleuchtung aktiviert ist
- **Neu in v5**: die Laufzeitprüfung, die v4s `#ifdef BLOXD_LIGHTING`-Compile-Zeit-Verzweigung ersetzt
- **Garantien bei ausgeschaltetem Licht** (Header-Notiz): `blockLight` und `heldLight` sind 0, `skyLight` und die Lichtfarben (`ambientLightColour` / `skyLightColour`) sind 1
- **Einsatz**: beleuchtungsabhängigen Code gaten:

```wgsl
fn bloxdTerrainLight(surface: BloxdSurface, light: BloxdLightIn) -> BloxdLight {
    if (!bloxdLit()) { return bloxdDefaultLight(surface, light); }
    var out = bloxdDefaultLight(surface, light);
    // ... lighting-enabled processing
    return out;
}
```

`BLOXD_LIGHTING` zu benutzen erzeugt *"BLOXD_LIGHTING was removed in apiVersion 5; test bloxdLit() in code instead."*

## Koordinaten-Transformationen

### bloxdWorldPosition

```wgsl
// Convert a render position to a world position, with possible f32 inaccuracy.
fn bloxdWorldPosition(position: vec3f) -> vec3f
```

- **Argument**: eine Render-Position
- **Rückgabe**: die Weltposition (`position + vec3f(bloxdRenderOffset())`)
- **Hinweis**: f32 hat endliche Präzision, daher können ferne Koordinaten Fehler tragen (Header-Notiz: *"with possible f32 inaccuracy"*)

### `bloxdFragmentBlockPosition`

```wgsl
fn bloxdFragmentBlockPosition(position: vec3f, normal: vec3f) -> vec3i
```

Diese Funktion ist **nicht mehr Teil des dokumentierten Headers** (bis v4 war sie es), aber die Engine akzeptiert sie weiterhin und injiziert nach wie vor eine Definition:

- **Validator**: sie steht weiterhin auf der Live-Signaturentabelle, also besteht die Namensvalidierung in jedem Hook (einschließlich Vertex-Hooks)
- **Laufzeit**: der Codegenerator injiziert weiterhin eine Definition in die Terrain-/Liquid-Module und in beide Model-Programme — Terrain/Liquid bekommen `vec3i(floor(position - normal * 0.5)) + bloxdRenderOffset()`, Modelle eine 1/64-Block-Offset-Variante, die platzierte Block-Modelle auf ihre Zelle snappt
- **Vorsicht**: sie ist eine private interne Funktion und kann in einer künftigen Version ohne Ankündigung verschwinden — für kontinuierliche Werte `bloxdWorldPosition()` benutzen und für „welcher Block ist das“ `flags` (zur Entfernung aus dem Header siehe [Versionsgeschichte: v5](../history/v5.md))

V4-Pakete, die sie aufrufen, laufen weiter. In neuem Code nicht übernehmen.

## Default-Funktionen (das Verhalten der Engine selbst)

### bloxdDefaultVertex

```wgsl
fn bloxdDefaultVertex(vertex: BloxdVertexIn) -> BloxdVertex
// impl: return BloxdVertex(vertex.position);
```

### bloxdDefaultSurface

```wgsl
fn bloxdDefaultSurface(surface: BloxdSurfaceIn) -> BloxdSurface
```

Leitet `colour` durch, leitet `enchantColour` / `overlayColour` unverändert durch, nullt `emission` (und leitet `alpha` in `BLOXD_ALPHA`-Varianten durch). **Ausgabe-Strukturen lassen sich nur über diese Funktion bauen.**

### bloxdDefaultLight

```wgsl
fn bloxdDefaultLight(surface: BloxdSurface, light: BloxdLightIn) -> BloxdLight
// impl:
//   let lit = bloxdLitColour(surface, light);
//   return BloxdLight(bloxdApplyFog(lit + surface.emission, light));
```

Wörtlich: „das Rezept der Engine anwenden, dann das emissiv erweiterte Ergebnis mit Fog versehen“.

### bloxdDefaultSkyLight

```wgsl
fn bloxdDefaultSkyLight(sky: BloxdSkyIn) -> BloxdSky
```

Gibt die Farbe des Erde-Himmels an `sky.position` zurück, berechnet aus den Himmel-Einstellungen des Spiels (`luminance` bis `tint`), exakt wie die Engine sie zeichnet. Für einen eigenen Himmel startest du bei diesem Rückgabewert und überschreibst die Farbe ([Shader-Hooks: der Sky-Hook](hooks.md#der-sky-hook-bloxdskylight)).

## Funktionen des Beleuchtungsrezepts

Das eigene Beleuchtungsrezept der Engine, als aufrufbares WGSL dokumentiert — die Stufen einzeln komponieren oder überschreiben. Erklärungen und das Flussdiagramm: [Beleuchtung](lighting.md).

| Funktion | Signatur | Rolle |
|---|---|---|
| `bloxdShading` | `(light: BloxdLightIn) -> vec3f` | wie Material & Winkel der Fläche sie beleuchten (Lambert × diffuse + emissive + ambient, geclampt 0–1) |
| `bloxdWorldLight` | `(light: BloxdLightIn) -> vec3f` | das Licht der Welt an dieser Stelle (das hellste aus Block-/Himmel-/Handlicht, nach unten durch `ambientLightColour` abgefloort) |
| `bloxdLitColour` | `(surface: BloxdSurface, light: BloxdLightIn) -> vec3f` | die Farbe der Fläche, beleuchtet wie es die Engine tut (vor Emission und Fog) |
| `bloxdApplyFog` | `(colour: vec3f, light: BloxdLightIn) -> vec3f` | den Fog dieses Fragments anwenden (`mix(colour, fogColour, fogAlpha)`) |

## Schattenfunktionen

API v5 stellt das Sonnen-/Mondschattensystem der Engine bereit: projizierte, sonnenfolgende Schatten von Blöcken, Spielern, Mobs und Items. `bloxdShadow`, `bloxdAirShadow` und `bloxdAirShadowSteps` werden **in das kompilierte Modul jedes Packs injiziert** (wie `bloxdFragmentBlockPosition`) und stehen in der Funktionstabelle des Validators, nicht aber im lesbaren Headertext.

### bloxdShadow

```wgsl
fn bloxdShadow() -> f32
```

- **Liefert**: das Sonnen- oder Mondlicht, das dieses Fragment erreicht — **0 im Schatten, 1 beleuchtet** — *neu in API v5*
- Wer sie wirft: **Blöcke, Spieler, Mobs und Items** (der in der Ego-Perspektive gehaltene Gegenstand ist absichtlich ausgenommen)
- Verhalten (wörtlich aus der Validatoren-Beschreibung): blendet auf 0 ab, wenn Sonne oder Mond sinken oder sich die Fläche abwendet; **1 auf `flags.emissive`-Flächen**; das Licht läuft entlang `bloxdShadowDirection()`, also gibt es Schatten selbst unter einem sonnenlosen Himmel
- **Aufrufbar von**: surface-/light-Hooks
- Rezept: `let sun = mix(shadowColour, litColour, bloxdShadow());` — siehe [Schatten](../guides/shadows.md)

### bloxdAirShadow

```wgsl
fn bloxdAirShadow(t: f32) -> f32
```

- **Liefert**: wie `bloxdShadow()`, aber an einem Punkt **zwischen Kamera (t = 0) und diesem Fragment (t = 1)** — *neu in API v5* — für Lichtsäulen
- Nur Blöcke werfen sie (Spieler und Mobs nicht), auf ganze Blöcke weichgezeichnet; `t` ist auf 0–1 geklemmt
- Rezept: mehrere `t` entlang des Sichtstrahls abtasten und akkumulieren — [Schatten](../guides/shadows.md)

### bloxdAirShadowSteps

```wgsl
fn bloxdAirShadowSteps(offset: f32, count: u32) -> f32
```

- **Liefert**: den Mittelwert von `bloxdAirShadow((i + offset) / count)` für `i = 0 bis count - 1`, **in einem einzigen Aufruf** — die Abkürzung für Lichtsäulen
- Argument-Klemmung (wörtlich aus der Beschreibung des Validators): `offset` wird auf 0–1 geklemmt, `count` auf 1 bis 2²⁴
- **Aufrufbar von**: Surface-/Light-Hooks
- Rezept: den Sichtstrahl in `count` Schritte teilen und einen einzigen `bloxdAirShadowSteps`-Aufruf das Abtasten erledigen lassen — einfacher als mehrere `bloxdAirShadow`-Aufrufe

## Himmel, Wolken und Noise

### bloxdSky

```wgsl
fn bloxdSky(direction: vec3f) -> vec3f
```

- **Rückgabe**: die Farbe des Himmels in einer Richtung — z. B. für Reflexionen. Das, was `bloxdSkyLight` unter dem Erde-Himmel zurückgibt, oder die Farbe der Skybox in Spielen mit einer. Enthält die kleine Sonnenscheibe des Erde-Himmels, aber nicht Sonne, Mond, Sterne oder Fog, die über den Himmel gezeichnet werden (in UI-Vorschauen eine einzige Tagesfarbe)
- **Hinweis**: wo `bloxdSkyLight` discarded, discarded auch der Aufrufer
- **Aufrufbar von**: Surface-/Light-Hooks (**außer `bloxdSkyLight`**) und den Funktionen, die diese Hooks aufrufen

### bloxdSetCloudCover

```wgsl
fn bloxdSetCloudCover(cover: f32)
```

- **Bedeutung**: legt fest, wie viel dieses Himmel-Pixels bedeckt ist, von 0 (klar, der Standard) bis 1; der letzte Aufruf zählt. Sterne, Sonne und Mond zeigen sich nur durch den Anteil, der frei bleibt
- **Aufrufbar von**: nur der Sky-Hook (über `bloxdSky` bewirkt er nichts)
- **Rezepte**: [die native Sonne hinter einem Ersatz verstecken](../recipes/sky.md), [Wolken, die sich die Sonne nehmen](../recipes/clouds.md)

### Noise-Funktionen (8)

Der Header stellt Noise-Funktionen bereit, die die Noise-Textur lesen (`bloxdNoiseTexture` / `bloxdNoiseSampler` — von der Engine gebunden). Aufrufbar aus jedem Hook und aus Modul-Funktionen:

| Funktion | Signatur | Eigenschaften |
|---|---|---|
| `bloxdValueNoise2d` | `(p: vec2f) -> vec4f` | glattes Value-Noise; 4 unabhängige Kanäle (jeder 0–1); wiederholt sich alle 256 in x und y |
| `bloxdValueNoise2dLattice` | `(point: vec2i) -> vec4f` | Zufallswerte an ganzzahligen Koordinaten (256 Stufen); ein billiger Hash; wiederholt sich alle 256 |
| `bloxdValueNoise3d` | `(p: vec3f) -> vec4f` | 3D-Value-Noise; wiederholt sich alle 256 entlang x, y und z |
| `bloxdValueNoise2dSlope` | `(p: vec2f) -> vec3f` | `bloxdValueNoise2d(p).x` und seine Steigung (d/dx, d/dy) in einem Rutsch |
| `bloxdGradientNoise2d` | `(p: vec2f) -> f32` | Simplex- (Gradient-)Noise, zentriert um 0,5, 0–1; wiederholt sich etwa alle 209 in schrägen Richtungen |
| `bloxdGradientNoise2dPeriodic` | `(p: vec2f, period: vec2f, seed: vec2i) -> vec2f` | 2D-Simplex, das sich alle `period` kachelt (beide > 0); 2 unabhängige Kanäle; nahtlose Schleifen |
| `bloxdGradientNoise3d` | `(p: vec3f) -> f32` | 3D-Simplex; kürzeste Wiederholung etwa 34 in schrägen Richtungen |
| `bloxdGradientNoise4d` | `(p: vec4f) -> f32` | 4D-Simplex; nahtlose 2D-Schleifen mit der Zeit auf einem Kreis in z und w |

### Wolken-Textur auslesen (3)

Diese Funktionen lesen die Wolken-Textur, die der `bloxdCloudTexture`-Hook definiert (ohne ihn sind sie unbrauchbar):

| Funktion | Signatur | Rolle |
|---|---|---|
| `bloxdCloudTexel` | `(texel: vec2i) -> f32` | der Wert der Wolken-Textur an diesem Texel (mit Wrap) |
| `bloxdCloudSignedDistance` | `(texel: vec2i) -> f32` | vorzeichenbehafteter Abstand, in Texel, zum nächsten Texel der anderen Art (auf ±16 begrenzt) |
| `bloxdCloudSignedDistanceAhead` | `(texel: vec2i, direction: vec2f) -> f32` | `bloxdCloudSignedDistance`, das nur die Texel vorwärts zählt — ein Marsch in diese Richtung kann seine nächsten `|r| - 1` Schritte überspringen |

Funktionierende Rezepte für all das — Bake, Himmelsmalerei, Bodenschatten — leben in [Wolken-Rezepte](../recipes/clouds.md).

## Spezialfunktionen

### bloxdOpaqueBehind

```wgsl
fn bloxdOpaqueBehind() -> BloxdOpaqueBehind
```

- **Rückgabe**: `BloxdOpaqueBehind` (`hit: bool`, `position: vec3f`, `distance: f32`)
- **Aufrufbar von**: nur Surface-/Light-Hooks (die Tiefentextur ist FRAGMENT-only)
- **Guard**: in `#ifdef BLOXD_SCENE_DEPTH` einschließen (in Liquid-Varianten definiert)
- **Bedeutung**: die opake Fläche hinter diesem Fragment (Terrain, durch Wasser gesehen); `hit == false` auf Himmel
- **Umbenennung von v2**: `found` → `hit`
- **Vertiefung**: [Versionsgeschichte: v3](../history/v3.md), „bloxdOpaqueBehind: die exakte Implementierung“ und [Engine-Interna](../internals/rendering-pipeline.md)

## Verwandte Seiten

- Die Beleuchtungsfunktionen und ihre Reihenfolge benutzen → [Beleuchtung](lighting.md)
- Textur-Funktionen → [Textur-API](texture-api.md)
- Das Layout des `bloxdPackInputs`-Uniforms → [Packformat](pack-format.md)
