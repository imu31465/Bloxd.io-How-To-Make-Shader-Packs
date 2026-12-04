# Shader-Hooks

> Ziel-API: 5 · Status: Verified

Pakete können **10 Hooks** definieren. Drei der vier Render-Ziele (Programme) — Terrain / Liquid / Model — kombinieren sich mit den 3 Pipeline-Stufen, alle optional (undefiniert bedeutet Engine-Standard); das vierte, Sky, ist ein einzelner Hook. Ein eigener `bloxdCloudTexture`-Hook backt die Wolken-Textur (optional).

## 10 Hooks + der Wolken-Textur-Hook

| Hook | Programm | Stufe | Argumente | Rückgabe | Laufbedingung |
|---|---|---|---|---|---|
| `bloxdTerrainVertex` | Terrain | Vertex | `BloxdVertexIn` | `BloxdVertex` | nur allow-Varianten (**es in strict zu definieren ist selbst ein Fehler**) |
| `bloxdTerrainSurface` | Terrain | Surface | `BloxdSurfaceIn` | `BloxdSurface` | immer |
| `bloxdTerrainLight` | Terrain | Light | `BloxdSurface`, `BloxdLightIn` | `BloxdLight` | immer |
| `bloxdLiquidVertex` | Liquid | Vertex | `BloxdVertexIn` | `BloxdVertex` | nur allow |
| `bloxdLiquidSurface` | Liquid | Surface | `BloxdSurfaceIn` | `BloxdSurface` | immer |
| `bloxdLiquidLight` | Liquid | Light | `BloxdSurface`, `BloxdLightIn` | `BloxdLight` | immer |
| `bloxdModelVertex` | Model | Vertex | `BloxdVertexIn` | `BloxdVertex` | nur allow |
| `bloxdModelSurface` | Model | Surface | `BloxdSurfaceIn` | `BloxdSurface` | immer |
| `bloxdModelLight` | Model | Light | `BloxdSurface`, `BloxdLightIn` | `BloxdLight` | immer |
| `bloxdSkyLight` | Sky | Sky | `BloxdSkyIn` | `BloxdSky` | immer |
| `bloxdCloudTexture` | (Wolken-Textur-Bake) | — | `vec2i` | `f32` | nötig, um die Wolken-Textur-Funktionen zu benutzen |

## Was jedes Programm zeichnet

| Programm | Zeichnet | Wasser, wenn kein Liquid-Hook existiert |
|---|---|---|
| **Terrain** | jeden Block außer Wasser und Block-Modellen | — |
| **Liquid** | Wasser | **auf Wasser läuft auch kein Terrain-Hook** (Wasser behält seinen Standard-Look) |
| **Model** | Block-Modelle (Stufen, Treppen, Pflanzen, Feldfrüchte, Spinnennetze), gehaltene/gefallene/geworfene Items, Spieler, Mobs, NPCs, Rüstung, Kosmetik | — |
| **Sky** | der Erde-Himmel (der Himmel, den die meisten Spiele zeigen). Skyboxen sowie Sonne, Mond und Sterne haben **keinen Hook** | — |

Pakete ohne Liquid-Hook führen **auf Wasser weder Terrain- noch Liquid-Hooks aus** (das Verhalten aus v4-Zeiten, „Terrain deckt das Wasser ab“, ist weg).

## Rollen der Stufen

- **Vertex** — Vertex-Positionen bewegen (Gras-Wiegen, Wellen). Vertex-Animation schaltet das ganze Paket in strict-Spielen ab, daher ist `#ifndef BLOXD_STRICT` Pflicht
- **Surface** — der Material-Output: `colour` / `alpha` (bedingt) / `emission` / `enchantColour` / `overlayColour`
- **Light** — die finale Farbe; nimmt den Surface-Output plus `BloxdLightIn`. Ihr Rückgabewert ist die Farbe auf dem Bildschirm
- **Sky** — die Farbe des Himmels, berechnet aus `BloxdSkyIn` (siehe unten)

## Signaturen

Die Typen müssen exakt stimmen (Argumentnamen sind frei):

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

## Der Sky-Hook (`bloxdSkyLight`)

Läuft, wenn der Erde-Himmel (der Himmel, den die meisten Spiele zeigen) gezeichnet wird. Der Standard-Erde-Himmel ist exakt das, was `bloxdDefaultSkyLight(sky)` zurückgibt, berechnet aus den Himmel-Einstellungen des Spiels (`luminance` / `turbidity` / `rayleigh` / `tint`, …). Für einen eigenen Himmel startest du bei diesem Rückgabewert und überschreibst die Farbe.

