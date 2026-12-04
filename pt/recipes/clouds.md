# Receitas de nuvens

> API alvo: 5 · Estado: Analyzed (escrito contra o cabeçalho v5; cada bloco de código passa em um validador WGSL nas 8 variantes e foi renderizado num ambiente WebGPU offline — ainda não verificado no dispositivo)

O motor não desenha nuvens. Ele dá a você uma **textura de nuvens de 512×512** que o seu pacote gera uma única vez, três funções para lê-la de volta e `bloxdSetCloudCover` para ocultar o sol, a lua e as estrelas nativos atrás do que você pintar. Nuvens com aparência realista são então trabalho inteiramente do seu hook Sky — esta página é o manual, da primeira nuvem legível a um céu completo que deriva, com sombreado e sombras projetadas no chão.

## Como as peças se encaixam

| Peça | O que faz | Regras |
|---|---|---|
| hook `bloxdCloudTexture` | gera a textura, um `f32` por texel, `> 0` = "nuvem" | roda uma vez por texel fora de qualquer desenho: ruído sim; acessores, derivadas, `discard`, funções de frame (`bloxdSeconds`, …) e `bloxdWorldPosition` não |
| `bloxdCloudTexel(texel)` | lê o valor gerado (com wrap a cada 512) | precisa do hook de geração; chamável onde quer que o pacote rode |
| `bloxdCloudSignedDistance(texel)` | distância de Chebyshev com sinal, em texels, até o texel mais próximo do tipo oposto: −1…−16 dentro de nuvem, +1…+16 fora, ±1 ao cruzar uma borda | uma leitura; "0 significa que o motor não conseguiu calcular" |
| `bloxdCloudSignedDistanceAhead(texel, direction)` | a mesma, contando apenas os texels à frente — uma marcha nessa direção pode saltar os seus próximos `abs(r) − 1` passos | para marchas através da textura |
| `bloxdSetCloudCover(cover)` | por pixel de céu: quanto dele está "coberto" (0 limpo, 1 coberto); as estrelas, o sol e a lua só aparecem pela fração que ficar livre | só o hook Sky; a última chamada prevalece |

O padrão que dá coerência a tudo: **um campo, três lugares.**

1. **A geração** aplica um limiar ao campo e o grava na textura — a distância com sinal dele é o que o motor pré-computa para você.
2. **O hook Sky** pinta as nuvens, lendo a textura (e, para bordas suaves, reavaliando o mesmo ruído continuamente — ele é determinístico).
3. **Os hooks de light** leem a mesma textura com a mesma correspondência mundo→texel, então as sombras do terreno ficam exatamente sob as nuvens.

Como a geração acontece uma única vez (quando o pacote carrega ou o código dele muda), todo movimento — vento, metamorfose — vem de *onde você lê*, nunca de gerar de novo.

> As receitas de sol/lua/estrelas e o mecanismo de cobertura são explicadas em [Receitas de céu, sol e lua](sky.md); esta página usa `bloxdSetCloudCover` para fazer os corpos nativos se ocultarem atrás das nuvens.

## C1. Nuvens básicas

O mínimo que ainda parece "nuvens": uma chamada de ruído periódico gerada na textura, pintada numa camada plana acima da câmera, opaca o bastante para ocultar o sol nativo atrás dela.

```wgsl
// --- the bake: thresholded periodic noise ------------------------------
// Gradient noise 2D periodic tiles exactly every period; with p scaled so
// one period spans 512 texels, the texture is seamless.
fn bloxdCloudTexture(texel: vec2i) -> f32 {
    let p = vec2f(texel) * (16.0 / 512.0);          // 16 noise cells across the texture
    let n = bloxdGradientNoise2dPeriodic(p, vec2f(16.0), vec2i(0, 0));
    return select(-1.0, 1.0, n.x > 0.60);
}

// --- the sky: paint the pattern on a flat layer ------------------------
const packCloudHeight = 192.0;   // world Y of the layer
const packCloudScale = 8.0;      // blocks per texel (pattern repeats every 4096 blocks)

fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    var out = bloxdDefaultSkyLight(sky);
    // Only where the layer is above the camera and in front of us.
    if (sky.direction.y > 0.02) {
        let cam = bloxdWorldPosition(bloxdEyePosition());
        let t = (packCloudHeight - cam.y) / sky.direction.y;
        let hit = cam.xz + sky.direction.xz * t;
        let texel = vec2i(hit / packCloudScale);
        if (bloxdCloudTexel(texel) > 0.0) {
            // Opaque enough to hide the native sun, moon and stars behind it.
            bloxdSetCloudCover(0.95);
            out.colour = vec3f(0.97, 0.97, 0.99);
        }
    }
    return out;
}
```

Duas coisas fazem esta cena ficar certa, e são as mesmas duas que toda camada de nuvens precisa:

- **Um plano, não uma cúpula.** Intersectar o raio de visão com uma camada plana à altura `packCloudHeight` dá perspectiva de graça: as nuvens se comprimem rumo ao horizonte, e mover a câmera as move com paralaxe correta.
- **Uma correspondência ancorada no mundo.** `hit` está em blocos de mundo, então o padrão de nuvens fica fixo ao mundo (`bloxdWorldPosition(bloxdEyePosition())` é a posição de mundo da câmera; funções de frame podem ser usadas no hook Sky — a regra de "sem funções de frame" é da geração).

## C2. Cúmulos realistas

