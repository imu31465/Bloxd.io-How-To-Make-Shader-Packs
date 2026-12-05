# Rezepte für Wasser

> Ziel-API: 5 · Status: Analyzed (Techniken aus dem Referenz-Pack „Ultra“ extrahiert, `preset_ultra`; jeder Codeblock besteht einen WGSL-Validator in allen 8 Varianten — noch nicht auf dem Gerät verifiziert)

Alles auf dieser Seite ist **Pseudo-Rendering**: Diese API kann die Szenenfarbe nicht sampeln, also gibt es keine Screen-Space-Reflexion und keine Refraktion. Was ein Pack *tun kann*, ist: eine bewegte Oberfläche aus geschichteten Wellen mit **analytischen Gradienten** aufbauen, eine private Himmelsfarbe entlang des reflektierten Strahls spiegeln, **stabile Glints auf festen Texeln** platzieren und — überall dort, wo die liquid-exklusive Tiefenlesung `bloxdOpaqueBehind()` hingelangt — **Uferschaum entlang der Wasserkante** auslegen. Die Grundlagen (Fresnel, ein Wellenzug, ein erster Glint) stehen in [Wasser natürlich aussehen lassen](../guides/water.md); einfache Ganzteich-Effekte in [Flüssigkeiten](liquids.md). Diese Seite ist das vollständige System.

Das Referenz-Pack verteilt sein Wasser auf mehrere Quelldateien (`waves.wgsl` für die Oberfläche, `water.wgsl` für das Shading, `foam.wgsl` für das Ufer). Diese Aufteilung existiert nur zur Autorenzeit — siehe [Pack-Architektur](../guides/architecture.md) dafür, wie das Aufteilen in Module mit dem Ein-Datei-Pack zusammenhängt, das der Loader liest.

## Das Schichtsystem auf einen Blick

| Schicht | Skala | Geschwindigkeit | Speist | Neigungsgewicht |
|---|---|---|---|---|
| **Waves** (4 Dünungszüge + 2 Kräusel) | 0.85–24 rad/Block | ×1 Fluss | Glints, Kammglühen, Schaumkronen, das Plätschern des Schaums | am stärksten |
| **Rough** | 0.07 | sehr langsam | wo sich Kräusel und Schaumkronen sammeln (Böen) | — |
| **Drift** | 0.55 | langsam | Treibschaum-Flecken | mittel |
| **Chop** | 2.4 | schnell | Schaum-Korn, feine Kräusel-Neigung | fein |

Jede Schicht ist ein einziger Aufruf desselben Value-Noise mit analytischem Gradienten (oder der Wellensumme), deshalb kostet die ganze Oberfläche eine Handvoll Hash-Auswertungen pro Fragment — gar keine Textur-Lesungen.

## W1. Hash, Value-Noise und sein analytischer Gradient

**Was es bewirkt.** Glatte 2D-Noise *und* ihre exakte Steigung, aus vier Hash-Werten — die Steigung kippt später das Wasser, deshalb differenzieren wir die Noise nie numerisch.

**Mathematisches Prinzip.** Ein Hash liefert einen zufälligen, aber stabilen Wert pro ganzzahliger Zelle (Dave Hoskins’ *Hash without Sine* — keine Trigonometrie, also kein Präzisionsverlust bei großen Koordinaten). Value-Noise interpoliert dann die vier Eck-Hashes einer Zelle. Mit dem **quintischen** Easing `w(f) = f³(f(6f−15)+10)` ist die Interpolation zweimal differenzierbar, und ihre Ableitung `w'(f) = 30f²(f(f−2)+1)` ist exakt — der Gradient der Noise fällt also kostenlos aus denselben vier Hashes heraus. Dies ist das packseitige Gegenstück zur Engine-Funktion `bloxdValueNoise2dSlope` (die die Noise-Textur liest und sich alle 256 wiederholt): Schreib dein eigenes, wenn du deine eigene Skala willst — oder denselben Hash, der mehrere Effekte speist.

```wgsl
// Dave Hoskins' Hash without Sine (https://www.shadertoy.com/view/4djSRW).
// One random value in 0-1 per 2D point; stable, no trig.
fn pack_hash2(cell: vec2f) -> f32 {
    var p3 = fract(cell.xyx * 0.1031);
    p3 = p3 + dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
}

// Value noise in 0-1 between hash values at whole points (cubic ease).
fn pack_valueNoise(position: vec2f) -> f32 {
    let i = floor(position);
    let f = fract(position);
    let w = f * f * (3.0 - 2.0 * f);
    let a = pack_hash2(i);
    let b = pack_hash2(i + vec2f(1.0, 0.0));
    let c = pack_hash2(i + vec2f(0.0, 1.0));
    let d = pack_hash2(i + vec2f(1.0, 1.0));
    return mix(mix(a, b, w.x), mix(c, d, w.x), w.y);
}

// Value noise with quintic easing plus its exact slope: (value, d/dx, d/dy).
// The bilinear form a + (b-a)wx + (c-a)wy + k·wx·wy differentiates cleanly:
// d/dx = w'x·(b - a + k·wy),  d/dy = w'y·(c - a + k·wx),  k = a-b-c+d.
fn pack_valueNoiseSlope(position: vec2f) -> vec3f {
    let i = floor(position);
    let f = fract(position);
    let w = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
    let dw = 30.0 * f * f * (f * (f - 2.0) + 1.0);
    let a = pack_hash2(i);
    let b = pack_hash2(i + vec2f(1.0, 0.0));
    let c = pack_hash2(i + vec2f(0.0, 1.0));
    let d = pack_hash2(i + vec2f(1.0, 1.0));
    let k = a - b - c + d;
    let value = a + (b - a) * w.x + (c - a) * w.y + k * w.x * w.y;
    return vec3f(value, dw * vec2f(b - a + k * w.y, c - a + k * w.x));
}

// A cheap tour: ripples from the slope alone.
fn bloxdLiquidSurface(s: BloxdSurfaceIn) -> BloxdSurface {
    var out = bloxdDefaultSurface(s);
    let world = bloxdWorldPosition(s.position);
    let t = bloxdSeconds();
    let n = pack_valueNoiseSlope(world.xz * 2.4 + vec2f(t * 0.7, t * 0.45));
    // A flat top face tilts by the noise's slope; sides stay as they are.
    if (normalize(s.normal).y >= 0.5) {
        out.colour = out.colour * (0.9 + 0.2 * n.x);
    }
    return out;
}
```

**Hooks.** Surface oder Light — die Helfer sind reine Mathematik und überall aufrufbar (auch im Cloud-Textur-Bake, der Accessoren verbietet, aber keine Arithmetik).

**Fehler und Abhilfen.** Sichtbare Gitterkanten bedeuten, dass dem Easing die Glattheit abhandengekommen ist — du bist beim kubischen `w` gelandet und liest trotzdem die Steigung; nimm das quintische Paar oben. Noise, die *abdriftet*, wenn du weit vom Spawn fliegst, bedeutet, dass du Render-Positionen gehasht hast — konvertiere sie zuerst mit `bloxdWorldPosition()`.

## W2. Wandernde Dünung, gewarpt, damit kein Kamm gerade läuft

**Was es bewirkt.** Vier Dünungszüge um eine Windrichtung plus zwei feine Kräusel, jede eine laufende Sinuswelle, deren **Steigung entlang von Welt-x und -z analytisch ist** — und das Domain des ganzen Musters durch Noise gewarpt, sodass Kämme sich krümmen und wandern, statt schnurgerade Linien zum Horizont zu ziehen.

**Mathematisches Prinzip.** Eine Welle ist `sin(dot(world, heading)·frequency + t·speed)·height`; das Differenzieren der Phase liefert den Steigungsvektor `heading·cos(phase)·height·frequency`, den die Funktion neben der Höhe zurückgibt. Züge auf mehreren Frequenzen und Richtungen zu summieren, baut ein Interferenzmuster. **Domain-Warping** verschiebt den Abtastpunkt um die *Senkrechte der eigenen Steigung eines langsamen Noises* (`vec2f(-s.y, s.x)`), bevor die Wellen ausgewertet werden, sodass Kämme mit der Noise kurven; und das Addieren von Wind mal Zeit lässt das ganze Feld windabwärts strömen.

```wgsl
fn pack_hash2(cell: vec2f) -> f32 {
    var p3 = fract(cell.xyx * 0.1031);
    p3 = p3 + dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
}
fn pack_valueNoiseSlope(position: vec2f) -> vec3f {
    let i = floor(position);
    let f = fract(position);
    let w = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
    let dw = 30.0 * f * f * (f * (f - 2.0) + 1.0);
    let a = pack_hash2(i);
    let b = pack_hash2(i + vec2f(1.0, 0.0));
    let c = pack_hash2(i + vec2f(0.0, 1.0));
    let d = pack_hash2(i + vec2f(1.0, 1.0));
    let k = a - b - c + d;
    let value = a + (b - a) * w.x + (c - a) * w.y + k * w.x * w.y;
    return vec3f(value, dw * vec2f(b - a + k * w.y, c - a + k * w.x));
}

// One travelling sine wave: returns (height, slope along x, slope along z).
fn pack_wave(world: vec2f, time: f32, heading: vec2f, frequency: f32,
    speed: f32, height: f32) -> vec3f {
    let phase = dot(world, heading) * frequency + time * speed;
    return vec3f(sin(phase) * height,
        heading * (cos(phase) * height * frequency));
}

const packWindAngle = 45.0;   // degrees from +x towards +z
const packFlowSpeed = 1.5;    // blocks a second the swells stream downwind
const packWaveSpeed = 0.65;   // overall animation rate

// Four swells around the wind, two fine ripples, on a warped, streaming domain.
// `bend` (a slow noise slope) curves the field; the warp uses its perpendicular.
fn pack_waveSum(world: vec2f, time: f32, bend: vec2f) -> vec3f {
    let wind = vec2f(cos(radians(packWindAngle)), sin(radians(packWindAngle)));
    let t = time * packWaveSpeed;
    let swirl = pack_valueNoiseSlope(world * 0.28 + vec2f(t * 0.035, t * 0.03)).yz;
    let warp = vec2f(-swirl.y, swirl.x) * 0.84;
    let bent = vec2f(-bend.y, bend.x) * 2.5;
    let warped = world + warp * 1.1 + bent + wind * (t * 0.035);
    let flowing = warped + wind * (packFlowSpeed * time);
    var w = pack_wave(flowing, t, wind, 1.4, 1.35, 0.38)
        + pack_wave(flowing, t, normalize(wind + vec2f(0.32, -0.38)), 2.2, 1.7, 0.26)
        + pack_wave(flowing, t, normalize(wind + vec2f(-0.5, 0.22)), 3.5, 2.2, 0.16)
        + pack_wave(flowing, t, vec2f(-wind.y, wind.x), 0.85, 0.75, 0.10);
    w = w + pack_wave(warped, t, vec2f(0.1, 0.99), 17.5, 6.0, 0.02)
        + pack_wave(warped, t, vec2f(-0.34, 0.94), 24.0, 7.5, 0.012);
    return w;
}

fn bloxdLiquidSurface(s: BloxdSurfaceIn) -> BloxdSurface {
    var out = bloxdDefaultSurface(s);
    if (normalize(s.normal).y >= 0.5) {
        let world = bloxdWorldPosition(s.position).xz;
        let w = pack_waveSum(world, bloxdSeconds() % 3600.0, vec2f(0.0));
        out.colour = out.colour * (0.88 + 0.24 * w.x);
    }
    return out;
}
```

