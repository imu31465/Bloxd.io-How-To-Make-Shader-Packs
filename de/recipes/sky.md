# Rezepte für Himmel, Sonne und Mond

> Ziel-API: 5 · Status: Analyzed (geschrieben gegen den v5-Header; jeder Codeblock besteht einen WGSL-Validator in allen 8 Varianten und wurde in einer Offline-WebGPU-Umgebung gerendert — noch nicht auf dem Gerät verifiziert)

Der Sky-Hook malt die Farbe des Erde-Himmels — und das ist die einzige Leinwand, die dir der Himmel gibt. Die Sonne, der Mond und die Sterne der Engine selbst sind **nicht hookbar**: Es sind texturierte Billboards, die die Engine *nach* deiner Himmelfarbe zeichnet, über dem Fog. Was ein Pack *tun kann*, sind zwei Dinge, und zusammen reichen diese zwei Hebel, um den ganzen Himmel umzuformen:

1. **Über den Himmel malen** — `bloxdSkyLight` gibt eine Farbe pro Pixel aus, mit `sky.direction`, den Himmel-Einstellungen des Spiels und den Opacities von Sonne, Mond und Sternen als Eingaben ([Der Sky-Hook](../api/hooks.md)).
2. **Cloud Cover setzen** — `bloxdSetCloudCover(cover)` pro Pixel (nur der Sky-Hook). Die Engine zeichnet Sterne, Sonne und Mond *„nach dem Anteil, der frei bleibt“*, deshalb versteckt Cover 1 sie dort: hinter deinen Wolken, einer gemalten Skyline oder der Ersatz-Sonne, die du gleich zeichnest.

Was die Engine zeichnet und in welcher Reihenfolge, steht in [Sonne und Mond](../internals/sun-and-moon.md) — lies das zuerst. Die Wolkenrezepte leben auf einer eigenen Seite: [Wolken](clouds.md).

## Die native Sonne verstecken (der Schlüsseltrick)

```wgsl
// Ein stabiler „Rechts“-Vektor, senkrecht zur Sonnenrichtung.
fn pack_sunRight(sunDir: vec3f) -> vec3f {
    let up = select(vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), abs(sunDir.y) < 0.99);
    return normalize(cross(up, sunDir));
}

// Der Halbwinkel der nativen Sonne: eine 1×1-Billboard-Ebene, 12% ihrer
// Entfernung breit. atan(0.12 / 2) = 0.0599.
const packSunHalfWidth = 0.0599;

// Cover, das die native Sonne versteckt: Das Billboard ist ein Quadrat mit
// Halbwinkel packSunHalfWidth, seine Ecken liegen also bei sqrt(2) × so viel.
// Eine Scheibe mit ~1.05 × diesem Radius, weich auslaufend, deckt jede
// Orientierung des Quadrats ab.
fn pack_hideSunCover(u: f32, v: f32) -> f32 {
    let r = length(vec2f(u, v)) / (packSunHalfWidth * 1.4142);
    return 1.0 - smoothstep(1.03, 1.15, r);
}
```

Das Muster, das alle Form-Rezepte unten teilen: Berechne den Winkelversatz `(u, v)` dieses Pixels von der Sonne, verstecke das native Billboard hinter einer Cover-Scheibe und male dann deine eigene Form an derselben Stelle in die Himmelfarbe. Multipliziere alles mit `sky.sunOpacity`, damit deine Sonne der Tag/Nacht-Sichtbarkeit des Spiels folgt, und sichere mit einer Prüfung ab, dass `bloxdSunDirection()` nicht null ist.

## S1. Eine warme Tönung (das Neumalen in einer Zeile)

Die Basis: Starte bei `bloxdDefaultSkyLight` und töne um. Alles Weitere unten ist eine Variation davon.

```wgsl
fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    var out = bloxdDefaultSkyLight(sky);
    let warm = 1.0 - smoothstep(0.35, 0.0, sky.direction.y);   // stärker nahe dem Horizont
    out.colour = mix(out.colour, out.colour * vec3f(1.04, 0.94, 0.86), warm * 0.5);
    return out;
}
```

