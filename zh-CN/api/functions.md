# 函数

> 目标 API：5 · 类型：技术参考

标头提供的全部函数。纹理 API (`bloxdTexel` / `bloxdTextureSize` / `bloxdTexelNeighbourhood` / `bloxdTextureId*`) 连同特殊函数 `bloxdOpaqueBehind` 一并在[纹理 API](texture-api.md) 中详述。

## 帧函数 (整帧同值)

标头自身的注释: *「These functions return the same value for the entire frame.」* 它们读取 `bloxdPackInputs` uniform，因此也可从 vertex 钩子和模块级函数调用。

### bloxdEyePosition

```wgsl
fn bloxdEyePosition() -> vec3f
```

- **返回**: 相机的渲染位置
- **可调用处**: 全部钩子 + 模块级函数
- **用途**: 视线向量 (`normalize(l.position - bloxdEyePosition())`)、边缘光、距离计算

### bloxdRenderOffset

```wgsl
fn bloxdRenderOffset() -> vec3i
```

- **返回**: 以整数方块计的偏移量。**渲染位置 + 该偏移 = 世界位置**
- **含义**: 随玩家移动而变化；是让渲染位置保持在 0,0,0 附近的机制
- **用途**: `bloxdWorldPosition()` 内部读取它

### bloxdSunDirection

```wgsl
fn bloxdSunDirection() -> vec3f
```
- **返回**：世界坐标朝向下指向太阳的单位向量；**世界没有太阳时返回零向量**。
- **重要事实**：
  - 此函数返回非零向量时，月亮方向为 `-bloxdSunDirection()`；如果返回零向量，就无法从该函数得知月亮的实际方向。
  - **切勿将零向量传给 `normalize`**。先检查 `dot(d, d) < 1e-8`，必要时改用固定方向。
  - 引擎本身不提供自动昼夜循环。默认 Earth 天空中的太阳固定在 `(−0.56, 0.81, −0.18)` 附近（仰角约 54°）。世界可以自行更新 `inclination` 来实现昼夜变化，从而改变太阳和月亮的方向。
- **用途**：调整色温、光照方向、判断太阳是否存在，以及实现环境月光效果。

### bloxdShadowDirection

```wgsl
fn bloxdShadowDirection() -> vec3f
```

- **返回**：投下 `bloxdShadow` 阴影的光的传播方向单位向量（世界朝向）。白天来自太阳（或天空盒），夜晚来自月亮。**绝不朝上**（太阳位于地平线上时为 0）。
- **用途**：让光照与阴影方向保持一致，见[阴影](../guides/shadows.md)。

### bloxdSeconds

```wgsl
fn bloxdSeconds() -> f32
```

- **返回**: 页面加载以来的秒数
- **精度**: 作为 f32，最初 4.5 小时内为亚毫秒精度
- **用途**: 动画；以 `bloxdSeconds() % period` 实现循环计时
- **注意**: 与 v2 的 `bloxdTime()` (在 3600 s 处回绕) 不同，它从不回绕

### bloxdLit

```wgsl
// Whether block and sky lighting is on. When it's off, BloxdLightIn's
// blockLight and heldLight are 0, and its skyLight and light colours are 1.
fn bloxdLit() -> bool
```

- **返回**: 方块与天空光照是否启用
- **v5 新增**: 以运行时检查取代 v4 的 `#ifdef BLOXD_LIGHTING` 编译期分支
- **关闭时的保证** (标头注释): `blockLight` 与 `heldLight` 为 0；`skyLight` 与光照颜色 (`ambientLightColour` / `skyLightColour`) 为 1
- **用法**: 为依赖光照的代码设门：

```wgsl
fn bloxdTerrainLight(surface: BloxdSurface, light: BloxdLightIn) -> BloxdLight {
    if (!bloxdLit()) { return bloxdDefaultLight(surface, light); }
    var out = bloxdDefaultLight(surface, light);
    // ... lighting-enabled processing
    return out;
}
```

使用 `BLOXD_LIGHTING` 会得到 *「BLOXD_LIGHTING was removed in apiVersion 5; test bloxdLit() in code instead.」*

## 坐标转换

### bloxdWorldPosition

```wgsl
// Convert a render position to a world position, with possible f32 inaccuracy.
fn bloxdWorldPosition(position: vec3f) -> vec3f
```

- **参数**: 一个渲染位置
- **返回**: 世界位置 (`position + vec3f(bloxdRenderOffset())`)
- **注意**: f32 精度有限，远处的坐标可能带有误差 (标头注释: *「with possible f32 inaccuracy」*)

### `bloxdFragmentBlockPosition`

```wgsl
fn bloxdFragmentBlockPosition(position: vec3f, normal: vec3f) -> vec3i
```

该函数**已不在有文档的标头里** (v4 及更早还在)，但引擎仍接受它并继续注入定义：

