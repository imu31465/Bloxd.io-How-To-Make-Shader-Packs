# Recetas de cielo, sol y luna

> API objetivo: 5 · Estado: Analyzed (escrito contra la cabecera v5; cada bloque de código pasa un validador WGSL en las 8 variantes y se renderizó en un entorno WebGPU offline — aún sin verificar en el dispositivo)

El hook Sky pinta el color del cielo terrestre, y ese es el único lienzo que te da el cielo. El sol, la luna y las estrellas del motor **no tienen hooks**: son vallas (billboards) con textura que el motor dibuja *después* de tu color de cielo, por encima de la niebla. Lo que un pack *sí* puede hacer es doble, y juntos los dos palancas bastan para remodelar todo el cielo:

1. **Pintar sobre el cielo** — `bloxdSkyLight` emite un color por píxel, con `sky.direction`, los ajustes de cielo del juego y las opacidades de sol/luna/estrellas como entradas ([el hook Sky](../api/hooks.md)).
2. **Fijar la cobertura de nubes** — `bloxdSetCloudCover(cover)` por píxel (solo el hook Sky). El motor dibuja las estrellas, el sol y la luna *"según la parte que quede despejada"*, así que con cover 1 los esconde ahí: detrás de tus nubes, un horizonte pintado, o el sol de reemplazo que estás a punto de dibujar.

Para saber qué dibuja el motor y en qué orden, lee primero [El sol y la luna](../internals/sun-and-moon.md). Las recetas de nubes viven en su propia página: [Nubes](clouds.md).

## Ocultar el sol nativo (el truco clave)

```wgsl
// Un vector "derecha" estable, perpendicular a la dirección del sol.
fn pack_sunRight(sunDir: vec3f) -> vec3f {
    let up = select(vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), abs(sunDir.y) < 0.99);
    return normalize(cross(up, sunDir));
}

// Semiancho angular del sol nativo: un plano billboard de 1x1, al 12% de su
// distancia de ancho. atan(0.12 / 2) = 0.0599.
const packSunHalfWidth = 0.0599;

// Cobertura que oculta el sol nativo: la valla es un cuadrado de semiancho
// packSunHalfWidth, así que sus esquinas quedan a sqrt(2) x eso. Un disco de
// ~1.05 x ese radio, con suavizado, cubre cualquier orientación del cuadrado.
fn pack_hideSunCover(u: f32, v: f32) -> f32 {
    let r = length(vec2f(u, v)) / (packSunHalfWidth * 1.4142);
    return 1.0 - smoothstep(1.03, 1.15, r);
}
```

El patrón que comparten todas las recetas de formas de abajo: calcula el desplazamiento angular `(u, v)` de este píxel respecto al sol, oculta la valla nativa detrás de un disco de cobertura, y luego pinta tu propia forma en el color de cielo en el mismo sitio. Multiplica todo por `sky.sunOpacity` para que tu sol siga la visibilidad día/noche del juego, y protege con que `bloxdSunDirection()` no sea cero.

## S1. Un tinte cálido (el repintado de una línea)

La base: parte de `bloxdDefaultSkyLight` y tinta. Todo lo que sigue son variaciones de esto.

```wgsl
fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    var out = bloxdDefaultSkyLight(sky);
    let warm = 1.0 - smoothstep(0.35, 0.0, sky.direction.y);   // más fuerte junto al horizonte
    out.colour = mix(out.colour, out.colour * vec3f(1.04, 0.94, 0.86), warm * 0.5);
    return out;
}
```

> El cielo por defecto es un modelo de dispersión estilo Preetham que lee `luminance` / `turbidity` / `rayleigh` / `tint`. Sobrescribir `colour` lo reemplaza todo; el pequeño disco solar del propio por defecto (medio grado, parte del color del cielo — no la valla) desaparece con él salvo que partas de `bloxdDefaultSkyLight`.

## S2. Un sol de rombo

El clásico efecto de "vi un pack que lo hacía": el sol cuadrado del motor reemplazado por un rombo. Ocultar y luego pintar.

