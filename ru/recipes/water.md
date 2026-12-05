# Рецепты воды

> Целевой API: 5 · Статус: Analyzed (приёмы извлечены из референсного пака «Ultra», `preset_ultra`; каждый блок кода проходит WGSL-валидатор во всех 8 вариантах — на устройстве пока не проверено)

Всё на этой странице — **псевдорендеринг**: этот API не умеет сэмплить цвет сцены, поэтому ни отражений в экранном пространстве, ни преломления здесь нет. Что пак *может* — так это построить движущуюся поверхность из слоёв волн с **аналитическими градиентами**, отзеркалить вдоль отражённого луча собственный цвет неба, расставить **стабильные блики на фиксированных текселях** и — там, куда дотягивается жидкостное чтение глубины `bloxdOpaqueBehind()`, — положить **прибрежную пену вдоль кромки воды**. Основы (френель, один волновой поезд, первый блик) разобраны в [Делаем воду естественной](../guides/water.md); простые эффекты на весь пруд — в [Рецептах жидкостей](liquids.md). Эта страница — полная система.

Референсный пак раскладывает свою воду на несколько файлов с исходным кодом (`waves.wgsl` для поверхности, `water.wgsl` для затенения, `foam.wgsl` для берега). Это разбиение живёт только на этапе разработки — о том, как разбивка на модули соотносится с однофайловым паком, который читает загрузчик, см. [Архитектура пака](../guides/architecture.md).

## Система слоёв одним взглядом

| Слой | Масштаб | Скорость | Питает | Вес наклона |
|---|---|---|---|---|
| **Waves** (4 зыби + 2 ряби) | 0.85–24 рад/блок | ×1 поток | блики, свечение гребней, барашки, накат пены | сильнейший |
| **Rough** | 0.07 | очень медленно | где собираются рябь и барашки (порывы) | — |
| **Drift** | 0.55 | медленно | пятна дрейфующей пены | средний |
| **Chop** | 2.4 | быстро | зерно пены, тонкий наклон ряби | тонкий |

Каждый слой — один вызов одного и того же value-шума с аналитическим градиентом (или волновой суммы), поэтому вся поверхность обходится горстью вычислений хеша на фрагмент — совсем без чтений текстур.

## W1. Хеш, value-шум и его аналитический градиент

**Что даёт.** Гладкий 2D-шум *и* его точный наклон из четырёх значений хеша — наклон это то, что позже наклоняет воду, поэтому мы никогда не дифференцируем шум численно.

**Математический принцип.** Хеш даёт случайное, но стабильное значение на целочисленную ячейку (*Hash without Sine* Дэйва Хоскинса — без тригонометрии, а значит без потери точности на больших координатах). Value-шум затем интерполирует четыре угловых хеша ячейки. С **квинтическим** сглаживанием `w(f) = f³(f(6f−15)+10)` интерполяция дважды дифференцируема, а её производная `w'(f) = 30f²(f(f−2)+1)` точна — поэтому градиент шума выходит из тех же четырёх хешей бесплатно. Это близнец движкового `bloxdValueNoise2dSlope` на стороне пака (тот читает шумовую текстуру и повторяется каждые 256): пишите свой, когда нужен собственный масштаб или *один и тот же* хеш, кормящий несколько эффектов.

```wgsl
// Dave Hoskins' Hash without Sine (https://www.shadertoy.com/view/4djSRW).
// One random value in 0-1 per 2D point; stable, no trig.
fn pack_hash2(cell: vec2f) -> f32 {
    var p3 = fract(cell.xyx * 0.1031);
    p3 = p3 + dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
}

// Value noise in 0-1 between hash values at whole points (cubic ease).
fn pack_valueNoise(position: vec2f) -> f32 {
    let i = floor(position);
    let f = fract(position);
    let w = f * f * (3.0 - 2.0 * f);
    let a = pack_hash2(i);
    let b = pack_hash2(i + vec2f(1.0, 0.0));
    let c = pack_hash2(i + vec2f(0.0, 1.0));
    let d = pack_hash2(i + vec2f(1.0, 1.0));
    return mix(mix(a, b, w.x), mix(c, d, w.x), w.y);
}

// Value noise with quintic easing plus its exact slope: (value, d/dx, d/dy).
// The bilinear form a + (b-a)wx + (c-a)wy + k·wx·wy differentiates cleanly:
// d/dx = w'x·(b - a + k·wy),  d/dy = w'y·(c - a + k·wx),  k = a-b-c+d.
fn pack_valueNoiseSlope(position: vec2f) -> vec3f {
    let i = floor(position);
    let f = fract(position);
    let w = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
    let dw = 30.0 * f * f * (f * (f - 2.0) + 1.0);
    let a = pack_hash2(i);
    let b = pack_hash2(i + vec2f(1.0, 0.0));
    let c = pack_hash2(i + vec2f(0.0, 1.0));
    let d = pack_hash2(i + vec2f(1.0, 1.0));
    let k = a - b - c + d;
    let value = a + (b - a) * w.x + (c - a) * w.y + k * w.x * w.y;
    return vec3f(value, dw * vec2f(b - a + k * w.y, c - a + k * w.x));
}

// A cheap tour: ripples from the slope alone.
fn bloxdLiquidSurface(s: BloxdSurfaceIn) -> BloxdSurface {
    var out = bloxdDefaultSurface(s);
    let world = bloxdWorldPosition(s.position);
    let t = bloxdSeconds();
    let n = pack_valueNoiseSlope(world.xz * 2.4 + vec2f(t * 0.7, t * 0.45));
    // A flat top face tilts by the noise's slope; sides stay as they are.
    if (normalize(s.normal).y >= 0.5) {
        out.colour = out.colour * (0.9 + 0.2 * n.x);
    }
    return out;
}
```

**Хуки.** Поверхности или освещения — хелперы суть чистая математика, вызываются где угодно (включая запекание текстуры облаков, где запрещены аксессоры, но не арифметика).

**Ошибки и исправления.** Видимые сгибы сетки означают, что сглаживание потеряло гладкость — вы вернулись к кубическому `w`, продолжая читать наклон; используйте квинтическую пару выше. Шум, который *сползает*, когда вы улетаете далеко от спавна, означает, что вы хешировали render-позиции — сначала конвертируйте их через `bloxdWorldPosition()`.

## W2. Бегущие зыби, искривлённые так, чтобы ни один гребень не шёл по прямой

**Что даёт.** Четыре волновых поезда вокруг одного направления ветра плюс две тонкие ряби, каждая — бегущая синусоида, у которой **наклон вдоль мировых x и z аналитический**, — и весь узор на домене, искажённом шумом, так что гребни гнутся и блуждают вместо того, чтобы прочерчивать прямые линии до горизонта.

**Математический принцип.** Одна волна — это `sin(dot(world, heading)·frequency + t·speed)·height`; дифференцирование фазы даёт вектор наклона `heading·cos(phase)·height·frequency`, который функция возвращает вместе с высотой. Суммирование поездов на нескольких частотах и направлениях строит интерференционную картину. **Варпинг домена** смещает точку сэмпла на *перпендикуляр к собственному наклону медленного шума* (`vec2f(-s.y, s.x)`) перед вычислением волн, поэтому гребни изгибаются вместе с шумом; прибавка ветра, умноженного на время, заставляет всё поле течь по ветру.

```wgsl
fn pack_hash2(cell: vec2f) -> f32 {
    var p3 = fract(cell.xyx * 0.1031);
    p3 = p3 + dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
}
fn pack_valueNoiseSlope(position: vec2f) -> vec3f {
    let i = floor(position);
    let f = fract(position);
    let w = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
    let dw = 30.0 * f * f * (f * (f - 2.0) + 1.0);
    let a = pack_hash2(i);
    let b = pack_hash2(i + vec2f(1.0, 0.0));
    let c = pack_hash2(i + vec2f(0.0, 1.0));
    let d = pack_hash2(i + vec2f(1.0, 1.0));
    let k = a - b - c + d;
    let value = a + (b - a) * w.x + (c - a) * w.y + k * w.x * w.y;
    return vec3f(value, dw * vec2f(b - a + k * w.y, c - a + k * w.x));
}

// One travelling sine wave: returns (height, slope along x, slope along z).
fn pack_wave(world: vec2f, time: f32, heading: vec2f, frequency: f32,
    speed: f32, height: f32) -> vec3f {
    let phase = dot(world, heading) * frequency + time * speed;
    return vec3f(sin(phase) * height,
        heading * (cos(phase) * height * frequency));
}

const packWindAngle = 45.0;   // degrees from +x towards +z
const packFlowSpeed = 1.5;    // blocks a second the swells stream downwind
const packWaveSpeed = 0.65;   // overall animation rate

// Four swells around the wind, two fine ripples, on a warped, streaming domain.
// `bend` (a slow noise slope) curves the field; the warp uses its perpendicular.
fn pack_waveSum(world: vec2f, time: f32, bend: vec2f) -> vec3f {
    let wind = vec2f(cos(radians(packWindAngle)), sin(radians(packWindAngle)));
    let t = time * packWaveSpeed;
    let swirl = pack_valueNoiseSlope(world * 0.28 + vec2f(t * 0.035, t * 0.03)).yz;
    let warp = vec2f(-swirl.y, swirl.x) * 0.84;
    let bent = vec2f(-bend.y, bend.x) * 2.5;
    let warped = world + warp * 1.1 + bent + wind * (t * 0.035);
    let flowing = warped + wind * (packFlowSpeed * time);
    var w = pack_wave(flowing, t, wind, 1.4, 1.35, 0.38)
        + pack_wave(flowing, t, normalize(wind + vec2f(0.32, -0.38)), 2.2, 1.7, 0.26)
        + pack_wave(flowing, t, normalize(wind + vec2f(-0.5, 0.22)), 3.5, 2.2, 0.16)
        + pack_wave(flowing, t, vec2f(-wind.y, wind.x), 0.85, 0.75, 0.10);
    w = w + pack_wave(warped, t, vec2f(0.1, 0.99), 17.5, 6.0, 0.02)
        + pack_wave(warped, t, vec2f(-0.34, 0.94), 24.0, 7.5, 0.012);
    return w;
}

fn bloxdLiquidSurface(s: BloxdSurfaceIn) -> BloxdSurface {
    var out = bloxdDefaultSurface(s);
    if (normalize(s.normal).y >= 0.5) {
        let world = bloxdWorldPosition(s.position).xz;
        let w = pack_waveSum(world, bloxdSeconds() % 3600.0, vec2f(0.0));
        out.colour = out.colour * (0.88 + 0.24 * w.x);
    }
    return out;
}
```