O upgrade: ruído em múltiplas escalas para tufos orgânicos, o campo reavaliado continuamente para bordas suaves (sem degraus de texel), a distância com sinal da textura gerada para o sombreado interior e uma amostra do lado do sol para que as bordas das nuvens fiquem voltadas para a luz. Esta é a receita para copiar.

```wgsl
const packCloudHeight = 192.0;   // world Y of the layer
const packCloudScale = 6.0;      // blocks per texel: the pattern spans 512 * 6 = 3072 blocks
const packCloudThreshold = 0.60;

// The cloud field: > packCloudThreshold is cloud. Three octaves of tiling
// periodic noise. Scaling p by 2 halves the feature size; every period
// divides its octave's range across the texture, so all three tile exactly.
fn pack_cloudField(p: vec2f) -> f32 {
    // p maps the texture to [0, 16); one p unit = 16 texels = 96 blocks.
    let region = bloxdGradientNoise2dPeriodic(p * 0.5, vec2f(8.0), vec2i(0, 0));     // patches: ~45 texels
    let puff = bloxdGradientNoise2dPeriodic(p, vec2f(16.0), vec2i(40, 40));          // puffs: ~22 texels
    let detail = bloxdGradientNoise2dPeriodic(p * 2.0, vec2f(32.0), vec2i(120, 120)); // grain: ~11 texels
    let patchMask = smoothstep(0.40, 0.62, region.x);
    return puff.x * mix(0.84, 1.10, patchMask) + 0.15 * (detail.x - 0.5);
}

// World XZ -> continuous noise coordinates (one p unit = 512 * scale / 16 blocks).
fn pack_cloudCoords(worldXZ: vec2f) -> vec2f {
    return worldXZ / vec2f(packCloudScale * 16.0);
}

// --- the bake: the same field, thresholded into the texture ------------
fn bloxdCloudTexture(texel: vec2i) -> f32 {
    let p = vec2f(texel) / vec2f(f32(bloxdCloudTextureSize)) * vec2f(16.0);
    return select(-1.0, 1.0, pack_cloudField(p) > packCloudThreshold);
}

// --- the sky: soft cumulus with sun-side lighting ----------------------
fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    var out = bloxdDefaultSkyLight(sky);
    let sunLen = length(bloxdSunDirection());
    let horizonFade = smoothstep(0.02, 0.14, sky.direction.y);
    if (horizonFade <= 0.0) { return out; }

    let cam = bloxdWorldPosition(bloxdEyePosition());
    let t = (packCloudHeight - cam.y) / sky.direction.y;
    let hit = cam.xz + sky.direction.xz * t;

    // 1. Smooth coverage from the continuous field (no texel stair-steps).
    let v = pack_cloudField(pack_cloudCoords(hit));
    let coverage = smoothstep(packCloudThreshold, packCloudThreshold + 0.07, v);

    // 2. Interior shading from the baked texture's signed distance.
    let texel = vec2i(hit / packCloudScale);
    let d = bloxdCloudSignedDistance(texel);          // -16..-1 inside, +1..+16 outside
    let depth = clamp(-d, 0.0, 16.0);                 // 1 at the edge, 16+ deep inside

    // 3. Sun-side lighting: is the texel toward the sun clear?
    var sunFacing = 0.5;
    if (sunLen > 0.0) {
        let sunDir = bloxdSunDirection() / sunLen;
        let sunAz = normalize(vec2f(sunDir.x, sunDir.z) + vec2f(1e-5, 0.0));
        let dLit = bloxdCloudSignedDistance(texel + vec2i(sunAz * vec2f(6.0 / packCloudScale)));
        sunFacing = select(1.0, 0.0, dLit < 0.0);
    }

    // 4. Colour: bright sunlit edges, blue-grey bases, warm when the sun is low.
    let sunY = select(0.0, bloxdSunDirection().y / sunLen, sunLen > 0.0);
    let lowness = 1.0 - clamp(sunY * 3.0, 0.0, 1.0);
    let lit = mix(0.72, 1.02, sunFacing);
    let core = mix(1.0, 0.80, smoothstep(3.0, 14.0, depth));
    var cloudColour = vec3f(0.99, 0.99, 1.00) * (lit * core);
    cloudColour = mix(cloudColour, cloudColour * vec3f(1.05, 0.75, 0.55), lowness * 0.6);

    // 5. Compose, and let the native sun, moon and stars show only through gaps.
    let alpha = coverage * horizonFade;
    out.colour = mix(out.colour, cloudColour, alpha);
    bloxdSetCloudCover(alpha);
    return out;
}
```

Por que funciona, peça a peça:

- **Ladrilho sem emenda.** A textura precisa se repetir a cada 512 texels, senão aparece uma emenda a cada `512 × scale` blocos. Duas regras: com a textura mapeada a `p ∈ [0, 16)`, cada período de `bloxdGradientNoise2dPeriodic` precisa dividir o alcance da sua oitava (8 divide 8, 16 divide 16, 32 divide 32 — quando a oitava lê `p * 2`, o alcance dela é 32); e `bloxdValueNoise2d`/`Lattice` só ladrilham na escala de meio texel (detalhes de 1–2 texels), então qualquer coisa mais grossa precisa usar o ruído de gradiente periódico.
- **O tamanho dos detalhes é a escala de p, não o período.** Uma unidade de p vale `512 × scale / 16` blocos; um detalhe do ruído de gradiente ocupa ~0.7 unidades de p. O período só define quantas repetições cabem na textura. Para afinar uma oitava, multiplique `p` (e o período) por 2 — não apenas aumente o período.
- **As sementes não podem ter relação entre si.** Para períodos até 64, sementes afastadas pelo menos o dobro do período maior (mod 256) dão ruído sem relação; sementes mais próximas podem dar cópias deslocadas. `(0,0)`, `(40,40)`, `(120,120)` acima são mutuamente seguras.
- **O limiar regula a cobertura.** O ruído de gradiente é centrado em 0.5 e fica na maior parte dentro de 0.2–0.8, então limiares entre 0.55 e 0.66 varrem a cobertura de ~40% até tufos esparsos. `packCloudThreshold + 0.07` é a suavização da borda.
- **A cobertura segue o alpha.** Passar o alpha da pintura a `bloxdSetCloudCover` faz o sol nativo esmaecer atrás da nuvem fina e sumir atrás da grossa — de longe a maior conquista de realismo em todo o céu.

