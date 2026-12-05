# 冰的配方

> 目标API: 5 · 状态: Analyzed (技法提取自「Ultra」参考包 `preset_ultra`；全部代码块均通过 8 种变体的 WGSL 验证器 — 尚未实机复核)

引擎像照亮其他任何方块一样照亮冰。着色器包能补上的是: 来自半向量的**方向性光泽**、**每次整亮好几秒、落在固定纹素上**的闪光 (而不是爬行的微闪)，以及一种增白处理——让明亮的冰读作苍白、致密的冻结之水，而不是白色塑料。参考包对半透明的 `ice` 纹理特殊对待，让 `ice_brick` (一个不透明方块) 保持普通光照——两者都以 `bloxdTextureIdIce` / `bloxdTextureIdIceBrick` 收录在[纹理目录](../api/texture-catalog.md)里。

这里的一切都是 terrain light 钩子的工作: 冰是方块，所以它的钩子就是地形钩子，按 `textureId` 分支。

## I1. 按冰纹理分支

**实现效果。** 只为半透明的冰方块加上冰专属着色，其余一切原样不动。

```wgsl
fn bloxdTerrainLight(surface: BloxdSurface, light: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(surface, light);
    if (light.textureId == bloxdTextureIdIce) {
        // ice-specific colour (the sections below fill this in)
        out.colour *= vec3f(0.808, 1.036, 0.944);
    }
    return out;
}
```

**约束。** **大多数模型面上 `textureId` 为 0** (模型自带的纹理)——模型钩子不应据它分支；地形钩子看到的才是图集 id。`ice_brick` 是*另一种*纹理，且刻意不做特殊处理: 它不透明，不透明的砖若按冰来照，夜里会发光。按名称常量比较，绝不按数字 ([纹理注册表的工作方式](../internals/texture-registry.md))。

## I2. 冰的面光照: 是曲线，不是缩放

**实现效果。** 保住玻璃质感、随方向而变的冰: 向阳面明亮，但衰减*快于线性*——对游戏的方向项做一条幂曲线，再配缩放过的环境光。

**数学原理。** 引擎的 `directional` (Lambert 求和) 线性响应；把它提到小于 1 的幂 (`pow(directional, 0.876)`) 会*抬高*中间段——介于「正对太阳」与「侧向」之间的面保持可见，侧向的面照样掉下去。参考包先乘一个固定的面光 (`0.483 · directional^0.876`)，让曲线与增益成为各自独立的旋钮，再把环境光乘 1.18，免得内部的面发灰。

```wgsl
const packIceFaceLight = 0.483;   // directional light on ice: this
const packIceFaceCurve = 0.876;   // times it, raised to this power
const packIceAmbient = 1.179;     // ambient light times this
const packIceTint = vec3f(0.808, 1.036, 0.944);

fn bloxdTerrainLight(surface: BloxdSurface, light: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(surface, light);
    if (light.textureId == bloxdTextureIdIce && bloxdLit()) {
        var faces = light;
        faces.directional = packIceFaceLight
            * pow(max(light.directional, 1e-6), packIceFaceCurve);
        faces.ambient = light.ambient * packIceAmbient;
        // Re-light the albedo with the rebuilt face terms (engine path).
        out.colour = surface.colour * packIceTint
            * saturate(faces.ambient + faces.directional * faces.diffuse
                + faces.emissive);
        out.colour = bloxdApplyFog(out.colour, light);
    }
    return out;
}
```

**调整。** `packIceFaceLight` 设定整体亮度 (0.4–0.6)；`packIceFaceCurve` 设定衰减形状——1.0 是游戏自身的线性响应，更低 (0.8–0.9) 更玻璃，更高 (1.1–1.3) 更硬、更像石头。这三个数字是参考包为*它自己的*分级做的校准 ([光照配方](lighting.md) 中的 L7)；做完你自己的分级后请重新调校。

**失败与修正。** 正午时冰发暗: 你的分级乘了两次——要么用面光照，要么用引擎默认，不能都用 (参考包从 `surface.colour` 重建，仅对冰丢弃 `litColour`)。`max(directional, 1e-6)` 很重要: 0 的分式幂处于近似未定义的地带，有的驱动按 0 处理，有的按 NaN。