**Tuning.** `packWindAngle` legt die Richtung fest, um die jeder Zug streut — 0° bis 360°. Die vier Höhen (0.38 / 0.26 / 0.16 / 0.10 im Referenz-Pack) sind eine fallende Reihe: Halbiere pro Zug ungefähr, sonst zerfällt das Interferenzmuster zu Brei. Die Frequenzen 1.4→3.5 streuen die Dünung; die beiden Kräusel bei 17.5 / 24 kippen nur (W4), halte also ihre Höhen winzig (≤ 0.02), sonst flimmert die Oberfläche.

**Fehler und Abhilfen.** Schnurgerade Kammlinien bis zum Horizont: Das Warp ist zu schwach — erhöhe das Paar `0.84`/`1.1` oder speise `bend` mit einer echten Noise-Steigung, wie es W3 tut. Wellen, die sichtbar *weglaufen* wie eine scrollende Textur: Du hast die Wind-Advektion verdoppelt — das Referenz-Pack strömt nur über `flowing`; Wind zusätzlich in `warped` zu addieren, würde es verdoppeln.

**Performance.** Sechs Sinus/Kosinus plus eine Noise-Steigung (vier Hashes) pro Fragment; keine Textur-Lesungen. Bei dieser Anzahl billig genug für Mobilgeräte — schalte die beiden Kräuselzüge jenseits von ~70 Blöcken ab, falls nötig.

## W3. Die vier Schichten: rough, drift, chop um die Dünung

**Was es bewirkt.** Ein Struct, das alles trägt, was spätere Rezepte brauchen: die Dünungssumme plus drei Noise-Schichten auf verschiedenen Skalen und Geschwindigkeiten — *rough* (wo sich Kräusel sammeln), *drift* (langsame Schaumflecken), *chop* (feines Korn, mit den Wellen mitgeführt).

**Mathematisches Prinzip.** Jede Schicht ist dasselbe `pack_valueNoiseSlope` auf ihrer eigenen Skala, mit eigener Geschwindigkeit advectiert (drift langsamer als die Dünung, chop *mit* ihnen mitgeführt, indem `wind × time` zum Abtastpunkt addiert wird — Advektion, nicht Animation). Das Struct hält Wert und Steigung zusammen, damit die Normale (W4) und die Schaum-Rezepte (W9, W11) eine Auswertung lesen.

```wgsl
fn pack_hash2(cell: vec2f) -> f32 {
    var p3 = fract(cell.xyx * 0.1031);
    p3 = p3 + dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
}
fn pack_valueNoiseSlope(position: vec2f) -> vec3f {
    let i = floor(position);
    let f = fract(position);
    let w = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
    let dw = 30.0 * f * f * (f * (f - 2.0) + 1.0);
    let a = pack_hash2(i);
    let b = pack_hash2(i + vec2f(1.0, 0.0));
    let c = pack_hash2(i + vec2f(0.0, 1.0));
    let d = pack_hash2(i + vec2f(1.0, 1.0));
    let k = a - b - c + d;
    let value = a + (b - a) * w.x + (c - a) * w.y + k * w.x * w.y;
    return vec3f(value, dw * vec2f(b - a + k * w.y, c - a + k * w.x));
}

// Each vec3f is (value or height, slope along x, slope along z).
struct PackWaterLayers {
    waves: vec3f,
    rough: f32,   // big slow patches where ripples and whitecaps gather
    drift: vec3f, // slow foam blotches
    chop: vec3f,  // fine grain, carried with the swells
}

const packWindAngle = 45.0;
const packFlowSpeed = 1.5;
const packChopFlow = 0.5;   // chop advects at this share of the swell flow

fn pack_layers(world: vec2f, time: f32) -> PackWaterLayers {
    let wind = vec2f(cos(radians(packWindAngle)), sin(radians(packWindAngle)));
    let rough = pack_valueNoiseSlope(world * 0.07
        + vec2f(time * 0.03, -time * 0.02));
    let drift = pack_valueNoiseSlope(world * 0.55
        + vec2f(time * 0.15, -time * 0.11));
    let carried = world + wind * (packFlowSpeed * packChopFlow * time);
    let chop = pack_valueNoiseSlope(carried * 2.4
        + vec2f(time * 0.7, time * 0.45));
    // (The reference puts the swell sum here too; this block shows the layers.)
    return PackWaterLayers(vec3f(0.0), rough.x,
        vec3f(drift.x, drift.yz * 0.55), vec3f(chop.x, chop.yz * 2.4));
}

fn bloxdLiquidSurface(s: BloxdSurfaceIn) -> BloxdSurface {
    var out = bloxdDefaultSurface(s);
    if (normalize(s.normal).y >= 0.5) {
        let world = bloxdWorldPosition(s.position).xz;
        let layers = pack_layers(world, bloxdSeconds() % 3600.0);
        out.colour = out.colour * (0.9 + 0.2 * layers.chop.x);
    }
    return out;
}
```

**Tuning.** Die Skalen-Multiplikatoren (0.07 / 0.55 / 2.4) legen die Fleckengröße in Blöcken fest — rough-Flecken etwa 14 Blöcke breit, chop etwa ein halber Block. Die Steigungs-Reskalierungen (`0.55`, `2.4`) nehmen die Kettenregel des Skalen-Multiplikators zurück und halten die Kippstärken vergleichbar; ändere sie nur zusammen mit den Skalen.

## W4. Kräusel-Normalen: die Oberfläche nach ihren Schichten neigen

**Was es bewirkt.** Die Normale der flachen Oberseite, gekippt durch die summierten Schicht-Steigungen — der Schritt, der Höhen in beleuchtbare Geometrie verwandelt.

**Mathematisches Prinzip.** Für ein Höhenfeld h(x,z) ist die Flächennormale `normalize(vec3f(-dh/dx, 1, -dh/dz))`. Das Referenz-Pack faltet das Vorzeichen in seine Neigungsgewichte und addiert die Steigungen der Schichten mit Stärken pro Schicht, skaliert durch **Böen** — den Wert der rough-Schicht —, sodass dasselbe chop in rauen Flecken lebhaft ist und dazwischen ruhig. Seiten (`normal.y < 0.5`) bleiben unangetastet.

