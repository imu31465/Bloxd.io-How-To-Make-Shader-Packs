# Рецепты облаков

> Целевой API: 5 · Статус: Analyzed (написано по заголовку v5; каждый блок кода проходит WGSL-валидатор во всех 8 вариантах и был отрендерен в офлайн-стенде WebGPU — на устройстве пока не проверено)

Движок не рисует облака. Он даёт вам **текстуру облаков 512×512**, которую пак запекает один раз, три функции для её чтения и `bloxdSetCloudCover`, чтобы прятать нативные солнце, луну и звёзды за чем угодно нарисованным. Облака реалистичного вида — тогда целиком работа вашего хука неба; эта страница — план действий: от первого читаемого облака до полноценного неба с дрейфом, затенением и тенями на земле.

## Как всё стыкуется

| Часть | Что делает | Правила |
|---|---|---|
| хук `bloxdCloudTexture` | запекает текстуру, один `f32` на тексель, `> 0` = «облако» | выполняется один раз на тексель вне любой отрисовки: шум — да; аксессоры, производные, `discard`, функции, возвращающие одно и то же значение весь кадр (`bloxdSeconds`, …), и `bloxdWorldPosition` — нет |
| `bloxdCloudTexel(texel)` | читает запечённое значение (с заворотом каждые 512) | нужен хук запекания; вызов возможен везде, где работает пак |
| `bloxdCloudSignedDistance(texel)` | знаковое расстояние Чебышёва, в текселях, до ближайшего текселя противоположного рода: −1…−16 внутри облака, +1…+16 снаружи, ±1 через край | одно чтение; «0 значит, что движок не смог вычислить» |
| `bloxdCloudSignedDistanceAhead(texel, direction)` | то же, но считает только тексели впереди — марш в эту сторону может пропустить свои следующие `abs(r) − 1` шагов | для маршей по текстуре |
| `bloxdSetCloudCover(cover)` | на пиксель неба: насколько он «покрыт» (0 чисто, 1 покрыто); звёзды, солнце и луна видны только через оставшуюся чистой долю | только хук неба; засчитывается последний вызов |

Паттерн, который всё связывает: **одно поле, три места.**

1. **Запекание** режет поле порогом в текстуру — знаковое расстояние до него движок предвычисляет для вас.
2. **Хук неба** рисует облака, читая текстуру (а для гладких краёв — непрерывно перевычисляя тот же шум; он детерминирован).
3. **Light-хуки** читают ту же текстуру с тем же соответствием мир→тексель, поэтому тени ландшафта лежат ровно под облаками.

Поскольку запекание происходит один раз (при загрузке пака или смене его кода), всё движение — ветер, морфинг — берётся из *того, где вы читаете*, и никогда из перепекания.

> Рецепты солнца/луны/звёзд и механизм покрытия разобраны в [Рецептах неба, солнца и луны](sky.md); эта страница использует `bloxdSetCloudCover`, чтобы нативные тела прятались за облаками.

## C1. Базовые облака

Минимум, который всё ещё читается как «облака»: один вызов периодического шума, запечённый в текстуру, нарисованный на плоском слое над камерой, достаточно непрозрачный, чтобы спрятать за ним нативное солнце.

```wgsl
// --- запекание: периодический шум с порогом ------------------------------
// Периодический 2D-градиентный шум замощает точно с периодом; если p
// отмасштабирован так, что период охватывает 512 текселей, текстура без шва.
fn bloxdCloudTexture(texel: vec2i) -> f32 {
    let p = vec2f(texel) * (16.0 / 512.0);          // 16 ячеек шума поперёк текстуры
    let n = bloxdGradientNoise2dPeriodic(p, vec2f(16.0), vec2i(0, 0));
    return select(-1.0, 1.0, n.x > 0.60);
}

// --- небо: рисуем узор на плоском слое ------------------------------------
const packCloudHeight = 192.0;   // мировая Y слоя
const packCloudScale = 8.0;      // блоков на тексель (узор повторяется каждые 4096 блоков)

fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    var out = bloxdDefaultSkyLight(sky);
    // Только там, где слой выше камеры и перед нами.
    if (sky.direction.y > 0.02) {
        let cam = bloxdWorldPosition(bloxdEyePosition());
        let t = (packCloudHeight - cam.y) / sky.direction.y;
        let hit = cam.xz + sky.direction.xz * t;
        let texel = vec2i(hit / packCloudScale);
        if (bloxdCloudTexel(texel) > 0.0) {
            // Достаточно непрозрачно, чтобы спрятать за ним нативные солнце, луну и звёзды.
            bloxdSetCloudCover(0.95);
            out.colour = vec3f(0.97, 0.97, 0.99);
        }
    }
    return out;
}
```

