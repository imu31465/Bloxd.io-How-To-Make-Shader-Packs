# 天空、太阳与月亮配方

> 目标API: 5 · 状态: Analyzed (依 v5 标头撰写；全部代码块均通过 8 种变体的 WGSL 验证器，并在离线 WebGPU 环境中完成渲染验证 — 尚未实机复核)

Sky 钩子绘制的是大地天空的颜色——这也是天空交给你的唯一画布。引擎自带的太阳、月亮和星星**没有钩子**：它们是带纹理的 billboard，由引擎在你的天空颜色*之后*、雾的*上方*绘制。着色器包*能*做的有两件事，这两个杠杆合起来足以重塑整片天空：

1. **重绘天空** —— `bloxdSkyLight` 逐像素输出颜色，输入是 `sky.direction`、游戏的天空设置以及太阳/月亮/星星的不透明度 ([Sky 钩子](../api/hooks.md))。
2. **设置云量** —— 逐像素调用 `bloxdSetCloudCover(cover)` (仅 Sky 钩子)。引擎按「*留下的晴朗份额*」绘制星星、太阳和月亮，因此 cover 为 1 时它们在该处被藏起来: 躲进你的云、画出的天际线，或你接下来要画的替代太阳后面。

引擎画了什么、按什么顺序画，请先阅读[太阳与月亮](../internals/sun-and-moon.md)。云的配方在单独一页: [云的配方](clouds.md)。

## 隐藏原生太阳 (关键技巧)

```wgsl
// 与太阳方向垂直的稳定「右」向量。
fn pack_sunRight(sunDir: vec3f) -> vec3f {
    let up = select(vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), abs(sunDir.y) < 0.99);
    return normalize(cross(up, sunDir));
}

// 原生太阳的角半宽: 1x1 billboard 平面，宽度为其距离的 12%。
// atan(0.12 / 2) = 0.0599。
const packSunHalfWidth = 0.0599;

// 隐藏原生太阳的 cover: billboard 是半宽为 packSunHalfWidth 的正方形，
// 四角位于其 sqrt(2) 倍距离处。用约 1.05 倍半径的圆盘、边缘羽化，
// 即可盖住正方形任何朝向的四个角。
fn pack_hideSunCover(u: f32, v: f32) -> f32 {
    let r = length(vec2f(u, v)) / (packSunHalfWidth * 1.4142);
    return 1.0 - smoothstep(1.03, 1.15, r);
}
```

下面每个形状配方共用的模式: 算出该像素相对太阳的角偏移 `(u, v)`，用一块 cover 圆盘把原生 billboard 藏到身后，再在同一位置把自己的形状画进天空颜色。把一切乘上 `sky.sunOpacity`，让你的太阳跟随游戏自身的昼夜可见性；并以 `bloxdSunDirection()` 非零作为守卫条件。

## S1. 暖色 tint (一行重绘)

基线做法: 从 `bloxdDefaultSkyLight` 出发做 tint。下面的一切都是它的变体。

```wgsl
fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    var out = bloxdDefaultSkyLight(sky);
    let warm = 1.0 - smoothstep(0.35, 0.0, sky.direction.y);   // 靠近地平线更强
    out.colour = mix(out.colour, out.colour * vec3f(1.04, 0.94, 0.86), warm * 0.5);
    return out;
}
```

> 默认天空是读取 `luminance` / `turbidity` / `rayleigh` / `tint` 的 Preetham 式散射模型。直接覆盖 `colour` 会把它整个替换掉；默认天空自带的小太阳圆盘 (约半度，是天空颜色的一部分——不是 billboard) 也会随之而去，除非你从 `bloxdDefaultSkyLight` 出发。

## S2. 菱形太阳

经典的「我在某个包里见过」的效果: 把引擎的方形太阳换成菱形。先藏，再画。