## I3. 宽域光泽

**实现效果。** 随你走动掠过冰面的一抹柔和高光——镜面波瓣的宽表亲，便宜又稳定，每个冰片段都跑得起。

**数学原理。** Blinn 半向量朝向——`dot(normal, normalize(toEye + sunDir))`——提到*低*幂 (4)，并从三处门控: 太阳已升起 (`smoothstep(0, 0.2, sun.y)`)、天空开阔 (`smoothstep(0.45, 0.98, skyLight)`)，以及 (有真实阴影时) 片段不在阴影里。光泽用**引擎的 skyLightColour** 而不是太阳自己的 tint，因此无论游戏 (或另一个包的天空) 显示的是哪片天，它都跟着走。

```wgsl
const packIceSheen = 0.1377;      // the sun's sheen strength
const packIceSheenFocus = 4.0;    // higher is narrower

fn bloxdTerrainLight(surface: BloxdSurface, light: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(surface, light);
    if (light.textureId == bloxdTextureIdIce && bloxdLit()) {
        let sunDirection = bloxdSunDirection();
        let eye = bloxdEyePosition();
        let halfway = normalize(eye - light.position) + sunDirection;
        let facing = saturate(dot(light.normal, halfway)
            / max(length(halfway), 1e-4));
        let shown = smoothstep(0.0, 0.2, sunDirection.y)
            * smoothstep(0.45, 0.98, light.skyLight);
        // Sunlit: with real shadows, multiply by bloxdShadow() here (I4).
        out.colour += light.skyLightColour * shown * packIceSheen
            * pow(facing, packIceSheenFocus);
        out.colour = bloxdApplyFog(out.colour, light);
    }
    return out;
}
```

**调整。** `packIceSheenFocus` 2–8: 低读作光泽，高读作光斑。光泽颜色: `skyLightColour` 跟随天空；想要金色黄昏的冰，就换成太阳 tint (`sunColour` 式，见[水的配方 W6](water.md))。

## I4. 世界纹素级的稳定闪光

**实现效果。** 全页的核心: 属于*冰本身*的闪烁——每个闪光住在一个固定纹素上，每 5–10 秒完整点亮片刻，然后休息。整片冰在眨眼；没有任何像素在爬。

**数学原理。** 四个想法，全部出自同一个 3D 哈希。

1. **世界稳定的纹素身份**——`floor(position·8 − normal·0.5)` 是恰在面内侧的纹素；`+ renderOffset·8` 把它搬进世界坐标，于是同一块冰晶无论你站在哪里都持有同样的随机值。(`− normal·0.5` 偏置让边界像素不在两个纹素的哈希之间翻转——见[水的配方 W8](water.md)。)
2. **整纹素求值**——高光在**纹素中心**求值，不在片段位置。整个纹素于是作为一体朝向光源、或不朝向: 这就是「纹素在闪光」与逐像素微闪的区别。
3. **稀疏抽取**——`random.z >= 1 − share·highlight`: 只有*高光内部*一部分纹素成为候选，于是太阳的反射路径闪烁密集，其余的冰保持安静。
4. **占空比闪烁**——一个免回绕的小时周期 (`hourCycle`，[数学小技巧](math.md))，配*逐纹素*的随机周期 (5–10 秒) 与相位；闪光在其周期里点亮固定份额。而增白量是*第四个*随机值——从高处很远的一个纹素 (`texel + (0, 1048576, 0)`) 哈希而来，不必另做一套哈希设计便与前三个独立。

