# Recetas de nubes

> API objetivo: 5 · Estado: Analyzed (escrito contra la cabecera v5; cada bloque de código pasa un validador WGSL en las 8 variantes y se renderizó en un entorno WebGPU offline — aún sin verificar en el dispositivo)

El motor no dibuja nubes. Te da una **textura de nubes de 512×512** que tu pack hornea una vez, tres funciones para leerla, y `bloxdSetCloudCover` para ocultar el sol, la luna y las estrellas nativos detrás de lo que pintes. Las nubes realistas son entonces trabajo exclusivo de tu hook Sky — esta página es el manual, desde la primera nube legible hasta un cielo completo que deriva, con sombreado y sombras en el suelo.

## Cómo encajan las piezas

| Pieza | Qué hace | Reglas |
|---|---|---|
| hook `bloxdCloudTexture` | hornea la textura, un `f32` por texel, `> 0` = "nube" | se ejecuta una vez por texel fuera de todo dibujo: ruido sí; accesores, derivadas, `discard`, funciones de valor constante por frame (`bloxdSeconds`, …) y `bloxdWorldPosition` no |
| `bloxdCloudTexel(texel)` | lee el valor horneado (envuelve cada 512) | necesita el hook de horneado; se puede llamar dondequiera que el pack se ejecute |
| `bloxdCloudSignedDistance(texel)` | distancia Chebyshev con signo, en texels, al texel más cercano del tipo contrario: −1…−16 dentro de nube, +1…+16 fuera, ±1 al cruzar un borde | una lectura; "0 significa que el motor no pudo calcularlo" |
| `bloxdCloudSignedDistanceAhead(texel, direction)` | lo mismo contando solo los texels por delante — una marcha en esa dirección puede saltarse sus siguientes `abs(r) − 1` pasos | para marchas a través de la textura |
| `bloxdSetCloudCover(cover)` | por píxel de cielo: cuánto está "cubierto" (0 despejado, 1 cubierto); las estrellas, el sol y la luna se muestran solo por la parte que queda despejada | solo el hook Sky; cuenta la última llamada |

El patrón que da coherencia a todo: **un campo, tres lugares.**

1. **El horneado** pasa el campo por un umbral hacia la textura — su distancia con signo es lo que el motor precalcula para ti.
2. **El hook Sky** pinta las nubes, leyendo la textura y (para bordes suaves) reevaluando el mismo ruido en continuo — es determinista.
3. **Los hooks light** leen la misma textura con la misma correspondencia mundo→texel, así las sombras del terreno caen justo debajo de las nubes.

Como el horneado ocurre una vez (al cargar el pack o cambiar su código), todo movimiento — viento, mutación — viene de *dónde lees*, nunca de rehornear.

> Las recetas de sol/luna/estrellas y el mecanismo de cobertura se explican en [Recetas de cielo, sol y luna](sky.md); esta página usa `bloxdSetCloudCover` para que los cuerpos nativos se escondan tras las nubes.

## C1. Nubes básicas

Lo mínimo que todavía se lee como "nubes": una llamada de ruido periódico horneada en la textura, pintada en una capa plana sobre la cámara, con opacidad suficiente para ocultar el sol nativo.

```wgsl
// --- the bake: thresholded periodic noise ------------------------------
// Gradient noise 2D periodic tiles exactly every period; with p scaled so
// one period spans 512 texels, the texture is seamless.
fn bloxdCloudTexture(texel: vec2i) -> f32 {
    let p = vec2f(texel) * (16.0 / 512.0);          // 16 noise cells across the texture
    let n = bloxdGradientNoise2dPeriodic(p, vec2f(16.0), vec2i(0, 0));
    return select(-1.0, 1.0, n.x > 0.60);
}

// --- the sky: paint the pattern on a flat layer ------------------------
const packCloudHeight = 192.0;   // world Y of the layer
const packCloudScale = 8.0;      // blocks per texel (pattern repeats every 4096 blocks)

fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    var out = bloxdDefaultSkyLight(sky);
    // Only where the layer is above the camera and in front of us.
    if (sky.direction.y > 0.02) {
        let cam = bloxdWorldPosition(bloxdEyePosition());
        let t = (packCloudHeight - cam.y) / sky.direction.y;
        let hit = cam.xz + sky.direction.xz * t;
        let texel = vec2i(hit / packCloudScale);
        if (bloxdCloudTexel(texel) > 0.0) {
            // Opaque enough to hide the native sun, moon and stars behind it.
            bloxdSetCloudCover(0.95);
            out.colour = vec3f(0.97, 0.97, 0.99);
        }
    }
    return out;
}
```

Dos cosas hacen que esto se vea bien, y son las mismas dos que necesita toda capa de nubes:

- **Un plano, no una cúpula.** Intersecar el rayo de vista con una capa plana a altura `packCloudHeight` da la perspectiva gratis: las nubes se comprimen hacia el horizonte, y mover la cámara las mueve con paralaje correcto.
- **Una correspondencia anclada al mundo.** `hit` está en bloques del mundo, así el patrón queda fijo al mundo (`bloxdWorldPosition(bloxdEyePosition())` es la posición mundial de la cámara; las funciones de frame se pueden usar en el hook Sky — la regla de "sin funciones de frame" es del horneado).

## C2. Cúmulos realistas

La mejora: ruido multiescala para copas orgánicas, el campo reevaluado en continuo para bordes suaves (sin escalones de texel), la distancia con signo de la textura horneada para el sombreado interior, y una muestra hacia el sol para que los bordes miren a la luz. Esta es la receta para copiar.

