# 水的配方

> 目标API: 5 · 状态: Analyzed (技法提取自「Ultra」参考包 `preset_ultra`；全部代码块均通过 8 种变体的 WGSL 验证器 — 尚未实机复核)

本页的一切都是**拟似渲染**: 本 API 采样不到场景色，因此没有屏幕空间反射，也没有折射。着色器包*能*做的，是用带**解析梯度**的分层波浪搭出一个会动的表面，沿反射线镜像一份私有天空色，把**稳定的闪光安放在固定纹素上**，并且在液体限定的深度读取 `bloxdOpaqueBehind()` 够得着的地方，沿水缘铺出**岸边泡沫**。基础做法 (菲涅尔、一条波列、第一个闪光) 见[让水看起来自然](../guides/water.md)；简单的整池效果见[液体配方](liquids.md)。本页是完整系统。

参考包把它的水拆在多个源文件里 (表面用 `waves.wgsl`，着色用 `water.wgsl`，岸边用 `foam.wgsl`)。这种拆分只存在于编写阶段——模块拆分与加载器读取的单文件包是什么关系，见[包架构](../guides/architecture.md)。

## 分层系统一览

| 层 | 尺度 | 速度 | 喂给哪些效果 | 倾斜权重 |
|---|---|---|---|---|
| **波浪** (4 条涌浪 + 2 条细涟漪) | 0.85–24 rad/方块 | ×1 流速 | 闪光、波峰辉光、白帽浪、泡沫拍岸 | 最强 |
| **粗粝** (rough) | 0.07 | 极慢 | 涟漪与白帽浪聚集之处 (阵风) | — |
| **漂移** (drift) | 0.55 | 慢 | 漂移泡沫斑块 | 中 |
| **碎浪** (chop) | 2.4 | 快 | 泡沫颗粒、细涟漪倾斜 | 细 |

每一层都是同一个解析梯度值噪声 (或波列求和) 的一次调用，因此整个表面每片段只花寥寥几次哈希求值——完全没有纹理读取。

## W1. 哈希、值噪声与其解析梯度

**实现效果。** 从四个哈希值同时得到平滑的 2D 噪声*和*它的精确斜率——斜率稍后用来倾斜水面，因此从不对噪声做数值差分。

**数学原理。** 哈希为每个整数单元格给出一个随机但稳定的值 (Dave Hoskins 的 *Hash without Sine*——不含三角函数，因此大坐标下没有精度损失)。值噪声再对单元格四个角的哈希做插值。用**五次**缓动 `w(f) = f³(f(6f−15)+10)` 时插值二阶可导，且其导数 `w'(f) = 30f²(f(f−2)+1)` 是精确的——于是噪声的梯度免费地从同样四个哈希里得到。它是引擎 `bloxdValueNoise2dSlope` (读噪声纹理、每 256 重复一次) 的包侧孪生兄弟: 想要自己的尺度、或想让*同一个*哈希喂给多个效果时，就自己写一个。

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

**钩子。** surface 或 light 皆可——这些辅助函数是纯数学，哪里都能调用 (包括云纹理烘焙——那里禁的是访问器，不是算术)。

**失败与修正。** 出现可见的网格折痕，说明缓动丢了平滑性——你一边还在读斜率、一边退回了三次 `w`；请改用上面的五次组合。飞离出生点很远时噪声*打滑*，说明你哈希的是渲染坐标——先用 `bloxdWorldPosition()` 换算。

## W2. 行进的涌浪，经扭曲后波峰不再笔直

**实现效果。** 围绕一个风向的四条涌浪波列加两条细涟漪，每条都是行进正弦波，**沿世界 x、z 的斜率是解析的**——并且整个图样的定义域经噪声扭曲，于是波峰弯折游走，而不是一路画直线到地平线。

