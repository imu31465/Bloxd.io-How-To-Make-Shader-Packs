# Рецепты неба, солнца и луны

> Целевой API: 5 · Статус: Analyzed (написано по заголовку v5; каждый блок кода проходит WGSL-валидатор во всех 8 вариантах и был отрендерен в офлайн-стенде WebGPU — на устройстве пока не проверено)

Хук неба красит цвет земного неба — и это единственный холст, который небо вам даёт. Собственные солнце, луна и звёзды движка **не перехватываются хуками**: это текстурированные биллборды, которые движок рисует *после* вашего цвета неба, поверх тумана. Что пак *может*, сводится к двум вещам, и вместе этих двух рычагов достаточно, чтобы перекроить всё небо:

1. **Красить поверх неба** — `bloxdSkyLight` выдаёт цвет на пиксель, принимая на вход `sky.direction`, настройки неба игры и непрозрачности солнца/луны/звёзд ([хук неба](../api/hooks.md)).
2. **Задавать покрытие облаков** — `bloxdSetCloudCover(cover)` на пиксель (только хук неба). Движок рисует звёзды, солнце и луну *"по оставшейся чистой доле"*, поэтому покрытие 1 прячет их там: за вашими облаками, нарисованным горизонтом или солнцем-заменой, которое вы сейчас нарисуете.

О том, что и в каком порядке рисует движок, сначала прочтите [Солнце и луна](../internals/sun-and-moon.md). Рецепты облаков живут на отдельной странице: [Облака](clouds.md).

## Скрытие нативного солнца (ключевой приём)

```wgsl
// Стабильный вектор «вправо», перпендикулярный направлению солнца.
fn pack_sunRight(sunDir: vec3f) -> vec3f {
    let up = select(vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), abs(sunDir.y) < 0.99);
    return normalize(cross(up, sunDir));
}

// Угловая полуширина нативного солнца: плоскость-биллборд 1x1 шириной
// 12% своей дистанции. atan(0.12 / 2) = 0.0599.
const packSunHalfWidth = 0.0599;

// Покрытие, скрывающее нативное солнце: биллборд — квадрат с полушириной
// packSunHalfWidth, значит его углы лежат на расстоянии sqrt(2) x от неё.
// Диск радиусом ~1.05 x от неё, с растушёвкой, перекрывает любую
// ориентацию квадрата.
fn pack_hideSunCover(u: f32, v: f32) -> f32 {
    let r = length(vec2f(u, v)) / (packSunHalfWidth * 1.4142);
    return 1.0 - smoothstep(1.03, 1.15, r);
}
```

Паттерн, общий для всех рецептов форм ниже: вычислить угловое смещение `(u, v)` этого пикселя от солнца, спрятать нативный биллборд за диском покрытия, затем нарисовать собственную форму в цвет неба в том же месте. Умножайте всё на `sky.sunOpacity`, чтобы ваше солнце следовало игровой видимости день/ночь, и проверяйте, что `bloxdSunDirection()` не ноль.

## S1. Тёплый тинт (перекраска одной строкой)

Базовый уровень: стартуйте от `bloxdDefaultSkyLight` и тонируйте. Всё, что ниже, — вариации этого.

```wgsl
fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    var out = bloxdDefaultSkyLight(sky);
    let warm = 1.0 - smoothstep(0.35, 0.0, sky.direction.y);   // сильнее у горизонта
    out.colour = mix(out.colour, out.colour * vec3f(1.04, 0.94, 0.86), warm * 0.5);
    return out;
}
```

> Небо по умолчанию — модель рассеяния в стиле Preetham, читающая `luminance` / `turbidity` / `rayleigh` / `tint`. Перезапись `colour` заменяет всё это; собственный маленький солнечный диск дефолта (около полуградуса, часть цвета неба — не биллборд) уходит вместе с ней, если только не стартовать от `bloxdDefaultSkyLight`.

## S2. Солнце-ромб

Классический эффект «видел пак, который так делал»: квадратное солнце движка, заменённое ромбом. Скрыть, затем нарисовать.

