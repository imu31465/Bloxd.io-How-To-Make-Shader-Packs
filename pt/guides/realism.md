# Realismo: duas escolas

> API alvo: 5 · Tipo: referência técnica

**Escola A: retoques aditivos (a partir de defaultLight)** — usa `engineColour` (cor terminada) como base e soma brilho quente ou rim. Fácil e seguro, mas o modelo de iluminação continua sendo o padrão.

**Escola B: reiluminação total (a partir de s.colour)** — descarta `l.engineColour` e reconstrói a iluminação a partir de `s.colour` (albedo) e dos materiais crus de LightIn. O caminho real para o realismo. Quatro regras:

1. **Reaplique a névoa**: o hook light roda pós-névoa; aplique `mix(l.fogColour, col, (1.0 - l.fogAlpha))` você mesmo (R9.10). Com névoa densa demais, ponha um piso com `min(l.fogAlpha, 0.70)`. Inversamente, misturar mais cor de névoa sobre pacotes baseados em engineColour gera névoa dupla rumo a uma distância branca
2. **Fallback unlit**: passe para `defaultLight` fora de `#ifdef BLOXD_LIGHTING`
3. **Proteja funções compartilhadas inteiras**: envolva em `#ifdef BLOXD_LIGHTING`, como funções completas, as funções compartilhadas que tomam `BloxdLightIn` (proteger só os pontos de chamada não basta)
4. **Quando não há direção do sol**: se `bloxdSunDirection()` for zero, não calcule especular direcional. `l.directional` é um escalar de quantidade de luz, não um vetor de direção, então não consegue restaurar a direção do brilho. Troque para um ambiente fraco sem direção conforme necessário. A direção da lua está disponível via `-bloxdSunDirection()` (só se move em mundos com ciclo dia/noite — [O sol e a lua](../internals/sun-and-moon.md))

## Escola S: o céu

O céu é uma escola à parte porque a tela dele é diferente: `bloxdSkyLight` pinta uma cor por pixel, e o motor compõe por cima a névoa, as estrelas e os billboards de sol e lua. Realismo ali significa três compromissos — repintar o horizonte com lógica atmosférica, substituir ou ocultar os corpos quadrados em billboard atrás de `bloxdSetCloudCover`, e pintar nuvens a partir de uma textura de nuvens gerada que os hooks de light também leem, para que as sombras do terreno concordem com o céu. Os manuais completos com código funcional estão em [Receitas de céu, sol e lua](../recipes/sky.md) e [Receitas de nuvens](../recipes/clouds.md); os fatos do lado do motor (tamanhos, ordem de desenho, o pipeline de cobertura) estão em [O sol e a lua](../internals/sun-and-moon.md).
