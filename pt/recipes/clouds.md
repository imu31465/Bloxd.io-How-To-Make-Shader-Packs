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
// --- a geração: ruído periódico com limiar ------------------------------
// O ruído de gradiente 2D periódico ladrilha exatamente a cada período;
// com p escalado para que um período cubra 512 texels, a textura fica
// sem emenda.
fn bloxdCloudTexture(texel: vec2i) -> f32 {
    let p = vec2f(texel) * (16.0 / 512.0);          // 16 células de ruído ao longo da textura
    let n = bloxdGradientNoise2dPeriodic(p, vec2f(16.0), vec2i(0, 0));
    return select(-1.0, 1.0, n.x > 0.60);
}

// --- o céu: pinte o padrão numa camada plana ------------------------
const packCloudHeight = 192.0;   // Y de mundo da camada
const packCloudScale = 8.0;      // blocos por texel (o padrão se repete a cada 4096 blocos)

fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    var out = bloxdDefaultSkyLight(sky);
    // Só onde a camada está acima da câmera e à nossa frente.
    if (sky.direction.y > 0.02) {
        let cam = bloxdWorldPosition(bloxdEyePosition());
        let t = (packCloudHeight - cam.y) / sky.direction.y;
        let hit = cam.xz + sky.direction.xz * t;
        let texel = vec2i(hit / packCloudScale);
        if (bloxdCloudTexel(texel) > 0.0) {
            // Opaca o bastante para ocultar o sol, a lua e as estrelas nativos atrás dela.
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
const packCloudHeight = 192.0;   // Y de mundo da camada
const packCloudScale = 6.0;      // blocos por texel: o padrão cobre 512 * 6 = 3072 blocos
const packCloudThreshold = 0.60;

// O campo de nuvens: > packCloudThreshold é nuvem. Três oitavas de ruído
// periódico com ladrilho. Escalar p por 2 corta o tamanho dos detalhes pela
// metade; cada período divide o alcance da sua oitava pela textura, então
// as três ladrilham exato.
fn pack_cloudField(p: vec2f) -> f32 {
    // p mapeia a textura a [0, 16); uma unidade de p = 16 texels = 96 blocos.
    let region = bloxdGradientNoise2dPeriodic(p * 0.5, vec2f(8.0), vec2i(0, 0));     // regiões: ~45 texels
    let puff = bloxdGradientNoise2dPeriodic(p, vec2f(16.0), vec2i(40, 40));          // tufos: ~22 texels
    let detail = bloxdGradientNoise2dPeriodic(p * 2.0, vec2f(32.0), vec2i(120, 120)); // grão: ~11 texels
    let patchMask = smoothstep(0.40, 0.62, region.x);
    return puff.x * mix(0.84, 1.10, patchMask) + 0.15 * (detail.x - 0.5);
}

// XZ de mundo -> coordenadas contínuas de ruído (uma unidade de p = 512 * scale / 16 blocos).
fn pack_cloudCoords(worldXZ: vec2f) -> vec2f {
    return worldXZ / vec2f(packCloudScale * 16.0);
}

// --- a geração: o mesmo campo, com limiar, para a textura ----------------
fn bloxdCloudTexture(texel: vec2i) -> f32 {
    let p = vec2f(texel) / vec2f(f32(bloxdCloudTextureSize)) * vec2f(16.0);
    return select(-1.0, 1.0, pack_cloudField(p) > packCloudThreshold);
}

// --- o céu: cúmulos suaves com iluminação do lado do sol ----------------
fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    var out = bloxdDefaultSkyLight(sky);
    let sunLen = length(bloxdSunDirection());
    let horizonFade = smoothstep(0.02, 0.14, sky.direction.y);
    if (horizonFade <= 0.0) { return out; }

    let cam = bloxdWorldPosition(bloxdEyePosition());
    let t = (packCloudHeight - cam.y) / sky.direction.y;
    let hit = cam.xz + sky.direction.xz * t;

    // 1. Cobertura suave a partir do campo contínuo (sem degraus de texel).
    let v = pack_cloudField(pack_cloudCoords(hit));
    let coverage = smoothstep(packCloudThreshold, packCloudThreshold + 0.07, v);

    // 2. Sombreado interior a partir da distância com sinal da textura gerada.
    let texel = vec2i(hit / packCloudScale);
    let d = bloxdCloudSignedDistance(texel);          // -16..-1 dentro, +1..+16 fora
    let depth = clamp(-d, 0.0, 16.0);                 // 1 na borda, 16+ no interior

    // 3. Iluminação do lado do sol: o texel na direção do sol está limpo?
    var sunFacing = 0.5;
    if (sunLen > 0.0) {
        let sunDir = bloxdSunDirection() / sunLen;
        let sunAz = normalize(vec2f(sunDir.x, sunDir.z) + vec2f(1e-5, 0.0));
        let dLit = bloxdCloudSignedDistance(texel + vec2i(sunAz * vec2f(6.0 / packCloudScale)));
        sunFacing = select(1.0, 0.0, dLit < 0.0);
    }

    // 4. Cor: bordas iluminadas brilhantes, bases cinza-azuladas, quente com o sol baixo.
    let sunY = select(0.0, bloxdSunDirection().y / sunLen, sunLen > 0.0);
    let lowness = 1.0 - clamp(sunY * 3.0, 0.0, 1.0);
    let lit = mix(0.72, 1.02, sunFacing);
    let core = mix(1.0, 0.80, smoothstep(3.0, 14.0, depth));
    var cloudColour = vec3f(0.99, 0.99, 1.00) * (lit * core);
    cloudColour = mix(cloudColour, cloudColour * vec3f(1.05, 0.75, 0.55), lowness * 0.6);

    // 5. Componha, e deixe o sol, a lua e as estrelas nativos aparecerem só pelas frestas.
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
const packCirrusScale = 5.0;      // blocos por texel: o padrão cobre 2560 blocos

// Estrias: p.x comprimido, p.y esticado. O período (8, 64) divide o
// alcance da textura nessas escalas, então ladrilha.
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

    // Cobertura fina e suavizada: nunca totalmente opaca.
    let v = pack_cirrusField(pack_cirrusCoords(hit));
    let coverage = smoothstep(0.60, 0.78, v) * 0.55;

    // Brilho tênue nas bordas finas (distância com sinal), sem sombreado denso.
    let texel = vec2i(hit / packCirrusScale);
    let d = bloxdCloudSignedDistance(texel);
    let thin = 1.0 - smoothstep(1.0, 8.0, -d);      // mais brilhante nas bordas

    let colour = mix(vec3f(0.96, 0.97, 1.00), vec3f(1.0), thin * 0.4);
    let alpha = coverage * horizonFade;
    out.colour = mix(out.colour, colour, alpha);
    // O cirro é fino: guarde só um pouco de cobertura (o sol ainda brilha através).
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

    // Entradas do sombreado.
    let d = bloxdCloudSignedDistance(texel);              // -16..-1 dentro
    let depth = clamp(-d, 0.0, 16.0);                     // 1 na borda
    var sunAz = vec2f(1.0, 0.0);
    var sunUp = 1.0;
    if (sunLen > 0.0) {
        let sunDir = bloxdSunDirection() / sunLen;
        sunAz = normalize(vec2f(sunDir.x, sunDir.z) + vec2f(1e-5, 0.0));
        sunUp = sunDir.y;
    }

    // 1. Iluminação do lado do sol: o texel na direção do sol.
    let step = vec2i(sunAz * vec2f(6.0 / packCloudScale));
    let dLit = bloxdCloudSignedDistance(texel + step);
    let sunFacing = select(1.0, 0.0, dLit < 0.0);
    // 2. Borda prateada: logo dentro da borda voltada para o sol.
    let silver = sunFacing * (1.0 - smoothstep(0.0, 4.0, depth));
    // 3. Bases cinza-azuladas: mais escuras quanto mais profundo e quanto mais alto o sol (aparência mais espessa).
    let base = mix(1.0, 0.72, smoothstep(2.0, 16.0, depth) * clamp(sunUp * 2.0, 0.0, 1.0));
    // 4. Bruma de distância: as nuvens se dissolvem na faixa do horizonte.
    let haze = horizonFade;

    var shade = mix(base, 1.04, sunFacing * 0.5);
    var cloudColour = vec3f(0.99, 0.99, 1.00) * shade;
    cloudColour += vec3f(1.00, 0.97, 0.88) * silver * 0.35;          // luz de contorno quente
    cloudColour = mix(cloudColour, out.colour, (1.0 - haze) * 0.6);  // bruma rumo ao horizonte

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

// Vento: 4 blocos/s em +x, 1 bloco/s em +z. A única correspondência
// compartilhada pela qual todos os hooks leem.
fn pack_cloudTexelAt(worldXZ: vec2f) -> vec2i {
    let wind = vec2f(4.0, 1.0) * bloxdSeconds();
    return vec2i((worldXZ - wind) / vec2f(packCloudScale));
}

fn bloxdCloudTexture(texel: vec2i) -> f32 {
    let p = vec2f(texel) / vec2f(f32(bloxdCloudTextureSize)) * vec2f(16.0);
    return select(-1.0, 1.0, pack_cloudField(p) > packCloudThreshold);
}

// --- o céu: o padrão agora deriva com o vento ----------------------
fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    var out = bloxdDefaultSkyLight(sky);
    let horizonFade = smoothstep(0.02, 0.14, sky.direction.y);
    if (horizonFade <= 0.0) { return out; }

    let cam = bloxdWorldPosition(bloxdEyePosition());
    let t = (packCloudHeight - cam.y) / sky.direction.y;
    let hit = cam.xz + sky.direction.xz * t;

    // O campo contínuo também avalia na posição derivada.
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

// --- o terreno: sombras que correspondem às nuvens acima ------------------
// Quão iluminado está um ponto do mundo: 1 ao sol, menos sob nuvem.
fn pack_sunlight(worldPos: vec3f) -> f32 {
    let sunLen = length(bloxdSunDirection());
    if (sunLen <= 0.0) { return 1.0; }
    let sunDir = bloxdSunDirection() / sunLen;
    if (sunDir.y <= 0.05) { return 1.0; }               // sol baixo demais para sombras de nuvem
    // Onde o raio do sol que passa por este ponto cruza a camada de nuvens.
    let t = (packCloudHeight - worldPos.y) / sunDir.y;
    if (t < 0.0) { return 1.0; }                        // camada abaixo: sem sombra
    let hit = worldPos.xz + sunDir.xz * t;
    let d = bloxdCloudSignedDistance(pack_cloudTexelAt(hit));
    // Borda de sombra suave; mantenha um piso de dispersão do céu para que nunca fique preto.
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

// O vento e a única correspondência de texels com a qual todos os hooks
// concordam.
fn pack_cloudTexelAt(worldXZ: vec2f) -> vec2i {
    let wind = vec2f(4.0, 1.0) * bloxdSeconds();
    return vec2i((worldXZ - wind) / vec2f(packCloudScale));
}

fn bloxdCloudTexture(texel: vec2i) -> f32 {
    let p = vec2f(texel) / vec2f(f32(bloxdCloudTextureSize)) * vec2f(16.0);
    return select(-1.0, 1.0, pack_cloudField(p) > packCloudThreshold);
}

// --- o céu --------------------------------------------------------------
fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    var out = bloxdDefaultSkyLight(sky);
    let sunLen = length(bloxdSunDirection());
    let cam = bloxdWorldPosition(bloxdEyePosition());

    // Funciona abaixo e acima da camada: o esmaecimento usa a subida do raio
    // rumo à camada a partir de onde estiver a câmera.
    let toLayer = packCloudHeight - cam.y;
    let rising = sky.direction.y * select(f32(1.0), f32(-1.0), toLayer < 0.0);
    let horizonFade = smoothstep(0.02, 0.14, rising);
    if (horizonFade <= 0.0) { return out; }

    let t = toLayer / sky.direction.y;
    let hit = cam.xz + sky.direction.xz * t;
    let texel = pack_cloudTexelAt(hit);

    // Cobertura: o campo contínuo, na posição derivada.
    let v = pack_cloudField(pack_cloudCoords(hit - vec2f(4.0, 1.0) * bloxdSeconds()));
    let coverage = smoothstep(packCloudThreshold, packCloudThreshold + 0.07, v);

    // Sombreado: profundidade, lado do sol, borda prateada.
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

// --- o chão: sombras que seguem as mesmas nuvens -----------------------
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