```wgsl
// Стабильный вектор «вправо», перпендикулярный направлению солнца.
fn pack_sunRight(sunDir: vec3f) -> vec3f {
    let up = select(vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), abs(sunDir.y) < 0.99);
    return normalize(cross(up, sunDir));
}

// Угловая полуширина нативного солнца (atan(0.12 / 2)).
const packSunHalfWidth = 0.0599;

// Покрытие, скрывающее нативное солнце за непрозрачным диском по его углам.
fn pack_hideSunCover(u: f32, v: f32) -> f32 {
    let r = length(vec2f(u, v)) / (packSunHalfWidth * 1.4142);
    return 1.0 - smoothstep(1.03, 1.15, r);
}

fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    var out = bloxdDefaultSkyLight(sky);
    let sunLen = length(bloxdSunDirection());
    if (sunLen > 0.0 && sky.sunOpacity > 0.0) {
        let sunDir = bloxdSunDirection() / sunLen;
        let right = pack_sunRight(sunDir);
        let trueUp = cross(sunDir, right);
        // Угловые смещения от центра солнца, в радианах.
        let u = dot(sky.direction, right);
        let v = dot(sky.direction, trueUp);

        // 1. Прячем нативный биллборд солнца за формой, которую рисуем.
        bloxdSetCloudCover(pack_hideSunCover(u, v));

        // 2. Рисуем замену: ромб |u| + |v| < 1 (в полуширинах).
        let d = (abs(u) + abs(v)) / packSunHalfWidth;
        let diamond = 1.0 - smoothstep(0.86, 1.0, d);
        // Тёплая кромка сразу внутри края.
        let rim = smoothstep(0.55, 0.86, d) * diamond;
        let sunColour = mix(vec3f(1.00, 0.99, 0.92), vec3f(1.00, 0.82, 0.45), rim);
        out.colour = mix(out.colour, sunColour, diamond * sky.sunOpacity);
    }
    return out;
}
```

Та же структура с `packMoonHalfWidth = 0.0500` и `-bloxdSunDirection()` заменяет луну (см. S5).

## S3. Библиотека форм

Поменяйте маску — остальное из S2 остаётся. Расстояния — в нативных полуширинах (1.0 = полуширина нативного солнца), каждая маска возвращает 1 внутри и 0 снаружи, с растушёвкой.

```wgsl
fn pack_shapeDisc(u: f32, v: f32, radius: f32) -> f32 {
    return 1.0 - smoothstep(radius * 0.92, radius, length(vec2f(u, v)));
}

fn pack_shapeSquare(u: f32, v: f32, half: f32) -> f32 {
    let d = max(abs(u), abs(v)) / half;
    return 1.0 - smoothstep(0.92, 1.0, d);
}

fn pack_shapeDiamond(u: f32, v: f32, half: f32) -> f32 {
    let d = (abs(u) + abs(v)) / half;
    return 1.0 - smoothstep(0.86, 1.0, d);
}

// Четырёхлучевая звезда: ромб, чьи лучи уходят дальше, чем его «талия».
fn pack_shapeStar4(u: f32, v: f32, tip: f32, waist: f32) -> f32 {
    let d = (abs(u) + abs(v)) / mix(waist, tip, abs(abs(v) - abs(u)) / max(abs(u) + abs(v), 1e-5));
    return 1.0 - smoothstep(0.86, 1.0, d);
}
```

## S4. Свечение и цвет

Ореол стоит не больше, чем smoothstep по углу до солнца, а цвет может опираться на высоту солнца — для низкого, оранжевого солнца.

```wgsl
fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    var out = bloxdDefaultSkyLight(sky);
    let sunLen = length(bloxdSunDirection());
    if (sunLen > 0.0 && sky.sunOpacity > 0.0) {
        let sunDir = bloxdSunDirection() / sunLen;
        let angle = acos(clamp(dot(sky.direction, sunDir), -1.0, 1.0));

        let halo = pow(1.0 - smoothstep(0.0, 0.5, angle), 2.0);       // широкий, мягкий
        let core = pow(1.0 - smoothstep(0.0, 0.09, angle), 1.5);      // плотное ядро
        let glow = (halo * 0.35 + core * 0.65) * sky.sunOpacity;
        // Чем ближе солнце к горизонту, тем больше оранжевого.
        let lowness = 1.0 - clamp(sunDir.y * 3.0, 0.0, 1.0);
        let glowColour = mix(vec3f(1.00, 0.95, 0.80), vec3f(1.00, 0.55, 0.25), lowness);
        out.colour += glow * glowColour * (1.0 - out.colour);
        out.colour = clamp(out.colour, vec3f(0.0), vec3f(1.0));
    }
    return out;
}
```

## S5. Собственная луна

Нативная луна — бледный квадратный биллборд (шириной 10% своей дистанции, `atan(0.10 / 2) = 0.05` полуширины), всегда напротив солнца. Скройте её тем же способом и нарисуйте серп — или полную луну с хэшированными «морями» и слабым ореолом.

