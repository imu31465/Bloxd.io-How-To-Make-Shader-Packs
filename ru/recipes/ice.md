# Рецепты льда

> Целевой API: 5 · Статус: Analyzed (приёмы извлечены из референсного пака «Ultra», `preset_ultra`; каждый блок кода проходит WGSL-валидатор во всех 8 вариантах — на устройстве пока не проверено)

Движок освещает лёд как любой другой блок. Что пак может добавить: **направленный блеск** от полувектора, блики, которые **включаются сразу на целые секунды и на фиксированных текселях** (а не ползающее мерцание), и выбеливание, благодаря которому яркий лёд читается как бледная плотная замёрзшая вода, а не белый пластик. Референсный пак обрабатывает полупрозрачную текстуру `ice` особым образом, а `ice_brick` (непрозрачный блок) оставляет с обычным освещением — обе живут в [каталоге текстур](../api/texture-catalog.md) как `bloxdTextureIdIce` / `bloxdTextureIdIceBrick`.

Всё здесь — работа террейнного light-хука: лёд — это блок, поэтому его хуки — хуки террейна с ветвлением по `textureId`.

## I1. Ветвление по текстуре льда

**Что даёт.** Ледовое затенение только для полупрозрачного блока льда, всё остальное нетронуто.

```wgsl
fn bloxdTerrainLight(surface: BloxdSurface, light: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(surface, light);
    if (light.textureId == bloxdTextureIdIce) {
        // ice-specific colour (the sections below fill this in)
        out.colour *= vec3f(0.808, 1.036, 0.944);
    }
    return out;
}
```

**Ограничения.** `textureId` — **0 для большинства граней моделей** (текстуры принадлежат модели) — модельные хуки не должны по нему ветвиться; террейнный хук видит id атласа. `ice_brick` — *другая* текстура, и её сознательно не выделяют: она непрозрачна, и непрозрачные кирпичи, освещённые как лёд, светились бы ночью. Сравнивайте по именованной константе, никогда по номеру ([Как работает реестр текстур](../internals/texture-registry.md)).

## I2. Освещение граней льда: кривая, а не масштабирование

**Что даёт.** Лёд, сохраняющий свой стеклянный, зависящий от направления вид: яркий на обращённых к солнцу гранях, но спадающий *быстрее линейного* — степенная кривая на направленном члене игры плюс масштабированный ambient.

**Математический принцип.** Движковый `directional` (суммированный Ламберт) отвечает линейно; возведение его в степень < 1 (`pow(directional, 0.876)`) *поднимает* середину диапазона — грани между «смотрит на солнце» и «стоит ребром» остаются видимыми, а поставленные ребром всё равно гаснут. Референс сначала умножает на фиксированный свет грани (`0.483 · directional^0.876`), чтобы кривая и усиление были независимыми регуляторами, и масштабирует ambient на 1.18, чтобы внутренние грани не серели.

```wgsl
const packIceFaceLight = 0.483;   // directional light on ice: this
const packIceFaceCurve = 0.876;   // times it, raised to this power
const packIceAmbient = 1.179;     // ambient light times this
const packIceTint = vec3f(0.808, 1.036, 0.944);

fn bloxdTerrainLight(surface: BloxdSurface, light: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(surface, light);
    if (light.textureId == bloxdTextureIdIce && bloxdLit()) {
        var faces = light;
        faces.directional = packIceFaceLight
            * pow(max(light.directional, 1e-6), packIceFaceCurve);
        faces.ambient = light.ambient * packIceAmbient;
        // Re-light the albedo with the rebuilt face terms (engine path).
        out.colour = surface.colour * packIceTint
            * saturate(faces.ambient + faces.directional * faces.diffuse
                + faces.emissive);
        out.colour = bloxdApplyFog(out.colour, light);
    }
    return out;
}
```

**Настройка.** `packIceFaceLight` задаёт общую яркость (0.4–0.6); `packIceFaceCurve` — форму спада: 1.0 — собственный линейный отклик игры, ниже (0.8–0.9) — стекляннее, выше (1.1–1.3) — жёстче, как камень. Эти три числа — калибровка референсного пака под *его* грейдинг (L7 в [Рецептах освещения](lighting.md)); перенастройте их под собственный грейдинг.

