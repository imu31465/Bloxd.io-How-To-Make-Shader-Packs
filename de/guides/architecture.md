# Pack-Architektur

> Ziel-API: 5 · Typ: technische Referenz

Wie ein *großes* Shader-Pack zusammenhält: Feature-Schalter, Quell-Aufteilung, geteilte Funktionen, die Übergabe von Surface → Light und was jede dieser Entscheidungen kostet. Geschrieben aus der Struktur des Referenz-Packs „Ultra“ (`preset_ultra`) — ein voll ausgestattetes Pack mit echten Schatten, glintendem Wasser und Eis, Uferschaum und 3D-Wolken —, aber die Muster gelten für jedes Pack jenseits einiger Bildschirme Code.

## Ein Pack, eine Datei, viele Quellen

Der Loader liest **jede `.wgsl`-Datei im Zip** (plus `pack.json`) und verkettet sie in **Pfadreihenfolge** zu einem einzigen Modul — es gibt kein `#include` und keine besondere Einstiegsdatei. `pack.wgsl` ist nur die *Konvention* für den Einstieg (das Default-Pack der Engine trägt denselben Namen); der Loader behandelt sie nicht besonders, und in der Zip des Referenzpakets steht sie in der Pfadreihenfolge an sechster Stelle, zwischen `light.wgsl` und `water.wgsl`. Nichts geht kaputt, und zwar aus zwei Gründen: WGSL-Deklarationen auf Modulebene sind reihenfolgeunabhängig, und **Präprozessor-Flags sind pack-global** — jedes `#define` wird aus jeder Datei eingesammelt, bevor irgendein `#ifdef` ausgewertet wird, sodass `light.wgsl` ein `#ifdef SHADOWS` testen kann, das `pack.wgsl` definiert, obwohl es früher einsortiert ist ([Präprozessor](../api/preprocessor.md)). Die einzige Reihenfolge, die zählt, ist die Initialisierung von `var`s auf Modulebene ([Packstruktur](../getting-started/pack-structure.md)).

```
pack.wgsl        Feature-Schalter (#define), Tuning-Konstanten, die Hooks
common.wgsl      Hashes, softClip, Sonnen-/Golden-Hour-Helfer — nur Mathematik
waves.wgsl       die Wasseroberfläche: Wellenzüge, Schichten, Normalen, Ringe
water.wgsl       Wasser-Shading: Himmelsspiegel, Glints, Schaum, Tiefe
foam.wgsl        Uferschaum (Geometrie hinter dem Wasser)
ice.wgsl         das Eis-Material: Flächenlicht, Glints, Weißung
light.wgsl       die Beleuchtungs-Pipeline: Schatten, Blocklicht, Grade
clouds.wgsl      der Wolken-Bake + der Himmels-Marsch
```

**Verantwortungsaufteilung.** Mathematik lebt in `common`; ein *Material* pro Datei; die Beleuchtungs-Pipeline — die jedes Material aufruft — in `light`; die geometrieunabhängige Atmosphäre in `clouds`; und die Hooks, der einzige Code, zu dem die Engine eine Meinung hat, in `pack`. Wird eine Funktion von zwei Materialien benutzt, wandert sie eine Ebene tiefer. Der Lohn ist Diffbarkeit und Wiederverwendung: Die Glints des Eises und die Glints des Wassers teilen sich `hashCell` und `hourCycle`, ohne dass ein Material vom Dasein des anderen weiß.

Halte deinen Build-Schritt trivial und sichtbar (ein `cat` in einem Skript oder die Export-Funktion deines Editors); ein Pack, das sich nicht mit einem einzigen Befehl aus seiner Quelle wiederzusammensetzen lässt, driftet binnen einer Woche von seiner Quelle ab.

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

## Feature-Schalter: `#define` deine eigenen

Das Pack der Referenz beginnt mit sechs Schaltern:

```wgsl
// Switches: put // before one to turn it off, or remove it to turn it on.
#define SHADOWS        // Real shadows, not shade under cover
#define SCENE_DEPTH    // Water deepens over its floor, with shore foam
#define SPARKLES       // Glitter in water's glint, and texels that catch light
#define RINGS          // Rings spreading on water
#define ICE_GLINTS     // Ice texels glint now and then
#define CLOUDS         // Clouds as blocks in the sky
```

