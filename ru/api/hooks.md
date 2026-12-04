# Хуки шейдеров

> Целевой API: 5 · Статус: Verified

Паки могут определять **10 хуков**. Три из четырёх целей рендера (программ) — Terrain / Liquid / Model — сочетаются с 3 стадиями пайплайна, все опциональны (отсутствие определения означает дефолт движка); четвёртая, Sky, — один-единственный хук. Отдельный хук `bloxdCloudTexture` запекает текстуру облаков (опционален).

## 10 хуков + хук текстуры облаков

| Хук | Программа | Стадия | Аргументы | Возвращает | Условие запуска |
|---|---|---|---|---|---|
| `bloxdTerrainVertex` | Terrain | vertex | `BloxdVertexIn` | `BloxdVertex` | только allow-варианты (**определить его в strict — само по себе ошибка**) |
| `bloxdTerrainSurface` | Terrain | surface | `BloxdSurfaceIn` | `BloxdSurface` | всегда |
| `bloxdTerrainLight` | Terrain | light | `BloxdSurface`, `BloxdLightIn` | `BloxdLight` | всегда |
| `bloxdLiquidVertex` | Liquid | vertex | `BloxdVertexIn` | `BloxdVertex` | только allow |
| `bloxdLiquidSurface` | Liquid | surface | `BloxdSurfaceIn` | `BloxdSurface` | всегда |
| `bloxdLiquidLight` | Liquid | light | `BloxdSurface`, `BloxdLightIn` | `BloxdLight` | всегда |
| `bloxdModelVertex` | Model | vertex | `BloxdVertexIn` | `BloxdVertex` | только allow |
| `bloxdModelSurface` | Model | surface | `BloxdSurfaceIn` | `BloxdSurface` | всегда |
| `bloxdModelLight` | Model | light | `BloxdSurface`, `BloxdLightIn` | `BloxdLight` | всегда |
| `bloxdSkyLight` | Sky | sky | `BloxdSkyIn` | `BloxdSky` | всегда |
| `bloxdCloudTexture` | (запекание текстуры облаков) | — | `vec2i` | `f32` | нужен, чтобы использовать функции текстуры облаков |

## Что рисует каждая программа

| Программа | Рисует | Вода, когда нет ни одного хука Liquid |
|---|---|---|
| **Terrain** | каждый блок, кроме воды и блочных моделей | — |
| **Liquid** | вода | **и на воде ни один хук Terrain не запускается** (вода сохраняет дефолтный вид) |
| **Model** | блочные модели (полублоки, ступени, растения, посевы, паутина), предметы в руках / выпавшие / в полёте, игроки, мобы, NPC, броня, косметика | — |
| **Sky** | земное небо (небо, которое видно в большинстве игр). Скайбоксы, солнце, луна и звёзды **хуком не перехватываются** | — |

В паках без хука Liquid **на воде не запускается ни один хук Terrain или Liquid** (поведение времён v4 «террейн покрывает воду» исчезло).

## Роли стадий

- **Vertex** — двигает позиции вершин (покачивание травы, волны). Вершинная анимация отключает весь пак в strict-играх, поэтому `#ifndef BLOXD_STRICT` обязателен
- **Surface** — выход материала: `colour` / `alpha` (условное) / `emission` / `enchantColour` / `overlayColour`
- **Light** — итоговый цвет; принимает выход surface плюс `BloxdLightIn`. Её возвращаемое значение — цвет на экране
- **Sky** — цвет неба, вычисляемый из `BloxdSkyIn` (см. ниже)

## Сигнатуры

Типы должны совпадать в точности (имена аргументов свободные):

```wgsl
fn bloxdTerrainVertex(vertex: BloxdVertexIn) -> BloxdVertex {
    return bloxdDefaultVertex(vertex);
}

fn bloxdTerrainSurface(surface: BloxdSurfaceIn) -> BloxdSurface {
    return bloxdDefaultSurface(surface);
}

fn bloxdTerrainLight(surface: BloxdSurface, light: BloxdLightIn) -> BloxdLight {
    return bloxdDefaultLight(surface, light);
}
// bloxdLiquid* / bloxdModel* take the same argument and return types

fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    return bloxdDefaultSkyLight(sky);
}

fn bloxdCloudTexture(texel: vec2i) -> f32 {
    // bake the cloud texture one texel at a time (see below)
    return 0.0;
}
```

## Хук неба (bloxdSkyLight)