```wgsl
// Стабильный вектор «вправо», перпендикулярный направлению.
fn pack_sunRight(sunDir: vec3f) -> vec3f {
    let up = select(vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), abs(sunDir.y) < 0.99);
    return normalize(cross(up, sunDir));
}

const packMoonHalfWidth = 0.0500;   // полуширина нативной луны (atan(0.10 / 2))

fn pack_hideMoonCover(u: f32, v: f32) -> f32 {
    let r = length(vec2f(u, v)) / (packMoonHalfWidth * 1.4142);
    return 1.0 - smoothstep(1.03, 1.15, r);
}

fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    var out = bloxdDefaultSkyLight(sky);
    let sunLen = length(bloxdSunDirection());
    if (sunLen > 0.0 && sky.moonOpacity > 0.0) {
        let moonDir = -bloxdSunDirection() / sunLen;      // луна напротив солнца
        let right = pack_sunRight(moonDir);
        let trueUp = cross(moonDir, right);
        let u = dot(sky.direction, right) / packMoonHalfWidth;    // в полуширинах
        let v = dot(sky.direction, trueUp) / packMoonHalfWidth;

        bloxdSetCloudCover(pack_hideMoonCover(u, v));

        // Полный диск...
        let disc = 1.0 - smoothstep(0.92, 1.0, length(vec2f(u, v)));
        // ...минус диск, сдвинутый влево-вверх: серп.
        let bite = 1.0 - smoothstep(0.92, 1.0, length(vec2f(u - 0.55, v - 0.35)));
        let moonMask = disc * (1.0 - bite * 0.92);

        // Детали поверхности: дешёвые хэшированные «моря» из решётки шума.
        let cell = bloxdValueNoise2dLattice(vec2i(i32(u * 8.0), i32(v * 8.0)) + vec2i(190, 88));
        let maria = smoothstep(0.35, 0.65, cell.x);
        let moonColour = mix(vec3f(0.93, 0.93, 0.90), vec3f(0.70, 0.71, 0.74), maria);

        let halo = pow(1.0 - smoothstep(0.0, 0.25, length(vec2f(u, v))), 2.0);
        out.colour = mix(out.colour, moonColour, moonMask * sky.moonOpacity);
        out.colour += halo * 0.06 * vec3f(0.85, 0.88, 1.00) * sky.moonOpacity;
        out.colour = clamp(out.colour, vec3f(0.0), vec3f(1.0));
    }
    return out;
}
```

> Когда игра показывает оба тела на рассвете или в сумерках, солнце и луна стоят на противоположных сторонах неба, поэтому два диска покрытия никогда не конфликтуют. Покрытие скрывает звёзды, солнце **и** луну вместе — за диском размером с луну это ровно то, что нужно.

## S6. Собственное звёздное небо

Скройте звёздный куб движка полным покрытием и разбросайте собственные звёзды решёткой value-шума — то самое применение, которое предлагает сам заголовок («по ячейке сетки, разбрасывающей звёзды»). Октадрическая развёртка превращает каждое направление в адрес квадратной ячейки, поэтому звёзды остаются примерно круглыми и равномерными по всему небу.

```wgsl
fn pack_octa(dir: vec3f) -> vec2f {
    let n = dir / (abs(dir.x) + abs(dir.y) + abs(dir.z));
    var uv = n.xy;
    if (n.z <= 0.0) {
        uv = (vec2f(1.0) - abs(vec2f(n.y, n.x)))
             * vec2f(select(f32(-1.0), f32(1.0), n.x >= 0.0),
                     select(f32(-1.0), f32(1.0), n.y >= 0.0));
    }
    return uv;
}

const packStarGrid = 24.0;   // звёздных ячеек вдоль ребра грани октаэдра

fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    var out = bloxdDefaultSkyLight(sky);
    if (sky.starOpacity > 0.0) {
        // Полностью прячем звёздный куб движка за «покрытием».
        bloxdSetCloudCover(1.0);

        // Одна звезда-кандидат на ячейку октадрической сетки.
        let uv = pack_octa(sky.direction) * packStarGrid;
        let cell = floor(uv);
        let inCell = uv - cell - vec2f(0.5);
        let hash = bloxdValueNoise2dLattice(vec2i(cell));          // 4 случайных канала
        let present = select(0.0, 1.0, hash.x > 0.82);             // ~18% ячеек
        let jitter = vec2f(hash.y, hash.z) - vec2f(0.5);           // позиция внутри ячейки
        let offset = inCell - jitter * vec2f(0.7);
        let star = present * (1.0 - smoothstep(0.0, 0.09, dot(offset, offset)));
        // Мерцание и несколько ярких.
        let twinkle = 0.72 + 0.28 * sin(bloxdSeconds() * (1.5 + 2.0 * hash.w) + hash.y * bloxdTau);
        let bright = 0.35 + 0.65 * smoothstep(0.82, 1.0, hash.x);
        let col = out.colour + vec3f(0.9, 0.93, 1.0) * star * bright * twinkle * sky.starOpacity;
        out.colour = clamp(col, vec3f(0.0), vec3f(1.0));
    }
    return out;
}
```

