# Hooks de shader

> API alvo: 5 · Estado: Verified

Pacotes podem definir **10 hooks**. Três dos quatro alvos de renderização (programas) — Terrain / Liquid / Model — combinam com os 3 estágios de pipeline, todos opcionais (não definido significa o padrão do motor); o quarto, Sky, é um hook único. Um hook dedicado, `bloxdCloudTexture`, gera a textura de nuvens (opcional).

## 10 hooks + o hook de textura de nuvens

| Hook | Programa | Estágio | Argumentos | Retorna | Condição de execução |
|---|---|---|---|---|---|
| `bloxdTerrainVertex` | Terrain | vertex | `BloxdVertexIn` | `BloxdVertex` | só variantes allow (**defini-lo em strict é em si um erro**) |
| `bloxdTerrainSurface` | Terrain | surface | `BloxdSurfaceIn` | `BloxdSurface` | sempre |
| `bloxdTerrainLight` | Terrain | light | `BloxdSurface`, `BloxdLightIn` | `BloxdLight` | sempre |
| `bloxdLiquidVertex` | Liquid | vertex | `BloxdVertexIn` | `BloxdVertex` | só allow |
| `bloxdLiquidSurface` | Liquid | surface | `BloxdSurfaceIn` | `BloxdSurface` | sempre |
| `bloxdLiquidLight` | Liquid | light | `BloxdSurface`, `BloxdLightIn` | `BloxdLight` | sempre |
| `bloxdModelVertex` | Model | vertex | `BloxdVertexIn` | `BloxdVertex` | só allow |
| `bloxdModelSurface` | Model | surface | `BloxdSurfaceIn` | `BloxdSurface` | sempre |
| `bloxdModelLight` | Model | light | `BloxdSurface`, `BloxdLightIn` | `BloxdLight` | sempre |
| `bloxdSkyLight` | Sky | sky | `BloxdSkyIn` | `BloxdSky` | sempre |
| `bloxdCloudTexture` | (geração da textura de nuvens) | — | `vec2i` | `f32` | obrigatório para usar as funções de textura de nuvens |

## O que cada programa desenha

| Programa | Desenha | A água quando não existe hook Liquid |
|---|---|---|
| **Terrain** | todo bloco exceto água e modelos de blocos | — |
| **Liquid** | água | **nenhum hook Terrain roda na água tampouco** (a água mantém a aparência padrão) |
| **Model** | modelos de blocos (lajes, escadas, plantas, plantações, teias de aranha), itens na mão/caídos/arremessados, jogadores, mobs, NPCs, armaduras, cosméticos | — |
| **Sky** | o céu da Terra (o céu que a maioria dos jogos mostra). Skyboxes e o sol, a lua e as estrelas **não têm hook** | — |

Pacotes sem hook Liquid não executam **nem hooks de Terrain nem de Liquid na água** (o comportamento da era v4 de "o terreno cobre a água" desapareceu).

## Papéis dos estágios

- **Vertex** — move as posições de vértices (balanço da grama, ondas). A animação de vértices desativa o pacote inteiro em jogos strict, então `#ifndef BLOXD_STRICT` é obrigatório
- **Surface** — a saída de material: `colour` / `alpha` (condicional) / `emission` / `enchantColour` / `overlayColour`
- **Light** — a cor final; recebe a saída de surface mais `BloxdLightIn`. Seu valor de retorno é a cor na tela
- **Sky** — a cor do céu, calculada a partir de `BloxdSkyIn` (veja abaixo)

## Assinaturas

Os tipos devem corresponder exatamente (os nomes dos argumentos são livres):

```wgsl
fn bloxdTerrainVertex(vertex: BloxdVertexIn) -> BloxdVertex {
    return bloxdDefaultVertex(vertex);
}

fn bloxdTerrainSurface(surface: BloxdSurfaceIn) -> BloxdSurface {
    return bloxdDefaultSurface(surface);
}

fn bloxdTerrainLight(surface: BloxdSurface, light: BloxdLightIn) -> BloxdLight {
    return bloxdDefaultLight(surface, light);
}
// bloxdLiquid* / bloxdModel* take the same argument and return types

fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    return bloxdDefaultSkyLight(sky);
}

fn bloxdCloudTexture(texel: vec2i) -> f32 {
    // bake the cloud texture one texel at a time (see below)
    return 0.0;
}
```

## O hook Sky (`bloxdSkyLight`)

