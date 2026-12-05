# 包架构

> 目标API: 5 · 类型: 技术参考

一份*大型*着色器包靠什么凝聚成整体: 特性开关、源码拆分、共享函数、surface→light 交接，以及每个选择各自的代价。本文依照「Ultra」参考包 (`preset_ultra`) 的结构写成——那是一个功能齐全的包，有真实的阴影、闪光的水与冰、岸边泡沫和 3D 云——但这些模式适用于任何代码超过两三屏的包。

## 一个包、一个文件、多个源文件

加载器读取 zip 里的**每一个 `.wgsl` 文件** (外加 `pack.json`)，并按**路径顺序**把它们拼接成单个模块——不存在 `#include`，也没有特殊的入口文件。`pack.wgsl` 只是入口的*惯例名* (引擎自带的默认包就用这个名字)；加载器对它没有任何特殊处理，而参考包自己的 zip 按路径序把它排在第六位，夹在 `light.wgsl` 和 `water.wgsl` 之间。什么都不会坏，原因有二：WGSL 的模块作用域声明与顺序无关；而且**预处理器标志是包级全局的**——每个 `#define` 都在评估任何 `#ifdef` 之前就从所有文件收集完毕，所以 `light.wgsl` 可以检测定义在 `pack.wgsl` 里的 `#ifdef SHADOWS`，哪怕它排序在前 ([预处理器](../api/preprocessor.md))。唯一重要的是模块作用域 `var` 的初始化顺序 ([包结构](../getting-started/pack-structure.md))。

```
pack.wgsl        特性开关 (#define)、调整用常量、各钩子
common.wgsl      哈希、softClip、太阳/golden 辅助函数 — 纯数学
waves.wgsl       水面: 波列、分层、法线、圆环
water.wgsl       水的着色: 天空镜像、闪光、泡沫、深度
foam.wgsl        岸边泡沫 (水后方的几何体)
ice.wgsl         冰材质: 面光照、闪光、增白
light.wgsl       光照管线: 阴影、方块光、分级
clouds.wgsl      云的烘焙 + 天空步进
```

**职责的划分。** 数学住在 `common`；每个文件一个*材质*；被所有材质调用的光照管线住在 `light`；与几何无关的大气住在 `clouds`；而钩子——引擎唯一会提意见的代码——住在 `pack`。一个函数若被两个材质用到，就下移一层。回报是 diff 与复用的便利: 冰的闪光与水的闪光共享 `hashCell` 与 `hourCycle`，两种材质却互不知晓对方的存在。

让构建步骤保持平凡而可见 (脚本里的一个 `cat`，或编辑器的导出功能)；一条命令无法从源码重组的包，不出一周就会背离自己的源码。

## 参考包覆盖了哪些钩子

一个包可以定义十个渲染钩子外加云烘焙；参考包只实现了六个——而每一处缺席同样是一个决定：

| 钩子 | 所在文件 | 缘由
|---|---|---|
| `bloxdTerrainLight` | `pack.wgsl` | 分发器：冰还是固体路径
| `bloxdModelLight` | `pack.wgsl` | 一行——`return solidLight(surface, light);`——模型与地形共享同一套固体色调，生物、物品和玩家永远不会像贴在世界上的贴纸
| `bloxdLiquidSurface` | `pack.wgsl` | 波浪法线、水深颜色、不透明度堆栈
| `bloxdLiquidLight` | `pack.wgsl` | 镜像天空、闪光、泡沫、分级、雾
| `bloxdSkyLight` | `pack.wgsl` | 云层，藏在 `#ifdef CLOUDS` 里
| `bloxdCloudTexture` | `clouds.wgsl` | 云烘焙及其辅助函数

保持引擎默认的五个：全部三个**顶点钩子** (把波浪放进法线而不是几何体——用“不参赛”满足最严格的规则)、**`bloxdTerrainSurface`** (不做逐纹素的地形扭曲) 和 **`bloxdModelSurface`** (模型保留引擎自己的表面处理)。你写下的每个钩子都是一个必须测试的变体；不需要的钩子就是不写的钩子。

## 特性开关: 造你自己的 `#define`

参考包以六个开关开头:

```wgsl
// Switches: put // before one to turn it off, or remove it to turn it on.
#define SHADOWS        // Real shadows, not shade under cover
#define SCENE_DEPTH    // Water deepens over its floor, with shore foam
#define SPARKLES       // Glitter in water's glint, and texels that catch light
#define RINGS          // Rings spreading on water
#define ICE_GLINTS     // Ice texels glint now and then
#define CLOUDS         // Clouds as blocks in the sky
```

下游的一切都以它们为守卫: `#ifdef RINGS` 同时围住圆环函数*和*圆环常量*和*法线中的圆环项。要点在于**特性级的整体移除**: 注释掉一行，整个特性——代码、常量与开销——便从已编译包的每个变体中消失。

采纳之前请先读细则:

- 这些是**编写期开关**，不是运行时选项。每种组合都编译成一个不同的包；发布的包把它们全部固定。引擎自己的宏 (`BLOXD_STRICT` / `BLOXD_ALPHA` / `BLOXD_SCENE_DEPTH`) 才是运行时的变体系统——你的开关嵌在它*之内* ([预处理器](../api/preprocessor.md))。
- 只移除一个*加性项*的开关多半是装饰性纪律——死代码反正会被编译器剔除。真正要紧的开关移除的是**循环与纹理读取** (圆环的噪声循环、阴影 API) 或整个钩子 (CLOUDS 把 `bloxdSkyLight` 整个摘除，还原默认天空)。
- 开关背后的常量也必须被守卫 (`#ifdef RINGS const RING_STRENGTH ... #endif`)——开关一关，验证器立刻拒绝那些还在使用却未定义的引用。偶尔把所有开关全部关掉测试编译一次；只能全开编译的包没有开关，只有装饰。

## surface → light 交接

管线在同一个片段里**于着色中段调用你的 surface 钩子、在末尾调用你的 light 钩子** ([钩子接入内部机制](../internals/hook-invocation.md))。这使模块作用域的 `var<private>` 成为「surface 学到的、light 需要的」信息的天然通道:

```wgsl
#define SPARKLES   // (the pack's own feature switch, defined in pack.wgsl)

// What the surface hook leaves the light hook.
struct PackWaterLayers {
    waves: vec3f,
    rough: f32,
    drift: vec3f,
    chop: vec3f,
}
struct PackWaterSurface {
    layers: PackWaterLayers,
    rippled: vec3f,   // the normal, tilted by the layers
    thickness: f32,   // of the water the eye looks through
    foam: f32,        // with BLOXD_SCENE_DEPTH, else 0
#ifdef SPARKLES
    glint: vec2f,     // texelGlint()
#else
    sheen: f32,       // sheenTowards()
#endif
}
var<private> packWater: PackWaterSurface;
```

让它保持安全的规则:

- **零初始化是有保证的。** `var<private>` 从零开始；surface 钩子缺失或提前返回的变体读到的是正常的零，绝不是垃圾。
- **任何提前 return 之前先写完。** 两个理由: 你自己的 light 钩子不该读到上一个片段的值；更尖锐的是——**导数读取相邻像素**: 若辅助调用在计算基于 `bloxdOpaqueBehind()` 的值的那一行之前提前退出，整个 quad 共享的 `dpdx`/`dpdy` 便成了毒药 ([水的配方 W11](../recipes/water.md) 讲了完整经过)。
- **条件字段是引擎模式的镜像。** 在自己的结构体里写 `#ifdef`，正是 `BloxdSurface.alpha` 得以存在的方式；它让特性关闭的变体保持可编译。
- **它是逐片段状态，不是内存。** 片段之间、绘制之间、帧之间，什么都留不下。若你连*顶点*钩子也需要逐片段数据——那是另一次调用；重新计算。

同一机制还能传递 API 不给的数据: `bloxdOpaqueBehind()` 两个钩子都能调用，但*重建的后方法线* (一个导数技巧) 只在 surface 钩子里计算一次，然后交过去。

## 一条光照管线，多种材质

参考包的 light 钩子是同一条管线上的三个薄适配器:

```wgsl
// The pipeline's shared analysis (Lighting recipes L4): day, sunlit,
// block light and the composed world light, computed once per fragment.
struct PackLighting {
    day: f32,
    sunlit: f32,
    block: vec3f,
    world: vec3f,
}
fn pack_lighting(light: BloxdLightIn) -> PackLighting {
    let day = smoothstep(0.35, 0.85,
        dot(light.skyLightColour, vec3f(0.2126, 0.7152, 0.0722)));
    return PackLighting(day, 1.0, vec3f(0.0), vec3f(1.0));
}

// The hooks are thin adapters over it.
fn bloxdTerrainLight(surface: BloxdSurface, light: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(surface, light);
    let lit = pack_lighting(light);          // once per fragment
    var colour: vec3f;
    if (light.textureId == bloxdTextureIdIce) {
        colour = surface.colour * lit.world; // (material branch: ice)
    } else {
        colour = surface.colour * lit.world; // (the solid path)
    }
    out.colour = bloxdApplyFog(colour, light);
    return out;
}

fn bloxdModelLight(surface: BloxdSurface, light: BloxdLightIn) -> BloxdLight {
    // Models: the same solid path.
    var out = bloxdDefaultLight(surface, light);
    let lit = pack_lighting(light);
    out.colour = bloxdApplyFog(surface.colour * lit.world, light);
    return out;
}
```

材质的分支点是 `textureId` (仅 terrain——模型面携带 0) 或 `flags` (`surface.flags.emissive` 把熔岩和发光方块整个拨出水路径)。一切与材质无关的——昼夜、阴影、方块光、分级、雾——住在管线里；一切材质专属的住在同一个形状的函数背后: `(surface, light, lit) -> vec3f`。

**备忘录正是要点。** `pack_lighting(light)` 返回一个结构体 (`day`、`sunlit`、`block`、`world`)，冰、水与地形全都消费它；`bloxdShadow()` 每片段恰好在其中读取一次。没有这个结构体，一个包每片段要把昼夜重新推导三次、把阴影贴图读三次。

