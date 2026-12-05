# Receitas de água

> API alvo: 5 · Estado: Analyzed (técnicas extraídas do pacote de referência "Ultra", `preset_ultra`; cada bloco de código passa em um validador WGSL nas 8 variantes — ainda não verificado no dispositivo)

Tudo nesta página é **renderização pseudo**: esta API não consegue amostrar a cor da cena, então não há reflexo em espaço de tela nem refração. O que um pacote *pode* fazer é construir uma superfície em movimento a partir de ondas em camadas com **gradientes analíticos**, espelhar uma cor de céu privada ao longo do raio refletido, colocar **realces estáveis em texels fixos** e — onde alcança a leitura de profundidade exclusiva de líquidos `bloxdOpaqueBehind()` — assentar **espuma de margem ao longo da beira da água**. O básico (fresnel, um trem de ondas, um primeiro realce) está em [Fazendo a água parecer natural](../guides/water.md); efeitos simples de lago inteiro estão em [Receitas de líquidos](liquids.md). Esta página é o sistema completo.

O pacote de referência divide a água dele por vários arquivos-fonte (`waves.wgsl` para a superfície, `water.wgsl` para o sombreamento, `foam.wgsl` para a margem). Essa divisão existe apenas em tempo de autoria — veja [Arquitetura do pacote](../guides/architecture.md) para saber como a divisão em módulos se relaciona com o pacote em arquivo único que o loader lê.

## O sistema de camadas num relance

| Camada | Escala | Velocidade | Alimenta | Peso de inclinação |
|---|---|---|---|---|
| **Ondas** (4 vagas + 2 ondulações finas) | 0.85–24 rad/bloco | ×1 fluxo | realces, brilho de crista, cristas brancas, espuma lambendo a margem | o mais forte |
| **Rough** | 0.07 | muito lenta | onde ondulações e cristas brancas se aglomeram (rajadas) | — |
| **Drift** | 0.55 | lenta | manchas de espuma de deriva | médio |
| **Chop** | 2.4 | rápida | grão da espuma, inclinação fina das ondulações | fino |

Cada camada é uma chamada do mesmo ruído de valores com gradiente analítico (ou da soma de ondas), então a superfície inteira custa um punhado de avaliações de hash por fragmento — nenhuma leitura de textura.

## W1. Hash, ruído de valores e o seu gradiente analítico

**O que ela alcança.** Ruído 2D suave *e* a sua inclinação exata, a partir de quatro valores de hash — a inclinação é o que inclina a água mais tarde, então nunca diferenciamos o ruído numericamente.

**Princípio matemático.** Um hash dá um valor aleatório mas estável por célula inteira (o *Hash without Sine* de Dave Hoskins — sem trigonometria, logo sem perda de precisão em coordenadas grandes). O ruído de valores então interpola os quatro hashes dos cantos de uma célula. Com o easing **quíntico** `w(f) = f³(f(6f−15)+10)` a interpolação é duas vezes diferenciável, e a sua derivada `w'(f) = 30f²(f(f−2)+1)` é exata — então o gradiente do ruído sai dos mesmos quatro hashes de graça. Isto é o equivalente, do lado do pacote, do `bloxdValueNoise2dSlope` do motor (que lê a textura de ruído e repete a cada 256): faça o seu próprio quando quiser a sua própria escala, ou o *mesmo* hash alimentando vários efeitos.

```wgsl
// Dave Hoskins' Hash without Sine (https://www.shadertoy.com/view/4djSRW).
// One random value in 0-1 per 2D point; stable, no trig.
fn pack_hash2(cell: vec2f) -> f32 {
    var p3 = fract(cell.xyx * 0.1031);
    p3 = p3 + dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
}

// Value noise in 0-1 between hash values at whole points (cubic ease).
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
// The bilinear form a + (b-a)wx + (c-a)wy + k·wx·wy differentiates cleanly:
// d/dx = w'x·(b - a + k·wy),  d/dy = w'y·(c - a + k·wx),  k = a-b-c+d.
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

// A cheap tour: ripples from the slope alone.
fn bloxdLiquidSurface(s: BloxdSurfaceIn) -> BloxdSurface {
    var out = bloxdDefaultSurface(s);
    let world = bloxdWorldPosition(s.position);
    let t = bloxdSeconds();
    let n = pack_valueNoiseSlope(world.xz * 2.4 + vec2f(t * 0.7, t * 0.45));
    // A flat top face tilts by the noise's slope; sides stay as they are.
    if (normalize(s.normal).y >= 0.5) {
        out.colour = out.colour * (0.9 + 0.2 * n.x);
    }
    return out;
}
```

**Hooks.** Surface ou light — os auxiliares são matemática pura, chamáveis em qualquer lugar (incluindo a geração da textura de nuvens, que proíbe acessores mas não aritmética).

**Falhas e correções.** Vincos de grade visíveis significam que o easing perdeu a suavidade — você voltou ao `w` cúbico mas ainda lê a inclinação; use o par quíntico acima. Ruído que *escorrega* quando você voa para longe do spawn significa que você fez hash de posições de render — converta primeiro com `bloxdWorldPosition()`.

## W2. Vagas viajantes, deformadas para que nenhuma crista corra reta

**O que ela alcança.** Quatro trens de vagas em torno de uma única direção de vento mais duas ondulações finas, cada uma um seno viajante cuja **inclinação ao longo de x e z de mundo é analítica** — e o domínio do padrão inteiro deformado por ruído, para que as cristas se curvem e vaguem em vez de ditar linhas retas até o horizonte.

**Princípio matemático.** Uma onda é `sin(dot(world, heading)·frequency + t·speed)·height`; derivar a fase dá o vetor de inclinação `heading·cos(phase)·height·frequency`, que a função devolve junto com a altura. Somar trens em várias frequências e direções constrói um padrão de interferência. A **deformação de domínio** desloca o ponto de amostragem pela *perpendicular da própria inclinação de um ruído lento* (`vec2f(-s.y, s.x)`) antes de avaliar as ondas, então as cristas se curvam com o ruído; somar o vento vezes o tempo faz o campo inteiro correr a favor do vento.

```wgsl
fn pack_hash2(cell: vec2f) -> f32 {
    var p3 = fract(cell.xyx * 0.1031);
    p3 = p3 + dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
}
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

// One travelling sine wave: returns (height, slope along x, slope along z).
fn pack_wave(world: vec2f, time: f32, heading: vec2f, frequency: f32,
    speed: f32, height: f32) -> vec3f {
    let phase = dot(world, heading) * frequency + time * speed;
    return vec3f(sin(phase) * height,
        heading * (cos(phase) * height * frequency));
}

const packWindAngle = 45.0;   // degrees from +x towards +z
const packFlowSpeed = 1.5;    // blocks a second the swells stream downwind
const packWaveSpeed = 0.65;   // overall animation rate

// Four swells around the wind, two fine ripples, on a warped, streaming domain.
// `bend` (a slow noise slope) curves the field; the warp uses its perpendicular.
fn pack_waveSum(world: vec2f, time: f32, bend: vec2f) -> vec3f {
    let wind = vec2f(cos(radians(packWindAngle)), sin(radians(packWindAngle)));
    let t = time * packWaveSpeed;
    let swirl = pack_valueNoiseSlope(world * 0.28 + vec2f(t * 0.035, t * 0.03)).yz;
    let warp = vec2f(-swirl.y, swirl.x) * 0.84;
    let bent = vec2f(-bend.y, bend.x) * 2.5;
    let warped = world + warp * 1.1 + bent + wind * (t * 0.035);
    let flowing = warped + wind * (packFlowSpeed * time);
    var w = pack_wave(flowing, t, wind, 1.4, 1.35, 0.38)
        + pack_wave(flowing, t, normalize(wind + vec2f(0.32, -0.38)), 2.2, 1.7, 0.26)
        + pack_wave(flowing, t, normalize(wind + vec2f(-0.5, 0.22)), 3.5, 2.2, 0.16)
        + pack_wave(flowing, t, vec2f(-wind.y, wind.x), 0.85, 0.75, 0.10);
    w = w + pack_wave(warped, t, vec2f(0.1, 0.99), 17.5, 6.0, 0.02)
        + pack_wave(warped, t, vec2f(-0.34, 0.94), 24.0, 7.5, 0.012);
    return w;
}

fn bloxdLiquidSurface(s: BloxdSurfaceIn) -> BloxdSurface {
    var out = bloxdDefaultSurface(s);
    if (normalize(s.normal).y >= 0.5) {
        let world = bloxdWorldPosition(s.position).xz;
        let w = pack_waveSum(world, bloxdSeconds() % 3600.0, vec2f(0.0));
        out.colour = out.colour * (0.88 + 0.24 * w.x);
    }
    return out;
}
```