**Настройка.** `packWindAngle` задаёт направление, вокруг которого разбросаны все поезда, — от 0° до 360°. Четыре высоты (0.38 / 0.26 / 0.16 / 0.10 в референсе) — убывающий ряд: продолжайте примерно уполовинивать от поезда к поезду, иначе интерференция превращается в кашу. Частоты 1.4→3.5 разбрасывают зыби; две ряби на 17.5 / 24 только наклоняют (W4), поэтому держите их высоты крошечными (≤ 0.02), иначе поверхность гудит.

**Ошибки и исправления.** Прямые линии гребней до горизонта: варп слишком слаб — поднимите пару `0.84`/`1.1` или подайте в `bend` настоящий наклон шума, как это делает W3. Волны видимо *переносятся*, как прокручивающаяся текстура: вы удвоили адвекцию ветра — у референса поток идёт только через `flowing`; добавление ветра ещё и в `warped` удвоило бы его.

**Производительность.** Шесть синусов/косинусов плюс один наклон шума (четыре хеша) на фрагмент; без чтений текстур. При таком количестве дёшево даже для мобильных — при необходимости гейтите два поезда ряби за ~70 блоков.

## W3. Четыре слоя: rough, drift, chop вокруг зыби

**Что даёт.** Одна структура, несущая всё, что нужно поздним рецептам: сумму зыби плюс три шумовых слоя на разных масштабах и скоростях — *rough* (где собирается рябь), *drift* (медленные пятна пены), *chop* (мелкое зерно, переносимое вместе с волнами).

**Математический принцип.** Каждый слой — тот же `pack_valueNoiseSlope` в своём масштабе, адвектируемый со своей скоростью (drift медленнее зыби, chop переносится *вместе* с ней прибавлением `wind × time` к точке сэмпла — это адвекция, а не анимация). Структура хранит значение и наклон вместе, чтобы нормаль (W4) и рецепты пены (W9, W11) читали одно вычисление.

```wgsl
fn pack_hash2(cell: vec2f) -> f32 {
    var p3 = fract(cell.xyx * 0.1031);
    p3 = p3 + dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
}
fn pack_valueNoiseSlope(position: vec2f) -> vec3f {
    let i = floor(position);
    let f = fract(position);
    let w = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
    let dw = 30.0 * f * f * (f * (f - 2.0) + 1.0);
    let a = pack_hash2(i);
    let b = pack_hash2(i + vec2f(1.0, 0.0));
    let c = pack_hash2(i + vec2f(0.0, 1.0));
    let d = pack_hash2(i + vec2f(1.0, 1.0));
    let k = a - b - c + d;
    let value = a + (b - a) * w.x + (c - a) * w.y + k * w.x * w.y;
    return vec3f(value, dw * vec2f(b - a + k * w.y, c - a + k * w.x));
}

// Each vec3f is (value or height, slope along x, slope along z).
struct PackWaterLayers {
    waves: vec3f,
    rough: f32,   // big slow patches where ripples and whitecaps gather
    drift: vec3f, // slow foam blotches
    chop: vec3f,  // fine grain, carried with the swells
}

const packWindAngle = 45.0;
const packFlowSpeed = 1.5;
const packChopFlow = 0.5;   // chop advects at this share of the swell flow

fn pack_layers(world: vec2f, time: f32) -> PackWaterLayers {
    let wind = vec2f(cos(radians(packWindAngle)), sin(radians(packWindAngle)));
    let rough = pack_valueNoiseSlope(world * 0.07
        + vec2f(time * 0.03, -time * 0.02));
    let drift = pack_valueNoiseSlope(world * 0.55
        + vec2f(time * 0.15, -time * 0.11));
    let carried = world + wind * (packFlowSpeed * packChopFlow * time);
    let chop = pack_valueNoiseSlope(carried * 2.4
        + vec2f(time * 0.7, time * 0.45));
    // (The reference puts the swell sum here too; this block shows the layers.)
    return PackWaterLayers(vec3f(0.0), rough.x,
        vec3f(drift.x, drift.yz * 0.55), vec3f(chop.x, chop.yz * 2.4));
}

fn bloxdLiquidSurface(s: BloxdSurfaceIn) -> BloxdSurface {
    var out = bloxdDefaultSurface(s);
    if (normalize(s.normal).y >= 0.5) {
        let world = bloxdWorldPosition(s.position).xz;
        let layers = pack_layers(world, bloxdSeconds() % 3600.0);
        out.colour = out.colour * (0.9 + 0.2 * layers.chop.x);
    }
    return out;
}
```

**Настройка.** Множители масштаба (0.07 / 0.55 / 2.4) задают размер пятен в блоках — пятна rough примерно 14 блоков поперёк, chop — около полублока. Пересчёты наклона (`0.55`, `2.4`) отменяют цепное правило от множителя масштаба, сохраняя наклоны сопоставимыми по силе; меняйте их только вместе с масштабами.

## W4. Нормали ряби: наклон поверхности по её слоям

**Что даёт.** Нормаль плоской верхней грани, наклонённая суммарными наклонами слоёв — шаг, превращающий высоты в освещаемую геометрию.

**Математический принцип.** Для поля высот h(x,z) нормаль поверхности — `normalize(vec3f(-dh/dx, 1, -dh/dz))`. Референс закладывает знак в веса наклона и складывает наклоны слоёв с силами на слой, масштабируя их **порывами** — значением слоя rough, — так что один и тот же chop в пятнах rough живой, а между ними спокойный. Боковые грани (`normal.y < 0.5`) остаются нетронутыми.

