# Hooks de sombreado

> API objetivo: 5 · Estado: Verified

Los paquetes pueden definir **10 hooks**. Tres de los cuatro objetivos de render (programas) — Terrain / Liquid / Model — se combinan con las 3 etapas del pipeline, todas opcionales (indefinido significa valor por defecto del motor); el cuarto, Sky, es un único hook. Un hook dedicado, `bloxdCloudTexture`, hornea la textura de nubes (opcional).

## 10 hooks + el hook de textura de nubes

| Hook | Programa | Etapa | Argumentos | Devuelve | Condición de ejecución |
|---|---|---|---|---|---|
| `bloxdTerrainVertex` | Terrain | vertex | `BloxdVertexIn` | `BloxdVertex` | solo variantes allow (**definirlo en strict es en sí un error**) |
| `bloxdTerrainSurface` | Terrain | surface | `BloxdSurfaceIn` | `BloxdSurface` | siempre |
| `bloxdTerrainLight` | Terrain | light | `BloxdSurface`, `BloxdLightIn` | `BloxdLight` | siempre |
| `bloxdLiquidVertex` | Liquid | vertex | `BloxdVertexIn` | `BloxdVertex` | solo allow |
| `bloxdLiquidSurface` | Liquid | surface | `BloxdSurfaceIn` | `BloxdSurface` | siempre |
| `bloxdLiquidLight` | Liquid | light | `BloxdSurface`, `BloxdLightIn` | `BloxdLight` | siempre |
| `bloxdModelVertex` | Model | vertex | `BloxdVertexIn` | `BloxdVertex` | solo allow |
| `bloxdModelSurface` | Model | surface | `BloxdSurfaceIn` | `BloxdSurface` | siempre |
| `bloxdModelLight` | Model | light | `BloxdSurface`, `BloxdLightIn` | `BloxdLight` | siempre |
| `bloxdSkyLight` | Sky | sky | `BloxdSkyIn` | `BloxdSky` | siempre |
| `bloxdCloudTexture` | (horneado de la textura de nubes) | — | `vec2i` | `f32` | necesario para usar las funciones de textura de nubes |

## Qué dibuja cada programa

| Programa | Dibuja | Agua cuando no existe hook de Liquid |
|---|---|---|
| **Terrain** | todo bloque salvo el agua y los modelos de bloque | — |
| **Liquid** | el agua | **tampoco corre ningún hook de Terrain sobre el agua** (el agua conserva su aspecto por defecto) |
| **Model** | modelos de bloque (losas, escaleras, plantas, cultivos, telarañas), ítems sujetos/caídos/en vuelo, jugadores, mobs, NPC, armaduras, cosmética | — |
| **Sky** | el cielo terrestre (el cielo que muestran la mayoría de los juegos). Los skyboxes y el sol, la luna y las estrellas **no tienen hook** | — |

Los paquetes sin hook de Liquid no corren **ni hooks de Terrain ni de Liquid sobre el agua** (el comportamiento de la era v4 de «el terreno cubre el agua» ha desaparecido).

## Papeles de las etapas

- **Vertex** — mueve posiciones de vértices (vaivén de hierba, olas). La animación de vértices desactiva el paquete entero en juegos strict, así que `#ifndef BLOXD_STRICT` es obligatorio
- **Surface** — la salida del material: `colour` / `alpha` (condicional) / `emission` / `enchantColour` / `overlayColour`
- **Light** — el color final; recibe la salida de surface más `BloxdLightIn`. Su valor de retorno es el color en pantalla
- **Sky** — el color del cielo, calculado a partir de `BloxdSkyIn` (ver abajo)

## Firmas

Los tipos deben coincidir exactamente (los nombres de los argumentos son libres):

```wgsl
fn bloxdTerrainVertex(vertex: BloxdVertexIn) -> BloxdVertex {
    return bloxdDefaultVertex(vertex);
}

fn bloxdTerrainSurface(surface: BloxdSurfaceIn) -> BloxdSurface {
    return bloxdDefaultSurface(surface);
}

fn bloxdTerrainLight(surface: BloxdSurface, light: BloxdLightIn) -> BloxdLight {
    return bloxdDefaultLight(surface, light);
}
// bloxdLiquid* / bloxdModel* take the same argument and return types

fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    return bloxdDefaultSkyLight(sky);
}

fn bloxdCloudTexture(texel: vec2i) -> f32 {
    // bake the cloud texture one texel at a time (see below)
    return 0.0;
}
```

## El hook Sky (`bloxdSkyLight`)