- **验证器**: 仍在现行签名表中，因此任何钩子 (包括 vertex 钩子) 里的调用都能通过名称验证
- **运行时**: 代码生成器仍向 terrain/liquid 模块与两个 model 程序注入定义 — terrain/liquid 用 `vec3i(floor(position - normal * 0.5)) + bloxdRenderOffset()`；model 管线用 1/64 方块偏移，对放置的方块模型吸附到其单元格
- **告诫**: 作为未写入文档的内部实现，它可能在将来版本中不加通知地消失 — 连续位置请用 `bloxdWorldPosition()`，「这是哪个方块」请用 `flags` (从标头移除的经过见[版本历史: v5](../history/v5.md))

为 v4 编写并调用它的包仍可工作。请不要在新代码中采用它。

## 默认函数 (引擎自身的行为)

### bloxdDefaultVertex

```wgsl
fn bloxdDefaultVertex(vertex: BloxdVertexIn) -> BloxdVertex
// impl: return BloxdVertex(vertex.position);
```

### bloxdDefaultSurface

```wgsl
fn bloxdDefaultSurface(surface: BloxdSurfaceIn) -> BloxdSurface
```

透传 `colour`，原样透传 `enchantColour` / `overlayColour`，将 `emission` 置零 (并在 `BLOXD_ALPHA` 变体中透传 `alpha`)。**输出结构体只能经此函数构造。**

### bloxdDefaultLight

```wgsl
fn bloxdDefaultLight(surface: BloxdSurface, light: BloxdLightIn) -> BloxdLight
// impl:
//   let lit = bloxdLitColour(surface, light);
//   return BloxdLight(bloxdApplyFog(lit + surface.emission, light));
```

字面意思就是「套用引擎配方，再把加了 emission 的结果蒙上雾」。

### bloxdDefaultSkyLight

```wgsl
fn bloxdDefaultSkyLight(sky: BloxdSkyIn) -> BloxdSky
```

