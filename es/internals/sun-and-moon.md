# El sol y la luna

> API objetivo: 5 · Tipo: referencia técnica

`bloxdSunDirection()` lee un búfer con la dirección del sol, que solo se actualiza cuando cambia el tipo de skybox. La condición decisiva no es si el cielo muestra un sol, sino **si el skybox es de tipo `earth`**.

| Skybox | `bloxdSunDirection()` |
|---|---|
| `default` (cielo procedural) | Distinto de cero (valor predeterminado más abajo) |
| `gloomy` / `interstellar` / `space_*` (texturas cubo) | **Siempre (0,0,0)** |

Cuando `bloxdSunDirection()` devuelve un vector distinto de cero, la dirección de la luna es `-bloxdSunDirection()` (el motor la sitúa justo en sentido opuesto al sol). Si devuelve cero, esta función no permite conocer la dirección real de la luna. La noche se determina por la altura del sol: la luna está sobre el horizonte cuando `bloxdSunDirection().y < 0` (el sol está bajo el horizonte). En los mundos predeterminados el sol es estático, por lo que la luna también lo es; solo se mueve en mundos que implementan un ciclo día/noche.

La dirección solar por defecto ronda `(-0.56, 0.81, -0.18)` (vector unitario de `inclination` = −0.2 / `azimuth` = 0.55, estático). Referencia útil para estimar la dirección de los reflejos al probar packs.

El motor no incorpora un ciclo día/noche. `inclination` permanece estático; los mundos que implementan un ciclo dinámico actualizan ese valor desde la lógica del juego. `bloxdSunDirection()` refleja cada actualización.

La iluminación direccional del terreno se limita a dos fuentes creadas al iniciar la escena. Su **dirección e intensidad permanecen constantes tanto de día como de noche**. En otras palabras, la iluminación del terreno no cambia con la hora; la apariencia diurna o nocturna depende únicamente del skybox y de `bloxdSunDirection()`. Por eso, los packs que oscurecen el terreno por la noche deben estimar la hora a partir de `bloxdSunDirection()`, como en la técnica `sunPresent` de [Diseñar looks nocturnos](../guides/night.md).

## Cómo los dibuja el motor (y por eso los packs repintan)

El sol, la luna y las estrellas **no tienen hooks** — "los skyboxes y el sol, la luna y las estrellas no usan hooks" es el texto de la propia cabecera. Lo que dibuja el motor, visto desde la tubería de cielo del renderer:

| Cuerpo | Qué es | Tamaño angular |
|---|---|---|
| Sol | un plano billboard de 1×1 orientado a cámara, escalado al 12% de su distancia, con la textura `dayNight/sun.png` (8×8: un cuadrado blanco con borde amarillo) | `2 × atan(0.06)` ≈ **6.9°** de ancho |
| Luna | la misma construcción al 10%, con `dayNight/moon.png` (8×8: un cuadrado pálido de dos tonos) | `2 × atan(0.05)` ≈ **5.7°** de ancho |
| Estrellas | un cubemap de luminancia (`dayNight/stars_*.png`) en una caja grande, mezclado aditivamente | todo el cielo |

El posicionamiento es exactamente `bloxdSunDirection()` para el sol y su negación para la luna (calculado con el mismo `inclination`/`azimuth`/`up` del skybox, o un `sunPosition` explícito cuando el mundo lo fija), colocado al 80% del plano lejano de la cámara e ignorando la niebla. Sus opacidades vienen de los ajustes día/noche del juego — los mismos valores que tu hook Sky recibe como `sky.sunOpacity` / `moonOpacity` / `starOpacity` (0 cuando está oculto, si no acotado a 0–1).

El orden de dibujo sobre tu color de cielo, según el comentario de `BloxdSkyIn`: **niebla, luego las estrellas del ciclo día/noche, luego su sol y su luna**. Así que una pintura de `bloxdSkyLight` siempre queda *debajo* de la niebla del juego, mientras que las vallas quedan *por encima* — un reemplazo fiel debe convivir con un sol con niebla cerca del horizonte.

### La tubería de cobertura

`bloxdSetCloudCover(cover)` — invocable solo desde el hook Sky — es el puente entre tu pintura y los cuerpos nativos. Por píxel de cielo registra una cobertura de 0 (despejado, por defecto) a 1 (totalmente cubierto); cuenta la última llamada. El motor dibuja entonces las estrellas, el sol y la luna *"según la parte que quede despejada"* (`1 − cover`): con cover 1 esconde los tres detrás de lo que hayas pintado — nubes, un horizonte, un planeta, o el sol de reemplazo de [Recetas de cielo, sol y luna](../recipes/sky.md). A través de `bloxdSky` la llamada no hace nada, y solo el hook Sky puede alcanzarla.

Dos consecuencias que conviene conocer:

- **La cobertura es por píxel, no por cuerpo.** No puedes ocultar el sol y conservar las estrellas en el mismo píxel; los tres se atenúan a la vez.
- **Las vallas no reciben niebla** (`applyFog` desactivado, dibujadas tras el paso de niebla), mientras que tu reemplazo sí. Un sol pintado se disuelve en la bruma del horizonte donde el nativo habría seguido nítido.

### El disco solar del propio cielo terrestre

Aparte de la valla, la dispersión estilo Preetham de `bloxdDefaultSkyLight` lleva un pequeño disco solar horneado en el color del cielo (unos 0.53° — de tamaño solar realista, no de valla), más el resplandor rayleigh/mie alrededor de la dirección del sol. Al ser parte del color, `bloxdSky(direction)` **sí** lo incluye (junto con lo que pinte tu hook), mientras que el sol y la luna en valla, las estrellas y la niebla quedan fuera. Sobrescribir `colour` partiendo de `bloxdDefaultSkyLight(sky)` lo conserva; pintar desde cero lo pierde.

## R-A. Luz de luna

Añade Lambert blanco-azulado y especular débil solo mientras la luna está arriba. `moonUp` es 0 en mundos de sol estático por defecto: allí no pasa nada — **luz lunar que solo se activa en mundos con ciclo día/noche, y por ello segura**.

```wgsl
fn bloxdTerrainLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(s, l);
    if (bloxdLit()) {
        // La luna está opuesta al sol solo cuando el vector de dirección solar no es cero.
        let moonDir = -bloxdSunDirection();
        let moonUp  = smoothstep(0.0, 0.15, moonDir.y);
        if (moonUp > 0.0) {
            let n     = normalize(l.normal);
            let diff  = max(0.0, dot(n, moonDir));
            let view  = normalize(bloxdEyePosition() - l.position);
            let halfV = normalize(moonDir + view);
            let spec  = pow(max(0.0, dot(n, halfV)), 48.0) * 0.25;
            out.colour += vec3f(0.10, 0.14, 0.24) * (diff * 0.6 + spec) * moonUp;
        }
    }
    return out;
}
```

## Relacionado

- [Recetas de cielo, sol y luna](../recipes/sky.md) — ocultar y repintar los cuerpos nativos, formas, estrellas, atardeceres
- [Recetas de nubes](../recipes/clouds.md) — la textura de nubes y nubes guiadas por cobertura
- [El hook Sky](../api/hooks.md) · [BloxdSkyIn](../api/structures.md) · [bloxdSetCloudCover](../api/functions.md#bloxdsetcloudcover)