**Ошибки и исправления.** Лёд тёмный в полдень: ваш грейд умножается дважды — применяйте освещение граней *или* дефолт движка, но не оба (референс пересобирает цвет от `surface.colour`, отбрасывая `litColour` только для льда). `max(directional, 1e-6)` важен: `pow` от 0 в дробную степень — неопределённая территория, которую одни драйверы считают нулём, другие NaN.

## I3. Широкий блеск

**Что даёт.** Мягкий блик, путешествующий по льду, пока вы идёте, — широкий родственник спекулярного лепестка, достаточно дешёвый и стабильный, чтобы выполняться на каждом фрагменте льда.

**Математический принцип.** Смотренность по полувектору Блинна — `dot(normal, normalize(toEye + sunDir))` — возведённая в *низкую* степень (4) и гейтнутая трижды: солнце взошло (`smoothstep(0, 0.2, sun.y)`), небо открыто (`smoothstep(0.45, 0.98, skyLight)`), и (с настоящими тенями) фрагмент вне тени. Блеск использует **движковый skyLightColour**, а не собственный тинт солнца, поэтому следует тому небу, которое показывает игра (или небу другого пака).

```wgsl
const packIceSheen = 0.1377;      // the sun's sheen strength
const packIceSheenFocus = 4.0;    // higher is narrower

fn bloxdTerrainLight(surface: BloxdSurface, light: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(surface, light);
    if (light.textureId == bloxdTextureIdIce && bloxdLit()) {
        let sunDirection = bloxdSunDirection();
        let eye = bloxdEyePosition();
        let halfway = normalize(eye - light.position) + sunDirection;
        let facing = saturate(dot(light.normal, halfway)
            / max(length(halfway), 1e-4));
        let shown = smoothstep(0.0, 0.2, sunDirection.y)
            * smoothstep(0.45, 0.98, light.skyLight);
        // Sunlit: with real shadows, multiply by bloxdShadow() here (I4).
        out.colour += light.skyLightColour * shown * packIceSheen
            * pow(facing, packIceSheenFocus);
        out.colour = bloxdApplyFog(out.colour, light);
    }
    return out;
}
```

**Настройка.** `packIceSheenFocus` 2–8: низкие значения читаются как блеск, высокие — как пятно. Цвет блеска: `skyLightColour` следует небу; замените его на солнечный тинт (в духе `sunColour`, см. [Рецепты воды W6](water.md)), если хотите золотистый вечерний лёд.

## I4. Стабильные блики на мировых текселях

**Что даёт.** Центральный элемент: искры, принадлежащие *самому льду*, — каждый блик живёт на одном фиксированном текселе, полностью включается на мгновение каждые 5–10 секунд, затем отдыхает. Поле мерцает; ни один пиксель не ползает.

**Математический принцип.** Четыре идеи, все из одного и того же 3D-хеша.

1. **Стабильная в мире идентичность текселя** — `floor(position·8 − normal·0.5)` это тексель прямо внутри грани; `+ renderOffset·8` переводит его в мировые координаты, чтобы один и тот же кристалл льда хранил одни и те же случайные значения, где бы вы ни стояли. (Смещение `− normal·0.5` не даёт приграничным пикселям прыгать между хешами двух текселей — см. [Рецепты воды W8](water.md).)
2. **Вычисление на весь тексель** — яркое пятно вычисляется **в центре текселя**, а не в позиции фрагмента. Весь тексель тогда смотрит на свет или нет — как единое целое: в этом разница между «бликающими текселями» и попиксельным мерцанием.
3. **Разрежённый отбор** — `random.z >= 1 − share·highlight`: кандидатами становятся лишь доля текселей *внутри яркого пятна*, поэтому отражательная дорожка солнца искрится плотно, а остальной лёд остаётся тихим.
4. **Мигание с рабочим циклом** — безопасный к завороту часовой цикл (`hourCycle`, [Математический инструментарий](math.md)) со своим для каждого текселя случайным периодом (5–10 с) и фазой; блик включён фиксированную долю своего цикла. А количество белизны — *четвёртое* случайное значение, хешированное из текселя далеко выше (`texel + (0, 1048576, 0)`), поэтому оно независимо от первых трёх без ещё одной конструкции хеша.