## C3. Estrias finas de cirros

Ruído anisotrópico — comprimido num eixo, esticado no outro — mais uma camada mais alta e um alpha menor. Troque o campo e pinte; todo o resto é C2.

```wgsl
const packCirrusHeight = 320.0;
const packCirrusScale = 5.0;      // blocks per texel: the pattern spans 2560 blocks

// Streaks: p.x squeezed, p.y stretched. The period (8, 64) divides the
// texture's span at those scales, so it tiles.
fn pack_cirrusField(p: vec2f) -> f32 {
    let q = vec2f(p.x * 0.5, p.y * 4.0);
    let streak = bloxdGradientNoise2dPeriodic(q, vec2f(8.0, 64.0), vec2i(0, 0));
    let breakUp = bloxdGradientNoise2dPeriodic(q, vec2f(8.0, 64.0), vec2i(60, 60));
    return streak.x * 0.8 + breakUp.y * 0.2;
}

fn pack_cirrusCoords(worldXZ: vec2f) -> vec2f {
    return worldXZ / vec2f(packCirrusScale * 16.0);
}

fn bloxdCloudTexture(texel: vec2i) -> f32 {
    let p = vec2f(texel) / vec2f(f32(bloxdCloudTextureSize)) * vec2f(16.0);
    return select(-1.0, 1.0, pack_cirrusField(p) > 0.60);
}

fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    var out = bloxdDefaultSkyLight(sky);
    let horizonFade = smoothstep(0.02, 0.18, sky.direction.y);
    if (horizonFade <= 0.0) { return out; }

    let cam = bloxdWorldPosition(bloxdEyePosition());
    let t = (packCirrusHeight - cam.y) / sky.direction.y;
    let hit = cam.xz + sky.direction.xz * t;

    // Thin, feathered coverage: never fully opaque.
    let v = pack_cirrusField(pack_cirrusCoords(hit));
    let coverage = smoothstep(0.60, 0.78, v) * 0.55;

    // Faint brightness at the thin fringes (signed distance), no heavy shading.
    let texel = vec2i(hit / packCirrusScale);
    let d = bloxdCloudSignedDistance(texel);
    let thin = 1.0 - smoothstep(1.0, 8.0, -d);      // brighter at the fringes

    let colour = mix(vec3f(0.96, 0.97, 1.00), vec3f(1.0), thin * 0.4);
    let alpha = coverage * horizonFade;
    out.colour = mix(out.colour, colour, alpha);
    // Cirrus is thin: keep only a little cover (the sun still glows through).
    bloxdSetCloudCover(alpha * 0.5);
    return out;
}
```

## C4. Sombreado: iluminação do lado do sol, bordas prateadas, bases cinza-azuladas

O sombreado de C2 levado mais longe, como um hook Sky completo pronto para usar (mesmo campo e mesma geração de C2 — troque só o hook para ver a diferença). Os três ingredientes correspondem um a um a `bloxdCloudSignedDistance`:

- **profundidade** (`-d`, 1 na borda, 16+ no interior) — as bases ficam cinza-azuladas conforme a espessura cresce;
- **a amostra do lado do sol** (`d` em `texel + step` na direção do azimute do sol) — ficam iluminadas as bordas cujo lado do sol está limpo;
- **borda prateada** — profundidade perto de zero *numa* borda voltada para o sol: o brilho do contorno.

