# Recetas de hielo

> API objetivo: 5 · Estado: Analyzed (técnicas extraídas del pack de referencia "Ultra", `preset_ultra`; cada bloque de código pasa un validador WGSL en las 8 variantes — aún sin verificar en el dispositivo)

El motor ilumina el hielo como cualquier otro bloque. Lo que un pack puede añadir: un **brillo direccional** desde el semivector, destellos que **se encienden segundos enteros cada vez, en texels fijos** (no un shimmer que se arrastra), y un blanqueo que hace que el hielo brillante se lea como agua congelada pálida y densa en lugar de plástico blanco. El pack de referencia trata la textura translúcida `ice` de forma especial y deja `ice_brick` (un bloque opaco) con iluminación ordinaria — ambas viven en el [catálogo de texturas](../api/texture-catalog.md) como `bloxdTextureIdIce` / `bloxdTextureIdIceBrick`.

Todo lo de aquí es trabajo de los hooks light de terreno: el hielo es un bloque, así que sus hooks son los hooks de terreno, ramificados por `textureId`.

## I1. Ramificar por la textura de hielo

**Qué consigue.** Sombreado específico de hielo solo para el bloque de hielo translúcido, todo lo demás intacto.

```wgsl
fn bloxdTerrainLight(surface: BloxdSurface, light: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(surface, light);
    if (light.textureId == bloxdTextureIdIce) {
        // ice-specific colour (the sections below fill this in)
        out.colour *= vec3f(0.808, 1.036, 0.944);
    }
    return out;
}
```

**Restricciones.** `textureId` es **0 para la mayoría de caras de modelo** (texturas propiedad del modelo) — los hooks de modelo no deben ramificar por él; el hook de terreno ve los ids del atlas. `ice_brick` es una textura *distinta* y deliberadamente no recibe tratamiento especial: es opaca, y los ladrillos opacos iluminados como hielo brillarían de noche. Compara por constante de nombre, nunca por número ([Internas del registro de texturas](../internals/texture-registry.md)).

## I2. Iluminación de caras de hielo: una curva, no una escala

**Qué consigue.** Hielo que conserva su aspecto vítreo y dependiente de la dirección: brillante en las caras orientadas al sol, pero cayendo *más rápido que lineal* — una curva de potencia sobre el término direccional del juego más un ambiente escalado.

**Principio matemático.** El `directional` del motor (Lambert sumado) responde linealmente; elevarlo a una potencia < 1 (`pow(directional, 0.876)`) *levanta* el rango medio — las caras entre "mirando al sol" y "de canto" siguen visibles, las de canto siguen cayendo. La referencia multiplica primero por una luz de cara fija (`0.483 · directional^0.876`) para que curva y ganancia sean diales independientes, y escala el ambiente por 1.18 para que las caras interiores no se pongan grises.

```wgsl
const packIceFaceLight = 0.483;   // directional light on ice: this
const packIceFaceCurve = 0.876;   // times it, raised to this power
const packIceAmbient = 1.179;     // ambient light times this
const packIceTint = vec3f(0.808, 1.036, 0.944);

fn bloxdTerrainLight(surface: BloxdSurface, light: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(surface, light);
    if (light.textureId == bloxdTextureIdIce && bloxdLit()) {
        var faces = light;
        faces.directional = packIceFaceLight
            * pow(max(light.directional, 1e-6), packIceFaceCurve);
        faces.ambient = light.ambient * packIceAmbient;
        // Re-light the albedo with the rebuilt face terms (engine path).
        out.colour = surface.colour * packIceTint
            * saturate(faces.ambient + faces.directional * faces.diffuse
                + faces.emissive);
        out.colour = bloxdApplyFog(out.colour, light);
    }
    return out;
}
```

**Ajuste.** `packIceFaceLight` fija el brillo general (0.4–0.6); `packIceFaceCurve` la forma de la caída — 1.0 es la respuesta lineal propia del juego, menor (0.8–0.9) es más vítreo, mayor (1.1–1.3) es más duro como la piedra. Estos tres números son la calibración del pack de referencia para *su* grading (L7 en [Recetas de iluminación](lighting.md)); reajústalos tras tu propio grading.

**Fallos y soluciones.** Hielo oscuro al mediodía: tu grading multiplica dos veces — aplica la iluminación de caras *o* el default del motor, no ambos (la referencia reconstruye desde `surface.colour`, descartando `litColour` solo para el hielo). `max(directional, 1e-6)` importa: `pow` de 0 a una potencia fraccionaria es territorio más o menos indefinido que algunos drivers tratan como 0 y otros como NaN.