```wgsl
fn pack_hash2(cell: vec2f) -> f32 {
    var p3 = fract(cell.xyx * 0.1031);
    p3 = p3 + dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
}
fn pack_valueNoiseSlope(position: vec2f) -> vec3f {
    let i = floor(position);
    let f = fract(position);
    let w = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
    let dw = 30.0 * f * f * (f * (f - 2.0) + 1.0);
    let a = pack_hash2(i);
    let b = pack_hash2(i + vec2f(1.0, 0.0));
    let c = pack_hash2(i + vec2f(0.0, 1.0));
    let d = pack_hash2(i + vec2f(1.0, 1.0));
    let k = a - b - c + d;
    let value = a + (b - a) * w.x + (c - a) * w.y + k * w.x * w.y;
    return vec3f(value, dw * vec2f(b - a + k * w.y, c - a + k * w.x));
}
// One travelling sine wave: (height, slope along x, slope along z).
fn pack_wave(world: vec2f, time: f32, heading: vec2f, frequency: f32,
    speed: f32, height: f32) -> vec3f {
    let phase = dot(world, heading) * frequency + time * speed;
    return vec3f(sin(phase) * height,
        heading * (cos(phase) * height * frequency));
}
const packWindAngle = 45.0;
const packFlowSpeed = 1.5;
const packWaveSpeed = 0.65;
const packChopFlow = 0.5;

// Each vec3f is (value or height, slope along x, slope along z).
struct PackWaterLayers {
    waves: vec3f,
    rough: f32,   // big slow patches where ripples and whitecaps gather
    drift: vec3f, // slow foam blotches
    chop: vec3f,  // fine grain, carried with the swells
}

// W2's swell sum: four trains on a warped, streaming domain.
fn pack_waveSum(world: vec2f, time: f32, bend: vec2f) -> vec3f {
    let wind = vec2f(cos(radians(packWindAngle)), sin(radians(packWindAngle)));
    let t = time * packWaveSpeed;
    let swirl = pack_valueNoiseSlope(world * 0.28 + vec2f(t * 0.035, t * 0.03)).yz;
    let warp = vec2f(-swirl.y, swirl.x) * 0.84;
    let bent = vec2f(-bend.y, bend.x) * 2.5;
    let warped = world + warp * 1.1 + bent + wind * (t * 0.035);
    let flowing = warped + wind * (packFlowSpeed * time);
    var w = pack_wave(flowing, t, wind, 1.4, 1.35, 0.38)
        + pack_wave(flowing, t, normalize(wind + vec2f(0.32, -0.38)), 2.2, 1.7, 0.26)
        + pack_wave(flowing, t, normalize(wind + vec2f(-0.5, 0.22)), 3.5, 2.2, 0.16)
        + pack_wave(flowing, t, vec2f(-wind.y, wind.x), 0.85, 0.75, 0.10);
    w = w + pack_wave(warped, t, vec2f(0.1, 0.99), 17.5, 6.0, 0.02)
        + pack_wave(warped, t, vec2f(-0.34, 0.94), 24.0, 7.5, 0.012);
    return w;
}

fn pack_layers(world: vec2f, time: f32) -> PackWaterLayers {
    let wind = vec2f(cos(radians(packWindAngle)), sin(radians(packWindAngle)));
    let rough = pack_valueNoiseSlope(world * 0.07
        + vec2f(time * 0.03, -time * 0.02));
    let drift = pack_valueNoiseSlope(world * 0.55
        + vec2f(time * 0.15, -time * 0.11));
    let carried = world + wind * (packFlowSpeed * packChopFlow * time);
    let chop = pack_valueNoiseSlope(carried * 2.4
        + vec2f(time * 0.7, time * 0.45));
    return PackWaterLayers(vec3f(0.0), rough.x,
        vec3f(drift.x, drift.yz * 0.55), vec3f(chop.x, chop.yz * 2.4));
}

const packWaveTilt = 0.06;    // how far the swells tilt the water
const packDriftTilt = 0.09;   // the drift layer
const packChopTilt = 0.018;   // and the chop

fn pack_rippleNormal(normal: vec3f, layers: PackWaterLayers) -> vec3f {
    if (normal.y < 0.5) {
        return normal;
    }
    let gusts = 0.65 + 0.7 * layers.rough;
    let tilt = (layers.waves.yz * packWaveTilt + layers.chop.yz * packChopTilt)
        * gusts + layers.drift.yz * packDriftTilt;
    return normalize(vec3f(tilt.x, 1.0, tilt.y));
}

fn bloxdLiquidLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(s, l);
    let n = normalize(l.normal);
    if (n.y >= 0.5 && bloxdLit()) {
        let world = bloxdWorldPosition(l.position).xz;
        let time = bloxdSeconds() % 3600.0;
        var layers = pack_layers(world, time);
        layers.waves = pack_waveSum(world, time, vec2f(layers.rough * 0.3));
        let rippled = pack_rippleNormal(n, layers);
        // A cheap use of the tilted normal: shade by how much it faces up.
        out.colour *= 0.82 + 0.36 * rippled.y;
    }
    return out;
}
```

**Настройка.** Три веса наклона — это *весь* регулятор вида: `packWaveTilt` 0.03–0.10 читается от «штиль» до «свежий ветерок»; выше 0.15 блики (W7) распадаются в шум. Диапазон порывов `0.65 + 0.7·rough` простирается от спокойных 0.65 до живых 1.35.

**Ошибки и исправления.** Направление волн и дорожка блика не совпадают: вы исказили домен, но не блики, или поменяли `packWindAngle` только в одном месте — ветер обязан быть одной и той же константой везде. Искристая «статика», которая не движется вместе с водой: вы построили нормаль из *значений* (разностно) вместо наклонов — вернитесь к аналитическому градиенту W1.

## W5. Расходящиеся кольца

**Что даёт.** Концентрические круги, расходящиеся от нескольких самих блуждающих источников, — капли дождя или рыбы, без рыб.

**Математический принцип.** Кольцо — это `sin(radius·3.5 − time·4.2) · exp(−radius·0.35)`: бегущая наружу синусоида, задемпфированная расстоянием. Каждый источник сидит в `world + lean·9`, где `lean` — снова *наклон* медленного шума, поэтому точка испускания дрейфует. Вклад кольца в поверхность радиален: наклон вдоль луча `normalize(world − source)`, умноженный на производную кольца; сумма по трём источникам прибавляется к нормали ряби (W4) внутри light-хука.

```wgsl
fn pack_hash2(cell: vec2f) -> f32 {
    var p3 = fract(cell.xyx * 0.1031);
    p3 = p3 + dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
}
fn pack_valueNoiseSlope(position: vec2f) -> vec3f {
    let i = floor(position);
    let f = fract(position);
    let w = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
    let dw = 30.0 * f * f * (f * (f - 2.0) + 1.0);
    let a = pack_hash2(i);
    let b = pack_hash2(i + vec2f(1.0, 0.0));
    let c = pack_hash2(i + vec2f(0.0, 1.0));
    let d = pack_hash2(i + vec2f(1.0, 1.0));
    let k = a - b - c + d;
    let value = a + (b - a) * w.x + (c - a) * w.y + k * w.x * w.y;
    return vec3f(value, dw * vec2f(b - a + k * w.y, c - a + k * w.x));
}

const packRingStrength = 0.35;   // overall ring amplitude
const packWindStrength = 0.66;   // scales rings with the wind

// The slope the rings add to the surface, from three wandering sources.
fn pack_rings(world: vec2f, time: f32) -> vec2f {
    let height = packRingStrength * 0.04
        * (0.6 + 0.4 * packWindStrength);
    var slope = vec2f(0.0);
    for (var i = 0; i < 3; i++) {
        let seed = f32(i) * 17.3;
        let offset = vec2f(time * 0.02 + seed, seed * 0.3);
        let lean = pack_valueNoiseSlope(world * 0.08 + offset).yz;
        let source = world + lean * 9.0;
        let away = world - source;
        let radius = length(away);
        let ring = sin(radius * 3.5 - time * 4.2 + seed)
            * exp(-radius * 0.35);
        if (radius > 0.001) {
            slope += normalize(away) * (ring * height * 3.5);
        }
    }
    return slope;
}

fn bloxdLiquidLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(s, l);
    let n = normalize(l.normal);
    if (n.y >= 0.5 && bloxdLit()) {
        let world = bloxdWorldPosition(l.position).xz;
        let time = bloxdSeconds() % 3600.0;
        let ring = pack_rings(world, time);
        let rippled = normalize(vec3f(n.x + ring.x, n.y, n.z + ring.y));
        out.colour *= 0.82 + 0.36 * rippled.y;
    }
    return out;
}
```

**Настройка.** `radius·3.5` — длина волны кольца в блоках (≈1.8); `time·4.2` — скорость расширения (≈0.7 кольца/с); `exp(−radius·0.35)` гасит кольцо к ~10 блокам. Сид `f32(i)·17.3` разбрасывает фазы трёх источников.

**Производительность.** Один цикл из трёх итераций, внутри один наклон шума: примерно стоимость варпа из W2. Если придётся — гейтите по расстоянию.

## W6. Собственное небо, которое отражает вода

**Что даёт.** Цвет отражения, вычисляемый из трёх констант и солнца, — зенит вверху, горизонт понизу, ночь после темноты, тёплая полоса на закате и свечение вокруг солнца, — куда дешевле вызова `bloxdSky()` на фрагмент и настраивается независимо от неба игры.

**Математический принцип.** Высота отражённого луча `direction.y` (зажатая в 0–1, затем `pow ·0.6`, чтобы взвесить полосу горизонта шире) смешивает горизонт с зенитом. Закатная доля приходит из высоты солнца — `golden(height)` достигает пика чуть выше горизонта, — а двухчленное свечение (`pow(d, 8)·0.45 + pow(d, 64)·0.6`) приближает широкий ореол плюс яркое ядро вокруг `dot(direction, sun)`.

```wgsl
const packSkyZenith = vec3f(0.24, 0.47, 0.88);
const packSkyHorizon = vec3f(0.77, 0.81, 0.97);
const packNightSky = vec3f(0.12, 0.1, 0.2);
const packSunTint = vec3f(1.0, 0.88, 0.68);    // sun high
const packSunsetTint = vec3f(1.0, 0.5, 0.22);  // sun at the horizon

fn pack_hasSun(sun: vec3f) -> bool {
    return dot(sun, sun) > 0.25;
}
// Most golden just above the horizon.
fn pack_golden(height: f32) -> f32 {
    let rising = smoothstep(-0.14, 0.02, height);
    return rising * (1.0 - smoothstep(0.04, 0.45, height)) * 1.2;
}
fn pack_sunColour(height: f32) -> vec3f {
    return mix(packSunTint, packSunsetTint, pack_golden(height));
}
// 1 in full daylight, 0 at night; worlds without a sun count as day.
fn pack_dayBySun(sun: vec3f) -> f32 {
    if (!pack_hasSun(sun)) {
        return 1.0;
    }
    return smoothstep(-0.08, 0.18, sun.y);
}

// The sky colour a reflected ray sees. `day` is pack_dayBySun(sun).
fn pack_skyColour(direction: vec3f, sun: vec3f, day: f32) -> vec3f {
    let zenith = mix(packNightSky, packSkyZenith, day);
    var sunset = 0.0;
    if (pack_hasSun(sun)) {
        sunset = pack_golden(sun.y) * 0.6;
    }
    let horizon = mix(mix(packNightSky, packSkyHorizon, day),
        packSunsetTint, sunset);
    let up = pow(clamp(direction.y, 0.0, 1.0), 0.6);
    var colour = mix(horizon, zenith, up);
    if (pack_hasSun(sun)) {
        let toSun = max(dot(direction, sun), 0.0);
        let glow = pow(toSun, 8.0) * 0.45 + pow(toSun, 64.0) * 0.6;
        colour = colour + pack_sunColour(sun.y) * (glow * day);
    }
    return colour;
}

fn bloxdLiquidLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(s, l);
    let n = normalize(l.normal);
    if (n.y >= 0.5) {
        let toEye = normalize(bloxdEyePosition() - l.position);
        let mirrored = reflect(-toEye, n);
        let sun = bloxdSunDirection();
        let day = pack_dayBySun(sun);
        // Fresnel (Schlick): water mirrors more at grazing angles.
        let cosTheta = clamp(abs(dot(n, toEye)), 0.0, 1.0);
        let fresnel = 0.02 + 0.98 * pow(1.0 - cosTheta, 5.0);
        let sky = pack_skyColour(mirrored, sun, day)
            * mix(0.2, 1.0, l.skyLight);
        out.colour = mix(out.colour, sky, clamp(fresnel * 0.6, 0.0, 1.0));
    }
    return out;
}
```

