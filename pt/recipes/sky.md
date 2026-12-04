# Receitas de céu, sol e lua

> API alvo: 5 · Estado: Analyzed (escrito contra o cabeçalho v5; cada bloco de código passa em um validador WGSL nas 8 variantes e foi renderizado num ambiente WebGPU offline — ainda não verificado no dispositivo)

O hook Sky pinta a cor do céu da Terra — e essa é a única tela que o céu lhe dá. O sol, a lua e as estrelas do próprio motor **não têm hook**: são billboards texturizados que o motor desenha *depois* da sua cor de céu, por cima da névoa. O que um pacote *pode* fazer é duplo, e juntas as duas alavancas bastam para remodelar o céu inteiro:

1. **Pintar sobre o céu** — `bloxdSkyLight` emite uma cor por pixel, com `sky.direction`, as configurações de céu do jogo e as opacidades de sol/lua/estrelas como entradas ([o hook Sky](../api/hooks.md)).
2. **Definir a cobertura de nuvens** — `bloxdSetCloudCover(cover)` por pixel (só o hook Sky). O motor desenha as estrelas, o sol e a lua *"pela fração que ficar livre"*, então cover 1 os esconde ali: atrás das suas nuvens, de um horizonte pintado ou do sol substituto que você está prestes a desenhar.

Para saber o que o motor desenha e em que ordem, leia primeiro [O sol e a lua](../internals/sun-and-moon.md). As receitas de nuvens vivem na própria página delas: [Nuvens](clouds.md).

## Ocultar o sol nativo (o truque-chave)

```wgsl
// Um vetor "direita" estável, perpendicular à direção do sol.
fn pack_sunRight(sunDir: vec3f) -> vec3f {
    let up = select(vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), abs(sunDir.y) < 0.99);
    return normalize(cross(up, sunDir));
}

// A meia-largura angular do sol nativo: um plano billboard de 1x1, com
// 12% da própria distância de largura. atan(0.12 / 2) = 0.0599.
const packSunHalfWidth = 0.0599;

// Cobertura que oculta o sol nativo: o billboard é um quadrado de
// meia-largura packSunHalfWidth, então seus cantos ficam a sqrt(2) x isso.
// Um disco de ~1.05 x esse raio, com borda suavizada, cobre qualquer
// orientação do quadrado.
fn pack_hideSunCover(u: f32, v: f32) -> f32 {
    let r = length(vec2f(u, v)) / (packSunHalfWidth * 1.4142);
    return 1.0 - smoothstep(1.03, 1.15, r);
}
```

O padrão que todas as receitas de forma abaixo compartilham: calcule o deslocamento angular `(u, v)` deste pixel em relação ao sol, oculte o billboard nativo atrás de um disco de cobertura e depois pinte a sua própria forma na cor do céu, no mesmo ponto. Multiplique tudo por `sky.sunOpacity` para que o seu sol siga a própria visibilidade dia/noite do jogo, e proteja-se contra `bloxdSunDirection()` ser zero.

## S1. Um tom quente (a repintura de uma linha)

A base: parta de `bloxdDefaultSkyLight` e aplique o tom. Tudo abaixo é uma variação disto.

```wgsl
fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    var out = bloxdDefaultSkyLight(sky);
    let warm = 1.0 - smoothstep(0.35, 0.0, sky.direction.y);   // mais forte perto do horizonte
    out.colour = mix(out.colour, out.colour * vec3f(1.04, 0.94, 0.86), warm * 0.5);
    return out;
}
```

> O céu padrão é um modelo de espalhamento estilo Preetham que lê `luminance` / `turbidity` / `rayleigh` / `tint`. Sobrescrever `colour` substitui tudo isso; o pequeno disco solar do próprio padrão (cerca de meio grau, parte da cor do céu — não o billboard) vai embora junto, a menos que você parta de `bloxdDefaultSkyLight`.

