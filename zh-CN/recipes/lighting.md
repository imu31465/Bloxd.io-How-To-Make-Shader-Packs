# 照明

> 目标API: 5 · 状态: Verified (已移植到当前API — 建议实机复核)

## 对比 S 曲线

```wgsl
fn pack_scurve(c: vec3f, strength: f32) -> vec3f {
    let c01 = clamp(c, vec3f(0.0), vec3f(1.0));
    return mix(c01, c01 * c01 * (vec3f(3.0) - 2.0 * c01), strength);
}
```

## 距离霾 (自制雾)

```wgsl
fn bloxdTerrainLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(s, l);
    let dist = distance(bloxdEyePosition(), l.position);
    // add 0..0.35 of custom fog from 64 to 192 blocks
    let haze = clamp((dist - 64.0) / 128.0, 0.0, 1.0) * 0.35;
    out.colour = mix(out.colour, l.fogColour, haze);
    return out;
}
```

## 夜间蓝光与灯光保护

```wgsl
fn bloxdTerrainLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(s, l);
    if (bloxdLit()) {
        let sky = clamp(l.skyLight, 0.0, 1.0);
        out.colour = mix(out.colour, out.colour * vec3f(0.55, 0.68, 1.0), sky * 0.55);
        let blockAmt = max(l.blockLight.r, max(l.blockLight.g, l.blockLight.b));
        out.colour += vec3f(1.0, 0.72, 0.38) * blockAmt * 0.30;
}
    return out;
}
```

## 加深洞穴阴影

```wgsl
fn bloxdTerrainLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(s, l);
    if (bloxdLit()) {
        let sky = clamp(l.skyLight, 0.0, 1.0);
        let underground = 1.0 - sky;
        out.colour *= mix(1.0, 0.35, underground * underground);
}
    return out;
}
```

> `skyLight` 为提升后之值 (第 10 章)，浅遮蔽 (树下：原始 0.87 → 提升后 0.97) 用此法几乎压不暗。对洞穴 (原始 0) 有效。「树荫」要明显请用 R9.12 的提升逆变换 + 阈值法。

## 夜间蓝色环境光

> 本 API 中无太阳的天空 `bloxdSunDirection()` 为零。这不是方向性月光，只是天空暗时极弱的蓝色环境光。月亮方向本身经 `-bloxdSunDirection()` 可得 (仅昼夜循环世界——见[引擎内部机制：太阳与月亮](../internals/sun-and-moon.md))。

```wgsl
fn bloxdTerrainLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(s, l);
    if (bloxdLit()) {
        let sunPresent = smoothstep(0.0, 0.5, length(bloxdSunDirection()));
        let night = 1.0 - sunPresent;
        let sky = clamp(l.skyLight, 0.0, 1.0);
        let upward = clamp(l.normal.y, 0.0, 1.0);
        out.colour += vec3f(0.025, 0.04, 0.075) * night * sky * upward;
}
    return out;
}
```

## 黄昏暖色调

```wgsl
fn bloxdTerrainLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(s, l);
    let sunLen = length(bloxdSunDirection());
    if (sunLen > 0.5) {
        let sunDir = bloxdSunDirection() / sunLen;
        let lowness = clamp(1.0 - sunDir.y, 0.0, 1.0);   // 1 at horizon / 0 overhead
        let sunset = lowness * lowness;
        out.colour = mix(out.colour, out.colour * vec3f(1.12, 0.88, 0.72), sunset * 0.55);
    }
    return out;
}
```

## 替换引擎输出

```wgsl
fn bloxdTerrainLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight {
    if (bloxdLit()) {
        // NOTE: direct BloxdLight(...) construction is prohibited; rewrite colour from default
        var out = bloxdDefaultLight(s, l);
        let sky = clamp(l.skyLight, 0.0, 1.0);
        let block = max(l.blockLight.r, max(l.blockLight.g, l.blockLight.b));
        let level = clamp(sky * 0.7 + block, 0.0, 1.0);
        // discard engineColour (the engine lighting result) and use "base color × self-computed brightness"
        var col = clamp(s.colour, vec3f(0.0), vec3f(1.0)) * level;
        col = mix(l.fogColour, col, (1.0 - l.fogAlpha));   // discarded engineColour, so fog redo is required
        out.colour = col + s.emission * (1.0 - l.fogAlpha);   // add emission yourself too (required)
        return out;
} else {
        return bloxdDefaultLight(s, l);
}
}
```