Комбинируйте с [ночным оформлением](../guides/night.md) (гасите ландшафт, когда солнце за горизонтом) и луной из S5. В мирах со статичным солнцем `starOpacity` остаётся 0, и этот хук не делает ничего — что и есть корректное, безопасное поведение.

## S7. Полоса рассвета и заката

Покрытие не нужно — градиент у горизонта, управляемый азимутом и высотой солнца. Сам по себе читается хорошо и ложится под любую форму солнца.

```wgsl
fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    var out = bloxdDefaultSkyLight(sky);
    let sunLen = length(bloxdSunDirection());
    if (sunLen > 0.0 && sky.sunOpacity > 0.0) {
        let sunDir = bloxdSunDirection() / sunLen;
        let horizonness = 1.0 - smoothstep(0.0, 0.35, abs(sunDir.y));          // солнце скользит по горизонту
        let cosAzimuth = dot(normalize(vec3f(sky.direction.x, 0.0, sky.direction.z)),
                             normalize(vec3f(sunDir.x, 0.0, sunDir.z)));
        let towardSun = smoothstep(-0.2, 1.0, cosAzimuth);                     // этот пиксель смотрит на солнце
        let band = 1.0 - smoothstep(0.0, 0.45, sky.direction.y);               // прижаться к горизонту

        let warm = horizonness * towardSun * band;
        let cool = horizonness * (1.0 - towardSun) * band * 0.5;
        var col = mix(out.colour, vec3f(1.00, 0.45, 0.18), warm * 0.75);
        col = mix(col, vec3f(0.35, 0.35, 0.55), cool);
        out.colour = col;
    }
    return out;
}
```

## Ограничения и мелкий шрифт

- **Сами нативные тела изменить нельзя.** Для них нет хука; единственный способ «изменить» солнце — скрыть-и-перерисовать. Всё, что пак показывает в небе, — часть цвета неба и наследует всё, написанное ниже.
- **Туман лежит поверх вашей краски.** Движок рисует туман по небу *после* хука, затем звёзды, затем солнце и луну. Нарисованное солнце тает в дымке горизонта; нативный биллборд не таял (он рисовался поверх тумана). Нарисовать после тумана нельзя — выход хука всегда до тумана.
- **Покрытие — всё или ничего на пиксель.** Оно гасит звёзды, солнце и луну на одну и ту же долю. Нельзя скрыть солнце, сохранив звёзды в том же пикселе; скрыть-и-перерисовать обязано перерисовать всё, что вы скрыли.
- **Отражения показывают вашу краску, а не биллборды.** `bloxdSky(direction)` возвращает то же, что и `bloxdSkyLight`, — поэтому ваше нарисованное солнце *действительно* появляется в зеркальных отражениях воды, тогда как биллбордные солнце и луна движка там никогда не появлялись. Обычно это улучшение; просто имейте в виду.
- **`sunOpacity` / `moonOpacity` / `starOpacity` — входы, а не управление.** Это настройки день/ночь игры; читайте их, чтобы ваша краска следовала игровому циклу.
- **Миры со статичным солнцем:** `bloxdSunDirection()` — фиксированный вектор в мире по умолчанию; рецепты продолжают работать (солнце просто никогда не движется). В мирах без земного скайбокса хук неба вообще не запускается.
- **Превью в UI** (браузер паков) не запускают небо; там `bloxdSky` возвращает один дневной цвет. Проверяйте небо в игре.
- **Strict-режим здесь не при чём** — хуку неба не нужны guard'ы `#ifndef BLOXD_STRICT` (ни вершинной анимации, ни `discard`).

## Заметки о производительности

- Небо выполняет один фрагмент на пиксель неба за кадр: держите работу на пиксель в пределах пары десятков ALU-операций и 0–2 чтений текстуры. Каждый рецепт выше укладывается в этот бюджет.
- `bloxdSetCloudCover` — запись в приватную переменную (засчитывается последний вызов на пиксель) — сама по себе ничего не стоит, но движок повторно выполняет небо в режиме покрытия, только когда небесное тело действительно на экране, так что код сокрытия работает там, где это важно.
- Мерцание звёзд и дрейф облаков пересчитываются на каждый пиксель; выносите всё постоянное в рамках кадра (например, смещение ветра) в `let` и предпочитайте одно чтение `bloxdValueNoise2dLattice` нескольким хэшам.

## См. также

- [Солнце и луна](../internals/sun-and-moon.md) — что рисует движок, размеры, непрозрачности, пайплайн покрытия
- [Облака](clouds.md) — текстура облаков, облака на покрытии, тени на земле
- [Хук неба](../api/hooks.md) · [BloxdSkyIn / BloxdSky](../api/structures.md) · [bloxdSetCloudCover](../api/functions.md#bloxdsetcloudcover)
- [Ночные виды](../guides/night.md) · [Реализм](../guides/realism.md)