## S2. Um sol de losango

O clássico efeito de "vi um pacote fazendo isso": o sol quadrado do motor substituído por um losango. Oculte, depois pinte.

```wgsl
// Um vetor "direita" estável, perpendicular à direção do sol.
fn pack_sunRight(sunDir: vec3f) -> vec3f {
    let up = select(vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), abs(sunDir.y) < 0.99);
    return normalize(cross(up, sunDir));
}

// A meia-largura angular do sol nativo (atan(0.12 / 2)).
const packSunHalfWidth = 0.0599;

// Cobertura que oculta o sol nativo atrás de um disco opaco sobre os cantos dele.
fn pack_hideSunCover(u: f32, v: f32) -> f32 {
    let r = length(vec2f(u, v)) / (packSunHalfWidth * 1.4142);
    return 1.0 - smoothstep(1.03, 1.15, r);
}

fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    var out = bloxdDefaultSkyLight(sky);
    let sunLen = length(bloxdSunDirection());
    if (sunLen > 0.0 && sky.sunOpacity > 0.0) {
        let sunDir = bloxdSunDirection() / sunLen;
        let right = pack_sunRight(sunDir);
        let trueUp = cross(sunDir, right);
        // Deslocamentos angulares a partir do centro do sol, em radianos.
        let u = dot(sky.direction, right);
        let v = dot(sky.direction, trueUp);

        // 1. Oculta o billboard do sol nativo atrás da forma que pintamos.
        bloxdSetCloudCover(pack_hideSunCover(u, v));

        // 2. Pinta o substituto: um losango |u| + |v| < 1 (em meias-larguras).
        let d = (abs(u) + abs(v)) / packSunHalfWidth;
        let diamond = 1.0 - smoothstep(0.86, 1.0, d);
        // Um contorno quente logo dentro da borda.
        let rim = smoothstep(0.55, 0.86, d) * diamond;
        let sunColour = mix(vec3f(1.00, 0.99, 0.92), vec3f(1.00, 0.82, 0.45), rim);
        out.colour = mix(out.colour, sunColour, diamond * sky.sunOpacity);
    }
    return out;
}
```

A mesma estrutura com `packMoonHalfWidth = 0.0500` e `-bloxdSunDirection()` substitui a lua (veja S5).

## S3. Uma biblioteca de formas

Troque a máscara — o resto de S2 permanece. As distâncias vão em meias-larguras nativas (1.0 = a meia-largura do sol nativo); cada máscara devolve 1 dentro e 0 fora, com a borda suavizada.

```wgsl
fn pack_shapeDisc(u: f32, v: f32, radius: f32) -> f32 {
    return 1.0 - smoothstep(radius * 0.92, radius, length(vec2f(u, v)));
}

fn pack_shapeSquare(u: f32, v: f32, half: f32) -> f32 {
    let d = max(abs(u), abs(v)) / half;
    return 1.0 - smoothstep(0.92, 1.0, d);
}

fn pack_shapeDiamond(u: f32, v: f32, half: f32) -> f32 {
    let d = (abs(u) + abs(v)) / half;
    return 1.0 - smoothstep(0.86, 1.0, d);
}

// Uma estrela de quatro pontas: um losango cujas pontas vão mais longe que a sua cintura.
fn pack_shapeStar4(u: f32, v: f32, tip: f32, waist: f32) -> f32 {
    let d = (abs(u) + abs(v)) / mix(waist, tip, abs(abs(v) - abs(u)) / max(abs(u) + abs(v), 1e-5));
    return 1.0 - smoothstep(0.86, 1.0, d);
}
```

## S4. Brilho e cor

Um halo custa apenas um smoothstep sobre o ângulo até o sol, e a cor pode depender da altura do sol para conseguir um sol baixo e alaranjado.

