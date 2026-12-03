# Distribuição

> API alvo: 5 · Estado: Verified

## Formato de lançamento

1. Zip com `pack.json` na raiz, dentro dos limites de tamanho ([Estrutura do pacote](pack-structure.md))
2. Verifique que `pack.json` fique na raiz do zip (uma única pasta raiz comum é removida automaticamente)
3. Dê polimento em `name` / `author` / `description` para o lançamento

## A listagem de Shader Packs no jogo

Abra **Shader Packs** a partir da tela de Shader Pack nas configurações para navegar e usar pacotes publicados.

- **Ordenação**: Popular / Updated / Newest
- **Filtros**: Terrain / Water / Sky / Models / Shadows / All Games
- **Pré-visualização**: capturas de tela comparativas antes/depois (cenas Forest / Desert / Water / Night / Cave), taxa de lag, tamanho, número de arquivos, data de atualização
- **Uso**: o botão Use Pack instala um pacote como seu no ato (o jogo cuida do download)
- **Favoritos**: os pacotes que você marca como favoritos aparecem em "My Packs"

### Publicar um pacote (Publish Pack)

Você pode publicar o seu próprio pacote pela mesma tela. As regras principais:

| Item | Limite |
|---|---|
| Tamanho do upload | **512 KB** (o payload JSON incluindo todos os arquivos) |
| Nome do pacote | 3–32 caracteres |
| Descrição | até 300 caracteres |

- Um pacote publicado aparece na listagem imediatamente, e as suas **capturas de tela são geradas automaticamente** (tamanho completo 3840×2160, miniatura 640×360; a geração pode levar alguns minutos e a regeneração acontece no máximo uma vez a cada 30 minutos)
- Uma versão cujas capturas falharam ao ser geradas fica visível apenas para você, até você enviar uma versão corrigida
- **Unlist** remove o pacote da listagem (jogadores que já o usam o conservam)
- Enviar uma nova versão (Upload New Version) também serve para renomear e editar a descrição, tudo pela mesma tela
- Publicar exige sessão iniciada
- Pacotes quebrados por uma atualização do jogo (os que falham na validação após uma mudança de API) ficam ocultos da listagem até o autor enviar uma correção

## Lista de verificação pré-lançamento

- [ ] `apiVersion: 5` (número, não string)
- [ ] Todas as 8 variantes passam na validação (lista de erros vazia na tela do carregador)
- [ ] Verificado visualmente tanto em um jogo allow quanto em um jogo strict
- [ ] Pacotes com animação de vértices / `discard` claramente marcados como somente allow
- [ ] Jogos testados e data anotados nas notas de lançamento (builds mudam)
- [ ] Se for publicar na listagem do jogo, verificado o visual em todas as cenas de captura (Forest / Desert / Water / Night / Cave)

## Depois do lançamento

- Pacotes salvos por jogadores são revalidados automaticamente quando o cabeçalho do motor ou o registro de texturas muda com uma atualização do jogo
- **Pacotes distribuídos como v1–v4 ficam silenciosamente inativos** na v5 (veja [pack.json](manifest.md)) — jogadores só veem a linha de estado, então publique e anuncie uma versão atualizada
- Um pacote publicado na listagem do jogo que uma atualização quebra recebe uma linha de estado avisando os jogadores que ele "parou de funcionar após uma atualização do Bloxd — espere o autor corrigir ou exclua-o" — envie uma correção
- Quando a API for atualizada, siga as etapas de migração do [Histórico de versões](../history/), incremente a versão e lance novamente