Две вещи делают это правильным, и это те же две вещи, что нужны каждому слою облаков:

- **Плоскость, а не купол.** Пересечение луча взгляда с плоским слоем на высоте `packCloudHeight` даёт перспективу бесплатно: облака сжимаются к горизонту, а перемещение камеры двигает их с корректным параллаксом.
- **Привязка к миру.** `hit` — в мировых блоках, поэтому узор облаков закреплён за миром (`bloxdWorldPosition(bloxdEyePosition())` — мировая позиция камеры; функции кадра в хуке неба разрешены — правило «без функций кадра» — это про запекание).

## C2. Реалистичные кучевые облака

Апгрейд: шум нескольких масштабов для органических клубов, поле, непрерывно перевычисляемое для гладких (не блочных) краёв, знаковое расстояние запечённой текстуры для внутреннего затенения и сэмпл в сторону солнца, чтобы края облаков смотрели на свет. Это тот рецепт, который стоит украсть.

```wgsl
const packCloudHeight = 192.0;   // мировая Y слоя
const packCloudScale = 6.0;      // блоков на тексель: узор охватывает 512 * 6 = 3072 блоков
const packCloudThreshold = 0.60;

// Поле облаков: > packCloudThreshold — облако. Три октавы периодического
// шума с замощением. Масштабирование p на 2 уполовинивает размер деталей;
// каждый период делит диапазон своей октавы на текстуре, поэтому все три
// замощают точно.
fn pack_cloudField(p: vec2f) -> f32 {
    // p отображает текстуру в [0, 16); одна единица p = 16 текселей = 96 блоков.
    let region = bloxdGradientNoise2dPeriodic(p * 0.5, vec2f(8.0), vec2i(0, 0));     // пятна: ~45 текселей
    let puff = bloxdGradientNoise2dPeriodic(p, vec2f(16.0), vec2i(40, 40));          // клубы: ~22 текселя
    let detail = bloxdGradientNoise2dPeriodic(p * 2.0, vec2f(32.0), vec2i(120, 120)); // зерно: ~11 текселей
    let patchMask = smoothstep(0.40, 0.62, region.x);
    return puff.x * mix(0.84, 1.10, patchMask) + 0.15 * (detail.x - 0.5);
}

// Мировые XZ -> непрерывные координаты шума (единица p = 512 * scale / 16 блоков).
fn pack_cloudCoords(worldXZ: vec2f) -> vec2f {
    return worldXZ / vec2f(packCloudScale * 16.0);
}

// --- запекание: то же поле, порогом в текстуру ----------------------------
fn bloxdCloudTexture(texel: vec2i) -> f32 {
    let p = vec2f(texel) / vec2f(f32(bloxdCloudTextureSize)) * vec2f(16.0);
    return select(-1.0, 1.0, pack_cloudField(p) > packCloudThreshold);
}

// --- небо: мягкие кучевые облака с подсветкой со стороны солнца -----------
fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    var out = bloxdDefaultSkyLight(sky);
    let sunLen = length(bloxdSunDirection());
    let horizonFade = smoothstep(0.02, 0.14, sky.direction.y);
    if (horizonFade <= 0.0) { return out; }

    let cam = bloxdWorldPosition(bloxdEyePosition());
    let t = (packCloudHeight - cam.y) / sky.direction.y;
    let hit = cam.xz + sky.direction.xz * t;

    // 1. Гладкое покрытие из непрерывного поля (без тексельных ступенек).
    let v = pack_cloudField(pack_cloudCoords(hit));
    let coverage = smoothstep(packCloudThreshold, packCloudThreshold + 0.07, v);

    // 2. Внутреннее затенение из знакового расстояния запечённой текстуры.
    let texel = vec2i(hit / packCloudScale);
    let d = bloxdCloudSignedDistance(texel);          // -16..-1 внутри, +1..+16 снаружи
    let depth = clamp(-d, 0.0, 16.0);                 // 1 на краю, 16+ в глубине

    // 3. Подсветка со стороны солнца: свободен ли тексель в сторону солнца?
    var sunFacing = 0.5;
    if (sunLen > 0.0) {
        let sunDir = bloxdSunDirection() / sunLen;
        let sunAz = normalize(vec2f(sunDir.x, sunDir.z) + vec2f(1e-5, 0.0));
        let dLit = bloxdCloudSignedDistance(texel + vec2i(sunAz * vec2f(6.0 / packCloudScale)));
        sunFacing = select(1.0, 0.0, dLit < 0.0);
    }

    // 4. Цвет: яркие освещённые края, сине-серые основания, тепло при низком солнце.
    let sunY = select(0.0, bloxdSunDirection().y / sunLen, sunLen > 0.0);
    let lowness = 1.0 - clamp(sunY * 3.0, 0.0, 1.0);
    let lit = mix(0.72, 1.02, sunFacing);
    let core = mix(1.0, 0.80, smoothstep(3.0, 14.0, depth));
    var cloudColour = vec3f(0.99, 0.99, 1.00) * (lit * core);
    cloudColour = mix(cloudColour, cloudColour * vec3f(1.05, 0.75, 0.55), lowness * 0.6);

    // 5. Компонуем и даём нативным солнцу, луне и звёздам виднеться только сквозь просветы.
    let alpha = coverage * horizonFade;
    out.colour = mix(out.colour, cloudColour, alpha);
    bloxdSetCloudCover(alpha);
    return out;
}
```