- **Nicht gehookt**: Skyboxen (`gloomy` / `interstellar` / `space_*`, …) sowie Sonne, Mond und Sterne. Sie werden nach dem Hook gezeichnet und zeigen sich nur durch den Anteil, den `bloxdSetCloudCover` frei lässt
- **Overlays**: Fog, dann die Sterne des Tag/Nacht-Zyklus, dann dessen Sonne und Mond werden nach diesem Hook über den Himmel gezeichnet (ihre Opacities stehen in `BloxdSkyIn`)
- **Der Himmel für Reflexionen**: Surface-/Light-Hooks können die Himmelsfarbe in jede Richtung mit [`bloxdSky(direction)`](functions.md#bloxdsky) lesen
- **Rezepte**: [Himmel, Sonne und Mond](../recipes/sky.md) — die nativen Himmelskörper hinter `bloxdSetCloudCover` verstecken und Ersatz malen

## Der Wolken-Textur-Hook (`bloxdCloudTexture`)

Nötig, um `bloxdCloudTexel` / `bloxdCloudSignedDistance` / `bloxdCloudSignedDistanceAhead` zu benutzen. Die Wolken-Textur ist 512×512 (`bloxdCloudTextureSize`) und wird einmal pro Texel außerhalb jedes Draw gebacken (um ein Muster zu bewegen, verschiebe die Texel, die du liest; damit keine Naht entsteht, lass den Hook sich alle `bloxdCloudTextureSize` wiederholen).

In diesem Hook kannst du **die Noise-Funktionen aufrufen**, aber keine Accessoren (`bloxdTexel`, …), keine Ableitungen, kein `discard`, nicht die Funktionen, die für das gesamte Frame denselben Wert zurückgeben (`bloxdEyePosition`, …), und nicht `bloxdWorldPosition`.

Rezepte, die sie backen und auslesen — Cumulus, Cirrus, Drift, Bodenschatten — leben in [Wolken-Rezepte](../recipes/clouds.md).

## Aufrufbeschränkungen für Spezialfunktionen

Der Validator der Engine beschränkt, welche Hooks bestimmte Funktionen erreichen dürfen (Verstöße scheitern mit eigenen „reaches“-Diagnosen):

| Funktion | Aufrufbar von | Guard |
|---|---|---|
| `bloxdTexel` | nur Surface-/Light-Hooks | — |
| `bloxdTextureSize` | nur Surface-/Light-Hooks | — |
| `bloxdTexelNeighbourhood` | nur Surface-/Light-Hooks | — |
| `bloxdSky` | nur Surface-/Light-Hooks (nicht `bloxdSkyLight`) | — |
| `bloxdOpaqueBehind` | Surface-/Light-Hooks (sinnvoll in Liquid-Varianten) | `#ifdef BLOXD_SCENE_DEPTH` |
| `bloxdSetCloudCover` | nur der Sky-Hook | — |

> `bloxdFragmentBlockPosition` steht nicht mehr im dokumentierten Header, aber die Engine injiziert und akzeptiert es weiterhin — siehe [Funktionen: bloxdFragmentBlockPosition](functions.md#bloxdfragmentblockposition). Es war die eine Spezialfunktion, die aus Vertex-Hooks aufrufbar war; für neuen Code lieber `flags` für „welcher Block ist das“ verwenden.

## Fallbacks und gemeinsame Nutzung

- Undefinierter Hook → die Stufe verhält sich wie der Engine-Standard (`bloxdDefaultVertex` / `bloxdDefaultSurface` / `bloxdDefaultLight` / `bloxdDefaultSkyLight`)
- **Verarbeitung über Hooks teilen** mit einer Funktion auf Modul-Ebene, die von beiden aufgerufen wird:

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

## Verwandte Seiten

- Offizielle Standard-Vorlage mit allen 10 Hooks → [Erste Schritte: Shader-Hooks](../getting-started/hooks.md)
- Jedes Feld jeder Struktur → [Ein- & Ausgabe-Strukturen](structures.md)
- Noise-Funktionen und das Auslesen der Wolken-Textur → [Funktionen](functions.md)
- Interna des Hook-Aufrufs → [Engine-Interna: Hook-Aufruf](../internals/hook-invocation.md)