```wgsl
fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    var out = bloxdDefaultSkyLight(sky);
    let sunLen = length(bloxdSunDirection());
    if (sunLen > 0.0 && sky.sunOpacity > 0.0) {
        let sunDir = bloxdSunDirection() / sunLen;
        let angle = acos(clamp(dot(sky.direction, sunDir), -1.0, 1.0));

        let halo = pow(1.0 - smoothstep(0.0, 0.5, angle), 2.0);       // largo, suave
        let core = pow(1.0 - smoothstep(0.0, 0.09, angle), 1.5);      // núcleo estreito
        let glow = (halo * 0.35 + core * 0.65) * sky.sunOpacity;
        // Mais alaranjado quanto mais perto o sol está do horizonte.
        let lowness = 1.0 - clamp(sunDir.y * 3.0, 0.0, 1.0);
        let glowColour = mix(vec3f(1.00, 0.95, 0.80), vec3f(1.00, 0.55, 0.25), lowness);
        out.colour += glow * glowColour * (1.0 - out.colour);
        out.colour = clamp(out.colour, vec3f(0.0), vec3f(1.0));
    }
    return out;
}
```

## S5. Uma lua própria

A lua nativa é um billboard quadrado e pálido (10% da própria distância de largura, `atan(0.10 / 2) = 0.05` de meia-largura), sempre no lado oposto ao sol. Oculte-a do mesmo jeito e pinte uma lua crescente — ou uma lua cheia com "mares" por hash e um halo tênue.

```wgsl
// Um vetor "direita" estável, perpendicular a uma direção.
fn pack_sunRight(sunDir: vec3f) -> vec3f {
    let up = select(vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), abs(sunDir.y) < 0.99);
    return normalize(cross(up, sunDir));
}

const packMoonHalfWidth = 0.0500;   // a meia-largura da lua nativa (atan(0.10 / 2))

fn pack_hideMoonCover(u: f32, v: f32) -> f32 {
    let r = length(vec2f(u, v)) / (packMoonHalfWidth * 1.4142);
    return 1.0 - smoothstep(1.03, 1.15, r);
}

fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    var out = bloxdDefaultSkyLight(sky);
    let sunLen = length(bloxdSunDirection());
    if (sunLen > 0.0 && sky.moonOpacity > 0.0) {
        let moonDir = -bloxdSunDirection() / sunLen;      // a lua fica no lado oposto ao sol
        let right = pack_sunRight(moonDir);
        let trueUp = cross(moonDir, right);
        let u = dot(sky.direction, right) / packMoonHalfWidth;    // em meias-larguras
        let v = dot(sky.direction, trueUp) / packMoonHalfWidth;

        bloxdSetCloudCover(pack_hideMoonCover(u, v));

        // Disco cheio...
        let disc = 1.0 - smoothstep(0.92, 1.0, length(vec2f(u, v)));
        // ...menos um disco deslocado para cima e à esquerda: uma crescente.
        let bite = 1.0 - smoothstep(0.92, 1.0, length(vec2f(u - 0.55, v - 0.35)));
        let moonMask = disc * (1.0 - bite * 0.92);

        // Detalhe de superfície: "mares" baratos por hash da grade de ruído.
        let cell = bloxdValueNoise2dLattice(vec2i(i32(u * 8.0), i32(v * 8.0)) + vec2i(190, 88));
        let maria = smoothstep(0.35, 0.65, cell.x);
        let moonColour = mix(vec3f(0.93, 0.93, 0.90), vec3f(0.70, 0.71, 0.74), maria);

        let halo = pow(1.0 - smoothstep(0.0, 0.25, length(vec2f(u, v))), 2.0);
        out.colour = mix(out.colour, moonColour, moonMask * sky.moonOpacity);
        out.colour += halo * 0.06 * vec3f(0.85, 0.88, 1.00) * sky.moonOpacity;
        out.colour = clamp(out.colour, vec3f(0.0), vec3f(1.0));
    }
    return out;
}
```

