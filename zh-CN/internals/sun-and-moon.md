# 太阳与月亮

> 目标 API：5 · 文档类型：技术参考

`bloxdSunDirection()` 读取太阳方向缓冲区，该缓冲区仅在天空盒类型变化时更新。判断条件不是天空中是否能看到太阳，而是**天空盒的类型是否为 `earth`**。

| 天空盒 | `bloxdSunDirection()` |
|---|---|
| `default` (程序天空) | 非零 (默认值见下文) |
| `gloomy` / `interstellar` / `space_*` (立方体纹理) | **恒为 (0,0,0)** |

当 `bloxdSunDirection()` 返回非零向量时，月亮的方向就是 `-bloxdSunDirection()`（引擎将月亮放在太阳的正反方向）。如果返回零向量，此函数无法提供月亮的实际方向。昼夜状态根据太阳高度判断：当 `bloxdSunDirection().y < 0`（太阳低于地平线）时，月亮位于地平线上方。默认世界中的太阳是静止的，因此月亮也不会移动；只有实现了昼夜循环的世界才会让月亮移动。

默认世界的太阳方向约为 `(-0.56, 0.81, -0.18)` (由 `inclination` = −0.2 / `azimuth` = 0.55 计算出的静态单位向量)。测试着色器包时，可以用这个数值估算高光方向。

引擎本身没有内置昼夜循环。`inclination` 是静态值；实现昼夜变化的世界会在游戏逻辑中更新它，`bloxdSunDirection()` 也会反映每次更新。

地形只使用场景启动时创建的两盏方向光，**它们的方向和强度始终固定，昼夜之间不会变化**。也就是说，地形亮度不随时间改变；昼夜视觉效果仅由天空盒和 `bloxdSunDirection()` 决定。因此，想在夜间调暗地形的着色器包，需要根据 `bloxdSunDirection()` 自行推断当前时段，例如使用[夜间效果设计](../guides/night.md)中的 `sunPresent` 方法。

## 引擎如何绘制它们 (以及包为何要重画)

太阳、月亮和星星**没有钩子**——「天空盒与太阳、月亮、星星不使用钩子」正是标头自己的措辞。从渲染器的天空管线看，引擎画的是：

| 天体 | 实体 | 角尺寸 |
|---|---|---|
| 太阳 | 朝向相机的 1×1 billboard 平面，缩放到其距离的 12%，贴 `dayNight/sun.png` (8×8: 带黄边的白色方块) | `2 × atan(0.06)` ≈ **6.9°** |
| 月亮 | 同样结构、缩放 10%，贴 `dayNight/moon.png` (8×8: 淡色双色方块) | `2 × atan(0.05)` ≈ **5.7°** |
| 星星 | 大盒子上的一张亮度立方体贴图 (`dayNight/stars_*.png`)，加法混合 | 整个天球 |

太阳的位置恰为 `bloxdSunDirection()`，月亮则是它的取反 (由天空盒相同的 `inclination` / `azimuth` / `up` 计算，或在世界设定了 `sunPosition` 时取其显式值)，摆放在相机远平面的 80% 距离处，并无视雾。它们的不透明度来自游戏的昼夜设置——正是你的 Sky 钩子以 `sky.sunOpacity` / `moonOpacity` / `starOpacity` 收到的那些值 (隐藏时为 0，其余情况钳制到 0–1)。

按 `BloxdSkyIn` 的注释，叠在你的天空颜色上的绘制顺序是：**先雾，再昼夜循环的星星，然后是它的太阳和月亮**。因此 `bloxdSkyLight` 的绘制永远位于游戏雾的*下方*，而 billboard 位于其*上方*——即便是最忠实的替换，也得接受地平线附近被雾罩住的太阳。

### cover 管线

`bloxdSetCloudCover(cover)`——只能从 Sky 钩子调用——是你的绘制与原生天体之间的桥梁。它逐天空像素记录一个从 0 (晴朗，默认) 到 1 (完全覆盖) 的 cover；以最后一次调用为准。随后引擎按「*留下的晴朗份额*」(`1 − cover`) 绘制星星、太阳和月亮：cover 为 1 时，三者都藏到你画的东西后面——云、天际线、行星，或[天空、太阳与月亮配方](../recipes/sky.md)里的替代太阳。经 `bloxdSky` 调用它没有任何作用，而且只有 Sky 钩子能触达它。

两个值得知道的推论：

- **cover 是逐像素的，不按天体区分。** 你无法在同一个像素里只藏太阳而留下星星；三者一起变暗。
- **billboard 不受雾影响** (`applyFog` 关闭，画在雾之后)，而你的替代品受影响。在原生太阳依然清晰的同一段地平线上，画出来的太阳会溶进薄雾。

### 地球天空自带的太阳圆盘

在 billboard 之外，`bloxdDefaultSkyLight` 的 Preetham 式散射还给天空颜色烘焙了一个小太阳圆盘 (约 0.53°——真实太阳的大小，而非 billboard 的尺寸)，外加太阳方向周围的 rayleigh/mie 辉光。因为它是天空颜色的一部分，`bloxdSky(direction)` **确实**包含它 (连同你的钩子画上去的任何东西)，而 billboard 太阳、月亮、星星与雾都不包含。从 `bloxdDefaultSkyLight(sky)` 出发覆盖 `colour` 会保留它；从零开始画则会失去它。

## R-A. 月光效果

仅月亮在上时叠加青白色 Lambert 与弱高光。`moonUp` 在默认静止太阳世界为 0，那里什么都不发生——**仅在实现昼夜循环的世界中生效的月光效果**。

```wgsl
fn bloxdTerrainLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(s, l);
    if (bloxdLit()) {
        // 只有太阳方向向量非零时，才能确定月亮位于太阳的反方向。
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

## 相关

- [天空、太阳与月亮配方](../recipes/sky.md) — 先藏后画原生天体、形状、星星、日出日落
- [云的配方](../recipes/clouds.md) — 云纹理与由 cover 驱动的云
- [Sky 钩子](../api/hooks.md) · [BloxdSkyIn](../api/structures.md) · [bloxdSetCloudCover](../api/functions.md#bloxdsetcloudcover)
