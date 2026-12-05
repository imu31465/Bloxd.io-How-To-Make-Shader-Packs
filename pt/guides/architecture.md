# Arquitetura do pack

> API alvo: 5 · Tipo: referência técnica

Como um pacote de shaders *grande* se mantém coeso: interruptores de recurso, divisão das fontes, funções compartilhadas, a entrega surface → light e o custo de cada escolha. Escrito a partir da estrutura do pacote de referência "Ultra" (`preset_ultra`) — um pacote completo, com sombras de verdade, água e gelo com realces, espuma de margem e nuvens 3D —, mas os padrões valem para qualquer pacote que passe de umas poucas telas de código.

## Um pacote, um arquivo, muitas fontes

O loader lê **todos os arquivos `.wgsl` do zip** (além do `pack.json`) e os concatena em um único módulo, na **ordem dos caminhos** — não existe `#include` nem arquivo de entrada especial. `pack.wgsl` é só a *convenção* para a entrada (o pack padrão do próprio motor usa esse nome); o loader não dá tratamento especial a ele, e no zip do próprio pacote de referência a ordem de caminho o coloca em sexto, entre `light.wgsl` e `water.wgsl`. Nada quebra, por dois motivos: declarações de escopo de módulo em WGSL são independentes de ordem, e **os flags do pré-processador são globais ao pack** — cada `#define` é recolhido de cada arquivo antes de qualquer `#ifdef` ser avaliado, de modo que `light.wgsl` pode testar um `#ifdef SHADOWS` definido no `pack.wgsl` mesmo se ordenando antes ([Pré-processador](../api/preprocessor.md)). A única ordem que importa é a inicialização dos `var` de escopo de módulo ([Estrutura do pack](../getting-started/pack-structure.md)).

```
pack.wgsl        interruptores de recurso (#define), constantes de ajuste, os hooks
common.wgsl      hashes, softClip, auxiliares de sol/hora dourada — só matemática
waves.wgsl       a superfície da água: trens de vagas, camadas, normais, anéis
water.wgsl       sombreamento da água: espelho do céu, realces, espuma, profundidade
foam.wgsl        espuma de margem (geometria atrás da água)
ice.wgsl         material do gelo: iluminação de faces, realces, clareamento
light.wgsl       o pipeline de iluminação: sombras, luz de bloco, gradação
clouds.wgsl      a geração das nuvens + a marcha do céu
```

**Divisão de responsabilidades.** A matemática vive em `common`; um *material* por arquivo; o pipeline de iluminação — que todo material chama — em `light`; a atmosfera independente de geometria em `clouds`; e os hooks, o único código sobre o qual o motor tem opiniões, em `pack`. Se uma função é usada por dois materiais, ela desce um nível. O ganho é a legibilidade dos diffs e o reaproveitamento: os realces do gelo e os da água compartilham `hashCell` e `hourCycle` sem que nenhum dos dois materiais saiba que o outro existe.

Mantenha a sua etapa de build trivial e visível (um `cat` num script, ou a função de exportação do seu editor); um pacote que não possa ser remontado a partir da fonte num único comando vai divergir da fonte dele dentro de uma semana.

## Quais hooks a referência sobrescreve

Um pack pode definir dez hooks de render mais o bake de nuvens; a referência implementa exatamente seis — e cada ausência também é uma decisão:

| Hook | Mora em | Por quê
|---|---|---|
| `bloxdTerrainLight` | `pack.wgsl` | o despachante: gelo versus caminho sólido
| `bloxdModelLight` | `pack.wgsl` | uma linha — `return solidLight(surface, light);` — modelos compartilham o grade sólido do terreno, então mobs, itens e jogadores nunca parecem colados no mundo
| `bloxdLiquidSurface` | `pack.wgsl` | normais das ondas, cor de profundidade, a pilha de opacidade
| `bloxdLiquidLight` | `pack.wgsl` | céu espelhado, brilhos, espuma, gradação, névoa
| `bloxdSkyLight` | `pack.wgsl` | a camada de nuvens, atrás de `#ifdef CLOUDS`
| `bloxdCloudTexture` | `clouds.wgsl` | o bake de nuvens, com seus auxiliares