**Когда предпочесть `bloxdSky()`.** Настоящая функция следует фактическому небу игры (включая его перекраску другим паком); собственное небо выше дешевле, стабильно и позволяет настроению воды отличаться от настроения неба. Оба — *цветовые* отражения: ни одно не может отзеркалить террейн, игроков или облака; цвета сцены сэмплить нечем. Скажите это вместе с нами: **никакого SSR**.

**Два дневных сигнала, две роли.** Заметьте: небо выше — и каждый эффект мира-зеркала ниже по течению (цвет бликов, свечение гребней, цвет белых барашков и пены) — работает на `dayBySun(sun)`, **высоте солнца**, тогда как пайплайн освещения ([Рецепты освещения L1](lighting.md)) работает на `daylight(light)`, **яркости цвета неба**. Референс говорит об этом прямо ("Sky, glints, glow and foam here go by the sun, not daylight()"). Правило:

- **`daylight()`** отвечает "насколько светел мир этого фрагмента" — читает `skyLightColour`, поэтому темнеет в тени, следует за кастомными небесами и работает даже в мирах без солнца. Всё, что *освещает* — грейд, свет блоков, спилл — хочет именно этого.
- **`dayBySun()`** отвечает "где солнце на небе" — оно одинаково для каждого фрагмента, ведь отражение описывает *сцену, которую видит зеркало*, а не собственный свет фрагмента. Пруд, наполовину лежащий в тени, не должен отражать два разных неба; его небо, блики и цвет пены следуют одному солнцу.
- Встречаются они только в **видимости**: `skyLight` фрагмента по-прежнему решает, показывается ли эффект (`mix(0.2, 1.0, skyLight)` на отражённом небе, `open` на глянце) — зеркало темнеет в тени, но никогда *не меняет сцену*.

**Настройка.** Три константы неба — из референсного пака, а не игры, — подгоните их под свои рецепты неба ([Рецепты неба, солнца и луны](sky.md)) или сознательно сместите (более холодная вода под тёплым небом читается как «глубина»). `pow(direction.y, 0.6)` расширяет полосу горизонта; 0.45–0.8.

## W7. Солнечные и лунные блики

**Что даёт.** Яркая дорожка, где солнце (а ночью луна) отражается от рябящей поверхности: **острый лепесток** на наклонённых нормалях и **мягкий лепесток** вокруг него — плюс передача день/ночь, тинты и ограничение высоты, благодаря которым блик сохраняет свой цвет, пока солнце поднимается.

**Математический принцип.** Спекуляр по полувектору на *рябой* нормали: `facing = dot(rippled, normalize(toEye + toLight))`, затем `pow(facing, 400)·8` (острый) + `pow(facing, 48)·0.2` (мягкий). Луна стоит ровно напротив солнца (`-sun` — движок помещает её именно туда), и её блик — доля (`MOON_GLINT`) в собственном цвете. Референс ограничивает высоту оценки *тинта* величиной `GLINT_SUN_HEIGHT`, чтобы низкие солнца золотились, а вся дорожка не превращалась в оранжевую в полдень; свет блика выше 1 смешивается к белому, а не грейдится в золото.

```wgsl
const packSkyZenith = vec3f(0.24, 0.47, 0.88);
const packSunTint = vec3f(1.0, 0.88, 0.68);    // sun high
const packSunsetTint = vec3f(1.0, 0.5, 0.22);  // sun at the horizon

fn pack_hasSun(sun: vec3f) -> bool {
    return dot(sun, sun) > 0.25;
}
fn pack_golden(height: f32) -> f32 {
    let rising = smoothstep(-0.14, 0.02, height);
    return rising * (1.0 - smoothstep(0.04, 0.45, height)) * 1.2;
}
fn pack_sunColour(height: f32) -> vec3f {
    return mix(packSunTint, packSunsetTint, pack_golden(height));
}
// 1 in full daylight, 0 at night; worlds without a sun count as day.
fn pack_dayBySun(sun: vec3f) -> f32 {
    if (!pack_hasSun(sun)) {
        return 1.0;
    }
    return smoothstep(-0.08, 0.18, sun.y);
}

const packSunGlint = 0.5;             // sharp+soft lobe strength
const packGlintSunHeight = 0.16;      // sun tint caps here
const packMoonGlint = 0.5;            // moon glint share of the sun's
const packMoonGlintColour = vec3f(0.65, 0.78, 1.0);

// The glint from a light the view mirrors towards: sharp on the rippled
// surface, a soft one around it.
fn pack_glintsTowards(mirrored: vec3f, toLight: vec3f) -> f32 {
    let along = max(dot(mirrored, toLight), 0.0);
    let sharp = pow(along, 400.0) * 8.0 * packSunGlint;
    return sharp + pow(along, 48.0) * 0.2 * packSunGlint;
}

fn bloxdLiquidLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(s, l);
    let n = normalize(l.normal);
    let top = n.y >= 0.5;
    if (!top || !bloxdLit()) {
        return out;
    }
    // A placeholder ripple normal (swap in W4's in the full system).
    let rippled = n;
    let toEye = normalize(bloxdEyePosition() - l.position);
    let mirrored = reflect(-toEye, rippled);
    let sun = bloxdSunDirection();
    if (!pack_hasSun(sun)) {
        return out;
    }
    let day = pack_dayBySun(sun);
    let reaching = l.skyLight;   // and sunlit, with real shadows (W12)
    let moonward = dot(mirrored, sun) < 0.0;
    let toLight = select(sun, -sun, moonward);
    let glint = pack_glintsTowards(mirrored, toLight);
    let sunTint = pack_sunColour(min(sun.y, packGlintSunHeight));
    let byDay = sunTint * (glint * day * reaching);
    let byNight = packMoonGlintColour
        * (glint * packMoonGlint * (1.0 - day) * reaching);
    out.colour = out.colour + select(byDay, byNight, moonward);
    // Light well past 1 turns white, not graded gold.
    let brightest = max(out.colour.r, max(out.colour.g, out.colour.b));
    out.colour = mix(out.colour, vec3f(brightest),
        clamp(brightest - 1.0, 0.0, 1.0));
    return out;
}
```

**Настройка.** Экспонента 400 ≈ солнце в несколько градусов поперёк на мягко наклонённой воде; снижайте её (240–300) при более сильном наклоне волн, иначе дорожка разлетается. Острое усиление `·8` — это то, что делает бликом, а не свечением; сочетайте его с мягким лепестком `0.2`. `packMoonGlint` 0.3–0.8.

**Ошибки и исправления.** Блик выживает в пещерах/ночью на полную силу: вы пропустили `reaching` (небесный свет × тень). Весь пруд загорается в полдень: лепесток `pow(along, 48)` слишком широк — уроните его усиление до 0.1. Золотая дорожка в полдень: вы передали в `pack_sunColour` неограниченный `sun.y`.

## W8. Искры и блики на фиксированных текселях

**Что даёт.** Искристая дорожка низкого солнца на воде: загорается лишь **фиксированная доля текселей** (выбранная стабильным в мире хешем, поэтому они не ползают при движении камеры), остальная часть солнечной дорожки остаётся водой — плюс блёстки вблизи от дрейфующих пиков шума.

**Математический принцип.** Складываются три идеи. (1) **Идентичность текселя**: тексельная сетка грани насчитывает 8 текселей на блок (`BLOCK_TEXELS`); `floor(position·8 − normal·0.5)` — тексель *прямо внутри грани* (`−normal·0.5` не даёт приграничным пикселям прыгать между хешами двух текселей), а прибавка `renderOffset·8` делает его стабильным в мире. (2) **3D-хеш** (PCG3D, см. [Математический инструментарий](math.md)) превращает координату текселя в случайные значения; `step(1 − share, random)` выбирает разрежённых победителей. (3) **Полувектор на рябой нормали** решает, смотрит ли тексель-победитель на свет; вычисление в **центре текселя** заставляет весь тексель включаться и выключаться как единое целое — именно это читается как «бликающие тексели», а не мерцание.

Сам центр текселя — привязанная к сетке позиция, спроецированная обратно на плоскость грани: `centre − normal·dot(centre − position, normal)`.