按引擎绘制的方式，从游戏的天空设置 (`luminance` 到 `tint`) 计算 `sky.position` 处大地天空的颜色。自制天空时，从这个返回值出发再覆盖颜色即可 ([着色器钩子: Sky 钩子](hooks.md#sky-钩子-bloxdskylight))。

## 光照配方函数

引擎自己的光照配方，以可调用的 WGSL 记录 — 可单独组合或覆盖各阶段。说明与流程图: [光照](lighting.md)。

| 函数 | 签名 | 职责 |
|---|---|---|
| `bloxdShading` | `(light: BloxdLightIn) -> vec3f` | 面的材质与角度如何照亮它 (Lambert × 漫反射 + 自发光 + 环境，截断到 0–1) |
| `bloxdWorldLight` | `(light: BloxdLightIn) -> vec3f` | 此处的世界光照 (方块/天空/手持中最亮者，由 `ambientLightColour` 兜底) |
| `bloxdLitColour` | `(surface: BloxdSurface, light: BloxdLightIn) -> vec3f` | 按引擎方式照亮后的表面颜色 (emission 与雾之前) |
| `bloxdApplyFog` | `(colour: vec3f, light: BloxdLightIn) -> vec3f` | 套用该片段的雾 (`mix(colour, fogColour, fogAlpha)`) |

## 阴影函数

`API v5` 提供引擎的太阳/月亮阴影系统：方块、玩家、生物和物品投下的投影阴影会随太阳移动。这三个函数（`bloxdShadow`、`bloxdAirShadow` 与 `bloxdAirShadowSteps`）会**注入每个包编译后的模块**（与 `bloxdFragmentBlockPosition` 一样），并记录在验证器的函数表里，但不属于可读头文件正文。

### bloxdShadow

```wgsl
fn bloxdShadow() -> f32
```

- **返回值**: 到达此片元的阳光或月光 — **阴影中为 0，被照到为 1** — *API v5 新增*
- 谁投下阴影: **方块、玩家、生物和物品** (引擎还排除了第一人称手持物——转身时你所在的身体会遮住它)
- 行为 (逐字来自验证器说明):
  - 随太阳/月亮落下、或面转向背离光，渐变到 0
  - **`flags.emissive` 面上为 1** (自发光的面没有阴影)
  - 光沿 `bloxdShadowDirection()` 传播，所以没有太阳的天空下也有阴影
- **可调用**: surface / light 钩子
- 配方: `let sun = mix(shadowColour, litColour, bloxdShadow());` — 见[阴影](../guides/shadows.md)

### bloxdAirShadow

```wgsl
fn bloxdAirShadow(t: f32) -> f32
```

- **返回值**: 与 `bloxdShadow()` 相同，但在**相机 (t = 0) 与此片元 (t = 1) 之间的点**上求值 — *API v5 新增* — 用于光柱与体积光线
- 特性 (逐字来自验证器说明):
  - **只有方块投下** (玩家和生物不投)，**模糊到整个方块**
  - `t` 被钳制到 0–1
- 配方: 沿视线采样多个 `t` 并累加 — [阴影](../guides/shadows.md)

### bloxdAirShadowSteps

```wgsl
fn bloxdAirShadowSteps(offset: f32, count: u32) -> f32
```

- **返回值**: `i = 0 到 count - 1` 的 `bloxdAirShadow((i + offset) / count)` 的平均值，**一次调用完成** — 光柱的简写写法
- 参数钳制 (逐字来自验证器说明): `offset` 钳制到 0–1，`count` 钳制到 1 到 2²⁴
- **可调用**: surface / light 钩子
- 配方: 把视线分成 `count` 步，让一次 `bloxdAirShadowSteps` 调用完成采样 — 比多次调用 `bloxdAirShadow` 更简洁

## 天空、云与噪声

### bloxdSky

```wgsl
fn bloxdSky(direction: vec3f) -> vec3f
```

- **返回**: 某个方向上天空的颜色 — 例如用于反射。大地天空的游戏中即 `bloxdSkyLight` 返回的颜色，有天空盒的游戏中即天空盒的颜色。它包含大地天空的小太阳圆盘，但不包含叠绘在天空上的太阳、月亮、星星与雾 (UI 预览中为白天的单色)
- **注意**: `bloxdSkyLight` 会 discard 的地方，调用方也会 discard
- **可调用处**: surface / light 钩子 (**`bloxdSkyLight` 自身除外**) 及这些钩子调用的函数

### bloxdSetCloudCover

```wgsl
fn bloxdSetCloudCover(cover: f32)
```

- **含义**: 设置这个天空像素被云覆盖的程度，从 0 (晴朗，默认) 到 1；以最后一次调用为准。星星、太阳和月亮只透过留下的晴朗部分显示
- **可调用处**: 仅 Sky 钩子 (经 `bloxdSky` 调用时没有任何作用)
- **配方**: [把原生太阳藏到替代品身后](../recipes/sky.md)、[主宰太阳的云](../recipes/clouds.md)

### 噪声函数 (8)

标头提供读取噪声纹理的噪声函数 (`bloxdNoiseTexture` / `bloxdNoiseSampler` — 由引擎绑定)。可从任何钩子与模块级函数调用：

| 函数 | 签名 | 特性 |
|---|---|---|
| `bloxdValueNoise2d` | `(p: vec2f) -> vec4f` | 平滑值噪声；4 个独立通道 (各 0–1)；x、y 均每 256 重复 |
| `bloxdValueNoise2dLattice` | `(point: vec2i) -> vec4f` | 整数坐标处的随机值 (256 级)；廉价哈希；每 256 重复 |
| `bloxdValueNoise3d` | `(p: vec3f) -> vec4f` | 3D 值噪声；x、y、z 均每 256 重复 |
| `bloxdValueNoise2dSlope` | `(p: vec2f) -> vec3f` | 一次读取得到 `bloxdValueNoise2d(p).x` 及其斜率 (d/dx, d/dy) |
| `bloxdGradientNoise2d` | `(p: vec2f) -> f32` | 单纯形 (梯度) 噪声，以 0.5 为中心，0–1；沿斜向约每 209 重复 |
| `bloxdGradientNoise2dPeriodic` | `(p: vec2f, period: vec2f, seed: vec2i) -> vec2f` | 以 period (两个分量都 > 0) 为周期平铺的 2D 单纯形；2 个独立通道；无缝循环 |
| `bloxdGradientNoise3d` | `(p: vec3f) -> f32` | 3D 单纯形；斜向最短重复约 34 |
| `bloxdGradientNoise4d` | `(p: vec4f) -> f32` | 4D 单纯形；把时间放在 z、w 的圆上可得无缝 2D 循环 |

### 云纹理读取 (3)

读取由 `bloxdCloudTexture` 钩子定义的云纹理 (未定义则不可用)：

| 函数 | 签名 | 职责 |
|---|---|---|
| `bloxdCloudTexel` | `(texel: vec2i) -> f32` | 云纹理在该纹素处的值 (环绕) |
| `bloxdCloudSignedDistance` | `(texel: vec2i) -> f32` | 到最近的异类纹素的带符号距离，以纹素计 (封顶 ±16) |
| `bloxdCloudSignedDistanceAhead` | `(texel: vec2i, direction: vec2f) -> f32` | 只统计前方纹素的 `bloxdCloudSignedDistance` — 朝该方向步进时可跳过接下来的 `|r| - 1` 步 |

这些函数的可用配方——烘焙、天空绘制、地面阴影——见[云的配方](../recipes/clouds.md)。

## 特殊函数

### bloxdOpaqueBehind

```wgsl
fn bloxdOpaqueBehind() -> BloxdOpaqueBehind
```

- **返回**: `BloxdOpaqueBehind` (`hit: bool`、`position: vec3f`、`distance: f32`)
- **可调用处**: 仅 surface / light 钩子 (深度纹理仅限 FRAGMENT)
- **守卫**: 用 `#ifdef BLOXD_SCENE_DEPTH` 包裹 (液体变体中定义)
- **含义**: 该片段背后的不透明表面 (透过水看到的地形)；天空时 `hit == false`
- **自 v2 改名**: `found` → `hit`
- **深入**: [版本历史: v3](../history/v3.md) 的「bloxdOpaqueBehind 的精确实现」一节与[引擎内部](../internals/rendering-pipeline.md)

## 相关

- 光照函数的用法与顺序 → [光照](lighting.md)
- 纹理函数 → [纹理 API](texture-api.md)
- `bloxdPackInputs` uniform 布局 → [包格式](pack-format.md)
