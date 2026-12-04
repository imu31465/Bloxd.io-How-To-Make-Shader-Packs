# 着色器钩子

> 目标API: 5 · 状态: Verified

包可以定义 **10 个钩子**。四个渲染目标 (程序) 中的三个 — Terrain / Liquid / Model — 与 3 个管线阶段组合，全部可选 (未定义即用引擎默认)；第四个 Sky 是单独一个钩子。另有专门的 `bloxdCloudTexture` 钩子烘焙云纹理 (可选)。

## 10 个钩子 + 云纹理钩子

| 钩子 | 程序 | 阶段 | 参数 | 返回 | 运行条件 |
|---|---|---|---|---|---|
| `bloxdTerrainVertex` | Terrain | vertex | `BloxdVertexIn` | `BloxdVertex` | 仅 allow 变体 (**在 strict 中定义它本身就是错误**) |
| `bloxdTerrainSurface` | Terrain | surface | `BloxdSurfaceIn` | `BloxdSurface` | 总是 |
| `bloxdTerrainLight` | Terrain | light | `BloxdSurface`, `BloxdLightIn` | `BloxdLight` | 总是 |
| `bloxdLiquidVertex` | Liquid | vertex | `BloxdVertexIn` | `BloxdVertex` | 仅 allow |
| `bloxdLiquidSurface` | Liquid | surface | `BloxdSurfaceIn` | `BloxdSurface` | 总是 |
| `bloxdLiquidLight` | Liquid | light | `BloxdSurface`, `BloxdLightIn` | `BloxdLight` | 总是 |
| `bloxdModelVertex` | Model | vertex | `BloxdVertexIn` | `BloxdVertex` | 仅 allow |
| `bloxdModelSurface` | Model | surface | `BloxdSurfaceIn` | `BloxdSurface` | 总是 |
| `bloxdModelLight` | Model | light | `BloxdSurface`, `BloxdLightIn` | `BloxdLight` | 总是 |
| `bloxdSkyLight` | Sky | sky | `BloxdSkyIn` | `BloxdSky` | 总是 |
| `bloxdCloudTexture` | (云纹理烘焙) | — | `vec2i` | `f32` | 要使用云纹理函数则必填 |

## 各程序绘制什么

| 程序 | 绘制对象 | 无 Liquid 钩子时的水 |
|---|---|---|
| **Terrain** | 水与方块模型以外的所有方块 | — |
| **Liquid** | 水 | **水面上任何 Terrain 钩子也不运行** (水保持默认外观) |
| **Model** | 方块模型 (台阶、楼梯、植物、作物、蜘蛛网)、手持/掉落/投掷物品、玩家、生物、NPC、盔甲、外观装饰 | — |
| **Sky** | 大地天空 (多数游戏显示的天空)。天空盒与太阳、月亮、星星**不在钩子之列** | — |

没有 Liquid 钩子的包在水上**既不运行 Terrain 钩子也不运行 Liquid 钩子** (v4 时代「terrain 兜底画水」的行为已不存在)。

## 各阶段的职责

- **Vertex** — 移动顶点位置 (草摇摆、波浪)。顶点动画会在严格游戏中禁用整个包，因此 `#ifndef BLOXD_STRICT` 为必填
- **Surface** — 材质输出: `colour` / `alpha` (条件存在) / `emission` / `enchantColour` / `overlayColour`
- **Light** — 最终颜色；取 surface 输出加 `BloxdLightIn`。其返回值即屏幕上的颜色
- **Sky** — 天空的颜色，由 `BloxdSkyIn` 计算 (见下文)

## 签名

类型必须完全一致 (参数名可自由命名)：

```wgsl
fn bloxdTerrainVertex(vertex: BloxdVertexIn) -> BloxdVertex {
    return bloxdDefaultVertex(vertex);
}

fn bloxdTerrainSurface(surface: BloxdSurfaceIn) -> BloxdSurface {
    return bloxdDefaultSurface(surface);
}

fn bloxdTerrainLight(surface: BloxdSurface, light: BloxdLightIn) -> BloxdLight {
    return bloxdDefaultLight(surface, light);
}
// bloxdLiquid* / bloxdModel* take the same argument and return types

fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    return bloxdDefaultSkyLight(sky);
}

fn bloxdCloudTexture(texel: vec2i) -> f32 {
    // bake the cloud texture one texel at a time (see below)
    return 0.0;
}
```