Alles Nachgelagerte guardt auf ihnen: `#ifdef RINGS` um die Ring-Funktion *und* die Ring-Konstanten *und* den Ring-Term in der Normale. Der Punkt ist **Entfernung auf Feature-Ebene**: Eine Zeile auskommentieren, und das ganze Feature — Code, Konstanten und Kosten — verschwindet aus jeder Variante des kompilierten Packs.

Lies das Kleingedruckte, bevor du das übernimmst:

- Das sind **Autoren-Schalter**, keine Laufzeit-Optionen. Jede Kombination kompiliert zu einem anderen Pack; das ausgelieferte Pack hat sie alle fixiert. Die eigenen Makros der Engine (`BLOXD_STRICT` / `BLOXD_ALPHA` / `BLOXD_SCENE_DEPTH`) sind das Laufzeit-Variantensystem — deine Schalter schachteln sich *darin* ([Präprozessor](../api/preprocessor.md)).
- Ein Schalter, der nur einen *additiven Term* entfernt, ist vor allem kosmetische Disziplin — toten Code streift der Compiler ohnehin ab. Die Schalter, die zählen, entfernen **Schleifen und Textur-Lesungen** (die Noise-Schleife der Ringe, die Schatten-API) oder ganze Hooks (CLOUDS entfernt `bloxdSkyLight` komplett und stellt den Standard-Himmel wieder her).
- Konstanten hinter einem Schalter müssen ebenso geguardet werden (`#ifdef RINGS const RING_STRENGTH ... #endif`) — der Validator weist die Referenzen ab, die im Moment, in dem du den Schalter abstellst, undefiniert sind. Test-kompiliere dein Pack gelegentlich mit allen Schaltern aus; ein Pack, das nur mit allem an kompiliert, hat keine Schalter, nur Dekoration.

## Die Übergabe von Surface → Light

Die Pipeline ruft deinen **Surface-Hook mitten im Shader und deinen Light-Hook am Ende auf, im selben Fragment** ([Hook-Aufruf-Interna](../internals/hook-invocation.md)). Das macht ein `var<private>` auf Modul-Ebene zum natürlichen Kanal für „was der Surface-Hook herausgefunden hat, braucht der Light-Hook“:

```wgsl
#define SPARKLES   // (the pack's own feature switch, defined in pack.wgsl)

// What the surface hook leaves the light hook.
struct PackWaterLayers {
    waves: vec3f,
    rough: f32,
    drift: vec3f,
    chop: vec3f,
}
struct PackWaterSurface {
    layers: PackWaterLayers,
    rippled: vec3f,   // the normal, tilted by the layers
    thickness: f32,   // of the water the eye looks through
    foam: f32,        // with BLOXD_SCENE_DEPTH, else 0
#ifdef SPARKLES
    glint: vec2f,     // texelGlint()
#else
    sheen: f32,       // sheenTowards()
#endif
}
var<private> packWater: PackWaterSurface;
```

Die Regeln, die das sicher halten:

- **Null-Initialisierung ist garantiert.** Ein `var<private>` startet genullt; eine Variante, deren Surface-Hook fehlt oder früh zurückkehrt, liest saubere Nullen, nie Müll.
- **Schreibe vor jedem frühen Return.** Zwei Gründe: Dein eigener Light-Hook soll nicht die Werte des letzten Fragments lesen, und — schärfer — **Ableitungen lesen Nachbar-Pixel**: Kehren Helper-Invocations vor der Zeile zurück, die die `bloxdOpaqueBehind()`-basierten Werte berechnet, ist das geteilte `dpdx`/`dpdy` der Quad Gift ([Rezepte für Wasser W11](../recipes/water.md) erzählt die ganze Geschichte).
- **Bedingte Felder spiegeln das Muster der Engine.** `#ifdef` innerhalb deiner eigenen Structs ist exakt die Art und Weise, wie `BloxdSurface.alpha` existiert; es hält die Feature-aus-Varianten kompilierbar.
- **Es ist Zustand pro Fragment, kein Gedächtnis.** Nichts überlebt zwischen Fragmenten, Draws oder Frames. Brauchst du pro-Fragment-Daten auch im *Vertex*-Hook — das ist ein anderer Aufruf; rechne neu.

Dieselbe Mechanik reicht Daten weiter, die die API nicht hergibt: `bloxdOpaqueBehind()` ist aus beiden Hooks aufrufbar, aber die *rekonstruierte Normal der Fläche dahinter* (ein Ableitungs-Trick) wird einmal berechnet — im Surface-Hook — und übergeben.

## Eine Beleuchtungs-Pipeline, viele Materialien

