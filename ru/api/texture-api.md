# API текстур

> Целевой API: 5 · Тип: техническая справка

API для чтения собственных текстур игры: три функции, семейство именованных констант и четыре входных поля. Однострочник от самого заголовка: *"This face's texture. Compare with `bloxdTextureId*`."*

## bloxdTexel

```wgsl
fn bloxdTexel(textureId: u32, uv: vec2f, mipLevel: f32) -> vec4f
```

- **Вызов возможен только из**: **surface / light-хуков** (дотянуться до неё из вершинного хука не выйдет — падает с диагностикой «reaches»)

Читает тексел **в точности так же, как собственный сэмплер движка** — тот же атлас `texture_2d_array<f32>`, тот же сэмплер, `textureSampleLevel` на `round(mipLevel)` — поэтому прочитанный тексел структурно совпадает с текселом, который нарисовал движок.

### Что читает `bloxdTexel`, зависит от пайплайна

Движок генерирует отдельное определение `bloxdTexel` для каждого пайплайна, поэтому у одной функции три поведения:

| Пайплайн | `textureId == 0` | Ненулевой `textureId` | Примечания |
|---|---|---|---|
| **Атласные пайплайны** — террейн, жидкость и блочные модели, рисуемые из атласа блоков | `vec4f(1.0)` (белый — «нет текстуры») | сэмплит **эту запись атласа** | именованные константы применимы; анимация и поворот автоматические |
| **Пайплайны с собственными текстурами** — модели, чей меш несёт собственную диффузную текстуру (скины игроков, текстуры мобов, спрайты предметов) | сэмплит **собственную текстуру меша** по переданному uv | `vec4f(1.0)` (белый) | в области видимости ровно одна текстура; именованные константы неприменимы |
| **Пайплайны без текстур** | белый | белый | заглушка; `bloxdTextureSize() -> vec2u(1u)` |

Семантика атласных пайплайнов подробно:

- **`textureId == 0` возвращает `vec4f(1.0)` (белый).** Это id «нет текстуры»; грани без текстуры несут 0 во всех четырёх входных полях, поэтому вызов `bloxdTexel(surface.textureId, ...)` всегда безопасен
- **Анимированные текстуры автоматически возвращают текущий кадр.** Кадры идут по игровому таймеру анимации — остановить их или шагать нельзя, да и не понадобится
- **`mipLevel` клампится в точности как у движка**: `clamp(round(mipLevel), 0, textureNumLevels(textureAtlas0) - 1)`; мипы вне диапазона сатурируются, а не дают ошибку
- **Собственный `textureRotation` фрагмента применяется к переданному uv** (см. ниже)

`textureId` на атласных пайплайнах **1-based**: `bloxdTextureIdGrassTop` — это id, а слой атласа, который движок для него сэмплит, — `id - 1`. id стабильны по *имени* текстуры, а не по слоту атласа — движок перетасовывает атлас между билдами, но сравнение по имени сохраняет смысл.

### Универсальный шаблон вызова

```wgsl
// Works in every pipeline: on atlas faces it samples the atlas entry;
// on own-texture models textureId is 0 and it samples the model's own texture.
let texel = bloxdTexel(surface.textureId, fract(surface.uv), surface.mipLevel);
```

`surface.colour` уже содержит `texture × tint × ambient occlusion` (скины и тинты включены), поэтому чтение текселов нужно для *дополнительной* детализации — оценок яркости, эффектов по конкретным текстурам, — а не для восстановления базового цвета.

## bloxdTextureSize

```wgsl
fn bloxdTextureSize(mipLevel: f32) -> vec2u
```

- **Вызов возможен только из**: surface / light-хуков

`textureDimensions(textureAtlas0, <клампнутый mip>)`. Каждая текстура занимает один слой массива, поэтому это ещё и *размер в текселах любой отдельной текстуры на этом мипе* (все блочные текстуры одного уровня атласа имеют одинаковый квадратный размер).

