# Математический инструментарий

> Целевой API: 5 · Статус: Verified (портировано под текущий API — рекомендуется перепроверить на устройстве)
```wgsl
// Smooth quantization of 0..1 (n steps)
fn pack_bands(x: f32, n: f32) -> f32 { return floor(x * n) / n; }

// 2-level threshold (toon shadow): ±0.02 around the threshold makes steps
// let shadow = smoothstep(0.35, 0.37, level);

// 3-level toon
// let b1 = smoothstep(0.20, 0.24, level);
// let b2 = smoothstep(0.55, 0.59, level);
// let toon = 0.45 + 0.05 * b1 + 0.5 * b2;

// Luma (BT.601)
fn pack_luma(c: vec3f) -> f32 { return dot(c, vec3f(0.299, 0.587, 0.114)); }

// Smooth pulse
fn pack_pulse(d: f32, radius: f32) -> f32 {
    return pow(clamp(1.0 - d / radius, 0.0, 1.0), 2.0);
}

// Triangle wave (0..1..0)
fn pack_triangle(x: f32) -> f32 { return abs(fract(x) * 2.0 - 1.0); }

// Seconds → "slow phase" (for effects that ignore the 3600 s wrap)
// let phase = t * 0.15;
```

## Стабильная случайность и шум

Движок поставляет восемь шумовых функций ([Функции](../api/functions.md)), читающих его шумовую текстуру. Две ситуации всё же требуют хеша и шума **на стороне пака**: нужен масштаб, который 256-период текстуры не покрывает удобным образом, или — обычная причина — вам нужны *одни и те же* случайные значения, кормящие несколько эффектов (тексель, который бликует, — это тот же тексель, который даёт пену). Ниже — строительные блоки референсного пака, вся математика проверена на стороне пака:

### Hash without Sine (2D, одно значение)