```wgsl
fn pack_hash2(cell: vec2f) -> f32 {
    var p3 = fract(cell.xyx * 0.1031);
    p3 = p3 + dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
}
fn pack_valueNoiseSlope(position: vec2f) -> vec3f {
    let i = floor(position);
    let f = fract(position);
    let w = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
    let dw = 30.0 * f * f * (f * (f - 2.0) + 1.0);
    let a = pack_hash2(i);
    let b = pack_hash2(i + vec2f(1.0, 0.0));
    let c = pack_hash2(i + vec2f(0.0, 1.0));
    let d = pack_hash2(i + vec2f(1.0, 1.0));
    let k = a - b - c + d;
    let value = a + (b - a) * w.x + (c - a) * w.y + k * w.x * w.y;
    return vec3f(value, dw * vec2f(b - a + k * w.y, c - a + k * w.x));
}
// One travelling sine wave: (height, slope along x, slope along z).
fn pack_wave(world: vec2f, time: f32, heading: vec2f, frequency: f32,
    speed: f32, height: f32) -> vec3f {
    let phase = dot(world, heading) * frequency + time * speed;
    return vec3f(sin(phase) * height,
        heading * (cos(phase) * height * frequency));
}
const packWindAngle = 45.0;
const packFlowSpeed = 1.5;
const packWaveSpeed = 0.65;
const packChopFlow = 0.5;

// Each vec3f is (value or height, slope along x, slope along z).
struct PackWaterLayers {
    waves: vec3f,
    rough: f32,   // big slow patches where ripples and whitecaps gather
    drift: vec3f, // slow foam blotches
    chop: vec3f,  // fine grain, carried with the swells
}

// W2's swell sum: four trains on a warped, streaming domain.
fn pack_waveSum(world: vec2f, time: f32, bend: vec2f) -> vec3f {
    let wind = vec2f(cos(radians(packWindAngle)), sin(radians(packWindAngle)));
    let t = time * packWaveSpeed;
    let swirl = pack_valueNoiseSlope(world * 0.28 + vec2f(t * 0.035, t * 0.03)).yz;
    let warp = vec2f(-swirl.y, swirl.x) * 0.84;
    let bent = vec2f(-bend.y, bend.x) * 2.5;
    let warped = world + warp * 1.1 + bent + wind * (t * 0.035);
    let flowing = warped + wind * (packFlowSpeed * time);
    var w = pack_wave(flowing, t, wind, 1.4, 1.35, 0.38)
        + pack_wave(flowing, t, normalize(wind + vec2f(0.32, -0.38)), 2.2, 1.7, 0.26)
        + pack_wave(flowing, t, normalize(wind + vec2f(-0.5, 0.22)), 3.5, 2.2, 0.16)
        + pack_wave(flowing, t, vec2f(-wind.y, wind.x), 0.85, 0.75, 0.10);
    w = w + pack_wave(warped, t, vec2f(0.1, 0.99), 17.5, 6.0, 0.02)
        + pack_wave(warped, t, vec2f(-0.34, 0.94), 24.0, 7.5, 0.012);
    return w;
}

fn pack_layers(world: vec2f, time: f32) -> PackWaterLayers {
    let wind = vec2f(cos(radians(packWindAngle)), sin(radians(packWindAngle)));
    let rough = pack_valueNoiseSlope(world * 0.07
        + vec2f(time * 0.03, -time * 0.02));
    let drift = pack_valueNoiseSlope(world * 0.55
        + vec2f(time * 0.15, -time * 0.11));
    let carried = world + wind * (packFlowSpeed * packChopFlow * time);
    let chop = pack_valueNoiseSlope(carried * 2.4
        + vec2f(time * 0.7, time * 0.45));
    return PackWaterLayers(vec3f(0.0), rough.x,
        vec3f(drift.x, drift.yz * 0.55), vec3f(chop.x, chop.yz * 2.4));
}

const packWaveTilt = 0.06;    // how far the swells tilt the water
const packDriftTilt = 0.09;   // the drift layer
const packChopTilt = 0.018;   // and the chop

fn pack_rippleNormal(normal: vec3f, layers: PackWaterLayers) -> vec3f {
    if (normal.y < 0.5) {
        return normal;
    }
    let gusts = 0.65 + 0.7 * layers.rough;
    let tilt = (layers.waves.yz * packWaveTilt + layers.chop.yz * packChopTilt)
        * gusts + layers.drift.yz * packDriftTilt;
    return normalize(vec3f(tilt.x, 1.0, tilt.y));
}

fn bloxdLiquidLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(s, l);
    let n = normalize(l.normal);
    if (n.y >= 0.5 && bloxdLit()) {
        let world = bloxdWorldPosition(l.position).xz;
        let time = bloxdSeconds() % 3600.0;
        var layers = pack_layers(world, time);
        layers.waves = pack_waveSum(world, time, vec2f(layers.rough * 0.3));
        let rippled = pack_rippleNormal(n, layers);
        // A cheap use of the tilted normal: shade by how much it faces up.
        out.colour *= 0.82 + 0.36 * rippled.y;
    }
    return out;
}
```

**Tuning.** Die drei Neigungsgewichte sind der *ganze* Look-Regler: `packWaveTilt` 0.03–0.10 liest sich als ruhig bis leicht böig; über 0.15 zerfallen die Glints (W7) in Noise. Der Böen-Bereich `0.65 + 0.7·rough` spannt von ruhig 0.65 bis lebhaft 1.35.

**Fehler und Abhilfen.** Wellenrichtung und Glint-Streifen nicht ausgerichtet: Du hast das Domain gewarpt, aber nicht die Glints, oder `packWindAngle` nur an einer Stelle geändert — der Wind muss überall dieselbe Konstante sein. Funkelndes „Rauschen“, das sich nicht mit dem Wasser bewegt: Du hast die Normale aus *Werten* (differenzierend) statt aus Steigungen gebaut — zurück zum analytischen Gradienten aus W1.

## W5. Sich ausbreitende Ringe

**Was es bewirkt.** Konzentrische Kräusel, die von wenigen Quellen expandieren, die selbst umherwandern — Regentropfen, oder Fische, ganz ohne Fische.

**Mathematisches Prinzip.** Ein Ring ist `sin(radius·3.5 − time·4.2) · exp(−radius·0.35)`: eine nach außen laufende, mit der Distanz gedämpfte Sinuswelle. Jede Quelle sitzt bei `world + lean·9`, wobei `lean` — wieder — die *Steigung* eines langsamen Noises ist, sodass der Emissionspunkt driftet. Der Beitrag des Rings zur Oberfläche ist radial: die Steigung entlang des Strahls `normalize(world − source)` mal der Ableitung des Rings; die Summe über drei Quellen wird im Light-Hook zur Kräusel-Normalen (W4) addiert.

```wgsl
fn pack_hash2(cell: vec2f) -> f32 {
    var p3 = fract(cell.xyx * 0.1031);
    p3 = p3 + dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
}
fn pack_valueNoiseSlope(position: vec2f) -> vec3f {
    let i = floor(position);
    let f = fract(position);
    let w = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
    let dw = 30.0 * f * f * (f * (f - 2.0) + 1.0);
    let a = pack_hash2(i);
    let b = pack_hash2(i + vec2f(1.0, 0.0));
    let c = pack_hash2(i + vec2f(0.0, 1.0));
    let d = pack_hash2(i + vec2f(1.0, 1.0));
    let k = a - b - c + d;
    let value = a + (b - a) * w.x + (c - a) * w.y + k * w.x * w.y;
    return vec3f(value, dw * vec2f(b - a + k * w.y, c - a + k * w.x));
}

const packRingStrength = 0.35;   // overall ring amplitude
const packWindStrength = 0.66;   // scales rings with the wind

// The slope the rings add to the surface, from three wandering sources.
fn pack_rings(world: vec2f, time: f32) -> vec2f {
    let height = packRingStrength * 0.04
        * (0.6 + 0.4 * packWindStrength);
    var slope = vec2f(0.0);
    for (var i = 0; i < 3; i++) {
        let seed = f32(i) * 17.3;
        let offset = vec2f(time * 0.02 + seed, seed * 0.3);
        let lean = pack_valueNoiseSlope(world * 0.08 + offset).yz;
        let source = world + lean * 9.0;
        let away = world - source;
        let radius = length(away);
        let ring = sin(radius * 3.5 - time * 4.2 + seed)
            * exp(-radius * 0.35);
        if (radius > 0.001) {
            slope += normalize(away) * (ring * height * 3.5);
        }
    }
    return slope;
}

fn bloxdLiquidLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(s, l);
    let n = normalize(l.normal);
    if (n.y >= 0.5 && bloxdLit()) {
        let world = bloxdWorldPosition(l.position).xz;
        let time = bloxdSeconds() % 3600.0;
        let ring = pack_rings(world, time);
        let rippled = normalize(vec3f(n.x + ring.x, n.y, n.z + ring.y));
        out.colour *= 0.82 + 0.36 * rippled.y;
    }
    return out;
}
```

**Tuning.** `radius·3.5` ist die Ring-Wellenlänge in Blöcken (≈1.8); `time·4.2` die Ausbreitungsgeschwindigkeit (≈0.7 Ringe/s); `exp(−radius·0.35)` tötet einen Ring nach ~10 Blöcken. Der Seed `f32(i)·17.3` versetzt die Phasen der drei Quellen.

**Performance.** Eine Schleife über drei, eine Noise-Steigung darin: ungefähr der Preis von W2s Warp. Schalte es notfalls per Distanz ab.

## W6. Ein privater Himmel, den das Wasser spiegelt

**Was es bewirkt.** Eine Reflexionsfarbe, berechnet aus drei Konstanten und der Sonne — Zenit oben, Horizont unten, Nacht nach Einbruch der Dunkelheit, ein warmes Band in der Dämmerung und ein Glow um die Sonne — weit billiger als `bloxdSky()` pro Fragment aufzurufen, und unabhängig vom Himmel des Spiels abstimmbar.

**Mathematisches Prinzip.** Die Höhe des reflektierten Strahls, `direction.y` (auf 0–1 geklemmt, dann `pow ·0.6`, um das Horizontband breiter zu gewichten), blendet vom Horizont zum Zenit. Der Dämmerungsanteil kommt aus der Sonnenhöhe — `golden(height)` kulminiert knapp über dem Horizont — und ein Glow aus zwei Termen (`pow(d, 8)·0.45 + pow(d, 64)·0.6`) nähert den breiten Hof plus den hellen Kern um `dot(direction, sun)` an.

```wgsl
const packSkyZenith = vec3f(0.24, 0.47, 0.88);
const packSkyHorizon = vec3f(0.77, 0.81, 0.97);
const packNightSky = vec3f(0.12, 0.1, 0.2);
const packSunTint = vec3f(1.0, 0.88, 0.68);    // sun high
const packSunsetTint = vec3f(1.0, 0.5, 0.22);  // sun at the horizon

fn pack_hasSun(sun: vec3f) -> bool {
    return dot(sun, sun) > 0.25;
}
// Most golden just above the horizon.
fn pack_golden(height: f32) -> f32 {
    let rising = smoothstep(-0.14, 0.02, height);
    return rising * (1.0 - smoothstep(0.04, 0.45, height)) * 1.2;
}
fn pack_sunColour(height: f32) -> vec3f {
    return mix(packSunTint, packSunsetTint, pack_golden(height));
}
// 1 in full daylight, 0 at night; worlds without a sun count as day.
fn pack_dayBySun(sun: vec3f) -> f32 {
    if (!pack_hasSun(sun)) {
        return 1.0;
    }
    return smoothstep(-0.08, 0.18, sun.y);
}

// The sky colour a reflected ray sees. `day` is pack_dayBySun(sun).
fn pack_skyColour(direction: vec3f, sun: vec3f, day: f32) -> vec3f {
    let zenith = mix(packNightSky, packSkyZenith, day);
    var sunset = 0.0;
    if (pack_hasSun(sun)) {
        sunset = pack_golden(sun.y) * 0.6;
    }
    let horizon = mix(mix(packNightSky, packSkyHorizon, day),
        packSunsetTint, sunset);
    let up = pow(clamp(direction.y, 0.0, 1.0), 0.6);
    var colour = mix(horizon, zenith, up);
    if (pack_hasSun(sun)) {
        let toSun = max(dot(direction, sun), 0.0);
        let glow = pow(toSun, 8.0) * 0.45 + pow(toSun, 64.0) * 0.6;
        colour = colour + pack_sunColour(sun.y) * (glow * day);
    }
    return colour;
}

fn bloxdLiquidLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(s, l);
    let n = normalize(l.normal);
    if (n.y >= 0.5) {
        let toEye = normalize(bloxdEyePosition() - l.position);
        let mirrored = reflect(-toEye, n);
        let sun = bloxdSunDirection();
        let day = pack_dayBySun(sun);
        // Fresnel (Schlick): water mirrors more at grazing angles.
        let cosTheta = clamp(abs(dot(n, toEye)), 0.0, 1.0);
        let fresnel = 0.02 + 0.98 * pow(1.0 - cosTheta, 5.0);
        let sky = pack_skyColour(mirrored, sun, day)
            * mix(0.2, 1.0, l.skyLight);
        out.colour = mix(out.colour, sky, clamp(fresnel * 0.6, 0.0, 1.0));
    }
    return out;
}
```

