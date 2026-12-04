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
// --- the bake: thresholded periodic noise ------------------------------
// Gradient noise 2D periodic tiles exactly every period; with p scaled so
// one period spans 512 texels, the texture is seamless.
fn bloxdCloudTexture(texel: vec2i) -> f32 {
    let p = vec2f(texel) * (16.0 / 512.0);          // 16 noise cells across the texture
    let n = bloxdGradientNoise2dPeriodic(p, vec2f(16.0), vec2i(0, 0));
    return select(-1.0, 1.0, n.x > 0.60);
}

// --- the sky: paint the pattern on a flat layer ------------------------
const packCloudHeight = 192.0;   // world Y of the layer
const packCloudScale = 8.0;      // blocks per texel (pattern repeats every 4096 blocks)

fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    var out = bloxdDefaultSkyLight(sky);
    // Only where the layer is above the camera and in front of us.
    if (sky.direction.y > 0.02) {
        let cam = bloxdWorldPosition(bloxdEyePosition());
        let t = (packCloudHeight - cam.y) / sky.direction.y;
        let hit = cam.xz + sky.direction.xz * t;
        let texel = vec2i(hit / packCloudScale);
        if (bloxdCloudTexel(texel) > 0.0) {
            // Opaque enough to hide the native sun, moon and stars behind it.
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
const packCloudHeight = 192.0;   // world Y of the layer
const packCloudScale = 6.0;      // blocks per texel: the pattern spans 512 * 6 = 3072 blocks
const packCloudThreshold = 0.60;

// The cloud field: > packCloudThreshold is cloud. Three octaves of tiling
// periodic noise. Scaling p by 2 halves the feature size; every period
// divides its octave's range across the texture, so all three tile exactly.
fn pack_cloudField(p: vec2f) -> f32 {
    // p maps the texture to [0, 16); one p unit = 16 texels = 96 blocks.
    let region = bloxdGradientNoise2dPeriodic(p * 0.5, vec2f(8.0), vec2i(0, 0));     // patches: ~45 texels
    let puff = bloxdGradientNoise2dPeriodic(p, vec2f(16.0), vec2i(40, 40));          // puffs: ~22 texels
    let detail = bloxdGradientNoise2dPeriodic(p * 2.0, vec2f(32.0), vec2i(120, 120)); // grain: ~11 texels
    let patchMask = smoothstep(0.40, 0.62, region.x);
    return puff.x * mix(0.84, 1.10, patchMask) + 0.15 * (detail.x - 0.5);
}

// World XZ -> continuous noise coordinates (one p unit = 512 * scale / 16 blocks).
fn pack_cloudCoords(worldXZ: vec2f) -> vec2f {
    return worldXZ / vec2f(packCloudScale * 16.0);
}

// --- the bake: the same field, thresholded into the texture ------------
fn bloxdCloudTexture(texel: vec2i) -> f32 {
    let p = vec2f(texel) / vec2f(f32(bloxdCloudTextureSize)) * vec2f(16.0);
    return select(-1.0, 1.0, pack_cloudField(p) > packCloudThreshold);
}

// --- the sky: soft cumulus with sun-side lighting ----------------------
fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    var out = bloxdDefaultSkyLight(sky);
    let sunLen = length(bloxdSunDirection());
    let horizonFade = smoothstep(0.02, 0.14, sky.direction.y);
    if (horizonFade <= 0.0) { return out; }

    let cam = bloxdWorldPosition(bloxdEyePosition());
    let t = (packCloudHeight - cam.y) / sky.direction.y;
    let hit = cam.xz + sky.direction.xz * t;

    // 1. Smooth coverage from the continuous field (no texel stair-steps).
    let v = pack_cloudField(pack_cloudCoords(hit));
    let coverage = smoothstep(packCloudThreshold, packCloudThreshold + 0.07, v);

    // 2. Interior shading from the baked texture's signed distance.
    let texel = vec2i(hit / packCloudScale);
    let d = bloxdCloudSignedDistance(texel);          // -16..-1 inside, +1..+16 outside
    let depth = clamp(-d, 0.0, 16.0);                 // 1 at the edge, 16+ deep inside

    // 3. Sun-side lighting: is the texel toward the sun clear?
    var sunFacing = 0.5;
    if (sunLen > 0.0) {
        let sunDir = bloxdSunDirection() / sunLen;
        let sunAz = normalize(vec2f(sunDir.x, sunDir.z) + vec2f(1e-5, 0.0));
        let dLit = bloxdCloudSignedDistance(texel + vec2i(sunAz * vec2f(6.0 / packCloudScale)));
        sunFacing = select(1.0, 0.0, dLit < 0.0);
    }

    // 4. Colour: bright sunlit edges, blue-grey bases, warm when the sun is low.
    let sunY = select(0.0, bloxdSunDirection().y / sunLen, sunLen > 0.0);
    let lowness = 1.0 - clamp(sunY * 3.0, 0.0, 1.0);
    let lit = mix(0.72, 1.02, sunFacing);
    let core = mix(1.0, 0.80, smoothstep(3.0, 14.0, depth));
    var cloudColour = vec3f(0.99, 0.99, 1.00) * (lit * core);
    cloudColour = mix(cloudColour, cloudColour * vec3f(1.05, 0.75, 0.55), lowness * 0.6);

    // 5. Compose, and let the native sun, moon and stars show only through gaps.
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
const packCirrusScale = 5.0;      // blocks per texel: the pattern spans 2560 blocks

// Streaks: p.x squeezed, p.y stretched. The period (8, 64) divides the
// texture's span at those scales, so it tiles.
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

    // Thin, feathered coverage: never fully opaque.
    let v = pack_cirrusField(pack_cirrusCoords(hit));
    let coverage = smoothstep(0.60, 0.78, v) * 0.55;

    // Faint brightness at the thin fringes (signed distance), no heavy shading.
    let texel = vec2i(hit / packCirrusScale);
    let d = bloxdCloudSignedDistance(texel);
    let thin = 1.0 - smoothstep(1.0, 8.0, -d);      // brighter at the fringes

    let colour = mix(vec3f(0.96, 0.97, 1.00), vec3f(1.0), thin * 0.4);
    let alpha = coverage * horizonFade;
    out.colour = mix(out.colour, colour, alpha);
    // Cirrus is thin: keep only a little cover (the sun still glows through).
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

    // Shading inputs.
    let d = bloxdCloudSignedDistance(texel);              // -16..-1 inside
    let depth = clamp(-d, 0.0, 16.0);                     // 1 at the edge
    var sunAz = vec2f(1.0, 0.0);
    var sunUp = 1.0;
    if (sunLen > 0.0) {
        let sunDir = bloxdSunDirection() / sunLen;
        sunAz = normalize(vec2f(sunDir.x, sunDir.z) + vec2f(1e-5, 0.0));
        sunUp = sunDir.y;
    }

    // 1. Sun-side lighting: the texel toward the sun.
    let step = vec2i(sunAz * vec2f(6.0 / packCloudScale));
    let dLit = bloxdCloudSignedDistance(texel + step);
    let sunFacing = select(1.0, 0.0, dLit < 0.0);
    // 2. Silver lining: just inside the sun-facing edge.
    let silver = sunFacing * (1.0 - smoothstep(0.0, 4.0, depth));
    // 3. Blue-grey bases: darker the deeper and the higher the sun (thicker look).
    let base = mix(1.0, 0.72, smoothstep(2.0, 16.0, depth) * clamp(sunUp * 2.0, 0.0, 1.0));
    // 4. Distance haze: clouds melt into the horizon band.
    let haze = horizonFade;

    var shade = mix(base, 1.04, sunFacing * 0.5);
    var cloudColour = vec3f(0.99, 0.99, 1.00) * shade;
    cloudColour += vec3f(1.00, 0.97, 0.88) * silver * 0.35;          // warm rim light
    cloudColour = mix(cloudColour, out.colour, (1.0 - haze) * 0.6);  // haze toward the horizon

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

// Wind: 4 blocks/s along +x, 1 block/s along +z. The one shared mapping
// every hook reads through.
fn pack_cloudTexelAt(worldXZ: vec2f) -> vec2i {
    let wind = vec2f(4.0, 1.0) * bloxdSeconds();
    return vec2i((worldXZ - wind) / vec2f(packCloudScale));
}

fn bloxdCloudTexture(texel: vec2i) -> f32 {
    let p = vec2f(texel) / vec2f(f32(bloxdCloudTextureSize)) * vec2f(16.0);
    return select(-1.0, 1.0, pack_cloudField(p) > packCloudThreshold);
}

// --- the sky: the pattern now drifts with the wind ---------------------
fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    var out = bloxdDefaultSkyLight(sky);
    let horizonFade = smoothstep(0.02, 0.14, sky.direction.y);
    if (horizonFade <= 0.0) { return out; }

    let cam = bloxdWorldPosition(bloxdEyePosition());
    let t = (packCloudHeight - cam.y) / sky.direction.y;
    let hit = cam.xz + sky.direction.xz * t;

    // The continuous field also evaluates at the drifted position.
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

// --- the terrain: shadows that match the clouds above ------------------
// How lit a world point is: 1 in sunlight, less under cloud.
fn pack_sunlight(worldPos: vec3f) -> f32 {
    let sunLen = length(bloxdSunDirection());
    if (sunLen <= 0.0) { return 1.0; }
    let sunDir = bloxdSunDirection() / sunLen;
    if (sunDir.y <= 0.05) { return 1.0; }               // sun too low for cloud shadows
    // Where the sun's ray through this point crosses the cloud layer.
    let t = (packCloudHeight - worldPos.y) / sunDir.y;
    if (t < 0.0) { return 1.0; }                        // layer below: no shadow
    let hit = worldPos.xz + sunDir.xz * t;
    let d = bloxdCloudSignedDistance(pack_cloudTexelAt(hit));
    // Soft shadow edge; keep a sky-scatter floor so it never goes black.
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

// Wind and the one shared texel mapping every hook agrees on.
fn pack_cloudTexelAt(worldXZ: vec2f) -> vec2i {
    let wind = vec2f(4.0, 1.0) * bloxdSeconds();
    return vec2i((worldXZ - wind) / vec2f(packCloudScale));
}

fn bloxdCloudTexture(texel: vec2i) -> f32 {
    let p = vec2f(texel) / vec2f(f32(bloxdCloudTextureSize)) * vec2f(16.0);
    return select(-1.0, 1.0, pack_cloudField(p) > packCloudThreshold);
}

// --- the sky --------------------------------------------------------------
fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    var out = bloxdDefaultSkyLight(sky);
    let sunLen = length(bloxdSunDirection());
    let cam = bloxdWorldPosition(bloxdEyePosition());

    // Works both below and above the layer: the fade uses the ray's rise
    // toward the layer from wherever the camera is.
    let toLayer = packCloudHeight - cam.y;
    let rising = sky.direction.y * select(f32(1.0), f32(-1.0), toLayer < 0.0);
    let horizonFade = smoothstep(0.02, 0.14, rising);
    if (horizonFade <= 0.0) { return out; }

    let t = toLayer / sky.direction.y;
    let hit = cam.xz + sky.direction.xz * t;
    let texel = pack_cloudTexelAt(hit);

    // Coverage: the continuous field, at the drifted position.
    let v = pack_cloudField(pack_cloudCoords(hit - vec2f(4.0, 1.0) * bloxdSeconds()));
    let coverage = smoothstep(packCloudThreshold, packCloudThreshold + 0.07, v);

    // Shading: depth, sun side, silver lining.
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

// --- the ground: shadows that follow the same clouds -----------------------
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

## C7. 方块堆成的云 (在纹理上步进)

C1–C6 用连续场把云画在平面上。另一派出自「Ultra」参考包: 把云纹理**当作几何本身**——肉眼可见由方形纹素组成的云，有清晰的**底面与侧面**，一层视线*穿过*的**厚层**而不是*擦到*的平面，还有一个**穹顶式**映射，免得云在地平线处被拉成无限薄的条带。引擎自己的云就是这个样子；包也能做成一样。

三个技术让它成立:

1. **按云量校准的烘焙。** 在噪声原始值上取阈值，并不能告诉你天空还剩多少。参考包把它的双八度场做仿射重映射——`saturate(0.90913·(coarse + 0.5·fine) − 0.18585)`——于是在 `CLOUD_THRESHOLD` 处取阈值后，天空恰好被盖住约三分之一: 这是构造出来的，不是目测出来的。(单纯形特征很小，因此场以比纹素网格大 2.68 倍的尺度求值——阈值看到的是以纹素计的特征尺寸，不是方块。)
2. **跨纹素的光线步进，由 `bloxdCloudSignedDistanceAhead` 加速。** 视线在 `bottom` 进入层、在 `top` 离开层 (一层*厚度*，而不是一个平面)。逐纹素走过这段线是 2D DDA: 跨 x 或跨 z 踏进下一个纹素，看哪条边先到。前向带符号距离就是加速器——它返回 `r` 的地方，接下来的 `r − 1` 个纹素与当前这个同类，步进便可以跳过它们。
3. **底面与侧面的天空份额不同。** 步进*从其内部开始*的纹素是云底 (它下方看得到天): `SKY_IN_CLOUDS`。跨边缘进入的纹素露出的是侧面 (旁边看得到天): `SKY_IN_SIDES`。两者返回的天空份额把层的底面画得更亮、把四壁画得更暗——方块堆出来的样子。

```wgsl
// --- the bake: two octaves, affine-remapped so the threshold calibrates ----
const packCloudSize = vec2f(9.0, 13.0);   // texels across a cloud, x and z
const packCloudThreshold = 0.57;          // ~34% coverage, by construction

fn bloxdCloudTexture(texel: vec2i) -> f32 {
    let size = 2.6833 * packCloudSize;
    let p = (vec2f(texel) + 0.5) / size;
    let period = f32(bloxdCloudTextureSize) / size;
    let coarse = bloxdGradientNoise2dPeriodic(p, period, vec2i(187, 209)).x;
    let fine = bloxdGradientNoise2dPeriodic(
        2.5 * p, 2.5 * period, vec2i(27, 231)).y;
    let density = saturate(0.90913 * (coarse + 0.5 * fine) - 0.18585);
    return density - packCloudThreshold;
}

// --- the march: how much sky a view crossing the layer keeps ---------------
// SKY_IN_CLOUDS = sky share at a cloud's bottom, SKY_IN_SIDES at its side,
// 1.0 for open sky. `bottom`/`top` are the entry/exit points, in texels.
const packSkyInClouds = 0.5;
const packSkyInSides = 0.25;

// blockShare's walk, reading every texel's density — the fallback when the
// engine couldn't work out the distance ahead (it returns 0).
fn pack_walkShare(bottom: vec2f, top: vec2f) -> f32 {
    let delta = top - bottom;
    let forward = delta > vec2f(0.0);
    let texelStep = select(vec2f(-1.0), vec2f(1.0), forward);
    let perTexel = 1.0 / max(abs(delta), vec2f(1e-6));
    var next = select(fract(bottom), 1.0 - fract(bottom), forward) * perTexel;
    var texel = floor(bottom);
    let crossings = abs(floor(top) - texel);
    let last = i32(crossings.x + crossings.y);
    var share = packSkyInClouds;
    for (var i = 0; i <= last; i++) {
        if (bloxdCloudTexel(vec2i(texel)) > 0.0) {
            return share;
        }
        if (next.x < next.y) {
            texel.x += texelStep.x;
            next.x += perTexel.x;
        } else {
            texel.y += texelStep.y;
            next.y += perTexel.y;
        }
        share = packSkyInSides;
    }
    return 1.0;
}

fn pack_blockShare(bottom: vec2f, top: vec2f) -> f32 {
    let span = abs(floor(top) - floor(bottom));
    let delta = top - bottom;
    var texel = floor(bottom);
    let ahead = bloxdCloudSignedDistanceAhead(vec2i(texel), delta);
    if (ahead > max(span.x, span.y) + 1.0) {
        return 1.0;   // clear longer than the crossing: open sky
    }
    if (ahead == 0.0) {
        return pack_walkShare(bottom, top);
    }
    if (ahead < 0.0) {
        return packSkyInClouds;   // the march starts inside cloud
    }
    let forward = delta > vec2f(0.0);
    let texelStep = select(vec2f(-1.0), vec2f(1.0), forward);
    let perTexel = 1.0 / max(abs(delta), vec2f(1e-6));
    var next = select(fract(bottom), 1.0 - fract(bottom), forward) * perTexel;
    let last = i32(span.x + span.y);
    var readAt = i32(ahead);
    for (var i = 1; i <= last; i++) {
        // Step into the next texel across x or z, so we'd see its side.
        if (next.x < next.y) {
            texel.x += texelStep.x;
            next.x += perTexel.x;
        } else {
            texel.y += texelStep.y;
            next.y += perTexel.y;
        }
        if (i >= readAt) {
            let r = bloxdCloudSignedDistanceAhead(vec2i(texel), delta);
            if (r < 0.0) {
                return packSkyInSides;
            }
            readAt = i + i32(r);   // skip the next r - 1 texels
        }
    }
    return 1.0;
}

// --- the sky: a thick, drifting, domed layer -------------------------------
const packCloudHeight = 300.0;   // blocks above the camera
const packCloudDepth = 16.0;     // blocks from bottom to top
const packCloudTexel = 16.0;     // blocks across a cloud texel
const packDome = 0.125;          // curves into a dome. 0 = flat
const packCloudDrift = vec2f(0.0, 2.5);  // blocks a second, x and z
const packHorizonFade = 0.2;     // fade out near the horizon
const packDayCloud = vec3f(1.0, 1.0, 1.0);
const packNightCloud = vec3f(0.4, 0.3, 0.4);

fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    var out = bloxdDefaultSkyLight(sky);
    if (sky.direction.y <= 0.0) {
        return out;
    }
    // World coordinates, so the clouds stay put as the camera moves, and
    // drift. The dome term curves the flat mapping: slope/(up + DOME).
    let eye = bloxdWorldPosition(bloxdEyePosition()).xz;
    let drifted = eye - packCloudDrift * bloxdSeconds();
    let slope = sky.direction.xz / (sky.direction.y + packDome);
    let bottom = (drifted + slope * packCloudHeight) / packCloudTexel;
    let top = (drifted + slope * (packCloudHeight + packCloudDepth))
        / packCloudTexel;
    let share = pack_blockShare(bottom, top);

    // Far clouds are small on screen and would flicker: fade them out.
    let fade = smoothstep(0.0, packHorizonFade, sky.direction.y);
    let day = smoothstep(-0.1, 0.1, bloxdSunDirection().y);
    let cloud = mix(packNightCloud, packDayCloud, day);
    out.colour = mix(out.colour, cloud, (1.0 - share) * fade);
    bloxdSetCloudCover(select(0.0, fade, share < 1.0));
    return out;
}
```

**DDA 的原理。** `perTexel = 1/|delta|` 是每轴跨过一个纹素所需的*时间*；`next` 是线段跨过下一条纹素边的时刻。先到的那条边决定你踏进哪个纹素——而踏入的方向决定你会不会看到它的侧面。开头的 `ahead` 检查对*起点*做同样的事: 前向距离比整段穿越还长，意味着线段从未离开这段晴空。

**穹顶。** 平面映射用 `direction.y` 除 `direction.xz`，结果在地平线附近爆炸——平面那无限远的距离被压进几个像素，云于是拉成细条并闪烁。改用 `direction.y + packDome` 做除数，就封住了映射会用到的最大坡度: 远处的天空像贴在穹顶上一样映射，云保持视尺寸，剩下的交给 `packHorizonFade` 淡出。

**调整。** `packCloudDepth` 8–32: 薄层读作雾带，厚层读作积云层。`packSkyInClouds/Sides` 0.4–0.7 / 0.15–0.3: 底面与四壁的对比——强对比正是「方块堆成」的样子；两者都取 1.0 则熔回一个平面。`packCloudTexel` 设定方块尺寸 (8–24 方块)。

**失败与修正。** 云在地平线处拉成一圈圈: `packDome` 太小，或 `packHorizonFade` 淡得太晚。步进在云内部返回天空: 边在 z 上你却在 x 上跨了步——`next.x < next.y` 的比较每轮必须用*更新过的* `next`。风跨过一个纹素时云砰地跳一下: 漂移要放进*映射*里 (`drifted`)，绝不放进烘焙。

**性能。** 步进只跑在朝上的天空像素上，跳步让每个像素通常只需 2–4 次距离读取 (回退的逐纹素行走是最坏情况，跨过的每个纹素读一次——压住 `packCloudDepth/packCloudTexel`，别让 `last` 变大)。烘焙照旧只有一次。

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