```wgsl
// Un vector "derecha" estable, perpendicular a la dirección del sol.
fn pack_sunRight(sunDir: vec3f) -> vec3f {
    let up = select(vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), abs(sunDir.y) < 0.99);
    return normalize(cross(up, sunDir));
}

// Semiancho angular del sol nativo (atan(0.12 / 2)).
const packSunHalfWidth = 0.0599;

// Cobertura que oculta el sol nativo tras un disco opaco sobre sus esquinas.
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
        // Desplazamientos angulares desde el centro del sol, en radianes.
        let u = dot(sky.direction, right);
        let v = dot(sky.direction, trueUp);

        // 1. Oculta la valla del sol nativo detrás de la forma que pintamos.
        bloxdSetCloudCover(pack_hideSunCover(u, v));

        // 2. Pinta el reemplazo: un rombo |u| + |v| < 1 (en semianchos).
        let d = (abs(u) + abs(v)) / packSunHalfWidth;
        let diamond = 1.0 - smoothstep(0.86, 1.0, d);
        // Un borde cálido justo dentro del filo.
        let rim = smoothstep(0.55, 0.86, d) * diamond;
        let sunColour = mix(vec3f(1.00, 0.99, 0.92), vec3f(1.00, 0.82, 0.45), rim);
        out.colour = mix(out.colour, sunColour, diamond * sky.sunOpacity);
    }
    return out;
}
```

La misma estructura con `packMoonHalfWidth = 0.0500` y `-bloxdSunDirection()` reemplaza la luna (ver S5).

## S3. Una librería de formas

Cambia la máscara — el resto de S2 sigue igual. Las distancias van en semianchos nativos (1.0 = el semiancho del sol nativo); cada máscara devuelve 1 dentro y 0 fuera, con el filo suavizado.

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

// Una estrella de cuatro puntas: un rombo cuyas puntas llegan más lejos que su cintura.
fn pack_shapeStar4(u: f32, v: f32, tip: f32, waist: f32) -> f32 {
    let d = (abs(u) + abs(v)) / mix(waist, tip, abs(abs(v) - abs(u)) / max(abs(u) + abs(v), 1e-5));
    return 1.0 - smoothstep(0.86, 1.0, d);
}
```

## S4. Halo y color

Un halo solo cuesta un smoothstep sobre el ángulo al sol, y el color puede depender de la altura solar para lograr un sol bajo y anaranjado.

```wgsl
fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    var out = bloxdDefaultSkyLight(sky);
    let sunLen = length(bloxdSunDirection());
    if (sunLen > 0.0 && sky.sunOpacity > 0.0) {
        let sunDir = bloxdSunDirection() / sunLen;
        let angle = acos(clamp(dot(sky.direction, sunDir), -1.0, 1.0));

        let halo = pow(1.0 - smoothstep(0.0, 0.5, angle), 2.0);       // ancho, suave
        let core = pow(1.0 - smoothstep(0.0, 0.09, angle), 1.5);      // núcleo cerrado
        let glow = (halo * 0.35 + core * 0.65) * sky.sunOpacity;
        // Más anaranjado cuanto más roza el horizonte el sol.
        let lowness = 1.0 - clamp(sunDir.y * 3.0, 0.0, 1.0);
        let glowColour = mix(vec3f(1.00, 0.95, 0.80), vec3f(1.00, 0.55, 0.25), lowness);
        out.colour += glow * glowColour * (1.0 - out.colour);
        out.colour = clamp(out.colour, vec3f(0.0), vec3f(1.0));
    }
    return out;
}
```

## S5. Una luna propia

La luna nativa es una valla cuadrada pálida (10% del ancho de su distancia, `atan(0.10 / 2) = 0.05` de semiancho), siempre enfrente del sol. Ocúltala igual y pinta una luna creciente — o una luna llena con "mares" por hash y un halo tenue.

```wgsl
// Un vector "derecha" estable, perpendicular a una dirección.
fn pack_sunRight(sunDir: vec3f) -> vec3f {
    let up = select(vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), abs(sunDir.y) < 0.99);
    return normalize(cross(up, sunDir));
}

const packMoonHalfWidth = 0.0500;   // semiancho de la luna nativa (atan(0.10 / 2))

fn pack_hideMoonCover(u: f32, v: f32) -> f32 {
    let r = length(vec2f(u, v)) / (packMoonHalfWidth * 1.4142);
    return 1.0 - smoothstep(1.03, 1.15, r);
}

fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    var out = bloxdDefaultSkyLight(sky);
    let sunLen = length(bloxdSunDirection());
    if (sunLen > 0.0 && sky.moonOpacity > 0.0) {
        let moonDir = -bloxdSunDirection() / sunLen;      // la luna está enfrente del sol
        let right = pack_sunRight(moonDir);
        let trueUp = cross(moonDir, right);
        let u = dot(sky.direction, right) / packMoonHalfWidth;    // en semianchos
        let v = dot(sky.direction, trueUp) / packMoonHalfWidth;

        bloxdSetCloudCover(pack_hideMoonCover(u, v));

        // Disco lleno...
        let disc = 1.0 - smoothstep(0.92, 1.0, length(vec2f(u, v)));
        // ...menos un disco desplazado arriba-izquierda: un creciente.
        let bite = 1.0 - smoothstep(0.92, 1.0, length(vec2f(u - 0.55, v - 0.35)));
        let moonMask = disc * (1.0 - bite * 0.92);

        // Detalle de superficie: "mares" baratos por hash del retículo de ruido.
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

> Cuando el juego muestra ambos cuerpos al amanecer o al atardecer, sol y luna quedan en lados opuestos del cielo, así que los dos discos de cobertura nunca chocan. La cobertura oculta estrellas, sol **y** luna a la vez — detrás de un disco del tamaño de la luna eso es justo lo que quieres.

## S6. Un campo de estrellas propio

Oculta el cubo de estrellas del motor con cobertura total y esparce tus propias estrellas con el retículo de valor-ruido — el uso que la propia cabecera sugiere ("por celda de una retícula que esparce estrellas"). Un mapa octaédrico convierte cada dirección en una dirección de celda cuadrada para que las estrellas se mantengan redondas y uniformes en todo el cielo.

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

const packStarGrid = 24.0;   // celdas de estrellas a lo largo del borde de una cara del octaedro

fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    var out = bloxdDefaultSkyLight(sky);
    if (sky.starOpacity > 0.0) {
        // Oculta por completo el cubo de estrellas del motor tras "cobertura".
        bloxdSetCloudCover(1.0);

        // Una estrella candidata por celda de la retícula octaédrica.
        let uv = pack_octa(sky.direction) * packStarGrid;
        let cell = floor(uv);
        let inCell = uv - cell - vec2f(0.5);
        let hash = bloxdValueNoise2dLattice(vec2i(cell));          // 4 canales aleatorios
        let present = select(0.0, 1.0, hash.x > 0.82);             // ~18% de las celdas
        let jitter = vec2f(hash.y, hash.z) - vec2f(0.5);           // posición dentro de la celda
        let offset = inCell - jitter * vec2f(0.7);
        let star = present * (1.0 - smoothstep(0.0, 0.09, dot(offset, offset)));
        // Titileo, y algunas más brillantes.
        let twinkle = 0.72 + 0.28 * sin(bloxdSeconds() * (1.5 + 2.0 * hash.w) + hash.y * bloxdTau);
        let bright = 0.35 + 0.65 * smoothstep(0.82, 1.0, hash.x);
        let col = out.colour + vec3f(0.9, 0.93, 1.0) * star * bright * twinkle * sky.starOpacity;
        out.colour = clamp(col, vec3f(0.0), vec3f(1.0));
    }
    return out;
}
```

Combínalo con el [aspecto nocturno](../guides/night.md) (atenúa el terreno cuando el sol está bajo el horizonte) y la luna de S5. En mundos de sol estático `starOpacity` sigue en 0 y este hook no hace nada — que es exactamente el comportamiento seguro correcto.

## S7. Banda de amanecer y atardecer

No hace falta cobertura — un degradado de horizonte guiado por el acimut y la altura del sol. Se lee bien solo y se apila bajo cualquier forma solar.

```wgsl
fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    var out = bloxdDefaultSkyLight(sky);
    let sunLen = length(bloxdSunDirection());
    if (sunLen > 0.0 && sky.sunOpacity > 0.0) {
        let sunDir = bloxdSunDirection() / sunLen;
        let horizonness = 1.0 - smoothstep(0.0, 0.35, abs(sunDir.y));          // el sol roza el horizonte
        let cosAzimuth = dot(normalize(vec3f(sky.direction.x, 0.0, sky.direction.z)),
                             normalize(vec3f(sunDir.x, 0.0, sunDir.z)));
        let towardSun = smoothstep(-0.2, 1.0, cosAzimuth);                     // este píxel mira al sol
        let band = 1.0 - smoothstep(0.0, 0.45, sky.direction.y);               // pegado al horizonte

        let warm = horizonness * towardSun * band;
        let cool = horizonness * (1.0 - towardSun) * band * 0.5;
        var col = mix(out.colour, vec3f(1.00, 0.45, 0.18), warm * 0.75);
        col = mix(col, vec3f(0.35, 0.35, 0.55), cool);
        out.colour = col;
    }
    return out;
}
```

## Limitaciones y letra pequeña

- **Los cuerpos nativos en sí no se pueden deformar.** No hay hook para ellos; la única forma de "cambiar" el sol es ocultar y repintar. Todo lo que un pack muestre en el cielo es parte del color del cielo y hereda todo lo de abajo.
- **La niebla queda por encima de tu pintura.** El motor dibuja la niebla sobre el cielo *después* del hook, luego las estrellas, luego el sol y la luna. Un sol pintado se funde en la bruma del horizonte; la valla nativa no lo hacía (se dibujaba sobre la niebla). No puedes dibujar tras la niebla — la salida del hook siempre es pre-niebla.
- **La cobertura es todo o nada por píxel.** Atenúa estrellas, sol y luna por la misma parte. No puedes ocultar el sol y conservar las estrellas en el mismo píxel; ocultar-y-repintar debe repintar todo lo que ocultó.
- **Los reflejos muestran tu pintura, no las vallas.** `bloxdSky(direction)` devuelve lo que devuelva `bloxdSkyLight` — así que tu sol pintado *sí* aparece en los reflejos de espejo del agua, mientras que el sol y la luna en valla del motor nunca lo hicieron. Normalmente es una mejora; tenlo presente.
- **`sunOpacity` / `moonOpacity` / `starOpacity` son entradas, no controles.** Son los ajustes día/noche del juego; léelos para que tu pintura siga el ciclo del juego.
- **Mundos de sol estático:** `bloxdSunDirection()` es un vector fijo en el mundo por defecto; las recetas siguen funcionando (el sol simplemente no se mueve). En mundos sin skybox terrestre el hook Sky no se ejecuta.
- **Las vistas previas de la UI** (el navegador de packs) no ejecutan el cielo; ahí `bloxdSky` devuelve un color diurno único. Prueba los cielos dentro del juego.
- **El modo strict es irrelevante aquí** — el hook Sky no necesita guardas `#ifndef BLOXD_STRICT` (sin animación de vértices, sin `discard`).