```wgsl
// 与太阳方向垂直的稳定「右」向量。
fn pack_sunRight(sunDir: vec3f) -> vec3f {
    let up = select(vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), abs(sunDir.y) < 0.99);
    return normalize(cross(up, sunDir));
}

// 原生太阳的角半宽 (atan(0.12 / 2))。
const packSunHalfWidth = 0.0599;

// 隐藏原生太阳的 cover: 一块盖住其四角的不透明圆盘。
fn pack_hideSunCover(u: f32, v: f32) -> f32 {
    let r = length(vec2f(u, v)) / (packSunHalfWidth * 1.4142);
    return 1.0 - smoothstep(1.03, 1.15, r);
}

fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    var out = bloxdDefaultSkyLight(sky);
    let sunLen = length(bloxdSunDirection());
    if (sunLen > 0.0 && sky.sunOpacity > 0.0) {
        let sunDir = bloxdSunDirection() / sunLen;
        let right = pack_sunRight(sunDir);
        let trueUp = cross(sunDir, right);
        // 相对太阳中心的角偏移 (弧度)。
        let u = dot(sky.direction, right);
        let v = dot(sky.direction, trueUp);

        // 1. 把原生 billboard 太阳藏到我们绘制的形状后面。
        bloxdSetCloudCover(pack_hideSunCover(u, v));

        // 2. 画替代品: 菱形 |u| + |v| < 1 (以半宽为单位)。
        let d = (abs(u) + abs(v)) / packSunHalfWidth;
        let diamond = 1.0 - smoothstep(0.86, 1.0, d);
        // 边缘内侧一圈暖色 rim。
        let rim = smoothstep(0.55, 0.86, d) * diamond;
        let sunColour = mix(vec3f(1.00, 0.99, 0.92), vec3f(1.00, 0.82, 0.45), rim);
        out.colour = mix(out.colour, sunColour, diamond * sky.sunOpacity);
    }
    return out;
}
```

把 `packMoonHalfWidth = 0.0500` 与 `-bloxdSunDirection()` 代入同一结构，即可替换月亮 (见 S5)。

## S3. 形状库

只需换掉掩码——其余部分与 S2 相同。距离以原生半宽为单位 (1.0 = 原生太阳的半宽)，每个掩码内部返回 1、外部返回 0，边缘羽化。

```wgsl
fn pack_shapeDisc(u: f32, v: f32, radius: f32) -> f32 {
    return 1.0 - smoothstep(radius * 0.92, radius, length(vec2f(u, v)));
}

fn pack_shapeSquare(u: f32, v: f32, half: f32) -> f32 {
    let d = max(abs(u), abs(v)) / half;
    return 1.0 - smoothstep(0.92, 1.0, d);
}

fn pack_shapeDiamond(u: f32, v: f32, half: f32) -> f32 {
    let d = (abs(u) + abs(v)) / half;
    return 1.0 - smoothstep(0.86, 1.0, d);
}

// 四芒星: 尖端比腰部伸得更远的菱形。
fn pack_shapeStar4(u: f32, v: f32, tip: f32, waist: f32) -> f32 {
    let d = (abs(u) + abs(v)) / mix(waist, tip, abs(abs(v) - abs(u)) / max(abs(u) + abs(v), 1e-5));
    return 1.0 - smoothstep(0.86, 1.0, d);
}
```

## S4. 辉光与颜色

光晕只需一个关于太阳夹角的 smoothstep，颜色则可以联动太阳高度，让低垂的太阳偏橙。

```wgsl
fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    var out = bloxdDefaultSkyLight(sky);
    let sunLen = length(bloxdSunDirection());
    if (sunLen > 0.0 && sky.sunOpacity > 0.0) {
        let sunDir = bloxdSunDirection() / sunLen;
        let angle = acos(clamp(dot(sky.direction, sunDir), -1.0, 1.0));

        let halo = pow(1.0 - smoothstep(0.0, 0.5, angle), 2.0);       // 宽而柔和
        let core = pow(1.0 - smoothstep(0.0, 0.09, angle), 1.5);      // 紧实核心
        let glow = (halo * 0.35 + core * 0.65) * sky.sunOpacity;
        // 太阳越接近地平线越偏橙。
        let lowness = 1.0 - clamp(sunDir.y * 3.0, 0.0, 1.0);
        let glowColour = mix(vec3f(1.00, 0.95, 0.80), vec3f(1.00, 0.55, 0.25), lowness);
        out.colour += glow * glowColour * (1.0 - out.colour);
        out.colour = clamp(out.colour, vec3f(0.0), vec3f(1.0));
    }
    return out;
}
```

## S5. 自制月亮

原生月亮是一块淡色方形 billboard (宽度为其距离的 10%，半宽 `atan(0.10 / 2) = 0.05`)，永远位于太阳的正对面。用同样的方法藏起它，再画一弯月牙——或一轮用哈希「月海」和淡淡光晕装点的满月。