**数学原理。** 一条波是 `sin(dot(world, heading)·frequency + t·speed)·height`；对相位求导得到斜率向量 `heading·cos(phase)·height·frequency`，函数把它连同高度一起返回。把多条不同频率、不同航向的波列相加，便得到干涉图样。**域扭曲**在求值波浪之前，先把采样点位移*一段慢噪声自身斜率的垂直向量* (`vec2f(-s.y, s.x)`)，于是波峰随噪声弯曲；再叠加风乘时间的项，整个场便顺着风向流动。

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

**调整。** `packWindAngle` 设定所有波列围绕散开的方向——0° 到 360°。四个高度 (参考包中为 0.38 / 0.26 / 0.16 / 0.10) 是一列递减数列: 保持大致逐条减半，否则干涉会糊成一团。频率 1.4→3.5 把涌浪拉开间距；17.5 / 24 的两条涟漪只负责倾斜 (W4)，所以高度务必极小 (≤ 0.02)，否则表面会嗡嗡颤动。

**失败与修正。** 波峰的直线一路通到地平线: 扭曲太弱——调大 `0.84`/`1.1` 这一对，或者像 W3 那样给 `bend` 喂一个真正的噪声斜率。波浪像滚动纹理那样明显地*整体平移*: 你把风的平流加了两次——参考包只经 `flowing` 一处流动；若再往 `warped` 里加风就会翻倍。

**性能。** 每片段六次正弦/余弦加一次噪声斜率 (四个哈希)；无纹理读取。这个量级手机也扛得住——必要时可在约 70 方块之外把两条涟漪波列门控掉。

## W3. 四层: 涌浪周围的粗粝、漂移与碎浪

**实现效果。** 一个结构体装下后续配方需要的全部: 涌浪和，加上三个不同尺度、不同速度的噪声层——*粗粝* (涟漪聚集之处)、*漂移* (缓慢的泡沫斑块)、*碎浪* (随波同行的细颗粒)。

**数学原理。** 每一层都是同一个 `pack_valueNoiseSlope`，各有自己的尺度、按各自的速度平流 (漂移比涌浪慢；碎浪通过在采样点上加 `wind × time` 而*随*涌浪同行——是平流，不是动画)。结构体把值和斜率放在一起，于是法线 (W4) 与泡沫配方 (W9、W11) 只需读一次求值。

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

**调整。** 尺度乘数 (0.07 / 0.55 / 2.4) 以方块为单位设定斑块尺寸——粗粝斑块约 14 方块宽，碎浪约半方块。斜率的再缩放 (`0.55`、`2.4`) 抵消尺度乘数引出的链式法则，让各层倾斜强度保持可比；只应与尺度一起改动。

## W4. 涟漪法线: 按各层倾斜表面

**实现效果。** 平坦顶面的法线，被逐层求和的斜率倾斜——把高度变成可受光的几何，就是这一步。

**数学原理。** 对高度场 h(x,z)，表面法线是 `normalize(vec3f(-dh/dx, 1, -dh/dz))`。参考包把符号折进倾斜权重，按各层强度叠加各层斜率，再以**阵风**——粗粝层的值——缩放，于是同一段碎浪在粗粝斑块里活跃、在斑块之间安静。侧面 (`normal.y < 0.5`) 原样不动。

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

**调整。** 三个倾斜权重就是观感的*全部*旋钮: `packWaveTilt` 0.03–0.10 读作平静到微风；超过 0.15，闪光 (W7) 会碎成噪声。阵风范围 `0.65 + 0.7·rough` 从平静的 0.65 跨到活跃的 1.35。

**失败与修正。** 波浪方向与闪光光带不对齐: 你扭曲了定义域却没扭曲闪光，或只在一处改了 `packWindAngle`——风必须处处是同一个常量。不随水移动的闪烁「雪花」: 你用*值* (差分) 而非斜率构造了法线——回到 W1 的解析梯度。

## W5. 扩散的圆环

**实现效果。** 从少数几个自身也在游走的源扩散出的同心涟漪——雨点，或者说鱼搅出的动静，但没有鱼。