## 一体化光照架构

上面的配方都是单一效果。写实化包的 light 钩子是一条**管线**——游戏光进、一个分级后的颜色出——而各阶段的顺序正藏着大部分的质量。本节逐段记录参考包的管线；每一段都是小而可替换的零件，数字则是那个包的校准值 (请重调，别继承)。

管线，按代码运行的顺序:

1. **`lighting()`**——重新配比游戏的光: 昼夜、阴影、方块光、洞穴/月亮 tint → 一个 `world` 光色
2. **`faceShade()`**——重建游戏的逐面着色 (填充、对比度、户外 tint)
3. **`litColour()`**——反照率 × 面着色 × 世界光，混入覆盖层与附魔
4. **`grade()`**——中间调提升、饱和度/自然饱和度、高亮饱和、暗部色调、软削波
5. **`spillAndFog()`**——白昼的方块光溢色，然后是游戏的雾，放在最后

### L1. 没有太阳的昼夜

`bloxdSunDirection()` 在天空没有太阳的世界里为零——按太阳高度判断，那些世界会永远停在「午夜」。天空的*颜色*更清楚: `luma(skyLightColour)` 白天亮、夜里暗，任何世界都成立:

```wgsl
fn pack_luma709(c: vec3f) -> f32 { return dot(c, vec3f(0.2126, 0.7152, 0.0722)); }

// 1 by day or with lighting off, 0 at night — from the sky's colour.
fn pack_daylight(light: BloxdLightIn) -> f32 {
    return smoothstep(0.35, 0.85, pack_luma709(light.skyLightColour));
}

fn bloxdTerrainLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(s, l);
    if (bloxdLit()) {
        out.colour *= mix(vec3f(0.72, 0.78, 1.0), vec3f(1.0), pack_daylight(l));
    }
    return out;
}
```

要的是*太阳*高度的效果 (黄金时刻的着色)，请检测方向——但把两个概念分开: 没有太阳的世界照样有昼夜 ([太阳与月亮](../internals/sun-and-moon.md))。 哪些效果取哪个信号、镜像世界的效果为何刻意无视这一个 —— 完整的判断规则在[水配方 W6](water.md)。

### L2. 保住游戏面着色的真实阴影

`bloxdShadow()` 是 0–1 的太阳/月亮可达度，但它**还会随着面转离光源而衰减**——直接拿它乘你的颜色，就把本来就暗的面又压暗了一遍。参考包把「转面」那一份除回去，只留下几何阴影，并按朝向信号的可信度做混合:

```wgsl
// How much of the sun or moon reaches the fragment past what's in its way,
// with bloxdShadow's face-turn fade divided back out.
fn pack_sunReaching(light: BloxdLightIn) -> f32 {
    let toLight = -bloxdShadowDirection();
    let towards = dot(normalize(light.normal), toLight);
    let risen = smoothstep(0.0, 0.1, toLight.y);
    let facing = risen * smoothstep(0.0, 0.5, towards);
    let unshadowed = saturate(bloxdShadow() / max(facing, 1e-3));
    return mix(1.0, unshadowed, smoothstep(0.0, 0.25, facing));
}

const packShadowStrength = 0.5;   // 0 none, 1 full
const packShadeColour = vec3f(0.56, 0.62, 0.78) / (vec3f(1.0, 0.88, 0.68) * 1.25);

fn bloxdTerrainLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(s, l);
    if (bloxdLit()) {
        let shade = (1.0 - pack_sunReaching(l)) * packShadowStrength;
        out.colour *= mix(vec3f(1.0), packShadeColour, shade);
    }
    return out;
}
```

`mix(1.0, unshadowed, smoothstep(0.0, 0.25, facing))` 是诚实条款: 在面几乎不正对光 (或光源贴着地平线) 的地方，除法结果就是噪声，于是这个片段按受光处理。`packShadeColour` 刻意偏蓝，并预先除以太阳 tint，让阴影的*颜色*在太阳变暖时保持不变。

**没有 `bloxdShadow()` 时** (旧构建，或所有变体共用一条代码路径): 天空体素回退——把提升过的 `skyLight` 解码回它的 0–15 等级，在头顶有任何遮挡处加阴影:

```wgsl
// The sky light level, 0-15, from the lifted value the hooks receive:
// the game's lift is y = 1 - (1 - x/(3 - 2x))^3; this runs it backwards.
fn pack_skyLevel(skyLight: f32) -> f32 {
    let curved = max(1.0 - clamp(skyLight, 0.0, 1.0), 0.0);
    let base = 1.0 - pow(curved, 1.0 / 3.0);
    return 45.0 * base / max(1.0 + 2.0 * base, 0.0001);
}

const packFakeShadowStrength = 0.4;

// Shade under anything overhead: full from sky light level 14 down, none at 15.
fn pack_shadeUnderCover(light: BloxdLightIn) -> f32 {
    let sky = light.skyLight;
    if (sky >= 1.0) {
        return 0.0;
    }
    var covered = 1.0;
    if (sky > 0.99) {   // sky light 0.99 is level 13.7
        covered = 1.0 - smoothstep(14.0, 15.0, pack_skyLevel(sky));
    }
    return covered * smoothstep(0.0, 0.35, sky) * packFakeShadowStrength;
}
```

提升曲线与阈值切分变体的完整论述: [R9.12](realism.md) 与[阴影](../guides/shadows.md)。

### L3. 暖火把、冷信标，传得更远

`blockLight` 以 RGB 到达 (引擎的彩色光——火把偏暖、信标偏青)。在 R9.1 的 tint 之外，参考包的处理是: 检测**暖光** (红高于蓝) 与**冷光** (蓝高于两者)，按 `warmth` 系数把暖光染向火把色，把冷光*增白并增亮*免得青色信标显得无力，再拉伸每种光的**传播距离**——`1 − (1 − strength)^reach` 把中程衰减重新提亮，又不会在光源处越过 1:

```wgsl
fn pack_peak(c: vec3f) -> f32 { return max(c.r, max(c.g, c.b)); }

const packBlockLightReach = 1.2;             // above 1, light carries further
const packTorchTint = vec3f(1.23, 1.03, 0.76);
const packCoolWhiten = 0.4;                  // blue light turns this far white
const packCoolGain = 1.1;                    // and this much brighter
const packHeldWarmth = 0.6;                  // share of the tint held light takes

fn pack_tintedBlockLight(raw: vec3f, warmth: f32) -> vec3f {
    let strength = min(pack_peak(raw), 1.0);
    if (strength <= 0.0) {
        return vec3f(0.0);
    }
    let invStrength = 1.0 / strength;
    let blue = saturate((raw.b - max(raw.r, raw.g)) * invStrength * 3.0);
    let warm = saturate((raw.r - raw.b) * invStrength * 4.0) * warmth;
    let reached = (1.0 - pow(1.0 - strength, packBlockLightReach)) * invStrength;
    let gain = 1.0 + blue * (packCoolGain - 1.0);
    let whitened = mix(raw, vec3f(strength), blue * packCoolWhiten) * gain;
    return whitened * mix(vec3f(1.0), packTorchTint, warm) * reached;
}

fn bloxdTerrainLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(s, l);
    if (bloxdLit()) {
        // The brighter of block and held light, per channel.
        let block = max(pack_tintedBlockLight(l.blockLight, 1.0),
            pack_tintedBlockLight(l.heldLight, packHeldWarmth));
        out.colour += block * 0.5;
    }
    return out;
}
```

白光 (通道相等) 原样通过；通道差检测器正是防止*饱和*色被染两次的机制。手持光的 `warmth` 更低，因为把手持火把的人照成暖红，读起来像晒伤。

### L4. 整个光装进一个结构体

引擎用 `max` 合成光 (绝不是求和——见[光照内部机制](../internals/lighting-internals.md))，因此想让方块光*填上*天空光留下的暗部的包，必须自己搭一套合成。参考包的做法: 天空光按阴影着色；夜晚，月亮的 tint 与增益；洞穴中，环境光染色并提升；而天空光与方块光*都*没填上的那部分暗，正是最终光要减回去的部分:

```wgsl
fn pack_luma709(c: vec3f) -> f32 { return dot(c, vec3f(0.2126, 0.7152, 0.0722)); }
fn pack_peak(c: vec3f) -> f32 { return max(c.r, max(c.g, c.b)); }
// (plus pack_sunReaching / pack_shadeUnderCover from L2, pack_tintedBlockLight
//  from L3)

const packMoonTint = vec3f(0.86, 0.96, 1.28);
const packMoonGain = 1.15;
const packCaveTint = vec3f(0.98, 0.99, 1.05);
const packCaveLift = 1.23;
const packShadowStrength = 0.5;
const packShadeColour = vec3f(0.56, 0.62, 0.78) / (vec3f(1.0, 0.88, 0.68) * 1.25);

// Everything the hooks re-derive from the game's light, once.
struct PackLighting {
    day: f32,     // pack_daylight()
    sunlit: f32,  // pack_sunReaching(), 1 without shadows
    block: vec3f, // block + held light, tinted
    world: vec3f, // all light reaching the fragment, before face shading
}

fn pack_lighting(light: BloxdLightIn) -> PackLighting {
    let day = smoothstep(0.35, 0.85, pack_luma709(light.skyLightColour));
    let sunlit = 1.0;   // pack_sunReaching(light) with real shadows
    let shade = 0.0;    // (1.0 - sunlit) * packShadowStrength
    let block = vec3f(0.0);   // L3's tinted block light
    let shadowed = mix(vec3f(1.0), packShadeColour, shade);
    if (!bloxdLit()) {
        return PackLighting(day, sunlit, block, shadowed);
    }
    let cave = 1.0 - smoothstep(0.05, 0.5, light.skyLight);
    let ambient = light.ambientLightColour
        * mix(vec3f(1.0), packCaveTint * packCaveLift, cave);
    let night = mix(packMoonTint * packMoonGain, vec3f(1.0), day);
    let sky = mix(ambient, light.skyLightColour * night * shadowed,
        light.skyLight);
    // Block light fills what sky light leaves dark, up to 1.
    let withBlock = ambient + block * max(vec3f(1.0) - ambient, vec3f(0.0));
    let dark = (vec3f(1.0) - min(sky, vec3f(1.0)))
        * (vec3f(1.0) - min(withBlock, vec3f(1.0)));
    return PackLighting(day, sunlit, block, vec3f(1.0) - dark);
}

fn bloxdTerrainLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(s, l);
    let lit = pack_lighting(l);
    out.colour = s.colour * lit.world;
    out.colour = bloxdApplyFog(out.colour, l);
    return out;
}
```

(占位实现顶替 L2/L3 的部件，让这个代码块可以单独编译；组装好的包里由真正的函数填充。) 关键一招在最后几行: 不是 `max(sky, block)` (引擎的规则——一盏光获胜)，而是 dark = *两者都*给过之后剩下的部分——于是洞穴里的火把照亮天空照不到的地方，却绝不会越过环境光已经给出的亮度。

### L5. 重建面着色

引擎的面着色——`ambient + directional × diffuse + emissive`，再饱和化——是平坦的环境填充加 Lambert。参考包把它重新塑形: 填充更少、对比更多，并且 (白天的户外) 给受光的面一点暖 tint、给背光的面一点冷 tint:

```wgsl
const packAmbientScale = 0.95;               // share of ambient light kept
const packFaceContrast = 1.15;               // unlit faces this times as dark
const packLitTint = vec3f(1.0, 1.0, 0.98);   // outdoors by day, lit faces
const packShadeTint = vec3f(0.92, 0.96, 1.12); // and faces turned away

fn pack_faceShade(light: BloxdLightIn, day: f32) -> vec3f {
    let fill = light.ambient * packAmbientScale;
    let base = saturate(fill + light.directional * light.diffuse
        + light.emissive);
    let shaded = max(vec3f(1.0) - (vec3f(1.0) - base) * packFaceContrast,
        vec3f(0.0));
    let open = smoothstep(0.5, 0.95, light.skyLight);
    let outdoors = day * open * (1.0 - saturate(max(light.emissive.r,
        max(light.emissive.g, light.emissive.b))));
    let directLit = smoothstep(0.15, 0.85, light.directional);
    let tint = mix(packShadeTint, packLitTint, directLit);
    return shaded * mix(vec3f(1.0), tint, outdoors);
}

fn bloxdTerrainLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(s, l);
    if (bloxdLit()) {
        let day = smoothstep(0.35, 0.85,
            dot(l.skyLightColour, vec3f(0.2126, 0.7152, 0.0722)));
        out.colour = s.colour * pack_faceShade(l, day);
        out.colour = bloxdApplyFog(out.colour, l);
    }
    return out;
}
```