Почему это работает, деталь за деталью:

- **Бесшовное замощение.** Текстура обязана повторяться каждые 512 текселей, иначе шов будет каждые `512 × scale` блоков. Два правила: при отображении текстуры в `p ∈ [0, 16)` каждый период `bloxdGradientNoise2dPeriodic` обязан делить диапазон своей октавы (8 делит 8, 16 делит 16, 32 делит 32 — где октава читает `p * 2`, её диапазон равен 32); и `bloxdValueNoise2d`/`Lattice` замощают только в масштабе полутекселя (детали в 1–2 текселя), поэтому всё крупнее обязано использовать периодический градиентный шум.
- **Размер детали задаёт масштаб p, а не период.** Одна единица p — `512 × scale / 16` блоков; деталь градиентного шума — ~0.7 единицы p. Период лишь определяет, сколько повторов влезает в текстуру. Чтобы сделать октаву мельче, умножьте `p` (и период) на 2 — а не просто поднимайте период.
- **Сиды должны быть несвязанными.** Для периодов до 64 сиды, отстоящие минимум на удвоенный больший период (mod 256), дают несвязанный шум; более близкие сиды могут дать сдвинутые копии. `(0,0)`, `(40,40)`, `(120,120)` выше взаимно безопасны.
- **Порог крутит покрытие.** Градиентный шум центрирован на 0.5 и по большей части лежит в 0.2–0.8, поэтому пороги в 0.55–0.66 проводят покрытие от ~40% до рассеянных клубов. `packCloudThreshold + 0.07` — растушёвка края.
- **Покрытие следует за альфой.** Передача альфы краски в `bloxdSetCloudCover` заставляет нативное солнце гаснуть за тонким облаком и исчезать за плотным — самый большой вклад в реализм во всём небе.

## C3. Тонкие перистые полосы

Анизотропный шум — сжатый вдоль одной оси, растянутый вдоль другой — плюс слой выше и альфа ниже. Поменяйте поле и краску; всё остальное — из C2.

```wgsl
const packCirrusHeight = 320.0;
const packCirrusScale = 5.0;      // блоков на тексель: узор охватывает 2560 блоков

// Полосы: p.x сжат, p.y растянут. Период (8, 64) делит размах
// текстуры в этих масштабах, поэтому замощает.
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

    // Тонкое, растушёванное покрытие: никогда полностью непрозрачное.
    let v = pack_cirrusField(pack_cirrusCoords(hit));
    let coverage = smoothstep(0.60, 0.78, v) * 0.55;

    // Слабая яркость на тонких краях (знаковое расстояние), без плотного затенения.
    let texel = vec2i(hit / packCirrusScale);
    let d = bloxdCloudSignedDistance(texel);
    let thin = 1.0 - smoothstep(1.0, 8.0, -d);      // ярче на краях

    let colour = mix(vec3f(0.96, 0.97, 1.00), vec3f(1.0), thin * 0.4);
    let alpha = coverage * horizonFade;
    out.colour = mix(out.colour, colour, alpha);
    // Перистые тонкие: оставляем лишь немного покрытия (солнце всё ещё светит сквозь).
    bloxdSetCloudCover(alpha * 0.5);
    return out;
}
```

