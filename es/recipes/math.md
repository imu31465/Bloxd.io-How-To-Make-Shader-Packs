# Trucos matemáticos

> API objetivo: 5 · Estado: Verified (portado a la API actual — se recomienda reverificar en el dispositivo)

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

## Aleatoriedad y ruido estables

El motor trae ocho funciones de ruido ([Funciones](../api/functions.md)) que leen su textura de ruido. Dos situaciones aún piden hash y ruido **del lado del pack**: quieres una escala que el periodo de 256 de la textura no cubre limpiamente, o — la razón habitual — necesitas *los mismos* valores aleatorios alimentando varios efectos (el texel que destella es el mismo texel que hace espuma). Estos son los bloques de construcción del pack de referencia, toda matemática del lado del pack y validada:

### Hash without Sine (2D, un valor)

El hash de Dave Hoskins ([shadertoy.com/view/4djSRW](https://www.shadertoy.com/view/4djSRW)). Sin trigonometría, así que conserva sus propiedades en coordenadas grandes — el hash clásico `fract(sin(dot(...)))` las pierde.

```wgsl
// One random value in 0-1 per 2D point.
fn pack_hash2(cell: vec2f) -> f32 {
    var p3 = fract(cell.xyx * 0.1031);
    p3 = p3 + dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
}
```

### PCG3D (3D, tres valores)

De Jarzynski y Olano, *Hash Functions for GPU Rendering* (JCGT 2020). Tres valores aleatorios por **celda** de números enteros — el caballo de batalla para "este texel elige su propio comportamiento": fracción de destello, fase de ciclo, grano de espuma. Aliméntalo con celdas *enteras* (`vec3i`); el bitcast es toda la gracia.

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

La última línea es el modismo de bits que convierte un hash en un número: `v >> vec3u(8)` conserva los 24 bits superiores de cada canal (dispersión suficiente, ya avalanchados), y `/ 16777216.0` — es decir, ÷2²⁴ — los lleva a 0–1.

### Un hash, muchos flujos: celdas con sal

Los tres aleatorios de una llamada a `hashCell` son independientes *entre sí*, pero dos efectos que hasheen **la misma celda** recibirían *los mismos* tres valores: el texel que destella espumaría siempre en el mismo instante. La solución es el modismo de sal del paquete de referencia: dale a cada efecto su propio desplazamiento fijo y hashea la celda salada. **Una función hash, tantos flujos aleatorios independientes como necesites:**

```wgsl
let glint = pack_hashCell(texel + vec3i(5, 0, 37));      // destellos del texel de agua
let foam  = pack_hashCell(texel + vec3i(0, 77, 0));      // grano de la espuma de orilla
let white = pack_hashCell(texel + vec3i(0, 1048576, 0)).x; // un 4.º valor para el hielo
```

Cualquier **desplazamiento entero distinto** produce un flujo decorrelacionado: PCG3D es un hash de permutación, así que entradas enteras distintas se avalanchan de forma independiente — la referencia sala con desplazamientos pequeños (5, 0, 37) y (0, 77, 0) con la misma despreocupación que con uno lejano. Un desplazamiento lejano como (0, 1048576, 0) ("un texel muy arriba") es por si acaso: nunca puede chocar con una celda vecina real que otro efecto pudiera hashear, y en el código fuente se lee como intencional. Lo que *no* debes hacer es reutilizar una sal para dos efectos — esa es justo la colisión que el modismo existe para prevenir.

### Ruido de valor y su gradiente analítico

El ruido de valor interpola los cuatro hashes de las esquinas de una celda. Con el easing **quíntico** la interpolación es dos veces diferenciable y la derivada es exacta, así que la pendiente del ruido sale de los mismos cuatro hashes — sin diferencias finitas, sin lecturas de textura extra. Las tríadas `(valor, d/dx, d/dy)` son las que inclinan el agua ([Recetas de agua](water.md)) y deforman los dominios de olas.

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

El `bloxdValueNoise2dSlope` del motor da la misma forma `(valor, pendiente)` desde la textura de ruido — prefírelo cuando su periodo de 256 y su cuantización te sirvan; haz el tuyo (como arriba) cuando varios efectos deban compartir un hash, o cuando necesites una escala arbitraria. La **deformación de dominio** — desplazar el punto de muestreo por la pendiente de otro ruido antes de evaluar — convierte bandas rectas en bandas que vagan; ejemplos trabajados en [Recetas de agua W2](water.md).

## select(): el operador ternario que WGSL no tiene

WGSL **no tiene operador `?:`**. Cada "este valor depende de una condición" es un `select()`, y su orden de argumentos es el error clásico — **el valor falso va primero**:

```wgsl
select(falseValue, trueValue, condition)   // = ¿condición ? trueValue : falseValue
```

```wgsl
// La dirección del sol, o la de la luna de noche (exactamente opuesta) — sin ramas.
let halfway = toEye + select(sun, -sun, moon);
```

La forma escalar sustituye a un ternario. La **forma vectorial es una selección por componente**, y ahí es donde se gana la vida:

```wgsl
// Cada eje avanza con su propio signo — una línea para cuatro combinaciones de ramas.
let forward = delta > vec2f(0.0);                    // vec2<bool>
let texelStep = select(vec2f(-1.0), vec2f(1.0), forward);
// texelStep.x = delta.x > 0 ? 1 : -1, con independencia de texelStep.y
```

Ese es el paso de una marcha texel a texel ([Recetas de nubes C7](clouds.md)): cruzar la siguiente arista en x o en z, decidiendo cada eje por su cuenta. En GLSL escribirías dos ternarios o una cadena de ifs; `select` resuelve el vector entero en una expresión. Más formas del paquete de referencia:

```wgsl
select(through, depth, top)        // ¿cara superior ? caída al fondo : a lo largo del rayo
select(0.0, fade, share < 1.0)     // cobertura nubosa: 0 salvo que de verdad haya nube
select(byDay, byNight, moonward)   // color de destello del sol, o el de la luna
select(1.0, unshadowed, smoothstep(0.0, 0.25, facing))  // mezcla de la cláusula de honestidad
```

**Por qué importa no ramificar** no es la velocidad (las ramas cortas se aplanan igual): `select` *se lee como un valor*. Un color construido con `select`s anidados es una expresión por cantidad — sin un `var` mutado a lo largo de una cadena de ifs, sin caídas, sin nada que se desordene — y por eso el paquete de referencia mantiene legible un pipeline de shading entero. Las condiciones se componen con normalidad (`select(a, b, c1 && c2)`).

**Letra pequeña.** La condición debe ser `bool` (o `vecN<bool>` acorde a la longitud de los operandos — nada de verdad numérica implícita); ambos valores deben tener el mismo tipo; y no hay forma multivía — elegir entre N valores es una cadena de `select` de dos vías, o un array indexado por un `i32`.

## Dónde redondea la matemática: f32(), i32() y la forma de la expresión

Dos hechos del WGSL de coma flotante deciden dónde redondea un cálculo, y el paquete de referencia comenta ambos a propósito ("only set how the maths rounds" — dos veces).

**1. Las expresiones const redondean una vez, al final.** La aritmética entre literales en un inicializador `const` se evalúa en el AbstractFloat de WGSL — reales ideales — y el resultado se redondea a f32 una sola vez, donde el valor se materializa. La misma aritmética sobre **valores de tiempo de ejecución** redondea **en cada operación**. Por eso `const X = 0.1 * 0.7;` (los reales ideales multiplicados con exactitud, redondeado una vez) y `let x = a * 0.7;` con `a` cargando los bits de `f32(0.1)` (ambos operandos ya redondeados, la multiplicación redondea otra vez) pueden diferir en el último bit. Un `f32(...)` explícito fija la frontera — el valor pasa a float de 32 bits *en la conversión*, y todo lo que lo rodea es aritmética f32 sin ambigüedad. La referencia envuelve sus ajustes en conversiones donde entran en expresiones, y comenta la intención dos veces — "solo decide cómo redondea la matemática":

```wgsl
let height = f32(RING_STRENGTH) * 0.04 * (0.6 + 0.4 * f32(WIND_STRENGTH));
let gain = 1.0 + blue * (f32(COOL_GAIN) - 1.0);
```

**2. La aritmética f32 no es asociativa.** Dos expresiones algebraicamente iguales redondean distinto: la referencia calcula el vector hacia fuera de un anillo como `away = world - source` con `source = world + lean * 9.0` — *no* como el equivalente `-lean * 9.0` — y anota que la elección solo afecta al redondeo. Por el camino largo, cada resta ocurre entre valores ya redondeados igual que el resto de la función.

**Reglas prácticas.**

- Fija el redondeo (`f32(K)` pronto) donde un valor alimente una **decisión** — un umbral de `step`/`smoothstep`, una entrada de hash, una comparación exacta. Allí una diferencia de ULP puede voltear un texel; en matemática de color nunca se nota.
- `i32(x)` **trunca hacia cero** — correcto para «cuántos texels enteros» (`i32(ahead)`), incorrecto cuando los negativos deben redondear hacia abajo (`floor` primero).
- Los operandos enteros deben cuadrar: la referencia escribe `bloxdRenderOffset() * i32(BLOCK_TEXELS)` — `vec3i × i32`, no `vec3i × f32`.

## Ciclos sin saltos en el temporizador horario

`bloxdSeconds()` se envuelve cada 3600 segundos. Anima directo desde él y tu efecto salta una vez por hora. El arreglo: corre **exactamente un número entero de ciclos por hora**, para que el envolvimiento caiga entre ciclos:

```wgsl
// 0-1 through a cycle that repeats floor(cyclesPerHour) times an hour.
fn pack_hourCycle(cyclesPerHour: f32, offset: f32) -> f32 {
    let hour = (bloxdSeconds() % 3600.0) / 3600.0;
    return fract(hour * floor(cyclesPerHour) + offset);
}
// 7-second lapping: pack_hourCycle(3600.0 / 7.0, 0.0)
// Per-texel 5-10 s glint cycle: pack_hourCycle(360.0 + random.x * 360.0, random.y)
```

El `floor` importa: un conteo de ciclos no entero deja un ciclo parcial en el borde de la hora — un salto menor, pero salto. El desplazamiento (un aleatorio por texel, digamos) escalona las fases para que nada parpadee al unísono. ([Recetas de animación](animation.md) cubre el envolvimiento en sí; los ciclos que *deben* ser no enteros deberían leer `bloxdSeconds()` y aceptar la costura, o guiarse por `bloxdSunDirection()` cuando significan "hora del día".)

## Luminancia: dos estándares, una decisión

```wgsl
// BT.601 — the older video standard (what most shader examples use)
fn pack_luma601(c: vec3f) -> f32 { return dot(c, vec3f(0.299, 0.587, 0.114)); }
// BT.709 — relative luminance, the perceptually-current one (the reference pack's)
fn pack_luma709(c: vec3f) -> f32 { return dot(c, vec3f(0.2126, 0.7152, 0.0722)); }
```

Para el trabajo de saturación y exposición prefiere 709 (es lo que "luminancia" significa en ciencia del color); 601 sirve para cualquier cosa que solo necesite "más o menos cuán brillante". La diferencia es pequeña pero sistemática — elige una por pack para que tus gradings no se contradigan entre sí.

## Canal pico

```wgsl
fn pack_peak(c: vec3f) -> f32 { return max(c.r, max(c.g, c.b)); }
```

El canal más brillante. Úsalo (no la luma) dondequiera que la pregunta sea *"¿puede esto hacerse más brillante sin recortar?"* — suelos de opacidad, blanqueo (`mix(colour, vec3f(pack_peak(colour)), amount)` desatura *hacia* su propio pico, leyéndose pálido en lugar de blanco), y el soft clip de abajo.

## Soft clip: pasar de 1 con suavidad conservando el tono

Un `clamp` duro convierte los destellos sobreluminosos en manchas planas de color. Un soft clip escala el **color entero** hacia abajo cuando su pico pasa de una rodilla, alisándolo hacia 1 a lo largo de una hipérbola — así los canales conservan sus proporciones y el tono sobrevive:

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

`knee` 0.85–0.95: dónde empieza el alisado. Los valores muy por encima de 1 (un destello de 8) bajan a ~1 sin aplanarse jamás a un rectángulo blanco puro. Esta es la mitad de "tone map" de un grading; la mitad de saturación/tonos medios está en [Recetas de iluminación](lighting.md).

## Relacionado

- [Funciones](../api/functions.md) — las ocho funciones de ruido del motor
- [Recetas de agua](water.md) — pendientes de ruido, deformación y hashes en acción
- [Recetas de hielo](ice.md) — hash por texel y ciclos de trabajo
- [Recetas de animación](animation.md) — el envolvimiento de 3600 s y otros hechos del tiempo