Die Light-Hooks der Referenz sind drei dünne Adapter über einer Pipeline:

```wgsl
// The pipeline's shared analysis (Lighting recipes L4): day, sunlit,
// block light and the composed world light, computed once per fragment.
struct PackLighting {
    day: f32,
    sunlit: f32,
    block: vec3f,
    world: vec3f,
}
fn pack_lighting(light: BloxdLightIn) -> PackLighting {
    let day = smoothstep(0.35, 0.85,
        dot(light.skyLightColour, vec3f(0.2126, 0.7152, 0.0722)));
    return PackLighting(day, 1.0, vec3f(0.0), vec3f(1.0));
}

// The hooks are thin adapters over it.
fn bloxdTerrainLight(surface: BloxdSurface, light: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(surface, light);
    let lit = pack_lighting(light);          // once per fragment
    var colour: vec3f;
    if (light.textureId == bloxdTextureIdIce) {
        colour = surface.colour * lit.world; // (material branch: ice)
    } else {
        colour = surface.colour * lit.world; // (the solid path)
    }
    out.colour = bloxdApplyFog(colour, light);
    return out;
}

fn bloxdModelLight(surface: BloxdSurface, light: BloxdLightIn) -> BloxdLight {
    // Models: the same solid path.
    var out = bloxdDefaultLight(surface, light);
    let lit = pack_lighting(light);
    out.colour = bloxdApplyFog(surface.colour * lit.world, light);
    return out;
}
```

Die Verzweigungsstelle des Materials ist `textureId` (nur Terrain — Modell-Flächen tragen 0) oder `flags` (`surface.flags.emissive` leitet Lava und leuchtende Blöcke komplett aus dem Wasser-Pfad heraus). Alles Materialunabhängige — Tag/Nacht, Schatten, Blocklicht, der Grade, Fog — lebt in der Pipeline; alles Materialspezifische lebt hinter einer Funktion mit derselben Gestalt: `(surface, light, lit) -> vec3f`.

**Das Memo ist der Punkt.** `pack_lighting(light)` gibt ein Struct zurück (`day`, `sunlit`, `block`, `world`), das Eis, Wasser und Terrain gemeinsam konsumieren; `bloxdShadow()` wird exakt einmal pro Fragment gelesen, innerhalb davon. Ohne das Struct leitet ein Pack Tag/Nacht dreimal pro Fragment neu her und liest die Shadow-Map dreimal.

## Konstanten als Tuning-Tabelle

Ein Drittel des `pack.wgsl` der Referenz sind Konstanten, jede mit einem Zeilenkommentar, der nennt, was sie tut, und (wo es nicht offensichtlich ist) ihren groben Bereich:

```wgsl
const WHITECAP_STRENGTH = 0.08;         // On tall, rough crests.
const CREST_GLOW_STRENGTH = 0.5;        // Sunlight through wave tops.
const DRIFT_FOAM_STRENGTH = 0.32;
const FOAM_WIDTH = 0.7;                 // Blocks out from the shore,
const FOAM_SOLID = 0.45;                // solid this share, then fading.
```

Behandle sie als **die Kalibrierung dieses Packs**, nicht als Standardwerte: Sie wurden gegen die Himmelsfarben, Wellenhöhen und den Grade eben dieses Packs abgestimmt. Wenn du eine Technik übernimmst, übernimm ihre *Struktur* und stimme die Zahlen gegen deinen eigenen Himmel und deinen eigenen Grade neu ab — die Rezepte für [Wasser](../recipes/water.md), [Eis](../recipes/ice.md) und [Wolken](../recipes/clouds.md) listen genau deshalb jede Konstante mit ihrem Arbeitsbereich. Zwei Disziplinen halten eine Konstantentabelle ehrlich:

- **Eine Konstante, eine Bedeutung.** Skaliert `WIND_STRENGTH` Ringe, Treibschaum *und* den Dunst des Himmels, bedeutet das Tunen des Windes das Neu-Tunen des Himmels — halte orthogonale Regler orthogonal oder dokumentiere die Kopplung.
- **Abgeleitete Konstanten leiten sichtbar ab.** `SHADE_COLOUR = vec3f(...) / (SUN_TINT * 1.25)` sagt seine Beziehung zum Tint der Sonne aus; eine Magic Number dort bricht still, sobald du die Sonne neu stimmst.

## strict / allow in einem großen Pack