```wgsl
fn pack_hashCell(cell: vec3i) -> vec3f {
    // PCG3D (Jarzynski & Olano, "Hash Functions for GPU Rendering"):
    // three random values per whole-number cell.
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
// 0-1 through a cycle that runs a whole number of times per hour, so
// bloxdSeconds()'s 3600 s wrap never jumps.
fn pack_hourCycle(cyclesPerHour: f32, offset: f32) -> f32 {
    let hour = (bloxdSeconds() % 3600.0) / 3600.0;
    return fract(hour * floor(cyclesPerHour) + offset);
}

const packBlockTexels = 8.0;      // texels along a block's texture
const packIceGlintShare = 0.34;   // share of texels that can glint
const packIceGlintFocus = 4.0;    // highlight tightness for the picking
const packIceGlintFloor = 0.4;    // wider floor so edges get candidates
const packIceGlintOn = 0.15;      // share of its 5-10 s cycle a glint is on
const packIceGlintColour = vec3f(0.92, 1.0, 1.0);

// How much this texel glints right now (0 or a whitening amount).
fn pack_iceGlint(light: BloxdLightIn, sunlit: f32) -> f32 {
    let sunDirection = bloxdSunDirection();
    let eye = bloxdEyePosition();

    // World-stable texel identity.
    let texel = floor(light.position * packBlockTexels - light.normal * 0.5);
    let worldTexel = vec3i(texel) + bloxdRenderOffset() * i32(packBlockTexels);
    let random = pack_hashCell(worldTexel);

    // The highlight at the texel's centre, so it glints or doesn't as a whole.
    let centre = (texel + 0.5 + light.normal * 0.5) / packBlockTexels;
    let centreHalfway = normalize(eye - centre) + sunDirection;
    let centreFacing = saturate(dot(light.normal, centreHalfway)
        / max(length(centreHalfway), 1e-4));
    let highlight = max(pow(centreFacing, packIceGlintFocus),
        centreFacing * packIceGlintFloor);

    // Sparse candidates inside the highlight, each on its own 5-10 s cycle.
    let picked = random.z >= 1.0 - packIceGlintShare * highlight;
    let cycle = pack_hourCycle(360.0 + random.x * 360.0, random.y);
    let on = picked && cycle < packIceGlintOn;
    if (!on) {
        return 0.0;
    }

    // A fourth random value: the hash of a texel far above.
    let whiteness = pack_hashCell(worldTexel + vec3i(0, 1048576, 0)).x;
    let shown = smoothstep(0.0, 0.2, sunDirection.y)
        * smoothstep(0.45, 0.98, light.skyLight) * sunlit;
    return shown * whiteness;
}

fn bloxdTerrainLight(surface: BloxdSurface, light: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(surface, light);
    if (light.textureId == bloxdTextureIdIce && bloxdLit()) {
        let glint = pack_iceGlint(light, 1.0);
        // The glint colour: ice tinted towards its own pale colour.
        out.colour = mix(surface.colour * vec3f(0.808, 1.036, 0.944),
            packIceGlintColour * max(surface.colour.r,
                max(surface.colour.g, surface.colour.b)), glint);
        out.colour = bloxdApplyFog(out.colour, light);
    }
    return out;
}
```

**Настройка.** `packIceGlintShare` 0.2–0.5 в сочетании с `packIceGlintOn` 0.1–0.25: больше текселей включаются дольше, или меньше и ярче — второе читается холоднее. Разброс цикла `360 + random·360` даёт периоды 5–10 с; расширьте его для более ленивого льда. Смещение `1048576` может быть любым другим целым — см. [подсоленные ячейки](math.md); далёкая ячейка — лишь перестраховка.

**Ошибки и исправления.**
- **Блики ползают вместе с камерой** — вы хешировали render-тексели без `bloxdRenderOffset()·8`.
- **Блики мерцают внутри одного текселя** — вы вычислили `facing` на фрагменте, а не в центре текселя.
- **Все тексели мигают синхронно** — вы разделили один цикл на всех; и период, и фаза обязаны приходить из собственного хеша текселя.
- **Блики под крышами / ночью** — пропущены гейты `shown` (высота солнца, skyLight, тень).
- **Загорается всё яркое пятно вместо искрения** — `picked` всегда истинен: доля умножает *яркое пятно* (`share·highlight`), поэтому кандидаты существуют в основном внутри него.

