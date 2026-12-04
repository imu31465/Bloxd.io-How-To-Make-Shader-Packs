# 指南

本节介绍着色器包的工作机制与设计思路。功能边界见[着色器包能与不能做的事](constraints.md)；按目标整理的代码示例见[实战配方](../recipes/)。

## 导航

| 页面 | 内容 |
|---|---|
| [包架构](architecture.md) | 特性开关、源码拆分、surface→light 交接、一条管线与多种材质 |
| [光照的运作方式](lighting.md) | 引擎默认光照做了什么，以及你能重建到什么程度 |
| [阴影](shadows.md) | 把 skyLight 当体素阴影贴图用；提升曲线的逆变换 |
| [让水自然](water.md) | 水体统合配方与水下 3 层现实 (完整系统: [水的配方](../recipes/water.md)) |
| [设计夜晚观感](night.md) | 「影黑了面却亮」的问题 |
| [模型与纹理](models.md) | Model 程序绘制与读取什么 |
| [写实化: 两种流派](realism.md) | 叠加系与全量重打光系 |
| [着色器包能与不能做的事](constraints.md) | 能力地图: 可达、不可达、有条件，以及原因 |
| [性能](performance.md) | 开销表与实践指引 |
| [实机测试清单](testing.md) | 发布前检查清单 |
| [与纹理包组合](combinations.md) | 与纹理包的搭配 |
| [调试技巧](debugging.md) | 症状 → 原因诊断 |

> 目标API: 5
