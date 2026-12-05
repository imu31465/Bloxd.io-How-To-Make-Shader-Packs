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

Die letzte Zeile ist das Bit-Idiom, das einen Hash in eine Zahl verwandelt: `v >> vec3u(8)` behält die oberen 24 Bits jedes Kanals (genug Streuung, schon lawinenartig gemischt), und `/ 16777216.0` — also ÷2²⁴ — bildet sie auf 0–1 ab.

### Ein Hash, viele Ströme: gesalzene Zellen

Die drei Zufallswerte eines `hashCell`-Aufrufs sind unabhängig *voneinander*, aber zwei Effekte, die **dieselbe Zelle** hashen, bekämen *dieselben* drei Werte — das Texel, das glitzert, würde immer im selben Augenblick schäumen. Die Lösung ist das Salt-Idiom des Referenzpakets: Gib jedem Effekt seinen eigenen festen Offset und hashe die gesalzene Zelle. **Eine Hash-Funktion, so viele unabhängige Zufallsströme, wie du brauchst:**

```wgsl
let glint = pack_hashCell(texel + vec3i(5, 0, 37));      // Wasser: Texel-Glitzer
let foam  = pack_hashCell(texel + vec3i(0, 77, 0));      // Uferschaum-Körnung
let white = pack_hashCell(texel + vec3i(0, 1048576, 0)).x; // ein 4. Wert für Eis
```

Jeder **verschiedene ganzzahlige Offset** ergibt einen unkorrelierten Strom: PCG3D ist ein Permutations-Hash, verschiedene Integer-Eingaben lawinen unabhängig — das Referenzpaket nutzt kleine Offsets (5, 0, 37) und (0, 77, 0) genauso unbesorgt wie einen weiten. Ein weiter Offset wie (0, 1048576, 0) ("ein Texel weit oben") ist Gürtel und Hosenträger: Er kann nie mit einer echten Nachbarzelle kollidieren, die ein anderer Effekt hashen könnte, und liest sich im Quelltext als Absicht. Was du *nicht* tun darfst: ein Salt für zwei Effekte wiederzuverwenden — genau die Kollision, die das Idiom verhindern soll.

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

## select(): der ternäre Operator, den WGSL nicht hat

WGSL hat **keinen `?:`-Operator**. Jedes "dieser Wert hängt von einer Bedingung ab" ist ein `select()`, und die Argumentreihenfolge ist der Klassiker-Bug — **der Falsch-Wert kommt zuerst**:

```wgsl
select(falseValue, trueValue, condition)   // = Bedingung ? trueValue : falseValue
```

```wgsl
// Die Sonnenrichtung, nachts die des Mondes (genau gegenüber) — ohne Verzweigung.
let halfway = toEye + select(sun, -sun, moon);
```

Die Skalarform ersetzt einen ternären Operator. Die **Vektorform ist eine Auswahl pro Komponente**, und dort verdient sie sich ihr Geld:

```wgsl
// Jede Achse schreitet mit ihrem eigenen Vorzeichen — eine Zeile für vier Verzweigungskombinationen.
let forward = delta > vec2f(0.0);                    // vec2<bool>
let texelStep = select(vec2f(-1.0), vec2f(1.0), forward);
// texelStep.x = delta.x > 0 ? 1 : -1, unabhängig von texelStep.y
```

Das ist der Schritt eines Texel-für-Texel-Marsches ([Wolken-Rezepte C7](clouds.md)): die nächste Kante in x oder in z überschreiten, jede Achse entscheidet für sich. In GLSL würdest du zwei ternäre Operatoren oder eine if-Kette schreiben; `select` erledigt den ganzen Vektor in einem Ausdruck. Weitere Formen aus dem Referenzpaket:

```wgsl
select(through, depth, top)        // Oberseite ? Fall zum Grund : entlang des Augenstrahls
select(0.0, fade, share < 1.0)     // Wolkenbedeckung: 0, außer wirklich Wolke
select(byDay, byNight, moonward)   // Glanzfarbe der Sonne, oder die des Mondes
select(1.0, unshadowed, smoothstep(0.0, 0.25, facing))  // Ehrlichkeits-Klausel
```