**Wann `bloxdSky()` vorzuziehen ist.** Die echte Funktion folgt dem tatsächlichen Himmel des Spiels (inklusive eines Repaints durch ein anderes Pack); der private Himmel oben ist billiger, stabil und lässt die Stimmung des Wassers von der des Himmels abweichen. Beides sind *Farb*-Reflexionen — keines von beiden kann Terrain, Spieler oder Wolken spiegeln; es gibt keine Szenenfarbe zu sampeln. Sagt es mit uns: **kein SSR**.

**Zwei Tagsignale, zwei Aufgaben.** Beachte, dass der Himmel oben — und jeder Spiegelwelt-Effekt flussabwärts (Glanzfarbe, Wellenkamm-Glimmen, weiße Kämme und Schaumfarbe) — auf `dayBySun(sun)` läuft, der **Sonnenhöhe**, während die Beleuchtungs-Pipeline ([Beleuchtungs-Rezepte L1](lighting.md)) auf `daylight(light)` läuft, der **Luminanz der Himmelsfarbe**. Das Referenzpakt ist explizit ("Sky, glints, glow and foam here go by the sun, not daylight()"). Die Regel:

- **`daylight()`** beantwortet "wie hell ist die Welt dieses Fragments" — es liest `skyLightColour`, dimmt also im Schatten, folgt eigenen Himmeln und funktioniert sogar in Welten ohne Sonne. Alles, was *beleuchtet* — der Grade, das Blocklicht, der Spill — will das.
- **`dayBySun()`** beantwortet "wo steht die Sonne am Himmel" — es ist für jedes Fragment gleich, denn eine Reflexion beschreibt die *Szene, die der Spiegel sieht*, nicht das Licht des Fragments. Ein halb im Schatten liegender Teich darf nicht zwei verschiedene Himmel spiegeln; sein Himmel, seine Glanze und seine Schaumfarben folgen der einen Sonne.
- Die beiden treffen sich nur in der **Sichtbarkeit**: Das `skyLight` des Fragments entscheidet weiterhin, ob der Effekt überhaupt zeigt (`mix(0.2, 1.0, skyLight)` auf dem gespiegelten Himmel, `open` auf dem Schimmer) — der Spiegel dunkelt im Schatten ab, er *wechselt nie die Szene*.

**Tuning.** Die drei Himmelskonstanten sind die des Referenz-Packs, nicht die des Spiels — gleiche sie an deine Himmels-Rezepte an ([Rezepte für Himmel, Sonne und Mond](sky.md)) oder setze sie bewusst davon ab (kälteres Wasser unter warmem Himmel liest sich als „tief“). Das `pow(direction.y, 0.6)` verbreitert das Horizontband; 0.45–0.8.

## W7. Sonnen- und Mond-Glints

**Was es bewirkt.** Der helle Streifen, in dem sich die Sonne (oder, nachts, der Mond) auf der gekräuselten Oberfläche spiegelt: eine **scharfe Keule** auf den gekippten Normalen und eine **weiche Keule** darum — plus Tag/Nacht-Übergabe, Tinting und eine Höhenkappe, damit der Glint seine Farbe behält, während die Sonne steigt.

**Mathematisches Prinzip.** Half-Vektor-Specular auf der *gekräuselten* Normale: `facing = dot(rippled, normalize(toEye + toLight))`, dann `pow(facing, 400)·8` (scharf) + `pow(facing, 48)·0.2` (weich). Der Mond liegt exakt der Sonne gegenüber (`-sun` — die Engine platziert ihn dort), und sein Glint ist ein Bruchteil (`MOON_GLINT`) in eigener Farbe. Das Referenz-Pack deckelt die Auswertungshöhe des *Tints* bei `GLINT_SUN_HEIGHT`, damit tiefe Sonnen golden werden, ohne dass der ganze Streifen am Mittag orange wird; Glint-Licht über 1 wird Richtung Weiß geblendet, nicht gold gegraded.

```wgsl
const packSkyZenith = vec3f(0.24, 0.47, 0.88);
const packSunTint = vec3f(1.0, 0.88, 0.68);    // sun high
const packSunsetTint = vec3f(1.0, 0.5, 0.22);  // sun at the horizon

fn pack_hasSun(sun: vec3f) -> bool {
    return dot(sun, sun) > 0.25;
}
fn pack_golden(height: f32) -> f32 {
    let rising = smoothstep(-0.14, 0.02, height);
    return rising * (1.0 - smoothstep(0.04, 0.45, height)) * 1.2;
}
fn pack_sunColour(height: f32) -> vec3f {
    return mix(packSunTint, packSunsetTint, pack_golden(height));
}
// 1 in full daylight, 0 at night; worlds without a sun count as day.
fn pack_dayBySun(sun: vec3f) -> f32 {
    if (!pack_hasSun(sun)) {
        return 1.0;
    }
    return smoothstep(-0.08, 0.18, sun.y);
}

const packSunGlint = 0.5;             // sharp+soft lobe strength
const packGlintSunHeight = 0.16;      // sun tint caps here
const packMoonGlint = 0.5;            // moon glint share of the sun's
const packMoonGlintColour = vec3f(0.65, 0.78, 1.0);

// The glint from a light the view mirrors towards: sharp on the rippled
// surface, a soft one around it.
fn pack_glintsTowards(mirrored: vec3f, toLight: vec3f) -> f32 {
    let along = max(dot(mirrored, toLight), 0.0);
    let sharp = pow(along, 400.0) * 8.0 * packSunGlint;
    return sharp + pow(along, 48.0) * 0.2 * packSunGlint;
}

fn bloxdLiquidLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(s, l);
    let n = normalize(l.normal);
    let top = n.y >= 0.5;
    if (!top || !bloxdLit()) {
        return out;
    }
    // A placeholder ripple normal (swap in W4's in the full system).
    let rippled = n;
    let toEye = normalize(bloxdEyePosition() - l.position);
    let mirrored = reflect(-toEye, rippled);
    let sun = bloxdSunDirection();
    if (!pack_hasSun(sun)) {
        return out;
    }
    let day = pack_dayBySun(sun);
    let reaching = l.skyLight;   // and sunlit, with real shadows (W12)
    let moonward = dot(mirrored, sun) < 0.0;
    let toLight = select(sun, -sun, moonward);
    let glint = pack_glintsTowards(mirrored, toLight);
    let sunTint = pack_sunColour(min(sun.y, packGlintSunHeight));
    let byDay = sunTint * (glint * day * reaching);
    let byNight = packMoonGlintColour
        * (glint * packMoonGlint * (1.0 - day) * reaching);
    out.colour = out.colour + select(byDay, byNight, moonward);
    // Light well past 1 turns white, not graded gold.
    let brightest = max(out.colour.r, max(out.colour.g, out.colour.b));
    out.colour = mix(out.colour, vec3f(brightest),
        clamp(brightest - 1.0, 0.0, 1.0));
    return out;
}
```

**Tuning.** Exponent 400 ≈ eine Sonne von ein paar Grad auf sanft gekipptem Wasser; senke ihn (240–300) bei stärkerem Wellen-Kippen, sonst zersplittert der Streifen. Der scharfe Gain `·8` macht den Unterschied zwischen *Glint* und Glow — kombiniere ihn mit der weichen Keule `0.2`. `packMoonGlint` 0.3–0.8.

**Fehler und Abhilfen.** Glint überlebt mit voller Stärke in Höhlen/nachts: Du hast `reaching` (Sky-Licht × Schatten) übersprungen. Der ganze Teich leuchtet am Mittag auf: Die Keule `pow(along, 48)` ist zu breit — senke ihren Gain auf 0.1. Goldener Streifen am Mittag: Du hast `sun.y` ungekappelt an `pack_sunColour` übergeben.

## W8. Funkeln und Glints auf festen Texeln

**Was es bewirkt.** Der Funkelpfad einer tiefen Sonne auf dem Wasser: Nur **ein fester Anteil der Texel** leuchtet auf (ausgewählt durch einen weltstabilen Hash, damit sie nicht kriechen, wenn sich die Kamera bewegt), der Rest des Sonnenpfads bleibt Wasser — plus Glitzer aus nächster Nähe von driftenden Noise-Spitzen.

**Mathematisches Prinzip.** Drei Ideen stapeln sich. (1) **Texel-Identität**: Das Texel-Gitter einer Fläche hat 8 Texel pro Block (`BLOCK_TEXELS`); `floor(position·8 − normal·0.5)` ist das Texel *knapp innerhalb der Fläche* — das `−normal·0.5` verhindert Kanten-Flips zwischen den Hashes zweier Texel — und `renderOffset·8` zu addieren macht es weltstabil. (2) **Ein 3D-Hash** (PCG3D, siehe [Mathe-Tricks](math.md)) verwandelt die Texel-Koordinate in Zufallswerte; `step(1 − share, random)` zieht die spärlichen Gewinner. (3) **Der Half-Vektor auf der gekräuselten Normale** entscheidet, ob ein Gewinner-Texel dem Licht zugewandt ist; die Auswertung im **Texel-Zentrum** lässt das ganze Texel als eines an- oder ausgehen — genau das liest sich als „glintende Texel“ statt als Schimmern.

