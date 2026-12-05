# Recetas de agua

> API objetivo: 5 · Estado: Analyzed (técnicas extraídas del pack de referencia "Ultra", `preset_ultra`; cada bloque de código pasa un validador WGSL en las 8 variantes — aún sin verificar en el dispositivo)

Todo en esta página es **pseudo render**: esta API no puede muestrear el color de la escena, así que no hay reflexión en espacio de pantalla ni refracción. Lo que un pack *sí* puede hacer es construir una superficie en movimiento a partir de olas por capas con **gradientes analíticos**, reflejar un color de cielo privado a lo largo del rayo reflejado, colocar **destellos estables en texels fijos** y — donde llega la lectura de profundidad exclusiva de líquidos `bloxdOpaqueBehind()` — tender **espuma de orilla a lo largo del borde del agua**. Lo básico (fresnel, un tren de olas, un primer destello) está en [Hacer que el agua parezca natural](../guides/water.md); los efectos simples de estanque entero están en [Recetas de líquidos](liquids.md). Esta página es el sistema completo.

El pack de referencia reparte su agua entre varios archivos fuente (`waves.wgsl` para la superficie, `water.wgsl` para el sombreado, `foam.wgsl` para la orilla). Ese reparto es solo de tiempo de autoría — ver [Arquitectura del pack](../guides/architecture.md) para cómo se relaciona la división en módulos con el pack de archivo único que lee el cargador.

## El sistema de capas de un vistazo

| Capa | Escala | Velocidad | Alimenta | Peso de inclinación |
|---|---|---|---|---|
| **Olas** (4 marejadas + 2 ondulaciones) | 0.85–24 rad/bloque | ×1 flujo | destellos, brillo de crestas, borreguillos, lambeo de la espuma | la más fuerte |
| **Rough** | 0.07 | muy lenta | dónde se reúnen las ondulaciones y los borreguillos (rachas) | — |
| **Drift** | 0.55 | lenta | manchas de espuma a la deriva | media |
| **Chop** | 2.4 | rápida | grano de la espuma, inclinación fina de la ondulación | fina |

Cada capa es una llamada al mismo ruido de valor con gradiente analítico (o a la suma de olas), así que toda la superficie cuesta un puñado de evaluaciones de hash por fragmento — ninguna lectura de textura en absoluto.

## W1. Hash, ruido de valor y su gradiente analítico

**Qué consigue.** Ruido 2D suave *y* su pendiente exacta, a partir de cuatro valores de hash — la pendiente es lo que inclina el agua más adelante, así que nunca diferenciamos el ruido numéricamente.

**Principio matemático.** Un hash da un valor aleatorio pero estable por celda entera (el *Hash without Sine* de Dave Hoskins — sin trigonometría, así que sin pérdida de precisión en coordenadas grandes). El ruido de valor interpola los cuatro hashes de las esquinas de una celda. Con el easing **quíntico** `w(f) = f³(f(6f−15)+10)` la interpolación es dos veces diferenciable, y su derivada `w'(f) = 30f²(f(f−2)+1)` es exacta — así que el gradiente del ruido sale de los mismos cuatro hashes gratis. Es el gemelo del lado del pack del `bloxdValueNoise2dSlope` del motor (que lee la textura de ruido y se repite cada 256): haz el tuyo propio cuando quieras tu propia escala, o el *mismo* hash alimentando varios efectos.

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

**Hooks.** Surface o light — los helpers son matemática pura, invocables en cualquier parte (incluido el horneado de la textura de nubes, que prohíbe los accesores pero no la aritmética).

**Fallos y soluciones.** Cremalleras de rejilla visibles significan que el easing perdió suavidad — recaíste en la `w` cúbica mientras seguías leyendo la pendiente; usa el par quíntico de arriba. Un ruido que se *desliza* al volar lejos del spawn significa que hasheaste posiciones de render — convierte primero con `bloxdWorldPosition()`.