## I3. El brillo ancho

**Qué consigue.** Un resplandor suave que viaja por el hielo mientras caminas — el primo ancho de un lóbulo especular, lo bastante barato y estable para correr en cada fragmento de hielo.

**Principio matemático.** Enfrentamiento del semivector de Blinn — `dot(normal, normalize(toEye + sunDir))` — elevado a una potencia *baja* (4), con triple compuerta: el sol está arriba (`smoothstep(0, 0.2, sun.y)`), el cielo está abierto (`smoothstep(0.45, 0.98, skyLight)`), y (con sombras reales) el fragmento está fuera de la sombra. El brillo usa el **skyLightColour del motor** en lugar del tinte propio del sol, así que sigue el cielo que muestre el juego (o el cielo de otro pack).

```wgsl
const packIceSheen = 0.1377;      // the sun's sheen strength
const packIceSheenFocus = 4.0;    // higher is narrower

fn bloxdTerrainLight(surface: BloxdSurface, light: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(surface, light);
    if (light.textureId == bloxdTextureIdIce && bloxdLit()) {
        let sunDirection = bloxdSunDirection();
        let eye = bloxdEyePosition();
        let halfway = normalize(eye - light.position) + sunDirection;
        let facing = saturate(dot(light.normal, halfway)
            / max(length(halfway), 1e-4));
        let shown = smoothstep(0.0, 0.2, sunDirection.y)
            * smoothstep(0.45, 0.98, light.skyLight);
        // Sunlit: with real shadows, multiply by bloxdShadow() here (I4).
        out.colour += light.skyLightColour * shown * packIceSheen
            * pow(facing, packIceSheenFocus);
        out.colour = bloxdApplyFog(out.colour, light);
    }
    return out;
}
```

**Ajuste.** `packIceSheenFocus` 2–8: bajo se lee como brillo, alto como foco. Color del brillo: `skyLightColour` sigue el cielo; cámbialo por un tinte solar (estilo `sunColour`, ver [Recetas de agua W6](water.md)) si quieres un hielo dorado de atardecer.

## I4. Destellos estables por texel de mundo

**Qué consigue.** La pieza central: chispas que pertenecen al *hielo* — cada destello vive en un texel fijo, se enciende del todo un momento cada 5–10 segundos, y luego descansa. El campo titila; ningún píxel se arrastra.

**Principio matemático.** Cuatro ideas, todas del mismo hash 3D.

1. **Identidad de texel estable en el mundo** — `floor(position·8 − normal·0.5)` es el texel justo dentro de la cara; `+ renderOffset·8` lo pasa a coordenadas de mundo para que el mismo cristal de hielo conserve los mismos valores aleatorios estés donde estés. (El sesgo `− normal·0.5` evita que los píxeles del borde alternen entre los hashes de dos texels — ver [Recetas de agua W8](water.md).)
2. **Evaluación por texel entero** — el brillo se evalúa **en el centro del texel**, no en la posición del fragmento. El texel entero entonces mira a la luz o no, como uno: esa es la diferencia entre "texels que destellan" y shimmer por píxel.
3. **Selección dispersa** — `random.z >= 1 − share·highlight`: solo una fracción de los texels *dentro del brillo* son candidatos, así que el camino de reflexión del sol chispea denso y el resto del hielo queda tranquilo.
4. **Parpadeo con ciclo de trabajo** — un ciclo horario a prueba de envolvimiento (`hourCycle`, [Trucos matemáticos](math.md)) con un periodo (5–10 s) y una fase aleatorios *por texel*; el destello queda encendido una fracción fija de su ciclo. Y la cantidad de blancura es un *cuarto* valor aleatorio — hasheado desde un texel muy por encima (`texel + (0, 1048576, 0)`) para que sea independiente de los tres primeros sin otro diseño de hash.

