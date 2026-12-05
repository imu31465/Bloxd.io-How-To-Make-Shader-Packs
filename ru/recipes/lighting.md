# Рецепты освещения (light)

> Целевой API: 5 · Статус: Verified (портировано на текущий API — рекомендуется перепроверка на устройстве)
## S-кривая контраста

```wgsl
fn pack_scurve(c: vec3f, strength: f32) -> vec3f {
    let c01 = clamp(c, vec3f(0.0), vec3f(1.0));
    return mix(c01, c01 * c01 * (vec3f(3.0) - 2.0 * c01), strength);
}
```

## Дальняя дымка (свой туман)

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

## Синяя ночная подсветка и защита ламп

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

## Затемнение пещер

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

> `skyLight` приходит пост-лифт (раздел 10), поэтому лёгкое затенение (напр. под деревьями: сырое 0.87 → поднятое 0.97) этим методом почти не темнеет. Для пещер он работает (сырое 0). Чтобы заострить «тень деревьев», используйте инверсию лифта + порог из R9.12.

## Синяя ночная подсветка

> В этом API `bloxdSunDirection()` равен нулю, когда на небе нет солнца. Ниже — не направленный лунный свет, а лишь слабый синий ambient, добавляемый при тёмном небе. Само направление луны доступно через `-bloxdSunDirection()` (только миры с циклом день/ночь — [Солнце и луна](../internals/sun-and-moon.md)).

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

## Тёплые цвета заката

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

## Полная замена вывода движка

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

## Интегрированная архитектура освещения

Рецепты выше — одиночные эффекты. Light-хук реалистичного пака — это **пайплайн**: игровой свет на входе, один грейднутый цвет на выходе, — и именно в порядке его ступеней скрыто большинство качества. Этот раздел документирует пайплайн референсного пака ступень за ступенью; каждая ступень — маленькая заменяемая деталь, а числа — калибровка того пака (перенастраивайте, не наследуйте).

Пайплайн, в порядке выполнения кода:

1. **`lighting()`** — перевзвесить свет игры: день/ночь, тени, блочный свет, тинты пещер/луны → один цвет света `world`
2. **`faceShade()`** — пересобрать затенение граней игры (заполнение, контраст, уличные тинты)
3. **`litColour()`** — альбедо × затенение грани × мировой свет, с подмешанными оверлеями и зачарованиями
4. **`grade()`** — подъём полутонов, насыщенность/вибранс, яркая насыщенность, тёмный тон, мягкий клип
5. **`spillAndFog()`** — затекание цвета блочного света днём, затем туман игры — последним

### L1. День и ночь без солнца

`bloxdSunDirection()` равен нулю в мирах, чьё небо лишено солнца, — тест по высоте солнца навеки назвал бы их «полночью». *Цвет* неба знает лучше: `luma(skyLightColour)` днём яркий, ночью тёмный — в каждом мире:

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

Эффектам, которым нужна именно *высота солнца* (окраска золотого часа), следует проверять направление — но держите эти два понятия раздельными: в мирах без солнца всё равно есть день и ночь ([Солнце и луна](../internals/sun-and-moon.md)). Полное правило выбора — какие эффекты берут какой сигнал и почему эффекты мира-зеркала сознательно игнорируют этот — собрано в [Рецептах воды W6](water.md).

### L2. Настоящие тени, сохраняющие затенение граней игры

`bloxdShadow()` — это 0–1 достижимость солнца/луны, но он **ещё и гаснет, когда грань отворачивается от света** — умножьте на него цвет напрямую, и вы второй раз затемните грани, которые уже были тёмными. Референс делит этот компонент поворота грани обратно, оставляя только геометрическую тень, и смешивает по тому, насколько уверенный сигнал ориентации:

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

`mix(1.0, unshadowed, smoothstep(0.0, 0.25, facing))` — это оговорка о честности: там, где грань едва смотрит на свет (или свет стоит у горизонта), деление — шум, поэтому фрагмент считается освещённым. `packShadeColour` нарочито голубоват и заранее поделён на тинт солнца, чтобы *цвет* тени оставался постоянным, пока солнце теплеет.

**Без `bloxdShadow()`** (старые сборки или один код-путь для всех): запасной вариант по вокселям неба — декодируйте подъятый `skyLight` обратно в уровень 0–15 и затеняйте под чем угодно над головой:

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

Полный разбор кривой лифта и варианта с пороговым срезом: [R9.12](realism.md) и [Тени](../guides/shadows.md).

### L3. Тёплые факелы, холодные маяки, доведённые дальше

`blockLight` приходит как RGB (цветной свет движка — факелы тёплые, маяки циановые). Обработка референса, сверх тинта из R9.1: детектировать **тёплый** (красный над синим) и **холодный** (синий над обоими) свет, тинтовать тёплый свет к цвету факела фактором `warmth`, *выбеливать и ярчить* холодный, чтобы циановые маяки не выглядели слабыми, и растягивать **досягаемость** каждого света — `1 − (1 − strength)^reach` заново осветляет спад на средней дистанции, не выталкивая выше 1 у источника:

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

Белый свет (равные каналы) проходит нетронутым; детекторы разницы каналов — то, что удерживает *насыщенные* цвета от двойного тинта. `warmth` ниже для света в руке, потому что факел в руке, освещающий своего владельца тепло-красным, читается как солнечный ожог.

### L4. Весь свет в одной структуре

Движок компонует свет через `max` (никогда суммой — см. [Внутрянка освещения](../internals/lighting-internals.md)), поэтому пак, желающий, чтобы блочный свет *заполнял* то, что небесный свет оставляет тёмным, обязан построить собственную компоновку. Компоновка референса: небесный свет, тинтованный тенями; ночью — тинт и гейн луны; в пещерах — ambient, тинтованный и подъятый; а тьма, которую не заполняет *ни* небесный, *ни* блочный свет, — это то, что финальный свет вычитает обратно:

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