```wgsl
const packCloudHeight = 192.0;
const packCloudScale = 6.0;

fn pack_cloudField(p: vec2f) -> f32 {
    let region = bloxdGradientNoise2dPeriodic(p * 0.5, vec2f(8.0), vec2i(0, 0));
    let puff = bloxdGradientNoise2dPeriodic(p, vec2f(16.0), vec2i(40, 40));
    let detail = bloxdGradientNoise2dPeriodic(p * 2.0, vec2f(32.0), vec2i(120, 120));
    let patchMask = smoothstep(0.40, 0.62, region.x);
    return puff.x * mix(0.84, 1.10, patchMask) + 0.15 * (detail.x - 0.5);
}

const packCloudThreshold = 0.60;

fn pack_cloudCoords(worldXZ: vec2f) -> vec2f {
    return worldXZ / vec2f(packCloudScale * 16.0);
}

fn bloxdCloudTexture(texel: vec2i) -> f32 {
    let p = vec2f(texel) / vec2f(f32(bloxdCloudTextureSize)) * vec2f(16.0);
    return select(-1.0, 1.0, pack_cloudField(p) > packCloudThreshold);
}

fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    var out = bloxdDefaultSkyLight(sky);
    let sunLen = length(bloxdSunDirection());
    let horizonFade = smoothstep(0.02, 0.14, sky.direction.y);
    if (horizonFade <= 0.0) { return out; }

    let cam = bloxdWorldPosition(bloxdEyePosition());
    let t = (packCloudHeight - cam.y) / sky.direction.y;
    let hit = cam.xz + sky.direction.xz * t;
    let texel = vec2i(hit / packCloudScale);

    let v = pack_cloudField(pack_cloudCoords(hit));
    let coverage = smoothstep(packCloudThreshold, packCloudThreshold + 0.07, v);

    // Shading inputs.
    let d = bloxdCloudSignedDistance(texel);              // -16..-1 inside
    let depth = clamp(-d, 0.0, 16.0);                     // 1 at the edge
    var sunAz = vec2f(1.0, 0.0);
    var sunUp = 1.0;
    if (sunLen > 0.0) {
        let sunDir = bloxdSunDirection() / sunLen;
        sunAz = normalize(vec2f(sunDir.x, sunDir.z) + vec2f(1e-5, 0.0));
        sunUp = sunDir.y;
    }

    // 1. Sun-side lighting: the texel toward the sun.
    let step = vec2i(sunAz * vec2f(6.0 / packCloudScale));
    let dLit = bloxdCloudSignedDistance(texel + step);
    let sunFacing = select(1.0, 0.0, dLit < 0.0);
    // 2. Silver lining: just inside the sun-facing edge.
    let silver = sunFacing * (1.0 - smoothstep(0.0, 4.0, depth));
    // 3. Blue-grey bases: darker the deeper and the higher the sun (thicker look).
    let base = mix(1.0, 0.72, smoothstep(2.0, 16.0, depth) * clamp(sunUp * 2.0, 0.0, 1.0));
    // 4. Distance haze: clouds melt into the horizon band.
    let haze = horizonFade;

    var shade = mix(base, 1.04, sunFacing * 0.5);
    var cloudColour = vec3f(0.99, 0.99, 1.00) * shade;
    cloudColour += vec3f(1.00, 0.97, 0.88) * silver * 0.35;          // warm rim light
    cloudColour = mix(cloudColour, out.colour, (1.0 - haze) * 0.6);  // haze toward the horizon

    let alpha = coverage * haze;
    out.colour = mix(out.colour, cloudColour, alpha);
    bloxdSetCloudCover(alpha);
    return out;
}
```

> O passo `6.0 / packCloudScale` é "olhar ~6 blocos na direção do sol" — um texel na escala padrão. Um passo maior ilumina placas mais grossas; duas amostras em ±step dão um sombreado mais suave, de dois tons.

## C5. Nuvens em movimento e suas sombras

A textura é gerada uma única vez, então o movimento é *onde você a lê*. Duas regras mantêm o céu e o chão sincronizados:

- **Uma única função de correspondência compartilhada.** `pack_cloudTexelAt(worldXZ)` aplica o deslocamento do vento; o hook Sky e todos os hooks de light a chamam, então uma sombra sempre fica sob a nuvem que a projeta.
- **Desloque contra o vento.** Ler em `worldXZ - wind × t` faz o padrão viajar *com* o vento.

```wgsl
const packCloudHeight = 192.0;
const packCloudScale = 6.0;
const packCloudThreshold = 0.60;

fn pack_cloudField(p: vec2f) -> f32 {
    let region = bloxdGradientNoise2dPeriodic(p * 0.5, vec2f(8.0), vec2i(0, 0));
    let puff = bloxdGradientNoise2dPeriodic(p, vec2f(16.0), vec2i(40, 40));
    let detail = bloxdGradientNoise2dPeriodic(p * 2.0, vec2f(32.0), vec2i(120, 120));
    let patchMask = smoothstep(0.40, 0.62, region.x);
    return puff.x * mix(0.84, 1.10, patchMask) + 0.15 * (detail.x - 0.5);
}

fn pack_cloudCoords(worldXZ: vec2f) -> vec2f {
    return worldXZ / vec2f(packCloudScale * 16.0);
}

// Wind: 4 blocks/s along +x, 1 block/s along +z. The one shared mapping
// every hook reads through.
fn pack_cloudTexelAt(worldXZ: vec2f) -> vec2i {
    let wind = vec2f(4.0, 1.0) * bloxdSeconds();
    return vec2i((worldXZ - wind) / vec2f(packCloudScale));
}

fn bloxdCloudTexture(texel: vec2i) -> f32 {
    let p = vec2f(texel) / vec2f(f32(bloxdCloudTextureSize)) * vec2f(16.0);
    return select(-1.0, 1.0, pack_cloudField(p) > packCloudThreshold);
}

// --- the sky: the pattern now drifts with the wind ---------------------
fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    var out = bloxdDefaultSkyLight(sky);
    let horizonFade = smoothstep(0.02, 0.14, sky.direction.y);
    if (horizonFade <= 0.0) { return out; }

    let cam = bloxdWorldPosition(bloxdEyePosition());
    let t = (packCloudHeight - cam.y) / sky.direction.y;
    let hit = cam.xz + sky.direction.xz * t;

    // The continuous field also evaluates at the drifted position.
    let v = pack_cloudField(pack_cloudCoords(hit - vec2f(4.0, 1.0) * bloxdSeconds()));
    let coverage = smoothstep(packCloudThreshold, packCloudThreshold + 0.07, v);

    let texel = pack_cloudTexelAt(hit);
    let d = bloxdCloudSignedDistance(texel);
    let depth = clamp(-d, 0.0, 16.0);
    let core = mix(1.0, 0.84, smoothstep(3.0, 14.0, depth));

    let alpha = coverage * horizonFade;
    out.colour = mix(out.colour, vec3f(0.99, 0.99, 1.0) * core, alpha);
    bloxdSetCloudCover(alpha);
    return out;
}

// --- the terrain: shadows that match the clouds above ------------------
// How lit a world point is: 1 in sunlight, less under cloud.
fn pack_sunlight(worldPos: vec3f) -> f32 {
    let sunLen = length(bloxdSunDirection());
    if (sunLen <= 0.0) { return 1.0; }
    let sunDir = bloxdSunDirection() / sunLen;
    if (sunDir.y <= 0.05) { return 1.0; }               // sun too low for cloud shadows
    // Where the sun's ray through this point crosses the cloud layer.
    let t = (packCloudHeight - worldPos.y) / sunDir.y;
    if (t < 0.0) { return 1.0; }                        // layer below: no shadow
    let hit = worldPos.xz + sunDir.xz * t;
    let d = bloxdCloudSignedDistance(pack_cloudTexelAt(hit));
    // Soft shadow edge; keep a sky-scatter floor so it never goes black.
    return mix(0.55, 1.0, smoothstep(-2.0, 2.0, d));
}

fn bloxdTerrainLight(surface: BloxdSurface, light: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(surface, light);
    if (bloxdLit()) {
        out.colour *= pack_sunlight(bloxdWorldPosition(light.position));
    }
    return out;
}
```

