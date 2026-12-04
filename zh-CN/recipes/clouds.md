# 云的配方

> 目标API: 5 · 状态: Analyzed (依 v5 标头撰写；全部代码块均通过 8 种变体的 WGSL 验证器，并在离线 WebGPU 环境中完成渲染验证 — 尚未实机复核)

引擎不绘制云。它给你的是: 一张由你的包一次性烘焙的 **512×512 云纹理**、三个把它读回来的函数，以及用来把原生太阳、月亮和星星藏到你绘制内容之后的 `bloxdSetCloudCover`。逼真的云从此完全是你 Sky 钩子的工作——本页就是这份手册: 从第一朵能认出是「云」的云，到一整片会漂移、有明暗、能投影的天空。

## 各部件如何配合

| 部件 | 作用 | 规则 |
|---|---|---|
| `bloxdCloudTexture` 钩子 | 烘焙纹理，每纹素一个 `f32`，`> 0` =「云」 | 在任何绘制之外逐纹素运行一次: 噪声可以；访问器、导数、`discard`、帧函数 (`bloxdSeconds` 等) 和 `bloxdWorldPosition` 不行 |
| `bloxdCloudTexel(texel)` | 读取烘焙值 (每 512 环绕) | 需要烘焙钩子；包能运行的地方都能调用 |
| `bloxdCloudSignedDistance(texel)` | 到最近异类纹素的带符号切比雪夫距离 (以纹素计): 云内 −1…−16，云外 +1…+16，跨边缘 ±1 | 读一次；「0 表示引擎没能算出来」 |
| `bloxdCloudSignedDistanceAhead(texel, direction)` | 同上，但只统计前方的纹素——沿该方向的步进可以跳过接下来的 `abs(r) − 1` 步 | 用于在纹理上步进 |
| `bloxdSetCloudCover(cover)` | 逐天空像素: 该像素被「覆盖」的程度 (0 晴朗，1 全覆盖)；星星、太阳和月亮只透过留下的晴朗部分显示 | 仅 Sky 钩子；以最后一次调用为准 |

让这一切自洽的模式: **一个场，三处使用。**

1. **烘焙** 把场按阈值刻进纹理——它的带符号距离就是引擎替你预计算的部分。
2. **Sky 钩子** 绘制云，读取纹理 (为了平滑的边缘，还会连续地重新求值同一噪声——它是确定性的)。
3. **light 钩子** 用相同的 world→texel 映射读取同一张纹理，于是地形阴影正好落在云的正下方。

烘焙只发生一次 (包加载或其代码变更时)，因此一切运动——风、形变——都来自*读取的位置*，绝不来自重新烘焙。

> 太阳/月亮/星星的配方与 cover 机制在[天空、太阳与月亮配方](sky.md)中讲解；本页用 `bloxdSetCloudCover` 让原生天体藏到云后。

## C1. 基础的云

仍能读出「云」的最小构成: 一次周期噪声调用烘焙进纹理，绘制在相机上方的平面层上，不透明度足以把原生太阳藏到身后。

```wgsl
// --- 烘焙: 阈值化的周期噪声 ----------------------------------------------
// Gradient noise 2D periodic 每 period 精确平铺一次；把 p 缩放到
// 一个 period 横跨 512 纹素，纹理便无缝。
fn bloxdCloudTexture(texel: vec2i) -> f32 {
    let p = vec2f(texel) * (16.0 / 512.0);          // 纹理上 16 个噪声单元格
    let n = bloxdGradientNoise2dPeriodic(p, vec2f(16.0), vec2i(0, 0));
    return select(-1.0, 1.0, n.x > 0.60);
}

// --- 天空: 把图样绘制到平面层上 --------------------------------------------
const packCloudHeight = 192.0;   // 层的世界 Y
const packCloudScale = 8.0;      // 每纹素对应的方块数 (图样每 4096 方块重复一次)

fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    var out = bloxdDefaultSkyLight(sky);
    // 仅当层在相机上方且位于视线前方时。
    if (sky.direction.y > 0.02) {
        let cam = bloxdWorldPosition(bloxdEyePosition());
        let t = (packCloudHeight - cam.y) / sky.direction.y;
        let hit = cam.xz + sky.direction.xz * t;
        let texel = vec2i(hit / packCloudScale);
        if (bloxdCloudTexel(texel) > 0.0) {
            // 足够不透明，把原生太阳、月亮和星星藏到身后。
            bloxdSetCloudCover(0.95);
            out.colour = vec3f(0.97, 0.97, 0.99);
        }
    }
    return out;
}
```