> Der Standard-Himmel ist ein Preetham-artiges Streuungsmodell, das `luminance` / `turbidity` / `rayleigh` / `tint` liest. Wer `colour` überschreibt, ersetzt all das; die kleine eigene Sonnenscheibe des Standards (etwa ein halbes Grad, Teil der Himmelfarbe — nicht des Billboards) verschwindet mit ihr, außer du startest bei `bloxdDefaultSkyLight`.

## S2. Eine Rauten-Sonne

Der klassische Effekt nach dem Motto „das habe ich schon bei einem Pack gesehen“: die quadratische Sonne der Engine, ersetzt durch eine Raute. Verstecken, dann malen.

```wgsl
// Ein stabiler „Rechts“-Vektor, senkrecht zur Sonnenrichtung.
fn pack_sunRight(sunDir: vec3f) -> vec3f {
    let up = select(vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), abs(sunDir.y) < 0.99);
    return normalize(cross(up, sunDir));
}

// Der Halbwinkel der nativen Sonne (atan(0.12 / 2)).
const packSunHalfWidth = 0.0599;

// Cover, das die native Sonne hinter einer deckenden Scheibe über ihren Ecken versteckt.
fn pack_hideSunCover(u: f32, v: f32) -> f32 {
    let r = length(vec2f(u, v)) / (packSunHalfWidth * 1.4142);
    return 1.0 - smoothstep(1.03, 1.15, r);
}

fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    var out = bloxdDefaultSkyLight(sky);
    let sunLen = length(bloxdSunDirection());
    if (sunLen > 0.0 && sky.sunOpacity > 0.0) {
        let sunDir = bloxdSunDirection() / sunLen;
        let right = pack_sunRight(sunDir);
        let trueUp = cross(sunDir, right);
        // Winkelversätze von der Sonnenmitte, im Bogenmaß.
        let u = dot(sky.direction, right);
        let v = dot(sky.direction, trueUp);

        // 1. Verstecke die native Billboard-Sonne hinter der Form, die wir malen.
        bloxdSetCloudCover(pack_hideSunCover(u, v));

        // 2. Male den Ersatz: eine Raute |u| + |v| < 1 (in Halbwinkeln).
        let d = (abs(u) + abs(v)) / packSunHalfWidth;
        let diamond = 1.0 - smoothstep(0.86, 1.0, d);
        // Ein warmer Rand knapp innerhalb der Kante.
        let rim = smoothstep(0.55, 0.86, d) * diamond;
        let sunColour = mix(vec3f(1.00, 0.99, 0.92), vec3f(1.00, 0.82, 0.45), rim);
        out.colour = mix(out.colour, sunColour, diamond * sky.sunOpacity);
    }
    return out;
}
```

Dieselbe Struktur mit `packMoonHalfWidth = 0.0500` und `-bloxdSunDirection()` ersetzt den Mond (siehe S5).

## S3. Eine Formenbibliothek

Tausche die Maske — der Rest von S2 bleibt. Abstände sind in nativen Halbwinkeln (1.0 = der Halbwinkel der nativen Sonne); jede Maske liefert innen 1 und außen 0, mit weichem Rand.

```wgsl
fn pack_shapeDisc(u: f32, v: f32, radius: f32) -> f32 {
    return 1.0 - smoothstep(radius * 0.92, radius, length(vec2f(u, v)));
}

fn pack_shapeSquare(u: f32, v: f32, half: f32) -> f32 {
    let d = max(abs(u), abs(v)) / half;
    return 1.0 - smoothstep(0.92, 1.0, d);
}

fn pack_shapeDiamond(u: f32, v: f32, half: f32) -> f32 {
    let d = (abs(u) + abs(v)) / half;
    return 1.0 - smoothstep(0.86, 1.0, d);
}

// Ein vierstrahliger Stern: eine Raute, deren Spitzen weiter reichen als ihre Taille.
fn pack_shapeStar4(u: f32, v: f32, tip: f32, waist: f32) -> f32 {
    let d = (abs(u) + abs(v)) / mix(waist, tip, abs(abs(v) - abs(u)) / max(abs(u) + abs(v), 1e-5));
    return 1.0 - smoothstep(0.86, 1.0, d);
}
```

## S4. Glow und Farbe

Ein Halo kostet nichts als einen smoothstep über den Winkel zur Sonne, und die Farbe kann sich nach der Sonnenhöhe richten — für eine tiefe, orange Sonne.

