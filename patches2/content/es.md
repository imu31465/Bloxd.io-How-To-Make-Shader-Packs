<!-- audit2-sha256: aea678b94f3e250afb97909e2d0db809c5598448458fb57e151727718b23c6fa -->
<!-- @pre -->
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

<!-- @archnew -->
El cargador lee **todos los archivos `.wgsl` del zip** (más `pack.json`) y los concatena en un único módulo, en **orden de ruta** — no existe `#include` ni archivo de entrada especial. `pack.wgsl` es solo la *convención* para la entrada (el pack por defecto del propio motor usa ese nombre); el cargador no le da ningún trato especial, y en el zip del propio paquete de referencia el orden de ruta la coloca sexta, entre `light.wgsl` y `water.wgsl`. Nada se rompe, por dos razones: las declaraciones de ámbito de módulo de WGSL son independientes del orden, y **los flags del preprocesador son globales al pack** — cada `#define` se reúne de cada archivo antes de evaluar cualquier `#ifdef`, de modo que `light.wgsl` puede comprobar un `#ifdef SHADOWS` definido en `pack.wgsl` aunque se ordene antes ([Preprocesador](../api/preprocessor.md)). El único orden que importa es la inicialización de los `var` de ámbito de módulo ([Estructura del pack](../getting-started/pack-structure.md)).

<!-- @hooks -->
## Qué hooks sobrescribe la referencia

Un pack puede definir diez hooks de render más el horneado de nubes; la referencia implementa exactamente seis, y cada ausencia también es una decisión:

| Hook | Vive en | Por qué
|---|---|---|
| `bloxdTerrainLight` | `pack.wgsl` | el despachador: hielo frente al camino sólido
| `bloxdModelLight` | `pack.wgsl` | una línea — `return solidLight(surface, light);` — los modelos comparten el grado sólido del terreno, así que mobs, objetos y jugadores nunca parecen pegados al mundo
| `bloxdLiquidSurface` | `pack.wgsl` | normales de oleaje, color de profundidad, la pila de opacidad
| `bloxdLiquidLight` | `pack.wgsl` | cielo espejado, destellos, espuma, graduado, niebla
| `bloxdSkyLight` | `pack.wgsl` | la capa de nubes, tras `#ifdef CLOUDS`
| `bloxdCloudTexture` | `clouds.wgsl` | el horneado de nubes, con sus ayudantes

Los cinco que quedan en los valores por defecto del motor: los tres **hooks de vértice** (el pack mueve las olas a las normales, no a la geometría — la regla más estricta satisfecha por no participar), **`bloxdTerrainSurface`** (sin distorsión por texel del terreno) y **`bloxdModelSurface`** (los modelos conservan el tratamiento de superficie propio del motor). Cada hook que escribes es una variante que debes probar; un hook que no necesitas es un hook que no escribes.

<!-- @psnew -->
- Los archivos `.wgsl` se concatenan en un único módulo, así que puedes repartir el código entre varios archivos y subdirectorios. No hay restricciones para los nombres. La concatenación sigue el **orden lexicográfico de las rutas** (las declaraciones a nivel de módulo no dependen del orden; el único código sensible al orden es la inicialización de los `var` de ámbito de módulo — nunca `#define`/`#ifdef`, porque los flags del preprocesador se reúnen de todo el pack antes de evaluar cualquier condicional, véase [Preprocesador](../api/preprocessor.md)). Los archivos que no sean `.wgsl` (como los README) se ignoran.

<!-- @manifest -->
## El manifiesto más pequeño que carga

`apiVersion` más `name` es todo lo que la validación exige — los campos opcionales son opcionales en la práctica, no solo en el esquema. El pack de referencia "Ultra" entrega un manifiesto de exactamente tres campos y 64 bytes:

```json
{ "apiVersion": 5, "name": "Ultra Preset", "author": "Bloxd" }
```

Sin `description` (la interfaz de ajustes simplemente no muestra nada extra) y sin `keepCircleShadows` — así, en los juegos que proyectan sombras de sol de entidades, el uso que hace el pack de `bloxdShadow()` hace que el motor descarte las sombras circulares bajo jugadores y mobs, que es justo el aspecto que ese pack busca ([Sombras](../guides/shadows.md)). Cada campo que omites es un comportamiento cuyo valor por defecto aceptas; el manifiesto mínimo es una declaración de intenciones, no un atajo.

<!-- @stack -->
**La pila de opacidad completa, en el orden de la referencia.** El listado de arriba muestra el núcleo de profundidad; el `bloxdLiquidSurface` publicado compone cinco términos, uno por característica, en un solo lugar: el cuerpo de profundidad (`SHALLOW_ALPHA`→`DEEP_ALPHA` según el grosor) → la mezcla uniforme de rasante → con `SPARKLES` los texels fijos **suman** opacidad (`+ glint.x · TEXEL_GLINT · TEXEL_GLINT_ALPHA` — los texels que destellan se leen como luz *sobre* la superficie, no como una calcomanía debajo, W8) → con `BLOXD_SCENE_DEPTH` la espuma de orilla la **maximiza** (`max(alpha, foam · FOAM_OPACITY)` — la espuma nunca es translúcida, W11) → y solo después el suelo estricto y la sujeción. Sumar y luego maximizar, nunca mezclas anidadas: cada característica aporta exactamente un término y se puede apagar sin tocar a las demás.

<!-- @rownew -->
| `TEXEL_GLINT_SHARE` / `TEXEL_GLINT_FOCUS` / `TEXEL_GLINT_ALPHA` | 0.3 / 450 / 0.6 | 0.15–0.5 / 300–700 / 0.3–0.8 | texels dispersos que destellan / su anchura / la opacidad que suman |