Os cinco que ficam nos padrões do motor: os três **hooks de vértice** (o pack move as ondas para as normais, não para a geometria — a regra mais estrita satisfecha por não jogar), **`bloxdTerrainSurface`** (sem distorção por texel do terreno) e **`bloxdModelSurface`** (modelos mantêm o tratamento de superfície próprio do motor). Cada hook que você escreve é uma variante que precisa testar; um hook de que você não precisa é um hook que você não escreve.

## Interruptores de recurso: os seus próprios `#define`

O pacote da referência começa com seis interruptores:

```wgsl
// Switches: put // before one to turn it off, or remove it to turn it on.
#define SHADOWS        // Real shadows, not shade under cover
#define SCENE_DEPTH    // Water deepens over its floor, with shore foam
#define SPARKLES       // Glitter in water's glint, and texels that catch light
#define RINGS          // Rings spreading on water
#define ICE_GLINTS     // Ice texels glint now and then
#define CLOUDS         // Clouds as blocks in the sky
```

Tudo a jusante se protege com eles: `#ifdef RINGS` ao redor da função de anéis *e* das constantes de anéis *e* do termo de anéis na normal. O ponto é a **remoção no nível do recurso**: comente uma linha e o recurso inteiro — código, constantes e custo — some de todas as variantes do pacote compilado.

Leia as letras miúdas antes de adotar isto:

- Estes são **interruptores de autoria**, não opções de runtime. Cada combinação compila para um pacote diferente; o pacote distribuído os tem todos fixos. As macros do próprio motor (`BLOXD_STRICT` / `BLOXD_ALPHA` / `BLOXD_SCENE_DEPTH`) são o sistema de variantes de runtime — os seus interruptores se encaixam *dentro* dele ([Pré-processador](../api/preprocessor.md)).
- Um interruptor que só remove um *termo aditivo* é disciplina basicamente cosmética — o compilador elimina código morto de qualquer forma. Os interruptores que importam removem **loops e leituras de textura** (o loop de ruído dos anéis, a API de sombras) ou hooks inteiros (CLOUDS remove `bloxdSkyLight` por completo, restaurando o céu padrão).
- Constantes atrás de um interruptor precisam de guarda também (`#ifdef RINGS const RING_STRENGTH ... #endif`) — o validador rejeita referências usadas-porém-indefinidas no momento em que você desliga o interruptor. Compile o seu pacote de teste com todos os interruptores desligados de vez em quando; um pacote que só compila com tudo ligado não tem interruptores, só decoração.

## A entrega surface → light

O pipeline chama o **seu hook de surface no meio do shader e o seu hook de light no final, no mesmo fragmento** ([Como os hooks são invocados](../internals/hook-invocation.md)). Isso faz de uma `var<private>` de escopo de módulo o canal natural para "o que a surface aprendeu, a light precisa":

```wgsl
#define SPARKLES   // (the pack's own feature switch, defined in pack.wgsl)

// What the surface hook leaves the light hook.
struct PackWaterLayers {
    waves: vec3f,
    rough: f32,
    drift: vec3f,
    chop: vec3f,
}
struct PackWaterSurface {
    layers: PackWaterLayers,
    rippled: vec3f,   // the normal, tilted by the layers
    thickness: f32,   // of the water the eye looks through
    foam: f32,        // with BLOXD_SCENE_DEPTH, else 0
#ifdef SPARKLES
    glint: vec2f,     // texelGlint()
#else
    sheen: f32,       // sheenTowards()
#endif
}
var<private> packWater: PackWaterSurface;
```

As regras que o mantêm seguro:

- **A inicialização com zero é garantida.** Uma `var<private>` começa zerada; uma variante cujo hook de surface está ausente ou retorna cedo lê zeros sãos, nunca lixo.
- **Escreva antes de qualquer retorno antecipado.** Por dois motivos: o seu próprio hook de light não deve ler os valores do fragmento anterior, e — mais fino — **derivadas leem pixels vizinhos**: se invocações helper saírem antes da linha que calcula os valores baseados em `bloxdOpaqueBehind()`, o `dpdx`/`dpdy` compartilhado do quad é veneno ([Receitas de água W11](../recipes/water.md) conta a história completa).
- **Campos condicionais espelham o padrão do motor.** Um `#ifdef` dentro das suas próprias estruturas é exatamente como `BloxdSurface.alpha` existe; é o que mantém compilando as variantes com o recurso desligado.
- **É estado por fragmento, não memória.** Nada sobrevive entre fragmentos, draws ou frames. Se você precisa de dados por fragmento também no hook de *vértice* — essa é uma invocação diferente; recalcule.

