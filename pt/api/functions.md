# Funções

> API alvo: 5 · Tipo: referência técnica

Toda função que o cabeçalho fornece. A API de texturas (`bloxdTexel` / `bloxdTextureSize` / `bloxdTexelNeighbourhood` / `bloxdTextureId*`) é tratada em [API de texturas](texture-api.md), incluindo a função especial `bloxdOpaqueBehind`.

## Funções de frame (mesmo valor durante todo o frame)

A própria nota do cabeçalho: *"These functions return the same value for the entire frame."* Elas leem o uniform `bloxdPackInputs`, então também são chamáveis de hooks de vértice e de funções de escopo de módulo.

### bloxdEyePosition

```wgsl
fn bloxdEyePosition() -> vec3f
```

- **Retorna**: a posição de render da câmera
- **Chamável de**: todos os hooks + funções de escopo de módulo
- **Usos**: vetores de visão (`normalize(l.position - bloxdEyePosition())`), rim light, matemática de distâncias

### bloxdRenderOffset

```wgsl
fn bloxdRenderOffset() -> vec3i
```

- **Retorna**: um deslocamento em blocos inteiros. **Posição de render + este deslocamento = posição de mundo**
- **Significado**: muda conforme o jogador viaja; o mecanismo que mantém as posições de render perto de 0,0,0
- **Usos**: `bloxdWorldPosition()` a lê internamente

### bloxdSunDirection

```wgsl
fn bloxdSunDirection() -> vec3f
```
- **Retorna**: vetor unitário em direção ao sol na orientação do mundo; **zero quando o mundo não tem sol**.
- **Fatos importantes**:
  - Quando esta função retorna um vetor diferente de zero, a direção da lua é `-bloxdSunDirection()`. Se retorna zero, não informa a direção real da lua.
  - **Nunca passe o vetor zero para `normalize`**. Verifique `dot(d, d) < 1e-8` para detectar a ausência do sol e use uma direção fixa como alternativa.
  - A engine não fornece um ciclo dia/noite automático. No céu Earth padrão, o sol permanece próximo de `(−0.56, 0.81, −0.18)` (elevação ≈ 54°). Cada mundo pode implementar seu próprio ciclo atualizando `inclination`, o que altera as direções do sol e da lua.
- **Usos**: temperatura de cor, direção da luz, detecção da presença do sol e luz lunar simulada.

### bloxdShadowDirection

```wgsl
fn bloxdShadowDirection() -> vec3f
```

- **Retorna**: vetor unitário da direção em que viaja a luz que lança as sombras de `bloxdShadow` (orientação de mundo). Do sol de dia (ou do skybox), da lua de noite. **Nunca aponta para cima** (0 quando o sol está no horizonte)
- **Usos**: iluminação que mantém sombras e luz alinhadas — [Sombras](../guides/shadows.md)

### bloxdSeconds

```wgsl
fn bloxdSeconds() -> f32
```

- **Retorna**: segundos desde o carregamento da página
- **Precisão**: como f32, submilissegundo pelas primeiras 4,5 horas
- **Usos**: animação; temporizadores recorrentes via `bloxdSeconds() % period`
- **Nota**: ao contrário do `bloxdTime()` da v2 (dá wrap a 3600 s), nunca dá wrap

### bloxdLit

```wgsl
// Whether block and sky lighting is on. When it's off, BloxdLightIn's
// blockLight and heldLight are 0, and its skyLight and light colours are 1.
fn bloxdLit() -> bool
```

- **Retorna**: se a iluminação de bloco e céu está ativada
- **Novo na v5**: a verificação em tempo de execução que substitui a divisão em tempo de compilação `#ifdef BLOXD_LIGHTING` da v4
- **Garantias quando desativada** (nota do cabeçalho): `blockLight` e `heldLight` valem 0, `skyLight` e as cores de luz (`ambientLightColour` / `skyLightColour`) valem 1
- **Usos**: condicione o código de iluminação:

```wgsl
fn bloxdTerrainLight(surface: BloxdSurface, light: BloxdLightIn) -> BloxdLight {
    if (!bloxdLit()) { return bloxdDefaultLight(surface, light); }
    var out = bloxdDefaultLight(surface, light);
    // ... lighting-enabled processing
    return out;
}
```

Usar `BLOXD_LIGHTING` produz *"BLOXD_LIGHTING was removed in apiVersion 5; test bloxdLit() in code instead."*

## Transformações de coordenadas

### bloxdWorldPosition

```wgsl
// Convert a render position to a world position, with possible f32 inaccuracy.
fn bloxdWorldPosition(position: vec3f) -> vec3f
```

- **Argumento**: uma posição de render
- **Retorna**: a posição de mundo (`position + vec3f(bloxdRenderOffset())`)
- **Nota**: o f32 tem precisão finita, então coordenadas distantes podem arrastar erro (nota do cabeçalho: *"with possible f32 inaccuracy"*)

### `bloxdFragmentBlockPosition`

```wgsl
fn bloxdFragmentBlockPosition(position: vec3f, normal: vec3f) -> vec3i
```

Esta função **não faz mais parte do cabeçalho documentado** (fez parte até a v4), mas o motor ainda a aceita e continua injetando uma definição:

- **Validador**: continua na tabela de assinaturas em produção, então a validação de nomes passa em todos os hooks (incluindo hooks de vértice)
- **Execução**: o gerador de código ainda injeta uma definição nos módulos de terreno/líquido e em ambos os programas de modelo — terreno/líquido recebem `vec3i(floor(position - normal * 0.5)) + bloxdRenderOffset()`, os modelos recebem uma variante com deslocamento de 1/64 de bloco que encaixa os modelos de bloco colocados na sua célula
- **Cuidado**: é uma função interna privada e pode desaparecer sem aviso em uma versão futura — use `bloxdWorldPosition()` para valores contínuos e `flags` para "qual bloco" (para a exclusão do cabeçalho, veja [Histórico de versões: v5](../history/v5.md))

Pacotes escritos para a v4 que a chamam continuam funcionando. Não a adote em código novo.

## Funções padrão (o comportamento do próprio motor)

### bloxdDefaultVertex

```wgsl
fn bloxdDefaultVertex(vertex: BloxdVertexIn) -> BloxdVertex
// impl: return BloxdVertex(vertex.position);
```

### bloxdDefaultSurface

```wgsl
fn bloxdDefaultSurface(surface: BloxdSurfaceIn) -> BloxdSurface
```

Passa `colour` adiante, passa `enchantColour` / `overlayColour` sem alteração, zera `emission` (e passa `alpha` em variantes `BLOXD_ALPHA`). **Estruturas de saída só podem ser construídas por meio desta função.**

### bloxdDefaultLight

```wgsl
fn bloxdDefaultLight(surface: BloxdSurface, light: BloxdLightIn) -> BloxdLight
// impl:
//   let lit = bloxdLitColour(surface, light);
//   return BloxdLight(bloxdApplyFog(lit + surface.emission, light));
```

Literalmente, "aplique a receita do motor e depois aplique a névoa ao resultado com a emissão somada".

### bloxdDefaultSkyLight

```wgsl
fn bloxdDefaultSkyLight(sky: BloxdSkyIn) -> BloxdSky
```

