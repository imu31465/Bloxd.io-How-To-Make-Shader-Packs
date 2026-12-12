# Sombras

> API alvo: 5 · Tipo: referência técnica

Duas eras de fazer sombras: a receita clássica de `skyLight` (funciona em todo build desde a v4), e as **sombras reais de sol/lua** que a v5 acrescentou à API (`bloxdShadow()`). Num pacote novo num build atual, prefira a verdadeira.

## Pode / não pode (na API v5)

| Efeito | Possível? | Como |
|---|---|---|
| Sombras reais que seguem o sol (blocos, jogadores, mobs, itens) | ◎ | `bloxdShadow()` — [a API real de sombras](#a-api-real-de-sombras-api-v5) |
| Feixes de luz / god rays no ar | ◎ | `bloxdAirShadow(t)` amostrado ao longo do raio de visão, ou `bloxdAirShadowSteps(offset, count)` fazendo a média de muitas amostras numa única chamada (offset limitado a 0–1, count 1–2²⁴) |
| Direção de sombreado fiel ao sol para as suas próprias contas | ◎ | `bloxdShadowDirection()` |
| As antigas sombras circulares sob os jogadores mantidas junto das sombras reais | ◎ | `pack.json` → `"keepCircleShadows": true` |
| Escurecer sob árvores/telhados sem a API de sombras (builds antigos) | ◎ | inversão do lift de `skyLight` + corte por limiar (abaixo) |
| Sombras acompanham edições de blocos em tempo real | ◎ | ambos os sistemas recalculam imediatamente — automático |
| Sombras frias / áreas ao sol quentes | ◎ | deslocamento em duas cores misturado por `bloxdShadow()` |
| Acesso à profundidade do mapa de sombras / sombras projetadas próprias | ✕ | o volume de sombras do motor não é uma entrada do pacote; só o fator final 0-1 é |
| Penumbra física | △ | o desfoque da sombra de blocos é por blocos inteiros; a rota de voxels do céu é limitada pelo BFS |

## A API real de sombras (API v5)

Três adições transformaram as "sombras" de um truque de iluminação numa entrada de primeira classe:

- **`bloxdShadow() -> f32`** — a luz do sol ou da lua que alcança este fragmento: 0 na sombra, 1 iluminado. Blocos, jogadores, mobs e itens projetam estas sombras (o item na mão em primeira pessoa fica de fora de propósito). Desvanece para 0 quando o sol/a lua se põe ou a face se vira; 1 em faces `flags.emissive`.
- **`bloxdAirShadow(t: f32) -> f32`** — a mesma luz, amostrada num ponto entre a câmera (t = 0) e este fragmento (t = 1). Só blocos projetam (desfocada para blocos inteiros) — feita para feixes de luz.
- **`bloxdShadowDirection() -> vec3f`** — a direção de deslocamento da luz que as projeta (o sol de dia, a lua de noite, o sol do céu padrão nos demais casos; `y` nunca acima de 0). O uniform cresceu para 80 bytes por causa dela ([Formato do pack](../api/pack-format.md)).

A receita mínima de luz diurna:

```wgsl
fn bloxdTerrainLight(surface: BloxdSurface, light: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(surface, light);
    // 0 in shadow, 1 lit — mix your own two colors
    let sun = mix(vec3f(0.62, 0.66, 0.78), vec3f(1.0), bloxdShadow());
    out.colour *= sun;
    return out;
}
```

Feixes de luz: amostre `bloxdAirShadow` em alguns pontos ao longo do raio de visão e acumule a fração iluminada, depois espalhe-a na névoa:

```wgsl
// in a light hook — cheap 4-tap shaft
var shaft = 0.0;
for (var i = 1u; i <= 4u; i++) {
    shaft += bloxdAirShadow(f32(i) / 4.0);
}
let rays = shaft / 4.0;   // 0..1 how open the air is between you and this fragment
out.colour += rayColour * rays * rayStrength;
```

**`keepCircleShadows`**: quando um jogo projeta sombras de sol para entidades e os shaders do seu pacote alcançam `bloxdShadow()`, o motor descarta por padrão as antigas sombras circulares sob jogadores e mobs (elas duplicariam as reais). Defina `"keepCircleShadows": true` no `pack.json` para manter ambas.

## skyLight é um mapa de sombras por voxel (a receita clássica)

`l.skyLight` não é apenas um parâmetro de brilho. O LightEngine do mesher calcula, ao estilo Minecraft, **dados de oclusão por voxel de "esta posição vê o céu?" — um mapa de sombras**:

1. **Varredura de colunas**: cada coluna (x,z) de cima para baixo; a luz do céu começa em 15, chega a 0 nos blocos opacos e é atenuada por `lightFilter` (ar 1 / água 3 / opaco 15)
2. **Preenchimento por inundação BFS**: espalha-se horizontalmente aos 6 vizinhos (-1 por bloco) — isto suaviza as bordas de sombra. Sob um oclusor de raio r o valor cru é (15-r)/15
3. blockLight (tochas) é um BFS separado, RGB de 3 canais (empacotado em 4 bits)

Sob árvores, telhados e dentro de construções o valor já é baixo e interpola suavemente por vértice. Colocar ou quebrar um bloco recalcula imediatamente — **sombras que acompanham em tempo real**.

## A armadilha da curva de lift

`l.skyLight` chega **pós-curva de lift** (`y = 1-(1-x/(3-2x))³`, uma curva S que eleva os valores escuros):

| Lugar | Voxel cru | Liftado (= l.skyLight) | pow(·, 5.0) |
|---|---|---|---|
| céu aberto | 1.00 | 1.00 | 1.00 |
| sob árvore (raio 2) | 0.87 | **0.97** | **0.86** ← quase mantido |
| raio 3 | 0.80 | **0.92** | 0.66 |
| raio 5 | 0.67 | 0.78 | 0.29 |

**Esta é a causa raiz comprovada de "gama não escurece as sombras"** — mesmo γ=5 só leva o 0.97 de sob árvore a 0.86.

## A correção: inversão do lift + corte por limiar

A curva é monótona e se inverte exatamente: `c=(1-y)^(1/3); x=3(1-c)/(3-2c)`. Restaure o valor cru e então binarize com um **limiar `smoothstep`**. A dispersão BFS do LightEngine é "-1 por bloco adjacente", então `th = 1 - r/15` é diretamente o ajuste de "raio de oclusão contado como sombra".

A implementação completa (porta solar + separação quente/frio + passagem de blockLight) está em [receitas de realismo](../recipes/realism.md). Passos-chave:

```wgsl
// 1. restore the raw value (skipping this means shadows never appear)
let skyRaw = sh_unlift(l.skyLight);
// 2. threshold-cut — sunlit 1 / shadow 0
let sky = smoothstep(shTh - shSoft, shTh + shSoft, skyRaw);
// the essence of projection: direct sun only reaches places that see the sky
let lit = sunL * sky;
```

Ajustes: **área** = `shTh` (0.93→raio 1.5 / 0.87→2 / 0.80→3 / 0.67→5); **suavidade de borda** = `shSoft`; **escuridão do núcleo** = o ambiente mínimo e o deslocamento de dois pontos da dispersão do céu; sombras longas de fim de tarde ≈ `thEff = shTh + 0.10 * (1 - clamp(sunDir.y, 0.0, 1.0))`.

**Em builds atuais dá para portar toda esta receita por `bloxdShadow()`** em vez do corte por limiar — a rota de voxels do céu continua útil para sombras estilizadas de meio-tom ou como fallback quando se quer um único caminho de código para todos os builds.

## Limites honestos

- A rota de voxels do céu toma o **céu acima** como referência, então ela **não gira com o sol** (as bordas suaves vêm da dispersão BFS) — quem gira é `bloxdShadow()`
- O volume de sombras do motor não é exposto — pacotes consomem o fator final 0-1, nunca o próprio mapa de sombras
- Penumbra precisa ao pixel continua fora de alcance: `bloxdAirShadow` desfoca para blocos inteiros, e a rota de voxels do céu é limitada pela dispersão BFS

## Relacionado

- [Funções: funções de sombra](../api/functions.md) · [receitas de realismo](../recipes/realism.md) (a receita clássica de sombra projetada) · [Funcionamento interno da iluminação](../internals/lighting-internals.md) · [Dicas de depuração](debugging.md)