```wgsl
// 与某方向垂直的稳定「右」向量。
fn pack_sunRight(sunDir: vec3f) -> vec3f {
    let up = select(vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), abs(sunDir.y) < 0.99);
    return normalize(cross(up, sunDir));
}

const packMoonHalfWidth = 0.0500;   // 原生月亮的半宽 (atan(0.10 / 2))

fn pack_hideMoonCover(u: f32, v: f32) -> f32 {
    let r = length(vec2f(u, v)) / (packMoonHalfWidth * 1.4142);
    return 1.0 - smoothstep(1.03, 1.15, r);
}

fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    var out = bloxdDefaultSkyLight(sky);
    let sunLen = length(bloxdSunDirection());
    if (sunLen > 0.0 && sky.moonOpacity > 0.0) {
        let moonDir = -bloxdSunDirection() / sunLen;      // 月亮在太阳的反方向
        let right = pack_sunRight(moonDir);
        let trueUp = cross(moonDir, right);
        let u = dot(sky.direction, right) / packMoonHalfWidth;    // 以半宽为单位
        let v = dot(sky.direction, trueUp) / packMoonHalfWidth;

        bloxdSetCloudCover(pack_hideMoonCover(u, v));

        // 满月圆盘……
        let disc = 1.0 - smoothstep(0.92, 1.0, length(vec2f(u, v)));
        // ……减去一块向左上偏移的圆盘: 月牙。
        let bite = 1.0 - smoothstep(0.92, 1.0, length(vec2f(u - 0.55, v - 0.35)));
        let moonMask = disc * (1.0 - bite * 0.92);

        // 表面细节: 用噪声格点廉价地哈希出「月海」。
        let cell = bloxdValueNoise2dLattice(vec2i(i32(u * 8.0), i32(v * 8.0)) + vec2i(190, 88));
        let maria = smoothstep(0.35, 0.65, cell.x);
        let moonColour = mix(vec3f(0.93, 0.93, 0.90), vec3f(0.70, 0.71, 0.74), maria);

        let halo = pow(1.0 - smoothstep(0.0, 0.25, length(vec2f(u, v))), 2.0);
        out.colour = mix(out.colour, moonColour, moonMask * sky.moonOpacity);
        out.colour += halo * 0.06 * vec3f(0.85, 0.88, 1.00) * sky.moonOpacity;
        out.colour = clamp(out.colour, vec3f(0.0), vec3f(1.0));
    }
    return out;
}
```

> 游戏在黎明或黄昏同时显示两个天体时，太阳和月亮位于天空两侧，两块 cover 圆盘不会打架。cover 会把星星、太阳**和**月亮一起隐藏——藏到一块月亮大小的圆盘后面，这正是你想要的效果。

## S6. 自制星空

用全屏 cover 藏掉引擎的星立方，再用值噪声格点撒上自己的星星——这正是标头自己建议的用法 (「在网格的每个单元格中散布星星」)。八面体映射把每个方向转换为方形单元格地址，让星星在整个天球上保持大致均匀的圆形。

```wgsl
fn pack_octa(dir: vec3f) -> vec2f {
    let n = dir / (abs(dir.x) + abs(dir.y) + abs(dir.z));
    var uv = n.xy;
    if (n.z <= 0.0) {
        uv = (vec2f(1.0) - abs(vec2f(n.y, n.x)))
             * vec2f(select(f32(-1.0), f32(1.0), n.x >= 0.0),
                     select(f32(-1.0), f32(1.0), n.y >= 0.0));
    }
    return uv;
}

const packStarGrid = 24.0;   // 沿八面体单面棱边的星单元格数

fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    var out = bloxdDefaultSkyLight(sky);
    if (sky.starOpacity > 0.0) {
        // 用 cover 把引擎的星立方完全藏起来。
        bloxdSetCloudCover(1.0);

        // 八面体网格的每个单元格放一颗候选星。
        let uv = pack_octa(sky.direction) * packStarGrid;
        let cell = floor(uv);
        let inCell = uv - cell - vec2f(0.5);
        let hash = bloxdValueNoise2dLattice(vec2i(cell));          // 4 个随机通道
        let present = select(0.0, 1.0, hash.x > 0.82);             // 约 18% 的单元格
        let jitter = vec2f(hash.y, hash.z) - vec2f(0.5);           // 单元格内的位置
        let offset = inCell - jitter * vec2f(0.7);
        let star = present * (1.0 - smoothstep(0.0, 0.09, dot(offset, offset)));
        // 闪烁，以及少数亮星。
        let twinkle = 0.72 + 0.28 * sin(bloxdSeconds() * (1.5 + 2.0 * hash.w) + hash.y * bloxdTau);
        let bright = 0.35 + 0.65 * smoothstep(0.82, 1.0, hash.x);
        let col = out.colour + vec3f(0.9, 0.93, 1.0) * star * bright * twinkle * sky.starOpacity;
        out.colour = clamp(col, vec3f(0.0), vec3f(1.0));
    }
    return out;
}
```

