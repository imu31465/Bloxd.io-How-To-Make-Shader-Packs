# Funciones

> API objetivo: 5 · Tipo: referencia técnica

Todas las funciones que proporciona la cabecera. La API de texturas (`bloxdTexel` / `bloxdTextureSize` / `bloxdTexelNeighbourhood` / `bloxdTextureId*`) se trata en [API de texturas](texture-api.md), incluida la función especial `bloxdOpaqueBehind`.

## Funciones de fotograma

La propia nota de la cabecera: *"These functions return the same value for the entire frame."* Leen el uniform `bloxdPackInputs`, así que también son llamables desde hooks de vértice y funciones de ámbito de módulo.

### bloxdEyePosition

```wgsl
fn bloxdEyePosition() -> vec3f
```

- **Devuelve**: la posición de render de la cámara
- **Llamable desde**: todos los hooks + funciones de ámbito de módulo
- **Usos**: vectores de vista (`normalize(l.position - bloxdEyePosition())`), luz de borde (rim), matemática de distancias

### bloxdRenderOffset

```wgsl
fn bloxdRenderOffset() -> vec3i
```

- **Devuelve**: un desplazamiento en bloques enteros. **Posición de render + este desplazamiento = posición de mundo**
- **Significado**: cambia a medida que el jugador viaja; el mecanismo que mantiene las posiciones de render cerca de 0,0,0
- **Usos**: `bloxdWorldPosition()` lo lee internamente

### bloxdSunDirection

```wgsl
fn bloxdSunDirection() -> vec3f
```
- **Devuelve**: vector unitario hacia el sol en coordenadas de mundo; **cero cuando el mundo no tiene sol**.
- **Datos importantes**:
  - Cuando esta función devuelve un vector distinto de cero, la dirección de la luna es `-bloxdSunDirection()`. Si devuelve cero, no permite conocer la dirección real de la luna.
  - **No pases nunca el vector cero a `normalize`**. Comprueba `dot(d, d) < 1e-8` para detectar la ausencia del sol y usa una dirección fija como alternativa.
  - El motor no ofrece un ciclo día/noche automático. En el cielo Earth predeterminado, el sol permanece cerca de `(−0.56, 0.81, −0.18)` (elevación ≈ 54°). Cada mundo puede implementar su propio ciclo actualizando `inclination`, lo que cambia las direcciones del sol y de la luna.
- **Usos**: temperatura de color, dirección de la luz, detección del sol y luz lunar simulada.

### bloxdShadowDirection

```wgsl
fn bloxdShadowDirection() -> vec3f
```

- **Devuelve**: vector unitario de la dirección en la que viaja la luz que proyecta las sombras de `bloxdShadow` (orientación de mundo). Del sol de día (o del skybox), de la luna de noche. **Nunca apunta hacia arriba** (0 cuando el sol está en el horizonte)
- **Usos**: iluminación que mantiene sombras y luz alineadas — [Sombras](../guides/shadows.md)

### bloxdSeconds

```wgsl
fn bloxdSeconds() -> f32
```

- **Devuelve**: segundos desde que cargó la página
- **Precisión**: como f32, submilisegundo durante las primeras 4,5 horas
- **Usos**: animación; temporizadores recurrentes vía `bloxdSeconds() % period`
- **Nota**: al contrario que el `bloxdTime()` de v2 (se envuelve a los 3600 s), nunca se envuelve

### bloxdLit

```wgsl
// Whether block and sky lighting is on. When it's off, BloxdLightIn's
// blockLight and heldLight are 0, and its skyLight and light colours are 1.
fn bloxdLit() -> bool
```

- **Devuelve**: si la iluminación de bloque y cielo está activada
- **Nuevo en v5**: la comprobación en tiempo de ejecución que sustituye la división en compilación `#ifdef BLOXD_LIGHTING` de v4
- **Garantías cuando está desactivada** (nota de cabecera): `blockLight` y `heldLight` valen 0, `skyLight` y los colores de luz (`ambientLightColour` / `skyLightColour`) valen 1
- **Usos**: proteger con puerta el código de iluminación:

```wgsl
fn bloxdTerrainLight(surface: BloxdSurface, light: BloxdLightIn) -> BloxdLight {
    if (!bloxdLit()) { return bloxdDefaultLight(surface, light); }
    var out = bloxdDefaultLight(surface, light);
    // ... lighting-enabled processing
    return out;
}
```

Usar `BLOXD_LIGHTING` produce *"BLOXD_LIGHTING was removed in apiVersion 5; test bloxdLit() in code instead."*

## Transformaciones de coordenadas

### bloxdWorldPosition

```wgsl
// Convert a render position to a world position, with possible f32 inaccuracy.
fn bloxdWorldPosition(position: vec3f) -> vec3f
```

- **Argumento**: una posición de render
- **Devuelve**: la posición de mundo (`position + vec3f(bloxdRenderOffset())`)
- **Nota**: f32 tiene precisión finita, así que las coordenadas lejanas pueden arrastrar error (nota de cabecera: *"with possible f32 inaccuracy"*)

### `bloxdFragmentBlockPosition`

```wgsl
fn bloxdFragmentBlockPosition(position: vec3f, normal: vec3f) -> vec3i
```

Esta función **ya no forma parte de la cabecera documentada** (lo fue hasta v4), pero el motor la sigue aceptando y sigue inyectando una definición:

- **Validador**: sigue en la tabla de firmas en vivo, así que la validación de nombres pasa en todos los hooks (incluidos los hooks de vértice)
- **Ejecución**: el generador de código sigue inyectando una definición en los módulos de terreno/líquido y en ambos programas de modelo — terreno/líquido reciben `vec3i(floor(position - normal * 0.5)) + bloxdRenderOffset()`, los modelos reciben una variante con desplazamiento de 1/64 de bloque que ajusta los modelos de bloque colocados a su celda
- **Precaución**: es una función interna privada y puede desaparecer sin aviso en una versión futura — usa `bloxdWorldPosition()` para valores continuos y `flags` para «qué bloque» (para su exclusión de la cabecera ver [Historial de versiones: v5](../history/v5.md))

Los paquetes escritos para v4 que la llaman siguen funcionando. No la adoptes en código nuevo.

## Funciones por defecto (el comportamiento propio del motor)

### bloxdDefaultVertex

```wgsl
fn bloxdDefaultVertex(vertex: BloxdVertexIn) -> BloxdVertex
// impl: return BloxdVertex(vertex.position);
```

### bloxdDefaultSurface

```wgsl
fn bloxdDefaultSurface(surface: BloxdSurfaceIn) -> BloxdSurface
```

Pasa `colour` tal cual, pasa `enchantColour` / `overlayColour` sin cambios, pone `emission` a cero (y pasa `alpha` en variantes `BLOXD_ALPHA`). **Las estructuras de salida solo se pueden construir a través de esta función.**

### bloxdDefaultLight

```wgsl
fn bloxdDefaultLight(surface: BloxdSurface, light: BloxdLightIn) -> BloxdLight
// impl:
//   let lit = bloxdLitColour(surface, light);
//   return BloxdLight(bloxdApplyFog(lit + surface.emission, light));
```

Literalmente, «aplica la receta del motor y luego aplica niebla al resultado con la emisión añadida».

### bloxdDefaultSkyLight

```wgsl
fn bloxdDefaultSkyLight(sky: BloxdSkyIn) -> BloxdSky
```