**Производительность.** Один PCG3D (плюс второй для белизны, только на текселях в состоянии `on`) и один `pow` на фрагмент льда. Не бесплатно, но ограничено: гейтните это за дистанцией прорисовки и помните, что `textureId == ice` уже исключает большую часть мира.

## I5. Блики с сохранением AO и выбеливание по яркости

**Что даёт.** Две проблемы интеграции решены: блики, которые *гаснут, уходя в углы*, вместо того чтобы освещать их (с сохранением ambient occlusion), и яркий лёд, становящийся **бледным и малонасыщенным** — как слежавшийся снег, — вместо клиппинга в белый пластик.

**Математический принцип.** Ambient occlusion живёт в `surface.colour` (это texture × tint × AO). Тексели льда почти белые (пик 0.97–1) *до* AO, поэтому AO проявляется как сниженный пик — а значит: масштабирование цвета блика собственным пиковым каналом текселя (`peak(colour)`), со степенной кривой на направленном члене грани для дополнительной глубины, сохраняет затенение. Выбеливание: оцените, «насколько ярким это было бы под открытым небом днём», переосветив с `skyLight = 1` (чтобы оценка была одинаковой и в пещерах, и ночью), затем `smoothstep` из диапазона яркости в смешение к `vec3f(peak)` — серый в смысле *равных каналов*, что читается как бледность, а не насыщение до белого.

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
fn pack_hourCycle(cyclesPerHour: f32, offset: f32) -> f32 {
    let hour = (bloxdSeconds() % 3600.0) / 3600.0;
    return fract(hour * floor(cyclesPerHour) + offset);
}
fn pack_peak(colour: vec3f) -> f32 {
    return max(colour.r, max(colour.g, colour.b));
}

const packBlockTexels = 8.0;
const packTopFaceLight = 0.9;      // the game's directional light on top faces
const packIceGlintShare = 0.34;
const packIceGlintFocus = 4.0;
const packIceGlintFloor = 0.4;
const packIceGlintOn = 0.15;
const packIceGlintCurve = 0.735;   // glints dim on dim faces: a power
const packIceTint = vec3f(0.808, 1.036, 0.944);
const packIceGlintColour = vec3f(0.92, 1.0, 1.0);
const packIcePaleFrom = 0.928;     // paler from this brightness
const packIcePaleTo = 1.031;       // fully by this
const packIcePale = 0.346;         // this far towards grey
const packIceSheen = 0.1377;
const packIceSheenFocus = 4.0;
const packIceSheenLift = 0.469;    // sheen brightens by it times this
const packIceSheenPale = 2.583;    // and pales by it times this

fn pack_iceGlintAmount(light: BloxdLightIn) -> f32 {
    let sunDirection = bloxdSunDirection();
    let eye = bloxdEyePosition();
    let texel = floor(light.position * packBlockTexels - light.normal * 0.5);
    let worldTexel = vec3i(texel) + bloxdRenderOffset() * i32(packBlockTexels);
    let random = pack_hashCell(worldTexel);
    let centre = (texel + 0.5 + light.normal * 0.5) / packBlockTexels;
    let centreHalfway = normalize(eye - centre) + sunDirection;
    let centreFacing = saturate(dot(light.normal, centreHalfway)
        / max(length(centreHalfway), 1e-4));
    let highlight = max(pow(centreFacing, packIceGlintFocus),
        centreFacing * packIceGlintFloor);
    let picked = random.z >= 1.0 - packIceGlintShare * highlight;
    let cycle = pack_hourCycle(360.0 + random.x * 360.0, random.y);
    if (!(picked && cycle < packIceGlintOn)) {
        return 0.0;
    }
    let whiteness = pack_hashCell(worldTexel + vec3i(0, 1048576, 0)).x;
    return smoothstep(0.0, 0.2, sunDirection.y)
        * smoothstep(0.45, 0.98, light.skyLight) * whiteness;
}

