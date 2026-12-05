# Iluminación

> API objetivo: 5 · Estado: Verified (portado a la API actual — se recomienda reverificar en el dispositivo)

## Curva S de contraste

```wgsl
fn pack_scurve(c: vec3f, strength: f32) -> vec3f {
    let c01 = clamp(c, vec3f(0.0), vec3f(1.0));
    return mix(c01, c01 * c01 * (vec3f(3.0) - 2.0 * c01), strength);
}
```

## Neblina de distancia (niebla propia)

```wgsl
fn bloxdTerrainLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(s, l);
    let dist = distance(bloxdEyePosition(), l.position);
    // add 0..0.35 of custom fog from 64 to 192 blocks
    let haze = clamp((dist - 64.0) / 128.0, 0.0, 1.0) * 0.35;
    out.colour = mix(out.colour, l.fogColour, haze);
    return out;
}
```

## Luz nocturna azul y protección de lámparas

```wgsl
fn bloxdTerrainLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(s, l);
    if (bloxdLit()) {
        let sky = clamp(l.skyLight, 0.0, 1.0);
        out.colour = mix(out.colour, out.colour * vec3f(0.55, 0.68, 1.0), sky * 0.55);
        let blockAmt = max(l.blockLight.r, max(l.blockLight.g, l.blockLight.b));
        out.colour += vec3f(1.0, 0.72, 0.38) * blockAmt * 0.30;
}
    return out;
}
```

## Oscurecer las cuevas

```wgsl
fn bloxdTerrainLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(s, l);
    if (bloxdLit()) {
        let sky = clamp(l.skyLight, 0.0, 1.0);
        let underground = 1.0 - sky;
        out.colour *= mix(1.0, 0.35, underground * underground);
}
    return out;
}
```

> `skyLight` llega post-realce (sección 10): la oclusión leve (bajo árboles: crudo 0.87 → realzado 0.97) apenas oscurece con este método. Sirve para cuevas (crudo 0). Para marcar la "sombra de árboles", usa inversión + umbral de R9.12.

## Ambiente nocturno azulado

> En esta API, `bloxdSunDirection()` es cero cuando el cielo no tiene sol. Lo siguiente no es luz lunar direccional, solo un tenue ambiente azul cuando el cielo está oscuro. La dirección lunar en sí está disponible vía `-bloxdSunDirection()` (solo mundos con ciclo día/noche — [El sol y la luna](../internals/sun-and-moon.md)).

```wgsl
fn bloxdTerrainLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(s, l);
    if (bloxdLit()) {
        let sunPresent = smoothstep(0.0, 0.5, length(bloxdSunDirection()));
        let night = 1.0 - sunPresent;
        let sky = clamp(l.skyLight, 0.0, 1.0);
        let upward = clamp(l.normal.y, 0.0, 1.0);
        out.colour += vec3f(0.025, 0.04, 0.075) * night * sky * upward;
}
    return out;
}
```

## Calidez de atardecer (tinte por altura del sol)

```wgsl
fn bloxdTerrainLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(s, l);
    let sunLen = length(bloxdSunDirection());
    if (sunLen > 0.5) {
        let sunDir = bloxdSunDirection() / sunLen;
        let lowness = clamp(1.0 - sunDir.y, 0.0, 1.0);   // 1 at horizon / 0 overhead
        let sunset = lowness * lowness;
        out.colour = mix(out.colour, out.colour * vec3f(1.12, 0.88, 0.72), sunset * 0.55);
    }
    return out;
}
```

## Reemplazar la salida del motor