```wgsl
const packCloudHeight = 192.0;   // world Y of the layer
const packCloudScale = 6.0;      // blocks per texel: the pattern spans 512 * 6 = 3072 blocks
const packCloudThreshold = 0.60;

// The cloud field: > packCloudThreshold is cloud. Three octaves of tiling
// periodic noise. Scaling p by 2 halves the feature size; every period
// divides its octave's range across the texture, so all three tile exactly.
fn pack_cloudField(p: vec2f) -> f32 {
    // p maps the texture to [0, 16); one p unit = 16 texels = 96 blocks.
    let region = bloxdGradientNoise2dPeriodic(p * 0.5, vec2f(8.0), vec2i(0, 0));     // patches: ~45 texels
    let puff = bloxdGradientNoise2dPeriodic(p, vec2f(16.0), vec2i(40, 40));          // puffs: ~22 texels
    let detail = bloxdGradientNoise2dPeriodic(p * 2.0, vec2f(32.0), vec2i(120, 120)); // grain: ~11 texels
    let patchMask = smoothstep(0.40, 0.62, region.x);
    return puff.x * mix(0.84, 1.10, patchMask) + 0.15 * (detail.x - 0.5);
}

// World XZ -> continuous noise coordinates (one p unit = 512 * scale / 16 blocks).
fn pack_cloudCoords(worldXZ: vec2f) -> vec2f {
    return worldXZ / vec2f(packCloudScale * 16.0);
}

// --- the bake: the same field, thresholded into the texture ------------
fn bloxdCloudTexture(texel: vec2i) -> f32 {
    let p = vec2f(texel) / vec2f(f32(bloxdCloudTextureSize)) * vec2f(16.0);
    return select(-1.0, 1.0, pack_cloudField(p) > packCloudThreshold);
}

// --- the sky: soft cumulus with sun-side lighting ----------------------
fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    var out = bloxdDefaultSkyLight(sky);
    let sunLen = length(bloxdSunDirection());
    let horizonFade = smoothstep(0.02, 0.14, sky.direction.y);
    if (horizonFade <= 0.0) { return out; }

    let cam = bloxdWorldPosition(bloxdEyePosition());
    let t = (packCloudHeight - cam.y) / sky.direction.y;
    let hit = cam.xz + sky.direction.xz * t;

    // 1. Smooth coverage from the continuous field (no texel stair-steps).
    let v = pack_cloudField(pack_cloudCoords(hit));
    let coverage = smoothstep(packCloudThreshold, packCloudThreshold + 0.07, v);

    // 2. Interior shading from the baked texture's signed distance.
    let texel = vec2i(hit / packCloudScale);
    let d = bloxdCloudSignedDistance(texel);          // -16..-1 inside, +1..+16 outside
    let depth = clamp(-d, 0.0, 16.0);                 // 1 at the edge, 16+ deep inside

    // 3. Sun-side lighting: is the texel toward the sun clear?
    var sunFacing = 0.5;
    if (sunLen > 0.0) {
        let sunDir = bloxdSunDirection() / sunLen;
        let sunAz = normalize(vec2f(sunDir.x, sunDir.z) + vec2f(1e-5, 0.0));
        let dLit = bloxdCloudSignedDistance(texel + vec2i(sunAz * vec2f(6.0 / packCloudScale)));
        sunFacing = select(1.0, 0.0, dLit < 0.0);
    }

    // 4. Colour: bright sunlit edges, blue-grey bases, warm when the sun is low.
    let sunY = select(0.0, bloxdSunDirection().y / sunLen, sunLen > 0.0);
    let lowness = 1.0 - clamp(sunY * 3.0, 0.0, 1.0);
    let lit = mix(0.72, 1.02, sunFacing);
    let core = mix(1.0, 0.80, smoothstep(3.0, 14.0, depth));
    var cloudColour = vec3f(0.99, 0.99, 1.00) * (lit * core);
    cloudColour = mix(cloudColour, cloudColour * vec3f(1.05, 0.75, 0.55), lowness * 0.6);

    // 5. Compose, and let the native sun, moon and stars show only through gaps.
    let alpha = coverage * horizonFade;
    out.colour = mix(out.colour, cloudColour, alpha);
    bloxdSetCloudCover(alpha);
    return out;
}
```

Por qué funciona, pieza a pieza:

- **Tile sin costuras.** La textura debe repetir cada 512 texels o aparece una costura cada `512 × scale` bloques. Dos reglas: con la textura mapeada a `p ∈ [0, 16)`, cada periodo de `bloxdGradientNoise2dPeriodic` debe dividir el rango de su octava (8 divide a 8, 16 a 16, 32 a 32 — cuando la octava lee `p * 2`, su rango es 32); y `bloxdValueNoise2d`/`Lattice` solo hacen tile a escala de medio texel (rasgos de 1–2 texels), así que cualquier cosa más gruesa debe usar el ruido de gradiente periódico.
- **El tamaño de los rasgos lo fija la escala de p, no el periodo.** Una unidad de p son `512 × scale / 16` bloques; un rasgo del ruido de gradiente ocupa ~0.7 unidades de p. El periodo solo decide cuántas repeticiones caben en la textura. Para afinar una octava, multiplica `p` (y el periodo) por 2 — no te limites a subir el periodo.
- **Las semillas deben ser independientes.** Para periodos de hasta 64, semillas separadas al menos el doble del periodo mayor (mod 256) dan ruido sin relación; semillas más cercanas pueden dar copias desplazadas. `(0,0)`, `(40,40)`, `(120,120)` arriba son mutuamente seguras.
- **El umbral gradúa la cobertura.** El ruido de gradiente está centrado en 0.5 y cae sobre todo en 0.2–0.8, así que umbrales en 0.55–0.66 barren la cobertura de ~40% a copas dispersas. `packCloudThreshold + 0.07` es el suavizado del borde.
- **La cobertura sigue al alpha.** Pasar el alpha de la pintura a `bloxdSetCloudCover` hace que el sol nativo se desvanezca tras la nube fina y desaparezca tras la gruesa — la mayor ganancia de realismo de todo el cielo.

