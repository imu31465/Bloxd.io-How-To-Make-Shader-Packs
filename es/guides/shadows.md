# Sombras

> API objetivo: 5 · Tipo: referencia técnica

Dos eras de hacer sombras: la receta clásica de `skyLight` (funciona en todo build desde v4), y las **sombras reales de sol/luna** que la v5 añadió a la API (`bloxdShadow()`). Para un paquete nuevo en un build actual, prefiere la verdadera.

## Se puede / no se puede (en API v5)

| Efecto | ¿Posible? | Cómo |
|---|---|---|
| Sombras reales que siguen al sol (bloques, jugadores, mobs, objetos) | ◎ | `bloxdShadow()` — [la API real de sombras](#la-api-real-de-sombras-api-v5) |
| Haces de luz / god rays en el aire | ◎ | `bloxdAirShadow(t)` muestreado a lo largo del rayo de visión, o `bloxdAirShadowSteps(offset, count)` promediando muchas muestras en una sola llamada (offset se acota a 0–1, count 1–2²⁴) |
| Dirección de sombreado fiel al sol para tus propios cálculos | ◎ | `bloxdShadowDirection()` |
| Las antiguas sombras circulares bajo los jugadores, conservadas junto a las sombras reales | ◎ | `pack.json` → `"keepCircleShadows": true` |
| Oscurecer bajo árboles/techos sin la API de sombras (builds antiguos) | ◎ | inversión del realce de `skyLight` + corte por umbral (abajo) |
| Las sombras siguen las ediciones de bloques en tiempo real | ◎ | ambos sistemas recalculan de inmediato — automático |
| Sombras frías / zonas al sol cálidas | ◎ | desplazamiento de dos colores mezclado por `bloxdShadow()` |
| Acceso a la profundidad del mapa de sombras / proyección de sombras propia | ✕ | el volumen de sombra del motor no es una entrada del paquete; solo lo es el factor final 0-1 |
| Penumbra física | △ | el desenfoque de la sombra de bloques es por bloques enteros; la ruta de vóxeles de cielo está limitada por el BFS |

## La API real de sombras (API v5)

Tres adiciones convirtieron las «sombras» de un truco de iluminación en una entrada de primera clase:

- **`bloxdShadow() -> f32`** — la luz de sol o de luna que alcanza este fragmento: 0 en sombra, 1 iluminado. Bloques, jugadores, mobs y objetos proyectan estas sombras (el objeto en mano en primera persona queda excluido a propósito). Se desvanece a 0 al ponerse el sol o la luna o al girarse la cara; 1 en caras `flags.emissive`.
- **`bloxdAirShadow(t: f32) -> f32`** — la misma luz, muestreada en un punto entre la cámara (t = 0) y este fragmento (t = 1). Solo proyectan bloques (desenfocada a bloques enteros) — pensada para haces de luz.
- **`bloxdShadowDirection() -> vec3f`** — la dirección de avance de la luz que las proyecta (el sol de día, la luna de noche, el sol del cielo por defecto en otro caso; `y` nunca por encima de 0). El uniform creció a 80 bytes por ella ([Formato del paquete](../api/pack-format.md)).

La receta mínima de luz diurna:

```wgsl
fn bloxdTerrainLight(surface: BloxdSurface, light: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(surface, light);
    // 0 in shadow, 1 lit — mix your own two colors
    let sun = mix(vec3f(0.62, 0.66, 0.78), vec3f(1.0), bloxdShadow());
    out.colour *= sun;
    return out;
}
```

Haces de luz: muestrea `bloxdAirShadow` en algunos puntos a lo largo del rayo de visión y acumula la fracción iluminada, luego dispérsala en la niebla:

```wgsl
// in a light hook — cheap 4-tap shaft
var shaft = 0.0;
for (var i = 1u; i <= 4u; i++) {
    shaft += bloxdAirShadow(f32(i) / 4.0);
}
let rays = shaft / 4.0;   // 0..1 how open the air is between you and this fragment
out.colour += rayColour * rays * rayStrength;
```

**`keepCircleShadows`**: cuando un juego proyecta sombras solares de entidades y los sombreadores de tu paquete alcanzan `bloxdShadow()`, el motor descarta por defecto las antiguas sombras circulares bajo jugadores y mobs (se duplicarían con las reales). Pon `"keepCircleShadows": true` en `pack.json` para conservar ambas.

## skyLight es un mapa de sombras por vóxeles (la receta clásica)

`l.skyLight` no es solo un parámetro de brillo. El LightEngine del mesher calcula datos de oclusión por vóxeles estilo Minecraft de **«¿puede esta posición ver el cielo?» — un mapa de sombras**:

1. **Barrido de columnas**: cada columna (x,z) de arriba abajo; la luz de cielo arranca en 15, llega a 0 en los bloques opacos y se atenúa por `lightFilter` (aire 1 / agua 3 / opaco 15)
2. **Relleno por inundación BFS**: se propaga en horizontal a los 6 vecinos (−1 por bloque) — esto suaviza los bordes de sombra. Bajo un oclusor de radio r el valor crudo es (15−r)/15
3. blockLight (antorchas) es un BFS aparte RGB de 3 canales (empaquetado en 4 bits)

Bajo árboles, techos y dentro de edificios el valor ya es bajo e interpola suavemente por vértice. Colocar o romper un bloque recalcula de inmediato — **sombras que siguen en tiempo real**.

## La trampa de la curva de realce

`l.skyLight` llega **tras la curva de realce** (`y = 1-(1-x/(3-2x))³`, una curva S que realza los valores oscuros):

| Lugar | Vóxel crudo | Realzado (= l.skyLight) | pow(·, 5.0) |
|---|---|---|---|
| cielo abierto | 1.00 | 1.00 | 1.00 |
| bajo árbol (radio 2) | 0.87 | **0.97** | **0.86** ← casi intacto |
| radio 3 | 0.80 | **0.92** | 0.66 |
| radio 5 | 0.67 | 0.78 | 0.29 |

**Esta es la causa raíz demostrada de que «la gamma no oscurece las sombras»** — incluso γ=5 solo baja el 0.97 bajo árbol hasta 0.86.

## La solución: inversión del realce + corte por umbral

La curva es monótona y se invierte exacta: `c=(1-y)^(1/3); x=3(1-c)/(3-2c)`. Restaura el valor crudo y luego binariza con un **umbral `smoothstep`**. La propagación BFS del LightEngine es «−1 por bloque adyacente», así que `th = 1 - r/15` es directamente el mando de «radio de oclusión contado como sombra».

La implementación completa (puerta solar + separación cálida/fría + passthrough de blockLight) está en [recetas de realismo](../recipes/realism.md). Pasos clave:

```wgsl
// 1. restore the raw value (skipping this means shadows never appear)
let skyRaw = sh_unlift(l.skyLight);
// 2. threshold-cut — sunlit 1 / shadow 0
let sky = smoothstep(shTh - shSoft, shTh + shSoft, skyRaw);
// the essence of projection: direct sun only reaches places that see the sky
let lit = sunL * sky;
```

Mandos: **área** = `shTh` (0.93→radio 1.5 / 0.87→2 / 0.80→3 / 0.67→5); **suavidad de borde** = `shSoft`; **oscuridad del núcleo** = el mínimo ambiente y el desplazamiento de dos puntos de dispersión de cielo; sombras vespertinas largas ≈ `thEff = shTh + 0.10 * (1 - clamp(sunDir.y, 0.0, 1.0))`.

**En los builds actuales puedes poner toda esta receta tras la puerta de `bloxdShadow()`** en lugar del corte por umbral — la ruta de vóxeles de cielo sigue siendo útil para sombras de semitono estilizadas o como fallback cuando quieres una sola vía de código para todos los builds.

## Límites honestos

- La ruta de vóxeles de cielo referencia el **cielo hacia arriba**, así que **no gira con el sol** (los bordes suaves vienen de la propagación BFS) — `bloxdShadow()` es la API que sí gira
- El volumen de sombra del motor no está expuesto — los paquetes consumen el factor final 0-1, nunca el mapa de sombras en sí
- La penumbra precisa al píxel queda fuera de alcance: `bloxdAirShadow` desenfoca a bloques enteros, y la ruta de vóxeles de cielo está limitada por la propagación BFS

## Relacionado

- [Funciones: funciones de sombras](../api/functions.md) · [recetas de realismo](../recipes/realism.md) (la receta clásica de sombra proyectada) · [Interioridades de la iluminación](../internals/lighting-internals.md) · [Consejos de depuración](debugging.md)
