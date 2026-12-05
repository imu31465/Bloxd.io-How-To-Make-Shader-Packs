# Pré-processador

> API alvo: 5 · Estado: Analyzed (restaurado do validador em produção)

A compilação condicional suporta apenas `#define NAME` (sem valor) / `#ifdef` / `#ifndef` / `#else` / `#endif`. O `#` vai no início da linha (dentro de funções tudo bem). A correspondência de nomes de flags não distingue maiúsculas de minúsculas; um nome errado em `#ifdef` faz a mensagem de erro listar o conjunto oficial.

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

## Macros definidas (3)

| Macro | Definida em | Uso típico |
|---|---|---|
| `BLOXD_STRICT` | variantes de jogo strict (strict.terrain / strict.liquid / strict.model) | `#ifndef BLOXD_STRICT` em volta de hooks vertex inteiros e de `discard` |
| `BLOXD_ALPHA` | variantes onde `BloxdSurface.alpha` existe — todo liquid + terrain/model não strict | envolver código que toca alpha |
| `BLOXD_SCENE_DEPTH` | todas as variantes liquid | envolver chamadas a `bloxdOpaqueBehind()` |

## Matriz de macros × variantes

| Variante | `BLOXD_STRICT` | `BLOXD_ALPHA` | `BLOXD_SCENE_DEPTH` |
|---|---|---|---|
| `allow.terrain` | – | ✓ | – |
| `allow.liquid` | – | ✓ | ✓ |
| `allow.model` | – | ✓ | – |
| `allow.sky` | – | ✓ | – |
| `strict.terrain` | ✓ | – | – |
| `strict.liquid` | ✓ | ✓ | ✓ |
| `strict.model` | ✓ | – | – |
| `strict.sky` | ✓ | – | – |

As diferenças terrain / liquid / model / sky são **programas separados, não macros** — `#ifdef BLOXD_TERRAIN` não existe.

## Macros removidas

- **`BLOXD_LIGHTING`** — removida na v5. O estado de iluminação é uma questão de tempo de execução para [`bloxdLit()`](lighting.md#bloxdlit--a-porta), não um ramo de compilação. Usá-la faz a validação falhar com:

> *"BLOXD_LIGHTING was removed in apiVersion 5; test bloxdLit() in code instead."*

Padrão de migração da v4:

```wgsl
// v4 (fails validation on v5)
#ifdef BLOXD_LIGHTING
fn bloxdTerrainLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight { ... }
#endif

// v5 (migrated)
fn bloxdTerrainLight(surface: BloxdSurface, light: BloxdLightIn) -> BloxdLight {
    if (!bloxdLit()) { return bloxdDefaultLight(surface, light); }
    // ... lighting-enabled processing
}
```

## Exemplo

```wgsl
fn bloxdTerrainSurface(s: BloxdSurfaceIn) -> BloxdSurface {
    var out = bloxdDefaultSurface(s);
    out.colour = out.colour * vec3f(1.0, 0.9, 0.8);
    #ifdef BLOXD_ALPHA                          // terrain has alpha only in allow
    out.alpha = s.alpha;
    #endif
    return out;
}

#ifndef BLOXD_STRICT                            // vertex hooks always need this guard
fn bloxdTerrainVertex(v: BloxdVertexIn) -> BloxdVertex {
    var out = bloxdDefaultVertex(v);
    out.position.y += sin(bloxdSeconds()) * 0.05;
    return out;
}
#endif
```

## As macros moldam as structs

- `BloxdSurface.alpha` existe apenas dentro de `#ifdef BLOXD_ALPHA`
- `bloxdOpaqueBehind()` só pode ser chamada dentro de `#ifdef BLOXD_SCENE_DEPTH`

Veja [Estruturas](structures.md#campos-condicionais--macros).

## Relacionados

- [Primeiros passos: Variantes](../getting-started/variants.md) · [Interior do motor: Validação de shaders](../internals/shader-validation.md)