O mesmo mecanismo passa dados que a API não passa: `bloxdOpaqueBehind()` é chamável nos dois hooks, mas a *normal de trás reconstruída* (um truque de derivadas) é calculada uma vez, no hook de surface, e entregue à light.

## Um pipeline de iluminação, muitos materiais

Os hooks de light da referência são três adaptadores finos sobre um único pipeline:

```wgsl
// The pipeline's shared analysis (Lighting recipes L4): day, sunlit,
// block light and the composed world light, computed once per fragment.
struct PackLighting {
    day: f32,
    sunlit: f32,
    block: vec3f,
    world: vec3f,
}
fn pack_lighting(light: BloxdLightIn) -> PackLighting {
    let day = smoothstep(0.35, 0.85,
        dot(light.skyLightColour, vec3f(0.2126, 0.7152, 0.0722)));
    return PackLighting(day, 1.0, vec3f(0.0), vec3f(1.0));
}

// The hooks are thin adapters over it.
fn bloxdTerrainLight(surface: BloxdSurface, light: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(surface, light);
    let lit = pack_lighting(light);          // once per fragment
    var colour: vec3f;
    if (light.textureId == bloxdTextureIdIce) {
        colour = surface.colour * lit.world; // (material branch: ice)
    } else {
        colour = surface.colour * lit.world; // (the solid path)
    }
    out.colour = bloxdApplyFog(colour, light);
    return out;
}

fn bloxdModelLight(surface: BloxdSurface, light: BloxdLightIn) -> BloxdLight {
    // Models: the same solid path.
    var out = bloxdDefaultLight(surface, light);
    let lit = pack_lighting(light);
    out.colour = bloxdApplyFog(surface.colour * lit.world, light);
    return out;
}
```

O ponto de ramificação de material é o `textureId` (só o terreno — faces de modelo carregam 0) ou as `flags` (`surface.flags.emissive` tira a lava e os blocos brilhantes do caminho da água por completo). Tudo que é independente de material — dia/noite, sombras, luz de bloco, gradação, névoa — vive no pipeline; tudo que é específico de material vive atrás de uma função com a mesma forma: `(surface, light, lit) -> vec3f`.

**O memo é o ponto.** `pack_lighting(light)` devolve um struct (`day`, `sunlit`, `block`, `world`) que gelo, água e terreno consomem; `bloxdShadow()` é lido exatamente uma vez por fragmento, dentro dele. Sem o struct, um pacote re-deriva dia/noite três vezes por fragmento e lê o mapa de sombras três vezes.

## Constantes como tabela de ajuste

O `pack.wgsl` da referência é um terço de constantes, cada uma com um comentário de uma linha dizendo o que ela faz e (onde não é óbvio) a sua faixa aproximada:

```wgsl
const WHITECAP_STRENGTH = 0.08;         // On tall, rough crests.
const CREST_GLOW_STRENGTH = 0.5;        // Sunlight through wave tops.
const DRIFT_FOAM_STRENGTH = 0.32;
const FOAM_WIDTH = 0.7;                 // Blocks out from the shore,
const FOAM_SOLID = 0.45;                // solid this share, then fading.
```

Trate-as como **a calibração daquele pacote**, não como valores padrão: elas foram ajustadas contra as cores de céu, as alturas de vagas e a gradação daquele pacote. Quando você tomar emprestada uma técnica, tome emprestada a *estrutura* dela e reajuste os números contra o seu próprio céu e a sua própria gradação — as receitas de [Água](../recipes/water.md), [Gelo](../recipes/ice.md) e [Nuvens](../recipes/clouds.md) listam cada constante com a faixa funcional dela exatamente por isso. Duas disciplinas mantêm honesta uma tabela de constantes:

- **Uma constante, um significado.** Se `WIND_STRENGTH` escala anéis, espuma de deriva *e* a bruma do céu, ajustar o vento passa a exigir reajustar o céu — mantenha ortogonais os botões ortogonais, ou documente o acoplamento.
- **Constantes derivadas derivam visivelmente.** `SHADE_COLOUR = vec3f(...) / (SUN_TINT * 1.25)` declara a relação dela com o tom do sol; um número mágico aí quebra em silêncio quando você reajusta o sol.

## strict / allow num pacote grande

A matriz de variantes ([Pré-processador](../api/preprocessor.md)) faz um mesmo pacote compilar de oito maneiras. Na prática, num pacote desta forma:

- **Hooks de vértice**: nenhum (a referência move as vagas dela para as normais, não para a geometria) — a regra mais estrita satisfeita por não jogar.
- **`BLOXD_ALPHA`**: só o hook de surface de líquidos escreve alpha; ele protege o piso strict: `#ifdef BLOXD_STRICT alpha = max(alpha, surface.alpha)` — jogos strict nunca recebem água mais transparente do que a do próprio motor.
- **`BLOXD_SCENE_DEPTH`**: toda chamada de `bloxdOpaqueBehind()`, e a espuma que depende dela, fica atrás de `#ifdef BLOXD_SCENE_DEPTH` com um caminho `#else` (profundidade presumida, sem espuma) — assim as variantes do lado do terreno compilam com a mesma fonte.
- **Interruptores de recurso compõem com macros de variante.** `#ifdef SPARKLES` dentro de `#ifdef BLOXD_ALPHA` funciona; o que você não pode fazer é testar uma macro de variante para *decidir comportamento* além dos fatos documentados de visibilidade de campos — as macros dizem quais campos existem, não em que jogo você está.

## O que cada recurso custa

Sem medições aqui — o *formato* dos custos, para guiar onde mexer primeiro quando o FPS cai (veja [Desempenho](performance.md) para o método):

| Recurso | Custo por fragmento | Notas |
|---|---|---|
| O pipeline de iluminação (seções L) | ~2 produtos de luma, uma cadeia de `pow`, uma leitura de sombra | roda em *todo* fragmento — o custo-piso |
| Camadas de água | 4–6 inclinações de ruído (16–24 hashes), 6 senos | nenhuma leitura de textura; limite por distância os extras |
| Realces/cintilações por texel | 1 PCG3D + 1–2 ruídos de valor, só gelo / topos da água | o segundo hash só em texels iluminados |
| Espuma de margem | matemática de geometria + 2 PCG3D | só onde `behind.hit` sob topos de água |
| Anéis | 3 inclinações de ruído num loop | o recurso de água mais sacrificável |
| A marcha das nuvens | 2–4 leituras de distância com sinal por pixel de *céu* | o salto-adiante faz o trabalho pesado |
| A geração das nuvens | uma vez, fora do caminho do frame | gaste à vontade |

Dois ganhos estruturais maiores que qualquer micro-otimização: a saída antecipada por `fogAlpha` (pular todo o sombreamento de líquidos quando a névoa já venceu — água de horizonte de graça) e `bloxdSetCloudCover` só a partir do hook Sky (ele é um no-op em qualquer outro lugar, então não gaste o tempo dos outros hooks calculando-o).

## Lista de verificação para fazer um pack crescer

1. Parta dos hooks para fora: primeiro os defaults, um efeito, meça.
2. Introduza `pack_lighting()` no momento em que um segundo material quiser dia/noite.
3. Adicione um interruptor de recurso por recurso, com as constantes dele, e compile testes com ele desligado.
4. Mova qualquer função usada duas vezes para a camada compartilhada; dê às constantes nomes do que elas ajustam.
5. Mantenha a montagem do arquivo único num comando só; verifique que o arquivo distribuído compila nas 8 variantes antes de distribuir ([Lista de verificação de testes no jogo](testing.md)).

## Relacionado

- [Hooks de shader](../api/hooks.md) · [Pré-processador](../api/preprocessor.md) · [Como os hooks são invocados](../internals/hook-invocation.md)
- [Receitas de água](../recipes/water.md) — a entrega e as regras de derivadas em contexto
- [Desempenho](performance.md) · [Lista de verificação de testes no jogo](testing.md)
