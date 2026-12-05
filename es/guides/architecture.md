# Arquitectura del pack

> API objetivo: 5 · Tipo: referencia técnica

Cómo se sostiene un pack de sombreadores *grande*: interruptores de características, división de fuentes, funciones compartidas, la entrega surface→light, y lo que cuesta cada elección. Escrito desde la estructura del pack de referencia "Ultra" (`preset_ultra`) — un pack completo con sombras reales, agua e hielo que destellan, espuma de orilla y nubes 3D — pero los patrones valen para cualquier pack que pase de un par de pantallas de código.

## Un pack, un archivo, muchas fuentes

El cargador lee **todos los archivos `.wgsl` del zip** (más `pack.json`) y los concatena en un único módulo, en **orden de ruta** — no existe `#include` ni archivo de entrada especial. `pack.wgsl` es solo la *convención* para la entrada (el pack por defecto del propio motor usa ese nombre); el cargador no le da ningún trato especial, y en el zip del propio paquete de referencia el orden de ruta la coloca sexta, entre `light.wgsl` y `water.wgsl`. Nada se rompe, por dos razones: las declaraciones de ámbito de módulo de WGSL son independientes del orden, y **los flags del preprocesador son globales al pack** — cada `#define` se reúne de cada archivo antes de evaluar cualquier `#ifdef`, de modo que `light.wgsl` puede comprobar un `#ifdef SHADOWS` definido en `pack.wgsl` aunque se ordene antes ([Preprocesador](../api/preprocessor.md)). El único orden que importa es la inicialización de los `var` de ámbito de módulo ([Estructura del pack](../getting-started/pack-structure.md)).

```
pack.wgsl        interruptores de características (#define), constantes de ajuste, los hooks
common.wgsl      hashes, softClip, helpers de sol/golden — solo matemática
waves.wgsl       la superficie del agua: trenes de olas, capas, normales, anillos
water.wgsl       sombreado del agua: espejo del cielo, destellos, espuma, profundidad
foam.wgsl        espuma de orilla (la geometría tras el agua)
ice.wgsl         material del hielo: iluminación de caras, destellos, blanqueo
light.wgsl       la tubería de iluminación: sombras, luz de bloque, grading
clouds.wgsl      el horneado de nubes + la marcha del cielo
```

**Reparto de responsabilidades.** La matemática vive en `common`; un *material* por archivo; la tubería de iluminación — a la que llama cada material — en `light`; la atmósfera independiente de la geometría en `clouds`; y los hooks, el único código sobre el que el motor tiene opiniones, en `pack`. Si una función es usada por dos materiales, baja un nivel. El pago es la facilidad de diff y la reutilización: los destellos del hielo y los del agua comparten `hashCell` y `hourCycle` sin que ningún material sepa que el otro existe.

Mantén tu paso de build trivial y visible (un `cat` en un script, o la función de exportación de tu editor); un pack que no pueda reensamblarse desde su fuente en un comando se desviará de su fuente en una semana.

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

## Interruptores de características: tus propios `#define`

El pack de la referencia empieza con seis interruptores:

```wgsl
// Switches: put // before one to turn it off, or remove it to turn it on.
#define SHADOWS        // Real shadows, not shade under cover
#define SCENE_DEPTH    // Water deepens over its floor, with shore foam
#define SPARKLES       // Glitter in water's glint, and texels that catch light
#define RINGS          // Rings spreading on water
#define ICE_GLINTS     // Ice texels glint now and then
#define CLOUDS         // Clouds as blocks in the sky
```

Todo lo que va detrás se protege con ellos: `#ifdef RINGS` alrededor de la función de anillos *y* las constantes de anillos *y* el término de anillos en la normal. La idea es la **eliminación a nivel de característica**: comenta una línea y la característica entera — código, constantes y coste — desaparece de cada variante del pack compilado.

Lee la letra pequeña antes de adoptar esto:

- Son **interruptores de autoría**, no opciones de ejecución. Cada combinación compila a un pack distinto; el pack publicado los tiene todos fijos. Las macros propias del motor (`BLOXD_STRICT` / `BLOXD_ALPHA` / `BLOXD_SCENE_DEPTH`) son el sistema de variantes de ejecución — tus interruptores van anidados *dentro* ([Preprocesador](../api/preprocessor.md)).
- Un interruptor que solo elimina un *término aditivo* es sobre todo disciplina cosmética — el compilador elimina el código muerto de todos modos. Los interruptores que importan eliminan **bucles y lecturas de textura** (el bucle de ruido de los anillos, la API de sombras) o hooks enteros (CLOUDS elimina `bloxdSkyLight` por completo, restaurando el cielo por defecto).
- Las constantes tras un interruptor deben protegerse también (`#ifdef RINGS const RING_STRENGTH ... #endif`) — el validador rechaza las referencias usadas-pero-sin-definir en el momento en que apagas el interruptor. Compila de prueba tu pack con todos los interruptores apagados de vez en cuando; un pack que solo compila con todo encendido no tiene interruptores, solo decoración.