**Ajuste.** `packWindAngle` define a direção em torno da qual cada trem se espalha — 0° a 360°. As quatro alturas (0.38 / 0.26 / 0.16 / 0.10 na referência) formam uma série decrescente: continue praticamente cortando pela metade a cada trem ou a interferência vira papa. Frequências 1.4→3.5 espalham as vagas; as duas ondulações a 17.5 / 24 apenas inclinam (W4), então mantenha as alturas delas minúsculas (≤ 0.02) ou a superfície zumbe.

**Falhas e correções.** Linhas de crista retas até o horizonte: a deformação está fraca demais — aumente o par `0.84`/`1.1`, ou alimente `bend` com uma inclinação de ruído de verdade, como W3 faz. Ondas visivelmente *transladando* como uma textura em rolagem: você duplicou a advecção do vento — a referência corre apenas via `flowing`; somar vento a `warped` também duplicaria.

**Desempenho.** Seis senos/cossenos mais uma inclinação de ruído (quatro hashes) por fragmento; sem leituras de textura. Barato o bastante para celular nessa quantidade — desligue os dois trens de ondulação além de ~70 blocos se precisar.

## W3. As quatro camadas: rough, drift e chop ao redor das vagas

**O que ela alcança.** Um struct carregando tudo o que as receitas posteriores precisam: a soma das vagas, mais três camadas de ruído em escalas e velocidades diferentes — *rough* (onde as ondulações se aglomeram), *drift* (manchas lentas de espuma), *chop* (grão fino carregado com as ondas).

**Princípio matemático.** Cada camada é o mesmo `pack_valueNoiseSlope` na sua própria escala, advectada na sua própria velocidade (*drift* mais lenta que as vagas, *chop* carregada *com* elas ao somar `wind × time` ao ponto de amostragem — advecção, não animação). O struct mantém valor e inclinação juntos para que a normal (W4) e as receitas de espuma (W9, W11) leiam uma única avaliação.

```wgsl
fn pack_hash2(cell: vec2f) -> f32 {
    var p3 = fract(cell.xyx * 0.1031);
    p3 = p3 + dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
}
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

// Each vec3f is (value or height, slope along x, slope along z).
struct PackWaterLayers {
    waves: vec3f,
    rough: f32,   // big slow patches where ripples and whitecaps gather
    drift: vec3f, // slow foam blotches
    chop: vec3f,  // fine grain, carried with the swells
}

const packWindAngle = 45.0;
const packFlowSpeed = 1.5;
const packChopFlow = 0.5;   // chop advects at this share of the swell flow

fn pack_layers(world: vec2f, time: f32) -> PackWaterLayers {
    let wind = vec2f(cos(radians(packWindAngle)), sin(radians(packWindAngle)));
    let rough = pack_valueNoiseSlope(world * 0.07
        + vec2f(time * 0.03, -time * 0.02));
    let drift = pack_valueNoiseSlope(world * 0.55
        + vec2f(time * 0.15, -time * 0.11));
    let carried = world + wind * (packFlowSpeed * packChopFlow * time);
    let chop = pack_valueNoiseSlope(carried * 2.4
        + vec2f(time * 0.7, time * 0.45));
    // (The reference puts the swell sum here too; this block shows the layers.)
    return PackWaterLayers(vec3f(0.0), rough.x,
        vec3f(drift.x, drift.yz * 0.55), vec3f(chop.x, chop.yz * 2.4));
}

fn bloxdLiquidSurface(s: BloxdSurfaceIn) -> BloxdSurface {
    var out = bloxdDefaultSurface(s);
    if (normalize(s.normal).y >= 0.5) {
        let world = bloxdWorldPosition(s.position).xz;
        let layers = pack_layers(world, bloxdSeconds() % 3600.0);
        out.colour = out.colour * (0.9 + 0.2 * layers.chop.x);
    }
    return out;
}
```

**Ajuste.** Os multiplicadores de escala (0.07 / 0.55 / 2.4) definem o tamanho das manchas em blocos — manchas *rough* com cerca de 14 blocos de largura, *chop* com cerca de meio bloco. As reescalas de inclinação (`0.55`, `2.4`) desfazem a regra da cadeia do multiplicador de escala, mantendo forças de inclinação comparáveis; mude-as apenas junto com as escalas.

## W4. Normais de ondulação: inclinando a superfície por suas camadas

**O que ela alcança.** A normal da face superior plana, inclinada pelas inclinações somadas das camadas — o passo que transforma alturas em geometria iluminável.

**Princípio matemático.** Para um campo de altura h(x,z), a normal da superfície é `normalize(vec3f(-dh/dx, 1, -dh/dz))`. A referência embute o sinal nos seus pesos de inclinação e soma as inclinações das camadas com forças por camada, escaladas por **rajadas** — o valor da camada *rough* — de modo que o mesmo *chop* fica vivo nas manchas *rough* e calmo entre elas. As laterais (`normal.y < 0.5`) ficam intocadas.

```wgsl
fn pack_hash2(cell: vec2f) -> f32 {
    var p3 = fract(cell.xyx * 0.1031);
    p3 = p3 + dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
}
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
// One travelling sine wave: (height, slope along x, slope along z).
fn pack_wave(world: vec2f, time: f32, heading: vec2f, frequency: f32,
    speed: f32, height: f32) -> vec3f {
    let phase = dot(world, heading) * frequency + time * speed;
    return vec3f(sin(phase) * height,
        heading * (cos(phase) * height * frequency));
}
const packWindAngle = 45.0;
const packFlowSpeed = 1.5;
const packWaveSpeed = 0.65;
const packChopFlow = 0.5;

// Each vec3f is (value or height, slope along x, slope along z).
struct PackWaterLayers {
    waves: vec3f,
    rough: f32,   // big slow patches where ripples and whitecaps gather
    drift: vec3f, // slow foam blotches
    chop: vec3f,  // fine grain, carried with the swells
}

// W2's swell sum: four trains on a warped, streaming domain.
fn pack_waveSum(world: vec2f, time: f32, bend: vec2f) -> vec3f {
    let wind = vec2f(cos(radians(packWindAngle)), sin(radians(packWindAngle)));
    let t = time * packWaveSpeed;
    let swirl = pack_valueNoiseSlope(world * 0.28 + vec2f(t * 0.035, t * 0.03)).yz;
    let warp = vec2f(-swirl.y, swirl.x) * 0.84;
    let bent = vec2f(-bend.y, bend.x) * 2.5;
    let warped = world + warp * 1.1 + bent + wind * (t * 0.035);
    let flowing = warped + wind * (packFlowSpeed * time);
    var w = pack_wave(flowing, t, wind, 1.4, 1.35, 0.38)
        + pack_wave(flowing, t, normalize(wind + vec2f(0.32, -0.38)), 2.2, 1.7, 0.26)
        + pack_wave(flowing, t, normalize(wind + vec2f(-0.5, 0.22)), 3.5, 2.2, 0.16)
        + pack_wave(flowing, t, vec2f(-wind.y, wind.x), 0.85, 0.75, 0.10);
    w = w + pack_wave(warped, t, vec2f(0.1, 0.99), 17.5, 6.0, 0.02)
        + pack_wave(warped, t, vec2f(-0.34, 0.94), 24.0, 7.5, 0.012);
    return w;
}

fn pack_layers(world: vec2f, time: f32) -> PackWaterLayers {
    let wind = vec2f(cos(radians(packWindAngle)), sin(radians(packWindAngle)));
    let rough = pack_valueNoiseSlope(world * 0.07
        + vec2f(time * 0.03, -time * 0.02));
    let drift = pack_valueNoiseSlope(world * 0.55
        + vec2f(time * 0.15, -time * 0.11));
    let carried = world + wind * (packFlowSpeed * packChopFlow * time);
    let chop = pack_valueNoiseSlope(carried * 2.4
        + vec2f(time * 0.7, time * 0.45));
    return PackWaterLayers(vec3f(0.0), rough.x,
        vec3f(drift.x, drift.yz * 0.55), vec3f(chop.x, chop.yz * 2.4));
}

const packWaveTilt = 0.06;    // how far the swells tilt the water
const packDriftTilt = 0.09;   // the drift layer
const packChopTilt = 0.018;   // and the chop

fn pack_rippleNormal(normal: vec3f, layers: PackWaterLayers) -> vec3f {
    if (normal.y < 0.5) {
        return normal;
    }
    let gusts = 0.65 + 0.7 * layers.rough;
    let tilt = (layers.waves.yz * packWaveTilt + layers.chop.yz * packChopTilt)
        * gusts + layers.drift.yz * packDriftTilt;
    return normalize(vec3f(tilt.x, 1.0, tilt.y));
}

fn bloxdLiquidLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(s, l);
    let n = normalize(l.normal);
    if (n.y >= 0.5 && bloxdLit()) {
        let world = bloxdWorldPosition(l.position).xz;
        let time = bloxdSeconds() % 3600.0;
        var layers = pack_layers(world, time);
        layers.waves = pack_waveSum(world, time, vec2f(layers.rough * 0.3));
        let rippled = pack_rippleNormal(n, layers);
        // A cheap use of the tilted normal: shade by how much it faces up.
        out.colour *= 0.82 + 0.36 * rippled.y;
    }
    return out;
}
```

