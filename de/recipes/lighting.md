# Beleuchtung

> Ziel-API: 5 · Status: Verified (auf die aktuelle API portiert — Prüfung auf dem Gerät empfohlen)

## Kontrast-S-Kurve

```wgsl
fn pack_scurve(c: vec3f, strength: f32) -> vec3f {
    let c01 = clamp(c, vec3f(0.0), vec3f(1.0));
    return mix(c01, c01 * c01 * (vec3f(3.0) - 2.0 * c01), strength);
}
```

## Distanz-Dunst (eigener Fog)

```wgsl
fn bloxdTerrainLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(s, l);
    let dist = distance(bloxdEyePosition(), l.position);
    // add 0..0.35 of custom fog from 64 to 192 blocks
    let haze = clamp((dist - 64.0) / 128.0, 0.0, 1.0) * 0.35;
    out.colour = mix(out.colour, l.fogColour, haze);
    return out;
}
```

## Nacht (skyLight-Blauverschiebung + Lampenschutz)

```wgsl
fn bloxdTerrainLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(s, l);
    if (bloxdLit()) {
        let sky = clamp(l.skyLight, 0.0, 1.0);
        out.colour = mix(out.colour, out.colour * vec3f(0.55, 0.68, 1.0), sky * 0.55);
        let blockAmt = max(l.blockLight.r, max(l.blockLight.g, l.blockLight.b));
        out.colour += vec3f(1.0, 0.72, 0.38) * blockAmt * 0.30;
}
    return out;
}
```

## Dunkle Höhlen

```wgsl
fn bloxdTerrainLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(s, l);
    if (bloxdLit()) {
        let sky = clamp(l.skyLight, 0.0, 1.0);
        let underground = 1.0 - sky;
        out.colour *= mix(1.0, 0.35, underground * underground);
}
    return out;
}
```

> `skyLight` kommt post-Lift an (Abschnitt 10): flache Verdeckung (unterm Baum: roh 0,87 → geliftet 0,97) dunkelt mit dieser Methode kaum. Für Höhlen (roh 0) tauglich. Um „Baumschatten" zu schärfen, Lift-Inversion + Schwellenwert aus R9.12 verwenden.

## Blaues Nacht-Ambiente

> In dieser API ist `bloxdSunDirection()` null, wenn der Himmel keine Sonne hat. Folgendes ist kein gerichtetes Mondlicht, nur schwaches blaues Ambiente bei dunklem Himmel. Die Mondrichtung selbst ist via `-bloxdSunDirection()` verfügbar (nur Welten mit Tag/Nacht-Zyklus — [Sonne und Mond](../internals/sun-and-moon.md)).

```wgsl
fn bloxdTerrainLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(s, l);
    if (bloxdLit()) {
        let sunPresent = smoothstep(0.0, 0.5, length(bloxdSunDirection()));
        let night = 1.0 - sunPresent;
        let sky = clamp(l.skyLight, 0.0, 1.0);
        let upward = clamp(l.normal.y, 0.0, 1.0);
        out.colour += vec3f(0.025, 0.04, 0.075) * night * sky * upward;
}
    return out;
}
```

## Abendrot-Wärme (Farbton nach Sonnenhöhe)

```wgsl
fn bloxdTerrainLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(s, l);
    let sunLen = length(bloxdSunDirection());
    if (sunLen > 0.5) {
        let sunDir = bloxdSunDirection() / sunLen;
        let lowness = clamp(1.0 - sunDir.y, 0.0, 1.0);   // 1 at horizon / 0 overhead
        let sunset = lowness * lowness;
        out.colour = mix(out.colour, out.colour * vec3f(1.12, 0.88, 0.72), sunset * 0.55);
    }
    return out;
}
```

## Engine-Ausgabe ersetzen