A matemática da sombra é uma interseção de plano: a partir do ponto de mundo, caminhe *na direção do sol* até alcançar a altura da camada; o texel dali decide sol ou sombra. Como os dois hooks compartilham `pack_cloudTexelAt`, a sombra desliza pelo chão exatamente no ritmo da nuvem dela — mesmo vento, mesmos segundos.

## C6. O céu completo

Tudo combinado — campo em múltiplas escalas, deriva, sombreado do lado do sol, bordas prateadas, sombras no chão para o terreno *e* os modelos, e um céu que continua bem quando você voa acima da camada. Publique isto, depois ajuste.

```wgsl
const packCloudHeight = 192.0;
const packCloudScale = 6.0;
const packCloudThreshold = 0.60;

fn pack_cloudField(p: vec2f) -> f32 {
    let region = bloxdGradientNoise2dPeriodic(p * 0.5, vec2f(8.0), vec2i(0, 0));
    let puff = bloxdGradientNoise2dPeriodic(p, vec2f(16.0), vec2i(40, 40));
    let detail = bloxdGradientNoise2dPeriodic(p * 2.0, vec2f(32.0), vec2i(120, 120));
    let patchMask = smoothstep(0.40, 0.62, region.x);
    return puff.x * mix(0.84, 1.10, patchMask) + 0.15 * (detail.x - 0.5);
}

fn pack_cloudCoords(worldXZ: vec2f) -> vec2f {
    return worldXZ / vec2f(packCloudScale * 16.0);
}

// Wind and the one shared texel mapping every hook agrees on.
fn pack_cloudTexelAt(worldXZ: vec2f) -> vec2i {
    let wind = vec2f(4.0, 1.0) * bloxdSeconds();
    return vec2i((worldXZ - wind) / vec2f(packCloudScale));
}

fn bloxdCloudTexture(texel: vec2i) -> f32 {
    let p = vec2f(texel) / vec2f(f32(bloxdCloudTextureSize)) * vec2f(16.0);
    return select(-1.0, 1.0, pack_cloudField(p) > packCloudThreshold);
}

// --- the sky --------------------------------------------------------------
fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    var out = bloxdDefaultSkyLight(sky);
    let sunLen = length(bloxdSunDirection());
    let cam = bloxdWorldPosition(bloxdEyePosition());

    // Works both below and above the layer: the fade uses the ray's rise
    // toward the layer from wherever the camera is.
    let toLayer = packCloudHeight - cam.y;
    let rising = sky.direction.y * select(f32(1.0), f32(-1.0), toLayer < 0.0);
    let horizonFade = smoothstep(0.02, 0.14, rising);
    if (horizonFade <= 0.0) { return out; }

    let t = toLayer / sky.direction.y;
    let hit = cam.xz + sky.direction.xz * t;
    let texel = pack_cloudTexelAt(hit);

    // Coverage: the continuous field, at the drifted position.
    let v = pack_cloudField(pack_cloudCoords(hit - vec2f(4.0, 1.0) * bloxdSeconds()));
    let coverage = smoothstep(packCloudThreshold, packCloudThreshold + 0.07, v);

    // Shading: depth, sun side, silver lining.
    let d = bloxdCloudSignedDistance(texel);
    let depth = clamp(-d, 0.0, 16.0);
    var sunAz = vec2f(1.0, 0.0);
    var sunUp = 0.5;
    if (sunLen > 0.0) {
        let sunDir = bloxdSunDirection() / sunLen;
        sunAz = normalize(vec2f(sunDir.x, sunDir.z) + vec2f(1e-5, 0.0));
        sunUp = sunDir.y;
    }
    let dLit = bloxdCloudSignedDistance(texel + vec2i(sunAz * vec2f(6.0 / packCloudScale)));
    let sunFacing = select(1.0, 0.0, dLit < 0.0);
    let silver = sunFacing * (1.0 - smoothstep(0.0, 4.0, depth));

    let lowness = 1.0 - clamp(sunUp * 3.0, 0.0, 1.0);
    let lit = mix(0.74, 1.03, sunFacing * 0.5 + 0.5 * clamp(1.0 - depth / 6.0, 0.0, 1.0));
    let core = mix(1.0, 0.78, smoothstep(3.0, 14.0, depth));
    var cloudColour = vec3f(0.99, 0.99, 1.00) * (lit * core);
    cloudColour += vec3f(1.00, 0.97, 0.88) * silver * 0.30;
    cloudColour = mix(cloudColour, cloudColour * vec3f(1.05, 0.75, 0.55), lowness * 0.6);

    let alpha = coverage * horizonFade;
    out.colour = mix(out.colour, cloudColour, alpha);
    bloxdSetCloudCover(alpha);
    return out;
}

// --- the ground: shadows that follow the same clouds -----------------------
fn pack_sunlight(worldPos: vec3f) -> f32 {
    let sunLen = length(bloxdSunDirection());
    if (sunLen <= 0.0) { return 1.0; }
    let sunDir = bloxdSunDirection() / sunLen;
    if (sunDir.y <= 0.05) { return 1.0; }
    let t = (packCloudHeight - worldPos.y) / sunDir.y;
    if (t < 0.0) { return 1.0; }
    let hit = worldPos.xz + sunDir.xz * t;
    let d = bloxdCloudSignedDistance(pack_cloudTexelAt(hit));
    return mix(0.58, 1.0, smoothstep(-2.0, 2.0, d));
}

fn bloxdTerrainLight(surface: BloxdSurface, light: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(surface, light);
    if (bloxdLit()) {
        out.colour *= pack_sunlight(bloxdWorldPosition(light.position));
    }
    return out;
}

fn bloxdModelLight(surface: BloxdSurface, light: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(surface, light);
    if (bloxdLit()) {
        out.colour *= pack_sunlight(bloxdWorldPosition(light.position));
    }
    return out;
}
```