```wgsl
fn bloxdTerrainLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight {
    if (bloxdLit()) {
        // NOTE: direct BloxdLight(...) construction is prohibited; rewrite colour from default
        var out = bloxdDefaultLight(s, l);
        let sky = clamp(l.skyLight, 0.0, 1.0);
        let block = max(l.blockLight.r, max(l.blockLight.g, l.blockLight.b));
        let level = clamp(sky * 0.7 + block, 0.0, 1.0);
        // discard engineColour (the engine lighting result) and use "base color × self-computed brightness"
        var col = clamp(s.colour, vec3f(0.0), vec3f(1.0)) * level;
        col = mix(l.fogColour, col, (1.0 - l.fogAlpha));   // discarded engineColour, so fog redo is required
        out.colour = col + s.emission * (1.0 - l.fogAlpha);   // add emission yourself too (required)
        return out;
} else {
        return bloxdDefaultLight(s, l);
}
}
```

## La arquitectura de iluminación integrada

Las recetas de arriba son efectos sueltos. El hook light de un pack de realismo es una **tubería** — la luz del juego entra, un color graduado sale — y el orden de sus etapas es donde se esconde la mayor parte de la calidad. Esta sección documenta la tubería del pack de referencia etapa por etapa; cada etapa es una pieza pequeña y reemplazable, y los números son la calibración de ese pack (reajusta, no heredes).

La tubería, en el orden en que corre el código:

1. **`lighting()`** — repesa la luz del juego: día/noche, sombras, luz de bloque, tintes de cueva/luna → un color de luz `world`
2. **`faceShade()`** — reconstruye el sombreado por cara del juego (relleno, contraste, tintes exteriores)
3. **`litColour()`** — albedo × sombreado de cara × luz de mundo, overlays y encantamientos mezclados
4. **`grade()`** — realce de tonos medios, saturación/vibrance, saturación de brillos, tono oscuro, soft clip
5. **`spillAndFog()`** — derrame del color de la luz de bloque de día, luego la niebla del juego, al final

### L1. Día y noche sin sol

`bloxdSunDirection()` es cero en los mundos cuyo cielo no tiene sol — una prueba de elevación solar llamaría "medianoche" a esos mundos para siempre. El *color* del cielo lo sabe mejor: `luma(skyLightColour)` es brillante de día, oscuro de noche, en todo mundo:

```wgsl
fn pack_luma709(c: vec3f) -> f32 { return dot(c, vec3f(0.2126, 0.7152, 0.0722)); }

// 1 by day or with lighting off, 0 at night — from the sky's colour.
fn pack_daylight(light: BloxdLightIn) -> f32 {
    return smoothstep(0.35, 0.85, pack_luma709(light.skyLightColour));
}

fn bloxdTerrainLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(s, l);
    if (bloxdLit()) {
        out.colour *= mix(vec3f(0.72, 0.78, 1.0), vec3f(1.0), pack_daylight(l));
    }
    return out;
}
```

Para los efectos que quieren la *altura del sol* (colorear la hora dorada), pon a prueba la dirección — pero mantén las dos nociones separadas: los mundos sin sol siguen teniendo día y noche ([El sol y la luna](../internals/sun-and-moon.md)). La regla de decisión completa — qué efectos toman cuál señal, y por qué los efectos del mundo espejo ignoran este a propósito — está en [Recetas de agua W6](water.md).

### L2. Sombras reales que conservan el sombreado de caras del juego

`bloxdShadow()` es el alcance 0–1 del sol/luna, pero **también se desvanece cuando la cara se aleja de la luz** — multiplica tu color por él directamente y oscureces dos veces las caras que ya estaban oscuras. La referencia divide esa componente de giro de cara hacia fuera, conservando solo la sombra geométrica, y mezcla según la confianza en la señal de facing:

