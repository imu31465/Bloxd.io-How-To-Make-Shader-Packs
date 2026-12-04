# 数学小技巧

> 目标API: 5 · 状态: Verified (已移植到当前API — 建议实机复核)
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

## 稳定的随机与噪声

引擎自带八个读它自己噪声纹理的噪声函数 ([函数](../api/functions.md))。仍有两种情形需要**包侧**的哈希与噪声: 你想要的尺度是纹理的 256 周期盖不住的，或者——最常见的原因——你需要*同一批*随机值喂给好几个效果 (会闪光的那个纹素，正是会起泡的那个纹素)。以下是参考包的积木，全部是经过验证的包侧数学:

### Hash without Sine (2D、单值)

Dave Hoskins 的哈希 ([shadertoy.com/view/4djSRW](https://www.shadertoy.com/view/4djSRW))。不含三角函数，因此大坐标下性质不丢——经典的 `fract(sin(dot(...)))` 哈希则会丢。

```wgsl
// One random value in 0-1 per 2D point.
fn pack_hash2(cell: vec2f) -> f32 {
    var p3 = fract(cell.xyx * 0.1031);
    p3 = p3 + dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
}
```

### PCG3D (3D、三个值)

出自 Jarzynski 与 Olano 的《Hash Functions for GPU Rendering》(JCGT 2020)。每个整数**单元格**给出三个随机值——「这个纹素自己挑自己的行为」的主力: 闪光份额、周期相位、泡沫颗粒。请喂它*整数*单元格 (`vec3i`)；位转换正是精髓所在。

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

需要同一单元格的**第四个**独立值? 哈希一个很远的单元格: `pack_hashCell(cell + vec3i(0, 1048576, 0)).x`。偏移是任取的，但必须很大——小偏移会与基础哈希相关。

### 值噪声与它的解析梯度

值噪声对单元格四个角的哈希做插值。配上**五次**缓动，插值二阶可导且导数精确，于是噪声的斜率从同样四个哈希里直接出来——不用有限差分，也没有额外的纹理读取。`(value, d/dx, d/dy)` 三元组正是倾斜水面 ([水的配方](water.md))、扭曲波浪定义域所用的东西。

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

引擎的 `bloxdValueNoise2dSlope` 从噪声纹理给出同样的 `(value, slope)` 形状——它的 256 周期与量化合用时优先选它；当多个效果必须共享同一个哈希、或需要任意尺度时，就自己写 (如上)。**定义域扭曲**——求值之前先用另一个噪声的斜率位移采样点——把笔直的条带变成游走的条带；完整示例见[水的配方 W2](water.md)。

## 小时计时器上的免回绕周期

`bloxdSeconds()` 每 3600 秒回绕一次。直接拿它做动画，你的效果每小时跳一次。修法: 每小时跑**恰好整数个周期**，让回绕落在两个周期之间:

```wgsl
// 0-1 through a cycle that repeats floor(cyclesPerHour) times an hour.
fn pack_hourCycle(cyclesPerHour: f32, offset: f32) -> f32 {
    let hour = (bloxdSeconds() % 3600.0) / 3600.0;
    return fract(hour * floor(cyclesPerHour) + offset);
}
// 7-second lapping: pack_hourCycle(3600.0 / 7.0, 0.0)
// Per-texel 5-10 s glint cycle: pack_hourCycle(360.0 + random.x * 360.0, random.y)
```

`floor` 很要紧: 非整数的周期数会在小时边界留下半截周期——跳得小一点，但仍是跳。偏移量 (比如一个逐纹素随机值) 把相位错开，谁都不会齐声眨眼。([时间与动画](animation.md) 讲回绕本身；*必须*非整数的周期应直接读 `bloxdSeconds()` 并接受接缝，或在指「一天中的时刻」时改由 `bloxdSunDirection()` 驱动。)

## 亮度: 两个标准，一个决定

```wgsl
// BT.601 — the older video standard (what most shader examples use)
fn pack_luma601(c: vec3f) -> f32 { return dot(c, vec3f(0.299, 0.587, 0.114)); }
// BT.709 — relative luminance, the perceptually-current one (the reference pack's)
fn pack_luma709(c: vec3f) -> f32 { return dot(c, vec3f(0.2126, 0.7152, 0.0722)); }
```

饱和度与曝光的活儿请用 709 (色彩科学里「亮度」说的就是它)；只需要「大概多亮」的场合用 601 就好。差异不大但成体系——每个包选定一个，免得你自己的分级彼此打架。

## 峰值通道

```wgsl
fn pack_peak(c: vec3f) -> f32 { return max(c.r, max(c.g, c.b)); }
```

最亮的通道。凡是问「*再亮会不会削顶?*」的地方都用它 (而不是亮度)——不透明度下限、增白 (`mix(colour, vec3f(pack_peak(colour)), amount)` 朝*自己的峰值*去饱和，读作苍白而不是纯白)，以及下面的软削波。

## 软削波: 越过 1 的同时保住色相

硬 `clamp` 把过亮的闪光变成一块块平坦的纯色。软削波在峰值越过拐点时把**整个颜色**按比例缩小、沿一条双曲线缓缓压向 1——于是各通道保持比值，色相得以幸存:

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

`knee` 0.85–0.95: 缓动的起点。远超 1 的值 (亮度 8 的闪光) 被压回 ~1，却从不摊平成纯白矩形。这是分级的「色调映射」那一半；饱和度/中间调的那一半见[光照配方](lighting.md)。

## 相关

- [函数](../api/functions.md) — 引擎的八个噪声函数
- [水的配方](water.md) — 噪声斜率、扭曲与哈希的实战
- [冰的配方](ice.md) — 逐纹素哈希与占空比周期
- [时间与动画](animation.md) — 3600 秒回绕与其他时间事实