两件事让它看起来正确，而它们正是每一层云都需要的同样两件事:

- **是平面，不是穹顶。** 让视线与高度 `packCloudHeight` 的平面层求交，透视是白送的: 云向地平线压缩，移动相机时云以正确的视差移动。
- **锚定到世界的映射。** `hit` 是世界方块坐标，因此云图样固定在世界上 (`bloxdWorldPosition(bloxdEyePosition())` 是相机的世界位置；Sky 钩子里可以使用帧函数——「禁用帧函数」是烘焙钩子的规则)。

## C2. 写实积云

升级版: 多尺度噪声带来有机的云团，连续重新求值场以获得平滑 (无方块感) 的边缘，烘焙纹理的带符号距离负责内部明暗，再取一个太阳侧采样让云缘朝向光源。要抄就抄这份配方。

```wgsl
const packCloudHeight = 192.0;   // 层的世界 Y
const packCloudScale = 6.0;      // 每纹素对应的方块数: 图样横跨 512 * 6 = 3072 方块
const packCloudThreshold = 0.60;

// 云场: 大于 packCloudThreshold 即为云。三个八度、无缝平铺的
// 周期噪声。p 乘 2 则特征尺寸减半；每个 period 都整除其八度在
// 纹理上的范围，因此三者都精确平铺。
fn pack_cloudField(p: vec2f) -> f32 {
    // p 把纹理映射到 [0, 16)；1 个 p 单位 = 16 纹素 = 96 方块。
    let region = bloxdGradientNoise2dPeriodic(p * 0.5, vec2f(8.0), vec2i(0, 0));     // 云区: ~45 纹素
    let puff = bloxdGradientNoise2dPeriodic(p, vec2f(16.0), vec2i(40, 40));          // 云团: ~22 纹素
    let detail = bloxdGradientNoise2dPeriodic(p * 2.0, vec2f(32.0), vec2i(120, 120)); // 细粒: ~11 纹素
    let patchMask = smoothstep(0.40, 0.62, region.x);
    return puff.x * mix(0.84, 1.10, patchMask) + 0.15 * (detail.x - 0.5);
}

// 世界 XZ -> 连续噪声坐标 (1 个 p 单位 = 512 * scale / 16 方块)。
fn pack_cloudCoords(worldXZ: vec2f) -> vec2f {
    return worldXZ / vec2f(packCloudScale * 16.0);
}

// --- 烘焙: 同一个场，按阈值刻进纹理 ----------------------------------------
fn bloxdCloudTexture(texel: vec2i) -> f32 {
    let p = vec2f(texel) / vec2f(f32(bloxdCloudTextureSize)) * vec2f(16.0);
    return select(-1.0, 1.0, pack_cloudField(p) > packCloudThreshold);
}

// --- 天空: 带太阳侧照明的柔和积云 ------------------------------------------
fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    var out = bloxdDefaultSkyLight(sky);
    let sunLen = length(bloxdSunDirection());
    let horizonFade = smoothstep(0.02, 0.14, sky.direction.y);
    if (horizonFade <= 0.0) { return out; }

    let cam = bloxdWorldPosition(bloxdEyePosition());
    let t = (packCloudHeight - cam.y) / sky.direction.y;
    let hit = cam.xz + sky.direction.xz * t;

    // 1. 由连续场得到平滑覆盖 (没有纹素台阶)。
    let v = pack_cloudField(pack_cloudCoords(hit));
    let coverage = smoothstep(packCloudThreshold, packCloudThreshold + 0.07, v);

    // 2. 由烘焙纹理的带符号距离得到内部明暗。
    let texel = vec2i(hit / packCloudScale);
    let d = bloxdCloudSignedDistance(texel);          // 内侧 -16..-1，外侧 +1..+16
    let depth = clamp(-d, 0.0, 16.0);                 // 边缘处 1，深处 16 以上

    // 3. 太阳侧照明: 朝太阳一侧的纹素是晴空吗?
    var sunFacing = 0.5;
    if (sunLen > 0.0) {
        let sunDir = bloxdSunDirection() / sunLen;
        let sunAz = normalize(vec2f(sunDir.x, sunDir.z) + vec2f(1e-5, 0.0));
        let dLit = bloxdCloudSignedDistance(texel + vec2i(sunAz * vec2f(6.0 / packCloudScale)));
        sunFacing = select(1.0, 0.0, dLit < 0.0);
    }

    // 4. 上色: 明亮的受光边缘、蓝灰色云底、太阳低垂时偏暖。
    let sunY = select(0.0, bloxdSunDirection().y / sunLen, sunLen > 0.0);
    let lowness = 1.0 - clamp(sunY * 3.0, 0.0, 1.0);
    let lit = mix(0.72, 1.02, sunFacing);
    let core = mix(1.0, 0.80, smoothstep(3.0, 14.0, depth));
    var cloudColour = vec3f(0.99, 0.99, 1.00) * (lit * core);
    cloudColour = mix(cloudColour, cloudColour * vec3f(1.05, 0.75, 0.55), lowness * 0.6);

    // 5. 合成，并让原生太阳、月亮和星星只从缝隙里露出。
    let alpha = coverage * horizonFade;
    out.colour = mix(out.colour, cloudColour, alpha);
    bloxdSetCloudCover(alpha);
    return out;
}
```