## W2. Marejadas viajeras, deformadas para que ninguna cresta avance recta

**Qué consigue.** Cuatro trenes de marejada alrededor de una dirección de viento más dos ondulaciones finas, cada uno un seno viajero cuya **pendiente a lo largo de x y z del mundo es analítica** — y el dominio de todo el patrón deformado por ruido, de modo que las crestas se curvan y vagan en lugar de gobernar líneas rectas hasta el horizonte.

**Principio matemático.** Una ola es `sin(dot(world, heading)·frequency + t·speed)·height`; diferenciar la fase da el vector de pendiente `heading·cos(phase)·height·frequency`, que la función devuelve junto con la altura. Sumar trenes a varias frecuencias y direcciones construye un patrón de interferencia. La **deformación de dominio** desplaza el punto de muestreo por la *perpendicular de la pendiente de un ruido lento* (`vec2f(-s.y, s.x)`) antes de evaluar las olas, así que las crestas se curvan con el ruido; sumar el viento por el tiempo hace que todo el campo fluya a favor del viento.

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

**Ajuste.** `packWindAngle` fija la dirección alrededor de la cual se dispersa cada tren — de 0° a 360°. Las cuatro alturas (0.38 / 0.26 / 0.16 / 0.10 en la referencia) son una serie decreciente: mantén más o menos la mitad por tren o la interferencia se vuelve papilla. Las frecuencias 1.4→3.5 reparten las marejadas; las dos ondulaciones a 17.5 / 24 solo inclinan (W4), así que mantén sus alturas diminutas (≤ 0.02) o la superficie zumba.

**Fallos y soluciones.** Líneas de cresta rectas hasta el horizonte: la deformación es demasiado débil — sube el par `0.84`/`1.1`, o alimenta `bend` con una pendiente de ruido real como hace W3. Olas que se *trasladan* visiblemente como una textura en scroll: duplicaste la advección del viento — la referencia fluye solo vía `flowing`; sumar el viento también a `warped` lo duplicaría.

**Rendimiento.** Seis senos/cosenos más una pendiente de ruido (cuatro hashes) por fragmento; ninguna lectura de textura. Bastante barato para móvil con este conteo — corta los dos trenes de ondulación más allá de ~70 bloques si hace falta.

## W3. Las cuatro capas: rough, drift y chop alrededor de las marejadas

**Qué consigue.** Un struct que lleva todo lo que las recetas posteriores necesitan: la suma de marejadas, más tres capas de ruido a escalas y velocidades distintas — *rough* (dónde se reúnen las ondulaciones), *drift* (manchas de espuma lentas), *chop* (grano fino arrastrado con las olas).

**Principio matemático.** Cada capa es el mismo `pack_valueNoiseSlope` a su propia escala, advectado a su propia velocidad (drift más lento que las marejadas, chop arrastrado *con* ellas sumando `wind × time` al punto de muestreo — advección, no animación). El struct mantiene valor y pendiente juntos para que la normal (W4) y las recetas de espuma (W9, W11) lean una sola evaluación.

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

**Ajuste.** Los multiplicadores de escala (0.07 / 0.55 / 2.4) fijan el tamaño de las manchas en bloques — las manchas de rough unos 14 bloques de ancho, el chop alrededor de medio bloque. Las re-escalas de pendiente (`0.55`, `2.4`) deshacen la regla de la cadena del multiplicador de escala, manteniendo fuerzas de inclinación comparables; cámbialas solo junto con las escalas.

## W4. Normales de ondulación: inclinar la superficie según sus capas

**Qué consigue.** La normal de la cara superior plana, inclinada por las pendientes de capas sumadas — el paso que convierte alturas en geometría iluminable.

**Principio matemático.** Para un campo de altura h(x,z), la normal de la superficie es `normalize(vec3f(-dh/dx, 1, -dh/dz))`. La referencia pliega el signo en sus pesos de inclinación y suma las pendientes de las capas con fuerzas por capa, escaladas por **rachas** — el valor de la capa rough — así que el mismo chop está vivo en las manchas rough y tranquilo entre ellas. Los laterales (`normal.y < 0.5`) quedan intactos.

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