## C7. Nuvens construídas de blocos (marchando a textura)

C1–C6 pintam nuvens em planos com campos contínuos. A outra escola, do pacote de referência "Ultra": tratar a textura de nuvens **como a geometria** — nuvens visivelmente feitas de texels quadrados, com **bases e laterais** distintas, uma **camada espessa** que a visão atravessa em vez de um plano que toca, e uma correspondência **abobadada** para que as nuvens não estiquem em faixas infinitamente finas no horizonte. As nuvens do próprio motor têm essa aparência; um pacote consegue igualá-las.

Três técnicas fazem isto funcionar:

1. **Uma geração calibrada por cobertura.** Aplicar um limiar a um valor cru de ruído não diz quanto céu sobrevive. A referência remapeia afinemente o campo de duas oitavas dela — `saturate(0.90913·(coarse + 0.5·fine) − 0.18585)` — de modo que limiarizar em `CLOUD_THRESHOLD` deixe cerca de um terço do céu coberto, por construção e não no olho. (Detalhes de simplex são pequenos, então o campo é avaliado 2.68× maior que a grade de texels — tamanho de detalhe em texels, não em blocos, é o que um limiar vê.)
2. **Uma marcha de raios por texels, acelerada por `bloxdCloudSignedDistanceAhead`.** A visão entra na camada em `bottom` e sai em `top` (uma *profundidade* de camada, não um plano). Percorrer esse segmento texel a texel é uma DDA 2D: entre no próximo texel cruzando x ou z, a aresta que vier primeiro. A distância com sinal à frente é o acelerador — onde ela devolve `r`, os próximos `r − 1` texels são do mesmo tipo que este, então a marcha pode saltá-los.
3. **Bases e laterais compartilham de formas diferentes.** Um texel em que a marcha *começa dentro* é uma base de nuvem (ele vê céu embaixo dele): `SKY_IN_CLOUDS`. Um texel em que se entra cruzando uma aresta mostra a lateral dele (céu ao lado): `SKY_IN_SIDES`. A fração de céu que cada um devolve pinta o fundo da camada mais claro e as paredes mais escuras — o visual construído de blocos.

