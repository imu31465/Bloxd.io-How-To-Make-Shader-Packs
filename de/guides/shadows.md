# Schatten

> Ziel-API: 5 · Typ: technische Referenz

Zwei Ären der Schatten-Erzeugung: das klassische `skyLight`-Rezept (läuft auf jedem Build seit v4) und die **echten Sonnen-/Mondschatten**, die API v5 der API hinzugefügt hat (`bloxdShadow()`). Für ein neues Pack auf einem aktuellen Build ist das Echte vorzuziehen.

## Möglich / unmöglich (auf API v5)

| Effekt | Möglich? | Wie |
|---|---|---|
| Echte Schatten, die der Sonne folgen (Blöcke, Spieler, Mobs, Items) | ◎ | `bloxdShadow()` — [die echte Schatten-API](#die-echte-schatten-api-api-v5) |
| Lichtsäulen / God Rays durch die Luft | ◎ | `bloxdAirShadow(t)` entlang des Sichtstrahls gesampelt, oder `bloxdAirShadowSteps(offset, count)` — mittelt viele Samples in einem einzigen Aufruf (Offset auf 0–1 begrenzt, Anzahl 1–2²⁴) |
| Sonnengenaue Schattierungsrichtung für eigene Berechnungen | ◎ | `bloxdShadowDirection()` |
| Die alten Blob-Schatten unter Spielern, erhalten neben echten Schatten | ◎ | `pack.json` → `"keepCircleShadows": true` |
| Unter Bäumen/Dächern abdunkeln ohne die Schatten-API (ältere Builds) | ◎ | `skyLight`-Lift-Inversion + Schwellenwert-Schnitt (unten) |
| Schatten folgen Block-Edits in Echtzeit | ◎ | beide Systeme rechnen sofort neu — automatisch |
| Schatten kühl / Sonnenlicht warm färben | ◎ | Zwei-Farb-Verschiebung, gemischt über `bloxdShadow()` |
| Zugriff auf die Shadowmap-Tiefe / eigenes Schatten-Casting | ✕ | das Schattenvolumen der Engine ist kein Pack-Input; nur der finale 0-1-Faktor ist einer |
| Physische Penumbra | △ | die Unschärfe der Blockschatten erfolgt auf ganze Blöcke; die Himmels-Voxel-Route ist BFS-begrenzt |

## Die echte Schatten-API (API v5)

Drei Ergänzungen haben „Schatten“ von einem Beleuchtungs-Trick zu einem Input erster Klasse gemacht:

- **`bloxdShadow() -> f32`** — das Sonnen- oder Mondlicht, das dieses Fragment erreicht: 0 im Schatten, 1 beleuchtet. Blöcke, Spieler, Mobs und Items werfen diese Schatten (der in der Ego-Perspektive gehaltene Gegenstand ist absichtlich ausgenommen). Blendet auf 0 ab, wenn Sonne oder Mond sinken oder sich die Fläche abwendet; 1 auf `flags.emissive`-Flächen.
- **`bloxdAirShadow(t: f32) -> f32`** — dasselbe Licht, an einem Punkt zwischen der Kamera (t = 0) und diesem Fragment (t = 1) gesampelt. Nur Blöcke werfen (auf ganze Blöcke weichgezeichnet) — gebaut für Lichtsäulen.
- **`bloxdShadowDirection() -> vec3f`** — die Laufrichtung des Lichts, das die Schatten wirft (tagsüber die Sonne, nachts der Mond, sonst die Sonne des Standard-Himmels; `y` niemals über 0). Das Uniform ist dafür auf 80 Byte gewachsen ([Packformat](../api/pack-format.md)).

Das minimale Tageslicht-Rezept:

```wgsl
fn bloxdTerrainLight(surface: BloxdSurface, light: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(surface, light);
    // 0 in shadow, 1 lit — mix your own two colors
    let sun = mix(vec3f(0.62, 0.66, 0.78), vec3f(1.0), bloxdShadow());
    out.colour *= sun;
    return out;
}
```

Lichtsäulen: `bloxdAirShadow` an ein paar Punkten entlang des Sichtstrahls sampeln und den beleuchteten Anteil akkumulieren, dann in den Nebel streuen:

```wgsl
// in a light hook — cheap 4-tap shaft
var shaft = 0.0;
for (var i = 1u; i <= 4u; i++) {
    shaft += bloxdAirShadow(f32(i) / 4.0);
}
let rays = shaft / 4.0;   // 0..1 how open the air is between you and this fragment
out.colour += rayColour * rays * rayStrength;
```

**`keepCircleShadows`**: Wenn ein Spiel Sonnen-Schatten von Entities wirft und die Shader deines Packs `bloxdShadow()` erreichen, verwirft die Engine standardmäßig die alten kreisförmigen Blob-Schatten unter Spielern und Mobs (sie würden sich mit den echten verdoppeln). Setze `"keepCircleShadows": true` in `pack.json`, um beide zu behalten.

## skyLight ist eine Voxel-Shadow-Map

`l.skyLight` ist mehr als ein Helligkeitsparameter. Der LightEngine des Meshers berechnet Minecraft-artige **Voxel-Okklusionsdaten „kann diese Position den Himmel sehen“ — eine Shadow-Map**:

1. **Spalten-Scan**: jede (x,z)-Spalte von oben nach unten; Himmelslicht startet bei 15, wird an opaken Blöcken 0, schwächt sich um `lightFilter` ab (Luft 1 / Wasser 3 / opak 15)
2. **BFS-Flood-Fill**: breitet sich horizontal auf 6 Nachbarn aus (−1 pro Block) — das weicht Schattenkanten auf. Unter einem Okkluder mit Radius r ist der Rohwert (15−r)/15
3. blockLight (Fackeln) ist eine separate RGB-3-Kanal- (4-Bit-gepackte) BFS

Unter Bäumen, Dächern und in Gebäuden ist der Wert bereits niedrig und interpoliert pro Vertex weich. Einen Block setzen oder abbauen rechnet sofort neu — **Schatten, die in Echtzeit folgen**.

## Die Lift-Kurven-Falle

`l.skyLight` kommt **nach der Lift-Kurve** an (`y = 1-(1-x/(3-2x))³`, eine S-Kurve, die dunkle Werte anhebt):

| Ort | Voxel-Rohwert | Geliftet (= l.skyLight) | pow(·, 5.0) |
|---|---|---|---|
| freier Himmel | 1.00 | 1.00 | 1.00 |
| unter Baum (Radius 2) | 0.87 | **0.97** | **0.86** ← fast erhalten |
| Radius 3 | 0.80 | **0.92** | 0.66 |
| Radius 5 | 0.67 | 0.78 | 0.29 |

**Das ist die belegte Ursache für „Gamma dunkelt Schatten nicht ab“** — selbst γ=5 senkt Unter-Baum 0.97 nur auf 0.86.

## Die Lösung: Lift-Inversion + Schwellenwert-Schnitt

Die Kurve ist monoton und invertiert sich exakt: `c=(1-y)^(1/3); x=3(1-c)/(3-2c)`. Den Rohwert wiederherstellen, dann mit einer **`smoothstep`-Schwelle** binarisieren. Die BFS-Ausbreitung der LightEngine ist „−1 pro Nachbarblock“, daher ist `th = 1 - r/15` direkt der „Okklusionsradius, der als Schatten zählt“-Regler.

Die vollständige Implementierung (Sonnen-Gating + Warm/Kalt-Trennung + blockLight-Durchreichen) steht in den [Realismus-Rezepten](../recipes/realism.md). Kernschritte:

```wgsl
// 1. restore the raw value (skipping this means shadows never appear)
let skyRaw = sh_unlift(l.skyLight);
// 2. threshold-cut — sunlit 1 / shadow 0
let sky = smoothstep(shTh - shSoft, shTh + shSoft, skyRaw);
// the essence of projection: direct sun only reaches places that see the sky
let lit = sunL * sky;
```

Regler: **Fläche** = `shTh` (0.93→Radius 1.5 / 0.87→2 / 0.80→3 / 0.67→5); **Kanten-Weichheit** = `shSoft`; **Kerndunkelheit** = die Zwei-Punkt-Verschiebung aus Mindest-Ambiente und Himmelsstreulicht; lange Abend-Schatten ≈ `thEff = shTh + 0.10 * (1 - clamp(sunDir.y, 0.0, 1.0))`.

## Grenzen der `skyLight`-Methode

- Diese Einschränkung gilt nur für die ältere `skyLight`-Methode: Sie orientiert sich am Himmel nach oben und **rotiert nicht mit der Sonne**. Die aktuelle API `bloxdShadow()` folgt dem Sonnen- oder Mondlicht.

- Pixelgenaue rotierende Schatten liegen außerhalb der aktuellen API ([Unerreichbare Effekte](constraints.md))

## Verwandte Seiten

- [Realismus-Rezepte](../recipes/realism.md) (das vollständige Projektions-Schatten-Rezept) · [Beleuchtungs-Interna](../internals/lighting-internals.md) · [Debugging-Tipps](debugging.md)