**Ajuste.** Os três pesos de inclinação são o botão do visual *inteiro*: `packWaveTilt` 0.03–0.10 lê-se como calmo a levemente ventoso; além de 0.15 os realces (W7) se quebram em ruído. A faixa de rajadas `0.65 + 0.7·rough` vai de calmo 0.65 a vivo 1.35.

**Falhas e correções.** Direção das ondas e rastro do realce desalinhados: você deformou o domínio mas não os realces, ou mudou `packWindAngle` em um único lugar — o vento precisa ser a mesma constante em todo lugar. "Estática" cintilante que não se move com a água: você construiu a normal a partir de *valores* (por diferenças) em vez de inclinações — volte ao gradiente analítico de W1.

## W5. Anéis que se espalham

**O que ela alcança.** Ondulações concêntricas se expandindo de algumas fontes que elas mesmas vagam — gotas de chuva, ou peixes, sem os peixes.

**Princípio matemático.** Um anel é `sin(radius·3.5 − time·4.2) · exp(−radius·0.35)`: um seno viajando para fora, amortecido pela distância. Cada fonte fica em `world + lean·9`, onde `lean` é — de novo — a *inclinação* de um ruído lento, então o ponto de emissão deriva. A contribuição do anel para a superfície é radial: a inclinação ao longo do raio `normalize(world − source)` vezes a derivada do anel; a soma sobre as três fontes é acrescentada à normal de ondulação (W4) dentro do hook de light.

```wgsl
fn pack_hash2(cell: vec2f) -> f32 {
    var p3 = fract(cell.xyx * 0.1031);
    p3 = p3 + dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
}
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

const packRingStrength = 0.35;   // overall ring amplitude
const packWindStrength = 0.66;   // scales rings with the wind

// The slope the rings add to the surface, from three wandering sources.
fn pack_rings(world: vec2f, time: f32) -> vec2f {
    let height = packRingStrength * 0.04
        * (0.6 + 0.4 * packWindStrength);
    var slope = vec2f(0.0);
    for (var i = 0; i < 3; i++) {
        let seed = f32(i) * 17.3;
        let offset = vec2f(time * 0.02 + seed, seed * 0.3);
        let lean = pack_valueNoiseSlope(world * 0.08 + offset).yz;
        let source = world + lean * 9.0;
        let away = world - source;
        let radius = length(away);
        let ring = sin(radius * 3.5 - time * 4.2 + seed)
            * exp(-radius * 0.35);
        if (radius > 0.001) {
            slope += normalize(away) * (ring * height * 3.5);
        }
    }
    return slope;
}

fn bloxdLiquidLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(s, l);
    let n = normalize(l.normal);
    if (n.y >= 0.5 && bloxdLit()) {
        let world = bloxdWorldPosition(l.position).xz;
        let time = bloxdSeconds() % 3600.0;
        let ring = pack_rings(world, time);
        let rippled = normalize(vec3f(n.x + ring.x, n.y, n.z + ring.y));
        out.colour *= 0.82 + 0.36 * rippled.y;
    }
    return out;
}
```

**Ajuste.** `radius·3.5` é o comprimento de onda do anel em blocos (≈1.8); `time·4.2` a velocidade de expansão (≈0.7 anéis/s); `exp(−radius·0.35)` mata um anel em ~10 blocos. A semente `f32(i)·17.3` desfasa as fases das três fontes.

**Desempenho.** Um laço de três, uma inclinação de ruído dentro: cerca do custo da deformação de W2. Limite-o por distância se precisar.

## W6. Um céu privado para a água espelhar

**O que ela alcança.** Uma cor de reflexo computada a partir de três constantes e do sol — zênite acima, horizonte embaixo, noite depois do escurecer, uma faixa quente no pôr do sol e um brilho ao redor do sol — muito mais barato que chamar `bloxdSky()` por fragmento, e ajustável de forma independente do céu do jogo.

**Princípio matemático.** A altura do raio refletido `direction.y` (limitada a 0–1, depois `pow ·0.6` para ponderar mais larga a faixa do horizonte) mistura horizonte e zênite. A parcela de pôr do sol vem da elevação do sol — `golden(height)` atinge o pico logo acima do horizonte — e um brilho de dois termos (`pow(d, 8)·0.45 + pow(d, 64)·0.6`) aproxima a auréola larga mais o núcleo brilhante ao redor de `dot(direction, sun)`.

```wgsl
const packSkyZenith = vec3f(0.24, 0.47, 0.88);
const packSkyHorizon = vec3f(0.77, 0.81, 0.97);
const packNightSky = vec3f(0.12, 0.1, 0.2);
const packSunTint = vec3f(1.0, 0.88, 0.68);    // sun high
const packSunsetTint = vec3f(1.0, 0.5, 0.22);  // sun at the horizon

fn pack_hasSun(sun: vec3f) -> bool {
    return dot(sun, sun) > 0.25;
}
// Most golden just above the horizon.
fn pack_golden(height: f32) -> f32 {
    let rising = smoothstep(-0.14, 0.02, height);
    return rising * (1.0 - smoothstep(0.04, 0.45, height)) * 1.2;
}
fn pack_sunColour(height: f32) -> vec3f {
    return mix(packSunTint, packSunsetTint, pack_golden(height));
}
// 1 in full daylight, 0 at night; worlds without a sun count as day.
fn pack_dayBySun(sun: vec3f) -> f32 {
    if (!pack_hasSun(sun)) {
        return 1.0;
    }
    return smoothstep(-0.08, 0.18, sun.y);
}

// The sky colour a reflected ray sees. `day` is pack_dayBySun(sun).
fn pack_skyColour(direction: vec3f, sun: vec3f, day: f32) -> vec3f {
    let zenith = mix(packNightSky, packSkyZenith, day);
    var sunset = 0.0;
    if (pack_hasSun(sun)) {
        sunset = pack_golden(sun.y) * 0.6;
    }
    let horizon = mix(mix(packNightSky, packSkyHorizon, day),
        packSunsetTint, sunset);
    let up = pow(clamp(direction.y, 0.0, 1.0), 0.6);
    var colour = mix(horizon, zenith, up);
    if (pack_hasSun(sun)) {
        let toSun = max(dot(direction, sun), 0.0);
        let glow = pow(toSun, 8.0) * 0.45 + pow(toSun, 64.0) * 0.6;
        colour = colour + pack_sunColour(sun.y) * (glow * day);
    }
    return colour;
}

fn bloxdLiquidLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(s, l);
    let n = normalize(l.normal);
    if (n.y >= 0.5) {
        let toEye = normalize(bloxdEyePosition() - l.position);
        let mirrored = reflect(-toEye, n);
        let sun = bloxdSunDirection();
        let day = pack_dayBySun(sun);
        // Fresnel (Schlick): water mirrors more at grazing angles.
        let cosTheta = clamp(abs(dot(n, toEye)), 0.0, 1.0);
        let fresnel = 0.02 + 0.98 * pow(1.0 - cosTheta, 5.0);
        let sky = pack_skyColour(mirrored, sun, day)
            * mix(0.2, 1.0, l.skyLight);
        out.colour = mix(out.colour, sky, clamp(fresnel * 0.6, 0.0, 1.0));
    }
    return out;
}
```

**Quando preferir `bloxdSky()`.** A função real segue o céu de fato vigente do jogo (incluindo a repintura dele por outro pacote); o céu privado acima é mais barato, estável, e deixa o humor da água divergir do humor do céu. Ambos são reflexos de *cor* — nenhum dos dois consegue espelhar terreno, jogadores ou nuvens; não há cor de cena para amostrar. Digam com a gente: **SSR não existe**.

**Dois sinais de dia, dois papéis.** Note que o céu acima — e todo efeito do mundo-espelho a jusante (cor do brilho, viço das cristas, cor das whitecaps e da espuma) — roda em `dayBySun(sun)`, a **altura do sol**, enquanto o pipeline de iluminação ([Receitas de iluminação L1](lighting.md)) roda em `daylight(light)`, a **luminância da cor do céu**. A referência é explícita ("Sky, glints, glow and foam here go by the sun, not daylight()"). A regra:

- **`daylight()`** responde "quão claro é o mundo deste fragmento" — lê `skyLightColour`, então escurece na sombra, acompanha céus customizados e funciona até em mundos sem sol. Tudo que *ilumina* — a gradação, a luz de bloco, o spill — quer isso.
- **`dayBySun()`** responde "onde está o sol no céu" — é igual para todo fragmento, porque um reflexo descreve a *cena que o espelho vê*, não a luz do próprio fragmento. Um lago meio na sombra não deve espelhar dois céus diferentes; seu céu, seus brilhos e a cor da espuma seguem o único sol.
- Os dois só se encontram na **visibilidade**: o `skyLight` do fragmento continua decidindo se o efeito aparece (`mix(0.2, 1.0, skyLight)` no céu espelhado, `open` no viço) — o espelho escurece na sombra, mas nunca *troca de cena*.

**Ajuste.** As três constantes de céu são do pacote de referência, não do jogo — case-as com as suas receitas de céu ([Receitas de céu, sol e lua](sky.md)) ou desloque-as deliberadamente (água mais fria sob um céu quente lê-se como "profunda"). O `pow(direction.y, 0.6)` alarga a faixa do horizonte; 0.45–0.8.

## W7. Realces de sol e lua

**O que ela alcança.** O rastro brilhante onde o sol (ou, à noite, a lua) reflete na superfície ondulada: um **lobo estreito** nas normais inclinadas e um **lobo suave** ao redor dele — mais a transição dia/noite, a coloração e um teto de altura para que o realce mantenha a cor conforme o sol sobe.

**Princípio matemático.** Especular de meio-vetor sobre a normal *ondulada*: `facing = dot(rippled, normalize(toEye + toLight))`, depois `pow(facing, 400)·8` (estreito) + `pow(facing, 48)·0.2` (suave). A lua fica exatamente oposta ao sol (`-sun` — o motor a coloca ali), e o realce dela é uma fração (`MOON_GLINT`) na cor própria dela. A referência limita a altura de avaliação do *tom* a `GLINT_SUN_HEIGHT` para que sóis baixos fiquem dourados sem que o rastro inteiro fique laranja ao meio-dia; luz de realce acima de 1 é misturada rumo ao branco, não graduada a dourado.

```wgsl
const packSkyZenith = vec3f(0.24, 0.47, 0.88);
const packSunTint = vec3f(1.0, 0.88, 0.68);    // sun high
const packSunsetTint = vec3f(1.0, 0.5, 0.22);  // sun at the horizon

fn pack_hasSun(sun: vec3f) -> bool {
    return dot(sun, sun) > 0.25;
}
fn pack_golden(height: f32) -> f32 {
    let rising = smoothstep(-0.14, 0.02, height);
    return rising * (1.0 - smoothstep(0.04, 0.45, height)) * 1.2;
}
fn pack_sunColour(height: f32) -> vec3f {
    return mix(packSunTint, packSunsetTint, pack_golden(height));
}
// 1 in full daylight, 0 at night; worlds without a sun count as day.
fn pack_dayBySun(sun: vec3f) -> f32 {
    if (!pack_hasSun(sun)) {
        return 1.0;
    }
    return smoothstep(-0.08, 0.18, sun.y);
}

const packSunGlint = 0.5;             // sharp+soft lobe strength
const packGlintSunHeight = 0.16;      // sun tint caps here
const packMoonGlint = 0.5;            // moon glint share of the sun's
const packMoonGlintColour = vec3f(0.65, 0.78, 1.0);

// The glint from a light the view mirrors towards: sharp on the rippled
// surface, a soft one around it.
fn pack_glintsTowards(mirrored: vec3f, toLight: vec3f) -> f32 {
    let along = max(dot(mirrored, toLight), 0.0);
    let sharp = pow(along, 400.0) * 8.0 * packSunGlint;
    return sharp + pow(along, 48.0) * 0.2 * packSunGlint;
}

fn bloxdLiquidLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(s, l);
    let n = normalize(l.normal);
    let top = n.y >= 0.5;
    if (!top || !bloxdLit()) {
        return out;
    }
    // A placeholder ripple normal (swap in W4's in the full system).
    let rippled = n;
    let toEye = normalize(bloxdEyePosition() - l.position);
    let mirrored = reflect(-toEye, rippled);
    let sun = bloxdSunDirection();
    if (!pack_hasSun(sun)) {
        return out;
    }
    let day = pack_dayBySun(sun);
    let reaching = l.skyLight;   // and sunlit, with real shadows (W12)
    let moonward = dot(mirrored, sun) < 0.0;
    let toLight = select(sun, -sun, moonward);
    let glint = pack_glintsTowards(mirrored, toLight);
    let sunTint = pack_sunColour(min(sun.y, packGlintSunHeight));
    let byDay = sunTint * (glint * day * reaching);
    let byNight = packMoonGlintColour
        * (glint * packMoonGlint * (1.0 - day) * reaching);
    out.colour = out.colour + select(byDay, byNight, moonward);
    // Light well past 1 turns white, not graded gold.
    let brightest = max(out.colour.r, max(out.colour.g, out.colour.b));
    out.colour = mix(out.colour, vec3f(brightest),
        clamp(brightest - 1.0, 0.0, 1.0));
    return out;
}
```

**Ajuste.** O expoente 400 ≈ um sol de alguns graus de largura sobre água suavemente inclinada; baixe-o (240–300) com inclinação de onda mais forte, ou o rastro se estilhaça. O ganho do lobo estreito `·8` é o que faz o efeito ser um *realce* em vez de um brilho suave — combine-o com o lobo suave `0.2`. `packMoonGlint` 0.3–0.8.

**Falhas e correções.** Realce sobrevive em cavernas/à noite com força total: você pulou o `reaching` (luz do céu × sombra). Lago inteiro acende ao meio-dia: o lobo `pow(along, 48)` está largo demais — derrube o ganho dele para 0.1. Rastro dourado ao meio-dia: você passou `sun.y` sem teto para `pack_sunColour`.

## W8. Cintilações e realces em texels fixos

**O que ela alcança.** O caminho de cintilação de um sol baixo na água: só **uma fração fixa de texels** acende (escolhida por um hash estável no mundo, então eles não rastejam quando a câmera se move), o resto do caminho do sol continua água — mais cintilação de curto alcance vinda dos picos mais raros de ruídos à deriva.

**Princípio matemático.** Três ideias se empilham. (1) **Identidade do texel**: a grade de texels de uma face tem 8 texels por bloco (`BLOCK_TEXELS`); `floor(position·8 − normal·0.5)` é o texel *logo dentro da face* — o `−normal·0.5` evita trocas de fronteira entre os hashes de dois texels — e somar `renderOffset·8` o torna estável no mundo. (2) **Um hash 3D** (PCG3D, veja [Caixa de ferramentas matemática](math.md)) transforma a coordenada do texel em valores aleatórios; `step(1 − share, random)` escolhe os vencedores esparsos. (3) **O meio-vetor sobre a normal ondulada** decide se um texel vencedor encara a luz; avaliar no **centro do texel** faz o texel inteiro ligar ou desligar como um, que é o que se lê como "texels em realce" em vez de tremulação.

O centro do texel, por sua vez, é a posição alinhada projetada de volta no plano da face: `centre − normal·dot(centre − position, normal)`.

