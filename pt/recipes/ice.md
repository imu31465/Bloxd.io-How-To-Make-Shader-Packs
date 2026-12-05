# Receitas de gelo

> API alvo: 5 · Estado: Analyzed (técnicas extraídas do pacote de referência "Ultra", `preset_ultra`; cada bloco de código passa em um validador WGSL nas 8 variantes — ainda não verificado no dispositivo)

O motor ilumina o gelo como qualquer outro bloco. O que um pacote pode acrescentar: um **brilho direcional** a partir do meio-vetor, realces que **ligam por segundos inteiros de cada vez, em texels fixos** (não uma tremulação que rasteja), e um clareamento que faz o gelo claro ler-se como água congelada pálida e densa em vez de plástico branco. O pacote de referência trata a textura translúcida `ice` de forma especial e deixa `ice_brick` (um bloco opaco) com a iluminação comum — ambas vivem no [Catálogo de texturas](../api/texture-catalog.md) como `bloxdTextureIdIce` / `bloxdTextureIdIceBrick`.

Tudo aqui é trabalho do hook de light do terreno: gelo é um bloco, então os hooks dele são os hooks de terreno, ramificados por `textureId`.

## I1. Ramificando pela textura de gelo

**O que ela alcança.** Sombreamento específico de gelo só para o bloco de gelo translúcido, todo o resto intocado.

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

**Restrições.** `textureId` é **0 para a maioria das faces de modelo** (texturas pertencentes ao modelo) — hooks de modelo não devem ramificar por ele; o hook de terreno enxerga os ids do atlas. `ice_brick` é uma textura *diferente* e deliberadamente não recebe caso especial: ela é opaca, e tijolos opacos iluminados como gelo brilhariam à noite. Compare pela constante de nome, nunca por número ([Como funciona o registro de texturas](../internals/texture-registry.md)).

## I2. Iluminação das faces de gelo: uma curva, não uma escala

**O que ela alcança.** Gelo que mantém o visual vítreo e dependente de direção: claro nas faces voltadas ao sol, mas caindo *mais rápido que o linear* — uma curva de potência sobre o termo directional do jogo mais um ambiente escalado.

**Princípio matemático.** O `directional` do motor (Lambert somado) responde linearmente; elevá-lo a uma potência < 1 (`pow(directional, 0.876)`) *levanta* a faixa média — faces entre "de frente para o sol" e "de perfil" continuam visíveis, faces de perfil ainda caem. A referência multiplica primeiro por uma luz de face fixa (`0.483 · directional^0.876`) para que a curva e o ganho sejam botões independentes, e escala o ambiente por 1.18 para impedir que faces interiores fiquem cinzas.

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

**Ajuste.** `packIceFaceLight` define o brilho geral (0.4–0.6); `packIceFaceCurve`, o formato da queda — 1.0 é a resposta linear do próprio jogo, menor (0.8–0.9) é mais vítreo, maior (1.1–1.3) é mais duro como pedra. Estes três números são a calibração do pacote de referência para *a gradação dele* (L7 em [Receitas de iluminação](lighting.md)); reajuste após a sua própria gradação.

**Falhas e correções.** Gelo escuro ao meio-dia: a sua gradação multiplica duas vezes — aplique a iluminação de face *ou* o padrão do motor, não ambos (a referência reconstrói a partir de `surface.colour`, descartando `litColour` só para o gelo). O `max(directional, 1e-6)` importa: `pow` de 0 a uma potência fracionária é um território meio indefinido que alguns drivers tratam como 0, outros como NaN.

## I3. O brilho largo

**O que ela alcança.** Um brilho suave que viaja pelo gelo conforme você caminha — o primo largo de um lobo especular, barato e estável o bastante para rodar em cada fragmento de gelo.

**Princípio matemático.** Facing do meio-vetor de Blinn — `dot(normal, normalize(toEye + sunDir))` — elevado a uma potência *baixa* (4), guardado de três maneiras: o sol está acima do horizonte (`smoothstep(0, 0.2, sun.y)`), o céu está aberto (`smoothstep(0.45, 0.98, skyLight)`) e (com sombras reais) o fragmento está fora de sombra. O brilho usa a **skyLightColour do motor** em vez do tom do próprio sol, então ele segue o céu que o jogo (ou o céu de outro pacote) estiver mostrando.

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

**Ajuste.** `packIceSheenFocus` 2–8: baixo lê-se como brilho suave, alto como um ponto de luz. Cor do brilho: `skyLightColour` segue o céu; troque por um tom de sol (estilo `sunColour`, veja [Receitas de água W6](water.md)) se quiser gelo dourado ao entardecer.

## I4. Realces estáveis por texel de mundo

**O que ela alcança.** A peça central: cintilações que pertencem *ao gelo* — cada realce vive em um texel fixo, liga por completo por um instante a cada 5–10 segundos, e depois descansa. O campo cintila; nenhum pixel rasteja.

**Princípio matemático.** Quatro ideias, todas do mesmo hash 3D.