```wgsl
fn pack_hashCell(cell: vec3i) -> vec3f {
    // PCG3D (Jarzynski & Olano, "Hash Functions for GPU Rendering"):
    // three random values per whole-number cell.
    var v = bitcast<vec3u>(cell) * 1664525 + 1013904223;
    v.x += v.y * v.z;
    v.y += v.z * v.x;
    v.z += v.x * v.y;
    v ^= v >> vec3u(16);
    v.x += v.y * v.z;
    v.y += v.z * v.x;
    v.z += v.x * v.y;
    return vec3f(v >> vec3u(8)) / 16777216.0;
}
// 0-1 through a cycle that runs a whole number of times per hour, so
// bloxdSeconds()'s 3600 s wrap never jumps.
fn pack_hourCycle(cyclesPerHour: f32, offset: f32) -> f32 {
    let hour = (bloxdSeconds() % 3600.0) / 3600.0;
    return fract(hour * floor(cyclesPerHour) + offset);
}

const packBlockTexels = 8.0;      // texels along a block's texture
const packIceGlintShare = 0.34;   // share of texels that can glint
const packIceGlintFocus = 4.0;    // highlight tightness for the picking
const packIceGlintFloor = 0.4;    // wider floor so edges get candidates
const packIceGlintOn = 0.15;      // share of its 5-10 s cycle a glint is on
const packIceGlintColour = vec3f(0.92, 1.0, 1.0);

// How much this texel glints right now (0 or a whitening amount).
fn pack_iceGlint(light: BloxdLightIn, sunlit: f32) -> f32 {
    let sunDirection = bloxdSunDirection();
    let eye = bloxdEyePosition();

    // World-stable texel identity.
    let texel = floor(light.position * packBlockTexels - light.normal * 0.5);
    let worldTexel = vec3i(texel) + bloxdRenderOffset() * i32(packBlockTexels);
    let random = pack_hashCell(worldTexel);

    // The highlight at the texel's centre, so it glints or doesn't as a whole.
    let centre = (texel + 0.5 + light.normal * 0.5) / packBlockTexels;
    let centreHalfway = normalize(eye - centre) + sunDirection;
    let centreFacing = saturate(dot(light.normal, centreHalfway)
        / max(length(centreHalfway), 1e-4));
    let highlight = max(pow(centreFacing, packIceGlintFocus),
        centreFacing * packIceGlintFloor);

    // Sparse candidates inside the highlight, each on its own 5-10 s cycle.
    let picked = random.z >= 1.0 - packIceGlintShare * highlight;
    let cycle = pack_hourCycle(360.0 + random.x * 360.0, random.y);
    let on = picked && cycle < packIceGlintOn;
    if (!on) {
        return 0.0;
    }

    // A fourth random value: the hash of a texel far above.
    let whiteness = pack_hashCell(worldTexel + vec3i(0, 1048576, 0)).x;
    let shown = smoothstep(0.0, 0.2, sunDirection.y)
        * smoothstep(0.45, 0.98, light.skyLight) * sunlit;
    return shown * whiteness;
}

fn bloxdTerrainLight(surface: BloxdSurface, light: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(surface, light);
    if (light.textureId == bloxdTextureIdIce && bloxdLit()) {
        let glint = pack_iceGlint(light, 1.0);
        // The glint colour: ice tinted towards its own pale colour.
        out.colour = mix(surface.colour * vec3f(0.808, 1.036, 0.944),
            packIceGlintColour * max(surface.colour.r,
                max(surface.colour.g, surface.colour.b)), glint);
        out.colour = bloxdApplyFog(out.colour, light);
    }
    return out;
}
```

**Ajuste.** `packIceGlintShare` 0.2–0.5 con `packIceGlintOn` 0.1–0.25: más texels encendidos más tiempo, o menos y más brillantes — lo segundo se lee más frío. La dispersión de ciclo `360 + random·360` da periodos de 5–10 s; ensánchala para un hielo más perezoso. El desplazamiento `1048576` puede ser cualquier entero distinto — véase [celdas con sal](math.md); la celda lejana es solo por garantía.

**Fallos y soluciones.**
- **Los destellos se arrastran con la cámara** — hasheaste texels de render sin `bloxdRenderOffset()·8`.
- **Los destellos hacen shimmer dentro de un texel** — evaluaste `facing` en el fragmento en lugar del centro del texel.
- **Todos los texels parpadean en sincronía** — compartiste un solo ciclo; el periodo y la fase deben salir ambos del hash propio del texel.
- **Destellos bajo techos / de noche** — faltan las compuertas `shown` (altura del sol, skyLight, sombra).
- **Todo el brillo se enciende en lugar de chispear** — `picked` siempre es true: la fracción multiplica al *brillo* (`share·highlight`), así que los candidatos existen sobre todo dentro de él.

