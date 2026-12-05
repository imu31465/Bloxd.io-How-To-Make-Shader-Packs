# 实战配方

按目的组织的代码示例。「原理怎么运作」的一面在[指南](../guides/)。这里的一切都已移植到 v5 词汇 (`flags` / `bloxdLit()` / `fogAlpha` / `bloxdSeconds()`) 并加了守卫以通过 8 种变体 (strict / allow × terrain / liquid / model / sky)。

## 导航

| 页面 | 内容 |
|---|---|
| [颜色配方](colors.md) | tint、饱和度、色温、棕褐、高度渐变 |
| [光照配方](lighting.md) | S 曲线、自定义雾、夜晚、洞穴、日落 |
| [自发光配方](emission.md) | 脉动灯光、发光矿石、萤火虫 |
| [坐标配方](coordinates.md) | 世界/方块坐标、棋盘、哈希、视线向量 |
| [时间配方](animation.md) | 昼夜循环、摆动、极光 |
| [液体配方](liquids.md) | 涟漪、alpha、水下浑浊 |
| [水的配方](water.md) | 分层波浪系统、闪光、闪烁、深度吸收、岸边泡沫 |
| [冰的配方](ice.md) | 冰的面光照、纹素稳定闪光、保留 AO 的闪烁、增白 |
| [云的配方](clouds.md) | 云纹理、积云/卷云、明暗、漂移、地面阴影 |
| [天空、太阳与月亮配方](sky.md) | 原生天体的先藏后画、形状、辉光、星星、日出日落 |
| [顶点配方 (仅 allow)](vertices.md) | 草摇摆、波浪、脉动地形 |
| [数学小技巧](math.md) | 哈希、噪声与其解析梯度、免回绕周期、软削波、亮度、select()、舍入 |
| [写实系配方](realism.md) | 暖×冷、高光、ACES、投影阴影 |
| [模型着色器](model-shaders.md) | v5 — 手持物品、皮肤、植物摇摆 |
| [附魔效果](enchant-effects.md) | v5 — 移除、增强、重着色闪光 |

> 目标API: 5 · 状态: Verified (原始配方的 v5 移植 — 分发前仍建议以游戏内编译复核)
