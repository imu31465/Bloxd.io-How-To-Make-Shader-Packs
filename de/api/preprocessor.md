# Präprozessor

> Ziel-API: 5 · Status: Analyzed (aus dem Live-Validator restauriert)

Die bedingte Kompilierung unterstützt nur `#define NAME` (ohne Wert) / `#ifdef` / `#ifndef` / `#else` / `#endif`. Die `#` steht am Zeilenanfang (auch innerhalb von Funktionen ist das zulässig). Das Abgleichen der Flag-Namen ist case-insensitive; ein falscher `#ifdef`-Name lässt die Fehlermeldung die offizielle Menge auflisten.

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

## Definierte Makros (3)

| Makro | Definiert in | Typische Verwendung |
|---|---|---|
| `BLOXD_STRICT` | Strict-Spiel-Varianten (strict.terrain / strict.liquid / strict.model) | `#ifndef BLOXD_STRICT` um ganze Vertex-Hooks und `discard` |
| `BLOXD_ALPHA` | Varianten, in denen `BloxdSurface.alpha` existiert — alle Liquid + nicht-strict Terrain/Model | Alpha-berührenden Code einpacken |
| `BLOXD_SCENE_DEPTH` | alle Liquid-Varianten | `bloxdOpaqueBehind()`-Aufrufe einpacken |

## Makro-×-Varianten-Matrix

| Variante | `BLOXD_STRICT` | `BLOXD_ALPHA` | `BLOXD_SCENE_DEPTH` |
|---|---|---|---|
| `allow.terrain` | – | ✓ | – |
| `allow.liquid` | – | ✓ | ✓ |
| `allow.model` | – | ✓ | – |
| `allow.sky` | – | ✓ | – |
| `strict.terrain` | ✓ | – | – |
| `strict.liquid` | ✓ | ✓ | ✓ |
| `strict.model` | ✓ | – | – |
| `strict.sky` | ✓ | – | – |

Die Unterschiede Terrain / Liquid / Model / Sky sind **separate Programme, keine Makros** — ein `#ifdef BLOXD_TERRAIN` existiert nicht.

## Entfernte Makros

- **`BLOXD_LIGHTING`** — in v5 entfernt. Der Beleuchtungszustand ist eine Laufzeitfrage für [`bloxdLit()`](lighting.md#bloxdlit--das-gate), kein Compile-Zweig. Die Verwendung scheitert an der Validierung mit:

> *"BLOXD_LIGHTING was removed in apiVersion 5; test bloxdLit() in code instead."*

v4-Migrationsmuster:

```wgsl
// v4 (fails validation on v5)
#ifdef BLOXD_LIGHTING
fn bloxdTerrainLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight { ... }
#endif

// v5 (migrated)
fn bloxdTerrainLight(surface: BloxdSurface, light: BloxdLightIn) -> BloxdLight {
    if (!bloxdLit()) { return bloxdDefaultLight(surface, light); }
    // ... lighting-enabled processing
}
```

## Beispiel

```wgsl
fn bloxdTerrainSurface(s: BloxdSurfaceIn) -> BloxdSurface {
    var out = bloxdDefaultSurface(s);
    out.colour = out.colour * vec3f(1.0, 0.9, 0.8);
    #ifdef BLOXD_ALPHA                          // terrain has alpha only in allow
    out.alpha = s.alpha;
    #endif
    return out;
}

#ifndef BLOXD_STRICT                            // vertex hooks always need this guard
fn bloxdTerrainVertex(v: BloxdVertexIn) -> BloxdVertex {
    var out = bloxdDefaultVertex(v);
    out.position.y += sin(bloxdSeconds()) * 0.05;
    return out;
}
#endif
```

## Makros formen die Strukturen

- `BloxdSurface.alpha` existiert nur innerhalb von `#ifdef BLOXD_ALPHA`
- `bloxdOpaqueBehind()` ist nur innerhalb von `#ifdef BLOXD_SCENE_DEPTH` aufrufbar

Siehe [Strukturen](structures.md#bedingte-felder--makros).

## Verwandte Seiten

- [Erste Schritte: Varianten](../getting-started/variants.md) · [Engine-Interna: Shader-Validierung](../internals/shader-validation.md)