```wgsl
fn pack_hashCell(cell: vec3i) -> vec3f {
    // PCG3D (Jarzynski & Olano, "Hash Functions for GPU Rendering"):
    // three random values per whole-number cell.
    var v = bitcast<vec3u>(cell) * 1664525 + 1013904223;
    v.x += v.y * v.z;
    v.y += v.z * v.x;
    v.z += v.x * v.y;
    v ^= v >> vec3u(16);
    v.x += v.y * v.z;
    v.y += v.z * v.x;
    v.z += v.x * v.y;
    return vec3f(v >> vec3u(8)) / 16777216.0;
}
// 0-1 through a cycle that runs a whole number of times per hour, so
// bloxdSeconds()'s 3600 s wrap never jumps.
fn pack_hourCycle(cyclesPerHour: f32, offset: f32) -> f32 {
    let hour = (bloxdSeconds() % 3600.0) / 3600.0;
    return fract(hour * floor(cyclesPerHour) + offset);
}

const packBlockTexels = 8.0;      // texels along a block's texture
const packIceGlintShare = 0.34;   // share of texels that can glint
const packIceGlintFocus = 4.0;    // highlight tightness for the picking
const packIceGlintFloor = 0.4;    // wider floor so edges get candidates
const packIceGlintOn = 0.15;      // share of its 5-10 s cycle a glint is on
const packIceGlintColour = vec3f(0.92, 1.0, 1.0);

// How much this texel glints right now (0 or a whitening amount).
fn pack_iceGlint(light: BloxdLightIn, sunlit: f32) -> f32 {
    let sunDirection = bloxdSunDirection();
    let eye = bloxdEyePosition();

    // World-stable texel identity.
    let texel = floor(light.position * packBlockTexels - light.normal * 0.5);
    let worldTexel = vec3i(texel) + bloxdRenderOffset() * i32(packBlockTexels);
    let random = pack_hashCell(worldTexel);

    // The highlight at the texel's centre, so it glints or doesn't as a whole.
    let centre = (texel + 0.5 + light.normal * 0.5) / packBlockTexels;
    let centreHalfway = normalize(eye - centre) + sunDirection;
    let centreFacing = saturate(dot(light.normal, centreHalfway)
        / max(length(centreHalfway), 1e-4));
    let highlight = max(pow(centreFacing, packIceGlintFocus),
        centreFacing * packIceGlintFloor);

    // Sparse candidates inside the highlight, each on its own 5-10 s cycle.
    let picked = random.z >= 1.0 - packIceGlintShare * highlight;
    let cycle = pack_hourCycle(360.0 + random.x * 360.0, random.y);
    let on = picked && cycle < packIceGlintOn;
    if (!on) {
        return 0.0;
    }

    // A fourth random value: the hash of a texel far above.
    let whiteness = pack_hashCell(worldTexel + vec3i(0, 1048576, 0)).x;
    let shown = smoothstep(0.0, 0.2, sunDirection.y)
        * smoothstep(0.45, 0.98, light.skyLight) * sunlit;
    return shown * whiteness;
}

fn bloxdTerrainLight(surface: BloxdSurface, light: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(surface, light);
    if (light.textureId == bloxdTextureIdIce && bloxdLit()) {
        let glint = pack_iceGlint(light, 1.0);
        // The glint colour: ice tinted towards its own pale colour.
        out.colour = mix(surface.colour * vec3f(0.808, 1.036, 0.944),
            packIceGlintColour * max(surface.colour.r,
                max(surface.colour.g, surface.colour.b)), glint);
        out.colour = bloxdApplyFog(out.colour, light);
    }
    return out;
}
```

**调整。** `packIceGlintShare` 0.2–0.5 配 `packIceGlintOn` 0.1–0.25: 更多的纹素亮得更久，或者更少、更亮——后者读起来更冷。周期散布 `360 + random·360` 给出 5–10 秒的周期；想要更慵懒的冰就拉宽。`1048576` 偏移可以是任意不同的整数——见[加盐单元格](math.md)；远单元格只是双保险。

**失败与修正。**
- **闪光随相机爬动**——你哈希的是渲染纹素，没加 `bloxdRenderOffset()·8`。
- **一个纹素内部微闪**——你在片段位置而不是纹素中心求值了 `facing`。
- **所有纹素同步眨眼**——你共用了一个周期；周期与相位都必须来自纹素自己的哈希。
- **屋顶下/夜里也有闪光**——缺了 `shown` 的门控 (太阳高度、skyLight、阴影)。
- **整个高光亮成一片而不是在闪烁**——`picked` 恒为真: 份额乘的是*高光* (`share·highlight`)，所以候选主要存在于高光内部。