Das Texel-Zentrum selbst ist die gesnappte Position, zurückprojiziert auf die Ebene der Fläche: `centre − normal·dot(centre − position, normal)`.

```wgsl
fn pack_hash2(cell: vec2f) -> f32 {
    var p3 = fract(cell.xyx * 0.1031);
    p3 = p3 + dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
}
fn pack_valueNoise(position: vec2f) -> f32 {
    let i = floor(position);
    let f = fract(position);
    let w = f * f * (3.0 - 2.0 * f);
    let a = pack_hash2(i);
    let b = pack_hash2(i + vec2f(1.0, 0.0));
    let c = pack_hash2(i + vec2f(0.0, 1.0));
    let d = pack_hash2(i + vec2f(1.0, 1.0));
    return mix(mix(a, b, w.x), mix(c, d, w.x), w.y);
}
// PCG3D (Jarzynski & Olano, "Hash Functions for GPU Rendering"):
// three random values per whole-number cell.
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
fn pack_hasSun(sun: vec3f) -> bool { return dot(sun, sun) > 0.25; }

const packTexelGlints = 0.24;       // lit-texel brightness
const packTexelGlintShare = 0.3;    // share of texels that can light up
const packTexelGlintFocus = 450.0;  // lower is wider
const packGlintSunHeight = 0.16;

// Glitter: two drifting noise layers whose rare highest peaks light up,
// twinkling in place. Close-range garnish for the glint.
fn pack_sparkle(world: vec2f, time: f32) -> f32 {
    let x = world.x;
    let z = world.y;
    let turned = vec2f(x * 0.8 - z * 0.6, x * 0.6 + z * 0.8);
    let a = pack_valueNoise(turned * 3.75 + vec2f(time * 1.6, -time * 1.0));
    let b = pack_valueNoise(world * 6.875 + vec2f(-time * 1.2, time * 1.8) + 31.0);
    return smoothstep(0.70, 0.88, a * 0.55 + b * 0.45);
}

// x = the glint (sparse texels), y = a wide sheen that ignores the ripples.
fn pack_texelGlint(rippled: vec3f, normal: vec3f, toEye: vec3f, texel: vec3i)
    -> vec2f {
    let sun = bloxdSunDirection();
    if (!pack_hasSun(sun)) {
        return vec2f(0.0);
    }
    let moon = sun.y < 0.0;
    let halfway = toEye + select(sun, -sun, moon);
    let invLength = 1.0 / max(length(halfway), 1e-4);
    let facing = saturate(dot(rippled, halfway) * invLength);
    let random = pack_hashCell(texel + vec3i(5, 0, 37)).x;
    let sparse = step(1.0 - packTexelGlintShare, random);
    let sunUp = smoothstep(0.0, 0.25, min(sun.y, packGlintSunHeight));
    let up = select(sunUp, smoothstep(0.0, 0.25, -sun.y) * 0.5, moon);
    let glint = pow(facing, packTexelGlintFocus) * sparse;
    let sheen = pow(saturate(dot(normal, halfway) * invLength), 28.0);
    return vec2f(glint, sheen) * up;
}

const packBlockTexels = 8.0;   // texels along a block's texture

fn bloxdLiquidLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(s, l);
    let n = normalize(l.normal);
    if (n.y < 0.5 || !bloxdLit()) {
        return out;
    }
    // The texel just inside the face, in world texel coordinates.
    let inside = floor(l.position * packBlockTexels - n * 0.5);
    let texel = vec3i(inside) + bloxdRenderOffset() * i32(packBlockTexels);
    // (Swap in W4's rippled normal in the full system.)
    let toEye = normalize(bloxdEyePosition() - l.position);
    let g = pack_texelGlint(n, n, toEye, texel);
    let open = smoothstep(0.45, 0.98, l.skyLight);
    out.colour += vec3f(1.0, 0.92, 1.0) * (g.x * packTexelGlints) * open;
    return out;
}
```

**Tuning.** `packTexelGlintShare` 0.15–0.5: Unter 0.15 wird der Pfad dunkel, über 0.5 wird er zum Fleck. `packTexelGlintFocus` 300–700 verhält sich umgekehrt zum Wellen-Kippen. Der Offset `+31.0` im zweiten Funkel-Noise entkoppelt die Hashes der beiden Schichten; die Rotation (`turned`) hindert sie daran, sich auszurichten.

**Fehler und Abhilfen.** Glints kriechen oder wechseln, wenn sich die Kamera bewegt: Du hast *Render*-Texel-Koordinaten gehasht, ohne `bloxdRenderOffset()·8` zu addieren. Glints schimmern pro Pixel innerhalb eines Texels: Du hast `facing` an der Fragment-Position statt am Texel-Zentrum ausgewertet. Überall Funkeln am Mittag: Der Schwellwert `smoothstep(0.70, 0.88, …)` macht die Arbeit — erhöhe ihn.

## W9. Kammglühen, Schaumkronen und Treibschaum

**Was es bewirkt.** Drei Schichten von „hier ist das Wasser selbst weiß“: Sonnenlicht *durch* die Wellenkämme (ein türkises Glühen), Schaumkronen auf hohen rauen Kämmen und blasse Treibschaum-Flecken — alle von den W3-Schichten angetrieben, sodass sie exakt dort sitzen, wo die Wellen sind.

**Mathematisches Prinzip.** Jedes ist ein einziger `smoothstep` über einer gewichteten Mischung von Schichtwerten. Das Kammglühen hängt allein an der Dünungshöhe. Schaumkronen mischen Dünung + chop + rough (`0.62 / 0.48 / 0.22`) — Kappenhöhe braucht *Energie aus mehreren Schichten*, weshalb Kappen fleckenweise kommen — plus einen helleren, kurzlebigen Splash-Term. Treibschaum mischt drift + chop + |Dünung| und wird mit der Windstärke skaliert; alle sind durch Sky-Licht gegated, damit keines drinnen oder nachts unmoduliert überlebt (Tag-Helligkeit mischen sie durchaus ein, über `mix(0.4, 1.05, day)`).

```wgsl
const packWhitecapStrength = 0.08;
const packCrestGlowStrength = 0.5;
const packDriftFoamStrength = 0.32;
const packWindStrength = 0.66;

// layers: the W3 struct. swell = layers.waves.x, chop = layers.chop.x, rough =
// layers.rough, drift = layers.drift.x. Returns foam to mix over the colour.
fn pack_foamLayers(layers: vec4f, day: f32, skyLight: f32) -> vec3f {
    let swell = layers.x;
    let chop = layers.y;
    let rough = layers.z;
    let drift = layers.w;

    // Sunlight shining through the tops of the waves.
    let crest = smoothstep(0.15, 0.95, swell);
    var shaded = vec3f(0.04, 0.30, 0.32)
        * (crest * packCrestGlowStrength * 0.35 * day * skyLight);

    // Whitecaps on tall crests, gathered where ripples are roughest,
    // and bright splashes.
    let gusts = 0.55 + 0.55 * rough;
    let caps = smoothstep(0.72, 0.96,
        swell * 0.62 + chop * 0.48 + rough * 0.22);
    let splash = smoothstep(0.88, 0.99, swell * 0.5 + chop * 0.7) * gusts;
    let foam = vec3f(0.60, 0.95, 1.0) * mix(0.40, 1.05, day);
    shaded = mix(shaded, foam, caps * packWhitecapStrength * skyLight);
    shaded = shaded + foam * (splash * 0.45 * packWhitecapStrength * skyLight);

    // Drift foam: pale blotches from the drift layer, with the chop's grain.
    let gathered = drift * 0.5 + chop * 0.35 + abs(swell) * 0.4;
    let driftFoam = smoothstep(0.55, 0.9, gathered) * packWindStrength;
    let pale = vec3f(0.62, 0.80, 1.0) * mix(0.5, 1.05, day);
    return mix(shaded, pale,
        driftFoam * packDriftFoamStrength * skyLight * 0.7);
}

fn bloxdLiquidLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(s, l);
    if (normalize(l.normal).y >= 0.5 && bloxdLit()) {
        // Stand-in layer values; feed W3's pack_layers here.
        let layers = vec4f(0.0);
        let sun = bloxdSunDirection();
        let day = select(1.0, smoothstep(-0.08, 0.18, sun.y),
            dot(sun, sun) > 0.25);
        out.colour += pack_foamLayers(layers, day, l.skyLight);
    }
    return out;
}
```

**Tuning.** `packWhitecapStrength` 0.08 ist absichtlich subtil — 0.2 liest sich als Sturm; kombiniere es mit erhöhtem `packWindStrength`. Das `vec3f(0.04, 0.30, 0.32)` des Kammglühens ist türkis, *weil* es Licht durch den Wasserkörper nachahmt; ein weißer Tint liest sich als Schaum.

**Fehler und Abhilfen.** Der ganze See gleichmäßig verschäumt: Der Kappen-Schwellwert ist unter den Bereich deiner Schichtmischung gerutscht — zentriere `smoothstep(0.72, 0.96, …)` auf das, was `swell·0.62 + chop·0.48 + rough·0.22` tatsächlich erreicht (drucke es einmal in die Farbe). Schaum drinnen: Das `skyLight`-Gate fehlt.

## W10. Tiefe: Absorption, Opazität und die Strict-Untergrenze

**Was es bewirkt.** Wasser, das über seinem echten Grund dunkler und opaker wird: flache Schelfe bleiben grün-cyan, tiefe Zentren gehen ins Blaue — mit der liquid-exklusiven Tiefenlesung. Wo `BLOXD_SCENE_DEPTH` fehlt (Terrain-artige Varianten haben es nie), hält eine konstante angenommene Tiefe denselben Code-Pfad aufrecht.