> Quando o jogo mostra os dois corpos ao amanhecer ou ao entardecer, sol e lua ficam em lados opostos do céu, então os dois discos de cobertura nunca brigam. A cobertura oculta estrelas, sol **e** lua juntos — atrás de um disco do tamanho da lua, isso é exatamente o que você quer.

## S6. Um campo de estrelas próprio

Oculte o cubo de estrelas do motor com cobertura total e espalhe as suas próprias estrelas com a grade de ruído de valores — o próprio uso que o cabeçalho sugere ("por célula de uma grade que espalha estrelas"). Um mapa octaédrico converte cada direção em um endereço de célula quadrada, para que as estrelas fiquem aproximadamente redondas e uniformes no céu inteiro.

```wgsl
fn pack_octa(dir: vec3f) -> vec2f {
    let n = dir / (abs(dir.x) + abs(dir.y) + abs(dir.z));
    var uv = n.xy;
    if (n.z <= 0.0) {
        uv = (vec2f(1.0) - abs(vec2f(n.y, n.x)))
             * vec2f(select(f32(-1.0), f32(1.0), n.x >= 0.0),
                     select(f32(-1.0), f32(1.0), n.y >= 0.0));
    }
    return uv;
}

const packStarGrid = 24.0;   // células de estrelas ao longo da borda de uma face do octaedro

fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    var out = bloxdDefaultSkyLight(sky);
    if (sky.starOpacity > 0.0) {
        // Oculta por completo o cubo de estrelas do motor atrás de "cobertura".
        bloxdSetCloudCover(1.0);

        // Uma estrela candidata por célula da grade octaédrica.
        let uv = pack_octa(sky.direction) * packStarGrid;
        let cell = floor(uv);
        let inCell = uv - cell - vec2f(0.5);
        let hash = bloxdValueNoise2dLattice(vec2i(cell));          // 4 canais aleatórios
        let present = select(0.0, 1.0, hash.x > 0.82);             // ~18% das células
        let jitter = vec2f(hash.y, hash.z) - vec2f(0.5);           // posição dentro da célula
        let offset = inCell - jitter * vec2f(0.7);
        let star = present * (1.0 - smoothstep(0.0, 0.09, dot(offset, offset)));
        // Cintilação, e algumas mais brilhantes.
        let twinkle = 0.72 + 0.28 * sin(bloxdSeconds() * (1.5 + 2.0 * hash.w) + hash.y * bloxdTau);
        let bright = 0.35 + 0.65 * smoothstep(0.82, 1.0, hash.x);
        let col = out.colour + vec3f(0.9, 0.93, 1.0) * star * bright * twinkle * sky.starOpacity;
        out.colour = clamp(col, vec3f(0.0), vec3f(1.0));
    }
    return out;
}
```

Combine com o [look noturno](../guides/night.md) (escureça o terreno quando o sol está abaixo do horizonte) e com a lua de S5. Em mundos de sol estático `starOpacity` fica em 0 e este hook não faz nada — que é o comportamento correto e seguro.

## S7. Faixa de amanhecer e entardecer

Nenhuma cobertura é necessária — um gradiente de horizonte guiado pelo azimute e pela altura do sol. Ele fica bem sozinho e se encaixa por baixo de qualquer forma de sol.

```wgsl
fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    var out = bloxdDefaultSkyLight(sky);
    let sunLen = length(bloxdSunDirection());
    if (sunLen > 0.0 && sky.sunOpacity > 0.0) {
        let sunDir = bloxdSunDirection() / sunLen;
        let horizonness = 1.0 - smoothstep(0.0, 0.35, abs(sunDir.y));          // o sol roçando o horizonte
        let cosAzimuth = dot(normalize(vec3f(sky.direction.x, 0.0, sky.direction.z)),
                             normalize(vec3f(sunDir.x, 0.0, sunDir.z)));
        let towardSun = smoothstep(-0.2, 1.0, cosAzimuth);                     // este pixel está voltado para o sol
        let band = 1.0 - smoothstep(0.0, 0.45, sky.direction.y);               // colado ao horizonte

        let warm = horizonness * towardSun * band;
        let cool = horizonness * (1.0 - towardSun) * band * 0.5;
        var col = mix(out.colour, vec3f(1.00, 0.45, 0.18), warm * 0.75);
        col = mix(col, vec3f(0.35, 0.35, 0.55), cool);
        out.colour = col;
    }
    return out;
}
```