**Ajuste.** Los tres pesos de inclinación son el dial de *todo* el aspecto: `packWaveTilt` 0.03–0.10 se lee de calma a brisa; más allá de 0.15 los destellos (W7) se rompen en ruido. El rango de rachas `0.65 + 0.7·rough` va de 0.65 en calma a 1.35 animado.

**Fallos y soluciones.** Dirección de ola y franja de destello desalineadas: deformaste el dominio pero no los destellos, o cambiaste `packWindAngle` en un solo sitio — el viento debe ser la misma constante en todas partes. "Estática" brillante que no se mueve con el agua: construiste la normal a partir de *valores* (diferencias finitas) en lugar de pendientes — vuelve al gradiente analítico de W1.

## W5. Anillos que se expanden

**Qué consigue.** Ondulaciones concéntricas que se expanden desde unas pocas fuentes que a su vez vagan — gotas de lluvia, o peces, sin los peces.

**Principio matemático.** Un anillo es `sin(radius·3.5 − time·4.2) · exp(−radius·0.35)`: un seno que viaja hacia fuera amortiguado por la distancia. Cada fuente se sienta en `world + lean·9`, donde `lean` es — otra vez — la *pendiente* de un ruido lento, así que el punto de emisión deriva. La contribución del anillo a la superficie es radial: la pendiente a lo largo del rayo `normalize(world − source)` por la derivada del anillo; la suma sobre tres fuentes se añade a la normal de ondulación (W4) dentro del hook light.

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

**Ajuste.** `radius·3.5` es la longitud de onda del anillo en bloques (≈1.8); `time·4.2` la velocidad de expansión (≈0.7 anillos/s); `exp(−radius·0.35)` mata un anillo a ~10 bloques. La semilla `f32(i)·17.3` escalona las fases de las tres fuentes.

**Rendimiento.** Un bucle de tres, una pendiente de ruido dentro: más o menos el coste de la deformación de W2. Córtalo por distancia si hace falta.

## W6. Un cielo privado para que el agua lo refleje

**Qué consigue.** Un color de reflexión calculado a partir de tres constantes y el sol — cenit arriba, horizonte abajo, noche tras el anochecer, una banda cálida al atardecer y un halo alrededor del sol — mucho más barato que llamar a `bloxdSky()` por fragmento, y ajustable con independencia del cielo del juego.

**Principio matemático.** La altura del rayo reflejado `direction.y` (acotada 0–1, luego `pow ·0.6` para ensanchar la banda del horizonte) mezcla horizonte con cenit. La porción de atardecer viene de la elevación del sol — `golden(height)` alcanza su pico justo sobre el horizonte — y un halo de dos términos (`pow(d, 8)·0.45 + pow(d, 64)·0.6`) aproxima la aureola ancha más el núcleo brillante alrededor de `dot(direction, sun)`.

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

**Cuándo preferir `bloxdSky()`.** La función real sigue el cielo actual del juego (incluido el repintado que de él haga otro pack); el cielo privado de arriba es más barato, estable, y deja que el humor del agua difiera del del cielo. Ambos son reflexiones de *color* — ninguno puede reflejar terreno, jugadores o nubes; no hay color de escena que muestrear. Dilo con nosotros: **sin SSR**.

**Dos señales de día, dos cometidos.** Fíjate en que el cielo de arriba — y todo efecto del mundo espejo aguas abajo (color de destello, brillo de crestas, color de borregillos y espuma) — corre sobre `dayBySun(sun)`, la **altura del sol**, mientras el pipeline de iluminación ([Recetas de iluminación L1](lighting.md)) corre sobre `daylight(light)`, la **luminancia del color del cielo**. La referencia lo dice explícitamente ("Sky, glints, glow and foam here go by the sun, not daylight()"). La regla:

- **`daylight()`** responde "cuánta luz tiene el mundo de este fragmento" — lee `skyLightColour`, así que se atenúa en sombra, sigue a cielos personalizados y funciona incluso en mundos sin sol. Todo lo que *ilumina* — el grading, la luz de bloque, el derrame — lo quiere.
- **`dayBySun()`** responde "dónde está el sol en el cielo" — es igual para todos los fragmentos, porque un reflejo describe la *escena que ve el espejo*, no la luz propia del fragmento. Un estanque a media sombra no debe reflejar dos cielos distintos; su cielo, sus destellos y el color de su espuma siguen al único sol.
- Solo se encuentran en la **visibilidad**: el `skyLight` del fragmento sigue decidiendo si el efecto aparece (`mix(0.2, 1.0, skyLight)` sobre el cielo espejado, `open` sobre el brillo) — el espejo se oscurece en sombra, pero jamás *cambia de escena*.

**Ajuste.** Las tres constantes de cielo son las del pack de referencia, no las del juego — emparéjalas con tus recetas de cielo ([Recetas de cielo, sol y luna](sky.md)) o desplázalas a propósito (agua más fría bajo un cielo cálido se lee como "profunda"). El `pow(direction.y, 0.6)` ensancha la banda del horizonte; 0.45–0.8.

## W7. Destellos de sol y luna

**Qué consigue.** La franja brillante donde el sol (o, de noche, la luna) se refleja en la superficie ondulada: un **lóbulo agudo** sobre las normales inclinadas y un **lóbulo suave** a su alrededor — más el relevo día/noche, el tinte y un tope de altura para que el destello conserve su color cuando el sol sube.

**Principio matemático.** Especular de semivector sobre la normal *ondulada*: `facing = dot(rippled, normalize(toEye + toLight))`, luego `pow(facing, 400)·8` (agudo) + `pow(facing, 48)·0.2` (suave). La luna está exactamente enfrente del sol (`-sun` — el motor la coloca ahí), y su destello es una fracción (`MOON_GLINT`) en su propio color. La referencia limita la altura a la que evalúa el *tinte* a `GLINT_SUN_HEIGHT` para que los soles bajos se vuelvan dorados sin que toda la franja se torne naranja al mediodía; la luz de destello por encima de 1 se mezcla hacia el blanco, no se gradúa a dorado.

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

**Ajuste.** El exponente 400 ≈ un sol de unos pocos grados sobre agua suavemente inclinada; bájalo (240–300) con una inclinación de ola más fuerte, o la franja se hace trizas. La ganancia aguda `·8` es la que lo hace *destellar* en lugar de resplandecer — páréala con el lóbulo suave `0.2`. `packMoonGlint` 0.3–0.8.

**Fallos y soluciones.** El destello sobrevive a plena fuerza en cuevas/noche: te saltaste `reaching` (luz de cielo × sombra). El estanque entero se ilumina al mediodía: el lóbulo `pow(along, 48)` es demasiado ancho — baja su ganancia a 0.1. Franja dorada al mediodía: pasaste `sun.y` sin tope a `pack_sunColour`.

## W8. Chispas y destellos en texels fijos

**Qué consigue.** El camino de chispas de un sol bajo sobre el agua: solo **una fracción fija de los texels** se enciende (elegida por un hash estable en el mundo, así que no se arrastran al mover la cámara), el resto del camino del sol sigue siendo agua — más una purpurina a corta distancia desde los picos de un ruido a la deriva.

**Principio matemático.** Tres ideas se apilan. (1) **Identidad de texel**: la rejilla de texels de una cara tiene 8 texels por bloque (`BLOCK_TEXELS`); `floor(position·8 − normal·0.5)` es el texel *justo dentro de la cara* — el `−normal·0.5` evita saltos de borde entre los hashes de dos texels — y sumar `renderOffset·8` lo hace estable en el mundo. (2) **Un hash 3D** (PCG3D, ver [Trucos matemáticos](math.md)) convierte la coordenada del texel en valores aleatorios; `step(1 − share, random)` elige a los ganadores dispersos. (3) **El semivector sobre la normal ondulada** decide si un texel ganador mira a la luz; evaluar en el **centro del texel** hace que el texel entero se encienda o apague como uno, que es lo que se lee como "texels que destellan" en lugar de shimmer.

