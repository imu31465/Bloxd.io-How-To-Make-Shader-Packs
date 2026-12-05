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

最后一行是把哈希变成数值的位运算习惯用法: `v >> vec3u(8)` 保留每个通道的高 24 位 (离散度足够, 已经过雪崩混合), `/ 16777216.0` —— 即 ÷2²⁴ —— 把它们映射到 0–1。

### 一个哈希, 多条流: 加盐单元格

`hashCell` 一次调用的三个随机数*彼此*独立, 但哈希**同一个单元格**的两个效果会拿到*相同的*三个值 —— 会闪烁的纹理格永远在同一时刻起泡。参考包的加盐习语解决了这个问题: 给每个效果自己固定的偏移, 哈希加盐后的单元格。**一个哈希函数, 想要多少条独立随机流都行:**

```wgsl
let glint = pack_hashCell(texel + vec3i(5, 0, 37));      // 水面的纹理格闪烁
let foam  = pack_hashCell(texel + vec3i(0, 77, 0));      // 岸边泡沫的颗粒
let white = pack_hashCell(texel + vec3i(0, 1048576, 0)).x; // 冰用的第 4 个值
```

**任意不同的整数偏移**都给出互不相关的流: PCG3D 是置换哈希, 不同的整数输入各自独立地雪崩 —— 参考包用小偏移 (5, 0, 37) 和 (0, 77, 0) 与用远偏移一样随意。像 (0, 1048576, 0) 这样的远偏移 ("上方很远的纹理格") 是双保险: 它绝不会撞上其他效果可能哈希到的真实相邻单元格, 在源码里也显得刻意。*不能*做的是把一个盐复用于两个效果 —— 那正是这个习语要防止的冲突。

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

## select(): WGSL 没有的三元运算符

WGSL **没有 `?:` 运算符**。所有"这个值取决于条件"都是 `select()`, 而它的参数顺序是经典 bug —— **假值在前**:

```wgsl
select(falseValue, trueValue, condition)   // = condition ? trueValue : falseValue
```

```wgsl
// 太阳的方向, 夜里是月亮的 (正好相反) —— 无分支。
let halfway = toEye + select(sun, -sun, moon);
```

标量形式替代三元运算符。**向量形式是逐分量选择**, 这才是它真正发挥作用的地方:

```wgsl
// 每个轴按自己的符号前进 —— 一行顶四种分支组合。
let forward = delta > vec2f(0.0);                    // vec2<bool>
let texelStep = select(vec2f(-1.0), vec2f(1.0), forward);
// texelStep.x = delta.x > 0 ? 1 : -1, 与 texelStep.y 无关
```

这就是逐纹理格行进 ([云配方 C7](clouds.md)) 的步进: 下一条边在 x 还是 z 跨越, 每个轴自己决定。在 GLSL 里你会写两个三元运算符或一串 if; `select` 用一个表达式完成整个向量。参考包里的更多形态:

```wgsl
select(through, depth, top)        // 顶面 ? 落到底部的距离 : 沿视线的距离
select(0.0, fade, share < 1.0)     // 云量: 真的有云才有值
select(byDay, byNight, moonward)   // 太阳的闪烁色, 或月亮的
select(1.0, unshadowed, smoothstep(0.0, 0.25, facing))  // 诚实条款的混合
```

**无分支之所以重要**, 不是为了速度 (短分支反正会被拉平): `select` *读起来像一个值*。用嵌套 `select` 搭出的颜色, 每个量就是一个表达式 —— 没有沿 if 链被改写的 `var`, 没有穿透, 没有顺序错乱 —— 参考包正是靠这个把整个着色管线保持可读。条件可以正常组合 (`select(a, b, c1 && c2)`)。

**细则。** 条件必须是 `bool` (或与操作数长度匹配的 `vecN<bool>` —— 没有隐式数值真值); 两个值必须同类型; 也没有多路形式 —— 从 N 个值里选是一个二路 `select` 链, 或者用 `i32` 索引的数组。

## 数学在哪里舍入: f32()、i32() 与表达式形状

浮点 WGSL 的两个事实决定了计算在哪里舍入, 参考包对两者都特意加了注释 ("only set how the maths rounds" —— 两次)。

**1. const 表达式只在最后舍入一次。** `const` 初始化式里字面量之间的运算在 WGSL 的 AbstractFloat —— 理想实数 —— 中求值, 结果在值具体化的地方一次性舍入到 f32。同样的运算作用在**运行时值**上则**每次运算都舍入**。所以 `const X = 0.1 * 0.7;` (理想实数精确相乘, 舍入一次) 和用携带 `f32(0.1)` 比特的 `a` 写的 `let x = a * 0.7;` (两个操作数都已舍入, 乘法再舍入一次) 可能差在最后一位。显式的 `f32(...)` 钉住边界 —— 值*在转换处*变成 32 位 float, 周围的一切都是明确的 f32 运算。参考包在设置进入表达式的地方套上转换, 并两次注释了意图 —— "只决定数学怎么舍入":

```wgsl
let height = f32(RING_STRENGTH) * 0.04 * (0.6 + 0.4 * f32(WIND_STRENGTH));
let gain = 1.0 + blue * (f32(COOL_GAIN) - 1.0);
```

**2. f32 运算不满足结合律。** 两个代数上相等的表达式舍入结果不同: 参考包把波纹的外向向量算成 `away = world - source`, 其中 `source = world + lean * 9.0` —— 而不是等价的 `-lean * 9.0` —— 并注明这个选择只关乎舍入。走长路径时, 每次减法都发生在以函数其余部分同样的方式舍入过的值之间。

**经验法则。**

- 在值喂给**判断**的地方 —— `step`/`smoothstep` 阈值、哈希输入、精确比较 —— 提前固定舍入 (`f32(K)` 尽早)。那里的 ULP 差异可能翻转一个纹理格; 在颜色数学里永远看不出来。
- `i32(x)` **向零截断** —— 对"合多少个整纹理格" (`i32(ahead)`) 是对的, 负数需要向下取整时 (`floor` 先行) 是错的。
- 整数操作数必须类型对齐: 参考包写 `bloxdRenderOffset() * i32(BLOCK_TEXELS)` —— 是 `vec3i × i32`, 不是 `vec3i × f32`.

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