```wgsl
// --- the bake: two octaves, affine-remapped so the threshold calibrates ----
const packCloudSize = vec2f(9.0, 13.0);   // texels across a cloud, x and z
const packCloudThreshold = 0.57;          // ~34% coverage, by construction

fn bloxdCloudTexture(texel: vec2i) -> f32 {
    let size = 2.6833 * packCloudSize;
    let p = (vec2f(texel) + 0.5) / size;
    let period = f32(bloxdCloudTextureSize) / size;
    let coarse = bloxdGradientNoise2dPeriodic(p, period, vec2i(187, 209)).x;
    let fine = bloxdGradientNoise2dPeriodic(
        2.5 * p, 2.5 * period, vec2i(27, 231)).y;
    let density = saturate(0.90913 * (coarse + 0.5 * fine) - 0.18585);
    return density - packCloudThreshold;
}

// --- the march: how much sky a view crossing the layer keeps ---------------
// SKY_IN_CLOUDS = sky share at a cloud's bottom, SKY_IN_SIDES at its side,
// 1.0 for open sky. `bottom`/`top` are the entry/exit points, in texels.
const packSkyInClouds = 0.5;
const packSkyInSides = 0.25;

// blockShare's walk, reading every texel's density — the fallback when the
// engine couldn't work out the distance ahead (it returns 0).
fn pack_walkShare(bottom: vec2f, top: vec2f) -> f32 {
    let delta = top - bottom;
    let forward = delta > vec2f(0.0);
    let texelStep = select(vec2f(-1.0), vec2f(1.0), forward);
    let perTexel = 1.0 / max(abs(delta), vec2f(1e-6));
    var next = select(fract(bottom), 1.0 - fract(bottom), forward) * perTexel;
    var texel = floor(bottom);
    let crossings = abs(floor(top) - texel);
    let last = i32(crossings.x + crossings.y);
    var share = packSkyInClouds;
    for (var i = 0; i <= last; i++) {
        if (bloxdCloudTexel(vec2i(texel)) > 0.0) {
            return share;
        }
        if (next.x < next.y) {
            texel.x += texelStep.x;
            next.x += perTexel.x;
        } else {
            texel.y += texelStep.y;
            next.y += perTexel.y;
        }
        share = packSkyInSides;
    }
    return 1.0;
}

fn pack_blockShare(bottom: vec2f, top: vec2f) -> f32 {
    let span = abs(floor(top) - floor(bottom));
    let delta = top - bottom;
    var texel = floor(bottom);
    let ahead = bloxdCloudSignedDistanceAhead(vec2i(texel), delta);
    if (ahead > max(span.x, span.y) + 1.0) {
        return 1.0;   // clear longer than the crossing: open sky
    }
    if (ahead == 0.0) {
        return pack_walkShare(bottom, top);
    }
    if (ahead < 0.0) {
        return packSkyInClouds;   // the march starts inside cloud
    }
    let forward = delta > vec2f(0.0);
    let texelStep = select(vec2f(-1.0), vec2f(1.0), forward);
    let perTexel = 1.0 / max(abs(delta), vec2f(1e-6));
    var next = select(fract(bottom), 1.0 - fract(bottom), forward) * perTexel;
    let last = i32(span.x + span.y);
    var readAt = i32(ahead);
    for (var i = 1; i <= last; i++) {
        // Step into the next texel across x or z, so we'd see its side.
        if (next.x < next.y) {
            texel.x += texelStep.x;
            next.x += perTexel.x;
        } else {
            texel.y += texelStep.y;
            next.y += perTexel.y;
        }
        if (i >= readAt) {
            let r = bloxdCloudSignedDistanceAhead(vec2i(texel), delta);
            if (r < 0.0) {
                return packSkyInSides;
            }
            readAt = i + i32(r);   // skip the next r - 1 texels
        }
    }
    return 1.0;
}

// --- the sky: a thick, drifting, domed layer -------------------------------
const packCloudHeight = 300.0;   // blocks above the camera
const packCloudDepth = 16.0;     // blocks from bottom to top
const packCloudTexel = 16.0;     // blocks across a cloud texel
const packDome = 0.125;          // curves into a dome. 0 = flat
const packCloudDrift = vec2f(0.0, 2.5);  // blocks a second, x and z
const packHorizonFade = 0.2;     // fade out near the horizon
const packDayCloud = vec3f(1.0, 1.0, 1.0);
const packNightCloud = vec3f(0.4, 0.3, 0.4);

fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    var out = bloxdDefaultSkyLight(sky);
    if (sky.direction.y <= 0.0) {
        return out;
    }
    // World coordinates, so the clouds stay put as the camera moves, and
    // drift. The dome term curves the flat mapping: slope/(up + DOME).
    let eye = bloxdWorldPosition(bloxdEyePosition()).xz;
    let drifted = eye - packCloudDrift * bloxdSeconds();
    let slope = sky.direction.xz / (sky.direction.y + packDome);
    let bottom = (drifted + slope * packCloudHeight) / packCloudTexel;
    let top = (drifted + slope * (packCloudHeight + packCloudDepth))
        / packCloudTexel;
    let share = pack_blockShare(bottom, top);

    // Far clouds are small on screen and would flicker: fade them out.
    let fade = smoothstep(0.0, packHorizonFade, sky.direction.y);
    let day = smoothstep(-0.1, 0.1, bloxdSunDirection().y);
    let cloud = mix(packNightCloud, packDayCloud, day);
    out.colour = mix(out.colour, cloud, (1.0 - share) * fade);
    bloxdSetCloudCover(select(0.0, fade, share < 1.0));
    return out;
}
```

**Como a DDA funciona.** `perTexel = 1/|delta|` é o *tempo* de travessia por texel em cada eixo; `next` é quando o segmento cruza a próxima aresta de texel. A aresta que vier primeiro é o texel em que você entra — e a direção em que você entrou diz se você veria a lateral dele. A checagem inicial de `ahead` faz o mesmo para o *início*: uma distância à frente maior que a travessia inteira significa que o segmento nunca sai deste trecho limpo.

**A cúpula.** Uma correspondência plana divide `direction.xz` por `direction.y`, o que explode rumo ao horizonte — a distância infinita do plano, comprimida em uns poucos pixels, então as nuvens esticam em lasquinhas e cintilam. Dividir por `direction.y + packDome`, em vez disso, limita a inclinação máxima que a correspondência usa: o céu distante mapeia como se sobre uma cúpula, as nuvens mantêm o tamanho aparente, e `packHorizonFade` suaviza o resto.

**Ajuste.** `packCloudDepth` 8–32: camadas finas leem-se como faixas de névoa, grossas como coberturas de cúmulos. `packSkyInClouds/Sides` 0.4–0.7 / 0.15–0.3: o contraste entre o fundo e as paredes — contraste forte é o visual de "construído de blocos"; ambos em 1.0 derretem de volta num plano. `packCloudTexel` define o tamanho do bloco (8–24 blocos).