```wgsl
fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    var out = bloxdDefaultSkyLight(sky);
    let sunLen = length(bloxdSunDirection());
    if (sunLen > 0.0 && sky.sunOpacity > 0.0) {
        let sunDir = bloxdSunDirection() / sunLen;
        let angle = acos(clamp(dot(sky.direction, sunDir), -1.0, 1.0));

        let halo = pow(1.0 - smoothstep(0.0, 0.5, angle), 2.0);       // breit, weich
        let core = pow(1.0 - smoothstep(0.0, 0.09, angle), 1.5);      // enger Kern
        let glow = (halo * 0.35 + core * 0.65) * sky.sunOpacity;
        // Oranger, je näher die Sonne dem Horizont kommt.
        let lowness = 1.0 - clamp(sunDir.y * 3.0, 0.0, 1.0);
        let glowColour = mix(vec3f(1.00, 0.95, 0.80), vec3f(1.00, 0.55, 0.25), lowness);
        out.colour += glow * glowColour * (1.0 - out.colour);
        out.colour = clamp(out.colour, vec3f(0.0), vec3f(1.0));
    }
    return out;
}
```

## S5. Ein eigener Mond

Der native Mond ist ein blasses, quadratisches Billboard (10% seiner Entfernung breit, `atan(0.10 / 2) = 0.05` Halbwinkel), immer der Sonne gegenüber. Verstecke ihn auf dieselbe Weise und male eine Sichel — oder einen Vollmond mit gehashten „Mondmeeren“ und einem zarten Halo.

```wgsl
// Ein stabiler „Rechts“-Vektor, senkrecht zu einer Richtung.
fn pack_sunRight(sunDir: vec3f) -> vec3f {
    let up = select(vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), abs(sunDir.y) < 0.99);
    return normalize(cross(up, sunDir));
}

const packMoonHalfWidth = 0.0500;   // der Halbwinkel des nativen Mondes (atan(0.10 / 2))

fn pack_hideMoonCover(u: f32, v: f32) -> f32 {
    let r = length(vec2f(u, v)) / (packMoonHalfWidth * 1.4142);
    return 1.0 - smoothstep(1.03, 1.15, r);
}

fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    var out = bloxdDefaultSkyLight(sky);
    let sunLen = length(bloxdSunDirection());
    if (sunLen > 0.0 && sky.moonOpacity > 0.0) {
        let moonDir = -bloxdSunDirection() / sunLen;      // der Mond liegt der Sonne gegenüber
        let right = pack_sunRight(moonDir);
        let trueUp = cross(moonDir, right);
        let u = dot(sky.direction, right) / packMoonHalfWidth;    // in Halbwinkeln
        let v = dot(sky.direction, trueUp) / packMoonHalfWidth;

        bloxdSetCloudCover(pack_hideMoonCover(u, v));

        // Volle Scheibe...
        let disc = 1.0 - smoothstep(0.92, 1.0, length(vec2f(u, v)));
        // ...minus einer nach oben links verschobenen Scheibe: eine Sichel.
        let bite = 1.0 - smoothstep(0.92, 1.0, length(vec2f(u - 0.55, v - 0.35)));
        let moonMask = disc * (1.0 - bite * 0.92);

        // Oberflächendetail: billige, gehashte Mondmeere aus dem Noise-Gitter.
        let cell = bloxdValueNoise2dLattice(vec2i(i32(u * 8.0), i32(v * 8.0)) + vec2i(190, 88));
        let maria = smoothstep(0.35, 0.65, cell.x);
        let moonColour = mix(vec3f(0.93, 0.93, 0.90), vec3f(0.70, 0.71, 0.74), maria);

        let halo = pow(1.0 - smoothstep(0.0, 0.25, length(vec2f(u, v))), 2.0);
        out.colour = mix(out.colour, moonColour, moonMask * sky.moonOpacity);
        out.colour += halo * 0.06 * vec3f(0.85, 0.88, 1.00) * sky.moonOpacity;
        out.colour = clamp(out.colour, vec3f(0.0), vec3f(1.0));
    }
    return out;
}
```