```wgsl
fn bloxdTerrainLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight {
    if (bloxdLit()) {
        // NOTE: direct BloxdLight(...) construction is prohibited; rewrite colour from default
        var out = bloxdDefaultLight(s, l);
        let sky = clamp(l.skyLight, 0.0, 1.0);
        let block = max(l.blockLight.r, max(l.blockLight.g, l.blockLight.b));
        let level = clamp(sky * 0.7 + block, 0.0, 1.0);
        // discard engineColour (the engine lighting result) and use "base color × self-computed brightness"
        var col = clamp(s.colour, vec3f(0.0), vec3f(1.0)) * level;
        col = mix(l.fogColour, col, (1.0 - l.fogAlpha));   // discarded engineColour, so fog redo is required
        out.colour = col + s.emission * (1.0 - l.fogAlpha);   // add emission yourself too (required)
        return out;
} else {
        return bloxdDefaultLight(s, l);
}
}
```

## Die integrierte Beleuchtungsarchitektur

Die Rezepte oben sind einzelne Effekte. Der Light-Hook eines Realismus-Packs ist eine **Pipeline** — Spiel-Licht hinein, eine gegradete Farbe heraus — und in der Reihenfolge ihrer Stufen verbirgt sich der Großteil der Qualität. Dieser Abschnitt dokumentiert die Pipeline des Referenz-Packs Stufe für Stufe; jede Stufe ist ein kleines, ersetzbares Stück, und die Zahlen sind die Kalibrierung dieses Packs (neu abstimmen, nicht erben).

Die Pipeline, in der Reihenfolge, in der der Code läuft:

1. **`lighting()`** — das Licht des Spiels neu gewichten: Tag/Nacht, Schatten, Blocklicht, Höhlen-/Mond-Tints → eine `world`-Lichtfarbe
2. **`faceShade()`** — das Flächen-Shading des Spiels neu aufbauen (Fill, Kontrast, Outdoor-Tints)
3. **`litColour()`** — Albedo × Flächen-Shading × Weltlicht, Overlays und Enchants eingemischt
4. **`grade()`** — Mittenton-Anhebung, Sättigung/Vibrance, helle Sättigung, dunkler Ton, Soft Clip
5. **`spillAndFog()`** — Farbauslauf des Blocklichts bei Tag, dann der Fog des Spiels, zuletzt

### L1. Tag und Nacht ohne Sonne

`bloxdSunDirection()` ist null in Welten, deren Himmel keine Sonne hat — ein Test der Sonnenhöhe würde diese für immer „Mitternacht“ nennen. Die *Farbe* des Himmels weiß es besser: `luma(skyLightColour)` ist tags hell, nachts dunkel, in jeder Welt:

```wgsl
fn pack_luma709(c: vec3f) -> f32 { return dot(c, vec3f(0.2126, 0.7152, 0.0722)); }

// 1 by day or with lighting off, 0 at night — from the sky's colour.
fn pack_daylight(light: BloxdLightIn) -> f32 {
    return smoothstep(0.35, 0.85, pack_luma709(light.skyLightColour));
}

fn bloxdTerrainLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(s, l);
    if (bloxdLit()) {
        out.colour *= mix(vec3f(0.72, 0.78, 1.0), vec3f(1.0), pack_daylight(l));
    }
    return out;
}
```

Für Effekte, die die *Höhe der Sonne* wollen (Golden-Hour-Färbung), teste die Richtung — aber halte die beiden Begriffe getrennt: Welten ohne Sonne haben trotzdem Tag und Nacht ([Sonne und Mond](../internals/sun-and-moon.md)). Die vollständige Entscheidungsregel — welche Effekte welches Signal nehmen, und warum Spiegelwelt-Effekte dieses hier bewusst ignorieren — steht in [Wasser-Rezepte W6](water.md).

### L2. Echte Schatten, die das Flächen-Shading des Spiels behalten

`bloxdShadow()` ist 0–1 Sonne-/Mond-Erreichbarkeit, aber es **verblasst zusätzlich, wenn sich die Fläche vom Licht weg dreht** — multipliziere deine Farbe direkt damit, und du dunkelst Flächen doppelt ab, die schon dunkel waren. Die Referenz dividiert diese Flächen-Dreh-Komponente wieder heraus, behält nur den geometrischen Schatten und blendet danach, wie sicher das Flächensignal ist:

```wgsl
// How much of the sun or moon reaches the fragment past what's in its way,
// with bloxdShadow's face-turn fade divided back out.
fn pack_sunReaching(light: BloxdLightIn) -> f32 {
    let toLight = -bloxdShadowDirection();
    let towards = dot(normalize(light.normal), toLight);
    let risen = smoothstep(0.0, 0.1, toLight.y);
    let facing = risen * smoothstep(0.0, 0.5, towards);
    let unshadowed = saturate(bloxdShadow() / max(facing, 1e-3));
    return mix(1.0, unshadowed, smoothstep(0.0, 0.25, facing));
}

const packShadowStrength = 0.5;   // 0 none, 1 full
const packShadeColour = vec3f(0.56, 0.62, 0.78) / (vec3f(1.0, 0.88, 0.68) * 1.25);

fn bloxdTerrainLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(s, l);
    if (bloxdLit()) {
        let shade = (1.0 - pack_sunReaching(l)) * packShadowStrength;
        out.colour *= mix(vec3f(1.0), packShadeColour, shade);
    }
    return out;
}
```

Das `mix(1.0, unshadowed, smoothstep(0.0, 0.25, facing))` ist die Ehrlichkeitsklausel: Wo die Fläche dem Licht kaum zugewandt ist (oder das Licht am Horizont steht), ist die Division Rauschen, also gilt das Fragment als beleuchtet. `packShadeColour` ist absichtlich bläulich und vorab durch den Tint der Sonne dividiert, damit die Schatten*farbe* konstant bleibt, während die Sonne wärmer wird.

**Ohne `bloxdShadow()`** (ältere Builds, oder ein Code-Pfad für alle): der Himmel-Voxel-Fallback — dekodiere das geliftete `skyLight` zurück auf seine Stufe 0–15 und schattiere unter allem, was über Kopf ist:

```wgsl
// The sky light level, 0-15, from the lifted value the hooks receive:
// the game's lift is y = 1 - (1 - x/(3 - 2x))^3; this runs it backwards.
fn pack_skyLevel(skyLight: f32) -> f32 {
    let curved = max(1.0 - clamp(skyLight, 0.0, 1.0), 0.0);
    let base = 1.0 - pow(curved, 1.0 / 3.0);
    return 45.0 * base / max(1.0 + 2.0 * base, 0.0001);
}

const packFakeShadowStrength = 0.4;

// Shade under anything overhead: full from sky light level 14 down, none at 15.
fn pack_shadeUnderCover(light: BloxdLightIn) -> f32 {
    let sky = light.skyLight;
    if (sky >= 1.0) {
        return 0.0;
    }
    var covered = 1.0;
    if (sky > 0.99) {   // sky light 0.99 is level 13.7
        covered = 1.0 - smoothstep(14.0, 15.0, pack_skyLevel(sky));
    }
    return covered * smoothstep(0.0, 0.35, sky) * packFakeShadowStrength;
}
```

Vollständige Behandlung der Lift-Kurve und der Schwellenwert-Schnitt-Variante: [R9.12](realism.md) und [Schatten](../guides/shadows.md).

### L3. Warme Fackeln, kühle Beacons, weiter getragen

`blockLight` kommt als RGB an (das farbige Licht der Engine — Fackeln warm, Beacons cyan). Die Behandlung der Referenz, über R9.1s Tint hinaus: Erkenne **warmes** (Rot über Blau) und **kühles** (Blau über beiden) Licht, tinte warmes Licht um einen `warmth`-Faktor Richtung Fackelfarbe, mache kühles Licht *weißer und heller*, damit cyanfarbene Beacons nicht schwach aussehen, und strecke die **Reichweite** jedes Lichts — `1 − (1 − strength)^reach` hellt den Abfall im Mittelfeld wieder auf, ohne an der Quelle über 1 hinauszustoßen:

```wgsl
fn pack_peak(c: vec3f) -> f32 { return max(c.r, max(c.g, c.b)); }

const packBlockLightReach = 1.2;             // above 1, light carries further
const packTorchTint = vec3f(1.23, 1.03, 0.76);
const packCoolWhiten = 0.4;                  // blue light turns this far white
const packCoolGain = 1.1;                    // and this much brighter
const packHeldWarmth = 0.6;                  // share of the tint held light takes

fn pack_tintedBlockLight(raw: vec3f, warmth: f32) -> vec3f {
    let strength = min(pack_peak(raw), 1.0);
    if (strength <= 0.0) {
        return vec3f(0.0);
    }
    let invStrength = 1.0 / strength;
    let blue = saturate((raw.b - max(raw.r, raw.g)) * invStrength * 3.0);
    let warm = saturate((raw.r - raw.b) * invStrength * 4.0) * warmth;
    let reached = (1.0 - pow(1.0 - strength, packBlockLightReach)) * invStrength;
    let gain = 1.0 + blue * (packCoolGain - 1.0);
    let whitened = mix(raw, vec3f(strength), blue * packCoolWhiten) * gain;
    return whitened * mix(vec3f(1.0), packTorchTint, warm) * reached;
}

fn bloxdTerrainLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(s, l);
    if (bloxdLit()) {
        // The brighter of block and held light, per channel.
        let block = max(pack_tintedBlockLight(l.blockLight, 1.0),
            pack_tintedBlockLight(l.heldLight, packHeldWarmth));
        out.colour += block * 0.5;
    }
    return out;
}
```

Weißes Licht (gleiche Kanäle) passiert unangetastet; die Kanal-Differenz-Detektoren sind es, die *gesättigte* Farben vor dem doppelten Tinten bewahren. `warmth` niedriger für gehaltenes Licht, weil eine getragene Fackel, die ihre Trägerin warm-rot beleuchtet, als Sonnenbrand liest.

### L4. Das ganze Licht in einem Struct

Die Engine komponiert Licht mit `max` (nie Summe — siehe [Beleuchtungs-Interna](../internals/lighting-internals.md)), also muss ein Pack, das will, dass Blocklicht auffüllt, was das Himmelslicht dunkel lässt, seine eigene Komposition bauen. Die der Referenz: Himmelslicht, von Schatten getintet; nachts Tint und Gain des Mondes; in Höhlen Ambiente getintet und angehoben; und die Dunkelheit, die *weder* Himmel noch Blocklicht füllen, ist das, was das finale Licht zurücksubtrahiert:

```wgsl
fn pack_luma709(c: vec3f) -> f32 { return dot(c, vec3f(0.2126, 0.7152, 0.0722)); }
fn pack_peak(c: vec3f) -> f32 { return max(c.r, max(c.g, c.b)); }
// (plus pack_sunReaching / pack_shadeUnderCover from L2, pack_tintedBlockLight
//  from L3)

const packMoonTint = vec3f(0.86, 0.96, 1.28);
const packMoonGain = 1.15;
const packCaveTint = vec3f(0.98, 0.99, 1.05);
const packCaveLift = 1.23;
const packShadowStrength = 0.5;
const packShadeColour = vec3f(0.56, 0.62, 0.78) / (vec3f(1.0, 0.88, 0.68) * 1.25);

// Everything the hooks re-derive from the game's light, once.
struct PackLighting {
    day: f32,     // pack_daylight()
    sunlit: f32,  // pack_sunReaching(), 1 without shadows
    block: vec3f, // block + held light, tinted
    world: vec3f, // all light reaching the fragment, before face shading
}

fn pack_lighting(light: BloxdLightIn) -> PackLighting {
    let day = smoothstep(0.35, 0.85, pack_luma709(light.skyLightColour));
    let sunlit = 1.0;   // pack_sunReaching(light) with real shadows
    let shade = 0.0;    // (1.0 - sunlit) * packShadowStrength
    let block = vec3f(0.0);   // L3's tinted block light
    let shadowed = mix(vec3f(1.0), packShadeColour, shade);
    if (!bloxdLit()) {
        return PackLighting(day, sunlit, block, shadowed);
    }
    let cave = 1.0 - smoothstep(0.05, 0.5, light.skyLight);
    let ambient = light.ambientLightColour
        * mix(vec3f(1.0), packCaveTint * packCaveLift, cave);
    let night = mix(packMoonTint * packMoonGain, vec3f(1.0), day);
    let sky = mix(ambient, light.skyLightColour * night * shadowed,
        light.skyLight);
    // Block light fills what sky light leaves dark, up to 1.
    let withBlock = ambient + block * max(vec3f(1.0) - ambient, vec3f(0.0));
    let dark = (vec3f(1.0) - min(sky, vec3f(1.0)))
        * (vec3f(1.0) - min(withBlock, vec3f(1.0)));
    return PackLighting(day, sunlit, block, vec3f(1.0) - dark);
}

fn bloxdTerrainLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(s, l);
    let lit = pack_lighting(l);
    out.colour = s.colour * lit.world;
    out.colour = bloxdApplyFog(out.colour, l);
    return out;
}
```