(Стабы стоят на месте кусков L2/L3, чтобы блок компилировался сам по себе; в собранном паке их заполняют настоящие функции.) Ключевой ход — последние две строки: вместо `max(sky, block)` (правило движка — побеждает один свет) тьма = то, что осталось после *обоих*, поэтому факел в пещере высвечивает недоданное небом, ни разу не перелетая того, что ambient уже дал.

### L5. Пересобранное затенение граней

Затенение граней движка — `ambient + directional × diffuse + emissive`, сатурированное — это плоское ambient-заполнение плюс Ламберт. Референс его перекраивает: меньше заполнения, больше контраста и (на улице, днём) тёплый тинт на гранях, куда свет ложится, и холодный тинт на гранях, куда нет:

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

`packFaceContrast` > 1 затемняет *неосвещённый* конец (форма `1 − x` означает, что он только затемняет, никогда не высветляет); светящиеся грани (`emissive` — факелы, full-bright-модели) исключены из уличного тинта, чтобы не светиться *сильнее* в полдень. Затем `litColour` подмешивает цвета оверлея и зачарования вокруг этой базы (см. [Входные и выходные структуры](../api/structures.md)); точный порядок референса — оверлей → затенение → зачарование.

### L6. Грейд: подъём полутонов, вибранс, яркая насыщенность, тёмный тон, мягкий клип

Одно цветовое преобразование на весь пак, применяемое после освещения и до тумана. Пять ходов по порядку, каждый со своей причиной:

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

Зачем существует каждый ход: **подъём полутонов** (`4k·x²(1−x)²`, ноль на обоих концах) поднимает террейн из грязи, не трогая небесно-белое и пещерно-чёрное; **вибранс** меряет *тусклость* разбросом каналов, поэтому серый камень сатурируется, а насыщенные цветы — нет; **яркая насыщенность вокруг пика** — антиклиппинговое правило: расталкивание каналов *вокруг максимального канала* не может создать канал выше него, поэтому песок и снег углубляются без белого выброса; **тёмный тон** тинтует только тёмный конец (ночные тени уходят чуть в синий); **мягкий клип** (из [Математического инструментария](math.md)) заменяет жёсткий clamp, чтобы блики плавно уходили в белый, а не резались в плоский цвет.

### L7. Затекание блочного света днём

В полный день у блочного света нет места, чтобы что-то *ярчить*, — его вклад это цвет, а не свет. Референс делает на этом ставку: возле факела в полдень цвета чуть изгибаются к цвету факела, сильнее всего у источника и затухая с собственным блочным светом игры:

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

Гейтите по `skyLight × day` — факел в пещере в полночь должен *светить*, а не *тинтовать* (это работа L4). И заметьте, чем это не является: это не блум; здесь нет окрестности на экране, которую можно сэмплить. Это читается как *цветное тепло вокруг пламени*.

### L8. Порядок выполнения кода (и где туман)

Собранный пайплайн, один хук, по порядку — со спецслучаями воды/льда, ветвящимися *внутри* него, а не заменяющими его:

```text
bloxdTerrainLight / bloxdModelLight
  ├─ lighting(light)              L4: day, sunlit, block, world
  ├─ [лёд? iceColour(...)         Рецепты льда: собственная кривая граней,
  │    else solidColour(...)]     затем тот же грейд ниже
  │     ├─ faceShade(light, day)  L5
  │     ├─ litColour(...)         альбедо × затенение × мировой свет, оверлей/зачарование
  │     └─ grade(colour, day)     L6
  └─ spillAndFog(colour, light)   затекание L7, затем bloxdApplyFog — последним
```

Два правила стоят повторения: **грейд идёт до тумана** (цвет тумана — игровой, не ваш, чтобы его грейдить) и **`bloxdApplyFog` — всегда последний вызов** в light-хуке, заменяющем цвет движка, — именно его возвращаемое значение попадает на экран. Референс также рано выходит там, где `fogAlpha ≥ 0.98` (туман победил; всё, что вы вычислите, невидимо) — бесплатный выигрыш у горизонта.

### L9. Заметки о производительности пайплайна

- `lighting()` вычисляется **один раз на фрагмент** и разделяется всеми потребителями — структура `PackLighting` и есть мемо. Лёд, вода и террейн зовут одну и ту же функцию; никто не перевыводит день/ночь.
- Грейд — это ~2 скалярных произведения luma, несколько `pow` и один `softClip` — дёшево для каждого фрагмента, но это *каждый* фрагмент: держите экспоненты `pow` константами, чтобы драйверы могли их сворачивать.
- Тени (`bloxdShadow()`) стоят чтения текстуры; референс читает их один раз на фрагмент внутри `lighting()`, никогда на эффект.
- Ночная насыщенность, вибранс и подъём полутонов — чистая арифметика; «дорого выглядящий» грейд — самая дешёвая часть пайплайна.

## См. также

- [Тени](../guides/shadows.md) — настоящий API теней и запасной вариант по вокселям неба, от начала до конца
- [Реалистичные рецепты](realism.md) — R9.1 (тёплое×холодное), R9.12 (пороговые тени), R9.10 (туман), R9.11 (основы грейдинга)
- [Рецепты льда](ice.md) — материал, вставляющий собственное освещение граней в этот пайплайн
- [Рецепты воды](water.md) — жидкостная ветка того же пайплайна
- [Внутрянка освещения](../internals/lighting-internals.md) — что делает собственная компоновка движка (и почему пак её пересобирает)