## C3. Vetas de cirros finos

Ruido anisotrópico — apretado en un eje, estirado en el otro — más una capa más alta y un alpha menor. Cambia el campo y pinta; todo lo demás es C2.

```wgsl
const packCirrusHeight = 320.0;
const packCirrusScale = 5.0;      // blocks per texel: the pattern spans 2560 blocks

// Streaks: p.x squeezed, p.y stretched. The period (8, 64) divides the
// texture's span at those scales, so it tiles.
fn pack_cirrusField(p: vec2f) -> f32 {
    let q = vec2f(p.x * 0.5, p.y * 4.0);
    let streak = bloxdGradientNoise2dPeriodic(q, vec2f(8.0, 64.0), vec2i(0, 0));
    let breakUp = bloxdGradientNoise2dPeriodic(q, vec2f(8.0, 64.0), vec2i(60, 60));
    return streak.x * 0.8 + breakUp.y * 0.2;
}

fn pack_cirrusCoords(worldXZ: vec2f) -> vec2f {
    return worldXZ / vec2f(packCirrusScale * 16.0);
}

fn bloxdCloudTexture(texel: vec2i) -> f32 {
    let p = vec2f(texel) / vec2f(f32(bloxdCloudTextureSize)) * vec2f(16.0);
    return select(-1.0, 1.0, pack_cirrusField(p) > 0.60);
}

fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    var out = bloxdDefaultSkyLight(sky);
    let horizonFade = smoothstep(0.02, 0.18, sky.direction.y);
    if (horizonFade <= 0.0) { return out; }

    let cam = bloxdWorldPosition(bloxdEyePosition());
    let t = (packCirrusHeight - cam.y) / sky.direction.y;
    let hit = cam.xz + sky.direction.xz * t;

    // Thin, feathered coverage: never fully opaque.
    let v = pack_cirrusField(pack_cirrusCoords(hit));
    let coverage = smoothstep(0.60, 0.78, v) * 0.55;

    // Faint brightness at the thin fringes (signed distance), no heavy shading.
    let texel = vec2i(hit / packCirrusScale);
    let d = bloxdCloudSignedDistance(texel);
    let thin = 1.0 - smoothstep(1.0, 8.0, -d);      // brighter at the fringes

    let colour = mix(vec3f(0.96, 0.97, 1.00), vec3f(1.0), thin * 0.4);
    let alpha = coverage * horizonFade;
    out.colour = mix(out.colour, colour, alpha);
    // Cirrus is thin: keep only a little cover (the sun still glows through).
    bloxdSetCloudCover(alpha * 0.5);
    return out;
}
```

## C4. Sombreado: lado del sol, bordes plateados, bases gris-azuladas

El sombreado de C2 llevado más lejos, como hook Sky completo (mismo campo y horneado que C2 — cambia solo el hook para ver la diferencia). Los tres ingredientes se corresponden uno a uno con `bloxdCloudSignedDistance`:

- **profundidad** (`-d`, 1 en el borde, 16+ adentro) — las bases se vuelven gris-azuladas al crecer el grosor;
- **la muestra hacia el sol** (`d` en `texel + step` hacia el acimut solar) — se iluminan los bordes cuyo lado del sol está despejado;
- **borde plateado** — profundidad cercana a cero *en* un borde orientado al sol: el brillo del filo.