Die Varianten-Matrix ([Präprozessor](../api/preprocessor.md)) bedeutet, dass ein Pack auf acht Arten kompiliert. In der Praxis, in einem Pack dieser Gestalt:

- **Vertex-Hooks**: gar keine (die Referenz verlagert ihre Wellen in Normalen, nicht in Geometrie) — die strengste Regel durch Nicht-Mitspielen erfüllt.
- **`BLOXD_ALPHA`**: nur der Liquid-Surface-Hook schreibt Alpha; er guardt die Strict-Untergrenze: `#ifdef BLOXD_STRICT alpha = max(alpha, surface.alpha)` — strict-Spiele bekommen Wasser nie durchsichtiger, als das der Engine selbst ist.
- **`BLOXD_SCENE_DEPTH`**: jeder `bloxdOpaqueBehind()`-Aufruf und der Schaum, der davon abhängt, sitzt hinter `#ifdef BLOXD_SCENE_DEPTH` mit einem `#else`-Pfad (angenommene Tiefe, kein Schaum) — sodass die Terrain-seitigen Varianten mit derselben Quelle kompilieren.
- **Feature-Schalter komponieren mit Varianten-Makros.** `#ifdef SPARKLES` innerhalb von `#ifdef BLOXD_ALPHA` ist in Ordnung; was du nicht tun kannst, ist ein Varianten-Makro zu testen, um *Verhalten zu entscheiden* — jenseits der dokumentierten Fakten zur Feld-Sichtbarkeit. Die Makros sagen, welche Felder existieren, nicht, in welchem Spiel du bist.

## Was jedes Feature kostet

Keine Messungen hier — Kosten*form*, um zu leiten, wo du zuerst zugreifst, wenn die FPS fallen (zur Methode siehe [Performance](performance.md)):

| Feature | Kosten pro Fragment | Anmerkungen |
|---|---|---|
| Die Beleuchtungs-Pipeline (L-Abschnitte) | ~2 Luma-Dots, eine `pow`-Kette, eine Shadow-Lesung | läuft auf *jedem* Fragment — die Grundkosten |
| Wasser-Schichten | 4–6 Noise-Steigungen (16–24 Hashes), 6 Sinus | keine Textur-Lesungen; die Extras nach Distanz gaten |
| Texel-Glints / Funkeln | 1 PCG3D + 1–2 Value-Noise, nur Eis / Wasser-Kämme | der zweite Hash nur auf beleuchteten Texeln |
| Uferschaum | Geometrie-Mathe + 2 PCG3D | nur wo `behind.hit` unter Wasser-Kämmen |
| Ringe | 3 Noise-Steigungen in einer Schleife | das am leichtesten kürzbare Wasser-Feature |
| Der Wolken-Marsch | 2–4 Lesungen der vorzeichenbehafteten Distanz pro *Himmel*-Pixel | das Skip-Ahead macht den Löwenanteil |
| Der Wolken-Bake | einmal, außerhalb des Frame-Pfads | gib freigiebig aus |

Zwei strukturelle Gewinne, größer als jede Mikro-Optimierung: der `fogAlpha`-Early-Out (das gesamte Liquid-Shading überspringen, wenn der Fog gewonnen hat — kostenloses Horizontwasser) und `bloxdSetCloudCover` nur aus dem Sky-Hook (er ist anderswo ein No-Op, also verschwende nicht die Zeit anderer Hooks damit, ihn zu berechnen).

## Checkliste für ein wachsendes Pack

1. Von den Hooks nach außen beginnen: erst die Defaults, ein Effekt, messen.
2. `pack_lighting()` einführen, sobald ein zweites Material Tag/Nacht will.
3. Einen Feature-Schalter pro Feature hinzufügen, mit seinen Konstanten, und mit ausgeschaltetem Schalter test-kompilieren.
4. Jede doppelt benutzte Funktion in die geteilte Ebene verschieben; Konstanten nach dem benennen, was sie tunen.
5. Die Ein-Datei-Montage mit einem Befehl erreichbar halten; vor dem Vertrieb verifizieren, dass die ausgelieferte Datei in allen 8 Varianten kompiliert ([Testen](testing.md)).

## Verwandte Seiten

- [Shader-Hooks](../api/hooks.md) · [Präprozessor](../api/preprocessor.md) · [Hook-Aufruf-Interna](../internals/hook-invocation.md)
- [Rezepte für Wasser](../recipes/water.md) — die Übergabe und die Ableitungs-Regeln im Kontext
- [Performance](performance.md) · [Testen](testing.md)