```wgsl
fn pack_hash2(cell: vec2f) -> f32 {
    var p3 = fract(cell.xyx * 0.1031);
    p3 = p3 + dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
}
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
// PCG3D (Jarzynski & Olano, "Hash Functions for GPU Rendering"):
// three random values per whole-number cell.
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
fn pack_hasSun(sun: vec3f) -> bool { return dot(sun, sun) > 0.25; }

const packTexelGlints = 0.24;       // lit-texel brightness
const packTexelGlintShare = 0.3;    // share of texels that can light up
const packTexelGlintFocus = 450.0;  // lower is wider
const packGlintSunHeight = 0.16;

// Glitter: two drifting noise layers whose rare highest peaks light up,
// twinkling in place. Close-range garnish for the glint.
fn pack_sparkle(world: vec2f, time: f32) -> f32 {
    let x = world.x;
    let z = world.y;
    let turned = vec2f(x * 0.8 - z * 0.6, x * 0.6 + z * 0.8);
    let a = pack_valueNoise(turned * 3.75 + vec2f(time * 1.6, -time * 1.0));
    let b = pack_valueNoise(world * 6.875 + vec2f(-time * 1.2, time * 1.8) + 31.0);
    return smoothstep(0.70, 0.88, a * 0.55 + b * 0.45);
}

// x = the glint (sparse texels), y = a wide sheen that ignores the ripples.
fn pack_texelGlint(rippled: vec3f, normal: vec3f, toEye: vec3f, texel: vec3i)
    -> vec2f {
    let sun = bloxdSunDirection();
    if (!pack_hasSun(sun)) {
        return vec2f(0.0);
    }
    let moon = sun.y < 0.0;
    let halfway = toEye + select(sun, -sun, moon);
    let invLength = 1.0 / max(length(halfway), 1e-4);
    let facing = saturate(dot(rippled, halfway) * invLength);
    let random = pack_hashCell(texel + vec3i(5, 0, 37)).x;
    let sparse = step(1.0 - packTexelGlintShare, random);
    let sunUp = smoothstep(0.0, 0.25, min(sun.y, packGlintSunHeight));
    let up = select(sunUp, smoothstep(0.0, 0.25, -sun.y) * 0.5, moon);
    let glint = pow(facing, packTexelGlintFocus) * sparse;
    let sheen = pow(saturate(dot(normal, halfway) * invLength), 28.0);
    return vec2f(glint, sheen) * up;
}

const packBlockTexels = 8.0;   // texels along a block's texture

fn bloxdLiquidLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(s, l);
    let n = normalize(l.normal);
    if (n.y < 0.5 || !bloxdLit()) {
        return out;
    }
    // The texel just inside the face, in world texel coordinates.
    let inside = floor(l.position * packBlockTexels - n * 0.5);
    let texel = vec3i(inside) + bloxdRenderOffset() * i32(packBlockTexels);
    // (Swap in W4's rippled normal in the full system.)
    let toEye = normalize(bloxdEyePosition() - l.position);
    let g = pack_texelGlint(n, n, toEye, texel);
    let open = smoothstep(0.45, 0.98, l.skyLight);
    out.colour += vec3f(1.0, 0.92, 1.0) * (g.x * packTexelGlints) * open;
    return out;
}
```

**Ajuste.** `packTexelGlintShare` 0.15–0.5: abaixo de 0.15 o caminho escurece, acima de 0.5 vira uma mancha. `packTexelGlintFocus` 300–700 acompanha inversamente a inclinação das ondas. O deslocamento `+31.0` no segundo ruído de cintilação desacopla os hashes das duas camadas; a rotação (`turned`) impede que elas se alinhem.

**Falhas e correções.** Realces rastejam ou trocam quando a câmera se move: você fez hash de coordenadas de texel de *render* sem somar `bloxdRenderOffset()·8`. Realces tremulam pixel a pixel dentro de um texel: você avaliou `facing` na posição do fragmento em vez do centro do texel. Cintilações por toda parte ao meio-dia: o limiar `smoothstep(0.70, 0.88, …)` é quem faz o trabalho — aumente-o.

## W9. Brilho de crista, cristas brancas e espuma de deriva

**O que ela alcança.** Três camadas de "a própria água está branca aqui": luz do sol *através* dos topos das ondas (um brilho turquesa), cristas brancas nos cumes altos das zonas *rough*, e manchas pálidas de espuma de deriva — tudo dirigido pelas camadas de W3, então elas caem exatamente onde as ondas estão.

**Princípio matemático.** Cada uma é um único `smoothstep` sobre uma mistura ponderada de valores das camadas. O brilho de crista depende só da altura das vagas. As cristas brancas misturam swell + chop + rough (`0.62 / 0.48 / 0.22`) — a altura de crista precisa de *energia de várias camadas*, e é por isso que as cristas brancas vêm em manchas — mais um termo de respingo mais claro e de vida curta. A espuma de deriva mistura drift + chop + |swell| e é escalada pela força do vento; todas têm a guarda da luz do céu para que nenhuma sobreviva em ambientes internos ou à noite sem modulação (elas até misturam o brilho do dia via `mix(0.4, 1.05, day)`).

```wgsl
const packWhitecapStrength = 0.08;
const packCrestGlowStrength = 0.5;
const packDriftFoamStrength = 0.32;
const packWindStrength = 0.66;

// layers: the W3 struct. swell = layers.waves.x, chop = layers.chop.x, rough =
// layers.rough, drift = layers.drift.x. Returns foam to mix over the colour.
fn pack_foamLayers(layers: vec4f, day: f32, skyLight: f32) -> vec3f {
    let swell = layers.x;
    let chop = layers.y;
    let rough = layers.z;
    let drift = layers.w;

    // Sunlight shining through the tops of the waves.
    let crest = smoothstep(0.15, 0.95, swell);
    var shaded = vec3f(0.04, 0.30, 0.32)
        * (crest * packCrestGlowStrength * 0.35 * day * skyLight);

    // Whitecaps on tall crests, gathered where ripples are roughest,
    // and bright splashes.
    let gusts = 0.55 + 0.55 * rough;
    let caps = smoothstep(0.72, 0.96,
        swell * 0.62 + chop * 0.48 + rough * 0.22);
    let splash = smoothstep(0.88, 0.99, swell * 0.5 + chop * 0.7) * gusts;
    let foam = vec3f(0.60, 0.95, 1.0) * mix(0.40, 1.05, day);
    shaded = mix(shaded, foam, caps * packWhitecapStrength * skyLight);
    shaded = shaded + foam * (splash * 0.45 * packWhitecapStrength * skyLight);

    // Drift foam: pale blotches from the drift layer, with the chop's grain.
    let gathered = drift * 0.5 + chop * 0.35 + abs(swell) * 0.4;
    let driftFoam = smoothstep(0.55, 0.9, gathered) * packWindStrength;
    let pale = vec3f(0.62, 0.80, 1.0) * mix(0.5, 1.05, day);
    return mix(shaded, pale,
        driftFoam * packDriftFoamStrength * skyLight * 0.7);
}

fn bloxdLiquidLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(s, l);
    if (normalize(l.normal).y >= 0.5 && bloxdLit()) {
        // Stand-in layer values; feed W3's pack_layers here.
        let layers = vec4f(0.0);
        let sun = bloxdSunDirection();
        let day = select(1.0, smoothstep(-0.08, 0.18, sun.y),
            dot(sun, sun) > 0.25);
        out.colour += pack_foamLayers(layers, day, l.skyLight);
    }
    return out;
}
```

**Ajuste.** `packWhitecapStrength` 0.08 é deliberadamente sutil — 0.2 lê-se como tempestade; combine-o com `packWindStrength` elevado. O `vec3f(0.04, 0.30, 0.32)` do brilho de crista é turquesa *porque* imita luz atravessando o corpo d'água; uma tintura branca lê-se como espuma.

**Falhas e correções.** Lago inteiro uniformemente espumoso: o limiar das cristas brancas caiu abaixo da faixa da sua mistura de camadas — recentre `smoothstep(0.72, 0.96, …)` no que `swell·0.62 + chop·0.48 + rough·0.22` de fato alcança (imprima-o uma vez na cor). Espuma em ambientes internos: está faltando a guarda de `skyLight`.

## W10. Profundidade: absorção, opacidade e o piso strict

**O que ela alcança.** Água que escurece e fica opaca sobre o seu fundo real: bancos rasos continuam verde-ciano, centros profundos vão ao azul — usando a leitura de profundidade exclusiva de líquidos. Onde `BLOXD_SCENE_DEPTH` não existe (variantes estilo terreno nunca o têm), uma profundidade assumida constante mantém o mesmo caminho de código.

**Princípio matemático.** Absorção Beer–Lambert `1 − exp(−thickness·k)`: a fração da tintura "profunda" cresce com quanta água o olho atravessa. A espessura vem de `bloxdOpaqueBehind()`: numa face superior é a queda até o fundo (`position.y − behind.position.y`); numa face lateral, a distância restante ao longo do raio do olho (`behind.distance − distance(eye, position)`); uma falha (`behind.hit == false`, céu atrás) recorre a uma constante grande. O sombreamento de cantos do próprio jogo (o AO de vértices na água) sobrevive dividindo-se para fora a cor padrão da água: `surface.colour / DEFAULT_WATER` deixa um termo de sombreamento puro para multiplicar pelas suas tinturas. A opacidade cresce com a profundidade (entre dois alphas) e — deliberadamente *não* por fresnel — de modo uniforme rumo aos ângulos rasantes, e jogos strict nunca ganham água mais transparente que o alpha do próprio motor.