```wgsl
const packCloudHeight = 192.0;
const packCloudScale = 6.0;

fn pack_cloudField(p: vec2f) -> f32 {
    let region = bloxdGradientNoise2dPeriodic(p * 0.5, vec2f(8.0), vec2i(0, 0));
    let puff = bloxdGradientNoise2dPeriodic(p, vec2f(16.0), vec2i(40, 40));
    let detail = bloxdGradientNoise2dPeriodic(p * 2.0, vec2f(32.0), vec2i(120, 120));
    let patchMask = smoothstep(0.40, 0.62, region.x);
    return puff.x * mix(0.84, 1.10, patchMask) + 0.15 * (detail.x - 0.5);
}

const packCloudThreshold = 0.60;

fn pack_cloudCoords(worldXZ: vec2f) -> vec2f {
    return worldXZ / vec2f(packCloudScale * 16.0);
}

fn bloxdCloudTexture(texel: vec2i) -> f32 {
    let p = vec2f(texel) / vec2f(f32(bloxdCloudTextureSize)) * vec2f(16.0);
    return select(-1.0, 1.0, pack_cloudField(p) > packCloudThreshold);
}

fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    var out = bloxdDefaultSkyLight(sky);
    let sunLen = length(bloxdSunDirection());
    let horizonFade = smoothstep(0.02, 0.14, sky.direction.y);
    if (horizonFade <= 0.0) { return out; }

    let cam = bloxdWorldPosition(bloxdEyePosition());
    let t = (packCloudHeight - cam.y) / sky.direction.y;
    let hit = cam.xz + sky.direction.xz * t;
    let texel = vec2i(hit / packCloudScale);

    let v = pack_cloudField(pack_cloudCoords(hit));
    let coverage = smoothstep(packCloudThreshold, packCloudThreshold + 0.07, v);

    // Shading inputs.
    let d = bloxdCloudSignedDistance(texel);              // -16..-1 inside
    let depth = clamp(-d, 0.0, 16.0);                     // 1 at the edge
    var sunAz = vec2f(1.0, 0.0);
    var sunUp = 1.0;
    if (sunLen > 0.0) {
        let sunDir = bloxdSunDirection() / sunLen;
        sunAz = normalize(vec2f(sunDir.x, sunDir.z) + vec2f(1e-5, 0.0));
        sunUp = sunDir.y;
    }

    // 1. Sun-side lighting: the texel toward the sun.
    let step = vec2i(sunAz * vec2f(6.0 / packCloudScale));
    let dLit = bloxdCloudSignedDistance(texel + step);
    let sunFacing = select(1.0, 0.0, dLit < 0.0);
    // 2. Silver lining: just inside the sun-facing edge.
    let silver = sunFacing * (1.0 - smoothstep(0.0, 4.0, depth));
    // 3. Blue-grey bases: darker the deeper and the higher the sun (thicker look).
    let base = mix(1.0, 0.72, smoothstep(2.0, 16.0, depth) * clamp(sunUp * 2.0, 0.0, 1.0));
    // 4. Distance haze: clouds melt into the horizon band.
    let haze = horizonFade;

    var shade = mix(base, 1.04, sunFacing * 0.5);
    var cloudColour = vec3f(0.99, 0.99, 1.00) * shade;
    cloudColour += vec3f(1.00, 0.97, 0.88) * silver * 0.35;          // warm rim light
    cloudColour = mix(cloudColour, out.colour, (1.0 - haze) * 0.6);  // haze toward the horizon

    let alpha = coverage * haze;
    out.colour = mix(out.colour, cloudColour, alpha);
    bloxdSetCloudCover(alpha);
    return out;
}
```

> El paso `6.0 / packCloudScale` es "mirar ~6 bloques hacia el sol" — un texel a la escala por defecto. Un paso mayor ilumina losas más gruesas; dos muestras a ±step dan un sombreado más suave de dos tonos.

## C5. Nubes en movimiento y sus sombras

La textura se hornea una vez, así que el movimiento es *dónde lees*. Dos reglas mantienen el cielo y el suelo sincronizados:

- **Una sola función de correspondencia compartida.** `pack_cloudTexelAt(worldXZ)` aplica el desplazamiento del viento; el hook Sky y todos los hooks light la llaman, así una sombra siempre cae bajo la nube que la proyecta.
- **Desplaza contra el viento.** Leer en `worldXZ - wind × t` hace que el patrón viaje *con* el viento.

```wgsl
const packCloudHeight = 192.0;
const packCloudScale = 6.0;
const packCloudThreshold = 0.60;

fn pack_cloudField(p: vec2f) -> f32 {
    let region = bloxdGradientNoise2dPeriodic(p * 0.5, vec2f(8.0), vec2i(0, 0));
    let puff = bloxdGradientNoise2dPeriodic(p, vec2f(16.0), vec2i(40, 40));
    let detail = bloxdGradientNoise2dPeriodic(p * 2.0, vec2f(32.0), vec2i(120, 120));
    let patchMask = smoothstep(0.40, 0.62, region.x);
    return puff.x * mix(0.84, 1.10, patchMask) + 0.15 * (detail.x - 0.5);
}

fn pack_cloudCoords(worldXZ: vec2f) -> vec2f {
    return worldXZ / vec2f(packCloudScale * 16.0);
}

// Wind: 4 blocks/s along +x, 1 block/s along +z. The one shared mapping
// every hook reads through.
fn pack_cloudTexelAt(worldXZ: vec2f) -> vec2i {
    let wind = vec2f(4.0, 1.0) * bloxdSeconds();
    return vec2i((worldXZ - wind) / vec2f(packCloudScale));
}

fn bloxdCloudTexture(texel: vec2i) -> f32 {
    let p = vec2f(texel) / vec2f(f32(bloxdCloudTextureSize)) * vec2f(16.0);
    return select(-1.0, 1.0, pack_cloudField(p) > packCloudThreshold);
}

// --- the sky: the pattern now drifts with the wind ---------------------
fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    var out = bloxdDefaultSkyLight(sky);
    let horizonFade = smoothstep(0.02, 0.14, sky.direction.y);
    if (horizonFade <= 0.0) { return out; }

    let cam = bloxdWorldPosition(bloxdEyePosition());
    let t = (packCloudHeight - cam.y) / sky.direction.y;
    let hit = cam.xz + sky.direction.xz * t;

    // The continuous field also evaluates at the drifted position.
    let v = pack_cloudField(pack_cloudCoords(hit - vec2f(4.0, 1.0) * bloxdSeconds()));
    let coverage = smoothstep(packCloudThreshold, packCloudThreshold + 0.07, v);

    let texel = pack_cloudTexelAt(hit);
    let d = bloxdCloudSignedDistance(texel);
    let depth = clamp(-d, 0.0, 16.0);
    let core = mix(1.0, 0.84, smoothstep(3.0, 14.0, depth));

    let alpha = coverage * horizonFade;
    out.colour = mix(out.colour, vec3f(0.99, 0.99, 1.0) * core, alpha);
    bloxdSetCloudCover(alpha);
    return out;
}

// --- the terrain: shadows that match the clouds above ------------------
// How lit a world point is: 1 in sunlight, less under cloud.
fn pack_sunlight(worldPos: vec3f) -> f32 {
    let sunLen = length(bloxdSunDirection());
    if (sunLen <= 0.0) { return 1.0; }
    let sunDir = bloxdSunDirection() / sunLen;
    if (sunDir.y <= 0.05) { return 1.0; }               // sun too low for cloud shadows
    // Where the sun's ray through this point crosses the cloud layer.
    let t = (packCloudHeight - worldPos.y) / sunDir.y;
    if (t < 0.0) { return 1.0; }                        // layer below: no shadow
    let hit = worldPos.xz + sunDir.xz * t;
    let d = bloxdCloudSignedDistance(pack_cloudTexelAt(hit));
    // Soft shadow edge; keep a sky-scatter floor so it never goes black.
    return mix(0.55, 1.0, smoothstep(-2.0, 2.0, d));
}

fn bloxdTerrainLight(surface: BloxdSurface, light: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(surface, light);
    if (bloxdLit()) {
        out.colour *= pack_sunlight(bloxdWorldPosition(light.position));
    }
    return out;
}
```