```wgsl
fn pack_hash2(cell: vec2f) -> f32 {
    var p3 = fract(cell.xyx * 0.1031);
    p3 = p3 + dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
}
fn pack_valueNoise(position: vec2f) -> f32 {
    let i = floor(position);
    let f = fract(position);
    let w = f * f * (3.0 - 2.0 * f);
    let a = pack_hash2(i);
    let b = pack_hash2(i + vec2f(1.0, 0.0));
    let c = pack_hash2(i + vec2f(0.0, 1.0));
    let d = pack_hash2(i + vec2f(1.0, 1.0));
    return mix(mix(a, b, w.x), mix(c, d, w.x), w.y);
}
// PCG3D (Jarzynski & Olano, "Hash Functions for GPU Rendering"):
// three random values per whole-number cell.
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
fn pack_hasSun(sun: vec3f) -> bool { return dot(sun, sun) > 0.25; }

const packTexelGlints = 0.24;       // lit-texel brightness
const packTexelGlintShare = 0.3;    // share of texels that can light up
const packTexelGlintFocus = 450.0;  // lower is wider
const packGlintSunHeight = 0.16;

// Glitter: two drifting noise layers whose rare highest peaks light up,
// twinkling in place. Close-range garnish for the glint.
fn pack_sparkle(world: vec2f, time: f32) -> f32 {
    let x = world.x;
    let z = world.y;
    let turned = vec2f(x * 0.8 - z * 0.6, x * 0.6 + z * 0.8);
    let a = pack_valueNoise(turned * 3.75 + vec2f(time * 1.6, -time * 1.0));
    let b = pack_valueNoise(world * 6.875 + vec2f(-time * 1.2, time * 1.8) + 31.0);
    return smoothstep(0.70, 0.88, a * 0.55 + b * 0.45);
}

// x = the glint (sparse texels), y = a wide sheen that ignores the ripples.
fn pack_texelGlint(rippled: vec3f, normal: vec3f, toEye: vec3f, texel: vec3i)
    -> vec2f {
    let sun = bloxdSunDirection();
    if (!pack_hasSun(sun)) {
        return vec2f(0.0);
    }
    let moon = sun.y < 0.0;
    let halfway = toEye + select(sun, -sun, moon);
    let invLength = 1.0 / max(length(halfway), 1e-4);
    let facing = saturate(dot(rippled, halfway) * invLength);
    let random = pack_hashCell(texel + vec3i(5, 0, 37)).x;
    let sparse = step(1.0 - packTexelGlintShare, random);
    let sunUp = smoothstep(0.0, 0.25, min(sun.y, packGlintSunHeight));
    let up = select(sunUp, smoothstep(0.0, 0.25, -sun.y) * 0.5, moon);
    let glint = pow(facing, packTexelGlintFocus) * sparse;
    let sheen = pow(saturate(dot(normal, halfway) * invLength), 28.0);
    return vec2f(glint, sheen) * up;
}

const packBlockTexels = 8.0;   // texels along a block's texture

fn bloxdLiquidLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(s, l);
    let n = normalize(l.normal);
    if (n.y < 0.5 || !bloxdLit()) {
        return out;
    }
    // The texel just inside the face, in world texel coordinates.
    let inside = floor(l.position * packBlockTexels - n * 0.5);
    let texel = vec3i(inside) + bloxdRenderOffset() * i32(packBlockTexels);
    // (Swap in W4's rippled normal in the full system.)
    let toEye = normalize(bloxdEyePosition() - l.position);
    let g = pack_texelGlint(n, n, toEye, texel);
    let open = smoothstep(0.45, 0.98, l.skyLight);
    out.colour += vec3f(1.0, 0.92, 1.0) * (g.x * packTexelGlints) * open;
    return out;
}
```

**Настройка.** `packTexelGlintShare` 0.15–0.5: ниже 0.15 дорожка темнеет, выше 0.5 превращается в пятно. `packTexelGlintFocus` 300–700 обратно следует наклону волн. Смещение `+31.0` во втором шуме искр развязывает хеши двух слоёв; поворот (`turned`) не даёт им выровняться.

**Ошибки и исправления.** Блики ползают или меняются при движении камеры: вы хешировали *render*-координаты текселей без прибавки `bloxdRenderOffset()·8`. Блики мерцают попиксельно внутри одного текселя: вы вычислили `facing` в позиции фрагмента, а не в центре текселя. Искры повсюду в полдень: работу делает порог `smoothstep(0.70, 0.88, …)` — поднимите его.

## W9. Свечение гребней, барашки и дрейфующая пена

**Что даёт.** Три слоя «здесь белая сама вода»: солнечный свет *сквозь* верхушки волн (бирюзовое свечение), барашки на высоких гребнях rough и бледные пятна дрейфующей пены — всем управляют слои из W3, поэтому всё лежит ровно там, где волны.

**Математический принцип.** Каждое — один `smoothstep` по взвешенной смеси значений слоёв. Свечение гребня завязано только на высоту зыби. Барашки смешивают swell + chop + rough (`0.62 / 0.48 / 0.22`) — высоте шапки нужна *энергия от нескольких слоёв*, вот почему шапки приходят пятнами, — плюс более яркий короткоживущий член всплеска. Дрейфующая пена смешивает drift + chop + |swell| и масштабируется силой ветра; всё гейтится небесным светом, поэтому ничего не выживает в помещениях и ночью без модуляции (дневную яркость они всё же подмешивают через `mix(0.4, 1.05, day)`).

```wgsl
const packWhitecapStrength = 0.08;
const packCrestGlowStrength = 0.5;
const packDriftFoamStrength = 0.32;
const packWindStrength = 0.66;

// layers: the W3 struct. swell = layers.waves.x, chop = layers.chop.x, rough =
// layers.rough, drift = layers.drift.x. Returns foam to mix over the colour.
fn pack_foamLayers(layers: vec4f, day: f32, skyLight: f32) -> vec3f {
    let swell = layers.x;
    let chop = layers.y;
    let rough = layers.z;
    let drift = layers.w;

    // Sunlight shining through the tops of the waves.
    let crest = smoothstep(0.15, 0.95, swell);
    var shaded = vec3f(0.04, 0.30, 0.32)
        * (crest * packCrestGlowStrength * 0.35 * day * skyLight);

    // Whitecaps on tall crests, gathered where ripples are roughest,
    // and bright splashes.
    let gusts = 0.55 + 0.55 * rough;
    let caps = smoothstep(0.72, 0.96,
        swell * 0.62 + chop * 0.48 + rough * 0.22);
    let splash = smoothstep(0.88, 0.99, swell * 0.5 + chop * 0.7) * gusts;
    let foam = vec3f(0.60, 0.95, 1.0) * mix(0.40, 1.05, day);
    shaded = mix(shaded, foam, caps * packWhitecapStrength * skyLight);
    shaded = shaded + foam * (splash * 0.45 * packWhitecapStrength * skyLight);

    // Drift foam: pale blotches from the drift layer, with the chop's grain.
    let gathered = drift * 0.5 + chop * 0.35 + abs(swell) * 0.4;
    let driftFoam = smoothstep(0.55, 0.9, gathered) * packWindStrength;
    let pale = vec3f(0.62, 0.80, 1.0) * mix(0.5, 1.05, day);
    return mix(shaded, pale,
        driftFoam * packDriftFoamStrength * skyLight * 0.7);
}

fn bloxdLiquidLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(s, l);
    if (normalize(l.normal).y >= 0.5 && bloxdLit()) {
        // Stand-in layer values; feed W3's pack_layers here.
        let layers = vec4f(0.0);
        let sun = bloxdSunDirection();
        let day = select(1.0, smoothstep(-0.08, 0.18, sun.y),
            dot(sun, sun) > 0.25);
        out.colour += pack_foamLayers(layers, day, l.skyLight);
    }
    return out;
}
```

**Настройка.** `packWhitecapStrength` 0.08 сознательно деликатна — 0.2 читается как шторм; сочетайте её с поднятым `packWindStrength`. Бирюзовый `vec3f(0.04, 0.30, 0.32)` свечения гребней — бирюзовый *потому*, что имитирует свет сквозь толщу воды; белый тинт читался бы как пена.

**Ошибки и исправления.** Целое озеро равномерно в пене: порог шапок опустился ниже диапазона вашей смеси слоёв — перецентрируйте `smoothstep(0.72, 0.96, …)` на то, чего реально достигает `swell·0.62 + chop·0.48 + rough·0.22` (один раз выведите это в цвет). Пена в помещениях: пропущен гейт `skyLight`.

## W10. Глубина: поглощение, непрозрачность и строгий нижний предел

**Что даёт.** Вода, темнеющая и становящаяся непрозрачной над настоящим дном: мелкие отмели остаются зелёно-бирюзовыми, глубокие центры уходят в синеву — на жидкостном чтении глубины. Там, где `BLOXD_SCENE_DEPTH` нет (в террейн-подобных вариантах его не бывает никогда), константная предполагаемая глубина сохраняет тот же путь кода.