## 常量即调整表

参考包的 `pack.wgsl` 有三分之一是常量，每个都配一行说明用途的注释，(不明显处) 再附上大致范围:

```wgsl
const WHITECAP_STRENGTH = 0.08;         // On tall, rough crests.
const CREST_GLOW_STRENGTH = 0.5;        // Sunlight through wave tops.
const DRIFT_FOAM_STRENGTH = 0.32;
const FOAM_WIDTH = 0.7;                 // Blocks out from the shore,
const FOAM_SOLID = 0.45;                // solid this share, then fading.
```

请把这些当作**那个包自己的校准值**，而不是标准值: 它们是照着那个包的天空色、波高与分级调出来的。借鉴一个技法时，搬走它的*结构*，数值对着你自己的天空与分级重调——[水的配方](../recipes/water.md)、[冰的配方](../recipes/ice.md)与[云的配方](../recipes/clouds.md)把每个常量连同其可用范围一并列出，正是为了这一用途。两条纪律让常量表保持诚实:

- **一个常量，一个含义。** 若 `WIND_STRENGTH` 同时缩放圆环、漂移泡沫*和*天空的霭，调风就意味着重调天空——让正交的旋钮保持正交，或者把这份耦合写进文档。
- **派生常量的派生要看得见。** `SHADE_COLOUR = vec3f(...) / (SUN_TINT * 1.25)` 明说着它与太阳 tint 的关系；在那里放魔法数字，重调太阳时它会无声地坏掉。

## 大型包中的 strict / allow

变体矩阵 ([预处理器](../api/preprocessor.md)) 意味着同一个包有八种编译方式。在这种形状的包里，实践如下:

- **顶点钩子**: 一个也没有 (参考包把波浪搬进了法线，而不是几何)——最严的规则，以不参加来满足。
- **`BLOXD_ALPHA`**: 只有液体 surface 钩子写 alpha；它守住 strict 下限: `#ifdef BLOXD_STRICT alpha = max(alpha, surface.alpha)`——strict 游戏永远不会得到比引擎自己更透的水。
- **`BLOXD_SCENE_DEPTH`**: 每个 `bloxdOpaqueBehind()` 调用、连同依赖它的泡沫，都待在 `#ifdef BLOXD_SCENE_DEPTH` 之后并配一条 `#else` 路径 (假定深度、无泡沫)——于是地形侧的变体用同一份源码编译。
- **特性开关与变体宏可以复合。** `#ifdef BLOXD_ALPHA` 里面再套 `#ifdef SPARKLES` 没问题；不能做的是检测变体宏去*决定行为*、超出文档写明的字段可见性事实——宏说的是哪些字段存在，不是你在哪个游戏里。

## 每个特性的代价

这里没有测量值——只有代价的*形状*，用来指引 FPS 掉下来时先抓哪里 (方法见[性能](performance.md)):

| 特性 | 每片段代价 | 备注 |
|---|---|---|
| 光照管线 (L 各节) | ~2 次亮度点积、一条 `pow` 链、一次阴影读取 | 跑在*每一个*片段上——地板价 |
| 水的分层 | 4–6 次噪声斜率 (16–24 个哈希)、6 次正弦 | 无纹理读取；附加项按距离门控 |
| 纹素闪光 / 闪烁 | 1 次 PCG3D + 1–2 次值噪声，仅冰 / 水顶面 | 第二个哈希只在点亮的纹素上 |
| 岸边泡沫 | 几何数学 + 2 次 PCG3D | 只在水顶面下 `behind.hit` 之处 |
| 圆环 | 循环中的 3 次噪声斜率 | 最容易砍掉的水特性 |
| 云的步进 | 每个*天空*像素 2–4 次带符号距离读取 | skip-ahead 扛下了重活 |
| 云的烘焙 | 一次，不在帧路径上 | 放开手脚花 |

两个比任何微优化都大的结构性胜利: `fogAlpha` 提前退出 (雾已取胜时跳过全部液体着色——地平线处的水白送)，以及只从 sky 钩子调用 `bloxdSetCloudCover` (它在别处是 no-op，别浪费其他钩子的时间去算它)。

## 包的成长清单

1. 从钩子出发向外长: 先默认值，再一个效果，然后测量。
2. 第二个材质一需要昼夜，就引入 `pack_lighting()`。
3. 每个特性配一个特性开关，连同它的常量，并做关闭状态的测试编译。
4. 用过两次的函数搬进共享层；常量按它调校的对象命名。
5. 单文件组装保持一条命令；分发前验证发布文件在全部 8 种变体下都能编译 ([实机测试清单](testing.md))。

## 相关

- [着色器钩子](../api/hooks.md) · [预处理器](../api/preprocessor.md) · [钩子接入内部机制](../internals/hook-invocation.md)
- [水的配方](../recipes/water.md) — 放进上下文的交接与导数规则
- [性能](performance.md) · [实机测试清单](testing.md)
