# Receitas de iluminação (light)

> API alvo: 5 · Estado: Verified (portado para a API atual — reverificação no dispositivo recomendada)

## Curva S de contraste

```wgsl
fn pack_scurve(c: vec3f, strength: f32) -> vec3f {
    let c01 = clamp(c, vec3f(0.0), vec3f(1.0));
    return mix(c01, c01 * c01 * (vec3f(3.0) - 2.0 * c01), strength);
}
```

## Neblina de distância (névoa própria)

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

## Noite: luz azul e proteção das tochas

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

## Escurecer as cavernas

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

> `skyLight` chega pós-lift (seção 10), então oclusão leve (ex.: sob árvores: cru 0.87 → liftado 0.97) quase não escurece com este método. Ele funciona para cavernas (cru 0). Para afiar a "sombra de árvore", use o método de inversão do lift + limiar de R9.12.

## Ambiente noturno azulado

> Nesta API, `bloxdSunDirection()` é zero quando o céu não tem sol. O que segue não é luar direcional, apenas um tênue ambiente azul somado quando o céu está escuro. A direção da lua em si está disponível via `-bloxdSunDirection()` (apenas mundos com ciclo dia/noite — [O sol e a lua](../internals/sun-and-moon.md)).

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

## Calor do pôr do sol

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

## Substituir a saída do motor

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

## A arquitetura de iluminação integrada

As receitas acima são efeitos isolados. O hook de light de um pacote de realismo é um **pipeline** — entra a luz do jogo, sai uma cor graduada — e a ordem dos estágios dele é onde a maior parte da qualidade se esconde. Esta seção documenta o pipeline do pacote de referência estágio por estágio; cada estágio é uma peça pequena e substituível, e os números são a calibração daquele pacote (reajuste, não herde).

O pipeline, na ordem em que o código roda:

1. **`lighting()`** — repesa a luz do jogo: dia/noite, sombras, luz de bloco, tons de caverna/lua → uma cor de luz `world`
2. **`faceShade()`** — reconstrói o sombreamento por face do jogo (preenchimento, contraste, tons de exterior)
3. **`litColour()`** — albedo × sombreamento de face × luz world, com overlays e encantamentos misturados
4. **`grade()`** — lift de meios-tons, saturação/vibrância, saturação de brilhos, tom escuro, soft clip
5. **`spillAndFog()`** — respingo de cor da luz de bloco de dia, depois a névoa do jogo, por último

### L1. Dia e noite sem sol

`bloxdSunDirection()` é zero em mundos cujo céu não tem um — um teste de elevação do sol chamaria esses de "meia-noite" para sempre. A *cor* do céu sabe melhor: `luma(skyLightColour)` é clara de dia, escura à noite, em todo mundo:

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

Para efeitos que querem a altura do *sol* (coloração da hora dourada), teste a direção — mas mantenha as duas noções separadas: mundos sem sol ainda têm dia e noite ([O sol e a lua](../internals/sun-and-moon.md)). Quais efeitos pegam qual sinal — e por que os efeitos do mundo-espelho ignoram este de propósito — está como regra de decisão completa em [Receitas de água W6](water.md).

### L2. Sombras reais que mantêm o sombreamento de faces do jogo

`bloxdShadow()` é o alcance de sol/lua em 0–1, mas ele **também esmaece conforme a face se vira para longe da luz** — multiplique a sua cor diretamente por ele e você escurece duas vezes faces que já estavam escuras. A referência divide de volta essa componente de virada de face, mantendo só a sombra geométrica, e mistura conforme a confiança no sinal de orientação:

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

O `mix(1.0, unshadowed, smoothstep(0.0, 0.25, facing))` é a cláusula de honestidade: onde a face mal encara a luz (ou a luz está no horizonte), a divisão é ruído, então o fragmento conta como iluminado. `packShadeColour` é deliberadamente azulado e pré-dividido pelo tom do sol para que a *cor* da sombra permaneça constante conforme o sol esquenta.

**Sem `bloxdShadow()`** (builds antigas, ou um único caminho de código para tudo): o fallback por voxel de céu — decodifique o `skyLight` liftado de volta ao nível 0–15 dele e sombreie sob qualquer coisa em cima:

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

Tratamento completo da curva de lift e da variante com corte por limiar: [R9.12](realism.md) e [Sombras](../guides/shadows.md).

### L3. Tochas quentes, balizas frias, levadas mais longe

`blockLight` chega como RGB (a luz colorida do motor — tochas quentes, balizas ciano). O tratamento da referência, além do tom de R9.1: detectar luz **quente** (vermelho sobre azul) e **fria** (azul sobre ambos), tingir a luz quente rumo à cor de tocha por um fator `warmth`, *embranquecer e clarear* a luz fria para que balizas ciano não pareçam fracas, e esticar o **alcance** de toda luz — `1 − (1 − strength)^reach` re-ilumina a queda de médio alcance sem empurrar além de 1 na fonte:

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

Luz branca (canais iguais) passa intacta; os detectores de diferença entre canais são o que impede cores *saturadas* de receberem tom duas vezes. `warmth` menor para a luz na mão, porque uma tocha na mão iluminando quem a segura em vermelho quente lê-se como queimadura de sol.

### L4. Toda a luz num único struct

O motor compõe luz com `max` (nunca soma — veja [Como funciona a iluminação](../internals/lighting-internals.md)), então um pacote que quer que a luz de bloco *preencha* o que a luz do céu deixa escuro precisa construir a própria composição. A da referência: luz do céu tingida pelas sombras; à noite, tom e ganho da lua; em cavernas, ambiente tingido e liftado; e o escuro que *nem* a luz do céu *nem* a de bloco preenchem é o que a luz final subtrai de volta:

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

