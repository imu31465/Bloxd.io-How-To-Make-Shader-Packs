# Mathe-Tricks

> Ziel-API: 5 · Status: Verified (auf die aktuelle API portiert — Prüfung auf dem Gerät empfohlen)

```wgsl
// Smooth quantization of 0..1 (n steps)
fn pack_bands(x: f32, n: f32) -> f32 { return floor(x * n) / n; }

// 2-level threshold (toon shadow): ±0.02 around the threshold makes steps
// let shadow = smoothstep(0.35, 0.37, level);

// 3-level toon
// let b1 = smoothstep(0.20, 0.24, level);
// let b2 = smoothstep(0.55, 0.59, level);
// let toon = 0.45 + 0.05 * b1 + 0.5 * b2;

// Luma (BT.601)
fn pack_luma(c: vec3f) -> f32 { return dot(c, vec3f(0.299, 0.587, 0.114)); }

// Smooth pulse
fn pack_pulse(d: f32, radius: f32) -> f32 {
    return pow(clamp(1.0 - d / radius, 0.0, 1.0), 2.0);
}

// Triangle wave (0..1..0)
fn pack_triangle(x: f32) -> f32 { return abs(fract(x) * 2.0 - 1.0); }

// Seconds → "slow phase" (for effects that ignore the 3600 s wrap)
// let phase = t * 0.15;
```

## Stabile Zufallswerte und Noise

Die Engine bringt acht Noise-Funktionen mit ([Funktionen](../api/functions.md)), die ihre Noise-Textur lesen. Zwei Situationen verlangen trotzdem **packseitige** Hashes und Noise: Du willst eine Skala, die die 256er-Periode der Textur nicht sauber abdeckt, oder — der üblichere Grund — du brauchst *dieselben* Zufallswerte, die mehrere Effekte speisen (ein Texel, das glintet, ist dasselbe Texel, das Schaum trägt). Dies sind die Bausteine des Referenz-Packs, alles validierte packseitige Mathematik:

### Hash without Sine (2D, ein Wert)