El centro del texel es la posición ajustada proyectada de vuelta al plano de la cara: `centre − normal·dot(centre − position, normal)`.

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

**Ajuste.** `packTexelGlintShare` 0.15–0.5: por debajo de 0.15 el camino se oscurece, por encima de 0.5 se vuelve una mancha. `packTexelGlintFocus` 300–700 sigue inversamente la inclinación de la ola. El desplazamiento `+31.0` del segundo ruido de chispas desacopla los hashes de las dos capas; la rotación (`turned`) evita que se alineen.

**Fallos y soluciones.** Los destellos se arrastran o se intercambian al mover la cámara: hasheaste coordenadas de texel de *render* sin sumar `bloxdRenderOffset()·8`. Destellos con shimmer por píxel dentro de un texel: evaluaste `facing` en la posición del fragmento en lugar del centro del texel. Chispas por todas partes al mediodía: el umbral `smoothstep(0.70, 0.88, …)` está haciendo el trabajo — súbelo.

## W9. Brillo de crestas, borreguillos y espuma a la deriva

**Qué consigue.** Tres capas de "aquí el agua misma es blanca": luz de sol *a través* de las copas de las olas (un resplandor verde azulado), borreguillos en crestas rough altas, y manchas pálidas de espuma a la deriva — todo guiado por las capas de W3, así que se asientan exactamente donde están las olas.

**Principio matemático.** Cada una es un `smoothstep` sobre una mezcla ponderada de valores de capas. El brillo de crestas se guía solo por la altura de la marejada. Los borreguillos mezclan marejada + chop + rough (`0.62 / 0.48 / 0.22`) — la altura de la cresta necesita *energía de varias capas*, por eso las crestas blancas vienen en manchas — más un término de salpicadura más brillante y efímero. La espuma a la deriva mezcla drift + chop + |swell| y se escala por la fuerza del viento; a todas las compuerta la luz de cielo para que ninguna sobreviva sin modular en interiores o de noche (sí mezclan el brillo diurno vía `mix(0.4, 1.05, day)`).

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

**Ajuste.** `packWhitecapStrength` 0.08 es deliberadamente sutil — 0.2 se lee como tormenta; páréalo con un `packWindStrength` más alto. El `vec3f(0.04, 0.30, 0.32)` del brillo de crestas es verde azulado *porque* imita la luz a través de la masa de agua; un tinte blanco se lee como espuma.

**Fallos y soluciones.** Lago entero uniformemente espumoso: el umbral de crestas cayó por debajo del rango de tu mezcla de capas — recentra `smoothstep(0.72, 0.96, …)` sobre lo que `swell·0.62 + chop·0.48 + rough·0.22` realmente alcanza (imprímelo una vez en el color). Espuma en interiores: falta la compuerta `skyLight`.

## W10. Profundidad: absorción, opacidad y el mínimo strict

**Qué consigue.** Agua que se oscurece y se vuelve opaca sobre su suelo real: las plataformas someras siguen verde-cian, los centros profundos se van al azul — usando la lectura de profundidad exclusiva de líquidos. Donde falta `BLOXD_SCENE_DEPTH` (las variantes de terreno nunca la tienen), una profundidad asumida constante mantiene el mismo camino de código.