**数学原理。** 一个环是 `sin(radius·3.5 − time·4.2) · exp(−radius·0.35)`: 一个向外行进、随距离衰减的正弦。每个源位于 `world + lean·9`，其中 `lean` 又是一个慢噪声的*斜率*，因此发射点会漂移。环对表面的贡献是径向的: 沿射线 `normalize(world − source)` 的斜率乘以环的导数；三个源的和在 light 钩子里加到涟漪法线 (W4) 上。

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

**调整。** `radius·3.5` 是以方块计的环波长 (≈1.8)；`time·4.2` 是扩张速度 (≈0.7 环/秒)；`exp(−radius·0.35)` 在约 10 方块外把环抹掉。`f32(i)·17.3` 的种子把三个源的相位错开。

**性能。** 一次三迭代的循环，里面一次噪声斜率: 大约是 W2 扭曲的代价。实在必要就按距离门控。

## W6. 供水面镜像的私有天空

**实现效果。** 用三个常量加太阳算出的反射色——头顶是天顶色、低处是地平线色、天黑后是夜色，外加日落时的一道暖色带和太阳周围的光晕——比每片段调用一次 `bloxdSky()` 便宜得多，还能独立于游戏的天空单独调。

**数学原理。** 反射线的高度 `direction.y` (钳制到 0–1，再 `pow ·0.6` 以加宽地平线带的权重) 在地平线色与天顶色之间混合。日落份额来自太阳高度角——`golden(height)` 在地平线上方一点达到峰值——而两项光晕 (`pow(d, 8)·0.45 + pow(d, 64)·0.6`) 近似 `dot(direction, sun)` 周围的宽晕加亮核。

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

**何时该用 `bloxdSky()`。** 真函数跟随游戏实际的天空 (包括别的包对它的重绘)；上面的私有天空更便宜、更稳定，还能让水的情绪与天空不一致。两者都是*颜色*反射——谁都镜不出地形、玩家或云；没有场景色可采样。跟我们一起念: **没有 SSR**。

**两个白昼信号, 两种职责。** 注意上面的天空 —— 以及下游所有镜像世界的效果 (闪烁色、波峰透光、白帽与泡沫的颜色) —— 跑在 `dayBySun(sun)` 即**太阳高度**上, 而光照管线 ([光照配方 L1](lighting.md)) 跑在 `daylight(light)` 即**天空颜色的亮度**上。参考包对此明说 ("Sky, glints, glow and foam here go by the sun, not daylight()")。规则是:

- **`daylight()`** 回答"这个片元的世界有多亮" —— 它读 `skyLightColour`, 所以在阴影里变暗、跟随自定义天空、在没有太阳的世界也能用。一切*照亮*的东西 —— 分级、方块光、溢光 —— 都要它。
- **`dayBySun()`** 回答"太阳在天空的哪里" —— 它对每个片元都一样, 因为反射描绘的是*镜子看到的场景*, 不是片元自己的光。半个在阴影里的池塘不该映出两个不同的天空; 它的天空、闪烁和泡沫色都跟着唯一的太阳走。
- 两者只在**可见性**上相遇: 片元的 `skyLight` 仍然决定效果是否显示 (映照天空上的 `mix(0.2, 1.0, skyLight)`、光泽上的 `open`) —— 镜子在阴影里变暗, 但从不*改变场景*。

**调整。** 三个天空常量是参考包的，不是游戏的——把它们对齐你的天空配方 ([天空、太阳与月亮配方](sky.md))，或者刻意错开 (暖色天空下更冷的水读作「深」)。`pow(direction.y, 0.6)` 加宽地平线带；0.45–0.8。

## W7. 太阳与月亮闪光

**实现效果。** 太阳 (夜里则是月亮) 在涟漪表面反射出的亮光带: 倾斜法线上的一个**锐波瓣**加它周围的**柔波瓣**——外加昼夜交接、着色与高度上限，让太阳爬高时闪光仍保得住颜色。