Las matemáticas de la sombra son una intersección de plano: desde el punto del mundo, camina *hacia el sol* hasta la altura de la capa; el texel de ahí decide sol o sombra. Como ambos hooks comparten `pack_cloudTexelAt`, la sombra se desliza por el suelo exactamente al ritmo de su nube — mismo viento, mismos segundos.

## C6. El cielo completo

Todo combinado — campo multiescala, deriva, sombreado del lado del sol, bordes plateados, sombras en el suelo para terreno *y* modelos, y un cielo que sigue viéndose bien cuando vuelas por encima de la capa. Publica esto y luego ajusta.

```wgsl
const packCloudHeight = 192.0;
const packCloudScale = 6.0;
const packCloudThreshold = 0.60;

fn pack_cloudField(p: vec2f) -> f32 {
    let region = bloxdGradientNoise2dPeriodic(p * 0.5, vec2f(8.0), vec2i(0, 0));
    let puff = bloxdGradientNoise2dPeriodic(p, vec2f(16.0), vec2i(40, 40));
    let detail = bloxdGradientNoise2dPeriodic(p * 2.0, vec2f(32.0), vec2i(120, 120));
    let patchMask = smoothstep(0.40, 0.62, region.x);
    return puff.x * mix(0.84, 1.10, patchMask) + 0.15 * (detail.x - 0.5);
}

fn pack_cloudCoords(worldXZ: vec2f) -> vec2f {
    return worldXZ / vec2f(packCloudScale * 16.0);
}

// Wind and the one shared texel mapping every hook agrees on.
fn pack_cloudTexelAt(worldXZ: vec2f) -> vec2i {
    let wind = vec2f(4.0, 1.0) * bloxdSeconds();
    return vec2i((worldXZ - wind) / vec2f(packCloudScale));
}

fn bloxdCloudTexture(texel: vec2i) -> f32 {
    let p = vec2f(texel) / vec2f(f32(bloxdCloudTextureSize)) * vec2f(16.0);
    return select(-1.0, 1.0, pack_cloudField(p) > packCloudThreshold);
}

// --- the sky --------------------------------------------------------------
fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    var out = bloxdDefaultSkyLight(sky);
    let sunLen = length(bloxdSunDirection());
    let cam = bloxdWorldPosition(bloxdEyePosition());

    // Works both below and above the layer: the fade uses the ray's rise
    // toward the layer from wherever the camera is.
    let toLayer = packCloudHeight - cam.y;
    let rising = sky.direction.y * select(f32(1.0), f32(-1.0), toLayer < 0.0);
    let horizonFade = smoothstep(0.02, 0.14, rising);
    if (horizonFade <= 0.0) { return out; }

    let t = toLayer / sky.direction.y;
    let hit = cam.xz + sky.direction.xz * t;
    let texel = pack_cloudTexelAt(hit);

    // Coverage: the continuous field, at the drifted position.
    let v = pack_cloudField(pack_cloudCoords(hit - vec2f(4.0, 1.0) * bloxdSeconds()));
    let coverage = smoothstep(packCloudThreshold, packCloudThreshold + 0.07, v);

    // Shading: depth, sun side, silver lining.
    let d = bloxdCloudSignedDistance(texel);
    let depth = clamp(-d, 0.0, 16.0);
    var sunAz = vec2f(1.0, 0.0);
    var sunUp = 0.5;
    if (sunLen > 0.0) {
        let sunDir = bloxdSunDirection() / sunLen;
        sunAz = normalize(vec2f(sunDir.x, sunDir.z) + vec2f(1e-5, 0.0));
        sunUp = sunDir.y;
    }
    let dLit = bloxdCloudSignedDistance(texel + vec2i(sunAz * vec2f(6.0 / packCloudScale)));
    let sunFacing = select(1.0, 0.0, dLit < 0.0);
    let silver = sunFacing * (1.0 - smoothstep(0.0, 4.0, depth));

    let lowness = 1.0 - clamp(sunUp * 3.0, 0.0, 1.0);
    let lit = mix(0.74, 1.03, sunFacing * 0.5 + 0.5 * clamp(1.0 - depth / 6.0, 0.0, 1.0));
    let core = mix(1.0, 0.78, smoothstep(3.0, 14.0, depth));
    var cloudColour = vec3f(0.99, 0.99, 1.00) * (lit * core);
    cloudColour += vec3f(1.00, 0.97, 0.88) * silver * 0.30;
    cloudColour = mix(cloudColour, cloudColour * vec3f(1.05, 0.75, 0.55), lowness * 0.6);

    let alpha = coverage * horizonFade;
    out.colour = mix(out.colour, cloudColour, alpha);
    bloxdSetCloudCover(alpha);
    return out;
}

// --- the ground: shadows that follow the same clouds -----------------------
fn pack_sunlight(worldPos: vec3f) -> f32 {
    let sunLen = length(bloxdSunDirection());
    if (sunLen <= 0.0) { return 1.0; }
    let sunDir = bloxdSunDirection() / sunLen;
    if (sunDir.y <= 0.05) { return 1.0; }
    let t = (packCloudHeight - worldPos.y) / sunDir.y;
    if (t < 0.0) { return 1.0; }
    let hit = worldPos.xz + sunDir.xz * t;
    let d = bloxdCloudSignedDistance(pack_cloudTexelAt(hit));
    return mix(0.58, 1.0, smoothstep(-2.0, 2.0, d));
}

fn bloxdTerrainLight(surface: BloxdSurface, light: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(surface, light);
    if (bloxdLit()) {
        out.colour *= pack_sunlight(bloxdWorldPosition(light.position));
    }
    return out;
}

fn bloxdModelLight(surface: BloxdSurface, light: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(surface, light);
    if (bloxdLit()) {
        out.colour *= pack_sunlight(bloxdWorldPosition(light.position));
    }
    return out;
}
```

