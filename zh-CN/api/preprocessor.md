# 预处理器

> 目标API: 5 · 状态: Analyzed (从现行验证器复原)

条件编译只支持 `#define NAME` (不带值) / `#ifdef` / `#ifndef` / `#else` / `#endif`。`#` 须在行首 (函数体内也可以)。宏名匹配不区分大小写；`#ifdef` 的名称写错时，错误消息会列出官方集合。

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
- **只存在这五条指令。** 其他任何 `#` 开头的行：*"A line starting with # must be #define, #ifdef, #ifndef, #else or #endif."* / *"`<name>` isn't supported; packs can use #define, #ifdef, #ifndef, #else and #endif."*
- **每个块只能有一个 `#else`。** 出现第二个：*"This #ifdef or #ifndef already has an #else."* 孤立的 `#else`/`#endif`：*"… has no #ifdef or #ifndef to belong to."*

> 参考包把它的六个特性各变成一个标志（`SHADOWS`、`SCENE_DEPTH`、`SPARKLES`、`RINGS`、`ICE_GLINTS`、`CLOUDS`），这样注释掉一行，代码、常量和开销就一起消失 ([着色器包架构](../guides/architecture.md))。

## 已定义的宏 (3 个)

| 宏 | 定义于 | 典型用法 |
|---|---|---|
| `BLOXD_STRICT` | 严格游戏变体 (strict.terrain / strict.liquid / strict.model) | 用 `#ifndef BLOXD_STRICT` 包住整个 vertex 钩子与 `discard` |
| `BLOXD_ALPHA` | 存在 `BloxdSurface.alpha` 的变体 — 全部 liquid + 非 strict 的 terrain/model | 包住涉及 alpha 的代码 |
| `BLOXD_SCENE_DEPTH` | 全部液体变体 | 包住 `bloxdOpaqueBehind()` 调用 |

## 宏 × 变体矩阵

| 变体 | `BLOXD_STRICT` | `BLOXD_ALPHA` | `BLOXD_SCENE_DEPTH` |
|---|---|---|---|
| `allow.terrain` | – | ✓ | – |
| `allow.liquid` | – | ✓ | ✓ |
| `allow.model` | – | ✓ | – |
| `allow.sky` | – | ✓ | – |
| `strict.terrain` | ✓ | – | – |
| `strict.liquid` | ✓ | ✓ | ✓ |
| `strict.model` | ✓ | – | – |
| `strict.sky` | ✓ | – | – |

terrain / liquid / model / sky 的差异是**独立程序，不是宏** — `#ifdef BLOXD_TERRAIN` 并不存在。

## 已移除的宏

- **`BLOXD_LIGHTING`** — v5 已移除。光照状态是 [`bloxdLit()`](lighting.md#bloxdlit--门控) 的运行时问题，不再是编译分支。使用它会使验证失败：

> *「BLOXD_LIGHTING was removed in apiVersion 5; test bloxdLit() in code instead.」*

v4 迁移模式：

```wgsl
// v4 (fails validation on v5)
#ifdef BLOXD_LIGHTING
fn bloxdTerrainLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight { ... }
#endif

// v5 (migrated)
fn bloxdTerrainLight(surface: BloxdSurface, light: BloxdLightIn) -> BloxdLight {
    if (!bloxdLit()) { return bloxdDefaultLight(surface, light); }
    // ... lighting-enabled processing
}
```

## 示例

```wgsl
fn bloxdTerrainSurface(s: BloxdSurfaceIn) -> BloxdSurface {
    var out = bloxdDefaultSurface(s);
    out.colour = out.colour * vec3f(1.0, 0.9, 0.8);
    #ifdef BLOXD_ALPHA                          // terrain has alpha only in allow
    out.alpha = s.alpha;
    #endif
    return out;
}

#ifndef BLOXD_STRICT                            // vertex hooks always need this guard
fn bloxdTerrainVertex(v: BloxdVertexIn) -> BloxdVertex {
    var out = bloxdDefaultVertex(v);
    out.position.y += sin(bloxdSeconds()) * 0.05;
    return out;
}
#endif
```

## 宏决定结构体形状

- `BloxdSurface.alpha` 只在 `#ifdef BLOXD_ALPHA` 内存在
- `bloxdOpaqueBehind()` 只在 `#ifdef BLOXD_SCENE_DEPTH` 内可调用

见[结构体](structures.md#条件字段--宏)。

## 相关

- [入门指南: 变体](../getting-started/variants.md) · [引擎内部: 着色器验证](../internals/shader-validation.md)