逐项说明它为什么有效:

- **无缝平铺。** 纹理必须每 512 纹素重复一次，否则每 `512 × scale` 方块就会出现一道接缝。规则有两条: 把纹理映射到 `p ∈ [0, 16)` 后，每个 `bloxdGradientNoise2dPeriodic` 的 period 必须整除其八度的范围 (8 整除 8，16 整除 16，32 整除 32——读 `p * 2` 的那个八度范围是 32)；而 `bloxdValueNoise2d` / `Lattice` 只在半纹素尺度 (1–2 纹素的特征) 下平铺，更粗的部分必须使用周期梯度噪声。
- **特征尺寸由 p 的尺度决定，而非 period。** 1 个 p 单位是 `512 × scale / 16` 方块；梯度噪声的特征约 0.7 个 p 单位。period 只决定纹理里装得下几次重复。想再细一个八度，就把 `p` (连同 period) 乘 2——不要只加大 period。
- **种子必须互不相关。** period 不超过 64 时，两个种子 (mod 256) 至少相隔较大 period 的两倍，噪声才互不相关；靠得太近可能得到移位的复制品。上面的 `(0,0)`、`(40,40)`、`(120,120)` 彼此安全。
- **阈值就是云量旋钮。** 梯度噪声以 0.5 为中心且大多落在 0.2–0.8，因此 0.55–0.66 的阈值能把云量从约 40% 一路扫到零星云团。`packCloudThreshold + 0.07` 是边缘羽化宽度。
- **cover 跟随 alpha。** 把绘制用的 alpha 传给 `bloxdSetCloudCover`，原生太阳在薄云后渐隐、在厚云后消失——整片天空里对真实感贡献最大的一行代码。

## C3. 薄卷云条纹

各向异性噪声——沿一条轴压缩、沿另一条轴拉伸——再加上更高的层和更低的 alpha。换掉场来绘制即可，其余与 C2 相同。