Retorna a cor do céu da Terra em `sky.position`, calculada a partir das configurações de céu do jogo (`luminance` até `tint`) exatamente como o motor o desenha. Para fazer um céu seu, parta desse valor de retorno e sobrescreva a cor ([Hooks de shader: o hook Sky](hooks.md#o-hook-sky-bloxdskylight)).

## Funções da receita de iluminação

A própria receita de iluminação do motor, documentada como WGSL chamável — componha ou substitua os estágios individualmente. Explicações e o diagrama de fluxo: [Iluminação](lighting.md).

| Função | Assinatura | Papel |
|---|---|---|
| `bloxdShading` | `(light: BloxdLightIn) -> vec3f` | como o material e o ângulo da face a iluminam (Lambert × difusa + emissiva + ambiente, com clamp 0–1) |
| `bloxdWorldLight` | `(light: BloxdLightIn) -> vec3f` | a luz do mundo aqui (a mais brilhante entre bloco/céu/mão, com piso em `ambientLightColour`) |
| `bloxdLitColour` | `(surface: BloxdSurface, light: BloxdLightIn) -> vec3f` | a cor da superfície iluminada como o motor o faz (antes de emissão e névoa) |
| `bloxdApplyFog` | `(colour: vec3f, light: BloxdLightIn) -> vec3f` | aplica a névoa deste fragmento (`mix(colour, fogColour, fogAlpha)`) |

## Funções de sombras

A API v5 adicionou à API de packs o sistema real de sombras sol/lua do motor — sombras projetadas que seguem o sol, lançadas por blocos, jogadores, mobs e itens. `bloxdShadow`, `bloxdAirShadow` e `bloxdAirShadowSteps` são **injetadas no módulo compilado de cada pack** (como `bloxdFragmentBlockPosition`) e constam na tabela de funções do validador, mas não no texto legível do cabeçalho.

### bloxdShadow

```wgsl
fn bloxdShadow() -> f32
```

- **Retorna**: a luz de sol ou lua que chega a este fragmento — **0 na sombra, 1 iluminado** — *novo no API v5*
- O que as lança: **blocos, jogadores, mobs e itens** (o item segurado em primeira pessoa fica de fora de propósito)
- Comportamento (literal da descrição do validador): esmaece para 0 quando o sol ou a lua se põe ou a face se afasta; **1 em faces `flags.emissive`**; a luz viaja ao longo de `bloxdShadowDirection()`, então há sombras até sob um céu sem sol
- **Chamável de**: hooks surface / light
- Receita: `let sun = mix(shadowColour, litColour, bloxdShadow());` — ver [Sombras](../guides/shadows.md)

### bloxdAirShadow

```wgsl
fn bloxdAirShadow(t: f32) -> f32
```

- **Retorna**: como `bloxdShadow()`, mas num ponto **entre a câmera (t = 0) e este fragmento (t = 1)** — *novo no API v5* — para raios de luz
- Só blocos as lançam (jogadores e mobs não), desfocadas em blocos inteiros; `t` é limitado a 0–1
- Receita: amostrar vários `t` ao longo do raio de visão e acumular — [Sombras](../guides/shadows.md)

### bloxdAirShadowSteps

```wgsl
fn bloxdAirShadowSteps(offset: f32, count: u32) -> f32
```

- **Retorna**: a média de `bloxdAirShadow((i + offset) / count)` para `i = 0 até count - 1`, **em uma única chamada** — o atalho para raios de luz
- Limitação dos argumentos (literal da descrição do validador): `offset` é limitado a 0–1, `count` a 1 até 2²⁴
- **Chamável de**: hooks surface / light
- Receita: divida o raio de visão em `count` passos e deixe uma única chamada a `bloxdAirShadowSteps` fazer a amostragem — mais simples que várias chamadas a `bloxdAirShadow`

## Céu, nuvens e ruído

### bloxdSky

```wgsl
fn bloxdSky(direction: vec3f) -> vec3f
```

- **Retorna**: a cor do céu em uma direção — p. ex. para reflexos. O que `bloxdSkyLight` retorna sob o céu da Terra, ou a cor do skybox em jogos que têm um. Tem o pequeno disco solar do céu da Terra, mas não o sol, a lua, as estrelas nem a névoa desenhados sobre o céu (em pré-visualizações da UI, uma única cor diurna)
- **Nota**: onde `bloxdSkyLight` descarta, quem a chama também descarta
- **Chamável de**: hooks surface / light (**que não `bloxdSkyLight`**) e as funções que esses hooks chamam

### bloxdSetCloudCover

```wgsl
fn bloxdSetCloudCover(cover: f32)
```

- **Significado**: define quanto deste pixel de céu fica coberto, de 0 (limpo, o padrão) a 1; a última chamada prevalece. As estrelas, o sol e a lua só aparecem pela fração que ficar livre
- **Chamável de**: apenas o hook de céu (através de `bloxdSky` não faz nada)
- **Receitas**: [ocultar o sol nativo atrás de um substituto](../recipes/sky.md), [nuvens que se apropriam do sol](../recipes/clouds.md)

### Funções de ruído (8)

O cabeçalho fornece funções de ruído que leem a textura de ruído (`bloxdNoiseTexture` / `bloxdNoiseSampler` — vinculada pelo motor). Chamáveis de todos os hooks e de funções de escopo de módulo:

| Função | Assinatura | Características |
|---|---|---|
| `bloxdValueNoise2d` | `(p: vec2f) -> vec4f` | ruído de valores suave; 4 canais independentes (cada um 0–1); repete a cada 256 em x e y |
| `bloxdValueNoise2dLattice` | `(point: vec2i) -> vec4f` | valores aleatórios em coordenadas inteiras (256 níveis); um hash barato; repete a cada 256 |
| `bloxdValueNoise3d` | `(p: vec3f) -> vec4f` | ruído de valores 3D; repete a cada 256 em x, y e z |
| `bloxdValueNoise2dSlope` | `(p: vec2f) -> vec3f` | `bloxdValueNoise2d(p).x` e a sua inclinação (d/dx, d/dy) em uma leitura |
| `bloxdGradientNoise2d` | `(p: vec2f) -> f32` | ruído simplex (de gradiente), centrado em 0.5, 0–1; repete aproximadamente a cada 209 em direções inclinadas |
| `bloxdGradientNoise2dPeriodic` | `(p: vec2f, period: vec2f, seed: vec2i) -> vec2f` | simplex 2D que ladrilha a cada period (ambos > 0); 2 canais independentes; laços sem emenda |
| `bloxdGradientNoise3d` | `(p: vec3f) -> f32` | simplex 3D; repetição mais curta de cerca de 34 em direções inclinadas |
| `bloxdGradientNoise4d` | `(p: vec4f) -> f32` | simplex 4D; laços 2D sem emenda com o tempo em um círculo em z e w |

### Leitura da textura de nuvens (3)

Lêem a textura de nuvens definida pelo hook `bloxdCloudTexture` (inutilizáveis sem ele):

| Função | Assinatura | Papel |
|---|---|---|
| `bloxdCloudTexel` | `(texel: vec2i) -> f32` | o valor da textura de nuvens naquele texel (com wrap) |
| `bloxdCloudSignedDistance` | `(texel: vec2i) -> f32` | distância com sinal, em texels, ao texel mais próximo do outro tipo (limitada a ±16) |
| `bloxdCloudSignedDistanceAhead` | `(texel: vec2i, direction: vec2f) -> f32` | `bloxdCloudSignedDistance` contando apenas os texels à frente — uma marcha nessa direção pode saltar os seus próximos `|r| - 1` passos |

As receitas práticas de tudo isso — geração, pintura do céu, sombras no chão — estão em [Receitas de nuvens](../recipes/clouds.md).

## Funções especiais

### bloxdOpaqueBehind

```wgsl
fn bloxdOpaqueBehind() -> BloxdOpaqueBehind
```

- **Retorna**: `BloxdOpaqueBehind` (`hit: bool`, `position: vec3f`, `distance: f32`)
- **Chamável de**: apenas hooks surface / light (a textura de profundidade é exclusiva do FRAGMENT)
- **Guarda**: envolva em `#ifdef BLOXD_SCENE_DEPTH` (definida em variantes de líquido)
- **Significado**: a superfície opaca atrás deste fragmento (terreno visto através da água); `hit == false` no céu
- **Renomeação da v2**: `found` → `hit`
- **A fundo**: [Histórico de versões: v3](../history/v3.md) ("bloxdOpaqueBehind: a implementação exata") e [Funcionamento interno do motor](../internals/rendering-pipeline.md)

## Relacionado

- Usar as funções de iluminação e a ordem delas → [Iluminação](lighting.md)
- Funções de textura → [API de texturas](texture-api.md)
- O layout do uniform `bloxdPackInputs` → [Formato do pacote](pack-format.md)