Executa quando o céu da Terra (o céu que a maioria dos jogos mostra) é desenhado. O céu da Terra padrão é exatamente o que `bloxdDefaultSkyLight(sky)` retorna, calculado a partir das configurações de céu do jogo (`luminance` / `turbidity` / `rayleigh` / `tint`, …). Para fazer um céu seu, parta desse valor de retorno e sobrescreva a cor.

- **Sem hook**: skyboxes (`gloomy` / `interstellar` / `space_*`, …) e o sol, a lua e as estrelas. São desenhados depois do hook, aparecendo apenas pela fração que `bloxdSetCloudCover` deixa livre
- **Camadas por cima**: a névoa, depois as estrelas do ciclo dia/noite, depois o seu sol e a sua lua são desenhados sobre o céu depois deste hook (as opacidades deles estão em `BloxdSkyIn`)
- **O céu para reflexos**: hooks surface / light podem ler a cor do céu em qualquer direção com [`bloxdSky(direction)`](functions.md#bloxdsky)
- **Receitas**: [Céu, sol e lua](../recipes/sky.md) — ocultar os corpos nativos atrás de `bloxdSetCloudCover` e pintar substitutos

## O hook de textura de nuvens (`bloxdCloudTexture`)

Obrigatório para usar `bloxdCloudTexel` / `bloxdCloudSignedDistance` / `bloxdCloudSignedDistanceAhead`. A textura de nuvens tem 512×512 (`bloxdCloudTextureSize`) e é gerada uma vez por texel fora de qualquer desenho (para mover um padrão, desloque os texels que lê; para não haver emenda, faça o hook repetir a cada `bloxdCloudTextureSize`).

Dentro deste hook **pode ler as funções de ruído**, mas não os acessores (`bloxdTexel`, …), nem derivadas, nem `discard`, nem as funções que retornam o mesmo valor durante todo o frame (`bloxdEyePosition`, …), nem `bloxdWorldPosition`.

As receitas que a geram e leem — cúmulos, cirros, deriva, sombras no chão — estão em [Receitas de nuvens](../recipes/clouds.md).

## Restrições de chamada de funções especiais

O validador do motor restringe quais hooks podem alcançar certas funções (violações falham com diagnósticos "reaches" dedicados):

| Função | Chamável de | Guarda |
|---|---|---|
| `bloxdTexel` | apenas hooks surface / light | — |
| `bloxdTextureSize` | apenas hooks surface / light | — |
| `bloxdTexelNeighbourhood` | apenas hooks surface / light | — |
| `bloxdSky` | apenas hooks surface / light (que não `bloxdSkyLight`) | — |
| `bloxdOpaqueBehind` | hooks surface / light (significativo em variantes liquid) | `#ifdef BLOXD_SCENE_DEPTH` |
| `bloxdSetCloudCover` | apenas o hook de céu | — |

> `bloxdFragmentBlockPosition` não está mais no cabeçalho documentado, mas o motor ainda o injeta e o aceita — veja [Funções: bloxdFragmentBlockPosition](functions.md#bloxdfragmentblockposition). Ela era a única função especial chamável de hooks vertex; para código novo, prefira `flags` para "qual é este bloco".

## Fallbacks e compartilhamento

- Hook não definido → aquele estágio se comporta como o padrão do motor (`bloxdDefaultVertex` / `bloxdDefaultSurface` / `bloxdDefaultLight` / `bloxdDefaultSkyLight`)
- **Compartilhe processamento entre hooks** com uma função de escopo de módulo chamada de ambos:

```wgsl
fn sharedSurface(s: BloxdSurfaceIn) -> BloxdSurface {
    var out = bloxdDefaultSurface(s);
    out.colour *= vec3f(1.02);
    return out;
}

fn bloxdTerrainSurface(surface: BloxdSurfaceIn) -> BloxdSurface {
    return sharedSurface(surface);
}

fn bloxdModelSurface(surface: BloxdSurfaceIn) -> BloxdSurface {
    return sharedSurface(surface);
}
```

## Relacionados

- O template padrão oficial com os 10 hooks → [Primeiros passos: hooks de shader](../getting-started/hooks.md)
- Cada campo de cada estrutura → [Estruturas de entrada e saída](structures.md)
- Funções de ruído e leitura da textura de nuvens → [Funções](functions.md)
- Interioridades da invocação de hooks → [Interior do motor: invocação de hooks](../internals/hook-invocation.md)