```wgsl
const packCirrusHeight = 320.0;
const packCirrusScale = 5.0;      // 每纹素对应的方块数: 图样横跨 2560 方块

// 条纹: p.x 压缩、p.y 拉伸。period (8, 64) 整除该尺度下纹理的
// 跨度，因此可以平铺。
fn pack_cirrusField(p: vec2f) -> f32 {
    let q = vec2f(p.x * 0.5, p.y * 4.0);
    let streak = bloxdGradientNoise2dPeriodic(q, vec2f(8.0, 64.0), vec2i(0, 0));
    let breakUp = bloxdGradientNoise2dPeriodic(q, vec2f(8.0, 64.0), vec2i(60, 60));
    return streak.x * 0.8 + breakUp.y * 0.2;
}

fn pack_cirrusCoords(worldXZ: vec2f) -> vec2f {
    return worldXZ / vec2f(packCirrusScale * 16.0);
}

fn bloxdCloudTexture(texel: vec2i) -> f32 {
    let p = vec2f(texel) / vec2f(f32(bloxdCloudTextureSize)) * vec2f(16.0);
    return select(-1.0, 1.0, pack_cirrusField(p) > 0.60);
}

fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    var out = bloxdDefaultSkyLight(sky);
    let horizonFade = smoothstep(0.02, 0.18, sky.direction.y);
    if (horizonFade <= 0.0) { return out; }

    let cam = bloxdWorldPosition(bloxdEyePosition());
    let t = (packCirrusHeight - cam.y) / sky.direction.y;
    let hit = cam.xz + sky.direction.xz * t;

    // 薄而柔化的覆盖: 永不完全不透明。
    let v = pack_cirrusField(pack_cirrusCoords(hit));
    let coverage = smoothstep(0.60, 0.78, v) * 0.55;

    // 细薄的边缘更亮 (带符号距离)，不打浓重的明暗。
    let texel = vec2i(hit / packCirrusScale);
    let d = bloxdCloudSignedDistance(texel);
    let thin = 1.0 - smoothstep(1.0, 8.0, -d);      // 边缘更亮

    let colour = mix(vec3f(0.96, 0.97, 1.00), vec3f(1.0), thin * 0.4);
    let alpha = coverage * horizonFade;
    out.colour = mix(out.colour, colour, alpha);
    // 卷云很薄: cover 也压低 (太阳仍然透得出来)。
    bloxdSetCloudCover(alpha * 0.5);
    return out;
}
```

## C4. 明暗: 太阳侧照明、银边、蓝灰云底

把 C2 的明暗再推进一步，做成一个可直接替换的完整 Sky 钩子 (场与烘焙与 C2 相同——只换钩子即可看出差别)。三种成分与 `bloxdCloudSignedDistance` 一一对应:

- **深度** (`-d`，边缘处为 1，深处 16 以上) —— 云底随厚度增加偏向蓝灰；
- **太阳侧采样** (沿太阳方位 `texel + step` 处的 `d`) —— 太阳一侧是晴空的边缘会被照亮；
- **银边** —— 受光边缘上深度接近于零: 那圈轮廓辉光。