## Sky 钩子 (`bloxdSkyLight`)

绘制大地天空 (多数游戏显示的天空) 时运行。默认大地天空就是 `bloxdDefaultSkyLight(sky)` 返回的结果，由游戏的天空设置 (`luminance` / `turbidity` / `rayleigh` / `tint`…) 计算。自制天空时，从这个返回值出发再覆盖颜色。

- **不在钩子之列**: 天空盒 (`gloomy` / `interstellar` / `space_*`…) 与太阳、月亮、星星。它们绘制在钩子之后，只透过 `bloxdSetCloudCover` 留出的晴朗部分显示
- **叠加层**: 雾、然后是昼夜循环的星星、再是它的太阳和月亮，在钩子之后按顺序叠绘在天空上 (它们的不透明度见 `BloxdSkyIn`)
- **用于反射的天空**: surface / light 钩子可以用 [`bloxdSky(direction)`](functions.md#bloxdsky) 读取任意方向的天空颜色
- **配方**: [天空、太阳与月亮](../recipes/sky.md) — 把原生天体藏到 `bloxdSetCloudCover` 背后并绘制替代品

## 云纹理钩子 (`bloxdCloudTexture`)

要使用 `bloxdCloudTexel` / `bloxdCloudSignedDistance` / `bloxdCloudSignedDistanceAhead`，必须先由这个钩子定义云纹理。云纹理为 512×512 (`bloxdCloudTextureSize`)，在绘制之外逐纹素烘焙一次 (要移动图样，就偏移读取的纹素；要不留接缝，就让钩子以 `bloxdCloudTextureSize` 为周期重复)。

在这个钩子内部**可以读取噪声函数**，但访问器 (`bloxdTexel`…)、导数、`discard`、整帧同值的函数 (`bloxdEyePosition`…) 以及 `bloxdWorldPosition` 都不可用。

烘焙与读取它的配方——积云、卷云、漂移、地面阴影——见[云的配方](../recipes/clouds.md)。

## 特殊函数调用限制

引擎验证器限制哪些钩子可以触达特定函数 (违例以专用的「reaches」诊断失败)：

| 函数 | 可从何处调用 | 守卫 |
|---|---|---|
| `bloxdTexel` | 仅 surface / light 钩子 | — |
| `bloxdTextureSize` | 仅 surface / light 钩子 | — |
| `bloxdTexelNeighbourhood` | 仅 surface / light 钩子 | — |
| `bloxdSky` | 仅 surface / light 钩子 (`bloxdSkyLight` 自身除外) | — |
| `bloxdOpaqueBehind` | surface / light 钩子 (液体变体中才有意义) | `#ifdef BLOXD_SCENE_DEPTH` |
| `bloxdSetCloudCover` | 仅 Sky 钩子 | — |

> `bloxdFragmentBlockPosition` 已不在有文档的标头中，但引擎仍会注入并接受它 — 见[函数: bloxdFragmentBlockPosition](functions.md#bloxdfragmentblockposition)。它曾是唯一可从 vertex 钩子调用的特殊函数；新代码请改用 `flags` 判断「这是哪个方块」。

## 回退与共享

- 未定义的钩子 → 该阶段按引擎默认行为 (`bloxdDefaultVertex` / `bloxdDefaultSurface` / `bloxdDefaultLight` / `bloxdDefaultSkyLight`)
- **跨钩子共享处理**：用模块级函数，两处都调用它：

```wgsl
fn sharedSurface(s: BloxdSurfaceIn) -> BloxdSurface {
    var out = bloxdDefaultSurface(s);
    out.colour *= vec3f(1.02);
    return out;
}

fn bloxdTerrainSurface(surface: BloxdSurfaceIn) -> BloxdSurface {
    return sharedSurface(surface);
}

fn bloxdModelSurface(surface: BloxdSurfaceIn) -> BloxdSurface {
    return sharedSurface(surface);
}
```

## 相关

- 附带全部 10 个钩子的官方默认模板 → [入门指南: 着色器钩子](../getting-started/hooks.md)
- 每个结构体的每个字段 → [输入与输出结构体](structures.md)
- 噪声函数与云纹理读取 → [函数](functions.md)
- 钩子调用的内部机制 → [引擎内部机制: 钩子接入](../internals/hook-invocation.md)
