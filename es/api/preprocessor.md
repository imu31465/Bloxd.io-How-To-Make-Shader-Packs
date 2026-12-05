# Preprocesador

> API objetivo: 5 · Estado: Analyzed (restaurado del validador en vivo)

La compilación condicional solo soporta `#define NAME` (sin valor) / `#ifdef` / `#ifndef` / `#else` / `#endif`. La `#` va al inicio de línea (dentro de funciones está bien). La coincidencia de nombres de flag no distingue mayúsculas; un nombre erróneo en `#ifdef` hace que el mensaje de error liste el conjunto oficial.

## Flags propios del pack

`#define NAME` declara un flag **de tu propio pack**; compruébalo con `#ifdef` / `#ifndef` en cualquier parte del pack — incluso desde *otro archivo*:

```wgsl
// light.wgsl — prueba SHADOWS, que pack.wgsl define
#ifdef SHADOWS
fn packSunShadow() -> f32 { return bloxdShadow(); }
#endif
```

**Los flags se definen para todo el pack.** El preprocesador reúne cada `#define` de cada archivo *antes* de evaluar un solo `#ifdef`, así que el orden de los archivos nunca importa para los flags. El pack de referencia define sus seis interruptores en `pack.wgsl`, y `light.wgsl` — que en la concatenación por ruta del cargador se ordena *antes* que `pack.wgsl` — comprueba `#ifdef SHADOWS` sin problema alguno ([Estructura del pack](../getting-started/pack-structure.md)). Un interruptor vive donde mejor se lea; no tiene que preceder a sus usos.

Un `#ifdef` sobre un flag que tu pack nunca define simplemente se evalúa como **false** — así es exactamente como un interruptor de características apaga una característica (comenta la línea `#define` y cada bloque protegido desaparece). La excepción son los nombres reservados: el prefijo `bloxd` es solo del motor, así que comprobar un nombre escrito con `bloxd` que no sea uno de los tres macros oficiales falla la validación y el mensaje lista el conjunto oficial.

Las reglas, con las palabras del validador:

- **Sin valores.** *"#define takes only a flag name; values use const."* Un flag es sí/no; el número lo lleva un `const`.
- **Los nombres del motor están vetados.** *"Names starting with bloxd, in any case, are reserved for the engine, so packs can't #define them."*
- **Nada de defines dentro de condicionales.** *"#define can't be inside #ifdef, #ifndef or #else; flags are defined for the whole pack."* Un flag no puede ser condicional, y no existe ni `#undef` ni `#elif`.
- **Solo existen las cinco directivas.** Cualquier otra línea con `#`: *"A line starting with # must be #define, #ifdef, #ifndef, #else or #endif."* / *"`<name>` isn't supported; packs can use #define, #ifdef, #ifndef, #else and #endif."*
- **Un solo `#else` por bloque.** Un segundo: *"This #ifdef or #ifndef already has an #else."* Un `#else`/`#endif` huérfano: *"… has no #ifdef or #ifndef to belong to."*

> El pack de referencia convierte cada una de sus seis características en un flag (`SHADOWS`, `SCENE_DEPTH`, `SPARKLES`, `RINGS`, `ICE_GLINTS`, `CLOUDS`) para que código, constantes y coste desaparezcan juntos al comentar una sola línea ([Arquitectura del pack](../guides/architecture.md)).

## Macros definidas (3)

| Macro | Definida en | Uso típico |
|---|---|---|
| `BLOXD_STRICT` | variantes de juego strict (strict.terrain / strict.liquid / strict.model) | `#ifndef BLOXD_STRICT` alrededor de hooks de vértice enteros y de `discard` |
| `BLOXD_ALPHA` | variantes donde existe `BloxdSurface.alpha` — todo líquido + terreno/modelo no strict | envolver el código que toca alpha |
| `BLOXD_SCENE_DEPTH` | todas las variantes de líquido | envolver las llamadas a `bloxdOpaqueBehind()` |

## Matriz de macros × variantes

| Variante | `BLOXD_STRICT` | `BLOXD_ALPHA` | `BLOXD_SCENE_DEPTH` |
|---|---|---|---|
| `allow.terrain` | – | ✓ | – |
| `allow.liquid` | – | ✓ | ✓ |
| `allow.model` | – | ✓ | – |
| `allow.sky` | – | ✓ | – |
| `strict.terrain` | ✓ | – | – |
| `strict.liquid` | ✓ | ✓ | ✓ |
| `strict.model` | ✓ | – | – |
| `strict.sky` | ✓ | – | – |

Las diferencias terreno / líquido / modelo / cielo son **programas separados, no macros** — `#ifdef BLOXD_TERRAIN` no existe.

## Macros eliminadas

- **`BLOXD_LIGHTING`** — eliminada en v5. El estado de iluminación es una pregunta en tiempo de ejecución para [`bloxdLit()`](lighting.md#bloxdlit--la-compuerta), no una ramificación de compilación. Usarla falla la validación con:

> *"BLOXD_LIGHTING was removed in apiVersion 5; test bloxdLit() in code instead."*

Patrón de migración de v4:

```wgsl
// v4 (fails validation on v5)
#ifdef BLOXD_LIGHTING
fn bloxdTerrainLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight { ... }
#endif

// v5 (migrated)
fn bloxdTerrainLight(surface: BloxdSurface, light: BloxdLightIn) -> BloxdLight {
    if (!bloxdLit()) { return bloxdDefaultLight(surface, light); }
    // ... lighting-enabled processing
}
```

## Ejemplo

```wgsl
fn bloxdTerrainSurface(s: BloxdSurfaceIn) -> BloxdSurface {
    var out = bloxdDefaultSurface(s);
    out.colour = out.colour * vec3f(1.0, 0.9, 0.8);
    #ifdef BLOXD_ALPHA                          // terrain has alpha only in allow
    out.alpha = s.alpha;
    #endif
    return out;
}

#ifndef BLOXD_STRICT                            // vertex hooks always need this guard
fn bloxdTerrainVertex(v: BloxdVertexIn) -> BloxdVertex {
    var out = bloxdDefaultVertex(v);
    out.position.y += sin(bloxdSeconds()) * 0.05;
    return out;
}
#endif
```

## Las macros moldean las estructuras

- `BloxdSurface.alpha` existe solo dentro de `#ifdef BLOXD_ALPHA`
- `bloxdOpaqueBehind()` es llamable solo dentro de `#ifdef BLOXD_SCENE_DEPTH`

Ver [Estructuras](structures.md#campos-condicionales--macros).

## Relacionado

- [Primeros pasos: variantes](../getting-started/variants.md) · [Interior del motor: validación de sombreadores](../internals/shader-validation.md)