**数学原理。** 在*涟漪*法线上做半向量镜面: `facing = dot(rippled, normalize(toEye + toLight))`，然后 `pow(facing, 400)·8` (锐) + `pow(facing, 48)·0.2` (柔)。月亮恰好在太阳的正对面 (`-sun`——引擎把它摆在那里)，它的闪光是太阳的一份 (`MOON_GLINT`)，用自己的颜色。参考包把*着色*求值的高度上限设在 `GLINT_SUN_HEIGHT`，好让低垂的太阳泛金、而正午时整条光带不至于变橙；超过 1 的闪光光量向白混合，而不是被调成金色。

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

**调整。** 指数 400 ≈ 轻度倾斜水面上一个几度宽的太阳；波浪倾斜更强时调低 (240–300)，否则光带会碎。`·8` 的锐增益正是让它*闪光*而非发光的关键——与柔波瓣的 `0.2` 成对使用。`packMoonGlint` 0.3–0.8。

**失败与修正。** 闪光以全强度留进洞穴/夜里: 你漏掉了 `reaching` (天空光 × 阴影)。正午时整个池塘亮起来: `pow(along, 48)` 波瓣太宽——把它的增益降到 0.1。正午出现金色光带: 你把未加上限的 `sun.y` 传进了 `pack_sunColour`。

## W8. 闪烁与固定纹素闪光

**实现效果。** 低垂太阳在水上的闪烁路径: 只有**固定份额的纹素**亮起 (由世界稳定哈希选出，因此相机移动时它们不爬动)，太阳路径的其余部分仍是水——外加漂移噪声峰在近距离撒下的碎光。

**数学原理。** 三个想法叠在一起。(1) **纹素身份**: 一个面的纹素网格每方块 8 个纹素 (`BLOCK_TEXELS`)；`floor(position·8 − normal·0.5)` 是*恰在面内侧*的那个纹素——`−normal·0.5` 避免在两个纹素的哈希之间来回翻转——再加上 `renderOffset·8` 就是世界稳定的。(2) **一个 3D 哈希** (PCG3D，见[数学小技巧](math.md)) 把纹素坐标变成随机值；`step(1 − share, random)` 挑出稀疏的赢家。(3) **涟漪法线上的半向量**决定获胜纹素是否朝向光源；在**纹素中心**求值让整个纹素作为一体开关，这正是「纹素在闪光」而非微闪的观感来源。

纹素中心本身，则是吸附后的位置重新投影回该面所在平面: `centre − normal·dot(centre − position, normal)`。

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

**调整。** `packTexelGlintShare` 0.15–0.5: 低于 0.15 路径发暗，高于 0.5 变成一块亮斑。`packTexelGlintFocus` 300–700，与波浪倾斜反向联动。第二个闪烁噪声里的 `+31.0` 偏移解开两层哈希的耦合；旋转 (`turned`) 防止它们对齐。

**失败与修正。** 相机一动闪光就爬动或换位: 你哈希的是*渲染*纹素坐标，没加 `bloxdRenderOffset()·8`。一个纹素内部逐像素微闪: 你在片段位置而不是纹素中心求值了 `facing`。正午到处闪烁: 干活的正是 `smoothstep(0.70, 0.88, …)` 这个阈值——调高它。

## W9. 波峰辉光、白帽浪与漂移泡沫

**实现效果。** 三层「这里的水本身就是白的」: *透过*波顶的阳光 (一抹青绿色辉光)、高耸粗粝波峰上的白帽浪、灰白的漂移泡沫斑块——全部由 W3 的各层驱动，因此正好落在波浪所在之处。

**数学原理。** 每一层都是对层值加权混合后的一次 `smoothstep`。波峰辉光只看涌浪高度。白帽浪混合涌浪 + 碎浪 + 粗粝 (`0.62 / 0.48 / 0.22`)——帽顶需要*来自多层的能量*，这正是白帽成片出现的原因——外加一个更亮、短命的浪花项。漂移泡沫混合漂移 + 碎浪 + |涌浪| 并按风力缩放；三者都由天空光门控，室内或夜里都不会未经调制地留存 (它们确实会经 `mix(0.4, 1.05, day)` 混入白昼亮度)。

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