fn bloxdTerrainLight(surface: BloxdSurface, light: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(surface, light);
    if (light.textureId == bloxdTextureIdIce && bloxdLit()) {
        // 1. The sheen (I3), and the glint amount (I4).
        let sunDirection = bloxdSunDirection();
        let eye = bloxdEyePosition();
        let halfway = normalize(eye - light.position) + sunDirection;
        let facing = saturate(dot(light.normal, halfway)
            / max(length(halfway), 1e-4));
        let shown = smoothstep(0.0, 0.2, sunDirection.y)
            * smoothstep(0.45, 0.98, light.skyLight);
        let sheen = light.skyLightColour * shown * packIceSheen
            * pow(facing, packIceSheenFocus);
        let glint = pack_iceGlintAmount(light);

        // 2. AO-preserving glints: dim with the face's own light. Ice texels'
        // brightest channel is 0.97-1 before AO, so scaling the glint colour
        // by it keeps the occlusion.
        let faceLit = pow(saturate(light.directional / packTopFaceLight),
            packIceGlintCurve);
        let glinted = mix(surface.colour * packIceTint,
            packIceGlintColour * pack_peak(surface.colour), glint * faceLit);

        // 3. Paler where brightest, judged outdoors by day (so the judgement
        // is the same anywhere), and in the sheen.
        let lift = sheen * packIceSheenLift;
        var outdoors = light;
        outdoors.skyLight = 1.0;
        let outdoorPeak = pack_peak(glinted * saturate(
            outdoors.ambient * 1.179 + outdoors.directional
            * outdoors.diffuse) + lift);
        let edge = smoothstep(packIcePaleFrom, packIcePaleTo, outdoorPeak)
            * packIcePale;

        // 4. Light, then whiten past the peak.
        var faces = light;
        faces.directional = 0.483 * pow(max(light.directional, 1e-6), 0.876);
        faces.ambient = light.ambient * 1.179;
        let lit = glinted * saturate(faces.ambient
            + faces.directional * faces.diffuse + faces.emissive) + lift;
        let pale = saturate(edge + pack_peak(sheen) * packIceSheenPale);
        var colour = mix(lit, vec3f(pack_peak(lit)), pale);
        out.colour = bloxdApplyFog(colour, light);
    }
    return out;
}
```

(Референс применяет собственную цепочку `faceShade`/`grade` между шагами 3 и 4 — полная интеграция с тенями и грейдингом находится в [Рецептах освещения](lighting.md); блок выше — самодостаточная ледовая суть.)

**Настройка.** `packIcePaleFrom/To` обрамляют «ярко, но без клиппинга»: 0.9→1.05 выбеливает только почти белые тексели; 0.5→0.8 выбеливает полблока (шуга). `packIcePale` — доля смешения: 0.3 деликатно, 0.7 — снежное поле. `packIceGlintCurve` 0.6–0.9: насколько сильно углы глотают блики.

**Ошибки и исправления.**
- **Лёд как белый пластик** — вы клампили или равномерно масштабировали RGB; исправление *и есть* `mix` к `vec3f(peak)`: равные каналы, никогда дальше исходного пика.
- **Блики освещают тёмные углы** — масштабирование `faceLit` пропущено или посчитано от `ambient` (плоского) вместо `directional` (зависящего от грани).
- **Выбеливание мерцает со сменой времени суток** — оценка яркости обязана быть *под открытым небом днём по построению* (трюк `skyLight = 1`), а не читаться из живого света.

## Заметки о производительности

- Все расходы на фрагмент — хеши и `pow`; чтений текстур нет. Тяжёлые части (хеш блика) выполняются только на гранях с `textureId == ice`.
- Второй хеш (`whiteness`) выполняется, только когда блик `on`, — держите его внутри раннего выхода.
- Переосветление для выбеливания (`outdoors`) переиспользует ту же структуру `light`; это арифметика, а не вызов API.

## См. также

- [Рецепты освещения](lighting.md) — цепочка затенения граней и грейдинга, в которую встраивается лёд
- [Рецепты воды](water.md) — стабильные на текселях блики на воде, то же семейство хешей
- [Математический инструментарий](math.md) — `pack_hashCell` (PCG3D), `hourCycle`, `peak`
- [Как работает реестр текстур](../internals/texture-registry.md) — именованные константы текстур
