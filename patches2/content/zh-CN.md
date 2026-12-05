<!-- audit2-sha256: 22806ae9d02ef98245e22971378f6623b0f684904e206bf32ac62e0c7026ac61 -->
<!-- @pre -->
## 包自定义的标志

`#define NAME` 声明一个**属于你自己**的标志；在包里的任何地方——包括从*另一个文件*——用 `#ifdef` / `#ifndef` 检测它：

```wgsl
// light.wgsl —— 检测 pack.wgsl 定义的 SHADOWS
#ifdef SHADOWS
fn packSunShadow() -> f32 { return bloxdShadow(); }
#endif
```

**标志是对整个包定义的。** 预处理器在评估任何 `#ifdef` *之前*，先从每个文件收集每一个 `#define`，因此文件顺序对标志从来都不重要。参考包把它的六个开关定义在 `pack.wgsl` 里，而按加载器的路径序拼接时排在 `pack.wgsl` *之前*的 `light.wgsl`，照样能顺利检测 `#ifdef SHADOWS` ([包结构](../getting-started/pack-structure.md))。开关放在哪里读起来最顺就放哪里；它不必先于使用它的地方出现。

对一个你的包从未定义的标志做 `#ifdef`，结果就是 **false**——这正是特性开关关闭特性的方式（把 `#define` 那行注释掉，所有被保护的代码块就全部消失）。例外是保留名：`bloxd` 前缀只属于引擎，因此检测一个拼作 `bloxd` 开头、又不是三个官方宏之一的名字会验证失败，错误消息会列出官方集合。

规则，用验证器自己的话：

- **不能带值。** *"#define takes only a flag name; values use const."* 标志就是开/关；数字由 `const` 承担。
- **引擎名字是禁区。** *"Names starting with bloxd, in any case, are reserved for the engine, so packs can't #define them."*
- **条件块里不能 define。** *"#define can't be inside #ifdef, #ifndef or #else; flags are defined for the whole pack."* 标志不能是条件性的，而且没有 `#undef`、没有 `#elif`。
- **只存在这五条指令。** 其他任何 `#` 开头的行： *"A line starting with # must be #define, #ifdef, #ifndef, #else or #endif."* / *"`<name>` isn't supported; packs can use #define, #ifdef, #ifndef, #else and #endif."*
- **每个块只能有一个 `#else`。** 出现第二个： *"This #ifdef or #ifndef already has an #else."* 孤立的 `#else`/`#endif`: *"… has no #ifdef or #ifndef to belong to."*

> 参考包把它的六个特性各变成一个标志（`SHADOWS`、`SCENE_DEPTH`、`SPARKLES`、`RINGS`、`ICE_GLINTS`、`CLOUDS`），这样注释掉一行，代码、常量和开销就一起消失 ([着色器包架构](../guides/architecture.md))。

<!-- @archnew -->
加载器读取 zip 里的**每一个 `.wgsl` 文件** (外加 `pack.json`)，并按**路径顺序**把它们拼接成单个模块——不存在 `#include`，也没有特殊的入口文件。`pack.wgsl` 只是入口的*惯例名* (引擎自带的默认包就用这个名字)；加载器对它没有任何特殊处理，而参考包自己的 zip 按路径序把它排在第六位，夹在 `light.wgsl` 和 `water.wgsl` 之间。什么都不会坏，原因有二：WGSL 的模块作用域声明与顺序无关；而且**预处理器标志是包级全局的**——每个 `#define` 都在评估任何 `#ifdef` 之前就从所有文件收集完毕，所以 `light.wgsl` 可以检测定义在 `pack.wgsl` 里的 `#ifdef SHADOWS`，哪怕它排序在前 ([预处理器](../api/preprocessor.md))。唯一重要的是模块作用域 `var` 的初始化顺序 ([包结构](../getting-started/pack-structure.md))。

<!-- @hooks -->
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

<!-- @psnew -->
- 多个 `.wgsl` 文件会合并为一个模块，因此代码可以拆分到多个文件和子目录中，文件名也不受限制。合并顺序按**路径的字典序**确定（模块级声明与顺序无关；唯一对顺序敏感的代码是模块作用域 `var` 的初始化——永远不包括 `#define`/`#ifdef`，因为预处理器标志会在评估任何条件之前从整个包收集，参见[预处理器](../api/preprocessor.md)）。非 `.wgsl` 文件（如 README）会被忽略。

<!-- @manifest -->
## 能通过加载的最小清单

验证要求的只有 `apiVersion` 加 `name`——可选字段不仅在 schema 里可选，在实际中也是。参考包 "Ultra" 交付的清单恰好三个字段、64 字节：

```json
{ "apiVersion": 5, "name": "Ultra Preset", "author": "Bloxd" }
```

没有 `description` (设置界面只是不多显示什么)，也没有 `keepCircleShadows`——于是在会投射实体日影的游戏里，该包对 `bloxdShadow()` 的使用让引擎丢掉了玩家和生物脚下的圆形斑影，而这正是这个包想要的观感 ([阴影](../guides/shadows.md))。你省略的每一个字段，都是一项你接受了默认值的行为；最小清单是一种表态，不是偷懒。

<!-- @stack -->
**完整的不透明度堆栈，按参考包的顺序。** 上面的清单只展示了水深核心；实际发布的 `bloxdLiquidSurface` 在同一处组合五项——每个特性一项：水深主体 (`SHALLOW_ALPHA`→`DEEP_ALPHA`，随厚度) → 均匀掠射混合 → 开启 `SPARKLES` 时固定纹素**加**不透明度 (`+ glint.x · TEXEL_GLINT · TEXEL_GLINT_ALPHA`——闪光的纹素读起来是*浮在*水面上的光，而不是贴在下面的贴花，W8) → 开启 `BLOXD_SCENE_DEPTH` 时岸沫取 **max** (`max(alpha, foam · FOAM_OPACITY)`——泡沫绝不透光，W11) → 之后才是 strict 下限和截断。先加后 max，从不用嵌套 mix：每个特性恰好贡献一项，关掉它不必动别人。

<!-- @rownew -->
| `TEXEL_GLINT_SHARE` / `TEXEL_GLINT_FOCUS` / `TEXEL_GLINT_ALPHA` | 0.3 / 450 / 0.6 | 0.15–0.5 / 300–700 / 0.3–0.8 | 稀疏的闪光纹素 / 其宽度 / 它们增加的不透明度 |