## La entrega surface → light

La tubería llama a tu **hook surface a mitad del shader y a tu hook light al final, en el mismo fragmento** ([Internas de la invocación de hooks](../internals/hook-invocation.md)). Eso convierte a un `var<private>` de ámbito de módulo en el canal natural para "lo que la superficie averiguó, la luz lo necesita":

```wgsl
#define SPARKLES   // (the pack's own feature switch, defined in pack.wgsl)

// What the surface hook leaves the light hook.
struct PackWaterLayers {
    waves: vec3f,
    rough: f32,
    drift: vec3f,
    chop: vec3f,
}
struct PackWaterSurface {
    layers: PackWaterLayers,
    rippled: vec3f,   // the normal, tilted by the layers
    thickness: f32,   // of the water the eye looks through
    foam: f32,        // with BLOXD_SCENE_DEPTH, else 0
#ifdef SPARKLES
    glint: vec2f,     // texelGlint()
#else
    sheen: f32,       // sheenTowards()
#endif
}
var<private> packWater: PackWaterSurface;
```

Las reglas que lo mantienen seguro:

- **El inicio en cero está garantizado.** Un `var<private>` empieza a cero; una variante cuyo hook surface falta o retorna antes lee ceros sanos, nunca basura.
- **Escribe antes de cualquier return anticipado.** Por dos razones: tu propio hook light no debería leer los valores del fragmento anterior, y — más grave — **las derivadas leen píxeles vecinos**: si las invocaciones helper se salen antes de la línea que calcula los valores basados en `bloxdOpaqueBehind()`, el `dpdx`/`dpdy` compartido del quad es veneno ([Recetas de agua W11](../recipes/water.md) tiene la historia completa).
- **Los campos condicionales reflejan el patrón del motor.** El `#ifdef` dentro de tus propios structs es exactamente cómo existe `BloxdSurface.alpha`; mantiene compilando las variantes con la función apagada.
- **Es estado por fragmento, no memoria.** Nada sobrevive entre fragmentos, draws o frames. Si necesitas datos por fragmento también en el hook de *vértice* — esa es una invocación distinta; recalcula.

El mismo mecanismo pasa datos que la API no da: `bloxdOpaqueBehind()` se puede llamar desde ambos hooks, pero la *normal reconstruida de lo de detrás* (un truco de derivadas) se calcula una vez, en el hook surface, y se entrega.

## Una tubería de iluminación, muchos materiales

Los hooks light de la referencia son tres adaptadores delgados sobre una tubería:

```wgsl
// The pipeline's shared analysis (Lighting recipes L4): day, sunlit,
// block light and the composed world light, computed once per fragment.
struct PackLighting {
    day: f32,
    sunlit: f32,
    block: vec3f,
    world: vec3f,
}
fn pack_lighting(light: BloxdLightIn) -> PackLighting {
    let day = smoothstep(0.35, 0.85,
        dot(light.skyLightColour, vec3f(0.2126, 0.7152, 0.0722)));
    return PackLighting(day, 1.0, vec3f(0.0), vec3f(1.0));
}

// The hooks are thin adapters over it.
fn bloxdTerrainLight(surface: BloxdSurface, light: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(surface, light);
    let lit = pack_lighting(light);          // once per fragment
    var colour: vec3f;
    if (light.textureId == bloxdTextureIdIce) {
        colour = surface.colour * lit.world; // (material branch: ice)
    } else {
        colour = surface.colour * lit.world; // (the solid path)
    }
    out.colour = bloxdApplyFog(colour, light);
    return out;
}

fn bloxdModelLight(surface: BloxdSurface, light: BloxdLightIn) -> BloxdLight {
    // Models: the same solid path.
    var out = bloxdDefaultLight(surface, light);
    let lit = pack_lighting(light);
    out.colour = bloxdApplyFog(surface.colour * lit.world, light);
    return out;
}
```

El punto de ramificación del material es `textureId` (solo terreno — las caras de modelo llevan 0) o `flags` (`surface.flags.emissive` saca a la lava y a los bloques brillantes del camino del agua por completo). Todo lo independiente del material — día/noche, sombras, luz de bloque, el grading, la niebla — vive en la tubería; todo lo específico del material vive detrás de una función con la misma forma: `(surface, light, lit) -> vec3f`.

**El memo es el punto.** `pack_lighting(light)` devuelve un struct (`day`, `sunlit`, `block`, `world`) que consumen el hielo, el agua y el terreno; `bloxdShadow()` se lee exactamente una vez por fragmento, dentro de él. Sin el struct, un pack re-deriva día/noche tres veces por fragmento y lee el mapa de sombras tres veces.

## Las constantes como tabla de ajuste

El `pack.wgsl` de la referencia es un tercio constantes, cada una con un comentario de línea nombrando qué hace y (donde no es obvio) su rango aproximado:

```wgsl
const WHITECAP_STRENGTH = 0.08;         // On tall, rough crests.
const CREST_GLOW_STRENGTH = 0.5;        // Sunlight through wave tops.
const DRIFT_FOAM_STRENGTH = 0.32;
const FOAM_WIDTH = 0.7;                 // Blocks out from the shore,
const FOAM_SOLID = 0.45;                // solid this share, then fading.
```

Trátalas como **la calibración de ese pack**, no como valores estándar: se ajustaron contra los colores de cielo, las alturas de ola y el grading de ese pack. Cuando levantes una técnica, levanta su *estructura* y reajusta los números contra tu propio cielo y grading — las recetas de [Agua](../recipes/water.md), [Hielo](../recipes/ice.md) y [Nubes](../recipes/clouds.md) listan cada constante con su rango de trabajo exactamente por eso. Dos disciplinas mantienen honesta una tabla de constantes:

- **Una constante, un significado.** Si `WIND_STRENGTH` escala los anillos, la espuma a la deriva *y* la bruma del cielo, ajustar el viento significa reajustar el cielo — mantén ortogonales los diales ortogonales, o documenta el acoplamiento.
- **Las constantes derivadas se derivan visiblemente.** `SHADE_COLOUR = vec3f(...) / (SUN_TINT * 1.25)` declara su relación con el tinte del sol; un número mágico ahí se rompe en silencio cuando reajustes el sol.

## strict / allow en un pack grande

La matriz de variantes ([Preprocesador](../api/preprocessor.md)) significa que un pack compila de ocho maneras. En la práctica, en un pack con esta forma:

- **Hooks de vértice**: ninguno (la referencia mueve sus olas a las normales, no a la geometría) — la regla más estricta satisfecha por no jugar.
- **`BLOXD_ALPHA`**: solo el hook de superficie de líquidos escribe alpha; él guarda el mínimo strict: `#ifdef BLOXD_STRICT alpha = max(alpha, surface.alpha)` — los juegos strict nunca reciben agua más transparente que la del propio motor.
- **`BLOXD_SCENE_DEPTH`**: cada llamada a `bloxdOpaqueBehind()`, y la espuma que depende de ella, va detrás de un `#ifdef BLOXD_SCENE_DEPTH` con un camino `#else` (profundidad asumida, sin espuma) — así las variantes del lado de terreno compilan con la misma fuente.
- **Los interruptores de características componen con las macros de variante.** `#ifdef SPARKLES` dentro de `#ifdef BLOXD_ALPHA` está bien; lo que no puedes hacer es poner a prueba una macro de variante para *decidir comportamiento* más allá de los hechos documentados de visibilidad de campos — las macros dicen qué campos existen, no en qué juego estás.

## Lo que cuesta cada característica

Aquí no hay mediciones — la *forma* del coste, para guiar dónde meter mano primero cuando caen los FPS (ver [Rendimiento](performance.md) por el método):

| Característica | Coste por fragmento | Notas |
|---|---|---|
| La tubería de iluminación (secciones L) | ~2 productos punto de luma, una cadena de `pow`, una lectura de sombras | corre en *cada* fragmento — el coste suelo |
| Capas de agua | 4–6 pendientes de ruido (16–24 hashes), 6 senos | sin lecturas de textura; corta por distancia los extras |
| Destellos por texel / chispas | 1 PCG3D + 1–2 ruido de valor, solo hielo / superficies de agua | el segundo hash solo en texels iluminados |
| Espuma de orilla | matemática de geometría + 2 PCG3D | solo donde `behind.hit` bajo superficies de agua |
| Anillos | 3 pendientes de ruido en un bucle | la característica de agua más recortable |
| La marcha de nubes | 2–4 lecturas de distancia con signo por píxel de *cielo* | el salto adelante hace el trabajo pesado |
| El horneado de nubes | una vez, fuera del camino del frame | gasta con generosidad |

Dos victorias estructurales más grandes que cualquier microoptimización: el early-out de `fogAlpha` (saltarse todo el sombreado de líquidos cuando la niebla ganó — agua del horizonte gratis) y `bloxdSetCloudCover` solo desde el hook Sky (en cualquier otro sitio es un no-op, así que no desperdicies el tiempo de otros hooks calculándolo).

## Lista de comprobación para hacer crecer un pack

1. Empieza de los hooks hacia fuera: primero los defaults, un efecto, mide.
2. Introduce `pack_lighting()` en el momento en que un segundo material quiera el día/noche.
3. Añade un interruptor por característica, con sus constantes, y compila de prueba con él apagado.
4. Mueve cualquier función usada dos veces a la capa compartida; nombra las constantes por lo que ajustan.
5. Mantén el ensamblado de archivo único en un comando; verifica que el archivo publicado compila en las 8 variantes antes de distribuir ([Lista de comprobación en juego](testing.md)).

## Relacionado

- [Hooks de sombreado](../api/hooks.md) · [Preprocesador](../api/preprocessor.md) · [Internas de la invocación de hooks](../internals/hook-invocation.md)
- [Recetas de agua](../recipes/water.md) — la entrega y las reglas de derivadas en contexto
- [Rendimiento](performance.md) · [Lista de comprobación en juego](testing.md)