**调整。** `packWhitecapStrength` 0.08 是刻意收敛的——0.2 读作风暴；搭配调高的 `packWindStrength`。波峰辉光的 `vec3f(0.04, 0.30, 0.32)` 之所以是青绿色，*是因为*它模仿光穿过水体；换成白色 tint 就读作泡沫了。

**失败与修正。** 整片湖均匀起沫: 白帽阈值掉出了你的层混合范围——把 `smoothstep(0.72, 0.96, …)` 重新对中到 `swell·0.62 + chop·0.48 + rough·0.22` 实际能达到的区间 (把它一次性打印进颜色里看看)。室内也起沫: 缺了 `skyLight` 门控。

## W10. 深度: 吸收、不透明度与 strict 下限

**实现效果。** 在真实水底之上变暗、变实的水: 浅滩保持青绿色，深处泛蓝——用的是液体限定的深度读取。在没有 `BLOXD_SCENE_DEPTH` 的地方 (地形类变体从来没有它)，一个常量假定深度让代码路径保持一致。

**数学原理。** Beer–Lambert 吸收 `1 − exp(−thickness·k)`: 「深色」tint 的份额随视线穿过的水量上升。厚度来自 `bloxdOpaqueBehind()`: 顶面取落到水底的落差 (`position.y − behind.position.y`)；侧面取沿视线方向的剩余距离 (`behind.distance − distance(eye, position)`)；未命中 (`behind.hit == false`，后面是天空) 则回退到一个大常量。游戏自身的角落明暗 (它在水面上的顶点 AO) 靠除掉默认水色得以保留: `surface.colour / DEFAULT_WATER` 剩下一个纯明暗项，供你乘上自己的 tint。不透明度随深度上升 (介于两个 alpha 之间)，并且——刻意*不*按菲涅尔——朝掠射角均匀抬升；strict 游戏里的水永远不会比引擎自身的 alpha 更透明。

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

**完整的不透明度堆栈，按参考包的顺序。** 上面的清单只展示了水深核心；实际发布的 `bloxdLiquidSurface` 在同一处组合五项——每个特性一项：水深主体 (`SHALLOW_ALPHA`→`DEEP_ALPHA`，随厚度) → 均匀掠射混合 → 开启 `SPARKLES` 时固定纹素**加**不透明度 (`+ glint.x · TEXEL_GLINT · TEXEL_GLINT_ALPHA`——闪光的纹素读起来是*浮在*水面上的光，而不是贴在下面的贴花，W8) → 开启 `BLOXD_SCENE_DEPTH` 时岸沫取 **max** (`max(alpha, foam · FOAM_OPACITY)`——泡沫绝不透光，W11) → 之后才是 strict 下限和截断。先加后 max，从不用嵌套 mix：每个特性恰好贡献一项，关掉它不必动别人。

**约束。** `bloxdOpaqueBehind()` 只能在 surface/light 钩子里、且只在定义了 `BLOXD_SCENE_DEPTH` 之处调用——恒为液体变体，绝不是地形。此外没有别的深度缓冲: 做不了地形对地形的软阴影，也没有景深。

**调整。** `packDeepening` 0.15–0.35 (0.2 ≈ 5 方块处 63% 深)。两个 alpha 必须跨在游戏自身的 alpha 两侧，否则 strict 下限会让其中之一沦为谎言；进游戏查一下 `s.alpha`。`packGrazingAlpha` 之所以存在，是因为菲涅尔驱动的不透明度会让远处的水变成镜子——均匀的掠射项读起来更像水。

**失败与修正。** 水在水底之上一片黑: 顶面需要的是垂直落差，你却用了 `through` (一段距离)——保留那个 `select`。无泡沫的岸看着正常，但悬挑*下方*的岸会闪出深色: 那里的 `behind.position` 是悬挑的底面；W11 的深度淡出会处理它。

## W11. 岸边泡沫

**实现效果。** 一条紧贴水缘的气泡带——*跟随岸的形状*、来回拍打、每个纹素有自己的颗粒与气泡周期——除 `bloxdOpaqueBehind()` 以外，不需要任何关于岸的信息。