**Rendimiento.** Un PCG3D (más un segundo para la blancura, solo en texels `on`) y un `pow` por fragmento de hielo. No es gratis, pero está acotado: córtalo más allá de la distancia de visión, y recuerda que `textureId == ice` ya excluye a la mayoría del mundo.

## I5. Destellos que conservan el AO y blanqueo por brillo

**Qué consigue.** Dos problemas de integración resueltos: destellos que *se atenúan hacia las esquinas* en lugar de iluminarlas (conservando la oclusión ambiental), e hielo brillante que se vuelve **pálido y desaturado** — como nieve comprimida — en lugar de recortar a plástico blanco.

**Principio matemático.** La oclusión ambiental vive en `surface.colour` (es textura × tinte × AO). Los texels de hielo son casi blancos (pico 0.97–1) *antes* del AO, así que el AO aparece como un pico reducido — lo que significa: escalar el color del destello por el canal pico del propio texel (`peak(colour)`), con una curva de potencia sobre el término direccional de la cara para más profundidad, conserva la oclusión. Blanqueo: juzga "cuán brillante sería esto al aire libre de día" re-sombreando con `skyLight = 1` (así el juicio es el mismo en cuevas y de noche), luego `smoothstep` desde un rango de brillo hacia una mezcla hacia `vec3f(peak)` — gris en el sentido de *canales iguales*, que se lee como pálido, no saturado-hacia-blanco.

```wgsl
fn pack_hashCell(cell: vec3i) -> vec3f {
    var v = bitcast<vec3u>(cell) * 1664525 + 1013904223;
    v.x += v.y * v.z;
    v.y += v.z * v.x;
    v.z += v.x * v.y;
    v ^= v >> vec3u(16);
    v.x += v.y * v.z;
    v.y += v.z * v.x;
    v.z += v.x * v.y;
    return vec3f(v >> vec3u(8)) / 16777216.0;
}
fn pack_hourCycle(cyclesPerHour: f32, offset: f32) -> f32 {
    let hour = (bloxdSeconds() % 3600.0) / 3600.0;
    return fract(hour * floor(cyclesPerHour) + offset);
}
fn pack_peak(colour: vec3f) -> f32 {
    return max(colour.r, max(colour.g, colour.b));
}

const packBlockTexels = 8.0;
const packTopFaceLight = 0.9;      // the game's directional light on top faces
const packIceGlintShare = 0.34;
const packIceGlintFocus = 4.0;
const packIceGlintFloor = 0.4;
const packIceGlintOn = 0.15;
const packIceGlintCurve = 0.735;   // glints dim on dim faces: a power
const packIceTint = vec3f(0.808, 1.036, 0.944);
const packIceGlintColour = vec3f(0.92, 1.0, 1.0);
const packIcePaleFrom = 0.928;     // paler from this brightness
const packIcePaleTo = 1.031;       // fully by this
const packIcePale = 0.346;         // this far towards grey
const packIceSheen = 0.1377;
const packIceSheenFocus = 4.0;
const packIceSheenLift = 0.469;    // sheen brightens by it times this
const packIceSheenPale = 2.583;    // and pales by it times this

fn pack_iceGlintAmount(light: BloxdLightIn) -> f32 {
    let sunDirection = bloxdSunDirection();
    let eye = bloxdEyePosition();
    let texel = floor(light.position * packBlockTexels - light.normal * 0.5);
    let worldTexel = vec3i(texel) + bloxdRenderOffset() * i32(packBlockTexels);
    let random = pack_hashCell(worldTexel);
    let centre = (texel + 0.5 + light.normal * 0.5) / packBlockTexels;
    let centreHalfway = normalize(eye - centre) + sunDirection;
    let centreFacing = saturate(dot(light.normal, centreHalfway)
        / max(length(centreHalfway), 1e-4));
    let highlight = max(pow(centreFacing, packIceGlintFocus),
        centreFacing * packIceGlintFloor);
    let picked = random.z >= 1.0 - packIceGlintShare * highlight;
    let cycle = pack_hourCycle(360.0 + random.x * 360.0, random.y);
    if (!(picked && cycle < packIceGlintOn)) {
        return 0.0;
    }
    let whiteness = pack_hashCell(worldTexel + vec3i(0, 1048576, 0)).x;
    return smoothstep(0.0, 0.2, sunDirection.y)
        * smoothstep(0.45, 0.98, light.skyLight) * whiteness;
}

fn bloxdTerrainLight(surface: BloxdSurface, light: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(surface, light);
    if (light.textureId == bloxdTextureIdIce && bloxdLit()) {
        // 1. The sheen (I3), and the glint amount (I4).
        let sunDirection = bloxdSunDirection();
        let eye = bloxdEyePosition();
        let halfway = normalize(eye - light.position) + sunDirection;
        let facing = saturate(dot(light.normal, halfway)
            / max(length(halfway), 1e-4));
        let shown = smoothstep(0.0, 0.2, sunDirection.y)
            * smoothstep(0.45, 0.98, light.skyLight);
        let sheen = light.skyLightColour * shown * packIceSheen
            * pow(facing, packIceSheenFocus);
        let glint = pack_iceGlintAmount(light);

        // 2. AO-preserving glints: dim with the face's own light. Ice texels'
        // brightest channel is 0.97-1 before AO, so scaling the glint colour
        // by it keeps the occlusion.
        let faceLit = pow(saturate(light.directional / packTopFaceLight),
            packIceGlintCurve);
        let glinted = mix(surface.colour * packIceTint,
            packIceGlintColour * pack_peak(surface.colour), glint * faceLit);

        // 3. Paler where brightest, judged outdoors by day (so the judgement
        // is the same anywhere), and in the sheen.
        let lift = sheen * packIceSheenLift;
        var outdoors = light;
        outdoors.skyLight = 1.0;
        let outdoorPeak = pack_peak(glinted * saturate(
            outdoors.ambient * 1.179 + outdoors.directional
            * outdoors.diffuse) + lift);
        let edge = smoothstep(packIcePaleFrom, packIcePaleTo, outdoorPeak)
            * packIcePale;

        // 4. Light, then whiten past the peak.
        var faces = light;
        faces.directional = 0.483 * pow(max(light.directional, 1e-6), 0.876);
        faces.ambient = light.ambient * 1.179;
        let lit = glinted * saturate(faces.ambient
            + faces.directional * faces.diffuse + faces.emissive) + lift;
        let pale = saturate(edge + pack_peak(sheen) * packIceSheenPale);
        var colour = mix(lit, vec3f(pack_peak(lit)), pale);
        out.colour = bloxdApplyFog(colour, light);
    }
    return out;
}
```