> Zeigt das Spiel in der Dämmerung beide Himmelskörper, stehen Sonne und Mond auf entgegengesetzten Seiten des Himmels, sodass sich die beiden Cover-Scheiben nie in die Quere kommen. Cover versteckt Sterne, Sonne **und** Mond gemeinsam — hinter einer mondgroßen Scheibe ist das genau das, was du willst.

## S6. Ein eigenes Sternenfeld

Verstecke den Sternenwürfel der Engine hinter vollem Cover und streue deine eigenen Sterne mit dem Value-Noise-Gitter — genau die Verwendung, die der Header selbst vorschlägt („pro Zelle eines Gitters, das Sterne streut“). Eine oktaedrische Abbildung verwandelt jede Richtung in eine quadratische Zelladresse, sodass die Sterne über den ganzen Himmel ungefähr rund und gleichmäßig bleiben.

```wgsl
fn pack_octa(dir: vec3f) -> vec2f {
    let n = dir / (abs(dir.x) + abs(dir.y) + abs(dir.z));
    var uv = n.xy;
    if (n.z <= 0.0) {
        uv = (vec2f(1.0) - abs(vec2f(n.y, n.x)))
             * vec2f(select(f32(-1.0), f32(1.0), n.x >= 0.0),
                     select(f32(-1.0), f32(1.0), n.y >= 0.0));
    }
    return uv;
}

const packStarGrid = 24.0;   // Sternzellen entlang einer Oktaeder-Flächenkante

fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    var out = bloxdDefaultSkyLight(sky);
    if (sky.starOpacity > 0.0) {
        // Verstecke den Sternenwürfel der Engine komplett hinter „Cover“.
        bloxdSetCloudCover(1.0);

        // Ein Stern-Kandidat pro Zelle des oktaedrischen Gitters.
        let uv = pack_octa(sky.direction) * packStarGrid;
        let cell = floor(uv);
        let inCell = uv - cell - vec2f(0.5);
        let hash = bloxdValueNoise2dLattice(vec2i(cell));          // 4 zufällige Kanäle
        let present = select(0.0, 1.0, hash.x > 0.82);             // ~18% der Zellen
        let jitter = vec2f(hash.y, hash.z) - vec2f(0.5);           // Position innerhalb der Zelle
        let offset = inCell - jitter * vec2f(0.7);
        let star = present * (1.0 - smoothstep(0.0, 0.09, dot(offset, offset)));
        // Funkeln, und ein paar helle.
        let twinkle = 0.72 + 0.28 * sin(bloxdSeconds() * (1.5 + 2.0 * hash.w) + hash.y * bloxdTau);
        let bright = 0.35 + 0.65 * smoothstep(0.82, 1.0, hash.x);
        let col = out.colour + vec3f(0.9, 0.93, 1.0) * star * bright * twinkle * sky.starOpacity;
        out.colour = clamp(col, vec3f(0.0), vec3f(1.0));
    }
    return out;
}
```

Kombiniere das mit dem [Nacht-Look](../guides/night.md) (das Terrain abdunkeln, wenn die Sonne unter dem Horizont steht) und dem Mond aus S5. In Welten mit statischer Sonne bleibt `starOpacity` 0, und dieser Hook tut nichts — was genau das korrekte, sichere Verhalten ist.

## S7. Sonnenaufgangs- und Sonnenuntergangsband

Kein Cover nötig — ein Horizont-Gradient, gesteuert von Azimut und Höhe der Sonne. Er wirkt gut allein und legt sich unter jede Sonnenform.

```wgsl
fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    var out = bloxdDefaultSkyLight(sky);
    let sunLen = length(bloxdSunDirection());
    if (sunLen > 0.0 && sky.sunOpacity > 0.0) {
        let sunDir = bloxdSunDirection() / sunLen;
        let horizonness = 1.0 - smoothstep(0.0, 0.35, abs(sunDir.y));          // die Sonne streift den Horizont
        let cosAzimuth = dot(normalize(vec3f(sky.direction.x, 0.0, sky.direction.z)),
                             normalize(vec3f(sunDir.x, 0.0, sunDir.z)));
        let towardSun = smoothstep(-0.2, 1.0, cosAzimuth);                     // dieses Pixel schaut zur Sonne
        let band = 1.0 - smoothstep(0.0, 0.45, sky.direction.y);               // am Horizont entlang

        let warm = horizonness * towardSun * band;
        let cool = horizonness * (1.0 - towardSun) * band * 0.5;
        var col = mix(out.colour, vec3f(1.00, 0.45, 0.18), warm * 0.75);
        col = mix(col, vec3f(0.35, 0.35, 0.55), cool);
        out.colour = col;
    }
    return out;
}
```