Хеш Дэйва Хоскинса ([shadertoy.com/view/4djSRW](https://www.shadertoy.com/view/4djSRW)). Без тригонометрии, поэтому он сохраняет свои свойства на больших координатах — классический хеш `fract(sin(dot(...)))` их теряет.

```wgsl
// One random value in 0-1 per 2D point.
fn pack_hash2(cell: vec2f) -> f32 {
    var p3 = fract(cell.xyx * 0.1031);
    p3 = p3 + dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
}
```

### PCG3D (3D, три значения)

Из Jarzynski и Olano, *Hash Functions for GPU Rendering* (JCGT 2020). Три случайных значения на целочисленную **ячейку** — рабочая лошадка для «этот тексель выбирает собственное поведение»: доля бликов, фаза цикла, зерно пены. Кормите его *целочисленными* ячейками (`vec3i`); биткаст — и есть вся суть.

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
```

Нужно **четвёртое** независимое значение из той же ячейки? Хешируйте далёкую ячейку: `pack_hashCell(cell + vec3i(0, 1048576, 0)).x`. Смещение произвольно, но обязано быть большим — малые смещения коррелируют с базовым хешем.

### Value-шум и его аналитический градиент

Value-шум интерполирует четыре угловых хеша ячейки. С **квинтическим** сглаживанием интерполяция дважды дифференцируема, а её производная точна, поэтому наклон шума выходит из тех же четырёх хешей — без конечных разностей и без лишних чтений текстур. Тройки `(value, d/dx, d/dy)` — это то, что наклоняет воду ([Рецепты воды](water.md)) и искривляет волновые домены.

```wgsl
// One random value in 0-1 per 2D point.
fn pack_hash2(cell: vec2f) -> f32 {
    var p3 = fract(cell.xyx * 0.1031);
    p3 = p3 + dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
}

// Value noise in 0-1, cubic ease (smooth enough for looks).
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
// Bilinear form: a + (b-a)wx + (c-a)wy + k·wx·wy, k = a-b-c+d, so
// d/dx = w'x·(b - a + k·wy) and d/dy = w'y·(c - a + k·wx).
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
```

Движковый `bloxdValueNoise2dSlope` даёт ту же форму `(value, slope)` из шумовой текстуры — предпочитайте его, когда вас устраивают его 256-период и квантование; пишите свой (как выше), когда несколько эффектов обязаны делить один хеш или нужен произвольный масштаб. **Искажение домена** — смещение точки сэмпла наклоном другого шума перед вычислением — превращает прямые полосы в блуждающие; разобранные примеры — в [рецептах воды W2](water.md).

## Безопасные к завороту циклы на часовом таймере

`bloxdSeconds()` заворачивается каждые 3600 секунд. Анимируйте напрямую от него — и ваш эффект прыгает раз в час. Лечение: прокручивать **ровно целое число циклов в час**, чтобы заворот попадал между циклами:

```wgsl
// 0-1 through a cycle that repeats floor(cyclesPerHour) times an hour.
fn pack_hourCycle(cyclesPerHour: f32, offset: f32) -> f32 {
    let hour = (bloxdSeconds() % 3600.0) / 3600.0;
    return fract(hour * floor(cyclesPerHour) + offset);
}
// 7-second lapping: pack_hourCycle(3600.0 / 7.0, 0.0)
// Per-texel 5-10 s glint cycle: pack_hourCycle(360.0 + random.x * 360.0, random.y)
```

`floor` важен: нецелое число циклов оставляет частичный цикл на границе часа — прыжок поменьше, но всё же прыжок. Смещение (скажем, случайное на тексель) разбрасывает фазы, чтобы ничего не мигало в унисон. ([Рецепты анимации](animation.md) разбирают сам заворот; циклам, которые *обязаны* быть нецелыми, следует читать `bloxdSeconds()` и мириться со швом — или управляться от `bloxdSunDirection()`, если имеется в виду «время суток».)

## Яркость: два стандарта, одно решение

```wgsl
// BT.601 — the older video standard (what most shader examples use)
fn pack_luma601(c: vec3f) -> f32 { return dot(c, vec3f(0.299, 0.587, 0.114)); }
// BT.709 — relative luminance, the perceptually-current one (the reference pack's)
fn pack_luma709(c: vec3f) -> f32 { return dot(c, vec3f(0.2126, 0.7152, 0.0722)); }
```

Для работы с насыщенностью и экспозицией предпочитайте 709 (именно это означает «яркость» в науке о цвете); 601 годится для всего, чему нужно лишь «примерно насколько ярко». Разница мала, но систематична — выбирайте одну на пак, чтобы ваши грейды не спорили друг с другом.

## Пиковый канал

```wgsl
fn pack_peak(c: vec3f) -> f32 { return max(c.r, max(c.g, c.b)); }
```

Самый яркий канал. Используйте его (а не luma) везде, где вопрос звучит как *«может ли это стать ярче без клиппинга?»* — нижние пределы непрозрачности, выбеливание (`mix(colour, vec3f(pack_peak(colour)), amount)` десатурирует *к* собственному пику, читаясь как бледность, а не белизна) и мягкий клиппинг ниже.

## Мягкий клип: мягко пройти 1, сохранив оттенок

Жёсткий `clamp` превращает пересвеченные блики в плоские цветные пятна. Мягкий клип масштабирует **весь цвет** вниз, когда его пик проходит колено, плавно ведя его к 1 по гиперболе — каналы сохраняют свои соотношения, и оттенок выживает:

```wgsl
fn pack_peak(c: vec3f) -> f32 { return max(c.r, max(c.g, c.b)); }

fn pack_softClip(colour: vec3f, knee: f32) -> vec3f {
    let top = pack_peak(colour);
    if (top <= knee) {
        return colour;
    }
    let room = 1.0 - knee;
    let squeezed = knee + room * (1.0 - 1.0 / (1.0 + (top - knee) / room));
    return colour * (squeezed / top);
}
```

`knee` 0.85–0.95: где начинается сглаживание. Значения сильно выше 1 (блик величиной 8) спускаются к ~1, ни разу не сплющившись в чисто белый прямоугольник. Это «тонмап»-половина грейда; половина про насыщенность/полутона — в [Рецептах освещения](lighting.md).

## См. также

- [Функции](../api/functions.md) — восемь шумовых функций движка
- [Рецепты воды](water.md) — наклоны шума, искажение домена и хеши в работе
- [Рецепты льда](ice.md) — хеширование по текселям и рабочие циклы
- [Рецепты анимации](animation.md) — заворот на 3600 с и другие факты о времени
