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

Precisa de um **quarto** valor independente da mesma célula? Faça hash de uma célula distante: `pack_hashCell(cell + vec3i(0, 1048576, 0)).x`. O deslocamento é arbitrário, mas precisa ser grande — deslocamentos pequenos correlacionam com o hash base.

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