**性能。** 每个冰片段一次 PCG3D (增白的第二次哈希只在 `on` 的纹素上跑) 加一次 `pow`。不免费，但有界: 在视距之外把它门控掉，并且记住 `textureId == ice` 本就排除了世界的大半。

## I5. 保留 AO 的闪光与按亮度增白

**实现效果。** 一并解决两个整合问题: 闪光*随角落一同变暗*而不是把角落照亮 (保住环境光遮蔽)，以及让明亮的冰变得**苍白、去饱和**——像压实的雪——而不是削顶成白色塑料。

**数学原理。** 环境光遮蔽藏在 `surface.colour` 里 (它是 纹理 × tint × AO)。冰的纹素在 AO *之前*已近纯白 (峰值 0.97–1)，因此 AO 表现为峰值降低——也就是说: 用纹素自己的峰值通道 (`peak(colour)`) 缩放闪光颜色，再对面的方向项加一条幂曲线添些层次，即可保住遮蔽。增白: 以 `skyLight = 1` 重新着色来判断「它白天在户外会有多亮」 (于是洞里与夜里判断如一)，再从一个亮度区间 `smoothstep` 进一场朝 `vec3f(peak)` 的混合——此处的「灰」是*通道相等*意义上的灰，读作苍白，而不是饱和到发白。

```wgsl
fn pack_hashCell(cell: vec3i) -> vec3f {
    var v = bitcast<vec3u>(cell) * 1664525 + 1013904223;
    v.x += v.y * v.z;
    v.y += v.z * v.x;
    v.z += v.x * v.y;
    v ^= v >> vec3u(16);
    v.x += v.y * v.z;
    v.y += v.z * v.x;
    v.z += v.x * v.y;
    return vec3f(v >> vec3u(8)) / 16777216.0;
}
fn pack_hourCycle(cyclesPerHour: f32, offset: f32) -> f32 {
    let hour = (bloxdSeconds() % 3600.0) / 3600.0;
    return fract(hour * floor(cyclesPerHour) + offset);
}
fn pack_peak(colour: vec3f) -> f32 {
    return max(colour.r, max(colour.g, colour.b));
}

const packBlockTexels = 8.0;
const packTopFaceLight = 0.9;      // the game's directional light on top faces
const packIceGlintShare = 0.34;
const packIceGlintFocus = 4.0;
const packIceGlintFloor = 0.4;
const packIceGlintOn = 0.15;
const packIceGlintCurve = 0.735;   // glints dim on dim faces: a power
const packIceTint = vec3f(0.808, 1.036, 0.944);
const packIceGlintColour = vec3f(0.92, 1.0, 1.0);
const packIcePaleFrom = 0.928;     // paler from this brightness
const packIcePaleTo = 1.031;       // fully by this
const packIcePale = 0.346;         // this far towards grey
const packIceSheen = 0.1377;
const packIceSheenFocus = 4.0;
const packIceSheenLift = 0.469;    // sheen brightens by it times this
const packIceSheenPale = 2.583;    // and pales by it times this

fn pack_iceGlintAmount(light: BloxdLightIn) -> f32 {
    let sunDirection = bloxdSunDirection();
    let eye = bloxdEyePosition();
    let texel = floor(light.position * packBlockTexels - light.normal * 0.5);
    let worldTexel = vec3i(texel) + bloxdRenderOffset() * i32(packBlockTexels);
    let random = pack_hashCell(worldTexel);
    let centre = (texel + 0.5 + light.normal * 0.5) / packBlockTexels;
    let centreHalfway = normalize(eye - centre) + sunDirection;
    let centreFacing = saturate(dot(light.normal, centreHalfway)
        / max(length(centreHalfway), 1e-4));
    let highlight = max(pow(centreFacing, packIceGlintFocus),
        centreFacing * packIceGlintFloor);
    let picked = random.z >= 1.0 - packIceGlintShare * highlight;
    let cycle = pack_hourCycle(360.0 + random.x * 360.0, random.y);
    if (!(picked && cycle < packIceGlintOn)) {
        return 0.0;
    }
    let whiteness = pack_hashCell(worldTexel + vec3i(0, 1048576, 0)).x;
    return smoothstep(0.0, 0.2, sunDirection.y)
        * smoothstep(0.45, 0.98, light.skyLight) * whiteness;
}

fn bloxdTerrainLight(surface: BloxdSurface, light: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(surface, light);
    if (light.textureId == bloxdTextureIdIce && bloxdLit()) {
        // 1. The sheen (I3), and the glint amount (I4).
        let sunDirection = bloxdSunDirection();
        let eye = bloxdEyePosition();
        let halfway = normalize(eye - light.position) + sunDirection;
        let facing = saturate(dot(light.normal, halfway)
            / max(length(halfway), 1e-4));
        let shown = smoothstep(0.0, 0.2, sunDirection.y)
            * smoothstep(0.45, 0.98, light.skyLight);
        let sheen = light.skyLightColour * shown * packIceSheen
            * pow(facing, packIceSheenFocus);
        let glint = pack_iceGlintAmount(light);

        // 2. AO-preserving glints: dim with the face's own light. Ice texels'
        // brightest channel is 0.97-1 before AO, so scaling the glint colour
        // by it keeps the occlusion.
        let faceLit = pow(saturate(light.directional / packTopFaceLight),
            packIceGlintCurve);
        let glinted = mix(surface.colour * packIceTint,
            packIceGlintColour * pack_peak(surface.colour), glint * faceLit);

        // 3. Paler where brightest, judged outdoors by day (so the judgement
        // is the same anywhere), and in the sheen.
        let lift = sheen * packIceSheenLift;
        var outdoors = light;
        outdoors.skyLight = 1.0;
        let outdoorPeak = pack_peak(glinted * saturate(
            outdoors.ambient * 1.179 + outdoors.directional
            * outdoors.diffuse) + lift);
        let edge = smoothstep(packIcePaleFrom, packIcePaleTo, outdoorPeak)
            * packIcePale;

        // 4. Light, then whiten past the peak.
        var faces = light;
        faces.directional = 0.483 * pow(max(light.directional, 1e-6), 0.876);
        faces.ambient = light.ambient * 1.179;
        let lit = glinted * saturate(faces.ambient
            + faces.directional * faces.diffuse + faces.emissive) + lift;
        let pale = saturate(edge + pack_peak(sheen) * packIceSheenPale);
        var colour = mix(lit, vec3f(pack_peak(lit)), pale);
        out.colour = bloxdApplyFog(colour, light);
    }
    return out;
}
```

