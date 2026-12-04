# O sol e a lua

> API alvo: 5 · Tipo: referência técnica
`bloxdSunDirection()` lê um buffer com a direção do sol, atualizado somente quando o tipo de skybox muda. O critério decisivo não é se o céu mostra um sol, mas **se o skybox é do tipo `earth`**.

| Skybox | `bloxdSunDirection()` |
|---|---|
| `default` (céu procedural) | Diferente de zero (valores padrão abaixo) |
| `gloomy` / `interstellar` / `space_*` (texturas de cubo) | **Sempre (0,0,0)** |

Quando `bloxdSunDirection()` retorna um vetor diferente de zero, a direção da lua é `-bloxdSunDirection()` (o motor a posiciona exatamente no sentido oposto ao sol). Se retorna zero, esta função não informa a direção real da lua. A noite é determinada pela altura do sol: a lua está acima do horizonte quando `bloxdSunDirection().y < 0` (o sol está abaixo do horizonte). Nos mundos padrão, o sol é estático e a lua também; ela só se move em mundos que implementam um ciclo dia/noite.

A direção do sol em mundos padrão é cerca de `(-0.56, 0.81, -0.18)` (vetor unitário calculado a partir de `inclination` = −0.2 / `azimuth` = 0.55, estático). Uma referência útil para estimar a direção dos reflexos durante os testes dos packs.

O motor não inclui um ciclo dia/noite. `inclination` permanece estático; mundos que implementam um ciclo dinâmico atualizam esse valor na lógica do jogo. `bloxdSunDirection()` reflete cada atualização.

A iluminação direcional do terreno se limita a duas fontes criadas no início da cena. Sua **direção e intensidade permanecem constantes durante o dia e a noite**. Em outras palavras, o brilho do terreno não varia com o horário; a aparência diurna ou noturna depende apenas do skybox e de `bloxdSunDirection()`. Por isso, pacotes que escurecem o terreno à noite precisam estimar o horário a partir de `bloxdSunDirection()`, como na técnica `sunPresent` de [Projetando looks noturnos](../guides/night.md).

## Como o motor os desenha (e por isso os pacotes repintam)

O sol, a lua e as estrelas **não têm hooks** — "skyboxes e o sol, a lua e as estrelas não usam hooks" é o texto do próprio cabeçalho. O que o motor desenha, visto do pipeline de céu do renderer:

| Corpo | O que é | Tamanho angular |
|---|---|---|
| Sol | um plano billboard de 1×1 voltado para a câmera, escalado a 12% da própria distância, com a textura `dayNight/sun.png` (8×8: um quadrado branco com borda amarela) | `2 × atan(0.06)` ≈ **6.9°** de largura |
| Lua | a mesma construção a 10%, com a textura `dayNight/moon.png` (8×8: um quadrado pálido de dois tons) | `2 × atan(0.05)` ≈ **5.7°** de largura |
| Estrelas | um cubemap de luminância (`dayNight/stars_*.png`) numa caixa grande, misturado aditivamente | o céu inteiro |

O posicionamento é exatamente `bloxdSunDirection()` para o sol e a sua negação para a lua (calculado a partir do mesmo `inclination`/`azimuth`/`up` do skybox, ou de um `sunPosition` explícito quando o mundo define um), colocado a 80% do far plane da câmera e ignorando a névoa. As opacidades deles vêm das configurações dia/noite do jogo — os mesmos valores que o seu hook Sky recebe como `sky.sunOpacity` / `moonOpacity` / `starOpacity` (0 quando o corpo está oculto, senão limitados a 0–1).

A ordem de desenho sobre a sua cor de céu, segundo o comentário de `BloxdSkyIn`: **névoa, depois as estrelas do ciclo dia/noite, depois o sol e a lua dele**. Assim, uma pintura de `bloxdSkyLight` sempre fica *por baixo* da névoa do jogo, enquanto os billboards ficam *por cima* — um substituto fiel precisa conviver com um sol enevoado perto do horizonte.

### O pipeline de cobertura

`bloxdSetCloudCover(cover)` — chamável apenas do hook Sky — é a ponte entre a sua pintura e os corpos nativos. Por pixel de céu ela registra uma cobertura de 0 (limpo, o padrão) a 1 (totalmente coberto); a última chamada prevalece. O motor então desenha as estrelas, o sol e a lua *"pela fração que ficar livre"* (`1 − cover`): cover 1 esconde os três atrás do que você pintou — nuvens, um horizonte, um planeta ou o sol substituto de [Receitas de céu, sol e lua](../recipes/sky.md). Através de `bloxdSky` a chamada não faz nada, e só o hook Sky consegue alcançá-la.

Duas consequências que vale a pena conhecer:

- **A cobertura é por pixel, não por corpo.** Você não pode ocultar o sol e manter as estrelas no mesmo pixel; os três atenuam juntos.
- **Os billboards não recebem névoa** (`applyFog` desligado, desenhados depois do passe de névoa), enquanto o seu substituto recebe. Um sol pintado se dissolve na bruma do horizonte onde o nativo teria continuado nítido.

### O disco solar do próprio céu da Terra

À parte do billboard, o espalhamento estilo Preetham de `bloxdDefaultSkyLight` tem um pequeno disco solar embutido na cor do céu (cerca de 0.53° — do tamanho de um sol realista, não de um billboard), mais o brilho rayleigh/mie ao redor da direção do sol. Por fazer parte da cor, `bloxdSky(direction)` **o inclui** (junto com qualquer coisa que o seu hook pinte), enquanto o sol e a lua em billboard, as estrelas e a névoa ficam de fora. Sobrescrever `colour` partindo de `bloxdDefaultSkyLight(sky)` o mantém; pintar do zero o perde.

## R-A. Luz da lua

Adiciona iluminação difusa de Lambert em tom branco-azulado e um leve brilho especular apenas enquanto a lua está acima do horizonte. Nos mundos padrão, em que o sol permanece estático, `moonUp` é 0 e nada acontece. **O efeito de luz lunar só é ativado em mundos que implementam um ciclo dia/noite.**

```wgsl
fn bloxdTerrainLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(s, l);
    if (bloxdLit()) {
        // A lua fica na direção oposta ao sol apenas quando o vetor solar não é zero.
        let moonDir = -bloxdSunDirection();
        let moonUp  = smoothstep(0.0, 0.15, moonDir.y);
        if (moonUp > 0.0) {
            let n     = normalize(l.normal);
            let diff  = max(0.0, dot(n, moonDir));
            let view  = normalize(bloxdEyePosition() - l.position);
            let halfV = normalize(moonDir + view);
            let spec  = pow(max(0.0, dot(n, halfV)), 48.0) * 0.25;
            out.colour += vec3f(0.10, 0.14, 0.24) * (diff * 0.6 + spec) * moonUp;
        }
    }
    return out;
}
```

## Relacionado

- [Receitas de céu, sol e lua](../recipes/sky.md) — ocultar-e-repintar os corpos nativos, formas, estrelas, entardeceres
- [Receitas de nuvens](../recipes/clouds.md) — a textura de nuvens e nuvens guiadas por cobertura
- [O hook Sky](../api/hooks.md) · [BloxdSkyIn](../api/structures.md) · [bloxdSetCloudCover](../api/functions.md#bloxdsetcloudcover)
