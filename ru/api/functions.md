# Функции

> Целевой API: 5 · Тип: техническая справка

Все функции, которые даёт заголовок. Текстурный API (`bloxdTexel` / `bloxdTextureSize` / `bloxdTexelNeighbourhood` / `bloxdTextureId*`) разобран в [API текстур](texture-api.md) — включая специальную функцию `bloxdOpaqueBehind`.

## Функции кадра (одно и то же значение весь кадр)

Собственная заметка заголовка: *"These functions return the same value for the entire frame."* Эти функции читают uniform `bloxdPackInputs`, поэтому вызывать их можно и из вершинных хуков, и из функций уровня модуля.

### bloxdEyePosition

```wgsl
fn bloxdEyePosition() -> vec3f
```

- **Возвращает**: позицию рендера камеры
- **Вызов возможен из**: всех хуков + функций уровня модуля
- **Применение**: векторы взгляда (`normalize(l.position - bloxdEyePosition())`), rim-подсветка, расчёты расстояний

### bloxdRenderOffset

```wgsl
fn bloxdRenderOffset() -> vec3i
```

- **Возвращает**: смещение в целых блоках. **Позиция рендера + это смещение = мировая позиция**
- **Смысл**: меняется по мере перемещений игрока; механизм, который держит позиции рендера около 0,0,0
- **Применение**: `bloxdWorldPosition()` читает его внутри себя

### bloxdSunDirection

```wgsl
fn bloxdSunDirection() -> vec3f
```
- **Возвращает**: единичный вектор к солнцу в мировой системе координат; **нулевой вектор, если в мире нет солнца**.
- **Важные факты**:
  - Если функция возвращает ненулевой вектор, направление Луны равно `-bloxdSunDirection()`. При нулевом значении фактическое направление Луны определить нельзя.
  - **Не передавайте нулевой вектор в `normalize`**. Сначала проверьте `dot(d, d) < 1e-8`, а при необходимости используйте фиксированное запасное направление.
  - Движок не предоставляет автоматический цикл дня и ночи. В стандартном небе Earth солнце остаётся примерно в направлении `(−0.56, 0.81, −0.18)` (высота ≈ 54°). Мир может реализовать собственный цикл, обновляя `inclination`; при этом меняются направления солнца и Луны.
- **Применение**: настройка цветовой температуры и направления света, проверка наличия солнца и создание фонового лунного освещения.

### bloxdShadowDirection

```wgsl
fn bloxdShadowDirection() -> vec3f
```

- **Возвращает**: единичный вектор направления, вдоль которого движется свет, отбрасывающий тени `bloxdShadow` (мировая ориентация). Днём — от солнца (или скайбокса), ночью — от луны. **Никогда не смотрит вверх** (0, когда солнце на горизонте)
- **Применение**: освещение, в котором тени и свет согласованы — [Тени](../guides/shadows.md)

### bloxdSeconds

```wgsl
fn bloxdSeconds() -> f32
```

- **Возвращает**: секунды с момента загрузки страницы
- **Точность**: как f32 — субмиллисекундная первые 4,5 часа
- **Применение**: анимация; повторяющиеся таймеры через `bloxdSeconds() % period`
- **Примечание**: в отличие от `bloxdTime()` из v2 (сбрасывается на 3600 с), эта функция не сбрасывается никогда

### bloxdLit

```wgsl
// Whether block and sky lighting is on. When it's off, BloxdLightIn's
// blockLight and heldLight are 0, and its skyLight and light colours are 1.
fn bloxdLit() -> bool
```

- **Возвращает**: включено ли блочное и небесное освещение
- **Новое в v5**: runtime-проверка, заменяющая ветвление времени компиляции `#ifdef BLOXD_LIGHTING` из v4
- **Гарантии при выключении** (заметка из заголовка): `blockLight` и `heldLight` равны 0, `skyLight` и цвета света (`ambientLightColour` / `skyLightColour`) равны 1
- **Применение**: гейт кода освещения:

```wgsl
fn bloxdTerrainLight(surface: BloxdSurface, light: BloxdLightIn) -> BloxdLight {
    if (!bloxdLit()) { return bloxdDefaultLight(surface, light); }
    var out = bloxdDefaultLight(surface, light);
    // ... lighting-enabled processing
    return out;
}
```

Использование `BLOXD_LIGHTING` даёт *"BLOXD_LIGHTING was removed in apiVersion 5; test bloxdLit() in code instead."*

## Преобразование координат

### bloxdWorldPosition

```wgsl
// Convert a render position to a world position, with possible f32 inaccuracy.
fn bloxdWorldPosition(position: vec3f) -> vec3f
```

- **Аргумент**: позиция рендера
- **Возвращает**: мировую позицию (`position + vec3f(bloxdRenderOffset())`)
- **Примечание**: точность f32 ограничена, поэтому дальние координаты могут нести погрешность (заметка из заголовка: *"with possible f32 inaccuracy"*)

### `bloxdFragmentBlockPosition`

```wgsl
fn bloxdFragmentBlockPosition(position: vec3f, normal: vec3f) -> vec3i
```

Эта функция **больше не входит в документированный заголовок** (до v4 входила), но движок по-прежнему принимает её и продолжает инжектить определение:

- **Валидатор**: она всё ещё в живой таблице сигнатур, поэтому проверка имён проходит во всех хуках (включая вершинные)
- **Выполнение**: генератор кода всё ещё инжектит определение в модули террейна/жидкости и обе модельные программы — террейн/жидкость получают `vec3i(floor(position - normal * 0.5)) + bloxdRenderOffset()`, модели — вариант со смещением в 1/64 блока, привязывающий установленные блочные модели к их ячейке
- **Оговорка**: это приватная внутренняя функция, и она может исчезнуть без предупреждения в будущей версии — используйте `bloxdWorldPosition()` для непрерывных значений и `flags` для «какой это блок» (об исключении из заголовка см. [История версий: v5](../history/v5.md))

Паки, написанные для v4 и вызывающие её, продолжают работать. Не используйте её в новом коде.

## Функции по умолчанию (собственное поведение движка)

### bloxdDefaultVertex

```wgsl
fn bloxdDefaultVertex(vertex: BloxdVertexIn) -> BloxdVertex
// impl: return BloxdVertex(vertex.position);
```

### bloxdDefaultSurface

```wgsl
fn bloxdDefaultSurface(surface: BloxdSurfaceIn) -> BloxdSurface
```

Пропускает `colour` как есть, передаёт `enchantColour` / `overlayColour` без изменений, обнуляет `emission` (и передаёт `alpha` в вариантах `BLOXD_ALPHA`). **Строить выходные структуры можно только через эту функцию.**

### bloxdDefaultLight

```wgsl
fn bloxdDefaultLight(surface: BloxdSurface, light: BloxdLightIn) -> BloxdLight
// impl:
//   let lit = bloxdLitColour(surface, light);
//   return BloxdLight(bloxdApplyFog(lit + surface.emission, light));
```

Буквально «применить рецепт движка, а затем применить туман к результату с добавленной эмиссией».

### bloxdDefaultSkyLight

```wgsl
fn bloxdDefaultSkyLight(sky: BloxdSkyIn) -> BloxdSky
```