```wgsl
const packDefaultWater = vec3f(0.5, 0.5, 0.8); // the game's water colour
const packShallowTint = vec3f(0.2, 0.7, 0.72);
const packDeepTint = vec3f(0.07, 0.2, 0.58);
const packDeepening = 0.2;       // per block: 18% deep at 1 block
const packShallowAlpha = 0.45;   // opacity head-on, shallow
const packDeepAlpha = 0.82;      // and deep
const packAlphaFade = 0.6;       // one to the other per block
const packGrazingAlpha = 0.5;    // grazing: this far towards opaque

fn bloxdLiquidSurface(s: BloxdSurfaceIn) -> BloxdSurface {
    var out = bloxdDefaultSurface(s);
    if (s.flags.emissive) {
        return out;   // lava and other glowing liquids: leave them alone
    }
    let normal = normalize(s.normal);
    let top = normal.y >= 0.5;
    let eye = bloxdEyePosition();

    // How much water the eye looks through.
    #ifdef BLOXD_SCENE_DEPTH
    let behind = bloxdOpaqueBehind();
    let through = behind.distance - length(eye - s.position);
    let depth = select(through, s.position.y - behind.position.y, top);
    let thickness = select(64.0, max(depth, 0.0), behind.hit);
    #else
    const packAssumedDepth = 3.0;   // blocks, everywhere
    let thickness = packAssumedDepth;
    #endif

    // Deeper water is bluer; keep the game's corner shading.
    let deep = 1.0 - exp(-thickness * packDeepening);
    let corner = s.colour / packDefaultWater;
    out.colour = mix(packShallowTint, packDeepTint, deep) * corner;

    // More opaque when deeper, and evenly towards grazing (not by fresnel).
    #ifdef BLOXD_ALPHA
    let toEye = normalize(eye - s.position);
    let grazing = 1.0 - saturate(abs(dot(normal, toEye)));
    var alpha = mix(packShallowAlpha, packDeepAlpha,
        1.0 - exp(-thickness * packAlphaFade));
    alpha = mix(alpha, 1.0, grazing * packGrazingAlpha);
    #ifdef BLOXD_STRICT
    // Strict games: never easier to see through than the game's water.
    alpha = max(alpha, s.alpha);
    #endif
    out.alpha = clamp(alpha, 0.0, 1.0);
    #endif
    return out;
}
```

**A pilha de opacidade completa, na ordem da referência.** A listagem acima mostra o núcleo de profundidade; o `bloxdLiquidSurface` distribuído compõe cinco termos, um por recurso, num lugar só: o corpo de profundidade (`SHALLOW_ALPHA`→`DEEP_ALPHA` pela espessura) → a mistura uniforme de rasante → com `SPARKLES` os texels fixos **somam** opacidade (`+ glint.x · TEXEL_GLINT · TEXEL_GLINT_ALPHA` — texels que cintilam leem como luz *sobre* a superfície, não como um adesivo por baixo, W8) → com `BLOXD_SCENE_DEPTH` a espuma da margem a **maximiza** (`max(alpha, foam · FOAM_OPACITY)` — espuma nunca é translúcida, W11) → e só então o piso estrito e o clamp. Somar e depois maximizar, nunca misturas aninhadas: cada recurso contribui exatamente um termo e pode ser desligado sem tocar nos outros.

**Restrições.** `bloxdOpaqueBehind()` é chamável apenas de hooks de surface/light, e apenas onde `BLOXD_SCENE_DEPTH` está definido — sempre as variantes de líquido, nunca terreno. Não há outro buffer de profundidade: sem sombras suaves de terreno-sobre-terreno a partir dele, sem profundidade de campo.

**Ajuste.** `packDeepening` 0.15–0.35 (0.2 ≈ 63% profundo a 5 blocos). Os dois alphas precisam envolver o do jogo, ou o piso strict transforma um deles em mentira; confira `s.alpha` no jogo. `packGrazingAlpha` existe porque opacidade guiada por fresnel transforma a água distante num espelho — um termo de ângulo rasante uniforme lê-se mais como água.

**Falhas e correções.** Água preta sobre o fundo: você usou `through` (uma distância) onde uma face superior precisava da queda vertical — mantenha o `select`. Margens sem espuma ficam bem, mas margens *sob* saliências piscam fundo: ali `behind.position` é a face inferior da saliência; o esmaecimento de profundidade de W11 cuida disso.

## W11. Espuma na margem

**O que ela alcança.** Uma faixa de bolhas que abraça a beira da água — seguindo *o formato da margem*, avançando e recuando, cada texel com o seu próprio grão e ciclo de bolhas — sem nenhuma informação sobre a margem exceto `bloxdOpaqueBehind()`.

**Princípio matemático.** O raio do olho através de um texel de água atinge a superfície opaca atrás dele: uma **lateral** de bloco (num x ou z inteiro), o **topo** de um talude (y inteiro, logo abaixo da água), ou um fundo. Classificar qual (deslocamentos de números inteiros `abs(behind − round(behind)) < 0.05`, com a normal da face de trás desempatando) diz onde está o plano da margem; a distância do texel até esse plano, **em escorço ao longo do raio de vista** (`gap = reach · max(along/across, 1)`), é a distância da margem que o olho de fato vê. Uma faixa de `smoothstep` sobre esse vão é a espuma; ela esmaece onde o raio precisaria alcançar *por baixo* do talude (termo `deepest`), avança e recua com um seno cuja fase progride ao longo da margem, e cada texel treme o seu alcance com um hash fixo (`grain`) mais um seno lento de bolhas. A altura das ondas cutuca a borda para que a espuma respire com as vagas.

```wgsl
// (pack_hashCell as in W8; pack_valueNoiseSlope's family not needed here)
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
// 0-1 through a cycle that runs a whole number of times an hour, so the
// timer's hourly wrap never jumps (bloxdSeconds() wraps at 3600 s).
fn pack_hourCycle(cyclesPerHour: f32, offset: f32) -> f32 {
    let hour = (bloxdSeconds() % 3600.0) / 3600.0;
    return fract(hour * floor(cyclesPerHour) + offset);
}

const packBlockTexels = 8.0;
const packFoamWidth = 0.7;        // blocks out from the shore
const packFoamSolid = 0.45;       // solid this share, then fading
const packFoamGrain = 0.3;        // each texel's reach varies by
const packFoamBubble = 0.08;      // and swings by, each 7.5-15 s
const packFoamLap = 0.15;         // share of width it laps by
const packFoamLapSeconds = 7.0;   // every this many seconds
const packShoreDepth = 0.8;       // bank depth where foam is gone

// Foam on a top texel, by how far its centre is from the shore its eye ray
// meets under water. Models never sit on whole blocks, so get none.
fn pack_shoreFoam(centre: vec3f, behind: vec3f, behindNormal: vec3f,
    waveHeight: f32, texel: vec3i) -> f32 {
    let view = normalize(centre - bloxdEyePosition());
    if (view.y >= 0.0) {
        return 0.0;
    }

    // What's behind is a side at a whole x or z, or the bank's top at a
    // whole y; its facing, unreliable at edges, only breaks ties.
    let below = centre.y - behind.y;
    let off = abs(behind - round(behind));
    let facing = abs(behindNormal);
    let sideX = off.x < 0.05;
    let sideZ = off.z < 0.05;
    let level = off.y < 0.05;
    let bank = level && below < 0.3;
    let side = (sideX || sideZ) && (!level || max(facing.x, facing.z) > 0.9);
    if (!bank && !side) {
        return 0.0;
    }

    // The side's plane; for the bank's top, its edge's: the nearer of the
    // whole x and z.
    let alongX = select(sideX && (!sideZ || facing.x >= facing.z),
        off.x <= off.z, bank);
    let reach = select(abs(centre.z - round(behind.z)),
        abs(centre.x - round(behind.x)), alongX);
    let across = max(select(abs(view.z), abs(view.x), alongX), 1e-4);
    let along = select(abs(view.x), abs(view.z), alongX);
    let gap = reach * max(along / across, 1.0);

    // Fades by how deep the ray from the texel's far side meets the side,
    // gone by packShoreDepth, so no ray reaches under the bank to the floor.
    let deepest = (reach + 0.5 / packBlockTexels) * -view.y / across;
    let shown = saturate(1.0 - deepest / packShoreDepth);

    // The band laps in and out, a little later further along the shore, and
    // each texel's reach has a fixed grain and bubbles on their own cycles.
    let random = pack_hashCell(texel + vec3i(0, 77, 0));
    let world = (vec3f(texel) + 0.5) / packBlockTexels;
    let lapCycle = pack_hourCycle(3600.0 / packFoamLapSeconds, 0.0);
    let lap = 1.0
        + packFoamLap * sin(bloxdTau * lapCycle + (world.x + world.z) * 0.6);
    let band = packFoamWidth * lap;
    let bubbleCycle = pack_hourCycle(240.0 + random.y * 240.0, random.z);
    let bubble = sin(bloxdTau * bubbleCycle);
    let edge = gap + (random.x - 0.5) * packFoamGrain + bubble * packFoamBubble
        - waveHeight * 0.05;
    return (1.0 - smoothstep(band * packFoamSolid, band, edge)) * shown;
}

// Wiring it in (surface hook; the light hook mixes FOAM_COLOUR by water.foam).
const packFoamOpacity = 0.9;
const packFoamColour = vec3f(0.93, 0.97, 1.0);
var<private> packFoam: f32 = 0.0;

fn bloxdLiquidSurface(s: BloxdSurfaceIn) -> BloxdSurface {
    var out = bloxdDefaultSurface(s);
    #ifdef BLOXD_SCENE_DEPTH
    if (!s.flags.emissive && normalize(s.normal).y >= 0.5) {
        let behind = bloxdOpaqueBehind();
        if (behind.hit) {
            // The facing of what's behind, from its slope across the screen.
            // Sign-independent: only abs() is ever used (see the note below).
            let across = cross(dpdx(behind.position), dpdy(behind.position));
            let behindNormal = across / max(length(across), 1e-12);
            let normal = normalize(s.normal);
            let centre = s.position;   // (the texel centre: see W8)
            let inside = floor(s.position * packBlockTexels - normal * 0.5);
            let texel = vec3i(inside)
                + bloxdRenderOffset() * i32(packBlockTexels);
            packFoam = pack_shoreFoam(centre, behind.position, behindNormal,
                0.0, texel);
            #ifdef BLOXD_ALPHA
            out.alpha = clamp(max(out.alpha,
                packFoam * packFoamOpacity), 0.0, 1.0);
            #endif
        }
    }
    #endif
    return out;
}
```