`packFaceContrast` > 1 压暗*背光*的一端 (`1 − x` 的形式保证它只会变暗、不会提亮)；发光的面 (`emissive`——火把、全亮模型) 不参与户外 tint，免得它们在正午*更加*发光。随后 `litColour` 在这个基底上混入覆盖层与附魔颜色 (见[输入与输出结构体](../api/structures.md))；参考包的精确顺序是 overlay → shade → enchant。

### L6. 分级: 提升、自然饱和度、高亮饱和、暗部色调、软削波

整个包共用的一次颜色变换，在光照之后、雾之前施加。五步依序进行，每一步都有它的理由:

```wgsl
fn pack_luma709(c: vec3f) -> f32 { return dot(c, vec3f(0.2126, 0.7152, 0.0722)); }
fn pack_peak(c: vec3f) -> f32 { return max(c.r, max(c.g, c.b)); }

// Mid-tones lifted, black and white untouched: 4·k·x²(1-x)² peaks at x=0.5.
fn pack_midLift(x: f32, k: f32) -> f32 {
    return x + 4.0 * k * x * x * (1.0 - x) * (1.0 - x);
}
fn pack_softClip(colour: vec3f, knee: f32) -> vec3f {
    let top = pack_peak(colour);
    if (top <= knee) {
        return colour;
    }
    let room = 1.0 - knee;
    let squeezed = knee + room * (1.0 - 1.0 / (1.0 + (top - knee) / room));
    return colour * (squeezed / top);
}

const packSaturation = 1.18;         // by day
const packNightSaturation = 1.28;    // and at night
const packVibrance = 0.12;           // extra, for dull colours only
const packBrightSaturation = 1.07;   // at most, for already-bright colours
const packMidLiftAmount = 0.16;      // midtone lift strength
const packKnee = 0.94;               // channels ease to 1 above this
const packDarkTone = vec3f(0.96, 0.99, 1.05); // dark colours times this

fn pack_grade(colour: vec3f, day: f32) -> vec3f {
    // 1. Saturation by day/night, around luminance.
    let saturation = mix(packNightSaturation, packSaturation, day);
    let luminance = max(pack_luma709(colour), 1e-4);
    // 2. Midtone lift: scale the colour so its luminance is the lifted value.
    let x = min(luminance, 1.0);
    let lifted = pack_midLift(x, packMidLiftAmount);
    let raised = colour * (lifted / luminance);
    // 3. Vibrance: dull colours (small channel spread) saturate more.
    let top = pack_peak(raised);
    let spread = top - min(min(raised.r, raised.g), raised.b);
    let dull = 1.0 - saturate(spread * 2.5);
    let amount = max(saturation + packVibrance * dull, 1.0);
    let aroundLuma = vec3f(lifted) + (raised - vec3f(lifted)) * amount;
    // 4. Bright saturation around the *peak* (not luminance) so no channel
    //    passes 1: sand and snow desaturate less than the luma rule allows.
    let bright = max(min(amount, packBrightSaturation), 1.0);
    let aroundPeak = vec3f(top) - (vec3f(top) - raised) * bright;
    let blend = smoothstep(0.6, 0.9, top);
    let saturated = max(mix(aroundLuma, aroundPeak, blend), vec3f(0.0));
    // 5. Dark tone tint, then soft clip at the knee.
    let brightness = smoothstep(0.05, 0.75, pack_luma709(saturated));
    let tone = mix(packDarkTone, vec3f(1.0), brightness);
    return pack_softClip(saturated * tone, packKnee);
}

fn bloxdTerrainLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(s, l);
    if (bloxdLit()) {
        let day = smoothstep(0.35, 0.85,
            dot(l.skyLightColour, vec3f(0.2126, 0.7152, 0.0722)));
        out.colour = pack_grade(out.colour, day);
    }
    return out;
}
```

