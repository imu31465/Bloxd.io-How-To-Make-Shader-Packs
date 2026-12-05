# pack.json (manifesto)

> API alvo: 5 · Estado: Verified

`pack.json` é o manifesto do pacote — exatamente um objeto JSON na raiz do zip.

```json
{
  "apiVersion": 5,
  "name": "My Pack",
  "author": "your name",
  "description": "A warm, calm look.",
  "keepCircleShadows": false
}
```

## Campos

| Campo | Tipo | Obrigatório | Descrição |
|---|---|---|---|
| `apiVersion` | número | obrigatório | Deve ser **exatamente igual a `5`** (`===` estrito). Uma string `"5"` ou qualquer outro tipo falha, e a mensagem mostra sua representação JSON |
| `name` | string | obrigatório | Não vazio depois de aparar espaços. Mostrado na interface de configurações |
| `author` | string | opcional | Pode ser omitido; deve ser uma string se estiver presente |
| `description` | string | opcional | Pode ser omitido; deve ser uma string, não vazia depois de aparar espaços, quando presente |
| `keepCircleShadows` | boolean | opcional | Defina como `true` para manter as sombras circulares tradicionais mesmo em pacotes que usam a API de sombras ([Sombras](../guides/shadows.md)) |

Todos os demais campos são ignorados pelo carregador, sem exceção.

## O menor manifesto que carrega

`apiVersion` mais `name` é tudo o que a validação exige — os campos opcionais são opcionais na prática, não só no esquema. O pack de referência "Ultra" entrega um manifesto de exatamente três campos e 64 bytes:

```json
{ "apiVersion": 5, "name": "Ultra Preset", "author": "Bloxd" }
```

Sem `description` (a interface de configurações simplesmente não mostra nada extra) e sem `keepCircleShadows` — assim, nos jogos que projetam sombras solares de entidades, o uso de `bloxdShadow()` pelo pack faz o motor descartar as sombras circulares sob jogadores e mobs, que é justamente o visual que esse pack procura ([Sombras](../guides/shadows.md)). Cada campo que você omite é um comportamento cujo padrão você aceita; o manifesto mínimo é uma declaração, não um atalho.

## Se a versão não corresponder

O carregador compara `manifest.apiVersion !== 5` de forma estrita e **falha no instante mesmo do carregamento**. Mensagens, verbatim do dicionário i18n em execução:

- `pack.json needs "apiVersion": {{version}}.` — a chave está ausente por completo
- `This pack is shader pack API version {{packVersion}}. Bloxd supports version {{version}}.` — a chave existe, mas não é 5

Pacotes mais antigos salvos anteriormente não lançam exceções; eles resolvem para `{kind: "none", reason: "otherApiVersion"}` e ficam **silenciosamente inativos**. A aba de configurações de pacotes de shaders explica o porquê:

> `This shader pack is for API version {{packVersion}}, so it won't run. Load a version {{version}} pack to replace it.`

Para migrar a partir de v1–v4, veja o [Histórico de versões](../history/).