**A ressalva da normal por derivadas.** `cross(dpdx(p), dpdy(p))` reconstrói a normal da face de trás — mas o analisador do motor **inverte `dpdy`** (o y da tela aponta para baixo), então o produto vetorial pode apontar para dentro da face em vez de para fora. O pacote de referência só usa o valor *absoluto* dele (desempate na classificação). Se precisar de um facing com sinal, inverta com `select(n, -n, dot(n, vec3f(0.0, 1.0, 0.0)) < 0.0)` em geometria sabidamente voltada para cima — ou não: `abs()` serviu bem à referência. E compute-o **antes de qualquer `return` antecipado**, incluindo o emissivo: derivadas leem valores de pixels vizinhos, e uma invocação auxiliar que retorna cedo demais antes de computar `behind` deixa a derivada compartilhada do quad como lixo.

**Por que `hourCycle`?** `bloxdSeconds()` dá a volta aos 3600. Um seno de vaivém chaveado a segundos crus dá um salto uma vez por hora; chavear a `fract(hour · floor(cyclesPerHour))` roda *exatamente* um número inteiro de ciclos por hora, então a volta é invisível. (Padrão e alternativas: [Caixa de ferramentas matemática](math.md).)

**Ajuste.** `packFoamWidth` 0.4–1.5 blocos; `packFoamSolid` 0.3–0.6 molda a borda (núcleo sólido, esmaecimento rápido). `packFoamGrain` 0.3 significa que o alcance de um texel varia ±0.15 blocos — aumente para margens pedregosas. `packShoreDepth` menor (0.5) puxa a espuma para fora de taludes íngremes.

**Falhas e correções.** A espuma segue a *câmera* em vez da margem: você usou posições de render para `centre` mas texels de mundo para o hash — misture referenciais e a margem balança; seja consistente (posições de render para geometria, texels de mundo para hashes, é a mistura que funciona). Espuma sob barcos/jogadores: eles são modelos — `behind` é o terreno atrás deles, então a espuma aparece através deles; aceitável. Espuma cercando ilhas com largura uniforme: esse é o objetivo — a *faixa* é uniforme, o grão dela não; aumente `packFoamGrain`/`packFoamBubble`.

## W12. A entrega surface → light

**O que ela alcança.** Toda a análise do hook de surface — camadas, normal ondulada, espessura, espuma, realces — entregue ao hook de light, que roda depois dele **no mesmo fragmento**, sem recomputar nada.

**Princípio matemático.** Os dois hooks são enxertados no mesmo fragment shader: o hook de surface no meio do shader (antes da mistura de névoa), o hook de light no fim ([Como os hooks são invocados](../internals/hook-invocation.md)). Um `var<private>` de escopo de módulo (inicializado em zero em WGSL) escrito pelo hook de surface é portanto legível pelo hook de light nesse mesmo fragmento. Campos condicionais (`#ifdef`) dentro do struct mantêm as variantes strict e sem-recurso compilando.

```wgsl
// ---- helpers: hash + noise (W1), layers + normal (W3-W4) ----
fn pack_hash2(cell: vec2f) -> f32 {
    var p3 = fract(cell.xyx * 0.1031);
    p3 = p3 + dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
}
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
// PCG3D, for the shore foam's per-texel random.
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
fn pack_hourCycle(cyclesPerHour: f32, offset: f32) -> f32 {
    let hour = (bloxdSeconds() % 3600.0) / 3600.0;
    return fract(hour * floor(cyclesPerHour) + offset);
}

const packWindAngle = 45.0;
const packFlowSpeed = 1.5;
const packWaveSpeed = 0.65;
const packChopFlow = 0.5;
const packWaveTilt = 0.06;
const packDriftTilt = 0.09;
const packChopTilt = 0.018;
const packFoamWidth = 0.7;
const packFoamSolid = 0.45;
const packFoamGrain = 0.3;
const packFoamBubble = 0.08;
const packFoamLap = 0.15;
const packFoamLapSeconds = 7.0;
const packShoreDepth = 0.8;

struct PackWaterLayers {
    waves: vec3f,
    rough: f32,
    drift: vec3f,
    chop: vec3f,
}
fn pack_layers(world: vec2f, time: f32) -> PackWaterLayers {
    let wind = vec2f(cos(radians(packWindAngle)), sin(radians(packWindAngle)));
    let rough = pack_valueNoiseSlope(world * 0.07
        + vec2f(time * 0.03, -time * 0.02));
    let drift = pack_valueNoiseSlope(world * 0.55
        + vec2f(time * 0.15, -time * 0.11));
    let carried = world + wind * (packFlowSpeed * packChopFlow * time);
    let chop = pack_valueNoiseSlope(carried * 2.4
        + vec2f(time * 0.7, time * 0.45));
    let t = time * packWaveSpeed;
    let swirl = pack_valueNoiseSlope(world * 0.28 + vec2f(t * 0.035, t * 0.03)).yz;
    let warped = world + vec2f(-swirl.y, swirl.x) * 0.84 + wind * (t * 0.035);
    let flowing = warped + wind * (packFlowSpeed * time);
    let phase = dot(flowing, wind) * 1.4 + t * 1.35;
    let waves = vec3f(sin(phase) * 0.38, wind * (cos(phase) * 0.38 * 1.4));
    return PackWaterLayers(waves, rough.x,
        vec3f(drift.x, drift.yz * 0.55), vec3f(chop.x, chop.yz * 2.4));
}
fn pack_rippleNormal(normal: vec3f, layers: PackWaterLayers) -> vec3f {
    if (normal.y < 0.5) {
        return normal;
    }
    let gusts = 0.65 + 0.7 * layers.rough;
    let tilt = (layers.waves.yz * packWaveTilt + layers.chop.yz * packChopTilt)
        * gusts + layers.drift.yz * packDriftTilt;
    return normalize(vec3f(tilt.x, 1.0, tilt.y));
}
// Shore foam (W11, abridged: full version above).
fn pack_shoreFoam(centre: vec3f, behind: vec3f, behindNormal: vec3f,
    waveHeight: f32, texel: vec3i) -> f32 {
    let view = normalize(centre - bloxdEyePosition());
    if (view.y >= 0.0) {
        return 0.0;
    }
    let off = abs(behind - round(behind));
    let facing = abs(behindNormal);
    let sideX = off.x < 0.05;
    let sideZ = off.z < 0.05;
    let level = off.y < 0.05;
    let bank = level && (centre.y - behind.y) < 0.3;
    let side = (sideX || sideZ) && (!level || max(facing.x, facing.z) > 0.9);
    if (!bank && !side) {
        return 0.0;
    }
    let alongX = select(sideX && (!sideZ || facing.x >= facing.z),
        off.x <= off.z, bank);
    let reach = select(abs(centre.z - round(behind.z)),
        abs(centre.x - round(behind.x)), alongX);
    let across = max(select(abs(view.z), abs(view.x), alongX), 1e-4);
    let along = select(abs(view.x), abs(view.z), alongX);
    let gap = reach * max(along / across, 1.0);
    let deepest = (reach + 0.5 / 8.0) * -view.y / across;
    let shown = saturate(1.0 - deepest / packShoreDepth);
    let random = pack_hashCell(texel + vec3i(0, 77, 0));
    let lapCycle = pack_hourCycle(3600.0 / packFoamLapSeconds, 0.0);
    let band = packFoamWidth
        * (1.0 + packFoamLap * sin(bloxdTau * lapCycle));
    let bubbleCycle = pack_hourCycle(240.0 + random.y * 240.0, random.z);
    let edge = gap + (random.x - 0.5) * packFoamGrain
        + sin(bloxdTau * bubbleCycle) * packFoamBubble - waveHeight * 0.05;
    return (1.0 - smoothstep(band * packFoamSolid, band, edge)) * shown;
}

const packReflectivity = 0.6;

// What the surface hook leaves the light hook.
struct PackWaterSurface {
    layers: PackWaterLayers,
    centre: vec3f,    // of the fragment's texel
    toEye: vec3f,     // from there
    rippled: vec3f,   // the normal, tilted by the layers
    thickness: f32,   // of the water the eye looks through
    foam: f32,        // with BLOXD_SCENE_DEPTH, else 0
    sheen: f32,
}
var<private> packWater: PackWaterSurface;

const packBlockTexels = 8.0;

// The centre of the texel a point on a face is in, on the face's plane.
fn pack_texelCentre(position: vec3f, normal: vec3f) -> vec3f {
    let texel = floor(position * packBlockTexels - normal * 0.5);
    let centre = (texel + 0.5) / packBlockTexels;
    return centre - normal * dot(centre - position, normal);
}

fn bloxdLiquidSurface(s: BloxdSurfaceIn) -> BloxdSurface {
    var out = bloxdDefaultSurface(s);
    #ifdef BLOXD_SCENE_DEPTH
    // Before any return, as derivatives read neighbouring pixels: helper
    // invocations must reach this line too (see the W11 caveat).
    let behind = bloxdOpaqueBehind();
    let across = cross(dpdx(behind.position), dpdy(behind.position));
    let behindNormal = across / max(length(across), 1e-12);
    #endif
    if (s.flags.emissive) {
        return out;
    }
    let normal = normalize(s.normal);
    let top = normal.y >= 0.5;
    let centre = pack_texelCentre(s.position, normal);
    let world = centre + vec3f(bloxdRenderOffset());

    var layers = PackWaterLayers(vec3f(0.0), 0.0, vec3f(0.0), vec3f(0.0));
    if (top) {
        layers = pack_layers(world.xz, bloxdSeconds() % 3600.0);
    }
    let eye = bloxdEyePosition();
    #ifdef BLOXD_SCENE_DEPTH
    let through = behind.distance - length(eye - s.position);
    let depth = select(through, s.position.y - behind.position.y, top);
    let thickness = select(64.0, max(depth, 0.0), behind.hit);
    var foam = 0.0;
    if (top && behind.hit) {
        let inside = floor(s.position * packBlockTexels - normal * 0.5);
        let texel = vec3i(inside)
            + bloxdRenderOffset() * i32(packBlockTexels);
        foam = pack_shoreFoam(centre, behind.position, behindNormal,
            layers.waves.x, texel);
    }
    #else
    let thickness = 3.0;
    let foam = 0.0;
    #endif
    let toEye = normalize(eye - centre);
    let rippled = pack_rippleNormal(normal, layers);
    packWater = PackWaterSurface(layers, centre, toEye, rippled,
        thickness, foam, 0.0);
    out.colour = s.colour;
    #ifdef BLOXD_ALPHA
    out.alpha = mix(0.45, 0.82, 1.0 - exp(-thickness * 0.6));
    #ifdef BLOXD_SCENE_DEPTH
    out.alpha = clamp(max(out.alpha, foam * 0.9), 0.0, 1.0);
    #endif
    #endif
    return out;
}

const packFoamColour = vec3f(0.93, 0.97, 1.0);

fn bloxdLiquidLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight {
    if (l.flags.emissive) {
        // Glowing liquids (lava) light themselves: plain solid lighting.
        return bloxdDefaultLight(s, l);
    }
    var out = bloxdDefaultLight(s, l);
    // Almost fully fogged: the game's colour will do.
    if (1.0 - l.fogAlpha < 0.02) {
        return out;
    }
    // Only on faces seen from outside the water.
    if (dot(normalize(l.normal), packWater.toEye) > 0.0) {
        let n = packWater.rippled;
        let mirrored = reflect(-packWater.toEye, n);
        out.colour = out.colour * 0.9 + mirrored * 0.1 * packReflectivity;
        #ifdef BLOXD_SCENE_DEPTH
        out.colour = mix(out.colour, packFoamColour, packWater.foam);
        #endif
    }
    return out;
}
```