```wgsl
// How much of the sun or moon reaches the fragment past what's in its way,
// with bloxdShadow's face-turn fade divided back out.
fn pack_sunReaching(light: BloxdLightIn) -> f32 {
    let toLight = -bloxdShadowDirection();
    let towards = dot(normalize(light.normal), toLight);
    let risen = smoothstep(0.0, 0.1, toLight.y);
    let facing = risen * smoothstep(0.0, 0.5, towards);
    let unshadowed = saturate(bloxdShadow() / max(facing, 1e-3));
    return mix(1.0, unshadowed, smoothstep(0.0, 0.25, facing));
}

const packShadowStrength = 0.5;   // 0 none, 1 full
const packShadeColour = vec3f(0.56, 0.62, 0.78) / (vec3f(1.0, 0.88, 0.68) * 1.25);

fn bloxdTerrainLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(s, l);
    if (bloxdLit()) {
        let shade = (1.0 - pack_sunReaching(l)) * packShadowStrength;
        out.colour *= mix(vec3f(1.0), packShadeColour, shade);
    }
    return out;
}
```

El `mix(1.0, unshadowed, smoothstep(0.0, 0.25, facing))` es la cláusula de honestidad: donde la cara apenas mira a la luz (o la luz se sienta en el horizonte), la división es ruido, así que el fragmento cuenta como iluminado. `packShadeColour` es deliberadamente azulado y pre-dividido por el tinte del sol para que el *color* de la sombra se mantenga constante mientras el sol se entibia.

**Sin `bloxdShadow()`** (builds antiguas, o un solo camino de código para todo): el fallback del vóxel de cielo — decodifica el `skyLight` realzado de vuelta a su nivel 0–15 y sombrea donde haya algo encima:

```wgsl
// The sky light level, 0-15, from the lifted value the hooks receive:
// the game's lift is y = 1 - (1 - x/(3 - 2x))^3; this runs it backwards.
fn pack_skyLevel(skyLight: f32) -> f32 {
    let curved = max(1.0 - clamp(skyLight, 0.0, 1.0), 0.0);
    let base = 1.0 - pow(curved, 1.0 / 3.0);
    return 45.0 * base / max(1.0 + 2.0 * base, 0.0001);
}

const packFakeShadowStrength = 0.4;

// Shade under anything overhead: full from sky light level 14 down, none at 15.
fn pack_shadeUnderCover(light: BloxdLightIn) -> f32 {
    let sky = light.skyLight;
    if (sky >= 1.0) {
        return 0.0;
    }
    var covered = 1.0;
    if (sky > 0.99) {   // sky light 0.99 is level 13.7
        covered = 1.0 - smoothstep(14.0, 15.0, pack_skyLevel(sky));
    }
    return covered * smoothstep(0.0, 0.35, sky) * packFakeShadowStrength;
}
```

Tratamiento completo de la curva de realce y la variante de corte por umbral: [R9.12](realism.md) y [Sombras](../guides/shadows.md).

### L3. Antorchas cálidas, balizas frías, llevado más lejos

`blockLight` llega como RGB (la luz coloreada del motor — antorchas cálidas, balizas cian). El tratamiento de la referencia, más allá del tinte de R9.1: detecta luz **cálida** (rojo sobre azul) y **fría** (azul sobre ambos), tinta la luz cálida hacia el color de antorcha por un factor `warmth`, *blanquea y aviva* la luz fría para que las balizas cian no parezcan débiles, y estira el **alcance** de toda luz — `1 − (1 − strength)^reach` re-ilumina la caída de rango medio sin empujar más allá de 1 en la fuente:

```wgsl
fn pack_peak(c: vec3f) -> f32 { return max(c.r, max(c.g, c.b)); }

const packBlockLightReach = 1.2;             // above 1, light carries further
const packTorchTint = vec3f(1.23, 1.03, 0.76);
const packCoolWhiten = 0.4;                  // blue light turns this far white
const packCoolGain = 1.1;                    // and this much brighter
const packHeldWarmth = 0.6;                  // share of the tint held light takes

fn pack_tintedBlockLight(raw: vec3f, warmth: f32) -> vec3f {
    let strength = min(pack_peak(raw), 1.0);
    if (strength <= 0.0) {
        return vec3f(0.0);
    }
    let invStrength = 1.0 / strength;
    let blue = saturate((raw.b - max(raw.r, raw.g)) * invStrength * 3.0);
    let warm = saturate((raw.r - raw.b) * invStrength * 4.0) * warmth;
    let reached = (1.0 - pow(1.0 - strength, packBlockLightReach)) * invStrength;
    let gain = 1.0 + blue * (packCoolGain - 1.0);
    let whitened = mix(raw, vec3f(strength), blue * packCoolWhiten) * gain;
    return whitened * mix(vec3f(1.0), packTorchTint, warm) * reached;
}

fn bloxdTerrainLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(s, l);
    if (bloxdLit()) {
        // The brighter of block and held light, per channel.
        let block = max(pack_tintedBlockLight(l.blockLight, 1.0),
            pack_tintedBlockLight(l.heldLight, packHeldWarmth));
        out.colour += block * 0.5;
    }
    return out;
}
```

La luz blanca (canales iguales) pasa intacta; los detectores de diferencia de canales son los que evitan el doble tinte de los colores *saturados*. `warmth` menor para la luz sostenida porque una antorcha en la mano iluminando a su portador de rojo cálido se lee como quemadura de sol.

### L4. Toda la luz en un solo struct

El motor compone la luz con `max` (nunca suma — ver [Internas de iluminación](../internals/lighting-internals.md)), así que un pack que quiera que la luz de bloque *rellene* lo que la luz de cielo deja oscuro debe construir su propia composición. La de la referencia: luz de cielo tintada por sombras; de noche, el tinte y la ganancia de la luna; en cuevas, ambiente tintado y realzado; y la oscuridad que *ni* el cielo *ni* la luz de bloque rellenan es lo que la luz final resta de vuelta:

```wgsl
fn pack_luma709(c: vec3f) -> f32 { return dot(c, vec3f(0.2126, 0.7152, 0.0722)); }
fn pack_peak(c: vec3f) -> f32 { return max(c.r, max(c.g, c.b)); }
// (plus pack_sunReaching / pack_shadeUnderCover from L2, pack_tintedBlockLight
//  from L3)

const packMoonTint = vec3f(0.86, 0.96, 1.28);
const packMoonGain = 1.15;
const packCaveTint = vec3f(0.98, 0.99, 1.05);
const packCaveLift = 1.23;
const packShadowStrength = 0.5;
const packShadeColour = vec3f(0.56, 0.62, 0.78) / (vec3f(1.0, 0.88, 0.68) * 1.25);

// Everything the hooks re-derive from the game's light, once.
struct PackLighting {
    day: f32,     // pack_daylight()
    sunlit: f32,  // pack_sunReaching(), 1 without shadows
    block: vec3f, // block + held light, tinted
    world: vec3f, // all light reaching the fragment, before face shading
}

fn pack_lighting(light: BloxdLightIn) -> PackLighting {
    let day = smoothstep(0.35, 0.85, pack_luma709(light.skyLightColour));
    let sunlit = 1.0;   // pack_sunReaching(light) with real shadows
    let shade = 0.0;    // (1.0 - sunlit) * packShadowStrength
    let block = vec3f(0.0);   // L3's tinted block light
    let shadowed = mix(vec3f(1.0), packShadeColour, shade);
    if (!bloxdLit()) {
        return PackLighting(day, sunlit, block, shadowed);
    }
    let cave = 1.0 - smoothstep(0.05, 0.5, light.skyLight);
    let ambient = light.ambientLightColour
        * mix(vec3f(1.0), packCaveTint * packCaveLift, cave);
    let night = mix(packMoonTint * packMoonGain, vec3f(1.0), day);
    let sky = mix(ambient, light.skyLightColour * night * shadowed,
        light.skyLight);
    // Block light fills what sky light leaves dark, up to 1.
    let withBlock = ambient + block * max(vec3f(1.0) - ambient, vec3f(0.0));
    let dark = (vec3f(1.0) - min(sky, vec3f(1.0)))
        * (vec3f(1.0) - min(withBlock, vec3f(1.0)));
    return PackLighting(day, sunlit, block, vec3f(1.0) - dark);
}

fn bloxdTerrainLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(s, l);
    let lit = pack_lighting(l);
    out.colour = s.colour * lit.world;
    out.colour = bloxdApplyFog(out.colour, l);
    return out;
}
```