**Principio matemático.** Absorción Beer–Lambert `1 − exp(−thickness·k)`: la porción de tinte "profundo" crece con cuánta agua atraviesa la mirada del ojo. El grosor viene de `bloxdOpaqueBehind()`: para una cara superior es la caída hasta el suelo (`position.y − behind.position.y`); para un lateral, la distancia restante a lo largo del rayo del ojo (`behind.distance − distance(eye, position)`); un fallo (`behind.hit == false`, cielo detrás) cae a una constante grande. El propio sombreado de esquinas del juego (su AO de vértices en el agua) sobrevive dividiendo fuera el color de agua por defecto: `surface.colour / DEFAULT_WATER` deja un término de sombreado puro con el que multiplicar tus tintes. La opacidad sube con la profundidad (entre dos alphas) y — deliberadamente *no* por fresnel — uniformemente hacia los ángulos rasantes, y los juegos strict nunca reciben agua más transparente que el alpha propio del motor.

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

**La pila de opacidad completa, en el orden de la referencia.** El listado de arriba muestra el núcleo de profundidad; el `bloxdLiquidSurface` publicado compone cinco términos, uno por característica, en un solo lugar: el cuerpo de profundidad (`SHALLOW_ALPHA`→`DEEP_ALPHA` según el grosor) → la mezcla uniforme de rasante → con `SPARKLES` los texels fijos **suman** opacidad (`+ glint.x · TEXEL_GLINT · TEXEL_GLINT_ALPHA` — los texels que destellan se leen como luz *sobre* la superficie, no como una calcomanía debajo, W8) → con `BLOXD_SCENE_DEPTH` la espuma de orilla la **maximiza** (`max(alpha, foam · FOAM_OPACITY)` — la espuma nunca es translúcida, W11) → y solo después el suelo estricto y la sujeción. Sumar y luego maximizar, nunca mezclas anidadas: cada característica aporta exactamente un término y se puede apagar sin tocar a las demás.

**Restricciones.** `bloxdOpaqueBehind()` solo se puede llamar desde los hooks surface/light, y solo donde `BLOXD_SCENE_DEPTH` está definido — siempre las variantes de líquido, nunca terreno. No hay otro buffer de profundidad: sin sombras suaves de terreno-sobre-terreno desde él, sin profundidad de campo.

**Ajuste.** `packDeepening` 0.15–0.35 (0.2 ≈ 63% profundo a 5 bloques). Los dos alphas deben abrazar al propio del juego o el mínimo strict convierte a uno de ellos en mentira; comprueba `s.alpha` en el juego. `packGrazingAlpha` existe porque la opacidad guiada por fresnel convierte el agua lejana en un espejo — un término rasante uniforme se lee más como agua.

**Fallos y soluciones.** Agua negra sobre su suelo: usaste `through` (una distancia) donde una cara superior necesitaba la caída vertical — mantén el `select`. Las orillas sin espuma se ven bien, pero las orillas *bajo* salientes parpadean profundas: ahí `behind.position` es la cara inferior del saliente; el desvanecimiento por profundidad de W11 lo maneja.

## W11. Espuma de orilla

**Qué consigue.** Una banda de burbujas que abraza el borde del agua — siguiendo *la forma de la orilla*, lambeando hacia dentro y hacia fuera, cada texel con su propio grano y ciclo de burbujeo — sin ninguna información sobre la orilla salvo `bloxdOpaqueBehind()`.

**Principio matemático.** El rayo del ojo a través de un texel de agua golpea la superficie opaca de detrás: un **lateral** de bloque (en un x o z enteros), una **cara superior** de orilla (un y entero, justo bajo el agua), o un suelo. Clasificar cuál (desplazamientos de números enteros `abs(behind − round(behind)) < 0.05`, con la normal de la cara de detrás rompiendo los empates) te dice dónde está el plano de la orilla; la distancia del texel a ese plano, **escorada a lo largo del rayo de vista** (`gap = reach · max(along/across, 1)`), es la distancia a la orilla que el ojo realmente ve. Una banda de `smoothstep` sobre ese gap es la espuma; se desvanece donde el rayo tendría que llegar *bajo* la orilla (término `deepest`), lambea con un seno cuya fase avanza a lo largo de la orilla, y cada texel agita su alcance con un hash fijo (`grain`) más un seno lento de burbujas. La altura de la ola empuja el borde para que la espuma respire con la marejada.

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