**Regras da entrega.**
- O hook de light roda depois do hook de surface *para o mesmo fragmento* — nunca assuma isso entre fragmentos ou draws.
- `var<private>` começa zerado: um pacote cuja variante não tem o hook de surface (ou retorna cedo antes de escrever) ainda lê zeros que fazem sentido.
- Escreva o struct **antes** de qualquer return antecipado, ou invocações auxiliares de fragmentos posteriores podem envenenar as derivadas (a ressalva de W11) e o seu próprio hook de light lê zeros velhos.
- Campos condicionais: embrulhe campos extras em `#ifdef` exatamente como os structs do próprio motor fazem ([Pré-processador](../api/preprocessor.md)).

**Falhas e correções.** Valores do frame anterior piscam: você escreveu a global num ramo que não roda para todo fragmento — escreva um padrão completo a cada chamada. Água branca por dentro: a checagem de fora `dot(normal, toEye) > 0` está invertida para a sua convenção de normal.

## Tabela de ajuste (valores de referência, não padrões)

As constantes de água do pacote de referência — todo valor é uma *escolha* daquele pacote, listada com a sua faixa funcional para que você possa reajustar ao seu próprio céu e vento em vez de herdá-las às cegas:

| Constante | Referência | Faixa | Controla |
|---|---|---|---|
| `WAVE_SPEED` / `FLOW_SPEED` | 0.65 / 1.5 | 0.3–1.2 / 0.5–3 | taxa de animação / corrente a favor do vento (blocos/s) |
| `WAVE_TILT` / `DRIFT_TILT` / `CHOP_TILT` | 0.06 / 0.09 / 0.018 | 0.03–0.15 | inclinação de normal por camada |
| `WIND_ANGLE` / `WIND_STRENGTH` | 45° / 0.66 | 0–360° / 0–1 | direção do vento / escala de anéis + espuma |
| `RING_STRENGTH` | 0.35 | 0–1 | amplitude dos anéis |
| `REFLECTIVITY` | 0.6 | 0.3–0.9 | fração do céu espelhado misturada |
| `SUN_GLINT` | 0.5 | 0.2–1.0 | lobos do realce |
| `TEXEL_GLINT_SHARE` / `TEXEL_GLINT_FOCUS` / `TEXEL_GLINT_ALPHA` | 0.3 / 450 / 0.6 | 0.15–0.5 / 300–700 / 0.3–0.8 | texels esparsos em realce / a largura deles / a opacidade que somam |
| `SHALLOW_TINT` / `DEEP_TINT` / `DEEPENING` | veja W10 | — | cores de absorção e taxa |
| `SHALLOW_ALPHA` / `DEEP_ALPHA` / `GRAZING_ALPHA` | 0.45 / 0.82 / 0.5 | — | opacidade, profundidade e ângulo rasante |
| `WHITECAP_STRENGTH` / `CREST_GLOW_STRENGTH` / `DRIFT_FOAM_STRENGTH` | 0.08 / 0.5 / 0.32 | 0–0.3 / 0–1 / 0–0.6 | as camadas de W9 |
| `FOAM_WIDTH` / `FOAM_SOLID` / `FOAM_GRAIN` / `FOAM_BUBBLE` / `FOAM_LAP` | veja W11 | — | a faixa da margem |

## Notas de desempenho

- O sistema completo custa **zero leituras de textura**: 4 hashes por inclinação de ruído × ~6 inclinações + 6 senos por fragmento. Seguindo o conselho sem medições da referência: distribua primeiro as vagas e um realce; adicione camadas e meça de novo ([Desempenho](../guides/performance.md)).
- Limite por distância: o termo de cintilação da referência esmaece de 24→70 blocos (`near`); faça o mesmo com os anéis e os realces por texel.
- A saída antecipada por `fogAlpha` no hook de light pula todo o sombreamento quando a névoa já venceu — água de horizonte praticamente de graça.
- Interruptores de recurso em `#ifdef` (`SPARKLES`, `RINGS`, …) são interruptores de autoria para *você*: eles mudam qual pacote você distribui, não o custo em runtime de um pacote (cada posição de interruptor é um pacote compilado diferente).

## Relacionado

- [Fazendo a água parecer natural](../guides/water.md) — o básico de fresnel/realce sobre o qual esta página se constrói
- [Receitas de líquidos](liquids.md) — efeitos simples de lago inteiro
- [Caixa de ferramentas matemática](math.md) — os hashes, ruídos e ciclos usados aqui
- [Arquitetura do pacote](../guides/architecture.md) — a entrega surface→light em contexto
- [Receitas de céu, sol e lua](sky.md) — o céu que o seu espelho privado imita
