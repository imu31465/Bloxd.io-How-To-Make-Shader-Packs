# Hooks de sombreado

> API objetivo: 5 · Estado: Verified

Un shader pack puede definir hasta **10 hooks**: 3 objetivos de renderizado (Terrain / Liquid / Model) × 3 etapas del pipeline (Vertex / Surface / Light), más el hook de cielo para el cielo terrestre. Todos son opcionales. Si no defines un hook, el motor utiliza su implementación predeterminada. El hook `bloxdCloudTexture`, además, hornea la textura de nubes (solo hace falta para usar las funciones de textura de nubes).

## Los hooks

| Hook | Etapa | Qué hace |
|---|---|---|
| `bloxdTerrainVertex` | terrain · vertex | Animación de vértices del terreno. **No puede correr en juegos strict** |
| `bloxdTerrainSurface` | terrain · surface | Color, alpha, emisión, encantamiento y superposición del terreno |
| `bloxdTerrainLight` | terrain · light | Color final del terreno — la última etapa del fragmento |
| `bloxdLiquidVertex` | liquid · vertex | Animación de vértices del agua. **Requiere guarda frente a strict** |
| `bloxdLiquidSurface` | liquid · surface | Color, alpha y emisión del agua |
| `bloxdLiquidLight` | liquid · light | Color final del agua |
| `bloxdModelVertex` | model · vertex | Animación de vértices de modelos de bloque / ítems / entidades. **Requiere guarda frente a strict** |
| `bloxdModelSurface` | model · surface | Color, alpha, emisión, encantamiento y superposición del modelo |
| `bloxdModelLight` | model · light | Color final del modelo |
| `bloxdSkyLight` | sky | El color del cielo terrestre. Los skyboxes y el sol, la luna y las estrellas no tienen hook |
| `bloxdCloudTexture` | textura de nubes | Hornea la textura de nubes de 512×512 texel a texel (necesario para usar las funciones de textura de nubes) |

Firmas (los tipos deben coincidir exactamente; los nombres de parámetros son libres):

```wgsl
fn bloxdTerrainVertex(vertex: BloxdVertexIn) -> BloxdVertex;
fn bloxdTerrainSurface(surface: BloxdSurfaceIn) -> BloxdSurface;
fn bloxdTerrainLight(surface: BloxdSurface, light: BloxdLightIn) -> BloxdLight;
// bloxdLiquid* / bloxdModel* take the same types

fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky;
```

## Objetivos de renderizado

- **Terrain** — todo bloque salvo el agua y los modelos de bloque
- **Liquid** — el agua
- **Model** — modelos de bloque (losas, escaleras, plantas de planos cruzados), ítems sujetos/caídos/en vuelo, jugadores, mobs, NPC, armaduras, cosmética
- **Sky** — el cielo terrestre (el cielo que muestran la mayoría de los juegos). Los skyboxes y el sol, la luna y las estrellas no tienen hook

**Importante**: si un paquete no define ningún hook de Liquid, **tampoco corre ningún hook de Terrain sobre el agua** (el agua la manejan solos los hooks de Liquid). Esto difiere del comportamiento anterior a v4, donde el líquido caía en los hooks de terreno.

## Comportamiento predeterminado y reutilización de código

- Un hook indefinido significa que esa etapa usa el valor por defecto del motor (mismo comportamiento que `bloxdDefaultVertex` / `bloxdDefaultSurface` / `bloxdDefaultLight` / `bloxdDefaultSkyLight`)
- **Para compartir código entre hooks**, define una función de ámbito de módulo y llámala desde ambos:

```wgsl
fn applyWarmth(s: BloxdSurfaceIn) -> BloxdSurface {
    var out = bloxdDefaultSurface(s);
    out.colour *= vec3f(1.04, 1.0, 0.96);
    return out;
}

fn bloxdTerrainSurface(surface: BloxdSurfaceIn) -> BloxdSurface {
    return applyWarmth(surface);
}

fn bloxdModelSurface(surface: BloxdSurfaceIn) -> BloxdSurface {
    return applyWarmth(surface);
}
```

## Plantilla del pack predeterminado (plantilla oficial de 10 hooks)

La plantilla de partida incluye los hooks de luz y el hook de cielo, literal:

```wgsl
// Every hook here returns its engine default. Modify the return values to start
// building a shader pack. If you delete a hook, the default is used instead.

// All blocks but water and block models use terrain hooks.
#ifndef BLOXD_STRICT
// Strict games keep terrain where it is. Without the #ifndef, this hook would
// turn the whole shader pack off there.
fn bloxdTerrainVertex(vertex: BloxdVertexIn) -> BloxdVertex {
    return bloxdDefaultVertex(vertex);
}
#endif

fn bloxdTerrainSurface(surface: BloxdSurfaceIn) -> BloxdSurface {
    return bloxdDefaultSurface(surface);
}

fn bloxdTerrainLight(surface: BloxdSurface, light: BloxdLightIn) -> BloxdLight {
    return bloxdDefaultLight(surface, light);
}

// Water uses liquid hooks. To share code with another hook, define a function
// and call it from both places.
#ifndef BLOXD_STRICT
fn bloxdLiquidVertex(vertex: BloxdVertexIn) -> BloxdVertex {
    return bloxdDefaultVertex(vertex);
}
#endif

fn bloxdLiquidSurface(surface: BloxdSurfaceIn) -> BloxdSurface {
    return bloxdDefaultSurface(surface);
}

fn bloxdLiquidLight(surface: BloxdSurface, light: BloxdLightIn) -> BloxdLight {
    return bloxdDefaultLight(surface, light);
}

// Models: block models such as slabs and plants, items, players and mobs.
#ifndef BLOXD_STRICT
fn bloxdModelVertex(vertex: BloxdVertexIn) -> BloxdVertex {
    return bloxdDefaultVertex(vertex);
}
#endif

fn bloxdModelSurface(surface: BloxdSurfaceIn) -> BloxdSurface {
    return bloxdDefaultSurface(surface);
}

fn bloxdModelLight(surface: BloxdSurface, light: BloxdLightIn) -> BloxdLight {
    return bloxdDefaultLight(surface, light);
}

// The Earth sky, which most games show, uses the sky hook. Skyboxes and the
// sun, moon and stars don't use hooks.
fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    return bloxdDefaultSkyLight(sky);
}
```

Los comentarios de la plantilla son la guía de diseño: modifica los valores de retorno para empezar a construir; borrar un hook restaura el valor por defecto; los juegos strict mantienen el terreno donde está; comparte código mediante funciones; el cielo terrestre usa el hook de cielo, y los skyboxes y el sol, la luna y las estrellas no.

## Convenciones de escritura

- **Nunca construyas las estructuras de salida directamente** (`BloxdSurface(...)` falla la validación). Parte siempre de `bloxdDefaultSurface(s)` / `bloxdDefaultLight(s, l)` / `bloxdDefaultVertex(v)` y muta campos. El primer argumento del hook de light ya es del tipo de salida, así que `var out = s;` también funciona
- Un `var x: BloxdSurface;` desnudo (solo anotación de tipo) también es un error de validación
- Los parámetros de los hooks son de **solo lectura**. Copia primero (`var sv = s;`)
- No puedes usar identificadores que empiecen por `bloxd` (sin distinguir mayúsculas), salvo los nombres de funciones hook (`bloxd<Terrain|Liquid|Model><Vertex|Surface|Light>`, `bloxdSkyLight`, `bloxdCloudTexture`)
- Escribe las constantes como `const` (`#define` no toma valor)

Para cada campo que cada hook puede leer y escribir, ver [Estructuras](../api/structures.md).