**La advertencia de la normal por derivadas.** `cross(dpdx(p), dpdy(p))` reconstruye la normal de la cara de detrás — pero el analizador del motor **invertirá `dpdy`** (la y de pantalla apunta hacia abajo), así que el producto vectorial puede apuntar hacia dentro de la cara en lugar de hacia fuera. El pack de referencia solo usa alguna vez su valor *absoluto* (romper empates en la clasificación). Si necesitas un facing con signo, invierte con `select(n, -n, dot(n, vec3f(0.0, 1.0, 0.0)) < 0.0)` sobre geometría de orientación conocida — o no lo hagas: el `abs()` le sirvió bien a la referencia. También calcúlalo **antes de cualquier `return` anticipado**, incluido el de emisivos: las derivadas leen los valores de los píxeles vecinos, y una invocación helper que retorne antes de calcular `behind` deja basura la derivada compartida del quad.

**¿Por qué `hourCycle`?** `bloxdSeconds()` se envuelve en 3600. Un seno de lambeo guiado por segundos crudos salta una vez por hora; guiarlo por `fract(hour · floor(cyclesPerHour))` corre *exactamente* un número entero de ciclos por hora, así que el envolvimiento es invisible. (Patrón y alternativas: [Trucos matemáticos](math.md).)

**Ajuste.** `packFoamWidth` 0.4–1.5 bloques; `packFoamSolid` 0.3–0.6 da forma al borde (núcleo sólido, desvanecimiento rápido). `packFoamGrain` 0.3 significa que el alcance de un texel varía ±0.15 bloques — súbelo para orillas pedregosas. Un `packShoreDepth` menor (0.5) retira la espuma de las orillas empinadas.

**Fallos y soluciones.** La espuma sigue a la *cámara* en lugar de a la orilla: usaste posiciones de render para `centre` pero texels de mundo para el hash — mezcla marcos de referencia y la orilla bambolea; sé consistente (posiciones de render para la geometría, texels de mundo para los hashes, es la mezcla que funciona). Espuma bajo barcos/jugadores: son modelos — `behind` es el terreno de detrás de ellos, así que la espuma se transparenta; aceptable. Espuma rodeando islas a ancho uniforme: ese es el punto — la *banda* es uniforme, su grano no; sube `packFoamGrain`/`packFoamBubble`.

## W12. Entrega de surface → light

**Qué consigue.** Todo el análisis del hook surface — capas, normal ondulada, grosor, espuma, destellos — entregado al hook light, que corre después **en el mismo fragmento**, sin recalcular nada.

**Principio matemático.** Ambos hooks se injertan en el mismo fragment shader: el hook surface a mitad del shader (antes de la mezcla de niebla), el hook light al final ([Internas de la invocación de hooks](../internals/hook-invocation.md)). Un `var<private>` de ámbito de módulo (iniciado a cero en WGSL) escrito por el hook surface es por tanto legible por el hook light de ese mismo fragmento. Los campos condicionales (`#ifdef`) dentro del struct mantienen compilando las variantes strict y de funciones desactivadas.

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

**Reglas de la entrega.**
- El hook light corre después del hook surface *para el mismo fragmento* — nunca lo asumas entre fragmentos o draws.
- `var<private>` empieza a cero: un pack cuya variante carezca del hook surface (o que retorne antes de escribir) sigue leyendo ceros sanos.
- Escribe el struct **antes** de cualquier return anticipado, o las invocaciones helper de fragmentos posteriores pueden envenenar las derivadas (la advertencia de W11) y tu propio hook light lee ceros viejos.
- Campos condicionales: envuelve los campos extra en `#ifdef` exactamente como lo hacen los structs del propio motor ([Preprocesador](../api/preprocessor.md)).