**Математический принцип.** Поглощение Бера–Ламберта `1 − exp(−thickness·k)`: доля «глубокого» тинта растёт вместе с тем, сквозь сколько воды смотрит глаз. Толщина приходит из `bloxdOpaqueBehind()`: для верхней грани это спад до дна (`position.y − behind.position.y`); для боковой — оставшаяся дистанция вдоль луча глаза (`behind.distance − distance(eye, position)`); промах (`behind.hit == false`, позади небо) откатывается к большой константе. Собственное угловое затенение игры (её вершинная AO на воде) выживает делением на цвет воды по умолчанию: `surface.colour / DEFAULT_WATER` оставляет чистый член затенения, на который можно умножать свои тинты. Непрозрачность растёт с глубиной (между двумя альфами) и — сознательно *не* по френелю — равномерно к скользящим углам, а strict-игры никогда не получают воду прозрачнее собственной альфы движка.

```wgsl
const packDefaultWater = vec3f(0.5, 0.5, 0.8); // the game's water colour
const packShallowTint = vec3f(0.2, 0.7, 0.72);
const packDeepTint = vec3f(0.07, 0.2, 0.58);
const packDeepening = 0.2;       // per block: 18% deep at 1 block
const packShallowAlpha = 0.45;   // opacity head-on, shallow
const packDeepAlpha = 0.82;      // and deep
const packAlphaFade = 0.6;       // one to the other per block
const packGrazingAlpha = 0.5;    // grazing: this far towards opaque

fn bloxdLiquidSurface(s: BloxdSurfaceIn) -> BloxdSurface {
    var out = bloxdDefaultSurface(s);
    if (s.flags.emissive) {
        return out;   // lava and other glowing liquids: leave them alone
    }
    let normal = normalize(s.normal);
    let top = normal.y >= 0.5;
    let eye = bloxdEyePosition();

    // How much water the eye looks through.
    #ifdef BLOXD_SCENE_DEPTH
    let behind = bloxdOpaqueBehind();
    let through = behind.distance - length(eye - s.position);
    let depth = select(through, s.position.y - behind.position.y, top);
    let thickness = select(64.0, max(depth, 0.0), behind.hit);
    #else
    const packAssumedDepth = 3.0;   // blocks, everywhere
    let thickness = packAssumedDepth;
    #endif

    // Deeper water is bluer; keep the game's corner shading.
    let deep = 1.0 - exp(-thickness * packDeepening);
    let corner = s.colour / packDefaultWater;
    out.colour = mix(packShallowTint, packDeepTint, deep) * corner;

    // More opaque when deeper, and evenly towards grazing (not by fresnel).
    #ifdef BLOXD_ALPHA
    let toEye = normalize(eye - s.position);
    let grazing = 1.0 - saturate(abs(dot(normal, toEye)));
    var alpha = mix(packShallowAlpha, packDeepAlpha,
        1.0 - exp(-thickness * packAlphaFade));
    alpha = mix(alpha, 1.0, grazing * packGrazingAlpha);
    #ifdef BLOXD_STRICT
    // Strict games: never easier to see through than the game's water.
    alpha = max(alpha, s.alpha);
    #endif
    out.alpha = clamp(alpha, 0.0, 1.0);
    #endif
    return out;
}
```

**Полный стек непрозрачности, в порядке референса.** Листинг выше показывает ядро глубины; поставляемый `bloxdLiquidSurface` собирает пять слагаемых, по одному на фичу, в одном месте: тело глубины (`SHALLOW_ALPHA`→`DEEP_ALPHA` по толщине) → равномерное скользящее смешение → при `SPARKLES` фиксированные тексели **прибавляют** непрозрачность (`+ glint.x · TEXEL_GLINT · TEXEL_GLINT_ALPHA` — сверкающие тексели читаются как свет, лежащий *на* поверхности, а не наклейка под ней, W8) → при `BLOXD_SCENE_DEPTH` прибрежная пена берёт **max** (`max(alpha, foam · FOAM_OPACITY)` — пена никогда не просвечивает, W11) → и лишь затем strict-пол и clamp. Сначала сложение, затем max, никаких вложенных mix: каждая фича вносит ровно одно слагаемое и отключается, не затрагивая остальные.

**Ограничения.** `bloxdOpaqueBehind()` вызывается только из surface-/light-хуков и только там, где определён `BLOXD_SCENE_DEPTH` — всегда в жидкостных вариантах, никогда в террейне. Другого буфера глубины нет: ни мягких теней террейна на террейн, ни глубины резкости из него не получится.

**Настройка.** `packDeepening` 0.15–0.35 (0.2 ≈ 63% глубины на 5 блоках). Две альфы обязаны стоять по обе стороны от игровых, иначе строгий нижний предел делает одну из них ложью; проверьте `s.alpha` в игре. `packGrazingAlpha` существует потому, что непрозрачность по френелю превращает дальнюю воду в зеркало — равномерный член для скользящих углов читается больше как вода.

**Ошибки и исправления.** Вода чёрная над дном: вы использовали `through` (дистанцию) там, где верхней грани нужен вертикальный спад — оставьте `select`. Берега без пены выглядят нормально, но берега *под* нависаниями вспыхивают глубиной: `behind.position` там — нижняя сторона нависания; это обрабатывает затухание по глубине из W11.

## W11. Прибрежная пена

**Что даёт.** Полоса пузырьков, обнимающая кромку воды, — повторяющая *форму берега*, накатывающая внутрь и наружу, с собственным зерном и циклом пузырьков у каждого текселя — без какой-либо информации о береге, кроме `bloxdOpaqueBehind()`.

**Математический принцип.** Луч глаза сквозь водяной тексель попадает в непрозрачную поверхность позади него: **бок** блока (на целом x или z), **верх** берега (целое y, чуть ниже воды) или дно. Классификация, что именно это (целочисленные смещения `abs(behind − round(behind)) < 0.05`, с нормалью задней грани, разрывающей ничьи), говорит, где находится плоскость берега; расстояние текселя до этой плоскости, **сжатое вдоль луча взгляда** (`gap = reach · max(along/across, 1)`), — это береговая дистанция, которую глаз реально видит. Полоса `smoothstep` по этому зазору и есть пена; она гаснет там, где лучу пришлось бы тянуться *под* берег (член `deepest`), накатывает синусоидой, чья фаза движется вдоль берега, а каждый тексель джиттерит свою досягаемость фиксированным хешем (`grain`) плюс медленной синусоидой пузырьков. Высота волн подталкивает кромку, поэтому пена дышит вместе с зыбью.

```wgsl
// (pack_hashCell as in W8; pack_valueNoiseSlope's family not needed here)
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
// 0-1 through a cycle that runs a whole number of times an hour, so the
// timer's hourly wrap never jumps (bloxdSeconds() wraps at 3600 s).
fn pack_hourCycle(cyclesPerHour: f32, offset: f32) -> f32 {
    let hour = (bloxdSeconds() % 3600.0) / 3600.0;
    return fract(hour * floor(cyclesPerHour) + offset);
}

const packBlockTexels = 8.0;
const packFoamWidth = 0.7;        // blocks out from the shore
const packFoamSolid = 0.45;       // solid this share, then fading
const packFoamGrain = 0.3;        // each texel's reach varies by
const packFoamBubble = 0.08;      // and swings by, each 7.5-15 s
const packFoamLap = 0.15;         // share of width it laps by
const packFoamLapSeconds = 7.0;   // every this many seconds
const packShoreDepth = 0.8;       // bank depth where foam is gone

// Foam on a top texel, by how far its centre is from the shore its eye ray
// meets under water. Models never sit on whole blocks, so get none.
fn pack_shoreFoam(centre: vec3f, behind: vec3f, behindNormal: vec3f,
    waveHeight: f32, texel: vec3i) -> f32 {
    let view = normalize(centre - bloxdEyePosition());
    if (view.y >= 0.0) {
        return 0.0;
    }

    // What's behind is a side at a whole x or z, or the bank's top at a
    // whole y; its facing, unreliable at edges, only breaks ties.
    let below = centre.y - behind.y;
    let off = abs(behind - round(behind));
    let facing = abs(behindNormal);
    let sideX = off.x < 0.05;
    let sideZ = off.z < 0.05;
    let level = off.y < 0.05;
    let bank = level && below < 0.3;
    let side = (sideX || sideZ) && (!level || max(facing.x, facing.z) > 0.9);
    if (!bank && !side) {
        return 0.0;
    }

    // The side's plane; for the bank's top, its edge's: the nearer of the
    // whole x and z.
    let alongX = select(sideX && (!sideZ || facing.x >= facing.z),
        off.x <= off.z, bank);
    let reach = select(abs(centre.z - round(behind.z)),
        abs(centre.x - round(behind.x)), alongX);
    let across = max(select(abs(view.z), abs(view.x), alongX), 1e-4);
    let along = select(abs(view.x), abs(view.z), alongX);
    let gap = reach * max(along / across, 1.0);

    // Fades by how deep the ray from the texel's far side meets the side,
    // gone by packShoreDepth, so no ray reaches under the bank to the floor.
    let deepest = (reach + 0.5 / packBlockTexels) * -view.y / across;
    let shown = saturate(1.0 - deepest / packShoreDepth);

    // The band laps in and out, a little later further along the shore, and
    // each texel's reach has a fixed grain and bubbles on their own cycles.
    let random = pack_hashCell(texel + vec3i(0, 77, 0));
    let world = (vec3f(texel) + 0.5) / packBlockTexels;
    let lapCycle = pack_hourCycle(3600.0 / packFoamLapSeconds, 0.0);
    let lap = 1.0
        + packFoamLap * sin(bloxdTau * lapCycle + (world.x + world.z) * 0.6);
    let band = packFoamWidth * lap;
    let bubbleCycle = pack_hourCycle(240.0 + random.y * 240.0, random.z);
    let bubble = sin(bloxdTau * bubbleCycle);
    let edge = gap + (random.x - 0.5) * packFoamGrain + bubble * packFoamBubble
        - waveHeight * 0.05;
    return (1.0 - smoothstep(band * packFoamSolid, band, edge)) * shown;
}

// Wiring it in (surface hook; the light hook mixes FOAM_COLOUR by water.foam).
const packFoamOpacity = 0.9;
const packFoamColour = vec3f(0.93, 0.97, 1.0);
var<private> packFoam: f32 = 0.0;

fn bloxdLiquidSurface(s: BloxdSurfaceIn) -> BloxdSurface {
    var out = bloxdDefaultSurface(s);
    #ifdef BLOXD_SCENE_DEPTH
    if (!s.flags.emissive && normalize(s.normal).y >= 0.5) {
        let behind = bloxdOpaqueBehind();
        if (behind.hit) {
            // The facing of what's behind, from its slope across the screen.
            // Sign-independent: only abs() is ever used (see the note below).
            let across = cross(dpdx(behind.position), dpdy(behind.position));
            let behindNormal = across / max(length(across), 1e-12);
            let normal = normalize(s.normal);
            let centre = s.position;   // (the texel centre: see W8)
            let inside = floor(s.position * packBlockTexels - normal * 0.5);
            let texel = vec3i(inside)
                + bloxdRenderOffset() * i32(packBlockTexels);
            packFoam = pack_shoreFoam(centre, behind.position, behindNormal,
                0.0, texel);
            #ifdef BLOXD_ALPHA
            out.alpha = clamp(max(out.alpha,
                packFoam * packFoamOpacity), 0.0, 1.0);
            #endif
        }
    }
    #endif
    return out;
}
```