Запускается при отрисовке земного неба (неба, которое видно в большинстве игр). Дефолтное земное небо — это ровно то, что возвращает `bloxdDefaultSkyLight(sky)`, вычисленное из настроек неба игры (`luminance` / `turbidity` / `rayleigh` / `tint`, …). Чтобы сделать собственное небо, начните с этого возвращаемого значения и перезапишите цвет.

- **Не перехватывается**: скайбоксы (`gloomy` / `interstellar` / `space_*`, …) и солнце, луна, звёзды. Они рисуются после хука и видны только через долю, оставленную чистой функцией `bloxdSetCloudCover`
- **Оверлеи**: туман, затем звёзды цикла дня/ночи, затем его солнце и луна рисуются поверх неба после этого хука (их непрозрачности — в `BloxdSkyIn`)
- **Небо для отражений**: хуки surface / light могут читать цвет неба в любом направлении через [`bloxdSky(direction)`](functions.md#bloxdsky)
- **Рецепты**: [Небо, солнце и луна](../recipes/sky.md) — скрыть нативные тела за `bloxdSetCloudCover` и нарисовать замены

## Хук текстуры облаков (bloxdCloudTexture)

Нужен, чтобы использовать `bloxdCloudTexel` / `bloxdCloudSignedDistance` / `bloxdCloudSignedDistanceAhead`. Текстура облаков имеет размер 512×512 (`bloxdCloudTextureSize`) и запекается по одному текселю за раз вне отрисовки (чтобы сдвинуть узор, смещайте читаемые тексели; чтобы не было шва, сделайте хук повторяющимся с периодом `bloxdCloudTextureSize`).

Внутри этого хука **можно читать функции шума**, но нельзя — аксессоры (`bloxdTexel`, …), производные, `discard`, функции, возвращающие одно и то же значение весь кадр (`bloxdEyePosition`, …), и `bloxdWorldPosition`.

Рецепты, которые её запекают и читают, — кучевые, перистые, дрейф, тени на земле — живут в [Рецептах облаков](../recipes/clouds.md).

## Ограничения вызовов специальных функций

Валидатор движка ограничивает, из каких хуков можно обращаться к определённым функциям (нарушения проваливают валидацию со специальными диагностиками «reaches»):

| Функция | Откуда вызывается | Guard |
|---|---|---|
| `bloxdTexel` | только surface/light-хуки | — |
| `bloxdTextureSize` | только surface/light-хуки | — |
| `bloxdTexelNeighbourhood` | только surface/light-хуки | — |
| `bloxdSky` | только surface/light-хуки (кроме `bloxdSkyLight`) | — |
| `bloxdOpaqueBehind` | surface/light-хуки (осмысленно в жидкостных вариантах) | `#ifdef BLOXD_SCENE_DEPTH` |
| `bloxdSetCloudCover` | только хук неба | — |

> `bloxdFragmentBlockPosition` больше нет в документированном заголовке, но движок по-прежнему вставляет и принимает её — см. [Функции: bloxdFragmentBlockPosition](functions.md#bloxdfragmentblockposition). Это была единственная специальная функция, вызываемая из вершинных хуков; в новом коде для вопроса «что это за блок» предпочитайте `flags`.

## Fallback и совместное использование

- Неопределённый хук → та стадия ведёт себя как дефолт движка (`bloxdDefaultVertex` / `bloxdDefaultSurface` / `bloxdDefaultLight` / `bloxdDefaultSkyLight`)
- **Разделяйте обработку между хуками** функцией области модуля, вызываемой из обоих:

```wgsl
fn sharedSurface(s: BloxdSurfaceIn) -> BloxdSurface {
    var out = bloxdDefaultSurface(s);
    out.colour *= vec3f(1.02);
    return out;
}

fn bloxdTerrainSurface(surface: BloxdSurfaceIn) -> BloxdSurface {
    return sharedSurface(surface);
}

fn bloxdModelSurface(surface: BloxdSurfaceIn) -> BloxdSurface {
    return sharedSurface(surface);
}
```

## См. также

- Официальный шаблон по умолчанию со всеми 10 хуками → [Начало работы: хуки шейдеров](../getting-started/hooks.md)
- Каждое поле каждой структуры → [Входные и выходные структуры](structures.md)
- Функции шума и чтение текстуры облаков → [Функции](functions.md)
- Внутренности вызова хуков → [Внутрянка движка: вызов хуков](../internals/hook-invocation.md)