**Fallos y soluciones.** Valores del frame anterior que parpadean: escribiste la global en una rama que no corre para cada fragmento — escribe un default completo en cada llamada. Agua blanca desde dentro: el chequeo de exterior `dot(normal, toEye) > 0` está invertido para tu convención de normales.

## Tabla de ajuste (valores del pack de referencia, no estándares)

Las constantes de agua del pack de referencia — cada valor es la *elección* de ese pack, listado con su rango de trabajo para que puedas reajustarlas a tu propio cielo y viento en lugar de heredarlas a ciegas:

| Constante | Referencia | Rango | Controla |
|---|---|---|---|
| `WAVE_SPEED` / `FLOW_SPEED` | 0.65 / 1.5 | 0.3–1.2 / 0.5–3 | tasa de animación / flujo a favor del viento (bloques/s) |
| `WAVE_TILT` / `DRIFT_TILT` / `CHOP_TILT` | 0.06 / 0.09 / 0.018 | 0.03–0.15 | inclinación de la normal por capa |
| `WIND_ANGLE` / `WIND_STRENGTH` | 45° / 0.66 | 0–360° / 0–1 | dirección del viento / escalado de anillos y espuma |
| `RING_STRENGTH` | 0.35 | 0–1 | amplitud de los anillos |
| `REFLECTIVITY` | 0.6 | 0.3–0.9 | porción del cielo reflejado que se mezcla |
| `SUN_GLINT` | 0.5 | 0.2–1.0 | lóbulos del destello |
| `TEXEL_GLINT_SHARE` / `TEXEL_GLINT_FOCUS` / `TEXEL_GLINT_ALPHA` | 0.3 / 450 / 0.6 | 0.15–0.5 / 300–700 / 0.3–0.8 | texels dispersos que destellan / su anchura / la opacidad que suman |
| `SHALLOW_TINT` / `DEEP_TINT` / `DEEPENING` | ver W10 | — | colores de absorción y tasa |
| `SHALLOW_ALPHA` / `DEEP_ALPHA` / `GRAZING_ALPHA` | 0.45 / 0.82 / 0.5 | — | opacidad, profundidad y ángulo rasante |
| `WHITECAP_STRENGTH` / `CREST_GLOW_STRENGTH` / `DRIFT_FOAM_STRENGTH` | 0.08 / 0.5 / 0.32 | 0–0.3 / 0–1 / 0–0.6 | las capas de W9 |
| `FOAM_WIDTH` / `FOAM_SOLID` / `FOAM_GRAIN` / `FOAM_BUBBLE` / `FOAM_LAP` | ver W11 | — | la banda de orilla |

## Notas de rendimiento

- El sistema completo cuesta **cero lecturas de textura**: 4 hashes por pendiente de ruido × ~6 pendientes + 6 senos por fragmento. Con el consejo sin mediciones de la referencia: publica primero las marejadas y un destello; añade capas y vuelve a medir ([Rendimiento](../guides/performance.md)).
- Corta por distancia: el término de chispas de la referencia se desvanece de 24→70 bloques (`near`); haz lo mismo con los anillos y los destellos por texel.
- El early-out de `fogAlpha` en el hook light se salta todo el sombreado cuando la niebla ya ganó — agua del horizonte casi gratis.
- Los interruptores `#ifdef` de características (`SPARKLES`, `RINGS`, …) son interruptores de autoría para *ti*: cambian qué pack publicas, no el coste en ejecución de un pack (cada posición de interruptor es un pack compilado distinto).

## Relacionado

- [Hacer que el agua parezca natural](../guides/water.md) — lo básico de fresnel/destello sobre lo que construye esta página
- [Recetas de líquidos](liquids.md) — efectos simples de estanque entero
- [Trucos matemáticos](math.md) — los hashes, el ruido y los ciclos usados aquí
- [Arquitectura del pack](../guides/architecture.md) — la entrega surface→light en contexto
- [Recetas de cielo, sol y luna](sky.md) — el cielo que tu espejo privado imita