## C7. Nubes construidas con bloques (marchando la textura)

C1–C6 pintan nubes en planos con campos continuos. La otra escuela, del pack de referencia "Ultra": trata la textura de nubes **como la geometría** — nubes visiblemente hechas de texels cuadrados, con **fondos y laterales** distintos, una **capa gruesa** que la vista atraviesa en lugar de un plano que toca, y una correspondencia **abovedada** para que las nubes no se estiren en bandas infinitamente finas en el horizonte. Las nubes propias del motor se ven así; un pack puede igualarlas.

Tres técnicas lo hacen funcionar:

1. **Un horneado calibrado en cobertura.** Umbralizar ruido en un valor crudo no te dice cuánto cielo sobrevive. La referencia remapea afínmente su campo de dos octavas — `saturate(0.90913·(coarse + 0.5·fine) − 0.18585)` — para que umbralizar en `CLOUD_THRESHOLD` deje cerca de un tercio del cielo cubierto, por construcción y no a ojo. (Los rasgos de simplex son pequeños, así que el campo se evalúa 2.68× más grande que la rejilla de texels — el tamaño del rasgo en texels, no en bloques, es lo que un umbral ve.)
2. **Una marcha de rayos a través de texels, acelerada por `bloxdCloudSignedDistanceAhead`.** La vista entra en la capa en `bottom` y sale en `top` (una *profundidad* de capa, no un plano). Recorrer ese segmento texel a texel es un DDA 2D: pisa el siguiente texel a través de x o z, el borde que llegue primero. La distancia con signo hacia delante es el acelerador — donde devuelve `r`, los siguientes `r − 1` texels son del mismo tipo que este, así que la marcha puede saltárselos.
3. **Los fondos y los laterales comparten distinto.** Un texel donde la marcha *empieza dentro* es un fondo de nube (ve cielo debajo): `SKY_IN_CLOUDS`. Un texel entrado al cruzar un borde muestra su lateral (cielo al lado): `SKY_IN_SIDES`. La porción de cielo que cada uno devuelve pinta la cara inferior de la capa más clara y sus paredes más oscuras — el aspecto de construido con bloques.