## Einschränkungen und Kleingedrucktes

- **Die nativen Himmelskörper selbst lassen sich nicht umformen.** Es gibt keinen Hook für sie; der einzige Weg, die Sonne zu „ändern“, ist Verstecken und Neumalen. Alles, was ein Pack am Himmel zeigt, ist Teil der Himmelfarbe und erbt alles Weitere unten.
- **Fog liegt über deiner Malerei.** Die Engine zeichnet den Fog *nach* dem Hook über den Himmel, dann die Sterne, dann Sonne und Mond. Eine gemalte Sonne verschwimmt im Horizontdunst; die native Billboard-Sonne tat das nicht (sie zeichnete über den Fog). Du kannst nicht nach dem Fog zeichnen — die Ausgabe des Hooks ist immer pre-Fog.
- **Cover ist pro Pixel alles oder nichts.** Es dämpft Sterne, Sonne und Mond um denselben Anteil. Du kannst die Sonne nicht verstecken und die Sterne im selben Pixel behalten; Verstecken und Neumalen muss alles neu malen, was du versteckt hast.
- **Reflexionen zeigen deine Malerei, nicht die Billboards.** `bloxdSky(direction)` gibt das zurück, was `bloxdSkyLight` zurückgibt — deine gemalte Sonne erscheint also *wirklich* in Wasserspiegel-Reflexionen, während die Billboard-Sonne und der Billboard-Mond der Engine das nie taten. Meist ist das eine Verbesserung; sei dir dessen bewusst.
- **`sunOpacity` / `moonOpacity` / `starOpacity` sind Eingaben, keine Regler.** Sie sind die Tag/Nacht-Einstellungen des Spiels; lies sie, damit deine Malerei dem Zyklus des Spiels folgt.
- **Welten mit statischer Sonne:** `bloxdSunDirection()` ist in der Standardwelt ein fester Vektor; die Rezepte funktionieren weiterhin (die Sonne bewegt sich einfach nie). In Welten, deren Skybox nicht vom Typ Erde ist, läuft der Sky-Hook gar nicht.
- **UI-Vorschauen** (der Pack-Browser) führen den Himmel nicht aus; `bloxdSky` gibt dort eine einzige Tagesfarbe zurück. Teste Himmel im Spiel.
- **Der Strict-Modus ist hier irrelevant** — der Sky-Hook braucht keine `#ifndef BLOXD_STRICT`-Guards (keine Vertex-Animation, kein `discard`).

## Performance-Hinweise

- Der Himmel läuft ein Fragment pro Himmelpixel pro Frame: Halte die Arbeit pro Pixel bei ein paar Dutzend ALU-Ops und 0–2 Textur-Lesungen. Jedes Rezept oben liegt in diesem Budget.
- `bloxdSetCloudCover` ist eine Schreibung in eine private Variable (der letzte Aufruf pro Pixel zählt) — sie kostet für sich nichts, aber die Engine führt den Himmel im Cover-Modus nur neu aus, wenn tatsächlich ein Himmelskörper im Bild ist; der Versteck-Code läuft also genau dort, wo es zählt.
- Sternenfunkeln und Wolkenzug werden pro Pixel neu berechnet; verlagere alles Frame-konstante (wie den Wind-Offset) in `let`s und bevorzuge eine `bloxdValueNoise2dLattice`-Lesung gegenüber mehreren Hashes.

## Verwandte Seiten

- [Sonne und Mond](../internals/sun-and-moon.md) — was die Engine zeichnet, Größen, Opacities, die Cover-Pipeline
- [Wolken](clouds.md) — die Wolkentextur, Cover-gesteuerte Wolken, Schatten am Boden
- [Sky-Hook](../api/hooks.md) · [BloxdSkyIn / BloxdSky](../api/structures.md) · [bloxdSetCloudCover](../api/functions.md#bloxdsetcloudcover)
- [Nacht-Looks](../guides/night.md) · [Realismus](../guides/realism.md)