```wgsl
const packCloudHeight = 192.0;
const packCloudScale = 6.0;

fn pack_cloudField(p: vec2f) -> f32 {
    let region = bloxdGradientNoise2dPeriodic(p * 0.5, vec2f(8.0), vec2i(0, 0));
    let puff = bloxdGradientNoise2dPeriodic(p, vec2f(16.0), vec2i(40, 40));
    let detail = bloxdGradientNoise2dPeriodic(p * 2.0, vec2f(32.0), vec2i(120, 120));
    let patchMask = smoothstep(0.40, 0.62, region.x);
    return puff.x * mix(0.84, 1.10, patchMask) + 0.15 * (detail.x - 0.5);
}

const packCloudThreshold = 0.60;

fn pack_cloudCoords(worldXZ: vec2f) -> vec2f {
    return worldXZ / vec2f(packCloudScale * 16.0);
}

fn bloxdCloudTexture(texel: vec2i) -> f32 {
    let p = vec2f(texel) / vec2f(f32(bloxdCloudTextureSize)) * vec2f(16.0);
    return select(-1.0, 1.0, pack_cloudField(p) > packCloudThreshold);
}

fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    var out = bloxdDefaultSkyLight(sky);
    let sunLen = length(bloxdSunDirection());
    let horizonFade = smoothstep(0.02, 0.14, sky.direction.y);
    if (horizonFade <= 0.0) { return out; }

    let cam = bloxdWorldPosition(bloxdEyePosition());
    let t = (packCloudHeight - cam.y) / sky.direction.y;
    let hit = cam.xz + sky.direction.xz * t;
    let texel = vec2i(hit / packCloudScale);

    let v = pack_cloudField(pack_cloudCoords(hit));
    let coverage = smoothstep(packCloudThreshold, packCloudThreshold + 0.07, v);

    // 明暗的输入。
    let d = bloxdCloudSignedDistance(texel);              // 内侧 -16..-1
    let depth = clamp(-d, 0.0, 16.0);                     // 边缘处 1
    var sunAz = vec2f(1.0, 0.0);
    var sunUp = 1.0;
    if (sunLen > 0.0) {
        let sunDir = bloxdSunDirection() / sunLen;
        sunAz = normalize(vec2f(sunDir.x, sunDir.z) + vec2f(1e-5, 0.0));
        sunUp = sunDir.y;
    }

    // 1. 太阳侧照明: 朝太阳一侧的纹素。
    let step = vec2i(sunAz * vec2f(6.0 / packCloudScale));
    let dLit = bloxdCloudSignedDistance(texel + step);
    let sunFacing = select(1.0, 0.0, dLit < 0.0);
    // 2. 银边: 受光边缘的内侧一圈。
    let silver = sunFacing * (1.0 - smoothstep(0.0, 4.0, depth));
    // 3. 蓝灰云底: 越深、太阳越高越暗 (显得更厚)。
    let base = mix(1.0, 0.72, smoothstep(2.0, 16.0, depth) * clamp(sunUp * 2.0, 0.0, 1.0));
    // 4. 距离霭: 云溶进地平线光带。
    let haze = horizonFade;

    var shade = mix(base, 1.04, sunFacing * 0.5);
    var cloudColour = vec3f(0.99, 0.99, 1.00) * shade;
    cloudColour += vec3f(1.00, 0.97, 0.88) * silver * 0.35;          // 暖色轮廓光
    cloudColour = mix(cloudColour, out.colour, (1.0 - haze) * 0.6);  // 向地平线溶入霭色

    let alpha = coverage * haze;
    out.colour = mix(out.colour, cloudColour, alpha);
    bloxdSetCloudCover(alpha);
    return out;
}
```

> `6.0 / packCloudScale` 的 step 意为「朝太阳方向看约 6 方块远」——默认尺度下正好一个纹素。step 更大时照亮的是更厚的云板；在 ±step 各取一次采样则得到更柔和的双色明暗。

## C5. 会动的云与它们的影子

纹理只烘焙一次，因此运动全在*读取的位置*上。两条规则让天空和地面保持同步:

- **共用同一个映射函数。** `pack_cloudTexelAt(worldXZ)` 负责施加风偏移；Sky 钩子和所有 light 钩子都通过它读取，于是影子永远落在投下它的那朵云正下方。
- **逆着风偏移。** 在 `worldXZ - wind × t` 处读取，图样就*顺着*风向移动。

