<!-- audit2-sha256: 88687fba32105c20792e7f7364c95470d334dbbb0c0c74f2b81c1eacbe41b0d6 -->
<!-- @pre -->
## Eigene Pack-Flags

`#define NAME` deklariert ein Flag **deines eigenen Packs**; teste es mit `#ifdef` / `#ifndef` überall im Pack — auch aus einer *anderen Datei* heraus:

```wgsl
// light.wgsl — testet SHADOWS, das pack.wgsl definiert
#ifdef SHADOWS
fn packSunShadow() -> f32 { return bloxdShadow(); }
#endif
```

**Flags gelten für das ganze Pack.** Der Präprozessor sammelt jedes `#define` aus jeder Datei ein, *bevor* er ein einziges `#ifdef` auswertet — die Dateireihenfolge ist für Flags also nie relevant. Das Referenzpaket definiert seine sechs Schalter in `pack.wgsl`, und `light.wgsl` — das in der pfadgeordneten Konkatenation des Loaders *vor* `pack.wgsl` einsortiert wird — testet trotzdem problemlos `#ifdef SHADOWS` ([Packstruktur](../getting-started/pack-structure.md)). Ein Schalter darf dort stehen, wo er sich am besten liest; er muss seinen Verwendern nicht vorausgehen.

Ein `#ifdef` auf ein Flag, das dein Pack nie definiert, wertet schlicht **false** aus — genau so schaltet ein Feature-Schalter ein Feature ab (die `#define`-Zeile auskommentieren, und jeder gesicherte Block verschwindet). Die Ausnahme sind reservierte Namen: Das Präfix `bloxd` ist der Engine vorbehalten, deshalb scheitert die Prüfung eines `bloxd`-geschriebenen Namens, der nicht einer der drei offiziellen Makros ist, an der Validierung, und die Meldung listet die offizielle Menge auf.

Die Regeln, in den Worten des Validators:

- **Keine Werte.** *"#define takes only a flag name; values use const."* Ein Flag ist an/aus; die Zahl trägt ein `const`.
- **Engine-Namen sind tabu.** *"Names starting with bloxd, in any case, are reserved for the engine, so packs can't #define them."*
- **Keine Defines innerhalb von Konditionalen.** *"#define can't be inside #ifdef, #ifndef or #else; flags are defined for the whole pack."* Ein Flag kann nicht bedingt sein, und es gibt weder `#undef` noch `#elif`.
- **Nur diese fünf Direktiven existieren.** Jede andere `#`-Zeile: *"A line starting with # must be #define, #ifdef, #ifndef, #else or #endif."* / *"`<name>` isn't supported; packs can use #define, #ifdef, #ifndef, #else and #endif."*
- **Ein `#else` pro Block.** Ein zweites: *"This #ifdef or #ifndef already has an #else."* Ein verwaistes `#else`/`#endif`: *"… has no #ifdef or #ifndef to belong to."*

> Das Referenzpaket macht jede seiner sechs Features zu einem Flag (`SHADOWS`, `SCENE_DEPTH`, `SPARKLES`, `RINGS`, `ICE_GLINTS`, `CLOUDS`), damit Code, Konstanten und Kosten gemeinsam verschwinden, sobald eine einzige Zeile auskommentiert wird ([Pack-Architektur](../guides/architecture.md)).

<!-- @archnew -->
Der Loader liest **jede `.wgsl`-Datei im Zip** (plus `pack.json`) und verkettet sie in **Pfadreihenfolge** zu einem einzigen Modul — es gibt kein `#include` und keine besondere Einstiegsdatei. `pack.wgsl` ist nur die *Konvention* für den Einstieg (das Default-Pack der Engine trägt denselben Namen); der Loader behandelt sie nicht besonders, und in der Zip des Referenzpakets steht sie in der Pfadreihenfolge an sechster Stelle, zwischen `light.wgsl` und `water.wgsl`. Nichts geht kaputt, und zwar aus zwei Gründen: WGSL-Deklarationen auf Modulebene sind reihenfolgeunabhängig, und **Präprozessor-Flags sind pack-global** — jedes `#define` wird aus jeder Datei eingesammelt, bevor irgendein `#ifdef` ausgewertet wird, sodass `light.wgsl` ein `#ifdef SHADOWS` testen kann, das `pack.wgsl` definiert, obwohl es früher einsortiert ist ([Präprozessor](../api/preprocessor.md)). Die einzige Reihenfolge, die zählt, ist die Initialisierung von `var`s auf Modulebene ([Packstruktur](../getting-started/pack-structure.md)).

<!-- @hooks -->
## Welche Hooks das Referenzpaket überschreibt

Ein Pack kann zehn Render-Hooks plus den Cloud-Bake definieren; das Referenzpaket implementiert genau sechs — und jede Abwesenheit ist ebenfalls eine bewusste Entscheidung:

| Hook | Wohnort | Warum
|---|---|---|
| `bloxdTerrainLight` | `pack.wgsl` | der Dispatcher: Eis gegen den Solid-Pfad
| `bloxdModelLight` | `pack.wgsl` | eine Zeile — `return solidLight(surface, light);` — Models teilen den Solid-Grade des Terrains, damit Mobs, Items und Spieler nie aufgeklebt wirken
| `bloxdLiquidSurface` | `pack.wgsl` | Wellen-Normalen, Tiefenfarbe, der Opazitäts-Stack
| `bloxdLiquidLight` | `pack.wgsl` | gespiegelter Himmel, Glitzer, Schaum, Grading, Nebel
| `bloxdSkyLight` | `pack.wgsl` | die Wolkenschicht, hinter `#ifdef CLOUDS`
| `bloxdCloudTexture` | `clouds.wgsl` | der Cloud-Bake samt Helfern

Die fünf, die beim Engine-Default bleiben: alle drei **Vertex-Hooks** (das Pack verlegt Wellen in Normalen, nicht in Geometrie — die strengste Regel durch Nicht-Teilnahme erfüllt), **`bloxdTerrainSurface`** (keine per-Texel-Terrain-Verzerrung) und **`bloxdModelSurface`** (Models behalten die eigene Surface-Behandlung der Engine). Jeder Hook, den du schreibst, ist eine Variante, die du testen musst; ein Hook, den du nicht brauchst, ist ein Hook, den du nicht schreibst.

<!-- @psnew -->
- Mehrere `.wgsl`-Dateien werden zu einem Modul zusammengefügt. Du kannst den Code also auf mehrere Dateien und Unterordner verteilen; Dateinamen sind frei wählbar. Die Dateien werden in **lexikografischer Reihenfolge des Pfads** zusammengefügt (Deklarationen auf Modulebene sind reihenfolgeunabhängig; der einzige reihenfolgeempfindliche Code ist die Initialisierung von `var`s auf Modulebene — nie `#define`/`#ifdef`, denn Präprozessor-Flags werden aus dem ganzen Pack eingesammelt, bevor irgendein Konditional ausgewertet wird, siehe [Präprozessor](../api/preprocessor.md)). Dateien ohne `.wgsl`-Endung (z. B. README-Dateien) werden ignoriert.

<!-- @manifest -->
## Das kleinste Manifest, das lädt

`apiVersion` plus `name` ist alles, was die Validierung verlangt — die optionalen Felder sind in der Praxis optional, nicht nur im Schema. Das Referenz-„Ultra“-Pack liefert ein Manifest mit exakt drei Feldern und 64 Bytes:

```json
{ "apiVersion": 5, "name": "Ultra Preset", "author": "Bloxd" }
```

Kein `description` (die Settings-UI zeigt schlicht nichts Zusätzliches), kein `keepCircleShadows` — in Spielen mit Entity-Sonnenschatten lässt der Einsatz von `bloxdShadow()` die Engine die kreisförmigen Blob-Schatten unter Spielern und Mobs entfallen, was genau der Look ist, den dieses Pack anstrebt ([Schatten](../guides/shadows.md)). Jedes Feld, das du weglässt, ist ein Verhalten, dessen Default du akzeptierst; das minimale Manifest ist ein Statement, keine Abkürzung.

<!-- @stack -->
**Der volle Opazitäts-Stack, in der Reihenfolge des Referenzpakets.** Das Listing oben zeigt den Tiefenkern; das ausgelieferte `bloxdLiquidSurface` setzt fünf Terme zusammen, einen pro Feature, an einem Ort: der Tiefenkörper (`SHALLOW_ALPHA`→`DEEP_ALPHA` nach Dicke) → die gleichmäßige Grazing-Mischung → mit `SPARKLES` **addieren** die fixen Texel Opazität (`+ glint.x · TEXEL_GLINT · TEXEL_GLINT_ALPHA` — glitzernde Texel lesen sich als Licht *auf* der Oberfläche, nicht als Dekor darunter, W8) → mit `BLOXD_SCENE_DEPTH` **maximiert** der Uferschaum (`max(alpha, foam · FOAM_OPACITY)` — Schaum ist nie durchsichtig, W11) → erst danach der Strict-Boden und die Klammer. Addieren, dann maximieren, nie verschachtelte Mixes: Jedes Feature trägt exakt einen Term bei und lässt sich abschalten, ohne die anderen zu berühren.

<!-- @rownew -->
| `TEXEL_GLINT_SHARE` / `TEXEL_GLINT_FOCUS` / `TEXEL_GLINT_ALPHA` | 0.3 / 450 / 0.6 | 0.15–0.5 / 300–700 / 0.3–0.8 | spärlich glintende Texel / ihre Breite / die Opazität, die sie addieren |