**Falhas e correções.** Nuvens esticadas em anéis no horizonte: `packDome` pequeno demais ou `packHorizonFade` tarde demais. A marcha devolve céu dentro de uma nuvem: você entrou em x quando a aresta estava em z — a comparação `next.x < next.y` precisa usar o `next` *atualizado* a cada iteração. Nuvens dão um pulo quando o vento cruza um texel: a deriva está no *mapeamento* (`drifted`), nunca na geração.

**Desempenho.** A marcha roda só em pixels de céu voltados para cima, e o salto-adiante deixa-a tipicamente em 2–4 leituras de distância por pixel (a caminhada de fallback é o pior caso, uma leitura por texel cruzado — limite `packCloudDepth/packCloudTexel` para que `last` fique pequeno). A geração é uma vez, como sempre.

## Tabela de ajuste

| Controle | Efeito | Faixa que parece nuvem |
|---|---|---|
| `packCloudThreshold` | cobertura | 0.55 (carregado, ~40%) → 0.66 (tufos esparsos) |
| `packCloudScale` | tamanho do padrão no mundo | 4–10 blocos/texel; a repetição é de `512 × scale` blocos |
| `packCloudHeight` | altitude da camada | 150–250; suba junto com a altura de construção do mundo |
| períodos das oitavas | tamanhos dos detalhes | regiões ≈ 3 × tufos parece natural |
| o vetor de vento | velocidade e direção | 2–8 blocos/s; mantenha o mesmo vetor no campo e na correspondência |
| multiplicador de cover | quanta luz os corpos nativos perdem | 1.0 atrás da nuvem; ×0.5 para cirros |

## Limitações e letras miúdas

- **A geração é congelada.** `bloxdCloudTexture` roda uma vez por texel quando o pacote carrega (ou quando o código dele muda). Todo tipo de movimento ou transformação — vento, crescimento, dissolução — precisa vir de deslocar *onde você lê*. A geração não consegue ler `bloxdSeconds()` nem função de frame alguma.
- **A textura se repete a cada 512 texels.** O mundo vê um ladrilho de `512 × scale` blocos. Com os 6 blocos/texel padrão isso dá 3.072 blocos — mais longe que a maioria das distâncias de renderização; se você baixar a escala, cuidado com o horizonte.
- **O ruído de valores não ladrilha (exceto em detalhes de 1–2 texels).** `bloxdValueNoise2d` e `Lattice` se repetem a cada 256 unidades; numa textura de 512 texels só a escala de meio texel divide por igual. Emendas mais grossas precisam vir de `bloxdGradientNoise2dPeriodic`.
- **`bloxdCloudSignedDistance` é quantizada em texels** e limitada a ±16. As bordas suavizam ao longo de ~2 texels; penumbras mais largas pedem o campo contínuo, não a distância.
- **A cobertura é por pixel, não por corpo.** Ela atenua estrelas, sol e lua juntos — exatamente o que você quer atrás de uma nuvem, mas você não consegue manter estrelas visíveis por um buraco de nuvem que oculta o sol.
- **A camada é um plano.** Nuvens reais têm altura e volume; um plano único não consegue se sobrepor a si mesmo. Duas camadas em alturas diferentes (o padrão de C5 duas vezes com campos diferentes) simulam os efeitos principais — paralaxe entre elas e uma camada acima da câmera quando você voa.
- **Os hooks de light leem a textura; o céu lê as duas.** Se os hooks de light pularem o deslocamento do vento (ou aplicarem outro), as sombras se dessincronizam das nuvens — passe sempre por uma única função de correspondência compartilhada.
- **As variantes de líquido compilam os hooks de light duas vezes** (com e sem `BLOXD_ALPHA` / `BLOXD_SCENE_DEPTH`); `pack_sunlight` não toca em nenhuma, então compila em todo lugar sem guardas.

## Notas de desempenho

- A geração é de graça em tempo de execução: 262.144 texels, uma vez, fora do caminho do frame. Gaste com generosidade aí — três chamadas de ruído por texel não custam nada depois.
- O caminho do céu é a parte quente: C2/C6 custam 3 avaliações de ruído de gradiente (cada uma ~1 leitura de textura + ALU) mais 2 leituras de distância com sinal por pixel de céu. Num céu de 1080p isso está bem; se precisar de algo mais barato, descarte o campo contínuo e derive a cobertura da textura + distância com sinal (aceitando bordas quantizadas em texel).
- Os hooks de light rodam em cada fragmento iluminado: `pack_sunlight` é 1–2 leituras de textura e um punhado de ALU. A guarda `bloxdLit()` o pula onde a iluminação está desligada.
- `bloxdCloudSignedDistanceAhead` existe para baratear marchas: de um texel onde ela devolve `r`, uma marcha nessa direção pode saltar os seus próximos `abs(r) − 1` passos — os usos sugeridos pelo motor incluem marchas de sombra de nuvem na direção do sol e descobrir a que distância está a fresta limpa mais próxima ao longo do vento.

## Relacionado

- [Receitas de céu, sol e lua](sky.md) — ocultar-e-repintar, formas, estrelas, o mecanismo de cobertura
- [O sol e a lua](../internals/sun-and-moon.md) — o que o próprio motor desenha
- [O hook de textura de nuvens](../api/hooks.md) · [Leituras de nuvens e `bloxdSetCloudCover`](../api/functions.md) · [Funções de ruído](../api/functions.md)
- [Realismo: duas escolas](../guides/realism.md) · [Desempenho](../guides/performance.md)