```wgsl
const packCloudHeight = 192.0;
const packCloudScale = 6.0;
const packCloudThreshold = 0.60;

fn pack_cloudField(p: vec2f) -> f32 {
    let region = bloxdGradientNoise2dPeriodic(p * 0.5, vec2f(8.0), vec2i(0, 0));
    let puff = bloxdGradientNoise2dPeriodic(p, vec2f(16.0), vec2i(40, 40));
    let detail = bloxdGradientNoise2dPeriodic(p * 2.0, vec2f(32.0), vec2i(120, 120));
    let patchMask = smoothstep(0.40, 0.62, region.x);
    return puff.x * mix(0.84, 1.10, patchMask) + 0.15 * (detail.x - 0.5);
}

fn pack_cloudCoords(worldXZ: vec2f) -> vec2f {
    return worldXZ / vec2f(packCloudScale * 16.0);
}

// 风: 沿 +x 每秒 4 方块、沿 +z 每秒 1 方块。所有钩子共同
// 读取的唯一共享映射。
fn pack_cloudTexelAt(worldXZ: vec2f) -> vec2i {
    let wind = vec2f(4.0, 1.0) * bloxdSeconds();
    return vec2i((worldXZ - wind) / vec2f(packCloudScale));
}

fn bloxdCloudTexture(texel: vec2i) -> f32 {
    let p = vec2f(texel) / vec2f(f32(bloxdCloudTextureSize)) * vec2f(16.0);
    return select(-1.0, 1.0, pack_cloudField(p) > packCloudThreshold);
}

// --- 天空: 图样随风向漂移 --------------------------------------------------
fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    var out = bloxdDefaultSkyLight(sky);
    let horizonFade = smoothstep(0.02, 0.14, sky.direction.y);
    if (horizonFade <= 0.0) { return out; }

    let cam = bloxdWorldPosition(bloxdEyePosition());
    let t = (packCloudHeight - cam.y) / sky.direction.y;
    let hit = cam.xz + sky.direction.xz * t;

    // 连续场同样在漂移后的位置求值。
    let v = pack_cloudField(pack_cloudCoords(hit - vec2f(4.0, 1.0) * bloxdSeconds()));
    let coverage = smoothstep(packCloudThreshold, packCloudThreshold + 0.07, v);

    let texel = pack_cloudTexelAt(hit);
    let d = bloxdCloudSignedDistance(texel);
    let depth = clamp(-d, 0.0, 16.0);
    let core = mix(1.0, 0.84, smoothstep(3.0, 14.0, depth));

    let alpha = coverage * horizonFade;
    out.colour = mix(out.colour, vec3f(0.99, 0.99, 1.0) * core, alpha);
    bloxdSetCloudCover(alpha);
    return out;
}

// --- 地形: 与头顶的云一致的影子 --------------------------------------------
// 世界中一点的受光程度: 1 为向阳，云之下更低。
fn pack_sunlight(worldPos: vec3f) -> f32 {
    let sunLen = length(bloxdSunDirection());
    if (sunLen <= 0.0) { return 1.0; }
    let sunDir = bloxdSunDirection() / sunLen;
    if (sunDir.y <= 0.05) { return 1.0; }               // 太阳太低，无云影
    // 从该点指向太阳的光线与云层相交的位置。
    let t = (packCloudHeight - worldPos.y) / sunDir.y;
    if (t < 0.0) { return 1.0; }                        // 层在下方: 无影子
    let hit = worldPos.xz + sunDir.xz * t;
    let d = bloxdCloudSignedDistance(pack_cloudTexelAt(hit));
    // 柔和的影子边缘；保留天空散射下限，避免全黑。
    return mix(0.55, 1.0, smoothstep(-2.0, 2.0, d));
}

fn bloxdTerrainLight(surface: BloxdSurface, light: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(surface, light);
    if (bloxdLit()) {
        out.colour *= pack_sunlight(bloxdWorldPosition(light.position));
    }
    return out;
}
```

影子的数学就是一次平面求交: 从世界中的点出发*朝太阳走*，到达层的高度为止；该处的纹素决定向阳还是背阴。由于两个钩子共用 `pack_cloudTexelAt`，影子贴着地面滑动的速度与头顶的云完全一致——同样的风、同样的秒数。

## C6. 完整的天空

全部合体——多尺度的场、漂移、太阳侧明暗、银边、地形*和*模型上的地面影子，以及飞到层上方也依然成立的天空。先发布这个，再慢慢调。