(参考包在第 3、4 步之间套用自己的 `faceShade`/`grade` 链——带阴影与分级的完整整合见[光照配方](lighting.md)；上面的代码块是冰专属的精髓，自成一体。)

**调整。** `packIcePaleFrom/To` 框住「亮但不削顶」——0.9→1.05 只增白接近纯白的纹素；0.5→0.8 会增白半个方块 (半融的雪泥)。`packIcePale` 是混合量: 0.3 含蓄，0.7 就是雪原。`packIceGlintCurve` 0.6–0.9: 角落吞掉闪光的力度。

**失败与修正。**
- **冰像白色塑料**——你把 RGB 统一钳制或缩放了；修正*正是*那场朝 `vec3f(peak)` 的 `mix`: 通道相等，且绝不超过原峰值。
- **闪光照亮暗角**——缺了 `faceLit` 缩放，或它由 `ambient` (平坦) 而非 `directional` (随面而变) 算出。
- **昼夜交替时增白闪烁**——亮度判断必须*在构造上就是白天的户外* (`skyLight = 1` 技巧)，而不是读自实时的光照。

## 性能说明

- 每片段的开销全是哈希与 `pow`——没有纹理读取。重的部分 (闪光哈希) 只在 `textureId == ice` 的面上运行。
- 第二个哈希 (`whiteness`) 只在闪光点亮时运行——把它留在提前退出之内。
- 增白的重着色 (`outdoors`) 复用同一个 `light` 结构体；那是算术，不是 API 调用。

## 相关

- [光照配方](lighting.md) — 冰所接入的面着色与分级链
- [水的配方](water.md) — 水面上的纹素稳定闪光，同一族哈希
- [数学小技巧](math.md) — `pack_hashCell` (PCG3D)、`hourCycle`、`peak`
- [纹理注册表的工作方式](../internals/texture-registry.md) — 具名纹理常量