**Warum verzweigungsfrei zählt**, ist nicht Geschwindigkeit (kurze Verzweigungen werden ohnehin eingeebnet): `select` *liest sich als Wert*. Eine aus verschachtelten `select`s gebaute Farbe ist ein Ausdruck pro Größe — kein `var`, das eine if-Kette entlanggeschrieben wird, kein Durchfallen, keine Reihenfolge, die verrutscht — deshalb bleibt im Referenzpakt eine ganze Shading-Pipeline lesbar. Bedingungen setzen sich normal zusammen (`select(a, b, c1 && c2)`).

**Kleingedrucktes.** Die Bedingung muss `bool` sein (oder `vecN<bool>` passend zur Länge der Operanden — keine implizite numerische Wahrheit), beide Werte müssen denselben Typ haben, und es gibt keine Mehrwege-Form — eine Wahl unter N Werten ist eine Kette aus zweiwertigen `select`s oder ein über ein `i32` indiziertes Array.

## Wo die Mathematik rundet: f32(), i32() und Ausdrucksform

Zwei Fakten über Fließkomma-WGSL bestimmen, wo eine Rechnung rundet, und das Referenzpakt kommentiert beide ausdrücklich ("only set how the maths rounds" — zweimal).

**1. Const-Ausdrücke runden einmal, am Ende.** Arithmetik zwischen Literalen in einem `const`-Initialisierer wird in WGSLs AbstractFloat ausgewertet — idealen reellen Zahlen — und das Ergebnis wird dort, wo der Wert materialisiert, einmal auf f32 gerundet. Dieselbe Arithmetik auf **Laufzeitwerten** rundet **bei jeder Operation**. Deshalb können `const X = 0.1 * 0.7;` (die idealen Reellen exakt multipliziert, einmal gerundet) und `let x = a * 0.7;` mit `a` als `f32(0.1)` (beide Operanden schon gerundet, die Multiplikation rundet erneut) um ein letztes Bit auseinanderliegen. Ein explizites `f32(...)` setzt die Grenze — der Wert wird *am Cast* zur 32-Bit-Float, und alles drumherum ist eindeutige f32-Arithmetik. Das Referenzpakt setzt Casts um seine Einstellungen, wo sie in Ausdrücke einfließen, und kommentiert die Absicht zweimal — "bestimmt nur, wie die Mathematik rundet":

```wgsl
let height = f32(RING_STRENGTH) * 0.04 * (0.6 + 0.4 * f32(WIND_STRENGTH));
let gain = 1.0 + blue * (f32(COOL_GAIN) - 1.0);
```

**2. f32-Arithmetik ist nicht assoziativ.** Zwei algebraisch gleiche Ausdrücke runden unterschiedlich: das Referenzpakt berechnet den Auswärtsvektor eines Rings als `away = world - source` mit `source = world + lean * 9.0` — *nicht* als das äquivalente `-lean * 9.0` — und merkt an, dass die Wahl nur das Runden betrifft. Auf dem langen Weg findet jede Subtraktion zwischen Werten statt, die schon so gerundet sind wie der Rest der Funktion.

**Faustregeln.**

- Runden festlegen (`f32(K)` früh), wo ein Wert in eine **Entscheidung** fließt — eine `step`/`smoothstep`-Schwelle, eine Hash-Eingabe, ein exakter Vergleich. ULP-Differenzen können dort ein Texel kippen lassen; in Farbmathematik zeigen sie sich nie.
- `i32(x)` **schneidet gegen null ab** — richtig für "wie viele ganze Texel" (`i32(ahead)`), falsch, wenn Negatives abrunden soll (vorher `floor`).
- Ganzzahlige Operanden müssen zusammenpassen: das Referenzpakt schreibt `bloxdRenderOffset() * i32(BLOCK_TEXELS)` — `vec3i × i32`, nicht `vec3i × f32`.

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