**Подводный камень с нормалью из производных.** `cross(dpdx(p), dpdy(p))` восстанавливает нормаль задней грани — но анализатор движка **переворачивает `dpdy`** (экранный y направлен вниз), поэтому векторное произведение может указывать внутрь грани, а не наружу. Референсный пак использует только его *абсолютное* значение (разрыв ничьих при классификации). Если нужно знаковое направление, разверните его через `select(n, -n, dot(n, vec3f(0.0, 1.0, 0.0)) < 0.0)` на геометрии с известным верхом — или не делайте этого: `abs()` честно служил референсу. Также вычисляйте это **до любого раннего `return`**, включая эмиссивный: производные читают значения соседних пикселей, и вызов-хелпер, вышедший раньше вычисления `behind`, оставляет общую производную квада мусором.

**Почему `hourCycle`?** `bloxdSeconds()` заворачивается на 3600. Синусоида наката, привязанная к сырым секундам, раз в час прыгает; привязка к `fract(hour · floor(cyclesPerHour))` прокручивает *ровно* целое число циклов в час, поэтому заворот незаметен. (Паттерн и альтернативы: [Математический инструментарий](math.md).)

**Настройка.** `packFoamWidth` 0.4–1.5 блока; `packFoamSolid` 0.3–0.6 формует кромку (плотное ядро, быстрое затухание). `packFoamGrain` 0.3 означает, что досягаемость текселя варьируется на ±0.15 блока — поднимайте для каменистых берегов. Меньший `packShoreDepth` (0.5) стягивает пену с крутых берегов.

**Ошибки и исправления.** Пена следует за *камерой*, а не за берегом: вы использовали render-позиции для `centre`, но мировые тексели для хеша — смешение систем отсчёта, и берег шатается; будьте последовательны (render-позиции для геометрии, мировые тексели для хешей — рабочая смесь). Пена под лодками/игроками: они модели — `behind` это террейн позади них, поэтому пена просвечивает; приемлемо. Пена кольцами вокруг островов равномерной ширины: в этом и смысл — *полоса* равномерна, её зерно нет; поднимите `packFoamGrain`/`packFoamBubble`.

## W12. Передача surface → light

**Что даёт.** Весь анализ хука поверхности — слои, рябая нормаль, толщина, пена, блики — доставляется light-хуку, который выполняется после него **в том же фрагменте**, без перевычисления чего-либо.

**Математический принцип.** Оба хука вшиты в один и тот же фрагментный шейдер: хук поверхности в середине шейдера (до смешения тумана), light-хук в конце ([Как движок вызывает хуки](../internals/hook-invocation.md)). Поэтому `var<private>` в области видимости модуля (в WGSL инициализированный нулём), записанный хуком поверхности, читаем light-хуком того же фрагмента. Условные поля (`#ifdef`) внутри структуры позволяют strict- и feature-off-вариантам компилироваться.