**Mathematisches Prinzip.** Beer–Lambert-Absorption `1 − exp(−thickness·k)`: Der Anteil des „tiefen“ Tints steigt mit der Wassermenge, durch die das Auge schaut. Die Dicke kommt aus `bloxdOpaqueBehind()`: Für eine Oberseite ist es der Absturz zum Grund (`position.y − behind.position.y`); für eine Seitenfläche die verbleibende Distanz entlang des Augenstrahls (`behind.distance − distance(eye, position)`); ein Fehlschlag (`behind.hit == false`, Himmel dahinter) fällt auf eine große Konstante zurück. Die eigene Kantenschattierung des Spiels (sein Vertex-AO auf Wasser) überlebt, indem die Standard-Wasserfarbe herausdividiert wird: `surface.colour / DEFAULT_WATER` hinterlässt einen reinen Schattierungsterm zum Multiplizieren mit deinen Tints. Die Opazität steigt mit der Tiefe (zwischen zwei Alphas) und — bewusst *nicht* per Fresnel — gleichmäßig hin zum streifenden Blickwinkel, und Strict-Spiele bekommen Wasser nie transparenter als das eigene Alpha der Engine.

```wgsl
const packDefaultWater = vec3f(0.5, 0.5, 0.8); // the game's water colour
const packShallowTint = vec3f(0.2, 0.7, 0.72);
const packDeepTint = vec3f(0.07, 0.2, 0.58);
const packDeepening = 0.2;       // per block: 18% deep at 1 block
const packShallowAlpha = 0.45;   // opacity head-on, shallow
const packDeepAlpha = 0.82;      // and deep
const packAlphaFade = 0.6;       // one to the other per block
const packGrazingAlpha = 0.5;    // grazing: this far towards opaque

fn bloxdLiquidSurface(s: BloxdSurfaceIn) -> BloxdSurface {
    var out = bloxdDefaultSurface(s);
    if (s.flags.emissive) {
        return out;   // lava and other glowing liquids: leave them alone
    }
    let normal = normalize(s.normal);
    let top = normal.y >= 0.5;
    let eye = bloxdEyePosition();

    // How much water the eye looks through.
    #ifdef BLOXD_SCENE_DEPTH
    let behind = bloxdOpaqueBehind();
    let through = behind.distance - length(eye - s.position);
    let depth = select(through, s.position.y - behind.position.y, top);
    let thickness = select(64.0, max(depth, 0.0), behind.hit);
    #else
    const packAssumedDepth = 3.0;   // blocks, everywhere
    let thickness = packAssumedDepth;
    #endif

    // Deeper water is bluer; keep the game's corner shading.
    let deep = 1.0 - exp(-thickness * packDeepening);
    let corner = s.colour / packDefaultWater;
    out.colour = mix(packShallowTint, packDeepTint, deep) * corner;

    // More opaque when deeper, and evenly towards grazing (not by fresnel).
    #ifdef BLOXD_ALPHA
    let toEye = normalize(eye - s.position);
    let grazing = 1.0 - saturate(abs(dot(normal, toEye)));
    var alpha = mix(packShallowAlpha, packDeepAlpha,
        1.0 - exp(-thickness * packAlphaFade));
    alpha = mix(alpha, 1.0, grazing * packGrazingAlpha);
    #ifdef BLOXD_STRICT
    // Strict games: never easier to see through than the game's water.
    alpha = max(alpha, s.alpha);
    #endif
    out.alpha = clamp(alpha, 0.0, 1.0);
    #endif
    return out;
}
```

**Der volle Opazitäts-Stack, in der Reihenfolge des Referenzpakets.** Das Listing oben zeigt den Tiefenkern; das ausgelieferte `bloxdLiquidSurface` setzt fünf Terme zusammen, einen pro Feature, an einem Ort: der Tiefenkörper (`SHALLOW_ALPHA`→`DEEP_ALPHA` nach Dicke) → die gleichmäßige Grazing-Mischung → mit `SPARKLES` **addieren** die fixen Texel Opazität (`+ glint.x · TEXEL_GLINT · TEXEL_GLINT_ALPHA` — glitzernde Texel lesen sich als Licht *auf* der Oberfläche, nicht als Dekor darunter, W8) → mit `BLOXD_SCENE_DEPTH` **maximiert** der Uferschaum (`max(alpha, foam · FOAM_OPACITY)` — Schaum ist nie durchsichtig, W11) → erst danach der Strict-Boden und die Klammer. Addieren, dann maximieren, nie verschachtelte Mixes: Jedes Feature trägt exakt einen Term bei und lässt sich abschalten, ohne die anderen zu berühren.

**Einschränkungen.** `bloxdOpaqueBehind()` ist nur aus Surface-/Light-Hooks aufrufbar und nur wo `BLOXD_SCENE_DEPTH` definiert ist — immer in den Liquid-Varianten, nie im Terrain. Es gibt keinen anderen Tiefenpuffer: keine Terrain-auf-Terrain-Weichschatten daraus, kein Depth of Field.

**Tuning.** `packDeepening` 0.15–0.35 (0.2 ≈ 63% tief bei 5 Blöcken). Die beiden Alphas müssen das eigene Alpha des Spiels einschließen, sonst macht die Strict-Untergrenze eines von ihnen zur Lüge; prüfe `s.alpha` im Spiel. `packGrazingAlpha` existiert, weil fresnel-getriebene Opazität fernes Wasser zu einem Spiegel macht — ein gleichmäßiger Streifterm liest sich mehr wie Wasser.

**Fehler und Abhilfen.** Wasser schwarz über seinem Grund: Du hast `through` (eine Distanz) benutzt, wo eine Oberseite den vertikalen Absturz brauchte — behalte das `select`. Ufer ohne Schaum sehen fein aus, aber Ufer *unter* Vorsprüngen blitzen tief auf: `behind.position` ist dort die Unterseite des Vorsprungs; W11s Tiefenausblendung handhabt das.

## W11. Uferschaum

**Was es bewirkt.** Ein Band aus Blasen, das sich an die Wasserkante schmiegt — der *Form des Ufers* folgend, vor- und zurückschwapend, jedes Texel mit eigenem Korn und Blasenzyklus — ganz ohne Information über das Ufer außer `bloxdOpaqueBehind()`.

**Mathematisches Prinzip.** Der Augenstrahl durch ein Wasser-Texel trifft die opake Fläche dahinter: eine Block**seite** (auf einem ganzzahligen x oder z), eine Ufer**oberseite** (ganzzahliges y, knapp unter dem Wasser) oder einen Grund. Die Klassifikation (ganzzahlige Offsets `abs(behind − round(behind)) < 0.05`, mit der Normale der Fläche dahinter als Tie-Breaker) verrät dir, wo die Uferebene liegt; die Distanz des Texels zu dieser Ebene, **entlang des Blickstrahls verkürzt** (`gap = reach · max(along/across, 1)`), ist die Uferdistanz, die das Auge tatsächlich sieht. Ein `smoothstep`-Band über dieser Lücke ist der Schaum; es blendet dort aus, wo der Strahl *unter* das Ufer greifen müsste (der `deepest`-Term), schwappt mit einer Sinuswelle, deren Phase entlang des Ufers voranschreitet, und jedes Texel jittert seine Reichweite durch einen festen Hash (`grain`) plus eine langsame Blasen-Sinuswelle. Die Wellenhöhe stupst die Kante, sodass der Schaum mit der Dünung atmet.

```wgsl
// (pack_hashCell as in W8; pack_valueNoiseSlope's family not needed here)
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
// 0-1 through a cycle that runs a whole number of times an hour, so the
// timer's hourly wrap never jumps (bloxdSeconds() wraps at 3600 s).
fn pack_hourCycle(cyclesPerHour: f32, offset: f32) -> f32 {
    let hour = (bloxdSeconds() % 3600.0) / 3600.0;
    return fract(hour * floor(cyclesPerHour) + offset);
}

const packBlockTexels = 8.0;
const packFoamWidth = 0.7;        // blocks out from the shore
const packFoamSolid = 0.45;       // solid this share, then fading
const packFoamGrain = 0.3;        // each texel's reach varies by
const packFoamBubble = 0.08;      // and swings by, each 7.5-15 s
const packFoamLap = 0.15;         // share of width it laps by
const packFoamLapSeconds = 7.0;   // every this many seconds
const packShoreDepth = 0.8;       // bank depth where foam is gone

// Foam on a top texel, by how far its centre is from the shore its eye ray
// meets under water. Models never sit on whole blocks, so get none.
fn pack_shoreFoam(centre: vec3f, behind: vec3f, behindNormal: vec3f,
    waveHeight: f32, texel: vec3i) -> f32 {
    let view = normalize(centre - bloxdEyePosition());
    if (view.y >= 0.0) {
        return 0.0;
    }

    // What's behind is a side at a whole x or z, or the bank's top at a
    // whole y; its facing, unreliable at edges, only breaks ties.
    let below = centre.y - behind.y;
    let off = abs(behind - round(behind));
    let facing = abs(behindNormal);
    let sideX = off.x < 0.05;
    let sideZ = off.z < 0.05;
    let level = off.y < 0.05;
    let bank = level && below < 0.3;
    let side = (sideX || sideZ) && (!level || max(facing.x, facing.z) > 0.9);
    if (!bank && !side) {
        return 0.0;
    }

    // The side's plane; for the bank's top, its edge's: the nearer of the
    // whole x and z.
    let alongX = select(sideX && (!sideZ || facing.x >= facing.z),
        off.x <= off.z, bank);
    let reach = select(abs(centre.z - round(behind.z)),
        abs(centre.x - round(behind.x)), alongX);
    let across = max(select(abs(view.z), abs(view.x), alongX), 1e-4);
    let along = select(abs(view.x), abs(view.z), alongX);
    let gap = reach * max(along / across, 1.0);

    // Fades by how deep the ray from the texel's far side meets the side,
    // gone by packShoreDepth, so no ray reaches under the bank to the floor.
    let deepest = (reach + 0.5 / packBlockTexels) * -view.y / across;
    let shown = saturate(1.0 - deepest / packShoreDepth);

    // The band laps in and out, a little later further along the shore, and
    // each texel's reach has a fixed grain and bubbles on their own cycles.
    let random = pack_hashCell(texel + vec3i(0, 77, 0));
    let world = (vec3f(texel) + 0.5) / packBlockTexels;
    let lapCycle = pack_hourCycle(3600.0 / packFoamLapSeconds, 0.0);
    let lap = 1.0
        + packFoamLap * sin(bloxdTau * lapCycle + (world.x + world.z) * 0.6);
    let band = packFoamWidth * lap;
    let bubbleCycle = pack_hourCycle(240.0 + random.y * 240.0, random.z);
    let bubble = sin(bloxdTau * bubbleCycle);
    let edge = gap + (random.x - 0.5) * packFoamGrain + bubble * packFoamBubble
        - waveHeight * 0.05;
    return (1.0 - smoothstep(band * packFoamSolid, band, edge)) * shown;
}

// Wiring it in (surface hook; the light hook mixes FOAM_COLOUR by water.foam).
const packFoamOpacity = 0.9;
const packFoamColour = vec3f(0.93, 0.97, 1.0);
var<private> packFoam: f32 = 0.0;

fn bloxdLiquidSurface(s: BloxdSurfaceIn) -> BloxdSurface {
    var out = bloxdDefaultSurface(s);
    #ifdef BLOXD_SCENE_DEPTH
    if (!s.flags.emissive && normalize(s.normal).y >= 0.5) {
        let behind = bloxdOpaqueBehind();
        if (behind.hit) {
            // The facing of what's behind, from its slope across the screen.
            // Sign-independent: only abs() is ever used (see the note below).
            let across = cross(dpdx(behind.position), dpdy(behind.position));
            let behindNormal = across / max(length(across), 1e-12);
            let normal = normalize(s.normal);
            let centre = s.position;   // (the texel centre: see W8)
            let inside = floor(s.position * packBlockTexels - normal * 0.5);
            let texel = vec3i(inside)
                + bloxdRenderOffset() * i32(packBlockTexels);
            packFoam = pack_shoreFoam(centre, behind.position, behindNormal,
                0.0, texel);
            #ifdef BLOXD_ALPHA
            out.alpha = clamp(max(out.alpha,
                packFoam * packFoamOpacity), 0.0, 1.0);
            #endif
        }
    }
    #endif
    return out;
}
```