1. **Identidade de texel estável no mundo** — `floor(position·8 − normal·0.5)` é o texel logo dentro da face; `+ renderOffset·8` o move para coordenadas de mundo para que o mesmo cristal de gelo mantenha os mesmos valores aleatórios onde quer que você esteja. (O viés `− normal·0.5` impede que pixels de fronteira fiquem alternando entre os hashes de dois texels — veja [Receitas de água W8](water.md).)
2. **Avaliação do texel inteiro** — o realce é avaliado **no centro do texel**, não na posição do fragmento. O texel inteiro então encara a luz ou não, como um só: essa é a diferença entre "texels em realce" e tremulação pixel a pixel.
3. **Escolha esparsa** — `random.z >= 1 − share·highlight`: só uma fração dos texels *dentro do realce* são candidatos, então o caminho de reflexo do sol fica denso de cintilações e o resto do gelo fica quieto.
4. **Piscar com ciclo de trabalho** — um ciclo horário seguro contra wrap (`hourCycle`, [Caixa de ferramentas matemática](math.md)) com período (5–10 s) e fase aleatórios *por texel*; o realce fica ligado por uma fração fixa do ciclo dele. E a quantidade de brancura é um *quarto* valor aleatório — com hash de um texel bem acima (`texel + (0, 1048576, 0)`), de modo a ser independente dos três primeiros sem outro desenho de hash.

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

**Ajuste.** `packIceGlintShare` 0.2–0.5 com `packIceGlintOn` 0.1–0.25: mais texels ligados por mais tempo, ou menos e mais claros — a segunda lê-se como mais fria. O espalhamento de ciclo `360 + random·360` dá períodos de 5–10 s; alargue para um gelo mais preguiçoso. O deslocamento `1048576` pode ser qualquer inteiro distinto — veja [células com sal](math.md); a célula distante é só por garantia.

**Falhas e correções.**
- **Realces rastejam com a câmera** — você fez hash de texels de render sem `bloxdRenderOffset()·8`.
- **Realces tremulam dentro de um texel** — você avaliou `facing` no fragmento em vez do centro do texel.
- **Todos os texels piscam em sincronia** — você compartilhou um ciclo; o período e a fase precisam vir do hash do próprio texel.
- **Realces sob tetos / à noite** — faltam as guardas de `shown` (altura do sol, skyLight, sombra).
- **O realce inteiro acende em vez de cintilar** — `picked` está sempre verdadeiro: a fração multiplica o *realce* (`share·highlight`), então os candidatos existem principalmente dentro dele.

**Desempenho.** Um PCG3D (mais um segundo para a brancura, só em texels `on`) e um `pow` por fragmento de gelo. Não é de graça, mas é limitado: desligue-o além da distância de visão, e lembre-se de que `textureId == ice` já exclui a maior parte do mundo.

## I5. Realces que preservam AO e clareamento por brilho

**O que ela alcança.** Dois problemas de integração resolvidos: realces que *escurecem dentro dos cantos* em vez de iluminá-los (preservando a oclusão ambiente), e gelo claro que fica **pálido e dessaturado** — como neve comprimida — em vez de estourar em plástico branco.

**Princípio matemático.** A oclusão ambiente vive em `surface.colour` (ela é textura × tinta × AO). Os texels de gelo são quase brancos (pico 0.97–1) *antes* do AO, então o AO aparece como um pico reduzido — o que significa: escalar a cor do realce pelo próprio canal de pico do texel (`peak(colour)`), com uma curva de potência sobre o termo directional da face para profundidade extra, mantém a oclusão. Clareamento: julgue "quão claro isto estaria ao ar livre de dia" re-iluminando com `skyLight = 1` (então o julgamento é o mesmo em cavernas e à noite), depois `smoothstep` de uma faixa de brilho para dentro de uma mistura rumo a `vec3f(peak)` — cinza no sentido de *canais iguais*, que se lê como pálido, não saturado-até-o-branco.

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

(A referência aplica a própria cadeia `faceShade`/`grade` entre os passos 3 e 4 — a integração completa, com sombras e gradação, está em [Receitas de iluminação](lighting.md); o bloco acima é a essência específica do gelo, autossuficiente.)

**Ajuste.** `packIcePaleFrom/To` delimitam "claro mas sem estourar" — 0.9→1.05 clareia só texels quase brancos; 0.5→0.8 clareia metade do bloco (papa de neve). `packIcePale` é a quantidade de mistura: 0.3 sutil, 0.7 é campo de neve. `packIceGlintCurve` 0.6–0.9: quão fortemente os cantos engolem os realces.

**Falhas e correções.**
- **Gelo como plástico branco** — você fez clamp ou escalou o RGB de modo uniforme; a correção *é* o `mix` rumo a `vec3f(peak)`: canais iguais, nunca além do pico original.
- **Realces acendem cantos escuros** — falta a escala `faceLit`, ou ela foi computada a partir de `ambient` (plano) em vez de `directional` (dependente de face).
- **O clareamento pisca conforme o dia vira** — o julgamento de brilho precisa ser *ao ar livre de dia por construção* (o truque `skyLight = 1`), não lido da luz viva.

## Notas de desempenho

- Todos os custos por fragmento são hashes e `pow`s — sem leituras de textura. As partes pesadas (o hash do realce) só rodam em faces com `textureId == ice`.
- O segundo hash (`whiteness`) roda só quando um realce está `on` — mantenha-o dentro da saída antecipada.
- A re-iluminação do clareamento (`outdoors`) reutiliza o mesmo struct `light`; é aritmética, não uma chamada de API.

## Relacionado

- [Receitas de iluminação](lighting.md) — a cadeia de sombreamento de face e gradação na qual o gelo se encaixa
- [Receitas de água](water.md) — realces estáveis por texel na água, a mesma família de hash
- [Caixa de ferramentas matemática](math.md) — `pack_hashCell` (PCG3D), `hourCycle`, `peak`
- [Como funciona o registro de texturas](../internals/texture-registry.md) — constantes de textura nomeadas
