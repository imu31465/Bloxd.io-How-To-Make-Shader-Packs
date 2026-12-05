# Препроцессор

> Целевой API: 5 · Статус: Analyzed (восстановлено из живого валидатора)

Условная компиляция поддерживает только `#define NAME` (без значения) / `#ifdef` / `#ifndef` / `#else` / `#endif`. `#` ставится в начале строки (внутри функций — можно). Сопоставление имён флагов нечувствительно к регистру; при неверном имени в `#ifdef` сообщение об ошибке перечисляет официальный набор.

## Флаги, определяемые паком

`#define NAME` объявляет флаг **вашего собственного пака**; проверяйте его через `#ifdef` / `#ifndef` где угодно в паке — в том числе из *другого файла*:

```wgsl
// light.wgsl — проверяет SHADOWS, который определяет pack.wgsl
#ifdef SHADOWS
fn packSunShadow() -> f32 { return bloxdShadow(); }
#endif
```

**Флаги определяются для всего пака.** Препроцессор собирает каждый `#define` из каждого файла *до* того, как вычислит хоть один `#ifdef`, поэтому порядок файлов для флагов никогда не важен. Референс определяет свои шесть переключателей в `pack.wgsl`, а `light.wgsl` — который при упорядочивании загрузчика по путям стоит *раньше* `pack.wgsl` — спокойно проверяет `#ifdef SHADOWS` ([Структура пака](../getting-started/pack-structure.md)). Переключатель живёт там, где читается лучше всего; он не обязан предшествовать своим использованиям.

`#ifdef` по флагу, который ваш пак никогда не определяет, просто даёт **false** — именно так переключатель фичи выключает фичу (закомментируйте строку `#define`, и каждый защищённый блок исчезнет). Исключение — зарезервированные имена: префикс `bloxd` принадлежит только движку, поэтому проверка имени, начинающегося с `bloxd` и не являющегося одним из трёх официальных макросов, проваливает валидацию, и сообщение перечисляет официальный набор.

Правила — словами валидатора:

- **Значений нет.** *"#define takes only a flag name; values use const."* Флаг — это вкл/выкл; число несёт `const`.
- **Имена движка запрещены.** *"Names starting with bloxd, in any case, are reserved for the engine, so packs can't #define them."*
- **Никаких define внутри условных блоков.** *"#define can't be inside #ifdef, #ifndef or #else; flags are defined for the whole pack."* Флаг не может быть условным, а `#undef` и `#elif` не существуют.
- **Существуют только пять директив.** Любая другая строка с `#`: *"A line starting with # must be #define, #ifdef, #ifndef, #else or #endif."* / *"`<name>` isn't supported; packs can use #define, #ifdef, #ifndef, #else and #endif."*
- **Один `#else` на блок.** Второй: *"This #ifdef or #ifndef already has an #else."* Осиротевший `#else`/`#endif`: *"… has no #ifdef or #ifndef to belong to."*

> Референс превращает каждую из шести фич во флаг (`SHADOWS`, `SCENE_DEPTH`, `SPARKLES`, `RINGS`, `ICE_GLINTS`, `CLOUDS`), чтобы код, константы и стоимость исчезали вместе при комментировании одной строки ([Архитектура пака](../guides/architecture.md)).

## Определённые макросы (3)

| Макрос | Где определён | Типичное применение |
|---|---|---|
| `BLOXD_STRICT` | варианты strict-игр (strict.terrain / strict.liquid / strict.model) | `#ifndef BLOXD_STRICT` вокруг целых вершинных хуков и `discard` |
| `BLOXD_ALPHA` | варианты, где существует `BloxdSurface.alpha` — все жидкостные + не-strict террейн/модели | обёртка кода, трогающего alpha |
| `BLOXD_SCENE_DEPTH` | все жидкостные варианты | обёртка вызовов `bloxdOpaqueBehind()` |

## Матрица макрос × вариант

| Вариант | `BLOXD_STRICT` | `BLOXD_ALPHA` | `BLOXD_SCENE_DEPTH` |
|---|---|---|---|
| `allow.terrain` | – | ✓ | – |
| `allow.liquid` | – | ✓ | ✓ |
| `allow.model` | – | ✓ | – |
| `allow.sky` | – | ✓ | – |
| `strict.terrain` | ✓ | – | – |
| `strict.liquid` | ✓ | ✓ | ✓ |
| `strict.model` | ✓ | – | – |
| `strict.sky` | ✓ | – | – |

Различия террейн / жидкость / модель / небо — это **отдельные программы, а не макросы**: `#ifdef BLOXD_TERRAIN` не существует.

## Удалённые макросы

- **`BLOXD_LIGHTING`** — удалён в v5. Состояние освещения — вопрос времени выполнения для [`bloxdLit()`](lighting.md#bloxdlit--гейт), а не ветка компиляции. Его использование проваливает валидацию с сообщением:

> *«BLOXD_LIGHTING was removed in apiVersion 5; test bloxdLit() in code instead.»*

Паттерн миграции v4:

```wgsl
// v4 (fails validation on v5)
#ifdef BLOXD_LIGHTING
fn bloxdTerrainLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight { ... }
#endif

// v5 (migrated)
fn bloxdTerrainLight(surface: BloxdSurface, light: BloxdLightIn) -> BloxdLight {
    if (!bloxdLit()) { return bloxdDefaultLight(surface, light); }
    // ... lighting-enabled processing
}
```

## Пример

```wgsl
fn bloxdTerrainSurface(s: BloxdSurfaceIn) -> BloxdSurface {
    var out = bloxdDefaultSurface(s);
    out.colour = out.colour * vec3f(1.0, 0.9, 0.8);
    #ifdef BLOXD_ALPHA                          // terrain has alpha only in allow
    out.alpha = s.alpha;
    #endif
    return out;
}

#ifndef BLOXD_STRICT                            // vertex hooks always need this guard
fn bloxdTerrainVertex(v: BloxdVertexIn) -> BloxdVertex {
    var out = bloxdDefaultVertex(v);
    out.position.y += sin(bloxdSeconds()) * 0.05;
    return out;
}
#endif
```

## Макросы формируют структуры

- `BloxdSurface.alpha` существует только внутри `#ifdef BLOXD_ALPHA`
- `bloxdOpaqueBehind()` вызываема только внутри `#ifdef BLOXD_SCENE_DEPTH`

См. [Структуры](structures.md#условные-поля--макросы).

## См. также

- [Начало работы: варианты](../getting-started/variants.md) · [Внутренности движка: валидация шейдеров](../internals/shader-validation.md)