**Randnotiz zur Normalen aus Ableitungen.** `cross(dpdx(p), dpdy(p))` rekonstruiert die Normale der Fläche dahinter — aber der Analyzer der Engine **flippt `dpdy`** (Screen-y zeigt nach unten), sodass das Kreuzprodukt in die Fläche hinein statt aus ihr heraus zeigen kann. Das Referenz-Pack benutzt nur seinen *absoluten* Wert (Tie-Breaking in der Klassifikation). Brauchst du eine vorzeichenbehaftete Ausrichtung, flippe mit `select(n, -n, dot(n, vec3f(0.0, 1.0, 0.0)) < 0.0)` auf Geometrie mit bekanntem „Oben“ — oder lass es bleiben: `abs()` hat dem Referenz-Pack gereicht. Berechne es außerdem **vor jedem frühen `return`**, den emissiven eingeschlossen: Ableitungen lesen die Werte benachbarter Pixel, und eine Helper-Invocation, die früh zurückkehrt, bevor sie `behind` berechnet, hinterlässt Schrott in der geteilten Ableitung der Quad.

**Warum `hourCycle`?** `bloxdSeconds()` wrapped bei 3600. Eine an rohen Sekunden hängende Lap-Sinuswelle springt einmal pro Stunde; an `fract(hour · floor(cyclesPerHour))` hängend läuft sie *exakt* eine ganze Zahl von Zyklen pro Stunde, sodass der Wrap unsichtbar ist. (Muster und Alternativen: [Mathe-Tricks](math.md).)

**Tuning.** `packFoamWidth` 0.4–1.5 Blöcke; `packFoamSolid` 0.3–0.6 formt die Kante (fester Kern, schneller Auslauf). `packFoamGrain` 0.3 heißt, dass die Reichweite eines Texels um ±0.15 Blöcke variiert — erhöhe es für steinige Ufer. `packShoreDepth` kleiner (0.5) zieht Schaum von steilen Böschungen herunter.

**Fehler und Abhilfen.** Schaum folgt der *Kamera* statt dem Ufer: Du hast Render-Positionen für `centre` benutzt, aber Welt-Texel für den Hash — mische die Bezugsrahmen, und das Ufer wackelt; sei konsistent (Render-Positionen für Geometrie, Welt-Texel für Hashes ist die funktionierende Mischung). Schaum unter Booten/Spielern: Sie sind Models — `behind` ist das Terrain hinter ihnen, Schaum scheint also durch; akzeptabel. Schaum umringt Inseln in gleichmäßiger Breite: Das ist der Punkt — das *Band* ist gleichmäßig, sein Korn nicht; erhöhe `packFoamGrain`/`packFoamBubble`.

## W12. Die Übergabe von Surface → Light

**Was es bewirkt.** Die gesamte Analyse des Surface-Hooks — Schichten, gekräuselte Normale, Dicke, Schaum, Glints — an den Light-Hook übergeben, der **im selben Fragment** danach läuft, ohne irgendetwas neu zu berechnen.

**Mathematisches Prinzip.** Beide Hooks sind in denselben Fragment-Shader gepfropft: der Surface-Hook mitten im Shader (vor der Fog-Mischung), der Light-Hook am Ende ([Hook-Aufruf-Interna](../internals/hook-invocation.md)). Ein `var<private>` auf Modul-Ebene (in WGSL mit null initialisiert), das der Surface-Hook schreibt, ist deshalb für denselben Fragment vom Light-Hook lesbar. Bedingte Felder (`#ifdef`) innerhalb des Structs halten die Strict- und die Feature-aus-Varianten kompilierbar.