```wgsl
const packCloudHeight = 192.0;
const packCloudScale = 6.0;
const packCloudThreshold = 0.60;

fn pack_cloudField(p: vec2f) -> f32 {
    let region = bloxdGradientNoise2dPeriodic(p * 0.5, vec2f(8.0), vec2i(0, 0));
    let puff = bloxdGradientNoise2dPeriodic(p, vec2f(16.0), vec2i(40, 40));
    let detail = bloxdGradientNoise2dPeriodic(p * 2.0, vec2f(32.0), vec2i(120, 120));
    let patchMask = smoothstep(0.40, 0.62, region.x);
    return puff.x * mix(0.84, 1.10, patchMask) + 0.15 * (detail.x - 0.5);
}

fn pack_cloudCoords(worldXZ: vec2f) -> vec2f {
    return worldXZ / vec2f(packCloudScale * 16.0);
}

// 风与所有钩子达成一致的唯一纹素映射。
fn pack_cloudTexelAt(worldXZ: vec2f) -> vec2i {
    let wind = vec2f(4.0, 1.0) * bloxdSeconds();
    return vec2i((worldXZ - wind) / vec2f(packCloudScale));
}

fn bloxdCloudTexture(texel: vec2i) -> f32 {
    let p = vec2f(texel) / vec2f(f32(bloxdCloudTextureSize)) * vec2f(16.0);
    return select(-1.0, 1.0, pack_cloudField(p) > packCloudThreshold);
}

// --- 天空 --------------------------------------------------------------------
fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    var out = bloxdDefaultSkyLight(sky);
    let sunLen = length(bloxdSunDirection());
    let cam = bloxdWorldPosition(bloxdEyePosition());

    // 层下、层上都成立: 淡入淡出取决于视线从相机所在位置
    // 朝层「爬升」的程度。
    let toLayer = packCloudHeight - cam.y;
    let rising = sky.direction.y * select(f32(1.0), f32(-1.0), toLayer < 0.0);
    let horizonFade = smoothstep(0.02, 0.14, rising);
    if (horizonFade <= 0.0) { return out; }

    let t = toLayer / sky.direction.y;
    let hit = cam.xz + sky.direction.xz * t;
    let texel = pack_cloudTexelAt(hit);

    // 覆盖: 连续场，在漂移后的位置求值。
    let v = pack_cloudField(pack_cloudCoords(hit - vec2f(4.0, 1.0) * bloxdSeconds()));
    let coverage = smoothstep(packCloudThreshold, packCloudThreshold + 0.07, v);

    // 明暗: 深度、太阳侧、银边。
    let d = bloxdCloudSignedDistance(texel);
    let depth = clamp(-d, 0.0, 16.0);
    var sunAz = vec2f(1.0, 0.0);
    var sunUp = 0.5;
    if (sunLen > 0.0) {
        let sunDir = bloxdSunDirection() / sunLen;
        sunAz = normalize(vec2f(sunDir.x, sunDir.z) + vec2f(1e-5, 0.0));
        sunUp = sunDir.y;
    }
    let dLit = bloxdCloudSignedDistance(texel + vec2i(sunAz * vec2f(6.0 / packCloudScale)));
    let sunFacing = select(1.0, 0.0, dLit < 0.0);
    let silver = sunFacing * (1.0 - smoothstep(0.0, 4.0, depth));

    let lowness = 1.0 - clamp(sunUp * 3.0, 0.0, 1.0);
    let lit = mix(0.74, 1.03, sunFacing * 0.5 + 0.5 * clamp(1.0 - depth / 6.0, 0.0, 1.0));
    let core = mix(1.0, 0.78, smoothstep(3.0, 14.0, depth));
    var cloudColour = vec3f(0.99, 0.99, 1.00) * (lit * core);
    cloudColour += vec3f(1.00, 0.97, 0.88) * silver * 0.30;
    cloudColour = mix(cloudColour, cloudColour * vec3f(1.05, 0.75, 0.55), lowness * 0.6);

    let alpha = coverage * horizonFade;
    out.colour = mix(out.colour, cloudColour, alpha);
    bloxdSetCloudCover(alpha);
    return out;
}

// --- 地面: 跟随同一批云的影子 ------------------------------------------------
fn pack_sunlight(worldPos: vec3f) -> f32 {
    let sunLen = length(bloxdSunDirection());
    if (sunLen <= 0.0) { return 1.0; }
    let sunDir = bloxdSunDirection() / sunLen;
    if (sunDir.y <= 0.05) { return 1.0; }
    let t = (packCloudHeight - worldPos.y) / sunDir.y;
    if (t < 0.0) { return 1.0; }
    let hit = worldPos.xz + sunDir.xz * t;
    let d = bloxdCloudSignedDistance(pack_cloudTexelAt(hit));
    return mix(0.58, 1.0, smoothstep(-2.0, 2.0, d));
}

fn bloxdTerrainLight(surface: BloxdSurface, light: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(surface, light);
    if (bloxdLit()) {
        out.colour *= pack_sunlight(bloxdWorldPosition(light.position));
    }
    return out;
}

fn bloxdModelLight(surface: BloxdSurface, light: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(surface, light);
    if (bloxdLit()) {
        out.colour *= pack_sunlight(bloxdWorldPosition(light.position));
    }
    return out;
}
```