## Limitações e letras miúdas

- **Os corpos nativos em si não podem ser remodelados.** Não há hook para eles; a única forma de "mudar" o sol é ocultar e repintar. Qualquer coisa que um pacote mostre no céu faz parte da cor do céu e herda tudo o que está abaixo.
- **A névoa fica por cima da sua pintura.** O motor desenha a névoa sobre o céu *depois* do hook, depois as estrelas, depois o sol e a lua. Um sol pintado se dissolve na bruma do horizonte; o sol em billboard nativo não (ele era desenhado sobre a névoa). Você não pode desenhar depois da névoa — a saída do hook é sempre pré-névoa.
- **A cobertura é tudo ou nada por pixel.** Ela atenua estrelas, sol e lua na mesma proporção. Você não pode ocultar o sol e manter as estrelas no mesmo pixel; ocultar-e-repintar precisa repintar tudo o que você ocultou.
- **Os reflexos mostram a sua pintura, não os billboards.** `bloxdSky(direction)` devolve o que `bloxdSkyLight` devolve — então o seu sol pintado *de fato* aparece nos reflexos de espelho da água, enquanto o sol e a lua em billboard do motor nunca apareceram. Normalmente isso é uma melhora; esteja ciente disso.
- **`sunOpacity` / `moonOpacity` / `starOpacity` são entradas, não controles.** Elas são as configurações dia/noite do jogo; leia-as para que a sua pintura siga o ciclo do jogo.
- **Mundos de sol estático:** `bloxdSunDirection()` é um vetor fixo no mundo padrão; as receitas continuam funcionando (o sol simplesmente nunca se move). Em mundos sem um skybox da Terra o hook Sky não roda de jeito nenhum.
- **As pré-visualizações da UI** (o navegador de pacotes) não executam o céu; lá `bloxdSky` devolve uma única cor diurna. Teste céus dentro do jogo.
- **O modo strict é irrelevante aqui** — o hook Sky não precisa de guardas `#ifndef BLOXD_STRICT` (sem animação de vértices, sem `discard`).

## Notas de desempenho

- O céu roda um fragmento por pixel de céu por frame: mantenha o trabalho por pixel em algumas dezenas de operações ALU e 0–2 leituras de textura. Todas as receitas acima estão dentro desse orçamento.
- `bloxdSetCloudCover` é uma escrita a uma variável privada (a última chamada por pixel prevalece) — não custa nada por si só, mas o motor só re-executa o céu em modo cobertura quando há de fato um corpo celeste na tela, então o código de ocultação roda onde importa.
- A cintilação das estrelas e a deriva das nuvens são recalculadas por pixel; mova o que for constante durante o frame (como o deslocamento do vento) para `let`s e prefira uma leitura de `bloxdValueNoise2dLattice` a vários hashes.

## Relacionado

- [O sol e a lua](../internals/sun-and-moon.md) — o que o motor desenha, tamanhos, opacidades, o pipeline de cobertura
- [Nuvens](clouds.md) — a textura de nuvens, nuvens guiadas por cobertura, sombras no chão
- [O hook Sky](../api/hooks.md) · [BloxdSkyIn / BloxdSky](../api/structures.md) · [bloxdSetCloudCover](../api/functions.md#bloxdsetcloudcover)
- [Looks noturnos](../guides/night.md) · [Realismo](../guides/realism.md)