```wgsl
// --- the bake: two octaves, affine-remapped so the threshold calibrates ----
const packCloudSize = vec2f(9.0, 13.0);   // texels across a cloud, x and z
const packCloudThreshold = 0.57;          // ~34% coverage, by construction

fn bloxdCloudTexture(texel: vec2i) -> f32 {
    let size = 2.6833 * packCloudSize;
    let p = (vec2f(texel) + 0.5) / size;
    let period = f32(bloxdCloudTextureSize) / size;
    let coarse = bloxdGradientNoise2dPeriodic(p, period, vec2i(187, 209)).x;
    let fine = bloxdGradientNoise2dPeriodic(
        2.5 * p, 2.5 * period, vec2i(27, 231)).y;
    let density = saturate(0.90913 * (coarse + 0.5 * fine) - 0.18585);
    return density - packCloudThreshold;
}

// --- the march: how much sky a view crossing the layer keeps ---------------
// SKY_IN_CLOUDS = sky share at a cloud's bottom, SKY_IN_SIDES at its side,
// 1.0 for open sky. `bottom`/`top` are the entry/exit points, in texels.
const packSkyInClouds = 0.5;
const packSkyInSides = 0.25;

// blockShare's walk, reading every texel's density — the fallback when the
// engine couldn't work out the distance ahead (it returns 0).
fn pack_walkShare(bottom: vec2f, top: vec2f) -> f32 {
    let delta = top - bottom;
    let forward = delta > vec2f(0.0);
    let texelStep = select(vec2f(-1.0), vec2f(1.0), forward);
    let perTexel = 1.0 / max(abs(delta), vec2f(1e-6));
    var next = select(fract(bottom), 1.0 - fract(bottom), forward) * perTexel;
    var texel = floor(bottom);
    let crossings = abs(floor(top) - texel);
    let last = i32(crossings.x + crossings.y);
    var share = packSkyInClouds;
    for (var i = 0; i <= last; i++) {
        if (bloxdCloudTexel(vec2i(texel)) > 0.0) {
            return share;
        }
        if (next.x < next.y) {
            texel.x += texelStep.x;
            next.x += perTexel.x;
        } else {
            texel.y += texelStep.y;
            next.y += perTexel.y;
        }
        share = packSkyInSides;
    }
    return 1.0;
}

fn pack_blockShare(bottom: vec2f, top: vec2f) -> f32 {
    let span = abs(floor(top) - floor(bottom));
    let delta = top - bottom;
    var texel = floor(bottom);
    let ahead = bloxdCloudSignedDistanceAhead(vec2i(texel), delta);
    if (ahead > max(span.x, span.y) + 1.0) {
        return 1.0;   // clear longer than the crossing: open sky
    }
    if (ahead == 0.0) {
        return pack_walkShare(bottom, top);
    }
    if (ahead < 0.0) {
        return packSkyInClouds;   // the march starts inside cloud
    }
    let forward = delta > vec2f(0.0);
    let texelStep = select(vec2f(-1.0), vec2f(1.0), forward);
    let perTexel = 1.0 / max(abs(delta), vec2f(1e-6));
    var next = select(fract(bottom), 1.0 - fract(bottom), forward) * perTexel;
    let last = i32(span.x + span.y);
    var readAt = i32(ahead);
    for (var i = 1; i <= last; i++) {
        // Step into the next texel across x or z, so we'd see its side.
        if (next.x < next.y) {
            texel.x += texelStep.x;
            next.x += perTexel.x;
        } else {
            texel.y += texelStep.y;
            next.y += perTexel.y;
        }
        if (i >= readAt) {
            let r = bloxdCloudSignedDistanceAhead(vec2i(texel), delta);
            if (r < 0.0) {
                return packSkyInSides;
            }
            readAt = i + i32(r);   // skip the next r - 1 texels
        }
    }
    return 1.0;
}

// --- the sky: a thick, drifting, domed layer -------------------------------
const packCloudHeight = 300.0;   // blocks above the camera
const packCloudDepth = 16.0;     // blocks from bottom to top
const packCloudTexel = 16.0;     // blocks across a cloud texel
const packDome = 0.125;          // curves into a dome. 0 = flat
const packCloudDrift = vec2f(0.0, 2.5);  // blocks a second, x and z
const packHorizonFade = 0.2;     // fade out near the horizon
const packDayCloud = vec3f(1.0, 1.0, 1.0);
const packNightCloud = vec3f(0.4, 0.3, 0.4);

fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    var out = bloxdDefaultSkyLight(sky);
    if (sky.direction.y <= 0.0) {
        return out;
    }
    // World coordinates, so the clouds stay put as the camera moves, and
    // drift. The dome term curves the flat mapping: slope/(up + DOME).
    let eye = bloxdWorldPosition(bloxdEyePosition()).xz;
    let drifted = eye - packCloudDrift * bloxdSeconds();
    let slope = sky.direction.xz / (sky.direction.y + packDome);
    let bottom = (drifted + slope * packCloudHeight) / packCloudTexel;
    let top = (drifted + slope * (packCloudHeight + packCloudDepth))
        / packCloudTexel;
    let share = pack_blockShare(bottom, top);

    // Far clouds are small on screen and would flicker: fade them out.
    let fade = smoothstep(0.0, packHorizonFade, sky.direction.y);
    let day = smoothstep(-0.1, 0.1, bloxdSunDirection().y);
    let cloud = mix(packNightCloud, packDayCloud, day);
    out.colour = mix(out.colour, cloud, (1.0 - share) * fade);
    bloxdSetCloudCover(select(0.0, fade, share < 1.0));
    return out;
}
```

**Cómo funciona el DDA.** `perTexel = 1/|delta|` es el *tiempo* de cruce por texel en cada eje; `next` es cuándo el segmento cruza el siguiente borde de texel. El borde que llegue primero es el texel en el que pisas — y la dirección en la que pisaste dice si verías su lateral. El chequeo inicial de `ahead` hace lo mismo para el *arranque*: una distancia hacia delante más larga que todo el cruce significa que el segmento nunca sale de este tramo despejado.

**La cúpula.** Una correspondencia plana divide `direction.xz` entre `direction.y`, que explota hacia el horizonte — la distancia infinita del plano, comprimida en unos pocos píxeles, así que las nubes se estiran en virutas y parpadean. Dividir entre `direction.y + packDome` en su lugar limita la pendiente máxima que la correspondencia usa jamás: el cielo lejano se corresponde como sobre una cúpula, las nubes conservan su tamaño aparente, y `packHorizonFade` saca el resto con suavidad.

**Ajuste.** `packCloudDepth` 8–32: las capas finas se leen como bandas de bruma, las gruesas como cubiertas de cúmulos. `packSkyInClouds/Sides` 0.4–0.7 / 0.15–0.3: el contraste entre el vientre y las paredes — el contraste fuerte es el aspecto de "construido con bloques"; ambos a 1.0 lo funde de vuelta en un plano liso. `packCloudTexel` fija el tamaño de bloque (8–24 bloques).