## 调整表

| 旋钮 | 效果 | 看起来仍像云的范围 |
|---|---|---|
| `packCloudThreshold` | 云量 | 0.55 (破碎, ~40%) → 0.66 (零星云团) |
| `packCloudScale` | 图样的世界尺寸 | 每纹素 4–10 方块；重复周期为 `512 × scale` 方块 |
| `packCloudHeight` | 层的高度 | 150–250；随世界的建筑高度上限上调 |
| 八度的 period | 特征尺寸 | 云区 ≈ 云团的 3 倍最自然 |
| 风向量 | 速度与方向 | 每秒 2–8 方块；场与映射中保持同一向量 |
| cover 系数 | 原生天体损失多少光 | 云后 1.0；卷云 ×0.5 |

## 限制与细则

- **烘焙是冻结的。** `bloxdCloudTexture` 在包加载 (或其代码变更) 时逐纹素运行一次。任何运动或形变——风、生长、消散——都必须来自*读取位置*的偏移。烘焙完全不能读取 `bloxdSeconds()` 或任何帧函数。
- **纹理每 512 纹素重复一次。** 世界看到的是一块 `512 × scale` 方块的瓷砖。默认每纹素 6 方块时即 3,072 方块——比多数绘制距离都远；若调低 scale，请留意地平线。
- **值噪声不平铺 (1–2 纹素的特征除外)。** `bloxdValueNoise2d` 与 `Lattice` 每 256 单位重复；在 512 纹素的纹理上只有半纹素尺度能整除。更粗尺度上的接缝必须交给 `bloxdGradientNoise2dPeriodic`。
- **`bloxdCloudSignedDistance` 以纹素量化**，且封顶 ±16。边缘约 2 纹素内变柔；更宽的半影需要连续场，而不是这个距离。
- **cover 是逐像素的，不按天体区分。** 它把星星、太阳和月亮一起减暗——在云后这正是你想要的，但你无法在一个藏住太阳的云洞里保留星星。
- **层是一个平面。** 真实的云有高度和体积；单一平面无法与自身叠加。两层不同高度 (C5 的图样配两个不同的场用两次) 可以伪造主要效果——层与层之间的视差，以及飞行时头顶仍有一层云。
- **light 钩子读纹理；天空两者都读。** 若 light 钩子跳过风偏移 (或用了不同的值)，影子就会与云脱节——务必走同一个共享映射函数。
- **液体变体会把 light 钩子编译两次** (带与不带 `BLOXD_ALPHA` / `BLOXD_SCENE_DEPTH`)；`pack_sunlight` 两者都不涉及，因此无需守卫即可在所有变体中编译。

## 性能说明

- 烘焙在运行时是免费的: 262,144 个纹素，一次，且不在帧路径上。这里可以大方投入——每纹素三次噪声调用，之后不会再付任何代价。
- 天空路径是热点: C2/C6 每个天空像素要 3 次梯度噪声求值 (每次约 1 次纹理读取 + ALU) 外加 2 次带符号距离读取。1080p 的天空没有问题；需要更省时，可以放弃连续场，改由纹理 + 带符号距离导出覆盖 (接受纹素量化的边缘)。
- light 钩子在每个受光片段上运行: `pack_sunlight` 是 1–2 次纹理读取加少量 ALU。`bloxdLit()` 守卫会在光照关闭处跳过它。
- `bloxdCloudSignedDistanceAhead` 就是为了让步进更便宜: 在某个纹素处它返回 `r`，沿该方向的步进即可跳过接下来的 `abs(r) − 1` 步——引擎建议的用法包括朝太阳方向的云影步进，以及求上风处最近的晴缝有多远。

## 相关

- [天空、太阳与月亮配方](sky.md) — 先藏后画、形状、星星、cover 机制
- [太阳与月亮](../internals/sun-and-moon.md) — 引擎自己画了什么
- [云纹理钩子](../api/hooks.md) · [云读取与 `bloxdSetCloudCover`](../api/functions.md) · [噪声函数](../api/functions.md)
- [写实化的两大流派](../guides/realism.md) · [性能](../guides/performance.md)