Dave Hoskins’ Hash ([shadertoy.com/view/4djSRW](https://www.shadertoy.com/view/4djSRW)). Keine Trigonometrie, deshalb behält er seine Eigenschaften bei großen Koordinaten — der klassische `fract(sin(dot(...)))`-Hash verliert sie.

```wgsl
// One random value in 0-1 per 2D point.
fn pack_hash2(cell: vec2f) -> f32 {
    var p3 = fract(cell.xyx * 0.1031);
    p3 = p3 + dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
}
```

### PCG3D (3D, drei Werte)

Aus Jarzynski und Olano, *Hash Functions for GPU Rendering* (JCGT 2020). Drei Zufallswerte pro ganzzahliger **Zelle** — das Arbeitspferd für „dieses Texel wählt sein eigenes Verhalten“: Glint-Anteil, Zyklusphase, Schaumkorn. Füttere es mit *ganzzahligen* Zellen (`vec3i`); der Bitcast ist der springende Punkt.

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
```

Brauchst du einen **vierten** unabhängigen Wert aus derselben Zelle? Hashe eine weit entfernte Zelle: `pack_hashCell(cell + vec3i(0, 1048576, 0)).x`. Der Offset ist beliebig, aber er muss groß sein — kleine Offsets korrelieren mit dem Basis-Hash.

### Value-Noise und sein analytischer Gradient

Value-Noise interpoliert die vier Eck-Hashes einer Zelle. Mit **quintischem** Easing ist die Interpolation zweimal differenzierbar und die Ableitung exakt, sodass die Steigung der Noise aus denselben vier Hashes fällt — keine endlichen Differenzen, keine zusätzlichen Textur-Lesungen. `(Wert, d/dx, d/dy)`-Tripel sind es, die Wasser kippen ([Rezepte für Wasser](water.md)) und Wellendomänen warpen.

```wgsl
// One random value in 0-1 per 2D point.
fn pack_hash2(cell: vec2f) -> f32 {
    var p3 = fract(cell.xyx * 0.1031);
    p3 = p3 + dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
}

// Value noise in 0-1, cubic ease (smooth enough for looks).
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
// Bilinear form: a + (b-a)wx + (c-a)wy + k·wx·wy, k = a-b-c+d, so
// d/dx = w'x·(b - a + k·wy) and d/dy = w'y·(c - a + k·wx).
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
```

Die Engine-Funktion `bloxdValueNoise2dSlope` liefert dieselbe `(value, slope)`-Gestalt aus der Noise-Textur — bevoruge sie, wenn dir ihre 256er-Periode und Quantisierung passen; schreib deine eigene (wie oben), wenn mehrere Effekte denselben Hash teilen müssen oder du eine beliebige Skala brauchst. **Domain-Warping** — den Abtastpunkt um die Steigung eines anderen Noises zu verschieben, bevor ausgewertet wird — macht gerade Bänder zu wandernden; ausgearbeitete Beispiele in [Rezepte für Wasser W2](water.md).

## Wrap-sichere Zyklen auf dem Stunden-Timer

`bloxdSeconds()` wrappt alle 3600 Sekunden. Animiere direkt daraus, und dein Effekt springt einmal pro Stunde. Die Lösung: **exakt eine ganze Zahl von Zyklen pro Stunde** laufen lassen, sodass der Wrap zwischen zwei Zyklen fällt:

```wgsl
// 0-1 through a cycle that repeats floor(cyclesPerHour) times an hour.
fn pack_hourCycle(cyclesPerHour: f32, offset: f32) -> f32 {
    let hour = (bloxdSeconds() % 3600.0) / 3600.0;
    return fract(hour * floor(cyclesPerHour) + offset);
}
// 7-second lapping: pack_hourCycle(3600.0 / 7.0, 0.0)
// Per-texel 5-10 s glint cycle: pack_hourCycle(360.0 + random.x * 360.0, random.y)
```

Das `floor` ist entscheidend: Eine nicht-ganzzahlige Zyklenzahl lässt an der Stundengrenze einen Teilzyklus übrig — ein kleinerer Sprung, immer noch ein Sprung. Der Offset (etwa ein Zufallswert pro Texel) staffelt die Phasen, sodass nichts im Gleichschritt blinkt. ([Animationsrezepte](animation.md) behandeln den Wrap selbst; Zyklen, die *unbedingt* nicht-ganzzahlig sein müssen, sollten `bloxdSeconds()` lesen und die Naht akzeptieren — oder, wenn sie „Tageszeit“ meinen, von `bloxdSunDirection()` getrieben werden.)

## Luminanz: zwei Standards, eine Entscheidung

```wgsl
// BT.601 — the older video standard (what most shader examples use)
fn pack_luma601(c: vec3f) -> f32 { return dot(c, vec3f(0.299, 0.587, 0.114)); }
// BT.709 — relative luminance, the perceptually-current one (the reference pack's)
fn pack_luma709(c: vec3f) -> f32 { return dot(c, vec3f(0.2126, 0.7152, 0.0722)); }
```

Für Sättigungs- und Belichtungsarbeit nimm 709 (das ist, was „Luminanz“ in der Farbmetrik bedeutet); 601 genügt für alles, was nur „ungefähr wie hell“ wissen muss. Der Unterschied ist klein, aber systematisch — entscheide dich pro Pack für einen, damit deine Grades einander nicht widersprechen.

## Spitzenkanal

```wgsl
fn pack_peak(c: vec3f) -> f32 { return max(c.r, max(c.g, c.b)); }
```

Der hellste Kanal. Benutze ihn (nicht die Luminanz), wo immer die Frage lautet: *„Kann das heller werden, ohne zu clippen?“* — Opazitäts-Untergrenzen, Weißung (`mix(colour, vec3f(pack_peak(colour)), amount)` entsättigt *hin zum eigenen Maximum* und liest sich als blass statt als weiß) und das Soft Clipping unten.

## Soft Clip: sanft über 1 hinaus, den Farbton behaltend

Ein hartes `clamp` macht überhelle Glints zu flachen farbigen Flecken. Ein Soft Clip skaliert die **gesamte Farbe** herunter, sobald ihr Maximum einen Knee überschreitet, und führt sie auf einer Hyperbel Richtung 1 — die Kanäle behalten ihre Verhältnisse, der Farbton überlebt:

```wgsl
fn pack_peak(c: vec3f) -> f32 { return max(c.r, max(c.g, c.b)); }

fn pack_softClip(colour: vec3f, knee: f32) -> vec3f {
    let top = pack_peak(colour);
    if (top <= knee) {
        return colour;
    }
    let room = 1.0 - knee;
    let squeezed = knee + room * (1.0 - 1.0 / (1.0 + (top - knee) / room));
    return colour * (squeezed / top);
}
```

`knee` 0.85–0.95: wo das Abflachen beginnt. Werte weit jenseits von 1 (ein Glint von 8) kommen auf ~1 herunter, ohne je zu einem rein weißen Rechteck zu erstarren. Dies ist die „Tone-Map“-Hälfte eines Grades; die Sättigungs-/Mittenton-Hälfte steht in den [Lichtrezepten](lighting.md).

## Verwandte Seiten

- [Funktionen](../api/functions.md) — die acht Noise-Funktionen der Engine
- [Rezepte für Wasser](water.md) — Noise-Steigungen, Warping und Hashes bei der Arbeit
- [Rezepte für Eis](ice.md) — Hashes pro Texel und Glint-Zyklen
- [Animationsrezepte](animation.md) — der 3600-s-Wrap und andere Zeit-Fakten