## C4. Затенение: подсветка со стороны солнца, серебристые кромки, сине-серые основания

Затенение из C2, доведённое дальше, в виде полного drop-in хука неба (то же поле и то же запекание, что в C2 — замените только хук, чтобы увидеть разницу). Три ингредиента отображаются один к одному на `bloxdCloudSignedDistance`:

- **глубина** (`-d`, 1 на краю, 16+ в глубине) — основания становятся сине-серыми с ростом толщины;
- **сэмпл в сторону солнца** (`d` в `texel + step` к азимуту солнца) — освещаются края, чья солнечная сторона свободна;
- **серебристая кромка** — глубина около нуля *на* краю, обращённом к солнцу: свечение кромки.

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

    // Входы затенения.
    let d = bloxdCloudSignedDistance(texel);              // -16..-1 внутри
    let depth = clamp(-d, 0.0, 16.0);                     // 1 на краю
    var sunAz = vec2f(1.0, 0.0);
    var sunUp = 1.0;
    if (sunLen > 0.0) {
        let sunDir = bloxdSunDirection() / sunLen;
        sunAz = normalize(vec2f(sunDir.x, sunDir.z) + vec2f(1e-5, 0.0));
        sunUp = sunDir.y;
    }

    // 1. Подсветка со стороны солнца: тексель в сторону солнца.
    let step = vec2i(sunAz * vec2f(6.0 / packCloudScale));
    let dLit = bloxdCloudSignedDistance(texel + step);
    let sunFacing = select(1.0, 0.0, dLit < 0.0);
    // 2. Серебристая кромка: сразу внутри края, обращённого к солнцу.
    let silver = sunFacing * (1.0 - smoothstep(0.0, 4.0, depth));
    // 3. Сине-серые основания: чем глубже и чем выше солнце, тем темнее (вид плотнее).
    let base = mix(1.0, 0.72, smoothstep(2.0, 16.0, depth) * clamp(sunUp * 2.0, 0.0, 1.0));
    // 4. Дымка расстояния: облака тают в полосе горизонта.
    let haze = horizonFade;

    var shade = mix(base, 1.04, sunFacing * 0.5);
    var cloudColour = vec3f(0.99, 0.99, 1.00) * shade;
    cloudColour += vec3f(1.00, 0.97, 0.88) * silver * 0.35;          // тёплый свет кромки
    cloudColour = mix(cloudColour, out.colour, (1.0 - haze) * 0.6);  // дымка к горизонту

    let alpha = coverage * haze;
    out.colour = mix(out.colour, cloudColour, alpha);
    bloxdSetCloudCover(alpha);
    return out;
}
```

> Шаг `6.0 / packCloudScale` — это «взглянуть ~6 блоков в сторону солнца» — один тексель при дефолтном масштабе. Больший шаг освещает более толстые плиты; два сэмпла на ±step дают более мягкое двухтоновое затенение.

## C5. Движущиеся облака и их тени

Текстура запекается один раз, поэтому движение — это *то, где вы её читаете*. Два правила держат небо и землю в синхроне:

- **Одна общая функция отображения.** `pack_cloudTexelAt(worldXZ)` применяет смещение ветра; хук неба и каждый light-хук зовут её, поэтому тень всегда лежит под облаком, которое её отбрасывает.
- **Смещение против ветра.** Чтение в `worldXZ - wind × t` заставляет узор двигаться *по* ветру.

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

// Ветер: 4 блока/с вдоль +x, 1 блок/с вдоль +z. Единственное общее
// отображение, через которое читает каждый хук.
fn pack_cloudTexelAt(worldXZ: vec2f) -> vec2i {
    let wind = vec2f(4.0, 1.0) * bloxdSeconds();
    return vec2i((worldXZ - wind) / vec2f(packCloudScale));
}

fn bloxdCloudTexture(texel: vec2i) -> f32 {
    let p = vec2f(texel) / vec2f(f32(bloxdCloudTextureSize)) * vec2f(16.0);
    return select(-1.0, 1.0, pack_cloudField(p) > packCloudThreshold);
}

// --- небо: узор теперь дрейфует по ветру ----------------------------------
fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    var out = bloxdDefaultSkyLight(sky);
    let horizonFade = smoothstep(0.02, 0.14, sky.direction.y);
    if (horizonFade <= 0.0) { return out; }

    let cam = bloxdWorldPosition(bloxdEyePosition());
    let t = (packCloudHeight - cam.y) / sky.direction.y;
    let hit = cam.xz + sky.direction.xz * t;

    // Непрерывное поле тоже вычисляется в сдвинутой позиции.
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

// --- ландшафт: тени, совпадающие с облаками наверху -----------------------
// Насколько освещена точка мира: 1 на солнце, меньше под облаком.
fn pack_sunlight(worldPos: vec3f) -> f32 {
    let sunLen = length(bloxdSunDirection());
    if (sunLen <= 0.0) { return 1.0; }
    let sunDir = bloxdSunDirection() / sunLen;
    if (sunDir.y <= 0.05) { return 1.0; }               // солнце слишком низко для теней облаков
    // Где луч солнца через эту точку пересекает слой облаков.
    let t = (packCloudHeight - worldPos.y) / sunDir.y;
    if (t < 0.0) { return 1.0; }                        // слой ниже: без тени
    let hit = worldPos.xz + sunDir.xz * t;
    let d = bloxdCloudSignedDistance(pack_cloudTexelAt(hit));
    // Мягкий край тени; держим пол рассеяния неба, чтобы не уходило в чёрный.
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

Математика тени — одно пересечение с плоскостью: от точки мира идите *к солнцу*, пока не достигнете высоты слоя; тексель там решает — солнце или тень. Поскольку оба хука делят `pack_cloudTexelAt`, тень скользит по земле ровно так же, как её облако скользит над головой — тот же ветер, те же секунды.

## C6. Полное небо

Всё вместе — поле нескольких масштабов, дрейф, подсветка со стороны солнца, серебристые кромки, тени на земле для ландшафта *и* моделей и небо, которое всё ещё выглядит правильно, когда вы летите над слоем. Выпускайте это, а затем подстраивайте.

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

// Ветер и единственное общее отображение текселей, с которым согласны все хуки.
fn pack_cloudTexelAt(worldXZ: vec2f) -> vec2i {
    let wind = vec2f(4.0, 1.0) * bloxdSeconds();
    return vec2i((worldXZ - wind) / vec2f(packCloudScale));
}

fn bloxdCloudTexture(texel: vec2i) -> f32 {
    let p = vec2f(texel) / vec2f(f32(bloxdCloudTextureSize)) * vec2f(16.0);
    return select(-1.0, 1.0, pack_cloudField(p) > packCloudThreshold);
}

// --- небо ------------------------------------------------------------------
fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    var out = bloxdDefaultSkyLight(sky);
    let sunLen = length(bloxdSunDirection());
    let cam = bloxdWorldPosition(bloxdEyePosition());

    // Работает и под слоем, и над ним: затухание использует подъём луча
    // к слою оттуда, где стоит камера.
    let toLayer = packCloudHeight - cam.y;
    let rising = sky.direction.y * select(f32(1.0), f32(-1.0), toLayer < 0.0);
    let horizonFade = smoothstep(0.02, 0.14, rising);
    if (horizonFade <= 0.0) { return out; }

    let t = toLayer / sky.direction.y;
    let hit = cam.xz + sky.direction.xz * t;
    let texel = pack_cloudTexelAt(hit);

    // Покрытие: непрерывное поле, в сдвинутой позиции.
    let v = pack_cloudField(pack_cloudCoords(hit - vec2f(4.0, 1.0) * bloxdSeconds()));
    let coverage = smoothstep(packCloudThreshold, packCloudThreshold + 0.07, v);

    // Затенение: глубина, солнечная сторона, серебристая кромка.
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

// --- земля: тени, следующие за теми же облаками ----------------------------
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

## Таблица настройки

| Ручка | Эффект | Диапазон, который читается как облака |
|---|---|---|
| `packCloudThreshold` | покрытие | 0.55 (значительная облачность, ~40%) → 0.66 (рассеянные клубы) |
| `packCloudScale` | размер узора в мире | 4–10 блоков/тексель; повтор — `512 × scale` блоков |
| `packCloudHeight` | высота слоя | 150–250; поднимайте вместе с высотой застройки мира |
| периоды октав | размеры деталей | пятна ≈ 3 × клубы читаются естественно |
| вектор ветра | скорость и направление | 2–8 блоков/с; держите один и тот же вектор в поле и в отображении |
| множитель покрытия | сколько света теряют нативные тела | 1.0 за облаком; ×0.5 для перистых |

## Ограничения и мелкий шрифт

- **Запекание заморожено.** `bloxdCloudTexture` выполняется один раз на тексель при загрузке пака (или смене его кода). Любое движение или морфинг — ветер, рост, растворение — обязано исходить из смещения *того, где вы читаете*. Запекание вообще не может читать `bloxdSeconds()` или какую-либо функцию кадра.
- **Текстура повторяется каждые 512 текселей.** Мир видит плитку в `512 × scale` блоков. При дефолтных 6 блоках/тексель это 3072 блока — дальше большинства дистанций прорисовки; если снижаете масштаб, следите за горизонтом.
- **Value-шум не замощает (кроме деталей в 1–2 текселя).** `bloxdValueNoise2d` и `Lattice` повторяются каждые 256 единиц; на текстуре в 512 текселей равномерно делятся только масштабы полутекселя. Более крупные замощения обязаны идти от `bloxdGradientNoise2dPeriodic`.
- **`bloxdCloudSignedDistance` квантован по текселям** и ограничен ±16. Края смягчаются на ~2 текселя; более широкие полутени требуют непрерывного поля, а не расстояния.
- **Покрытие — на пиксель, а не на тело.** Оно гасит звёзды, солнце и луну вместе — ровно то, что нужно за облаком, но нельзя сохранить звёзды видимыми сквозь дыру в облаке, скрывающую солнце.
- **Слой — плоскость.** У настоящих облаков есть высота и объём; одна плоскость не может перекрывать саму себя. Два слоя на разных высотах (узор C5 дважды с разными полями) имитируют главные эффекты — параллакс между ярусами и ярус над камерой при полёте.
- **Light-хуки читают текстуру; небо читает и то и другое.** Если light-хуки пропускают смещение ветра (или применяют другое), тени рассинхронизируются с облаками — всегда ходите через одну общую функцию отображения.
- **Жидкостные варианты компилируют light-хуки дважды** (с `BLOXD_ALPHA` / `BLOXD_SCENE_DEPTH` и без них); `pack_sunlight` не касается ни того ни другого, поэтому компилируется везде без guard'ов.

## Заметки о производительности

- Запекание бесплатно во время выполнения: 262 144 текселя, один раз, вне кадрового пути. Тратьте там щедро — три вызова шума на тексель потом ничего не стоят.
- Небо — горячая часть: C2/C6 стоят 3 вычисления градиентного шума (каждое ~1 чтение текстуры + ALU) плюс 2 чтения знакового расстояния на пиксель неба. Для неба в 1080p это нормально; если нужно дешевле, выбросьте непрерывное поле и выводите покрытие из текстуры + знакового расстояния (приняв края, квантованные по текселям).
- Light-хуки выполняются на каждом освещённом фрагменте: `pack_sunlight` — это 1–2 чтения текстуры и горсть ALU. Guard `bloxdLit()` пропускает его там, где освещение выключено.
- `bloxdCloudSignedDistanceAhead` существует, чтобы удешевить марши: из текселя, где он возвращает `r`, марш вдоль этого направления может пропустить следующие `abs(r) − 1` шагов — предлагаемые движком применения включают марши облачных теней к солнцу и поиск того, как далеко до ближайшего чистого просвета вдоль ветра.

## См. также

- [Рецепты неба, солнца и луны](sky.md) — скрыть-и-перерисовать, формы, звёзды, механизм покрытия
- [Солнце и луна](../internals/sun-and-moon.md) — что рисует сам движок
- [Хук текстуры облаков](../api/hooks.md) · [Чтение облаков и `bloxdSetCloudCover`](../api/functions.md) · [Функции шума](../api/functions.md)
- [Реализм: две школы](../guides/realism.md) · [Производительность](../guides/performance.md)