(La referencia aplica su propia cadena `faceShade`/`grade` entre los pasos 3 y 4 — la integración completa, con sombras y grading, está en [Recetas de iluminación](lighting.md); el bloque de arriba es la esencia específica del hielo, autocontenida.)

**Ajuste.** `packIcePaleFrom/To` enmarca "brillante pero sin recortar" — 0.9→1.05 blanquea solo los texels casi blancos; 0.5→0.8 blanquea medio bloque (aguanieve). `packIcePale` es la cantidad de mezcla: 0.3 sutil, 0.7 es campo de nieve. `packIceGlintCurve` 0.6–0.9: cuán fuerte tragan esquinas los destellos.

**Fallos y soluciones.**
- **Hielo como plástico blanco** — acotaste o escalaste el RGB uniformemente; el arreglo *es* la `mix` hacia `vec3f(peak)`: canales iguales, nunca más allá del pico original.
- **Los destellos iluminan esquinas oscuras** — falta el escalado `faceLit` o se calculó desde `ambient` (plano) en lugar de `directional` (dependiente de la cara).
- **El blanqueo parpadea al girar el día** — el juicio de brillo debe ser *al aire libre de día por construcción* (el truco `skyLight = 1`), no leído de la luz viva.

## Notas de rendimiento

- Todos los costes por fragmento son hashes y `pow` — ninguna lectura de textura. Las partes pesadas (el hash del destello) solo corren en caras `textureId == ice`.
- El segundo hash (`whiteness`) corre solo cuando un destello está `on` — mantenlo dentro del early-out.
- El re-sombreado del blanqueo (`outdoors`) reutiliza el mismo struct `light`; es aritmética, no una llamada a la API.

## Relacionado

- [Recetas de iluminación](lighting.md) — la cadena de sombreado de caras y grading a la que se conecta el hielo
- [Recetas de agua](water.md) — destellos estables por texel en el agua, la misma familia de hashes
- [Trucos matemáticos](math.md) — `pack_hashCell` (PCG3D), `hourCycle`, `peak`
- [Internas del registro de texturas](../internals/texture-registry.md) — constantes de textura con nombre