```wgsl
// ---- helpers: hash + noise (W1), layers + normal (W3-W4) ----
fn pack_hash2(cell: vec2f) -> f32 {
    var p3 = fract(cell.xyx * 0.1031);
    p3 = p3 + dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
}
fn pack_valueNoiseSlope(position: vec2f) -> vec3f {
    let i = floor(position);
    let f = fract(position);
    let w = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
    let dw = 30.0 * f * f * (f * (f - 2.0) + 1.0);
    let a = pack_hash2(i);
    let b = pack_hash2(i + vec2f(1.0, 0.0));
    let c = pack_hash2(i + vec2f(0.0, 1.0));
    let d = pack_hash2(i + vec2f(1.0, 1.0));
    let k = a - b - c + d;
    let value = a + (b - a) * w.x + (c - a) * w.y + k * w.x * w.y;
    return vec3f(value, dw * vec2f(b - a + k * w.y, c - a + k * w.x));
}
// PCG3D, for the shore foam's per-texel random.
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

const packWindAngle = 45.0;
const packFlowSpeed = 1.5;
const packWaveSpeed = 0.65;
const packChopFlow = 0.5;
const packWaveTilt = 0.06;
const packDriftTilt = 0.09;
const packChopTilt = 0.018;
const packFoamWidth = 0.7;
const packFoamSolid = 0.45;
const packFoamGrain = 0.3;
const packFoamBubble = 0.08;
const packFoamLap = 0.15;
const packFoamLapSeconds = 7.0;
const packShoreDepth = 0.8;

struct PackWaterLayers {
    waves: vec3f,
    rough: f32,
    drift: vec3f,
    chop: vec3f,
}
fn pack_layers(world: vec2f, time: f32) -> PackWaterLayers {
    let wind = vec2f(cos(radians(packWindAngle)), sin(radians(packWindAngle)));
    let rough = pack_valueNoiseSlope(world * 0.07
        + vec2f(time * 0.03, -time * 0.02));
    let drift = pack_valueNoiseSlope(world * 0.55
        + vec2f(time * 0.15, -time * 0.11));
    let carried = world + wind * (packFlowSpeed * packChopFlow * time);
    let chop = pack_valueNoiseSlope(carried * 2.4
        + vec2f(time * 0.7, time * 0.45));
    let t = time * packWaveSpeed;
    let swirl = pack_valueNoiseSlope(world * 0.28 + vec2f(t * 0.035, t * 0.03)).yz;
    let warped = world + vec2f(-swirl.y, swirl.x) * 0.84 + wind * (t * 0.035);
    let flowing = warped + wind * (packFlowSpeed * time);
    let phase = dot(flowing, wind) * 1.4 + t * 1.35;
    let waves = vec3f(sin(phase) * 0.38, wind * (cos(phase) * 0.38 * 1.4));
    return PackWaterLayers(waves, rough.x,
        vec3f(drift.x, drift.yz * 0.55), vec3f(chop.x, chop.yz * 2.4));
}
fn pack_rippleNormal(normal: vec3f, layers: PackWaterLayers) -> vec3f {
    if (normal.y < 0.5) {
        return normal;
    }
    let gusts = 0.65 + 0.7 * layers.rough;
    let tilt = (layers.waves.yz * packWaveTilt + layers.chop.yz * packChopTilt)
        * gusts + layers.drift.yz * packDriftTilt;
    return normalize(vec3f(tilt.x, 1.0, tilt.y));
}
// Shore foam (W11, abridged: full version above).
fn pack_shoreFoam(centre: vec3f, behind: vec3f, behindNormal: vec3f,
    waveHeight: f32, texel: vec3i) -> f32 {
    let view = normalize(centre - bloxdEyePosition());
    if (view.y >= 0.0) {
        return 0.0;
    }
    let off = abs(behind - round(behind));
    let facing = abs(behindNormal);
    let sideX = off.x < 0.05;
    let sideZ = off.z < 0.05;
    let level = off.y < 0.05;
    let bank = level && (centre.y - behind.y) < 0.3;
    let side = (sideX || sideZ) && (!level || max(facing.x, facing.z) > 0.9);
    if (!bank && !side) {
        return 0.0;
    }
    let alongX = select(sideX && (!sideZ || facing.x >= facing.z),
        off.x <= off.z, bank);
    let reach = select(abs(centre.z - round(behind.z)),
        abs(centre.x - round(behind.x)), alongX);
    let across = max(select(abs(view.z), abs(view.x), alongX), 1e-4);
    let along = select(abs(view.x), abs(view.z), alongX);
    let gap = reach * max(along / across, 1.0);
    let deepest = (reach + 0.5 / 8.0) * -view.y / across;
    let shown = saturate(1.0 - deepest / packShoreDepth);
    let random = pack_hashCell(texel + vec3i(0, 77, 0));
    let lapCycle = pack_hourCycle(3600.0 / packFoamLapSeconds, 0.0);
    let band = packFoamWidth
        * (1.0 + packFoamLap * sin(bloxdTau * lapCycle));
    let bubbleCycle = pack_hourCycle(240.0 + random.y * 240.0, random.z);
    let edge = gap + (random.x - 0.5) * packFoamGrain
        + sin(bloxdTau * bubbleCycle) * packFoamBubble - waveHeight * 0.05;
    return (1.0 - smoothstep(band * packFoamSolid, band, edge)) * shown;
}

const packReflectivity = 0.6;

// What the surface hook leaves the light hook.
struct PackWaterSurface {
    layers: PackWaterLayers,
    centre: vec3f,    // of the fragment's texel
    toEye: vec3f,     // from there
    rippled: vec3f,   // the normal, tilted by the layers
    thickness: f32,   // of the water the eye looks through
    foam: f32,        // with BLOXD_SCENE_DEPTH, else 0
    sheen: f32,
}
var<private> packWater: PackWaterSurface;

const packBlockTexels = 8.0;

// The centre of the texel a point on a face is in, on the face's plane.
fn pack_texelCentre(position: vec3f, normal: vec3f) -> vec3f {
    let texel = floor(position * packBlockTexels - normal * 0.5);
    let centre = (texel + 0.5) / packBlockTexels;
    return centre - normal * dot(centre - position, normal);
}

fn bloxdLiquidSurface(s: BloxdSurfaceIn) -> BloxdSurface {
    var out = bloxdDefaultSurface(s);
    #ifdef BLOXD_SCENE_DEPTH
    // Before any return, as derivatives read neighbouring pixels: helper
    // invocations must reach this line too (see the W11 caveat).
    let behind = bloxdOpaqueBehind();
    let across = cross(dpdx(behind.position), dpdy(behind.position));
    let behindNormal = across / max(length(across), 1e-12);
    #endif
    if (s.flags.emissive) {
        return out;
    }
    let normal = normalize(s.normal);
    let top = normal.y >= 0.5;
    let centre = pack_texelCentre(s.position, normal);
    let world = centre + vec3f(bloxdRenderOffset());

    var layers = PackWaterLayers(vec3f(0.0), 0.0, vec3f(0.0), vec3f(0.0));
    if (top) {
        layers = pack_layers(world.xz, bloxdSeconds() % 3600.0);
    }
    let eye = bloxdEyePosition();
    #ifdef BLOXD_SCENE_DEPTH
    let through = behind.distance - length(eye - s.position);
    let depth = select(through, s.position.y - behind.position.y, top);
    let thickness = select(64.0, max(depth, 0.0), behind.hit);
    var foam = 0.0;
    if (top && behind.hit) {
        let inside = floor(s.position * packBlockTexels - normal * 0.5);
        let texel = vec3i(inside)
            + bloxdRenderOffset() * i32(packBlockTexels);
        foam = pack_shoreFoam(centre, behind.position, behindNormal,
            layers.waves.x, texel);
    }
    #else
    let thickness = 3.0;
    let foam = 0.0;
    #endif
    let toEye = normalize(eye - centre);
    let rippled = pack_rippleNormal(normal, layers);
    packWater = PackWaterSurface(layers, centre, toEye, rippled,
        thickness, foam, 0.0);
    out.colour = s.colour;
    #ifdef BLOXD_ALPHA
    out.alpha = mix(0.45, 0.82, 1.0 - exp(-thickness * 0.6));
    #ifdef BLOXD_SCENE_DEPTH
    out.alpha = clamp(max(out.alpha, foam * 0.9), 0.0, 1.0);
    #endif
    #endif
    return out;
}

const packFoamColour = vec3f(0.93, 0.97, 1.0);

fn bloxdLiquidLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight {
    if (l.flags.emissive) {
        // Glowing liquids (lava) light themselves: plain solid lighting.
        return bloxdDefaultLight(s, l);
    }
    var out = bloxdDefaultLight(s, l);
    // Almost fully fogged: the game's colour will do.
    if (1.0 - l.fogAlpha < 0.02) {
        return out;
    }
    // Only on faces seen from outside the water.
    if (dot(normalize(l.normal), packWater.toEye) > 0.0) {
        let n = packWater.rippled;
        let mirrored = reflect(-packWater.toEye, n);
        out.colour = out.colour * 0.9 + mirrored * 0.1 * packReflectivity;
        #ifdef BLOXD_SCENE_DEPTH
        out.colour = mix(out.colour, packFoamColour, packWater.foam);
        #endif
    }
    return out;
}
```

**Правила передачи.**
- Light-хук выполняется после хука поверхности *для того же фрагмента* — никогда не предполагайте это между фрагментами или отрисовками.
- `var<private>` стартует обнулённым: пак, в варианте которого нет хука поверхности (или который выходит раньше записи), всё равно читает здравые нули.
- Записывайте структуру **до** любого раннего выхода, иначе вызовы-хелперы соседних фрагментов могут отравить производные (подводный камень W11), а ваш собственный light-хук прочтёт устаревшие нули.
- Условные поля: оборачивайте дополнительные поля в `#ifdef` ровно так же, как это делают собственные структуры движка ([Препроцессор](../api/preprocessor.md)).

**Ошибки и исправления.** Значения из предыдущего кадра мерцают: вы записали глобал в ветке, которая выполняется не для каждого фрагмента, — записывайте полный дефолт при каждом вызове. Вода белая изнутри: проверка «снаружи» `dot(normal, toEye) > 0` инвертирована для вашей конвенции нормалей.

## Таблица настройки (референсные значения, а не стандарты)

Константы воды референсного пака — каждое значение это *выбор* того пака, приведённый с рабочим диапазоном, чтобы вы могли перенастроить под собственные небо и ветер вместо слепого наследования:

| Константа | Референс | Диапазон | Управляет |
|---|---|---|---|
| `WAVE_SPEED` / `FLOW_SPEED` | 0.65 / 1.5 | 0.3–1.2 / 0.5–3 | темп анимации / поток по ветру (блоков/с) |
| `WAVE_TILT` / `DRIFT_TILT` / `CHOP_TILT` | 0.06 / 0.09 / 0.018 | 0.03–0.15 | наклон нормали на каждый слой |
| `WIND_ANGLE` / `WIND_STRENGTH` | 45° / 0.66 | 0–360° / 0–1 | направление ветра / масштаб колец и пены |
| `RING_STRENGTH` | 0.35 | 0–1 | амплитуда колец |
| `REFLECTIVITY` | 0.6 | 0.3–0.9 | доля подмешиваемого зеркального неба |
| `SUN_GLINT` | 0.5 | 0.2–1.0 | лепестки блика |
| `TEXEL_GLINT_SHARE` / `TEXEL_GLINT_FOCUS` / `TEXEL_GLINT_ALPHA` | 0.3 / 450 / 0.6 | 0.15–0.5 / 300–700 / 0.3–0.8 | разрежённые бликающие тексели / их ширина / добавляемая ими непрозрачность |
| `SHALLOW_TINT` / `DEEP_TINT` / `DEEPENING` | см. W10 | — | цвета и скорость поглощения |
| `SHALLOW_ALPHA` / `DEEP_ALPHA` / `GRAZING_ALPHA` | 0.45 / 0.82 / 0.5 | — | непрозрачность, глубина и скользящие углы |
| `WHITECAP_STRENGTH` / `CREST_GLOW_STRENGTH` / `DRIFT_FOAM_STRENGTH` | 0.08 / 0.5 / 0.32 | 0–0.3 / 0–1 / 0–0.6 | слои из W9 |
| `FOAM_WIDTH` / `FOAM_SOLID` / `FOAM_GRAIN` / `FOAM_BUBBLE` / `FOAM_LAP` | см. W11 | — | прибрежная полоса |

## Заметки о производительности

- Полная система обходится **без чтений текстур**: 4 хеша на наклон шума × ~6 наклонов + 6 синусов на фрагмент. По совету референса (данному без измерений): сначала выпустите зыби и один блик; слои добавляйте с перемериванием ([Производительность](../guides/performance.md)).
- Гейт по расстоянию: член искр у референса гаснет от 24 до 70 блоков (`near`); сделайте так же для колец и текселевых бликов.
- Ранний выход по `fogAlpha` в light-хуке пропускает всё затенение, когда туман уже победил, — почти бесплатная вода у горизонта.
- Переключатели `#ifdef` (`SPARKLES`, `RINGS`, …) — это переключатели разработки *для вас*: они меняют то, какой пак вы выпускаете, а не рантайм-стоимость одного пака (каждое положение переключателя — отдельный скомпилированный пак).

## См. также

- [Делаем воду естественной](../guides/water.md) — основы френеля и бликов, на которых строится эта страница
- [Рецепты жидкостей](liquids.md) — простые эффекты на весь пруд
- [Математический инструментарий](math.md) — используемые здесь хеши, шум и циклы
- [Архитектура пака](../guides/architecture.md) — передача surface→light в контексте
- [Рецепты неба, солнца и луны](sky.md) — небо, которое имитирует ваше собственное зеркало