Corre cuando se dibuja el cielo terrestre (el cielo que muestran la mayoría de los juegos). El cielo terrestre por defecto es exactamente lo que devuelve `bloxdDefaultSkyLight(sky)`, calculado a partir de los ajustes de cielo del juego (`luminance` / `turbidity` / `rayleigh` / `tint`, …). Para hacer un cielo propio, parte de ese valor de retorno y sobrescribe el color.

- **Sin hook**: los skyboxes (`gloomy` / `interstellar` / `space_*`, …) y el sol, la luna y las estrellas. Se dibujan después del hook y solo se ven por la parte que `bloxdSetCloudCover` deja despejada
- **Superposiciones**: la niebla, luego las estrellas del ciclo día/noche y luego su sol y su luna se dibujan sobre el cielo después de este hook (sus opacidades están en `BloxdSkyIn`)
- **El cielo para los reflejos**: los hooks surface / light pueden leer el color del cielo en cualquier dirección con [`bloxdSky(direction)`](functions.md#bloxdsky)
- **Recetas**: [Cielo, sol y luna](../recipes/sky.md) — ocultar los cuerpos nativos detrás de `bloxdSetCloudCover` y pintar reemplazos

## El hook de textura de nubes (`bloxdCloudTexture`)

Necesario para usar `bloxdCloudTexel` / `bloxdCloudSignedDistance` / `bloxdCloudSignedDistanceAhead`. La textura de nubes es de 512×512 (`bloxdCloudTextureSize`) y se hornea una vez por texel fuera de todo dibujado (para mover un patrón, desplaza los texels que lees; para que no haya costura, haz que el hook se repita cada `bloxdCloudTextureSize`).

Dentro de este hook **puedes leer las funciones de ruido**, pero no los accesores (`bloxdTexel`, …), ni las derivadas, ni `discard`, ni las funciones que devuelven el mismo valor durante todo el fotograma (`bloxdEyePosition`, …), ni `bloxdWorldPosition`.

Las recetas que la hornean y leen — cúmulos, cirros, deriva, sombras en el suelo — están en [Recetas de nubes](../recipes/clouds.md).

## Restricciones de llamada a funciones especiales

El validador del motor restringe qué hooks pueden alcanzar ciertas funciones (las infracciones fallan con diagnósticos dedicados de «reaches»):

| Función | Llamable desde | Guarda |
|---|---|---|
| `bloxdTexel` | solo hooks surface / light | — |
| `bloxdTextureSize` | solo hooks surface / light | — |
| `bloxdTexelNeighbourhood` | solo hooks surface / light | — |
| `bloxdSky` | solo hooks surface / light (distintos de `bloxdSkyLight`) | — |
| `bloxdOpaqueBehind` | hooks surface / light (con sentido en variantes de líquido) | `#ifdef BLOXD_SCENE_DEPTH` |
| `bloxdSetCloudCover` | solo el hook de cielo | — |

> `bloxdFragmentBlockPosition` ya no está en la cabecera documentada, pero el motor la sigue inyectando y aceptando — ver [Funciones: bloxdFragmentBlockPosition](functions.md#bloxdfragmentblockposition). Era la única función especial llamable desde hooks de vértice; para código nuevo prefiere `flags` para «qué bloque es este».

## Fallbacks y compartición

- Hook indefinido → esa etapa se comporta como el valor por defecto del motor (`bloxdDefaultVertex` / `bloxdDefaultSurface` / `bloxdDefaultLight` / `bloxdDefaultSkyLight`)
- **Comparte el procesamiento entre hooks** con una función de ámbito de módulo llamada desde ambos:

```wgsl
fn sharedSurface(s: BloxdSurfaceIn) -> BloxdSurface {
    var out = bloxdDefaultSurface(s);
    out.colour *= vec3f(1.02);
    return out;
}

fn bloxdTerrainSurface(surface: BloxdSurfaceIn) -> BloxdSurface {
    return sharedSurface(surface);
}

fn bloxdModelSurface(surface: BloxdSurfaceIn) -> BloxdSurface {
    return sharedSurface(surface);
}
```

## Relacionado

- La plantilla por defecto oficial con los 10 hooks → [Primeros pasos: hooks de sombreado](../getting-started/hooks.md)
- Cada campo de cada estructura → [Estructuras de entrada y salida](structures.md)
- Funciones de ruido y lectura de la textura de nubes → [Funciones](functions.md)
- Interioridades de la invocación de hooks → [Internas del motor: invocación de hooks](../internals/hook-invocation.md)