**数学原理。** 穿过一个水纹素的视线击中它后面的不透明面: 方块**侧面** (整数 x 或 z 处)、岸堤**顶面** (整数 y，恰在水面之下)，或水底。分类出是哪一种 (整数偏移 `abs(behind − round(behind)) < 0.05`，再用后面那个面的法线破平局) 便知道岸平面在哪里；纹素到该平面的距离，经**沿视线的透视缩短** (`gap = reach · max(along/across, 1)`)，就是眼睛实际看到的岸距。对这个 gap 的一条 `smoothstep` 带就是泡沫；它在视线必须伸到岸堤*下方*的地方淡出 (`deepest` 项)，以一条相位沿岸推进的正弦拍打，每个纹素再以一个固定哈希 (`grain`) 加一条慢气泡正弦抖动自己的触及距离。波高轻轻推挤边缘，让泡沫随涌浪呼吸。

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

**导数法线的注意事项。** `cross(dpdx(p), dpdy(p))` 重建的是后面那个面的法线——但引擎的分析器**翻转 `dpdy`** (屏幕 y 朝下)，因此叉积可能指向面内而非面外。参考包只用它的*绝对*值 (分类时破平局)。如果需要有符号的朝向，在已知朝上的几何上用 `select(n, -n, dot(n, vec3f(0.0, 1.0, 0.0)) < 0.0)` 翻转——或者干脆别翻: 参考包用 `abs()` 一直没问题。另外要**在任何提前 `return` 之前**计算它，包括 emissive 那一处: 导数读取相邻像素的值，某个辅助调用若在算出 `behind` 之前就提前返回，整个 quad 共享的导数便成了垃圾。

**为什么要 `hourCycle`?** `bloxdSeconds()` 在 3600 处回绕。以原始秒数驱动的拍岸正弦每小时跳一次；改以 `fract(hour · floor(cyclesPerHour))` 驱动，则每小时*恰好*跑完整数个周期，回绕便不可见。(模式与替代方案: [数学小技巧](math.md)。)

**调整。** `packFoamWidth` 0.4–1.5 方块；`packFoamSolid` 0.3–0.6 塑造边缘 (实心核、快速衰减)。`packFoamGrain` 0.3 意味着一个纹素的触及距离有 ±0.15 方块的变化——石岸就调大。`packShoreDepth` 调小 (0.5) 会把泡沫从陡岸上收走。

**失败与修正。** 泡沫跟着*相机*而不是岸走: `centre` 用了渲染坐标、哈希却用了世界纹素——坐标系一混，岸就会晃；保持一致 (几何用渲染坐标、哈希用世界纹素，是可行的组合)。船/玩家底下有泡沫: 它们是模型——`behind` 是它们身后的地形，所以泡沫会透出来；可以接受。泡沫以统一的宽度环绕小岛: 这正是设计意图——*带*是均匀的，颗粒不是；调大 `packFoamGrain`/`packFoamBubble`。

## W12. surface → light 交接

**实现效果。** surface 钩子的全部分析——各层、涟漪法线、厚度、泡沫、闪光——交给**在同一片段内**随后运行的 light 钩子，无需任何重算。

**数学原理。** 两个钩子都嫁接进同一个片段着色器: surface 钩子在中段 (雾混合之前)，light 钩子在末尾 ([钩子接入内部机制](../internals/hook-invocation.md))。因此 surface 钩子写入的模块级 `var<private>` (WGSL 中零初始化) 在同一片段里可以被 light 钩子读到。结构体内的条件字段 (`#ifdef`) 让 strict 与关闭特性的变体都能编译通过。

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

**交接的规则。**
- light 钩子在 surface 钩子*之后、针对同一片段*运行——绝不要假设它能跨片段或跨绘制成立。
- `var<private>` 从零开始: 某个变体缺 surface 钩子 (或在写入前提前返回) 的包，读到的仍是正常的零。
- 在任何提前 `return` **之前**写好结构体，否则后续片段的辅助调用可能污染导数 (W11 的注意事项)，你自己的 light 钩子也会读到陈旧的零。
- 条件字段: 用 `#ifdef` 包起额外字段，与引擎自己的结构体如出一辙 ([预处理器](../api/preprocessor.md))。

