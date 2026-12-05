<!-- audit2-sha256: 9699ba4255caa19e61a1be152d1e10abcb8eafe430329f2b5611de1d131875e3 -->
<!-- @pre -->
## Flags definidos pelo pack

`#define NAME` declara um flag **seu**; teste-o com `#ifdef` / `#ifndef` em qualquer lugar do pack — inclusive de *outro arquivo*:

```wgsl
// light.wgsl — testa SHADOWS, que o pack.wgsl define
#ifdef SHADOWS
fn packSunShadow() -> f32 { return bloxdShadow(); }
#endif
```

**Os flags são definidos para o pack inteiro.** O pré-processador junta cada `#define` de cada arquivo *antes* de avaliar qualquer `#ifdef`, então a ordem dos arquivos nunca importa para flags. O pack de referência define seus seis interruptores no `pack.wgsl`, e o `light.wgsl` — que na concatenação por caminho do loader se ordena *antes* do `pack.wgsl` — testa `#ifdef SHADOWS` sem problema algum ([Estrutura do pack](../getting-started/pack-structure.md)). Um interruptor fica onde for mais legível; não precisa preceder seus usos.

Um `#ifdef` sobre um flag que seu pack nunca define simplesmente avalia **false** — é exatamente assim que um interruptor de recurso desliga um recurso (comente a linha `#define` e cada bloco protegido desaparece). A exceção são os nomes reservados: o prefixo `bloxd` é só do motor, então testar um nome escrito com `bloxd` que não seja um dos três macros oficiais falha na validação, e a mensagem lista o conjunto oficial.

As regras, nas palavras do validador:

- **Sem valores.** *"#define takes only a flag name; values use const."* Um flag é ligado/desligado; o número fica num `const`.
- **Nomes do motor são proibidos.** *"Names starting with bloxd, in any case, are reserved for the engine, so packs can't #define them."*
- **Nada de defines dentro de condicionais.** *"#define can't be inside #ifdef, #ifndef or #else; flags are defined for the whole pack."* Um flag não pode ser condicional, e não existe `#undef` nem `#elif`.
- **Só existem as cinco diretivas.** Qualquer outra linha com `#`: *"A line starting with # must be #define, #ifdef, #ifndef, #else or #endif."* / *"`<name>` isn't supported; packs can use #define, #ifdef, #ifndef, #else and #endif."*
- **Um `#else` por bloco.** Um segundo: *"This #ifdef or #ifndef already has an #else."* Um `#else`/`#endif` órfão: *"… has no #ifdef or #ifndef to belong to."*

> O pack de referência transforma cada um dos seus seis recursos em um flag (`SHADOWS`, `SCENE_DEPTH`, `SPARKLES`, `RINGS`, `ICE_GLINTS`, `CLOUDS`) para que código, constantes e custo desapareçam juntos ao comentar uma única linha ([Arquitetura do pack](../guides/architecture.md)).

<!-- @archnew -->
O loader lê **todos os arquivos `.wgsl` do zip** (além do `pack.json`) e os concatena em um único módulo, na **ordem dos caminhos** — não existe `#include` nem arquivo de entrada especial. `pack.wgsl` é só a *convenção* para a entrada (o pack padrão do próprio motor usa esse nome); o loader não dá tratamento especial a ele, e no zip do próprio pacote de referência a ordem de caminho o coloca em sexto, entre `light.wgsl` e `water.wgsl`. Nada quebra, por dois motivos: declarações de escopo de módulo em WGSL são independentes de ordem, e **os flags do pré-processador são globais ao pack** — cada `#define` é recolhido de cada arquivo antes de qualquer `#ifdef` ser avaliado, de modo que `light.wgsl` pode testar um `#ifdef SHADOWS` definido no `pack.wgsl` mesmo se ordenando antes ([Pré-processador](../api/preprocessor.md)). A única ordem que importa é a inicialização dos `var` de escopo de módulo ([Estrutura do pack](../getting-started/pack-structure.md)).

<!-- @hooks -->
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

<!-- @psnew -->
- Os arquivos `.wgsl` são concatenados em um único módulo, então você pode dividir o código entre vários arquivos e subdiretórios. Não há restrições para os nomes. A concatenação segue a **ordem lexicográfica dos caminhos** (declarações no escopo do módulo não dependem da ordem; o único código sensível à ordem é a inicialização dos `var` de escopo de módulo — nunca `#define`/`#ifdef`, porque os flags do pré-processador são recolhidos do pack inteiro antes de qualquer condicional ser avaliado, veja [Pré-processador](../api/preprocessor.md)). Arquivos que não sejam `.wgsl` (como READMEs) são ignorados.

<!-- @manifest -->
## O menor manifesto que carrega

`apiVersion` mais `name` é tudo o que a validação exige — os campos opcionais são opcionais na prática, não só no esquema. O pack de referência "Ultra" entrega um manifesto de exatamente três campos e 64 bytes:

```json
{ "apiVersion": 5, "name": "Ultra Preset", "author": "Bloxd" }
```

Sem `description` (a interface de configurações simplesmente não mostra nada extra) e sem `keepCircleShadows` — assim, nos jogos que projetam sombras solares de entidades, o uso de `bloxdShadow()` pelo pack faz o motor descartar as sombras circulares sob jogadores e mobs, que é justamente o visual que esse pack procura ([Sombras](../guides/shadows.md)). Cada campo que você omite é um comportamento cujo padrão você aceita; o manifesto mínimo é uma declaração, não um atalho.

<!-- @stack -->
**A pilha de opacidade completa, na ordem da referência.** A listagem acima mostra o núcleo de profundidade; o `bloxdLiquidSurface` distribuído compõe cinco termos, um por recurso, num lugar só: o corpo de profundidade (`SHALLOW_ALPHA`→`DEEP_ALPHA` pela espessura) → a mistura uniforme de rasante → com `SPARKLES` os texels fixos **somam** opacidade (`+ glint.x · TEXEL_GLINT · TEXEL_GLINT_ALPHA` — texels que cintilam leem como luz *sobre* a superfície, não como um adesivo por baixo, W8) → com `BLOXD_SCENE_DEPTH` a espuma da margem a **maximiza** (`max(alpha, foam · FOAM_OPACITY)` — espuma nunca é translúcida, W11) → e só então o piso estrito e o clamp. Somar e depois maximizar, nunca misturas aninhadas: cada recurso contribui exatamente um termo e pode ser desligado sem tocar nos outros.

<!-- @rownew -->
| `TEXEL_GLINT_SHARE` / `TEXEL_GLINT_FOCUS` / `TEXEL_GLINT_ALPHA` | 0.3 / 450 / 0.6 | 0.15–0.5 / 300–700 / 0.3–0.8 | texels esparsos em realce / a largura deles / a opacidade que somam |