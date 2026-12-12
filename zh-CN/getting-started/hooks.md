# 着色器钩子

> 目标API: 5 · 状态：Verified

着色器包最多可以定义 **10 个钩子**：3 个渲染目标 (Terrain / Liquid / Model) × 3 个管线阶段 (Vertex / Surface / Light)，外加绘制大地天空的 Sky 钩子。所有钩子都是可选的。未定义某个钩子时，引擎会使用该阶段的默认实现。`bloxdCloudTexture` 钩子另外负责烘焙云纹理，仅在使用云纹理函数时才需要。

## 钩子一览

| 钩子 | 阶段 | 职责 |
|---|---|---|
| `bloxdTerrainVertex` | terrain · vertex | 地形顶点动画。**strict 游戏中无法运行** |
| `bloxdTerrainSurface` | terrain · surface | 地形颜色、alpha、自发光、附魔、覆盖色 |
| `bloxdTerrainLight` | terrain · light | 地形最终颜色 — 片段的最后阶段 |
| `bloxdLiquidVertex` | liquid · vertex | 水面顶点动画。**必须加 strict 守卫** |
| `bloxdLiquidSurface` | liquid · surface | 水的颜色、alpha、自发光 |
| `bloxdLiquidLight` | liquid · light | 水的最终颜色 |
| `bloxdModelVertex` | model · vertex | 方块模型 / 物品 / 实体顶点动画。**必须加 strict 守卫** |
| `bloxdModelSurface` | model · surface | 模型颜色、alpha、自发光、附魔、覆盖色 |
| `bloxdModelLight` | model · light | 模型最终颜色 |
| `bloxdSkyLight` | sky | 大地天空的颜色。天空盒与太阳、月亮、星星不在钩子之列 |
| `bloxdCloudTexture` | 云纹理 | 逐纹素烘焙 512×512 的云纹理 (要使用云纹理函数则必填) |

签名 (类型必须完全匹配；参数名自由)：

```wgsl
fn bloxdTerrainVertex(vertex: BloxdVertexIn) -> BloxdVertex;
fn bloxdTerrainSurface(surface: BloxdSurfaceIn) -> BloxdSurface;
fn bloxdTerrainLight(surface: BloxdSurface, light: BloxdLightIn) -> BloxdLight;
// bloxdLiquid* / bloxdModel* take the same types

fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky;
```

## 渲染目标

- **Terrain** — 水与方块模型以外的所有方块
- **Liquid** — 水
- **Model** — 方块模型 (台阶、楼梯、交叉平面植物)、手持/掉落/投掷物品、玩家、生物、NPC、盔甲、外观装饰
- **Sky** — 大地天空 (多数游戏显示的天空)。天空盒与太阳、月亮、星星不在钩子之列

**重要**: 包若未定义任何 Liquid 钩子，**水面上任何 Terrain 钩子也不运行** (水只由 Liquid 钩子处理)。这与 v4 之前液体回退到 terrain 钩子的行为不同。

## 默认行为与代码复用

- 未定义的钩子表示该阶段使用引擎默认 (与 `bloxdDefaultVertex` / `bloxdDefaultSurface` / `bloxdDefaultLight` / `bloxdDefaultSkyLight` 行为相同)
- **要在钩子间共享代码**，定义一个模块级函数，两处都调用：

```wgsl
fn applyWarmth(s: BloxdSurfaceIn) -> BloxdSurface {
    var out = bloxdDefaultSurface(s);
    out.colour *= vec3f(1.04, 1.0, 0.96);
    return out;
}

fn bloxdTerrainSurface(surface: BloxdSurfaceIn) -> BloxdSurface {
    return applyWarmth(surface);
}

fn bloxdModelSurface(surface: BloxdSurfaceIn) -> BloxdSurface {
    return applyWarmth(surface);
}
```

## 默认包模板（官方 10 钩子）

起始模板包含 light 钩子与 Sky 钩子，逐字如下：

```wgsl
// Every hook here returns its engine default. Modify the return values to start
// building a shader pack. If you delete a hook, the default is used instead.

// All blocks but water and block models use terrain hooks.
#ifndef BLOXD_STRICT
// Strict games keep terrain where it is. Without the #ifndef, this hook would
// turn the whole shader pack off there.
fn bloxdTerrainVertex(vertex: BloxdVertexIn) -> BloxdVertex {
    return bloxdDefaultVertex(vertex);
}
#endif

fn bloxdTerrainSurface(surface: BloxdSurfaceIn) -> BloxdSurface {
    return bloxdDefaultSurface(surface);
}

fn bloxdTerrainLight(surface: BloxdSurface, light: BloxdLightIn) -> BloxdLight {
    return bloxdDefaultLight(surface, light);
}

// Water uses liquid hooks. To share code with another hook, define a function
// and call it from both places.
#ifndef BLOXD_STRICT
fn bloxdLiquidVertex(vertex: BloxdVertexIn) -> BloxdVertex {
    return bloxdDefaultVertex(vertex);
}
#endif

fn bloxdLiquidSurface(surface: BloxdSurfaceIn) -> BloxdSurface {
    return bloxdDefaultSurface(surface);
}

fn bloxdLiquidLight(surface: BloxdSurface, light: BloxdLightIn) -> BloxdLight {
    return bloxdDefaultLight(surface, light);
}

// Models: block models such as slabs and plants, items, players and mobs.
#ifndef BLOXD_STRICT
fn bloxdModelVertex(vertex: BloxdVertexIn) -> BloxdVertex {
    return bloxdDefaultVertex(vertex);
}
#endif

fn bloxdModelSurface(surface: BloxdSurfaceIn) -> BloxdSurface {
    return bloxdDefaultSurface(surface);
}

fn bloxdModelLight(surface: BloxdSurface, light: BloxdLightIn) -> BloxdLight {
    return bloxdDefaultLight(surface, light);
}

// The Earth sky, which most games show, uses the sky hook. Skyboxes and the
// sun, moon and stars don't use hooks.
fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    return bloxdDefaultSkyLight(sky);
}
```

模板的注释就是设计指引: 修改返回值即开始构建；删除钩子即恢复默认；strict 游戏让地形留在原地；用函数共享代码；大地天空用 sky 钩子，天空盒与太阳、月亮、星星则不用。

## 书写惯例

- **切勿直接构造输出结构体** (`BloxdSurface(...)` 会验证失败)。总是从 `bloxdDefaultSurface(s)` / `bloxdDefaultLight(s, l)` / `bloxdDefaultVertex(v)` 起步再改字段。light 钩子的第一个参数已是输出类型，因此 `var out = s;` 亦可
- 裸写 `var x: BloxdSurface;` (仅类型标注) 同样是验证错误
- 钩子参数**只读**。先复制 (`var sv = s;`)
- 不能使用以 `bloxd` 开头的标识符 (不区分大小写)，钩子函数名 (`bloxd<Terrain|Liquid|Model><Vertex|Surface|Light>`、`bloxdSkyLight`、`bloxdCloudTexture`) 除外
- 常量写成 `const` (`#define` 不带值)

每个钩子可读写的全部字段见[结构体](../api/structures.md)。