## Notas de rendimiento

- El cielo ejecuta un fragmento por píxel de cielo por frame: mantén el trabajo por píxel en unas decenas de operaciones ALU y 0–2 lecturas de textura. Todas las recetas de arriba están en ese presupuesto.
- `bloxdSetCloudCover` es una escritura a una variable privada (la última llamada por píxel cuenta) — no cuesta nada por sí misma, y el motor solo re-ejecuta el cielo en modo cobertura cuando hay un cuerpo celeste realmente en pantalla.
- El titileo de estrellas y la deriva de nubes se recalculan por píxel; saca lo constante del frame (como el desplazamiento del viento) a `let`s, y prefiere una lectura de `bloxdValueNoise2dLattice` a varios hashes.

## Relacionado

- [El sol y la luna](../internals/sun-and-moon.md) — qué dibuja el motor, tamaños, opacidades, la tubería de cobertura
- [Nubes](clouds.md) — la textura de nubes, nubes guiadas por cobertura, sombras en el suelo
- [El hook Sky](../api/hooks.md) · [BloxdSkyIn / BloxdSky](../api/structures.md) · [bloxdSetCloudCover](../api/functions.md#bloxdsetcloudcover)
- [Aspecto nocturno](../guides/night.md) · [Realismo](../guides/realism.md)