Возвращает цвет земного неба в `sky.position`, вычисленный по настройкам неба игры (`luminance` вплоть до `tint`) — в точности так, как его рисует движок. Чтобы сделать собственное небо, начните с этого возвращаемого значения и перезапишите цвет ([Хуки шейдеров: хук неба](hooks.md#хук-неба-bloxdskylight)).

## Функции рецепта освещения

Собственный рецепт освещения движка, задокументированный как вызываемый WGSL — компонуйте или переопределяйте отдельные стадии. Пояснения и схема потока: [Освещение](lighting.md).

| Функция | Сигнатура | Роль |
|---|---|---|
| `bloxdShading` | `(light: BloxdLightIn) -> vec3f` | как материал и угол освещают грань (Ламберт × diffuse + emissive + ambient, clamp 0–1) |
| `bloxdWorldLight` | `(light: BloxdLightIn) -> vec3f` | свет мира в этой точке (ярчайший из блочного/небесного/ручного, с полом в `ambientLightColour`) |
| `bloxdLitColour` | `(surface: BloxdSurface, light: BloxdLightIn) -> vec3f` | цвет поверхности, освещённый так, как это делает движок (до эмиссии и тумана) |
| `bloxdApplyFog` | `(colour: vec3f, light: BloxdLightIn) -> vec3f` | применяет туман этого фрагмента (`mix(colour, fogColour, fogAlpha)`) |

## Теневые функции

Билд API v5 добавил в API паков настоящую систему солнечных/лунных теней движка — проекционные тени, следующие за солнцем, отбрасываемые блоками, игроками, мобами и предметами. Эти три функции (`bloxdShadow`, `bloxdAirShadow` и `bloxdAirShadowSteps`) **внедряются в скомпилированный модуль каждого пака** (как `bloxdFragmentBlockPosition`) и указаны в таблице функций валидатора, но отсутствуют в читаемом тексте заголовка.

### bloxdShadow

```wgsl
fn bloxdShadow() -> f32
```

- **Возвращает**: солнечный или лунный свет, достигающий этого фрагмента — **0 в тени, 1 на свету** — *новое в API v5*
- Кто отбрасывает: **блоки, игроки, мобы и предметы** (предмет в руке от первого лица исключён намеренно)
- Поведение (дословно из описания валидатора): затухает к 0 при заходе солнца/луны или когда грань отворачивается; **1 на гранях `flags.emissive`**; свет идёт вдоль `bloxdShadowDirection()`, поэтому тени есть и под безсолнечным небом
- **Вызов**: из surface-/light-хуков
- Рецепт: `let sun = mix(shadowColour, litColour, bloxdShadow());` — см. [Тени](../guides/shadows.md)

### bloxdAirShadow

```wgsl
fn bloxdAirShadow(t: f32) -> f32
```

- **Возвращает**: как `bloxdShadow()`, но в точке **между камерой (t = 0) и этим фрагментом (t = 1)** — *новое в API v5* — для световых столбов
- Отбрасывают только блоки (игроки и мобы — нет), размытые до целых блоков; `t` ограничен 0–1
- Рецепт: сэмплить несколько `t` вдоль луча взгляда и накапливать — [Тени](../guides/shadows.md)

### bloxdAirShadowSteps

```wgsl
fn bloxdAirShadowSteps(offset: f32, count: u32) -> f32
```

- **Возвращает**: среднее `bloxdAirShadow((i + offset) / count)` для `i = 0 to count - 1`, **за один вызов** — короткая запись для световых столбов
- Ограничение аргументов (дословно из описания валидатора): `offset` ограничивается 0–1, `count` — от 1 до 2²⁴
- **Вызов возможен из**: surface / light-хуков
- Рецепт: разбейте луч взгляда на `count` шагов и пусть один вызов `bloxdAirShadowSteps` сделает все сэмплы — проще, чем несколько вызовов `bloxdAirShadow`

## Небо, облака и шум

### bloxdSky

```wgsl
fn bloxdSky(direction: vec3f) -> vec3f
```

- **Возвращает**: цвет неба в заданном направлении — например, для отражений. То, что возвращает `bloxdSkyLight` под земным небом, или цвет скайбокса в играх, где он есть. Есть маленький диск солнца земного неба, но нет солнца, луны, звёзд и тумана, рисуемых поверх неба (в превью UI — один дневной цвет)
- **Примечание**: где `bloxdSkyLight` делает discard, там же discard делает и вызывающий
- **Вызов возможен из**: surface / light-хуков (**кроме `bloxdSkyLight`**) и функций, которые эти хуки вызывают

### bloxdSetCloudCover

```wgsl
fn bloxdSetCloudCover(cover: f32)
```

- **Смысл**: задаёт, насколько этот пиксель неба покрыт, от 0 (ясно, дефолт) до 1; засчитывается последний вызов. Звёзды, солнце и луна видны только через оставшуюся чистой долю
- **Вызов возможен из**: только хука неба (через `bloxdSky` ничего не делает)
- **Рецепты**: [скрытие нативного солнца за заменой](../recipes/sky.md), [облака, забирающие себе солнце](../recipes/clouds.md)

### Функции шума (8)

Заголовок даёт функции шума, читающие текстуру шума (`bloxdNoiseTexture` / `bloxdNoiseSampler` — привязывается движком). Вызывать можно из любого хука и из функций уровня модуля:

| Функция | Сигнатура | Характеристики |
|---|---|---|
| `bloxdValueNoise2d` | `(p: vec2f) -> vec4f` | гладкий value-шум; 4 независимых канала (каждый 0–1); повтор каждые 256 по x и y |
| `bloxdValueNoise2dLattice` | `(point: vec2i) -> vec4f` | случайные значения в целочисленных координатах (256 уровней); дешёвый хэш; повтор каждые 256 |
| `bloxdValueNoise3d` | `(p: vec3f) -> vec4f` | 3D value-шум; повтор каждые 256 вдоль x, y и z |
| `bloxdValueNoise2dSlope` | `(p: vec2f) -> vec3f` | `bloxdValueNoise2d(p).x` и его наклон (d/dx, d/dy) за одно чтение |
| `bloxdGradientNoise2d` | `(p: vec2f) -> f32` | симплексный (градиентный) шум с центром в 0,5, 0–1; повтор примерно каждые 209 по диагональным направлениям |
| `bloxdGradientNoise2dPeriodic` | `(p: vec2f, period: vec2f, seed: vec2i) -> vec2f` | 2D-симплекс, замощающий с периодом `period` (оба > 0); 2 независимых канала; бесшовные циклы |
| `bloxdGradientNoise3d` | `(p: vec3f) -> f32` | 3D-симплекс; кратчайший повтор — около 34 по диагональным направлениям |
| `bloxdGradientNoise4d` | `(p: vec4f) -> f32` | 4D-симплекс; бесшовные 2D-циклы со временем на окружности в z и w |

### Чтение текстуры облаков (3)

Читают текстуру облаков, определяемую хуком `bloxdCloudTexture` (без него непригодны):

| Функция | Сигнатура | Роль |
|---|---|---|
| `bloxdCloudTexel` | `(texel: vec2i) -> f32` | значение текстуры облаков в этом текселе (с заворотом) |
| `bloxdCloudSignedDistance` | `(texel: vec2i) -> f32` | знаковое расстояние, в текселях, до ближайшего текселя другого рода (не более ±16) |
| `bloxdCloudSignedDistanceAhead` | `(texel: vec2i, direction: vec2f) -> f32` | `bloxdCloudSignedDistance`, считающий только тексели впереди — марш в эту сторону может пропустить свои следующие `|r| - 1` шагов |

Рабочие рецепты всего этого — запекание, покраска неба, тени на земле — живут в [Рецептах облаков](../recipes/clouds.md).

## Специальные функции

### bloxdOpaqueBehind

```wgsl
fn bloxdOpaqueBehind() -> BloxdOpaqueBehind
```

- **Возвращает**: `BloxdOpaqueBehind` (`hit: bool`, `position: vec3f`, `distance: f32`)
- **Вызов возможен только из**: surface / light-хуков (текстура глубины — FRAGMENT-only)
- **Guard**: `#ifdef BLOXD_SCENE_DEPTH` (определён в жидкостных вариантах)
- **Смысл**: непрозрачная грань позади этого фрагмента (террейн, видимый сквозь воду); `hit == false` для неба
- **Переименование из v2**: `found` → `hit`
- **Подробный разбор**: [История версий: v3](../history/v3.md) («bloxdOpaqueBehind: the exact implementation») и [Внутреннее устройство движка](../internals/rendering-pipeline.md)

## См. также

- Использование функций освещения и их порядка → [Освещение](lighting.md)
- Текстурные функции → [API текстур](texture-api.md)
- Раскладка uniform `bloxdPackInputs` → [Формат пака](pack-format.md)
