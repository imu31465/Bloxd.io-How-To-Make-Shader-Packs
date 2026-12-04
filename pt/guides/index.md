# Guias

Esta seção explica como os shader packs funcionam e os conceitos por trás deles. Para conhecer seus limites, consulte [O que pacotes de shaders podem e não podem fazer](constraints.md). Os exemplos de código organizados por objetivo estão em [Receitas](../recipes/).

## Mapa

| Página | Conteúdo |
|---|---|
| [Arquitetura do pack](architecture.md) | interruptores de recurso, divisão das fontes, a entrega surface→light, um pipeline para muitos materiais |
| [Como funciona a iluminação](lighting.md) | o que a iluminação padrão do motor faz, e até onde você pode reconstruí-la |
| [Sombras](shadows.md) | skyLight como um mapa de sombras por voxel; a inversão do lift |
| [Fazendo a água parecer natural](water.md) | a receita integrada de água e a realidade submarina de 3 camadas (o sistema completo: [Receitas de água](../recipes/water.md)) |
| [Projetando looks noturnos](night.md) | o problema de "sombras escuras mas superfícies brilhantes" |
| [Modelos e texturas](models.md) | o que o programa Model desenha e lê |
| [Realismo: duas escolas](realism.md) | as escolas aditiva e de reiluminação total |
| [O que pacotes de shaders podem e não podem fazer](constraints.md) | o mapa de capacidades: alcançável, inalcançável, condicional, e o porquê |
| [Desempenho](performance.md) | tabela de custos e orientação prática |
| [Lista de verificação de testes no jogo](testing.md) | a lista de verificação de pré-lançamento |
| [Combinando com pacotes de texturas](combinations.md) | pareamento com pacotes de texturas |
| [Dicas de depuração](debugging.md) | diagnóstico de sintoma → causa |

> API alvo: 5
