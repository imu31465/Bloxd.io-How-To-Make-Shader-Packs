# Caixa de ferramentas matemática

> API alvo: 5 · Estado: Verified (portado para a API atual — reverificação no dispositivo recomendada)
```wgsl
// Smooth quantization of 0..1 (n steps)
fn pack_bands(x: f32, n: f32) -> f32 { return floor(x * n) / n; }

// 2-level threshold (toon shadow): ±0.02 around the threshold makes steps
// let shadow = smoothstep(0.35, 0.37, level);

// 3-level toon
// let b1 = smoothstep(0.20, 0.24, level);
// let b2 = smoothstep(0.55, 0.59, level);
// let toon = 0.45 + 0.05 * b1 + 0.5 * b2;

// Luma (BT.601)
fn pack_luma(c: vec3f) -> f32 { return dot(c, vec3f(0.299, 0.587, 0.114)); }

// Smooth pulse
fn pack_pulse(d: f32, radius: f32) -> f32 {
    return pow(clamp(1.0 - d / radius, 0.0, 1.0), 2.0);
}

// Triangle wave (0..1..0)
fn pack_triangle(x: f32) -> f32 { return abs(fract(x) * 2.0 - 1.0); }

// Seconds → "slow phase" (for effects that ignore the 3600 s wrap)
// let phase = t * 0.15;
```

## Aleatório estável e ruído

O motor traz oito funções de ruído ([Funções](../api/functions.md)) que leem a textura de ruído dele. Duas situações ainda pedem hash e ruído **do lado do pacote**: você quer uma escala que o período de 256 da textura não cobre direito, ou — o motivo usual — você precisa dos *mesmos* valores aleatórios alimentando vários efeitos (o texel que ganha realce é o mesmo texel que ganha espuma). Estes são os blocos de construção do pacote de referência, toda a matemática validada do lado do pacote:

### Hash without Sine (2D, um valor)