每一步为何存在: **中间调提升** (`4k·x²(1−x)²`，两端为零) 把地形从泥泞里抬出来，而不碰天空的白与洞穴的黑；**自然饱和度**按通道离散度衡量*乏味程度*，于是灰石头被饱和、饱和的花朵不被再加；**围绕峰值的高亮饱和**是防削顶规则——*绕着最大通道*推开通道间距，造不出比它更高的通道，于是沙与雪加深而不炸白；**暗部色调**只给暗端染色 (夜里的阴影微微偏蓝)；**软削波** (来自[数学小技巧](math.md)) 替代硬钳制，让闪光缓缓化向白，而不是切平成一块纯色。

### L7. 白昼的方块光溢色

到了满白天光，方块光已经无处*提亮*任何东西——它的贡献是一种颜色，而不是一盏光。参考包顺水推舟: 正午靠近火把时，颜色朝火把色微微弯过去，在光源处最强、随游戏自己的方块光衰减:

```wgsl
fn pack_peak(c: vec3f) -> f32 { return max(c.r, max(c.g, c.b)); }
// (pack_tintedBlockLight from L3 supplies `lit.block`)

const packSpill = 0.2;        // by day, colours turn this far towards block light
const packSpillFocus = 4.0;   // falling off by this power of the game's light

fn bloxdTerrainLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(s, l);
    if (bloxdLit()) {
        let day = smoothstep(0.35, 0.85,
            dot(l.skyLightColour, vec3f(0.2126, 0.7152, 0.0722)));
        let raw = max(l.blockLight, l.heldLight);
        let near = pow(min(pack_peak(raw), 1.0), packSpillFocus);
        let spill = packSpill * near * l.skyLight * day;
        if (spill > 0.0) {
            let torch = vec3f(1.23, 1.03, 0.76);
            let towards = torch / pack_peak(torch);
            out.colour = mix(out.colour, towards, spill);
        }
    }
    return out;
}
```

用 `skyLight × day` 做门控——午夜洞穴里的火把应该*照明*，而不是*染色* (那是 L4 的职责)。另请注意它不是什么: 它不是 bloom；这里没有任何屏幕邻域可采样。它读作*火焰周围带颜色的暖意*。

### L8. 代码的运行顺序 (以及雾在哪里)

组装完成的管线，单个钩子，按顺序运行——水/冰的特例在它*内部*分支，而不是替换它:

```text
bloxdTerrainLight / bloxdModelLight
  ├─ lighting(light)              L4: day, sunlit, block, world
  ├─ [ice? iceColour(...)         冰的配方: 自己的面曲线，
  │    else solidColour(...)]     再走下面同一个分级
  │     ├─ faceShade(light, day)  L5
  │     ├─ litColour(...)         albedo × shade × world，overlay/enchant
  │     └─ grade(colour, day)     L6
  └─ spillAndFog(colour, light)   L7 溢色，然后 bloxdApplyFog——垫底
```

两条规则值得重复: **分级先于雾** (雾的颜色是游戏的，轮不到你分级)，以及在替换引擎颜色的 light 钩子里，**`bloxdApplyFog` 永远是最后一次调用**——它的返回值才是上屏的东西。参考包还在 `fogAlpha ≥ 0.98` 处提前退出 (雾赢了；你算的一切都看不见)——地平线处的白捡胜利。

### L9. 管线的性能说明

- `lighting()` **每片段只计算一次**，由所有消费者共享——`PackLighting` 结构体就是那份备忘录。冰、水与地形调用同一个函数；谁都不重新推导昼夜。
- 分级约是 2 次亮度点积、几个 `pow` 和一次 `softClip`——便宜到每个片段都跑得起，但它*就是*每个片段: 把 `pow` 的指数写成常量，好让驱动折叠它们。
- 阴影 (`bloxdShadow()`) 花一次纹理读取；参考包在 `lighting()` 里每片段读它一次，从不按效果各读各的。
- 夜间饱和度、自然饱和度与中间调提升是纯算术——那个「看起来很贵」的分级反而是管线里最便宜的部分。

## 相关

- [阴影](../guides/shadows.md) — 真实阴影 API 与天空体素回退，从头到尾
- [写实化](realism.md) — R9.1 (暖×冷)、R9.12 (阈值阴影)、R9.10 (雾)、R9.11 (分级基础)
- [冰的配方](ice.md) — 把自己的面光照接进这条管线的材质
- [水的配方](water.md) — 同一条管线的液体分支
- [光照内部机制](../internals/lighting-internals.md) — 引擎自己的合成做了什么 (以及包为什么要重建它)