```wgsl
// texel-aligned resampling for a "pixel-art" look
let size = bloxdTextureSize(surface.mipLevel);
let uv = fract(surface.uv);
let texel = bloxdTexel(surface.textureId, uv, surface.mipLevel);
```

## bloxdTexelNeighbourhood

```wgsl
fn bloxdTexelNeighbourhood(textureId: u32, uv: vec2f, mipLevel: f32) -> array<vec4f, 9>
```

- **Аргументы**: те же, что у `bloxdTexel` (id текстуры, UV, уровень мипа)
- **Возвращает**: тексел, который читает `bloxdTexel`, плюс окружающие его 3×3 — всего 9 сэмплов
- **Вызов возможен только из**: surface / light-хуков

`[(dy + 1) * 3 + dx + 1]` — тексел, отстоящий от `uv` на `dx`/`dy` текселов (`dx` / `dy` равны −1, 0 или 1); `[4]` — сам `uv`. Вместо чтения соседних текселов по одному вызову `bloxdTexel` за раз вы получаете их все одним вызовом.

Используйте её для видов, построенных на разнице соседних текселов (выделение краёв на уровне текселов, детализация по контрасту яркости и т.п.).

## Собственные текстуры моделей (textureId: 0)

Заметка из заголовка: *"These are all 0 if the face has no texture. **Most models use textureId 0.**"* — у большинства модельных граней нет *атласной* текстуры, потому что их меши несут собственные текстуры:

- **Скины игроков** и прочие неатласные текстуры моделей (мобы, спрайты предметов) приходят как `textureId: 0`
- В этих пайплайнах `bloxdTexel(0u, uv, mip)` сэмплит **собственную текстуру меша** (см. таблицу выше); любой ненулевой id возвращает белый — атласа в области видимости нет
- Поля из заголовка работают как задокументировано: `uv` покрывает текстуру модели от 0 до 1, `mipLevel` — мип грани
- **`bloxdTextureSize()`** сообщает размер *той текстуры, которую сэмплит пайплайн*: атласа — в атласных пайплайнах, собственной текстуры модели — в пайплайнах с собственными текстурами

Эффекты, имеющие смысл только на атласных гранях, стоит оберегать guard'ом:

```wgsl
fn bloxdModelSurface(surface: BloxdSurfaceIn) -> BloxdSurface {
    var out = bloxdDefaultSurface(surface);
    if (surface.textureId != 0u) {
        // only faces whose texture lives in the block atlas (block models)
        let t = bloxdTexel(surface.textureId, fract(surface.uv), surface.mipLevel);
        out.colour = mix(out.colour, t.rgb, 0.2);
    }
    return out;
}
```

- **Скины против атласа**: атлас отображает *имена* текстур в слои и сравним через `bloxdTextureId*`. Собственные текстуры моделей (скины) в этом пространстве имён не живут и приходят с id 0. `surface.colour` уже содержит skin × tint — работайте от него

## bloxdTextureId*: именованные константы текстур

Каждое пригодное имя текстуры становится сравнимой `const`. **Правописание — имя файла в CamelCase**:

| Файл текстуры | Константа | Примечание |
|---|---|---|
| `grass_top.png` | `bloxdTextureIdGrassTop` | собственный пример движка |
| `lava0.png` (кадры `lava0`–`lava7`) | `bloxdTextureIdLava` | семейство анимации: суффиксы кадров отпадают от канонического имени |
| `black_portal0.png` (кадры 0–3) | `bloxdTextureIdBlackPortal` | то же правило |
| `radar_screen0` (повёрнутые копии `[rot[1`–`[rot[4`) | `bloxdTextureIdRadarScreen0` | семейство поворотов: сворачивается к корневому имени |

### Правила правописания и свобода именования