```wgsl
// ---- helpers: hash + noise (W1), layers + normal (W3-W4) ----
fn pack_hash2(cell: vec2f) -> f32 {
    var p3 = fract(cell.xyx * 0.1031);
    p3 = p3 + dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
}
fn pack_valueNoiseSlope(position: vec2f) -> vec3f {
    let i = floor(position);
    let f = fract(position);
    let w = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
    let dw = 30.0 * f * f * (f * (f - 2.0) + 1.0);
    let a = pack_hash2(i);
    let b = pack_hash2(i + vec2f(1.0, 0.0));
    let c = pack_hash2(i + vec2f(0.0, 1.0));
    let d = pack_hash2(i + vec2f(1.0, 1.0));
    let k = a - b - c + d;
    let value = a + (b - a) * w.x + (c - a) * w.y + k * w.x * w.y;
    return vec3f(value, dw * vec2f(b - a + k * w.y, c - a + k * w.x));
}
// PCG3D, for the shore foam's per-texel random.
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

const packWindAngle = 45.0;
const packFlowSpeed = 1.5;
const packWaveSpeed = 0.65;
const packChopFlow = 0.5;
const packWaveTilt = 0.06;
const packDriftTilt = 0.09;
const packChopTilt = 0.018;
const packFoamWidth = 0.7;
const packFoamSolid = 0.45;
const packFoamGrain = 0.3;
const packFoamBubble = 0.08;
const packFoamLap = 0.15;
const packFoamLapSeconds = 7.0;
const packShoreDepth = 0.8;

struct PackWaterLayers {
    waves: vec3f,
    rough: f32,
    drift: vec3f,
    chop: vec3f,
}
fn pack_layers(world: vec2f, time: f32) -> PackWaterLayers {
    let wind = vec2f(cos(radians(packWindAngle)), sin(radians(packWindAngle)));
    let rough = pack_valueNoiseSlope(world * 0.07
        + vec2f(time * 0.03, -time * 0.02));
    let drift = pack_valueNoiseSlope(world * 0.55
        + vec2f(time * 0.15, -time * 0.11));
    let carried = world + wind * (packFlowSpeed * packChopFlow * time);
    let chop = pack_valueNoiseSlope(carried * 2.4
        + vec2f(time * 0.7, time * 0.45));
    let t = time * packWaveSpeed;
    let swirl = pack_valueNoiseSlope(world * 0.28 + vec2f(t * 0.035, t * 0.03)).yz;
    let warped = world + vec2f(-swirl.y, swirl.x) * 0.84 + wind * (t * 0.035);
    let flowing = warped + wind * (packFlowSpeed * time);
    let phase = dot(flowing, wind) * 1.4 + t * 1.35;
    let waves = vec3f(sin(phase) * 0.38, wind * (cos(phase) * 0.38 * 1.4));
    return PackWaterLayers(waves, rough.x,
        vec3f(drift.x, drift.yz * 0.55), vec3f(chop.x, chop.yz * 2.4));
}
fn pack_rippleNormal(normal: vec3f, layers: PackWaterLayers) -> vec3f {
    if (normal.y < 0.5) {
        return normal;
    }
    let gusts = 0.65 + 0.7 * layers.rough;
    let tilt = (layers.waves.yz * packWaveTilt + layers.chop.yz * packChopTilt)
        * gusts + layers.drift.yz * packDriftTilt;
    return normalize(vec3f(tilt.x, 1.0, tilt.y));
}
// Shore foam (W11, abridged: full version above).
fn pack_shoreFoam(centre: vec3f, behind: vec3f, behindNormal: vec3f,
    waveHeight: f32, texel: vec3i) -> f32 {
    let view = normalize(centre - bloxdEyePosition());
    if (view.y >= 0.0) {
        return 0.0;
    }
    let off = abs(behind - round(behind));
    let facing = abs(behindNormal);
    let sideX = off.x < 0.05;
    let sideZ = off.z < 0.05;
    let level = off.y < 0.05;
    let bank = level && (centre.y - behind.y) < 0.3;
    let side = (sideX || sideZ) && (!level || max(facing.x, facing.z) > 0.9);
    if (!bank && !side) {
        return 0.0;
    }
    let alongX = select(sideX && (!sideZ || facing.x >= facing.z),
        off.x <= off.z, bank);
    let reach = select(abs(centre.z - round(behind.z)),
        abs(centre.x - round(behind.x)), alongX);
    let across = max(select(abs(view.z), abs(view.x), alongX), 1e-4);
    let along = select(abs(view.x), abs(view.z), alongX);
    let gap = reach * max(along / across, 1.0);
    let deepest = (reach + 0.5 / 8.0) * -view.y / across;
    let shown = saturate(1.0 - deepest / packShoreDepth);
    let random = pack_hashCell(texel + vec3i(0, 77, 0));
    let lapCycle = pack_hourCycle(3600.0 / packFoamLapSeconds, 0.0);
    let band = packFoamWidth
        * (1.0 + packFoamLap * sin(bloxdTau * lapCycle));
    let bubbleCycle = pack_hourCycle(240.0 + random.y * 240.0, random.z);
    let edge = gap + (random.x - 0.5) * packFoamGrain
        + sin(bloxdTau * bubbleCycle) * packFoamBubble - waveHeight * 0.05;
    return (1.0 - smoothstep(band * packFoamSolid, band, edge)) * shown;
}

const packReflectivity = 0.6;

// What the surface hook leaves the light hook.
struct PackWaterSurface {
    layers: PackWaterLayers,
    centre: vec3f,    // of the fragment's texel
    toEye: vec3f,     // from there
    rippled: vec3f,   // the normal, tilted by the layers
    thickness: f32,   // of the water the eye looks through
    foam: f32,        // with BLOXD_SCENE_DEPTH, else 0
    sheen: f32,
}
var<private> packWater: PackWaterSurface;

const packBlockTexels = 8.0;

// The centre of the texel a point on a face is in, on the face's plane.
fn pack_texelCentre(position: vec3f, normal: vec3f) -> vec3f {
    let texel = floor(position * packBlockTexels - normal * 0.5);
    let centre = (texel + 0.5) / packBlockTexels;
    return centre - normal * dot(centre - position, normal);
}

fn bloxdLiquidSurface(s: BloxdSurfaceIn) -> BloxdSurface {
    var out = bloxdDefaultSurface(s);
    #ifdef BLOXD_SCENE_DEPTH
    // Before any return, as derivatives read neighbouring pixels: helper
    // invocations must reach this line too (see the W11 caveat).
    let behind = bloxdOpaqueBehind();
    let across = cross(dpdx(behind.position), dpdy(behind.position));
    let behindNormal = across / max(length(across), 1e-12);
    #endif
    if (s.flags.emissive) {
        return out;
    }
    let normal = normalize(s.normal);
    let top = normal.y >= 0.5;
    let centre = pack_texelCentre(s.position, normal);
    let world = centre + vec3f(bloxdRenderOffset());

    var layers = PackWaterLayers(vec3f(0.0), 0.0, vec3f(0.0), vec3f(0.0));
    if (top) {
        layers = pack_layers(world.xz, bloxdSeconds() % 3600.0);
    }
    let eye = bloxdEyePosition();
    #ifdef BLOXD_SCENE_DEPTH
    let through = behind.distance - length(eye - s.position);
    let depth = select(through, s.position.y - behind.position.y, top);
    let thickness = select(64.0, max(depth, 0.0), behind.hit);
    var foam = 0.0;
    if (top && behind.hit) {
        let inside = floor(s.position * packBlockTexels - normal * 0.5);
        let texel = vec3i(inside)
            + bloxdRenderOffset() * i32(packBlockTexels);
        foam = pack_shoreFoam(centre, behind.position, behindNormal,
            layers.waves.x, texel);
    }
    #else
    let thickness = 3.0;
    let foam = 0.0;
    #endif
    let toEye = normalize(eye - centre);
    let rippled = pack_rippleNormal(normal, layers);
    packWater = PackWaterSurface(layers, centre, toEye, rippled,
        thickness, foam, 0.0);
    out.colour = s.colour;
    #ifdef BLOXD_ALPHA
    out.alpha = mix(0.45, 0.82, 1.0 - exp(-thickness * 0.6));
    #ifdef BLOXD_SCENE_DEPTH
    out.alpha = clamp(max(out.alpha, foam * 0.9), 0.0, 1.0);
    #endif
    #endif
    return out;
}

const packFoamColour = vec3f(0.93, 0.97, 1.0);

fn bloxdLiquidLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight {
    if (l.flags.emissive) {
        // Glowing liquids (lava) light themselves: plain solid lighting.
        return bloxdDefaultLight(s, l);
    }
    var out = bloxdDefaultLight(s, l);
    // Almost fully fogged: the game's colour will do.
    if (1.0 - l.fogAlpha < 0.02) {
        return out;
    }
    // Only on faces seen from outside the water.
    if (dot(normalize(l.normal), packWater.toEye) > 0.0) {
        let n = packWater.rippled;
        let mirrored = reflect(-packWater.toEye, n);
        out.colour = out.colour * 0.9 + mirrored * 0.1 * packReflectivity;
        #ifdef BLOXD_SCENE_DEPTH
        out.colour = mix(out.colour, packFoamColour, packWater.foam);
        #endif
    }
    return out;
}
```

**Regeln der Übergabe.**
- Der Light-Hook läuft *für denselben Fragment* nach dem Surface-Hook — nimm das nie über Fragmente oder Draws hinweg an.
- `var<private>` startet genullt: Ein Pack, dessen Variante den Surface-Hook nicht hat (oder vor dem Schreiben früh zurückkehrt), liest trotzdem saubere Nullen.
- Schreibe das Struct **vor** jedem frühen Return, sonst können Helper-Invocations späterer Fragmente Ableitungen vergiften (die Randnotiz in W11) und dein eigener Light-Hook liest alte Nullen.
- Bedingte Felder: Wrappe zusätzliche Felder exakt so in `#ifdef`, wie es die Structs der Engine selbst tun ([Präprozessor](../api/preprocessor.md)).

**Fehler und Abhilfen.** Werte aus dem vorherigen Frame flackern: Du hast die globale Variable in einem Zweig geschrieben, der nicht für jedes Fragment läuft — schreibe bei jedem Aufruf einen vollen Default. Wasser von innen weiß: Die Außen-Prüfung `dot(normal, toEye) > 0` ist für deine Normalen-Konvention invertiert.

## Tuning-Tabelle (Referenzwerte, keine Standards)

Die Wasser-Konstanten des Referenz-Packs — jeder Wert ist die *Entscheidung* dieses Packs, mit seinem funktionierenden Bereich aufgelistet, damit du für eigenen Himmel und eigenen Wind neu abstimmen kannst, statt sie blind zu übernehmen:

| Konstante | Referenz | Bereich | Steuert |
|---|---|---|---|
| `WAVE_SPEED` / `FLOW_SPEED` | 0.65 / 1.5 | 0.3–1.2 / 0.5–3 | Animationsrate / windabwärts Strömen (Blöcke/s) |
| `WAVE_TILT` / `DRIFT_TILT` / `CHOP_TILT` | 0.06 / 0.09 / 0.018 | 0.03–0.15 | Normalen-Neigung pro Schicht |
| `WIND_ANGLE` / `WIND_STRENGTH` | 45° / 0.66 | 0–360° / 0–1 | Windrichtung / Ring- + Schaum-Skalierung |
| `RING_STRENGTH` | 0.35 | 0–1 | Ring-Amplitude |
| `REFLECTIVITY` | 0.6 | 0.3–0.9 | Anteil des gespiegelten Himmels in der Mischung |
| `SUN_GLINT` | 0.5 | 0.2–1.0 | Glint-Keulen |
| `TEXEL_GLINT_SHARE` / `TEXEL_GLINT_FOCUS` / `TEXEL_GLINT_ALPHA` | 0.3 / 450 / 0.6 | 0.15–0.5 / 300–700 / 0.3–0.8 | spärlich glintende Texel / ihre Breite / die Opazität, die sie addieren |
| `SHALLOW_TINT` / `DEEP_TINT` / `DEEPENING` | siehe W10 | — | Absorptionsfarben und -rate |
| `SHALLOW_ALPHA` / `DEEP_ALPHA` / `GRAZING_ALPHA` | 0.45 / 0.82 / 0.5 | — | Opazität, Tiefe und Streifwinkel |
| `WHITECAP_STRENGTH` / `CREST_GLOW_STRENGTH` / `DRIFT_FOAM_STRENGTH` | 0.08 / 0.5 / 0.32 | 0–0.3 / 0–1 / 0–0.6 | die W9-Schichten |
| `FOAM_WIDTH` / `FOAM_SOLID` / `FOAM_GRAIN` / `FOAM_BUBBLE` / `FOAM_LAP` | siehe W11 | — | das Uferband |

## Performance-Hinweise

- Das vollständige System kostet **keine Textur-Lesungen**: 4 Hashes pro Noise-Steigung × ~6 Steigungen + 6 Sinus pro Fragment. Zur messungsfreien Empfehlung des Referenz-Packs: Liefere zuerst die Dünung und einen Glint aus; füge Schichten hinzu und miss erneut ([Performance](../guides/performance.md)).
- Nach Distanz schalten: Der Funkel-Term des Referenz-Packs blendet von 24→70 Blöcken aus (`near`); tu dasselbe mit Ringen und Texel-Glints.
- Der `fogAlpha`-Early-Out im Light-Hook überspringt das gesamte Shading, wenn der Fog bereits gewonnen hat — nahezu kostenloses Horizontwasser.
- `#ifdef`-Feature-Schalter (`SPARKLES`, `RINGS`, …) sind Autoren-Schalter für *dich*: Sie ändern, welches Pack du auslieferst, nicht die Laufzeitkosten eines Packs (jede Schalterstellung ist ein anderes kompiliertes Pack).

## Verwandte Seiten

- [Wasser natürlich aussehen lassen](../guides/water.md) — die Fresnel-/Glint-Grundlagen, auf denen diese Seite aufbaut
- [Flüssigkeiten](liquids.md) — einfache Ganzteich-Effekte
- [Mathe-Tricks](math.md) — die Hashes, Noise und Zyklen, die hier benutzt werden
- [Pack-Architektur](../guides/architecture.md) — die Übergabe von Surface zu Light im Kontext
- [Rezepte für Himmel, Sonne und Mond](sky.md) — den Himmel, den deine private Spiegelung nachahmt