与[夜间表现设计](../guides/night.md) (太阳落到地平线下时压暗地形) 和 S5 的月亮组合使用。在太阳静止的世界中 `starOpacity` 始终为 0，这个钩子什么也不做——这正是正确且安全的行为。

## S7. 日出与日落光带

不需要 cover——只需一段跟随太阳方位与高度的地平线渐变。它单独看效果就不错，还能叠在任何太阳形状之下。

```wgsl
fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    var out = bloxdDefaultSkyLight(sky);
    let sunLen = length(bloxdSunDirection());
    if (sunLen > 0.0 && sky.sunOpacity > 0.0) {
        let sunDir = bloxdSunDirection() / sunLen;
        let horizonness = 1.0 - smoothstep(0.0, 0.35, abs(sunDir.y));          // 太阳贴着地平线
        let cosAzimuth = dot(normalize(vec3f(sky.direction.x, 0.0, sky.direction.z)),
                             normalize(vec3f(sunDir.x, 0.0, sunDir.z)));
        let towardSun = smoothstep(-0.2, 1.0, cosAzimuth);                     // 该像素朝向太阳
        let band = 1.0 - smoothstep(0.0, 0.45, sky.direction.y);               // 贴近地平线

        let warm = horizonness * towardSun * band;
        let cool = horizonness * (1.0 - towardSun) * band * 0.5;
        var col = mix(out.colour, vec3f(1.00, 0.45, 0.18), warm * 0.75);
        col = mix(col, vec3f(0.35, 0.35, 0.55), cool);
        out.colour = col;
    }
    return out;
}
```

## 限制与细则

- **原生天体本身无法变形。** 它们没有钩子；「改变」太阳的唯一方式就是先藏再重画。包在天空中展示的任何东西都是天空颜色的一部分，并继承下述所有特性。
- **雾叠在你的绘制之上。** 引擎在钩子*之后*先往天空上画雾，然后是星星，再是太阳和月亮。画出来的太阳会溶进地平线的薄雾；原生 billboard 太阳则不会 (它画在雾之上)。你无法画在雾之后——钩子的输出永远在雾之前。
- **cover 在单个像素上非此即彼。** 它按同一比例减暗星星、太阳和月亮。你无法在同一个像素里只藏太阳而留下星星；藏了多少，就得重画多少。
- **反射里出现的是你的绘制，不是 billboard。** `bloxdSky(direction)` 返回的就是 `bloxdSkyLight` 返回的内容——所以你画的太阳*确实*会出现在水面镜面反射中，而引擎的 billboard 太阳和月亮从来不会。这通常是改进；但请留意这一点。
- **`sunOpacity` / `moonOpacity` / `starOpacity` 是输入，不是旋钮。** 它们是游戏的昼夜设置；读取它们，让你的绘制跟随游戏的循环。
- **太阳静止的世界:** 默认世界中 `bloxdSunDirection()` 是固定向量；这些配方照常工作 (只是太阳从不移动)。在没有大地天空盒的世界里，Sky 钩子完全不运行。
- **UI 预览** (包浏览器) 不运行天空；那里的 `bloxdSky` 返回单一白天颜色。请在游戏内测试天空。
- **strict 模式在这里无关紧要** —— Sky 钩子不需要 `#ifndef BLOXD_STRICT` 守卫 (没有顶点动画，也没有 `discard`)。

## 性能说明

- 天空每帧对每个天空像素运行一个片段: 每像素的工作量请控制在几十次 ALU 运算和 0–2 次纹理读取。上面的每个配方都在这个预算内。
- `bloxdSetCloudCover` 只是对私有变量的一次写入 (每像素以最后一次调用为准)——它本身没有开销；而且引擎只在天体确实出现在屏幕上时才以 cover 模式重新运行天空，所以隐藏代码只在有意义的地方运行。
- 星星闪烁和云的漂移是逐像素重算的；把每帧不变的量 (如风偏移) 提到 `let` 里，并优先用一次 `bloxdValueNoise2dLattice` 读取代替多次哈希。

## 相关

- [太阳与月亮](../internals/sun-and-moon.md) — 引擎画了什么、尺寸、不透明度、cover 管线
- [云的配方](clouds.md) — 云纹理、由 cover 驱动的云、地面阴影
- [Sky 钩子](../api/hooks.md) · [BloxdSkyIn / BloxdSky](../api/structures.md) · [bloxdSetCloudCover](../api/functions.md#bloxdsetcloudcover)
- [夜间表现设计](../guides/night.md) · [写实化的两大流派](../guides/realism.md)