- **Правило генерации** (восстановлено из валидатора): разрежьте имя по не-буквенно-цифровым последовательностям, капитализируйте каждую часть и склейте после префикса `bloxdTextureId`
- **Регистр и подчёркивания не различаются**: обратное сопоставление (имя, написанное паком, → имя в реестре) сворачивает и ваше написание, и написание движка, поэтому, напр., `bloxdTextureIdGrassTop` и `bloxdTextureId_grass_top` разрешаются в **одну и ту же константу**
- **Анимированные текстуры не принимают номер кадра**: `lava` — имя; `lava0` — отдельная ошибка
- **Семейства поворотов используют корневое имя**: написание варианта повёрнутой копии даёт специальное сообщение

### Ошибки разрешения имён (дословно из валидатора)

> **Опечатка в префиксе / регистр:** `bloxdTextureIdGrassTop isn't part of the shader pack API. Texture names start with exactly bloxdTextureId: did you mean bloxdTextureIdGrassTop?`
>
> **Кадр анимации:** `...names a frame of the animated texture lava: use bloxdTextureIdLava, which bloxdTexel animates.`
>
> **Повёрнутая копия:** `...names a turned copy of radar_screen0: use bloxdTextureIdRadarScreen0, which bloxdTexel turns as each face shows it.`
>
> **Неоднозначно после сворачивания:** `...could name X and Y, which differ only by case or underscores, so it can't be used.`
>
> **Не найдено (с подсказкой):** `There's no texture called X. Did you mean bloxdTextureIdY?` — порог подсказки — расстояние Левенштейна `max(2, floor(len/4)) + 1`
>
> **Не найдено (без подсказки):** `There's no texture called X. Texture names are the file names texture packs use, as in bloxdTextureIdGrassTop for grass_top.png; BLOCK_TEXTURES.md lists them.`

> `BLOCK_TEXTURES.md` в этом сообщении — собственный внутренний список имён текстур игры, на который ссылается валидатор движка; это не страница данного сайта. Эквивалент здесь — [Каталог текстур](texture-catalog.md).

### Выдаются только константы, на которые есть ссылки

Блок `bloxdTextureId*` заголовка генерируется **на каждый пак** из имён, которые он реально использует, — пак с 3 константами получает 3 строки `const`, а не ~900.

## Входные поля

Четыре текстурных поля в `BloxdSurfaceIn` / `BloxdLightIn`:

| Поле | Тип | Описание |
|---|---|---|
| `textureId` | `u32` | текстура этой грани; сравнивайте с `bloxdTextureId*`; 0 = нет |
| `textureRotation` | `u32` | четверти оборота по часовой стрелке (0–3), применяются `bloxdTexel` |
| `uv` | `vec2f` | текстура покрывает 0–1; рисуется `fract(uv)` |
| `mipLevel` | `f32` | уровень мипа: 0 = полный размер, 1 = половина… |

## Тонкость с поворотом — нейтральный сэмплер

`bloxdTexel` контр-вращает переданный вами uv на `textureRotation` **текущего фрагмента** — независимо от того, какой id вы передали. Два типичных случая:

- **Ресемплинг собственной текстуры этой грани** с `surface.uv` — uv находится в повёрнутой системе координат грани, и контр-поворот возвращает его в пространство атласа; задуманное основное применение
- **Сэмплинг другой текстуры** с uv в пространстве атласа, пока грань повёрнута, — контр-поворот всё равно срабатывает, и выборка попадает повёрнутой. В этом и ловушка

Движок не может узнать поворот конкретной текстуры (поворот — данные геометрии грани) и всегда использует значение фрагмента. Чтобы сэмплить другую текстуру нейтрально к повороту, поверните uv заранее на ту же четверть оборота, чтобы её погасить:

```wgsl
// Rotation-neutral texel sampling: pre-rotate uv so bloxdTexel's counter-rotation
// (by this face's textureRotation) cancels out. Pass surface.textureRotation as r.
fn texelNeutral(id: u32, uv: vec2f, mip: f32, r: u32) -> vec4f {
    var turned = uv;
    if (r == 1u) {
        turned = vec2f(1.0 - uv.y, uv.x);
    } else if (r == 2u) {
        turned = vec2f(1.0 - uv.x, 1.0 - uv.y);
    } else if (r == 3u) {
        turned = vec2f(uv.y, 1.0 - uv.x);
    }
    return bloxdTexel(id, turned, mip);
}
```

(`textureRotation == 0` в коррекции не нуждается. Большинство граней несёт 0, но дистрибутивные паки не должны на это полагаться.)

## Разобранные примеры

### Эмиссия из яркости тексела

Возьмите сэмпл на один мип выше мипа грани — мягкое «блочное» среднее, устойчивое к дистанции:

```wgsl
fn bloxdTerrainSurface(surface: BloxdSurfaceIn) -> BloxdSurface {
    var out = bloxdDefaultSurface(surface);
    let avg = bloxdTexel(surface.textureId, surface.uv, surface.mipLevel + 1.0);
    let lum = dot(avg.rgb, vec3f(0.2126, 0.7152, 0.0722));
    if (surface.flags.emissive) {
        out.emission += avg.rgb * lum * 0.5;
    }
    return out;
}
```

### Эффекты для конкретных текстур

Сравнивайте `textureId`, чтобы выделить избранные текстуры (официальный способ, напр., заставить руды искриться):

```wgsl
fn bloxdTerrainLight(surface: BloxdSurface, light: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(surface, light);
    if (light.textureId == bloxdTextureIdDiamondOre) {
        let p = bloxdWorldPosition(light.position);
        let s = sin(bloxdSeconds() * 3.0 + p.x * 2.7 + p.y * 1.3 + p.z * 4.1);
        out.colour += vec3f(0.35, 0.45, 0.55) * max(0.0, s);
    }
    return out;
}
```

### Дистанционное размытие в стиле глубины резкости

```wgsl
fn bloxdTerrainSurface(surface: BloxdSurfaceIn) -> BloxdSurface {
    var out = bloxdDefaultSurface(surface);
    let d = distance(surface.position, bloxdEyePosition());
    if (d > 40.0 && surface.textureId != 0u) {
        let own = bloxdTexel(surface.textureId, surface.uv, surface.mipLevel);
        if (any(abs(own.rgb - vec3f(0.0)) > vec3f(1e-6))) {          // division guard
            let blur = clamp((d - 40.0) / 60.0, 0.0, 3.0);
            let t = bloxdTexel(surface.textureId, surface.uv, surface.mipLevel + blur);
            out.colour = t.rgb / own.rgb * out.colour;
        }
    }
    return out;
}
```

(Трюк с отношением сохраняет движковое `colour = texture × tint × AO`: деление смешанного тексела на исходный отменяет содержимое текстуры, оставляя только коэффициент размытия, который перемножается обратно в `surface.colour`. Белые показания — грани без текстуры — заставляют проверку пропустить эффект.)

## Куда не дотягивается текстурный API

- **Из вершинных хуков вызвать нельзя** — диагностики «reaches» её отклоняют
- **Добавить текстуры нельзя** — атлас принадлежит движку; API только читает его. Собственные текстуры остаются задачей системы текстур-паков
- **Конфигурации рендерера без атласа деградируют до заглушек** — `bloxdTextureSize() -> vec2u(1u)` и `bloxdTexel(...) -> vec4f(1.0)`, при этом четыре входа несут `0u, 0u, vec2f(0.0), 0.0`. Код, написанный под настоящий атлас, по-прежнему компилируется и выполняется — он просто видит белые текселы и размер 1×1. Код, терпимый к `textureId == 0`, терпим и к этому

## См. также

- **Все 896 пригодных имён** → [Каталог текстур](texture-catalog.md)
- [Внутреннее устройство движка: реестр текстур](../internals/texture-registry.md) · [Сэмплинг текстур](../internals/texture-sampling.md)