**失败与修正。** 上一帧的值在闪烁: 你把全局写进了一个并非每个片段都会运行的分支——每次调用都写满一份完整的默认值。从水里向外看水发白: `dot(normal, toEye) > 0` 的外侧检查在你的法线约定下反了。

## 调整表 (参考值，非标准)

参考包的水常量——每个值都是那个包的*选择*，这里连同其可用范围一并列出，方便你为自己的天空与风重新调校，而不是盲目继承:

| 常量 | 参考值 | 范围 | 控制什么 |
|---|---|---|---|
| `WAVE_SPEED` / `FLOW_SPEED` | 0.65 / 1.5 | 0.3–1.2 / 0.5–3 | 动画速率 / 顺流漂移 (方块/秒) |
| `WAVE_TILT` / `DRIFT_TILT` / `CHOP_TILT` | 0.06 / 0.09 / 0.018 | 0.03–0.15 | 各层的法线倾斜 |
| `WIND_ANGLE` / `WIND_STRENGTH` | 45° / 0.66 | 0–360° / 0–1 | 风向 / 圆环与泡沫的缩放 |
| `RING_STRENGTH` | 0.35 | 0–1 | 圆环振幅 |
| `REFLECTIVITY` | 0.6 | 0.3–0.9 | 镜像天空的混入份额 |
| `SUN_GLINT` | 0.5 | 0.2–1.0 | 闪光波瓣 |
| `TEXEL_GLINT_SHARE` / `TEXEL_GLINT_FOCUS` / `TEXEL_GLINT_ALPHA` | 0.3 / 450 / 0.6 | 0.15–0.5 / 300–700 / 0.3–0.8 | 稀疏的闪光纹素 / 其宽度 / 它们增加的不透明度 |
| `SHALLOW_TINT` / `DEEP_TINT` / `DEEPENING` | 见 W10 | — | 吸收颜色与速率 |
| `SHALLOW_ALPHA` / `DEEP_ALPHA` / `GRAZING_ALPHA` | 0.45 / 0.82 / 0.5 | — | 不透明度、深度与掠射 |
| `WHITECAP_STRENGTH` / `CREST_GLOW_STRENGTH` / `DRIFT_FOAM_STRENGTH` | 0.08 / 0.5 / 0.32 | 0–0.3 / 0–1 / 0–0.6 | W9 的各层 |
| `FOAM_WIDTH` / `FOAM_SOLID` / `FOAM_GRAIN` / `FOAM_BUBBLE` / `FOAM_LAP` | 见 W11 | — | 岸边泡沫带 |

## 性能说明

- 完整系统的开销是**零纹理读取**: 每片段约 6 次噪声斜率 (每次 4 哈希) 加 6 次正弦。参考包给的免测量建议: 先发布涌浪加一个闪光；再加层、再测量 ([性能](../guides/performance.md))。
- 按距离门控: 参考包的闪烁项在 24→70 方块之间淡出 (`near`)；圆环与纹素闪光照做。
- light 钩子里的 `fogAlpha` 提前退出，在雾已经取胜时跳过全部着色——地平线处的水几乎免费。
- `#ifdef` 特性开关 (`SPARKLES`、`RINGS`……) 是给*你*的编写期开关: 它们改变你发布的是哪个包，而不是单个包的运行时开销 (每个开关组合都是一个不同的已编译包)。

## 相关

- [让水看起来自然](../guides/water.md) — 本页所立足的菲涅尔/闪光基础
- [液体配方](liquids.md) — 简单的整池效果
- [数学小技巧](math.md) — 本页用到的哈希、噪声与周期
- [包架构](../guides/architecture.md) — surface→light 交接的来龙去脉
- [天空、太阳与月亮配方](sky.md) — 你的私有镜像所模仿的天空