**Fallos y soluciones.** Nubes estiradas en anillos en el horizonte: `packDome` demasiado pequeño o `packHorizonFade` demasiado tarde. La marcha devuelve cielo dentro de una nube: pisaste en x cuando el borde estaba en z — la comparación `next.x < next.y` debe usar el `next` *actualizado* en cada iteración. Las nubes saltan cuando el viento cruza un texel: la deriva va en la *correspondencia* (`drifted`), nunca en el horneado.

**Rendimiento.** La marcha corre solo en los píxeles de cielo que miran hacia arriba, y el salto adelante la deja típicamente en 2–4 lecturas de distancia por píxel (la caminata de fallback es el peor caso, una lectura por texel cruzado — acota `packCloudDepth/packCloudTexel` para que `last` se mantenga pequeño). El horneado es una vez, como siempre.

## Tabla de ajuste

| Mando | Efecto | Rango que se lee como nubes |
|---|---|---|
| `packCloudThreshold` | cobertura | 0.55 (cargado, ~40%) → 0.66 (copas dispersas) |
| `packCloudScale` | tamaño del patrón en el mundo | 4–10 bloques/texel; la repetición son `512 × scale` bloques |
| `packCloudHeight` | altitud de la capa | 150–250; súbela con la altura de construcción del mundo |
| periodos de octava | tamaños de los rasgos | zonas ≈ 3 × copas se lee natural |
| el vector de viento | velocidad y dirección | 2–8 bloques/s; el mismo vector en el campo y en la correspondencia |
| multiplicador de cover | cuánta luz pierden los cuerpos nativos | 1.0 tras la nube; ×0.5 para cirros |

## Limitaciones y letra pequeña

- **El horneado está congelado.** `bloxdCloudTexture` se ejecuta una vez por texel al cargar el pack (o al cambiar su código). Todo tipo de movimiento o mutación — viento, crecimiento, disolución — debe salir de desplazar *dónde lees*. El horneado no puede leer `bloxdSeconds()` ni función de frame alguna.
- **La textura se repite cada 512 texels.** El mundo ve un mosaico de `512 × scale` bloques. Con los 6 bloques/texel por defecto son 3.072 bloques — más lejos que la mayoría de distancias de dibujo; si bajas la escala, vigila el horizonte.
- **El ruido de valor no hace tile (salvo rasgos de 1–2 texels).** `bloxdValueNoise2d` y `Lattice` se repiten cada 256 unidades; en una textura de 512 texels solo la escala de medio texel divide parejo. Las costuras más gruesas deben venir de `bloxdGradientNoise2dPeriodic`.
- **`bloxdCloudSignedDistance` está cuantizada a texels** y limitada a ±16. Los bordes se suavizan en ~2 texels; las penumbras más anchas quieren el campo continuo, no la distancia.
- **La cobertura es por píxel, no por cuerpo.** Atenúa estrellas, sol y luna a la vez — justo lo que quieres tras una nube, pero no puedes conservar estrellas visibles en un hueco que oculta el sol.
- **La capa es un plano.** Las nubes reales tienen altura y volumen; un plano no puede solaparse a sí mismo. Dos capas a distintas alturas (el patrón de C5 dos veces con campos distintos) falsean los efectos principales — paralaje entre cubiertas, y una cubierta sobre la cámara cuando vuelas.
- **Los hooks light leen la textura; el cielo lee ambas.** Si los hooks light se saltan el desplazamiento del viento (o aplican otro), las sombras se desincronizan de las nubes — pasa siempre por una única función de correspondencia compartida.
- **Las variantes liquid compilan los hooks light dos veces** (con y sin `BLOXD_ALPHA` / `BLOXD_SCENE_DEPTH`); `pack_sunlight` no toca ninguna, así que compila en todas sin guardas.

## Notas de rendimiento

- El horneado es gratis en tiempo de ejecución: 262.144 texels, una vez, fuera del camino del frame. Gasta con generosidad ahí — tres llamadas de ruido por texel no cuestan nada después.
- El camino caliente es el cielo: C2/C6 cuestan 3 evaluaciones de ruido de gradiente (cada una ~1 lectura de textura + ALU) más 2 lecturas de distancia con signo por píxel de cielo. En un cielo de 1080p está bien; si necesitas más barato, quita el campo continuo y deriva la cobertura de la textura + distancia con signo (aceptando bordes cuantizados).
- Los hooks light corren en cada fragmento iluminado: `pack_sunlight` son 1–2 lecturas de textura y un puñado de ALU. La guarda `bloxdLit()` lo salta donde la iluminación está apagada.
- `bloxdCloudSignedDistanceAhead` existe para abaratar las marchas: desde un texel donde devuelve `r`, una marcha en esa dirección puede saltarse sus siguientes `abs(r) − 1` pasos — los usos sugeridos por el motor incluyen marchas de sombra de nube hacia el sol y saber a cuánto está el hueco despejado más cercano a favor del viento.

## Relacionado

- [Recetas de cielo, sol y luna](sky.md) — ocultar-y-repintar, formas, estrellas, el mecanismo de cobertura
- [El sol y la luna](../internals/sun-and-moon.md) — qué dibuja el propio motor
- [El hook de textura de nubes](../api/hooks.md) · [Lecturas de nubes y `bloxdSetCloudCover`](../api/functions.md) · [Funciones de ruido](../api/functions.md)
- [Realismo](../guides/realism.md) · [Rendimiento](../guides/performance.md)