(Stubs ocupam o lugar das peças de L2/L3 para que o bloco compile sozinho; no pacote montado, as funções reais as preenchem.) O movimento-chave está nas duas últimas linhas: em vez de `max(sky, block)` (a regra do motor — uma luz vence), escuro = o que sobra depois *das duas*, então uma tocha numa caverna clareia o que o céu deixou passar sem nunca estourar além do que o ambiente já deu.

### L5. Sombreamento de faces reconstruído

O sombreamento de faces do motor — `ambient + directional × diffuse + emissive`, saturado — é preenchimento ambiente plano mais Lambert. A referência o remodela: menos preenchimento, mais contraste e (ao ar livre, de dia) um tom quente nas faces onde a luz bate e um tom frio nas faces onde não bate:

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

`packFaceContrast` > 1 escurece a ponta *não iluminada* (a forma `1 − x` garante que ele só escurece, nunca clareia); faces brilhantes (`emissive` — tochas, modelos full-bright) ficam de fora do tom de exterior para não brilharem *mais* ao meio-dia. `litColour` então mistura as cores de overlay e encantamento ao redor dessa base (veja [Estruturas de entrada e saída](../api/structures.md)); a ordem exata da referência é overlay → shade → enchant.

### L6. A gradação: lift, vibrância, saturação de brilhos, tom escuro, soft clip

Uma transformação de cor para o pacote inteiro, aplicada depois da iluminação e antes da névoa. Cinco movimentos em ordem, cada um com um motivo:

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

Por que cada movimento existe: o **lift de meios-tons** (`4k·x²(1−x)²`, zero nas duas pontas) levanta o terreno da lama sem tocar no branco do céu nem no preto da caverna; a **vibrância** mede o quão *apagada* é a cor pela dispersão entre canais, então pedra cinza satura e flores já saturadas não; a **saturação de brilhos ao redor do pico** é a regra anti-clipping — afastar canais *ao redor do canal máximo* não pode criar um canal acima dele, então areia e neve aprofundam sem um estouro branco; o **tom escuro** tinge só a ponta escura (sombras noturnas puxam levemente para o azul); o **soft clip** (da [Caixa de ferramentas matemática](math.md)) substitui o clamp duro para que realces subam ao branco em vez de cortar em cor chapada.

### L7. Respingo de luz de bloco de dia

À luz plena do dia, a luz de bloco não tem espaço para *clarear* nada — a contribuição dela é uma cor, não uma luz. A referência tira proveito disso: perto de uma tocha ao meio-dia, as cores dobram um pouco rumo à cor da tocha, mais forte na fonte e caindo com a própria luz de bloco do jogo:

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

Proteja com `skyLight × day` — uma tocha numa caverna à meia-noite deve *iluminar*, não *tingir* (trabalho de L4). E note o que isto não é: não é bloom; não há vizinhança da tela para amostrar. Lê-se como *calor colorido ao redor da chama*.

### L8. A ordem em que o código roda (e para onde vai a névoa)

O pipeline montado, um hook, em ordem — com os casos especiais de água/gelo ramificando *dentro* dele em vez de substituí-lo:

```text
bloxdTerrainLight / bloxdModelLight
  ├─ lighting(light)              L4: day, sunlit, block, world
  ├─ [gelo? iceColour(...)        Receitas de gelo: a própria curva de faces,
  │    else solidColour(...)]     depois a mesma gradação abaixo
  │     ├─ faceShade(light, day)  L5
  │     ├─ litColour(...)         albedo × shade × world, overlay/enchant
  │     └─ grade(colour, day)     L6
  └─ spillAndFog(colour, light)   respingo de L7, depois bloxdApplyFog — por último
```

Duas regras que merecem repetição: a **gradação precede a névoa** (a cor da névoa é do jogo, não sua para graduar) e **`bloxdApplyFog` é sempre a última chamada** num hook de light que substitui a cor do motor — o valor de retorno dele é o que vai para a tela. A referência também sai cedo onde `fogAlpha ≥ 0.98` (a névoa venceu; nada do que você calcular está visível) — um ganho grátis no horizonte.

### L9. Notas de desempenho para o pipeline

- `lighting()` é calculado **uma vez por fragmento** e compartilhado por todos os consumidores — o struct `PackLighting` é o memo. Gelo, água e terreno chamam a mesma função; nenhum re-deriva dia/noite.
- A gradação é ~2 produtos escalares de luma, alguns `pow` e um `softClip` — barata o bastante para todo fragmento, mas é *todo* fragmento: mantenha os expoentes de `pow` como constantes para os drivers poderem dobrá-los.
- Sombras (`bloxdShadow()`) custam uma leitura de textura; a referência a lê uma vez por fragmento dentro de `lighting()`, nunca por efeito.
- Saturação noturna, vibrância e lift de meios-tons são aritmética pura — a gradação de aparência cara é a parte mais barata do pipeline.

## Relacionado

- [Sombras](../guides/shadows.md) — a API de sombras reais e o fallback por voxel de céu, de ponta a ponta
- [Receitas realistas](realism.md) — R9.1 (quente×frio), R9.12 (sombras por limiar), R9.10 (névoa), R9.11 (básicos de gradação)
- [Receitas de gelo](ice.md) — um material que pluga a própria iluminação de faces neste pipeline
- [Receitas de água](water.md) — o ramo de líquidos do mesmo pipeline
- [Como funciona a iluminação](../internals/lighting-internals.md) — o que a composição do próprio motor faz (e por que um pacote a reconstrói)