O hash de Dave Hoskins ([shadertoy.com/view/4djSRW](https://www.shadertoy.com/view/4djSRW)). Sem trigonometria, então ele mantém as propriedades em coordenadas grandes — o hash clássico `fract(sin(dot(...)))` as perde.

```wgsl
// One random value in 0-1 per 2D point.
fn pack_hash2(cell: vec2f) -> f32 {
    var p3 = fract(cell.xyx * 0.1031);
    p3 = p3 + dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
}
```

### PCG3D (3D, três valores)

De Jarzynski e Olano, *Hash Functions for GPU Rendering* (JCGT 2020). Três valores aleatórios por **célula** de número inteiro — o cavalo de batalha para "este texel escolhe o próprio comportamento": fração de realce, fase de ciclo, grão de espuma. Alimente-o com células *inteiras* (`vec3i`); o bitcast é toda a graça.

```wgsl
fn pack_hashCell(cell: vec3i) -> vec3f {
    var v = bitcast<vec3u>(cell) * 1664525 + 1013904223;
    v.x += v.y * v.z;
    v.y += v.z * v.x;
    v.z += v.x * v.y;
    v ^= v >> vec3u(16);
    v.x += v.y * v.z;
    v.y += v.z * v.x;
    v.z += v.x * v.y;
    return vec3f(v >> vec3u(8)) / 16777216.0;
}
```

A última linha é o idioma de bits que transforma um hash num número: `v >> vec3u(8)` mantém os 24 bits superiores de cada canal (dispersão suficiente, já em avalanche), e `/ 16777216.0` — isto é, ÷2²⁴ — os mapeia para 0–1.

### Um hash, muitos fluxos: células com sal

Os três aleatórios de uma chamada de `hashCell` são independentes *entre si*, mas dois efeitos que façam hash da **mesma célula** receberiam *os mesmos* três valores — o texel que cintila espumaria sempre no mesmo instante. A solução é o idioma de sal do pacote de referência: dê a cada efeito seu próprio deslocamento fixo e faça hash da célula salgada. **Uma função de hash, quantos fluxos aleatórios independentes precisar:**

```wgsl
let glint = pack_hashCell(texel + vec3i(5, 0, 37));      // cintilâncias do texel da água
let foam  = pack_hashCell(texel + vec3i(0, 77, 0));      // grão da espuma da margem
let white = pack_hashCell(texel + vec3i(0, 1048576, 0)).x; // um 4.º valor para o gelo
```

Qualquer **deslocamento inteiro distinto** dá um fluxo decorrelacionado: PCG3D é um hash de permutação, então entradas inteiras diferentes entram em avalanche de forma independente — a referência sala com deslocamentos pequenos (5, 0, 37) e (0, 77, 0) com a mesma tranquilidade que com um distante. Um deslocamento distante como (0, 1048576, 0) ("um texel bem acima") é por garantia: nunca colide com uma célula vizinha real que outro efeito pudesse hashear, e lê-se como deliberado no código-fonte. O que você *não* deve fazer é reutilizar um sal para dois efeitos — essa é exatamente a colisão que o idioma existe para prevenir.

### Ruído de valores e o seu gradiente analítico

O ruído de valores interpola os quatro hashes dos cantos de uma célula. Com o easing **quíntico**, a interpolação é duas vezes diferenciável e a derivada é exata, então a inclinação do ruído sai dos mesmos quatro hashes — sem diferenciação finita, sem leituras de textura extras. As trincas `(value, d/dx, d/dy)` são o que inclina a água ([Receitas de água](water.md)) e deforma domínios de vagas.

```wgsl
// One random value in 0-1 per 2D point.
fn pack_hash2(cell: vec2f) -> f32 {
    var p3 = fract(cell.xyx * 0.1031);
    p3 = p3 + dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
}

// Value noise in 0-1, cubic ease (smooth enough for looks).
fn pack_valueNoise(position: vec2f) -> f32 {
    let i = floor(position);
    let f = fract(position);
    let w = f * f * (3.0 - 2.0 * f);
    let a = pack_hash2(i);
    let b = pack_hash2(i + vec2f(1.0, 0.0));
    let c = pack_hash2(i + vec2f(0.0, 1.0));
    let d = pack_hash2(i + vec2f(1.0, 1.0));
    return mix(mix(a, b, w.x), mix(c, d, w.x), w.y);
}

// Value noise with quintic easing plus its exact slope: (value, d/dx, d/dy).
// Bilinear form: a + (b-a)wx + (c-a)wy + k·wx·wy, k = a-b-c+d, so
// d/dx = w'x·(b - a + k·wy) and d/dy = w'y·(c - a + k·wx).
fn pack_valueNoiseSlope(position: vec2f) -> vec3f {
    let i = floor(position);
    let f = fract(position);
    let w = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
    let dw = 30.0 * f * f * (f * (f - 2.0) + 1.0);
    let a = pack_hash2(i);
    let b = pack_hash2(i + vec2f(1.0, 0.0));
    let c = pack_hash2(i + vec2f(0.0, 1.0));
    let d = pack_hash2(i + vec2f(1.0, 1.0));
    let k = a - b - c + d;
    let value = a + (b - a) * w.x + (c - a) * w.y + k * w.x * w.y;
    return vec3f(value, dw * vec2f(b - a + k * w.y, c - a + k * w.x));
}
```

O `bloxdValueNoise2dSlope` do motor dá a mesma forma `(value, slope)` a partir da textura de ruído — prefira-o quando o período de 256 e a quantização dele lhe servirem; faça o seu (como acima) quando vários efeitos precisarem compartilhar um único hash, ou quando você precisar de escala arbitrária. A **deformação de domínio** — deslocar o ponto de amostragem pela inclinação de outro ruído antes de avaliar — transforma faixas retas em faixas errantes; exemplos trabalhados em [Receitas de água W2](water.md).

## select(): o operador ternário que o WGSL não tem

O WGSL **não tem operador `?:`**. Todo "este valor depende de uma condição" é um `select()`, e a ordem dos argumentos é o bug clássico — **o valor falso vem primeiro**:

```wgsl
select(falseValue, trueValue, condition)   // = condition ? trueValue : falseValue
```

```wgsl
// A direção do sol, ou a da lua à noite (exatamente oposta) — sem ramo.
let halfway = toEye + select(sun, -sun, moon);
```

A forma escalar substitui um ternário. A **forma vetorial é uma seleção por componente**, e é aí que ela se paga:

```wgsl
// Cada eixo avança com seu próprio sinal — uma linha para quatro combinações de ramos.
let forward = delta > vec2f(0.0);                    // vec2<bool>
let texelStep = select(vec2f(-1.0), vec2f(1.0), forward);
// texelStep.x = delta.x > 0 ? 1 : -1, independente de texelStep.y
```

Esse é o passo de uma marcha texel a texel ([Receitas de nuvens C7](clouds.md)): cruzar a próxima aresta em x ou em z, cada eixo decidindo por si. Em GLSL você escreveria dois ternários ou uma cadeia de ifs; `select` resolve o vetor inteiro numa expressão. Mais formas do pacote de referência:

```wgsl
select(through, depth, top)        // face de cima ? queda até o fundo : ao longo do raio
select(0.0, fade, share < 1.0)     // cobertura de nuvem: 0 exceto nuvem de verdade
select(byDay, byNight, moonward)   // cor do brilho do sol, ou a da lua
select(1.0, unshadowed, smoothstep(0.0, 0.25, facing))  // mistura da cláusula de honestidade
```

**Por que sem ramos importa** não é velocidade (ramos curtos se achatam de qualquer jeito): `select` *lê como um valor*. Uma cor construída de `select`s aninhados é uma expressão por quantidade — nenhum `var` mutado ao longo de uma cadeia de ifs, sem queda, nada fora de ordem — é por isso que o pacote de referência mantém um pipeline inteiro de shading legível. Condições compõem normalmente (`select(a, b, c1 && c2)`).

**Detalhes.** A condição deve ser `bool` (ou `vecN<bool>` do tamanho dos operandos — sem verdade numérica implícita); os dois valores devem ter o mesmo tipo; e não há forma multi-vias — uma escolha entre N valores é uma cadeia de `select` de duas vias, ou um array indexado por um `i32`.

## Onde a matemática arredonda: f32(), i32() e a forma da expressão

Dois fatos do WGSL de ponto flutuante decidem onde um cálculo arredonda, e o pacote de referência comenta ambos de propósito ("only set how the maths rounds" — duas vezes).

**1. Expressões const arredondam uma vez, no fim.** A aritmética entre literais num inicializador `const` avalia-se no AbstractFloat do WGSL — reais ideais — e o resultado é arredondado para f32 uma única vez, onde o valor se materializa. A mesma aritmética sobre **valores de runtime** arredonda **a cada operação**. Por isso `const X = 0.1 * 0.7;` (os reais ideais multiplicados com exatidão, um arredondamento) e `let x = a * 0.7;` com `a` carregando os bits de `f32(0.1)` (ambos os operandos já arredondados, a multiplicação arredonda de novo) podem divergir no último bit. Um `f32(...)` explícito fixa a fronteira — o valor vira float de 32 bits *no cast*, e tudo ao redor é aritmética f32 sem ambiguidade. A referência envolve seus ajustes em casts onde entram em expressões, e comenta a intenção duas vezes — "só decide como a matemática arredonda":

```wgsl
let height = f32(RING_STRENGTH) * 0.04 * (0.6 + 0.4 * f32(WIND_STRENGTH));
let gain = 1.0 + blue * (f32(COOL_GAIN) - 1.0);
```

**2. A aritmética f32 não é associativa.** Duas expressões algebricamente iguais arredondam diferente: a referência calcula o vetor para fora de um anel como `away = world - source` com `source = world + lean * 9.0` — *não* o equivalente `-lean * 9.0` — e anota que a escolha diz respeito só ao arredondamento. Pelo caminho longo, cada subtração acontece entre valores já arredondados como o resto da função.

**Regras práticas.**

- Fixe o arredondamento (`f32(K)` cedo) onde um valor alimenta uma **decisão** — um limiar de `step`/`smoothstep`, uma entrada de hash, uma comparação exata. Ali uma diferença de ULP pode virar um texel; em matemática de cor ela nunca aparece.
- `i32(x)` **trunca em direção a zero** — certo para "quantos texels inteiros" (`i32(ahead)`), errado quando negativos devem arredondar para baixo (`floor` antes).
- Operandos inteiros precisam combinar: a referência escreve `bloxdRenderOffset() * i32(BLOCK_TEXELS)` — `vec3i × i32`, não `vec3i × f32`.

## Ciclos seguros contra wrap no timer horário

`bloxdSeconds()` dá a volta a cada 3600 segundos. Anime direto dele e o seu efeito dá um salto uma vez por hora. A correção: rodar **exatamente um número inteiro de ciclos por hora**, para que a volta caia entre dois ciclos:

```wgsl
// 0-1 through a cycle that repeats floor(cyclesPerHour) times an hour.
fn pack_hourCycle(cyclesPerHour: f32, offset: f32) -> f32 {
    let hour = (bloxdSeconds() % 3600.0) / 3600.0;
    return fract(hour * floor(cyclesPerHour) + offset);
}
// 7-second lapping: pack_hourCycle(3600.0 / 7.0, 0.0)
// Per-texel 5-10 s glint cycle: pack_hourCycle(360.0 + random.x * 360.0, random.y)
```

O `floor` importa: uma contagem de ciclos não inteira deixa um ciclo parcial na fronteira da hora — um salto menor, mas ainda um salto. O deslocamento (um aleatório por texel, digamos) espalha as fases para que nada pisque em uníssono. ([Receitas de animação](animation.md) cobre a própria volta; ciclos que *precisam* ser não inteiros devem ler `bloxdSeconds()` e aceitar a emenda, ou se guiar por `bloxdSunDirection()` quando querem dizer "hora do dia".)

## Luminância: dois padrões, uma decisão

```wgsl
// BT.601 — the older video standard (what most shader examples use)
fn pack_luma601(c: vec3f) -> f32 { return dot(c, vec3f(0.299, 0.587, 0.114)); }
// BT.709 — relative luminance, the perceptually-current one (the reference pack's)
fn pack_luma709(c: vec3f) -> f32 { return dot(c, vec3f(0.2126, 0.7152, 0.0722)); }
```

Para trabalho de saturação e exposição, prefira 709 (é o que "luminância" significa na ciência das cores); 601 serve para qualquer coisa que só precise de "mais ou menos quão claro". A diferença é pequena, mas sistemática — escolha um por pacote para que as suas gradações não discordem entre si.

## Canal de pico

```wgsl
fn pack_peak(c: vec3f) -> f32 { return max(c.r, max(c.g, c.b)); }
```

O canal mais claro. Use-o (não a luma) onde quer que a pergunta seja *"isto pode clarear sem estourar?"* — pisos de opacidade, clareamento (`mix(colour, vec3f(pack_peak(colour)), amount)` dessatura *rumo ao* pico dele, lendo-se como pálido em vez de branco) e o soft clip abaixo.

## Soft clip: passar de 1 suavemente mantendo o matiz

Um `clamp` duro transforma realces acima de 1 em manchas chapadas de cor. Um soft clip escala a **cor inteira** para baixo conforme o pico dela ultrapassa um joelho, suavizando-a rumo a 1 ao longo de uma hipérbole — assim os canais mantêm as proporções e o matiz sobrevive:

```wgsl
fn pack_peak(c: vec3f) -> f32 { return max(c.r, max(c.g, c.b)); }

fn pack_softClip(colour: vec3f, knee: f32) -> vec3f {
    let top = pack_peak(colour);
    if (top <= knee) {
        return colour;
    }
    let room = 1.0 - knee;
    let squeezed = knee + room * (1.0 - 1.0 / (1.0 + (top - knee) / room));
    return colour * (squeezed / top);
}
```

`knee` 0.85–0.95: onde a suavização começa. Valores bem acima de 1 (um realce de 8) descem para ~1 sem nunca achatar num retângulo branco puro. Esta é a metade "mapeamento de tons" de uma gradação; a metade de saturação/meios-tons está em [Receitas de iluminação](lighting.md).

## Relacionado

- [Funções](../api/functions.md) — as oito funções de ruído do motor
- [Receitas de água](water.md) — inclinações de ruído, deformação e hashes em ação
- [Receitas de gelo](ice.md) — hash por texel e ciclos de trabalho
- [Receitas de animação](animation.md) — a volta dos 3600 s e outros fatos de tempo
