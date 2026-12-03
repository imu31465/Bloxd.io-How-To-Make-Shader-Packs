# 阴影

> 目标 API：5 · 类型：技术参考

阴影制作的两个时代：经典的 `skyLight` 配方 (自 v4 起在任何构建上都有效)，以及 API v5 加入的**真实太阳/月亮阴影** (`bloxdShadow()`)。在当前构建上做新包时，优先用真实方案。

## 能 / 不能 (API v5 起)

| 效果 | 可行? | 做法 |
|---|---|---|
| 随太阳移动的真实阴影 (方块、玩家、生物、物品) | ◎ | `bloxdShadow()` — [真实阴影 API](#真实阴影-api-api-v5) |
| 空气中的光柱 / 上帝光 | ◎ | 沿视线采样 `bloxdAirShadow(t)`，或用 `bloxdAirShadowSteps(offset, count)` 一次调用平均大量采样 (offset 钳制在 0–1，count 为 1–2²⁴) |
| 自定义光照计算所需的精确太阳方向 | ◎ | `bloxdShadowDirection()` |
| 真实阴影之外保留玩家脚下的旧圆形团影 | ◎ | `pack.json` → `"keepCircleShadows": true` |
| 不用阴影 API 压暗树下/屋檐下 (较老构建) | ◎ | `skyLight` 提升逆变换 + 阈值切割 (见下) |
| 阴影实时跟随方块编辑 | ◎ | 两套系统都会立即重算 — 自动的 |
| 阴影偏冷 / 向阳偏暖 | ◎ | 由 `bloxdShadow()` 混合的双色偏移 |
| 阴影贴图深度访问 / 自定义投影 | ✕ | 引擎的阴影体不是包的输入；只有最终的 0-1 因子是 |
| 物理半影 | △ | 方块阴影按整块模糊；天空体素路线受 BFS 限制 |

## 真实阴影 API (API v5)

三组新增把「阴影」从光照技巧变成了一等输入：

- **`bloxdShadow() -> f32`** —— 到达该片段的阳光或月光：阴影中 0，被照到 1。方块、玩家、生物与物品都会投下这种阴影 (第一人称手持物被有意排除)。太阳/月亮落下或面背向光源时衰减到 0；`flags.emissive` 面上恒为 1。
- **`bloxdAirShadow(t: f32) -> f32`** —— 同一束光，在相机 (t = 0) 与该片段 (t = 1) 之间的一点上采样。只有方块投影 (按整块模糊) —— 为光柱而生。
- **`bloxdShadowDirection() -> vec3f`** —— 投影光的行进方向 (白天太阳、夜晚月亮、其余情况为默认天空的太阳；`y` 永不超过 0)。为此 uniform 增长到了 80 字节 ([包格式](../api/pack-format.md))。

最简的白天配方：

```wgsl
fn bloxdTerrainLight(surface: BloxdSurface, light: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(surface, light);
    // 0 in shadow, 1 lit — mix your own two colors
    let sun = mix(vec3f(0.62, 0.66, 0.78), vec3f(1.0), bloxdShadow());
    out.colour *= sun;
    return out;
}
```

光柱：沿视线在几个点上采样 `bloxdAirShadow` 并累计被照亮的比例，再散射进雾里：

```wgsl
// in a light hook — cheap 4-tap shaft
var shaft = 0.0;
for (var i = 1u; i <= 4u; i++) {
    shaft += bloxdAirShadow(f32(i) / 4.0);
}
let rays = shaft / 4.0;   // 0..1 how open the air is between you and this fragment
out.colour += rayColour * rays * rayStrength;
```

**`keepCircleShadows`**：当游戏投射实体太阳阴影、且你的包着色器调用了 `bloxdShadow()` 时，引擎默认丢弃玩家和生物脚下的旧圆形团影 (否则会与真实阴影叠加)。在 `pack.json` 中设置 `"keepCircleShadows": true` 可两者都保留。

## skyLight 是一张体素阴影贴图 (经典配方)

`l.skyLight` 不只是亮度参数。网格生成器的 LightEngine 计算 Minecraft 风格的**「该处能否看到天空」体素遮蔽数据 — 即一张阴影贴图**：

1. **逐列扫描**: 每个 (x,z) 列自上而下；天空光从 15 出发，遇到不透明方块归 0，按 `lightFilter` 衰减 (空气 1 / 水 3 / 不透明 15)
2. **BFS 泛洪填充**: 水平扩散到 6 邻域 (每格 -1) — 这会柔化阴影边缘。半径 r 的遮蔽体下原始值为 (15-r)/15
3. blockLight (火把) 是独立的 RGB 三通道 (4 位打包) BFS

树下、屋檐下与建筑内部该值本就偏低并逐顶点平滑插值。放置或破坏方块会立即重算 — **实时跟随的阴影**。

## 提升曲线的陷阱

`l.skyLight` 到手时**已过提升曲线** (`y = 1-(1-x/(3-2x))³`，一条抬高低值的 S 曲线)：

| 位置 | 原始体素值 | 提升后 (= l.skyLight) | pow(·, 5.0) |
|---|---|---|---|
| 露天 | 1.00 | 1.00 | 1.00 |
| 树下 (半径 2) | 0.87 | **0.97** | **0.86** ← 几乎没压下去 |
| 半径 3 | 0.80 | **0.92** | 0.66 |
| 半径 5 | 0.67 | 0.78 | 0.29 |

**这正是「gamma 压不黑阴影」的已证根因** — 即使 γ=5 也只把树下的 0.97 压到 0.86。

## 解法: 提升逆变换 + 阈值切割

该曲线单调且可精确求逆: `c=(1-y)^(1/3); x=3(1-c)/(3-2c)`。先还原原始值，再用 **`smoothstep` 阈值**二值化。LightEngine 的 BFS 扩散是「每相邻格 -1」，因此 `th = 1 - r/15` 直接就是「多少遮蔽半径算作阴影」的旋钮。

完整实现 (太阳门控 + 暖冷分离 + blockLight 直通) 在[写实系配方](../recipes/realism.md)。关键步骤：

```wgsl
// 1. restore the raw value (skipping this means shadows never appear)
let skyRaw = sh_unlift(l.skyLight);
// 2. threshold-cut — sunlit 1 / shadow 0
let sky = smoothstep(shTh - shSoft, shTh + shSoft, skyRaw);
// the essence of projection: direct sun only reaches places that see the sky
let lit = sunL * sky;
```

旋钮: **面积** = `shTh` (0.93→半径 1.5 / 0.87→2 / 0.80→3 / 0.67→5)；**边缘柔度** = `shSoft`；**影芯暗度** = 最低环境光与天空散射光的两点偏移；傍晚长影 ≈ `thEff = shTh + 0.10 * (1 - clamp(sunDir.y, 0.0, 1.0))`。

**在当前构建上，你可以改用 `bloxdShadow()` 给整个配方设门**，替代阈值切割 —— 天空体素路线仍适合风格化的半调阴影，或在想为所有构建保留一条代码路径时作为后备。

## 诚实的极限

- 天空体素路线以**上方天空**为基准，因此**不随太阳转动** (柔边来自 BFS 扩散) —— 会转动的是 `bloxdShadow()`
- 引擎的阴影体并不公开 —— 包拿到的是最终的 0-1 因子，永远不是阴影贴图本身
- 像素级半影仍够不到：`bloxdAirShadow` 按整块模糊，天空体素路线受 BFS 扩散上限限制

## 相关

- [函数：阴影函数](../api/functions.md) · [写实系配方](../recipes/realism.md) (经典投影阴影配方) · [光照内部](../internals/lighting-internals.md) · [调试技巧](debugging.md)