Devuelve el color del cielo terrestre en `sky.position`, calculado a partir de los ajustes de cielo del juego (`luminance` hasta `tint`) exactamente como lo dibuja el motor. Para hacer un cielo propio, parte de este valor de retorno y sobrescribe el color ([Hooks de sombreado: el hook Sky](hooks.md#el-hook-sky-bloxdskylight)).

## Funciones de receta de iluminación

La receta de iluminación del propio motor, documentada como WGSL llamable — compón o sustituye las etapas individualmente. Explicaciones y el diagrama de flujo: [Iluminación](lighting.md).

| Función | Firma | Papel |
|---|---|---|
| `bloxdShading` | `(light: BloxdLightIn) -> vec3f` | cómo iluminan la cara su material y su ángulo (Lambert × difusa + emisiva + ambiente, con clamp 0–1) |
| `bloxdWorldLight` | `(light: BloxdLightIn) -> vec3f` | la luz del mundo aquí (la más brillante de bloque/cielo/en mano, con suelo en `ambientLightColour`) |
| `bloxdLitColour` | `(surface: BloxdSurface, light: BloxdLightIn) -> vec3f` | el color de la superficie iluminado como lo hace el motor (antes de emisión y niebla) |
| `bloxdApplyFog` | `(colour: vec3f, light: BloxdLightIn) -> vec3f` | aplica la niebla de este fragmento (`mix(colour, fogColour, fogAlpha)`) |

## Funciones de sombras

La API v5 añadió a la API de packs el sistema real de sombras sol/luna del motor — sombras proyectadas que siguen al sol, proyectadas por bloques, jugadores, mobs y objetos. `bloxdShadow`, `bloxdAirShadow` y `bloxdAirShadowSteps` se **inyectan en el módulo compilado de cada pack** (como `bloxdFragmentBlockPosition`) y figuran en la tabla de funciones del validador, pero no en el texto legible de la cabecera.

### bloxdShadow

```wgsl
fn bloxdShadow() -> f32
```

- **Devuelve**: la luz de sol o de luna que llega a este fragmento — **0 en sombra, 1 iluminado** — *nuevo en API v5*
- Qué las proyecta: **bloques, jugadores, mobs y objetos** (el objeto sostenido en primera persona queda excluido a propósito)
- Comportamiento (literal de la descripción del validador): se desvanece a 0 al ponerse el sol o la luna o al volverse la cara; **1 en caras `flags.emissive`**; la luz viaja a lo largo de `bloxdShadowDirection()`, así que hay sombras incluso bajo un cielo sin sol
- **Llamable desde**: hooks surface / light
- Receta: `let sun = mix(shadowColour, litColour, bloxdShadow());` — ver [Sombras](../guides/shadows.md)

### bloxdAirShadow

```wgsl
fn bloxdAirShadow(t: f32) -> f32
```

- **Devuelve**: como `bloxdShadow()`, pero en un punto **entre la cámara (t = 0) y este fragmento (t = 1)** — *nuevo en API v5* — para haces de luz
- Sólo los bloques las proyectan (jugadores y mobs no), difuminadas a bloques enteros; `t` se recorta a 0–1
- Receta: muestrear varios `t` a lo largo del rayo de vista y acumular — [Sombras](../guides/shadows.md)

### bloxdAirShadowSteps

```wgsl
fn bloxdAirShadowSteps(offset: f32, count: u32) -> f32
```

- **Devuelve**: la media de `bloxdAirShadow((i + offset) / count)` para `i = 0 a count - 1`, **en una sola llamada** — el atajo para los haces de luz
- Recorte de argumentos (literal de la descripción del validador): `offset` se recorta a 0–1, `count` a 1 hasta 2²⁴
- **Llamable desde**: hooks surface / light
- Receta: divide el rayo de vista en `count` pasos y deja que una sola llamada a `bloxdAirShadowSteps` haga el muestreo — más simple que varias llamadas a `bloxdAirShadow`

## Cielo, nubes y ruido

### bloxdSky

```wgsl
fn bloxdSky(direction: vec3f) -> vec3f
```

- **Devuelve**: el color del cielo en una dirección — p. ej. para reflejos. Lo que devuelve `bloxdSkyLight` bajo el cielo terrestre, o el color del skybox en juegos que tienen uno. Incluye el pequeño disco solar del cielo terrestre, pero no el sol, la luna, las estrellas ni la niebla dibujados sobre el cielo (en las vistas previas de la UI, un único color diurno)
- **Nota**: donde `bloxdSkyLight` descarta, también descarta quien la llama
- **Llamable desde**: hooks surface / light (**distintos de `bloxdSkyLight`**) y las funciones que esos hooks llaman

### bloxdSetCloudCover

```wgsl
fn bloxdSetCloudCover(cover: f32)
```

- **Significado**: fija cuánto queda cubierto este píxel de cielo, de 0 (despejado, el valor por defecto) a 1; cuenta la última llamada. Las estrellas, el sol y la luna solo se ven por la parte que quede despejada
- **Llamable desde**: solo el hook de cielo (a través de `bloxdSky` no hace nada)
- **Recetas**: [ocultar el sol nativo tras un reemplazo](../recipes/sky.md), [nubes que se apropian del sol](../recipes/clouds.md)

### Funciones de ruido (8)

La cabecera proporciona funciones de ruido que leen la textura de ruido (`bloxdNoiseTexture` / `bloxdNoiseSampler` — la enlaza el motor). Llamables desde todos los hooks y desde funciones de ámbito de módulo:

| Función | Firma | Características |
|---|---|---|
| `bloxdValueNoise2d` | `(p: vec2f) -> vec4f` | ruido de valores suave; 4 canales independientes (cada uno 0–1); se repite cada 256 en x e y |
| `bloxdValueNoise2dLattice` | `(point: vec2i) -> vec4f` | valores aleatorios en coordenadas enteras (256 niveles); un hash barato; se repite cada 256 |
| `bloxdValueNoise3d` | `(p: vec3f) -> vec4f` | ruido de valores 3D; se repite cada 256 en x, y y z |
| `bloxdValueNoise2dSlope` | `(p: vec2f) -> vec3f` | `bloxdValueNoise2d(p).x` y su pendiente (d/dx, d/dy) en una sola lectura |
| `bloxdGradientNoise2d` | `(p: vec2f) -> f32` | ruido simplex (de gradiente), centrado en 0,5, 0–1; se repite aproximadamente cada 209 en direcciones inclinadas |
| `bloxdGradientNoise2dPeriodic` | `(p: vec2f, period: vec2f, seed: vec2i) -> vec2f` | simplex 2D que enlosa cada periodo (ambos > 0); 2 canales independientes; bucles sin costura |
| `bloxdGradientNoise3d` | `(p: vec3f) -> f32` | simplex 3D; repetición más corta de unas 34 en direcciones inclinadas |
| `bloxdGradientNoise4d` | `(p: vec4f) -> f32` | simplex 4D; bucles 2D sin costura con el tiempo sobre un círculo en z y w |

### Lectura de la textura de nubes (3)

Leen la textura de nubes definida por el hook `bloxdCloudTexture` (inutilizables sin él):

| Función | Firma | Papel |
|---|---|---|
| `bloxdCloudTexel` | `(texel: vec2i) -> f32` | el valor de la textura de nubes en ese texel (con envoltura) |
| `bloxdCloudSignedDistance` | `(texel: vec2i) -> f32` | distancia con signo, en texels, al texel más cercano del otro tipo (limitada a ±16) |
| `bloxdCloudSignedDistanceAhead` | `(texel: vec2i, direction: vec2f) -> f32` | `bloxdCloudSignedDistance` contando solo los texels por delante — una marcha en esa dirección puede saltarse sus siguientes `|r| - 1` pasos |

Las recetas prácticas de todo esto — horneado, pintado del cielo, sombras en el suelo — están en [Recetas de nubes](../recipes/clouds.md).

## Funciones especiales

### bloxdOpaqueBehind

```wgsl
fn bloxdOpaqueBehind() -> BloxdOpaqueBehind
```

- **Devuelve**: `BloxdOpaqueBehind` (`hit: bool`, `position: vec3f`, `distance: f32`)
- **Llamable desde**: solo hooks surface / light (la textura de profundidad es exclusiva de FRAGMENT)
- **Guarda**: envuélvela en `#ifdef BLOXD_SCENE_DEPTH` (definida en variantes de líquido)
- **Significado**: la superficie opaca tras este fragmento (terreno visto a través del agua); `hit == false` en el cielo
- **Renombrado respecto a v2**: `found` → `hit`
- **A fondo**: [Historial de versiones: v3](../history/v3.md), «bloxdOpaqueBehind: la implementación exacta», e [Internas del motor](../internals/rendering-pipeline.md)

## Relacionado

- Usar las funciones de iluminación y su orden → [Iluminación](lighting.md)
- Funciones de texturas → [API de texturas](texture-api.md)
- El diseño del uniform `bloxdPackInputs` → [Formato del pack](pack-format.md)