(Stümpfe stehen für die L2/L3-Stücke, damit der Block allein kompiliert; im zusammengesetzten Pack füllen die echten Funktionen sie.) Der entscheidende Griff sind die letzten beiden Zeilen: Statt `max(sky, block)` (die Regel der Engine — ein Licht gewinnt) gilt dark = das, was nach *beiden* übrig bleibt, also hellt eine Fackel in einer Höhle das auf, was der Himmel verpasst hat, ohne jemals über das hinauszuschießen, was das Ambiente schon gegeben hat.

### L5. Flächen-Shading neu aufgebaut

Das Flächen-Shading der Engine — `ambient + directional × diffuse + emissive`, gesättigt — ist flaches Ambiente-Fill plus Lambert. Die Referenz formt es um: weniger Fill, mehr Kontrast und (draußen, bei Tag) ein warmer Tint auf Flächen, auf die das Licht fällt, und ein kühler auf Flächen, auf die es nicht fällt:

```wgsl
const packAmbientScale = 0.95;               // share of ambient light kept
const packFaceContrast = 1.15;               // unlit faces this times as dark
const packLitTint = vec3f(1.0, 1.0, 0.98);   // outdoors by day, lit faces
const packShadeTint = vec3f(0.92, 0.96, 1.12); // and faces turned away

fn pack_faceShade(light: BloxdLightIn, day: f32) -> vec3f {
    let fill = light.ambient * packAmbientScale;
    let base = saturate(fill + light.directional * light.diffuse
        + light.emissive);
    let shaded = max(vec3f(1.0) - (vec3f(1.0) - base) * packFaceContrast,
        vec3f(0.0));
    let open = smoothstep(0.5, 0.95, light.skyLight);
    let outdoors = day * open * (1.0 - saturate(max(light.emissive.r,
        max(light.emissive.g, light.emissive.b))));
    let directLit = smoothstep(0.15, 0.85, light.directional);
    let tint = mix(packShadeTint, packLitTint, directLit);
    return shaded * mix(vec3f(1.0), tint, outdoors);
}

fn bloxdTerrainLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(s, l);
    if (bloxdLit()) {
        let day = smoothstep(0.35, 0.85,
            dot(l.skyLightColour, vec3f(0.2126, 0.7152, 0.0722)));
        out.colour = s.colour * pack_faceShade(l, day);
        out.colour = bloxdApplyFog(out.colour, l);
    }
    return out;
}
```

`packFaceContrast` > 1 dunkelt das *unbeleuchtete* Ende ab (die `1 − x`-Form bedeutet, dass es nur dunkler, nie heller macht); leuchtende Flächen (`emissive` — Fackeln, Full-Bright-Modelle) sind vom Outdoor-Tint ausgenommen, damit sie mittags nicht *stärker* glühen. `litColour` mischt dann die Overlay- und Enchant-Farben um diese Basis herum (siehe [Strukturen](../api/structures.md)); die exakte Reihenfolge der Referenz ist Overlay → Shade → Enchant.

### L6. Der Grade: Lift, Vibrance, helle Sättigung, dunkler Ton, Soft Clip

Eine Farbtransformation für das ganze Pack, angewandt nach der Beleuchtung und vor dem Fog. Fünf Griffe in Reihenfolge, jeder mit einem Grund:

```wgsl
fn pack_luma709(c: vec3f) -> f32 { return dot(c, vec3f(0.2126, 0.7152, 0.0722)); }
fn pack_peak(c: vec3f) -> f32 { return max(c.r, max(c.g, c.b)); }

// Mid-tones lifted, black and white untouched: 4·k·x²(1-x)² peaks at x=0.5.
fn pack_midLift(x: f32, k: f32) -> f32 {
    return x + 4.0 * k * x * x * (1.0 - x) * (1.0 - x);
}
fn pack_softClip(colour: vec3f, knee: f32) -> vec3f {
    let top = pack_peak(colour);
    if (top <= knee) {
        return colour;
    }
    let room = 1.0 - knee;
    let squeezed = knee + room * (1.0 - 1.0 / (1.0 + (top - knee) / room));
    return colour * (squeezed / top);
}

const packSaturation = 1.18;         // by day
const packNightSaturation = 1.28;    // and at night
const packVibrance = 0.12;           // extra, for dull colours only
const packBrightSaturation = 1.07;   // at most, for already-bright colours
const packMidLiftAmount = 0.16;      // midtone lift strength
const packKnee = 0.94;               // channels ease to 1 above this
const packDarkTone = vec3f(0.96, 0.99, 1.05); // dark colours times this

fn pack_grade(colour: vec3f, day: f32) -> vec3f {
    // 1. Saturation by day/night, around luminance.
    let saturation = mix(packNightSaturation, packSaturation, day);
    let luminance = max(pack_luma709(colour), 1e-4);
    // 2. Midtone lift: scale the colour so its luminance is the lifted value.
    let x = min(luminance, 1.0);
    let lifted = pack_midLift(x, packMidLiftAmount);
    let raised = colour * (lifted / luminance);
    // 3. Vibrance: dull colours (small channel spread) saturate more.
    let top = pack_peak(raised);
    let spread = top - min(min(raised.r, raised.g), raised.b);
    let dull = 1.0 - saturate(spread * 2.5);
    let amount = max(saturation + packVibrance * dull, 1.0);
    let aroundLuma = vec3f(lifted) + (raised - vec3f(lifted)) * amount;
    // 4. Bright saturation around the *peak* (not luminance) so no channel
    //    passes 1: sand and snow desaturate less than the luma rule allows.
    let bright = max(min(amount, packBrightSaturation), 1.0);
    let aroundPeak = vec3f(top) - (vec3f(top) - raised) * bright;
    let blend = smoothstep(0.6, 0.9, top);
    let saturated = max(mix(aroundLuma, aroundPeak, blend), vec3f(0.0));
    // 5. Dark tone tint, then soft clip at the knee.
    let brightness = smoothstep(0.05, 0.75, pack_luma709(saturated));
    let tone = mix(packDarkTone, vec3f(1.0), brightness);
    return pack_softClip(saturated * tone, packKnee);
}

fn bloxdTerrainLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(s, l);
    if (bloxdLit()) {
        let day = smoothstep(0.35, 0.85,
            dot(l.skyLightColour, vec3f(0.2126, 0.7152, 0.0722)));
        out.colour = pack_grade(out.colour, day);
    }
    return out;
}
```

Warum jeder Griff existiert: Die **Mittenton-Anhebung** (`4k·x²(1−x)²`, an beiden Enden null) hebt Terrain aus dem Matsch, ohne Himmels-Weiß oder Höhlen-Schwarz anzutasten; **Vibrance** misst *Farbträgheit* an der Kanal-Spreizung, sodass grauer Stein sich sättigt und gesättigte Blumen nicht; **helle Sättigung um das Maximum** ist die Anti-Clipping-Regel — Kanäle *um den maximalen Kanal herum* auseinanderzuschieben kann keinen Kanal oberhalb seiner erzeugen, also vertiefen sich Sand und Schnee ohne weißen Ausbrenner; der **dunkle Ton** tint nur das dunkle Ende (Nachtschatten gehen leicht ins Blaue); das **Soft Clip** (aus dem [Mathe-Tricks](math.md)) ersetzt das harte Clamp, sodass Glints sanft zu Weiß eilen, statt auf flache Farbe zu schneiden.

### L7. Blocklicht-Auslauf bei Tag

Bei vollem Tageslicht hat Blocklicht keinen Raum, etwas zu *erhellen* — sein Beitrag ist eine Farbe, kein Licht. Die Referenz macht sich das zunutze: Nahe einer Fackel am Mittag biegen die Farben ein wenig Richtung Fackelfarbe, am stärksten an der Quelle, abfallend mit dem Blocklicht des Spiels selbst:

```wgsl
fn pack_peak(c: vec3f) -> f32 { return max(c.r, max(c.g, c.b)); }
// (pack_tintedBlockLight from L3 supplies `lit.block`)

const packSpill = 0.2;        // by day, colours turn this far towards block light
const packSpillFocus = 4.0;   // falling off by this power of the game's light

fn bloxdTerrainLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(s, l);
    if (bloxdLit()) {
        let day = smoothstep(0.35, 0.85,
            dot(l.skyLightColour, vec3f(0.2126, 0.7152, 0.0722)));
        let raw = max(l.blockLight, l.heldLight);
        let near = pow(min(pack_peak(raw), 1.0), packSpillFocus);
        let spill = packSpill * near * l.skyLight * day;
        if (spill > 0.0) {
            let torch = vec3f(1.23, 1.03, 0.76);
            let towards = torch / pack_peak(torch);
            out.colour = mix(out.colour, towards, spill);
        }
    }
    return out;
}
```

Gate auf `skyLight × day` — eine Fackel in einer Höhle um Mitternacht soll *leuchten*, nicht *tinten* (die Aufgabe von L4). Und beachte, was das nicht ist: Es ist kein Bloom; es gibt keine Nachbarschaft auf dem Bildschirm zu sampeln. Es liest sich als *farbige Wärme um die Flamme*.

### L8. Die Reihenfolge, in der der Code läuft (und wohin der Fog gehört)

Die zusammengesetzte Pipeline, ein Hook, in Reihenfolge — mit den Wasser-/Eis-Sonderfällen, die *innerhalb* davon abzweigen, statt sie zu ersetzen:

```text
bloxdTerrainLight / bloxdModelLight
  ├─ lighting(light)              L4: day, sunlit, block, world
  ├─ [Eis? iceColour(...)         Rezepte für Eis: die eigene Flächenkurve,
  │    else solidColour(...)]     dann derselbe Grade unten
  │     ├─ faceShade(light, day)  L5
  │     ├─ litColour(...)         Albedo × Shade × Weltlicht, Overlay/Enchant
  │     └─ grade(colour, day)     L6
  └─ spillAndFog(colour, light)   L7-Auslauf, dann bloxdApplyFog — zuletzt
```

Zwei Regeln verdienen Wiederholung: Der **Grade geht dem Fog voraus** (die Fog-Farbe ist die des Spiels und steht dir nicht zum Graden zu) und **`bloxdApplyFog` ist immer der letzte Aufruf** in einem Light-Hook, der die Engine-Farbe ersetzt — sein Rückgabewert ist das, was auf den Bildschirm kommt. Die Referenz bricht außerdem früh ab, wo `fogAlpha ≥ 0.98` (der Fog hat gewonnen; nichts, was du berechnest, ist sichtbar) — ein kostenloser Gewinn am Horizont.

### L9. Performance-Hinweise für die Pipeline

- `lighting()` wird **einmal pro Fragment** berechnet und von jedem Konsumenten geteilt — das `PackLighting`-Struct ist das Memo. Eis, Wasser und Terrain rufen dieselbe Funktion; keins leitet Tag/Nacht neu her.
- Der Grade ist ~2 Luma-Dots, ein paar `pow`s und ein `softClip` — billig genug für jedes Fragment, aber es *ist* jedes Fragment: Halte `pow`-Exponenten als Konstanten, damit Treiber sie falten können.
- Schatten (`bloxdShadow()`) kosten eine Textur-Lesung; die Referenz liest sie einmal pro Fragment, innerhalb von `lighting()`, nie pro Effekt.
- Nacht-Sättigung, Vibrance und Mittenton-Anhebung sind reine Arithmetik — der „teuer aussehende“ Grade ist der billigste Teil der Pipeline.

## Verwandte Seiten

- [Schatten](../guides/shadows.md) — die echte Schatten-API und der Himmel-Voxel-Fallback, von Ende zu Ende
- [Realismusrezepte](realism.md) — R9.1 (warm×kühl), R9.12 (Schwellenwert-Schatten), R9.10 (Fog), R9.11 (Grading-Grundlagen)
- [Rezepte für Eis](ice.md) — ein Material, das sein eigenes Flächenlicht in diese Pipeline einsteckt
- [Rezepte für Wasser](water.md) — der Liquid-Zweig derselben Pipeline
- [Beleuchtungs-Interna](../internals/lighting-internals.md) — was die eigene Komposition der Engine tut (und warum ein Pack sie neu baut)