(Stubs sustituyen a las piezas de L2/L3 para que el bloque compile solo; en el pack ensamblado las funciones reales los rellenan.) El movimiento clave son las dos últimas líneas: en vez de `max(sky, block)` (la regla del motor — una luz gana), dark = lo que queda después de *ambas*, así que una antorcha en una cueva aviva lo que el cielo perdió sin pasarse jamás de lo que el ambiente ya daba.

### L5. Sombreado de caras reconstruido

El sombreado de caras del motor — `ambient + directional × diffuse + emissive`, saturado — es relleno ambiental plano más Lambert. La referencia lo remodela: menos relleno, más contraste, y (al aire libre, de día) un tinte cálido en las caras donde aterriza la luz y uno frío en las que no:

```wgsl
const packAmbientScale = 0.95;               // share of ambient light kept
const packFaceContrast = 1.15;               // unlit faces this times as dark
const packLitTint = vec3f(1.0, 1.0, 0.98);   // outdoors by day, lit faces
const packShadeTint = vec3f(0.92, 0.96, 1.12); // and faces turned away

fn pack_faceShade(light: BloxdLightIn, day: f32) -> vec3f {
    let fill = light.ambient * packAmbientScale;
    let base = saturate(fill + light.directional * light.diffuse
        + light.emissive);
    let shaded = max(vec3f(1.0) - (vec3f(1.0) - base) * packFaceContrast,
        vec3f(0.0));
    let open = smoothstep(0.5, 0.95, light.skyLight);
    let outdoors = day * open * (1.0 - saturate(max(light.emissive.r,
        max(light.emissive.g, light.emissive.b))));
    let directLit = smoothstep(0.15, 0.85, light.directional);
    let tint = mix(packShadeTint, packLitTint, directLit);
    return shaded * mix(vec3f(1.0), tint, outdoors);
}

fn bloxdTerrainLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(s, l);
    if (bloxdLit()) {
        let day = smoothstep(0.35, 0.85,
            dot(l.skyLightColour, vec3f(0.2126, 0.7152, 0.0722)));
        out.colour = s.colour * pack_faceShade(l, day);
        out.colour = bloxdApplyFog(out.colour, l);
    }
    return out;
}
```

`packFaceContrast` > 1 oscurece el extremo *sin luz* (la forma `1 − x` significa que solo oscurece, nunca aviva); las caras brillantes (`emissive` — antorchas, modelos full-bright) quedan excluidas del tinte exterior para no brillar *más* al mediodía. `litColour` luego mezcla los colores de overlay y encantamiento alrededor de esta base (ver [Estructuras de entrada y salida](../api/structures.md)); el orden exacto de la referencia es overlay → shade → enchant.

### L6. El grading: realce, vibrance, saturación de brillos, tono oscuro, soft clip

Una transformación de color para todo el pack, aplicada tras la iluminación y antes de la niebla. Cinco movimientos en orden, cada uno con su razón:

```wgsl
fn pack_luma709(c: vec3f) -> f32 { return dot(c, vec3f(0.2126, 0.7152, 0.0722)); }
fn pack_peak(c: vec3f) -> f32 { return max(c.r, max(c.g, c.b)); }

// Mid-tones lifted, black and white untouched: 4·k·x²(1-x)² peaks at x=0.5.
fn pack_midLift(x: f32, k: f32) -> f32 {
    return x + 4.0 * k * x * x * (1.0 - x) * (1.0 - x);
}
fn pack_softClip(colour: vec3f, knee: f32) -> vec3f {
    let top = pack_peak(colour);
    if (top <= knee) {
        return colour;
    }
    let room = 1.0 - knee;
    let squeezed = knee + room * (1.0 - 1.0 / (1.0 + (top - knee) / room));
    return colour * (squeezed / top);
}

const packSaturation = 1.18;         // by day
const packNightSaturation = 1.28;    // and at night
const packVibrance = 0.12;           // extra, for dull colours only
const packBrightSaturation = 1.07;   // at most, for already-bright colours
const packMidLiftAmount = 0.16;      // midtone lift strength
const packKnee = 0.94;               // channels ease to 1 above this
const packDarkTone = vec3f(0.96, 0.99, 1.05); // dark colours times this

fn pack_grade(colour: vec3f, day: f32) -> vec3f {
    // 1. Saturation by day/night, around luminance.
    let saturation = mix(packNightSaturation, packSaturation, day);
    let luminance = max(pack_luma709(colour), 1e-4);
    // 2. Midtone lift: scale the colour so its luminance is the lifted value.
    let x = min(luminance, 1.0);
    let lifted = pack_midLift(x, packMidLiftAmount);
    let raised = colour * (lifted / luminance);
    // 3. Vibrance: dull colours (small channel spread) saturate more.
    let top = pack_peak(raised);
    let spread = top - min(min(raised.r, raised.g), raised.b);
    let dull = 1.0 - saturate(spread * 2.5);
    let amount = max(saturation + packVibrance * dull, 1.0);
    let aroundLuma = vec3f(lifted) + (raised - vec3f(lifted)) * amount;
    // 4. Bright saturation around the *peak* (not luminance) so no channel
    //    passes 1: sand and snow desaturate less than the luma rule allows.
    let bright = max(min(amount, packBrightSaturation), 1.0);
    let aroundPeak = vec3f(top) - (vec3f(top) - raised) * bright;
    let blend = smoothstep(0.6, 0.9, top);
    let saturated = max(mix(aroundLuma, aroundPeak, blend), vec3f(0.0));
    // 5. Dark tone tint, then soft clip at the knee.
    let brightness = smoothstep(0.05, 0.75, pack_luma709(saturated));
    let tone = mix(packDarkTone, vec3f(1.0), brightness);
    return pack_softClip(saturated * tone, packKnee);
}

fn bloxdTerrainLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(s, l);
    if (bloxdLit()) {
        let day = smoothstep(0.35, 0.85,
            dot(l.skyLightColour, vec3f(0.2126, 0.7152, 0.0722)));
        out.colour = pack_grade(out.colour, day);
    }
    return out;
}
```

Por qué existe cada movimiento: el **realce de tonos medios** (`4k·x²(1−x)²`, cero en ambos extremos) saca el terreno del barro sin tocar el blanco del cielo ni el negro de la cueva; el **vibrance** mide la *apagado* por dispersión de canales para que la piedra gris sature y las flores saturadas no; la **saturación de brillos alrededor del pico** es la regla anti-recorte — separar canales *alrededor del canal máximo* no puede crear un canal por encima de él, así que la arena y la nieve profundizan sin un reventón blanco; el **tono oscuro** tinta solo el extremo oscuro (las sombras nocturnas se van levemente al azul); el **soft clip** (del [Trucos matemáticos](math.md)) sustituye al clamp duro para que los destellos se alisen hacia el blanco en lugar de cortar a color plano.

### L7. Derrame de luz de bloque de día

A plena luz del día, la luz de bloque no tiene espacio para *iluminar* nada — su contribución es un color, no una luz. La referencia le saca provecho: junto a una antorcha al mediodía, los colores se curvan un poco hacia el color de la antorcha, más fuerte en la fuente y cayendo con la propia luz de bloque del juego:

```wgsl
fn pack_peak(c: vec3f) -> f32 { return max(c.r, max(c.g, c.b)); }
// (pack_tintedBlockLight from L3 supplies `lit.block`)

const packSpill = 0.2;        // by day, colours turn this far towards block light
const packSpillFocus = 4.0;   // falling off by this power of the game's light

fn bloxdTerrainLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(s, l);
    if (bloxdLit()) {
        let day = smoothstep(0.35, 0.85,
            dot(l.skyLightColour, vec3f(0.2126, 0.7152, 0.0722)));
        let raw = max(l.blockLight, l.heldLight);
        let near = pow(min(pack_peak(raw), 1.0), packSpillFocus);
        let spill = packSpill * near * l.skyLight * day;
        if (spill > 0.0) {
            let torch = vec3f(1.23, 1.03, 0.76);
            let towards = torch / pack_peak(torch);
            out.colour = mix(out.colour, towards, spill);
        }
    }
    return out;
}
```

Pon la compuerta en `skyLight × day` — una antorcha en una cueva a medianoche debe *iluminar*, no *tintar* (el trabajo de L4). Y nota lo que esto no es: no es bloom; no hay vecindario de pantalla que muestrear. Se lee como *calidez coloreada alrededor de la llama*.

### L8. El orden en que corre el código (y dónde va la niebla)

La tubería ensamblada, un hook, en orden — con los casos especiales de agua/hielo ramificándose *dentro* de ella en lugar de reemplazarla:

```text
bloxdTerrainLight / bloxdModelLight
  ├─ lighting(light)              L4: day, sunlit, block, world
  ├─ [ice? iceColour(...)         Recetas de hielo: su propia curva de caras,
  │    else solidColour(...)]     luego el mismo grading de abajo
  │     ├─ faceShade(light, day)  L5
  │     ├─ litColour(...)         albedo × shade × world, overlay/enchant
  │     └─ grade(colour, day)     L6
  └─ spillAndFog(colour, light)   derrame de L7, luego bloxdApplyFog — al final
```

Dos reglas que vale la pena repetir: el **grading precede a la niebla** (el color de la niebla es del juego, no tuyo para graduarlo) y **`bloxdApplyFog` es siempre la última llamada** en un hook light que reemplaza el color del motor — su valor de retorno es lo que va a pantalla. La referencia también hace early-out donde `fogAlpha ≥ 0.98` (la niebla ganó; nada de lo que computes es visible) — una victoria gratis en el horizonte.

### L9. Notas de rendimiento para la tubería

- `lighting()` se calcula **una vez por fragmento** y lo comparten todos los consumidores — el struct `PackLighting` es el memo. El hielo, el agua y el terreno llaman a la misma función; ninguno re-deriva el día/noche.
- El grading son ~2 productos punto de luma, unos cuantos `pow` y un `softClip` — bastante barato para cada fragmento, pero *es* cada fragmento: mantén los exponentes de `pow` como constantes para que los drivers los plieguen.
- Las sombras (`bloxdShadow()`) cuestan una lectura de textura; la referencia la lee una vez por fragmento dentro de `lighting()`, nunca por efecto.
- La saturación nocturna, el vibrance y el realce de tonos medios son aritmética pura — el grading de "aspecto caro" es la parte más barata de la tubería.

## Relacionado

- [Sombras](../guides/shadows.md) — la API de sombras reales y el fallback de vóxel de cielo, de extremo a extremo
- [Recetas de realismo](realism.md) — R9.1 (cálido×frío), R9.12 (sombras por umbral), R9.10 (niebla), R9.11 (bases del grading)
- [Recetas de hielo](ice.md) — un material que conecta su propia iluminación de caras a esta tubería
- [Recetas de agua](water.md) — la rama de líquidos de la misma tubería
- [Internas de iluminación](../internals/lighting-internals.md) — lo que hace la composición propia del motor (y por qué un pack la reconstruye)
