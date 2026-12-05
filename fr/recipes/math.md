# Boîte à outils mathématiques

> API cible : 5 · État : Verified (porté à l'API actuelle — revérification sur appareil recommandée)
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

## Aléatoire stable et bruit

Le moteur livre huit fonctions de bruit ([Fonctions](../api/functions.md)) qui lisent sa texture de bruit. Deux situations réclament quand même du hash et du bruit **côté pack** : vous voulez une échelle que la période 256 de la texture ne couvre pas proprement, ou — la raison habituelle — vous avez besoin des *mêmes* valeurs aléatoires nourrissant plusieurs effets (un texel qui reflète est le même texel qui écume). Voici les briques du pack de référence, des mathématiques côté pack toutes validées :

### Hash without Sine (2D, une valeur)

Le hash de Dave Hoskins ([shadertoy.com/view/4djSRW](https://www.shadertoy.com/view/4djSRW)). Pas de trigonométrie, donc il garde ses propriétés aux grandes coordonnées — le hash classique `fract(sin(dot(...)))` les perd.

```wgsl
// One random value in 0-1 per 2D point.
fn pack_hash2(cell: vec2f) -> f32 {
    var p3 = fract(cell.xyx * 0.1031);
    p3 = p3 + dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
}
```

### PCG3D (3D, trois valeurs)

Tiré de Jarzynski et Olano, *Hash Functions for GPU Rendering* (JCGT 2020). Trois valeurs aléatoires par **cellule** à coordonnées entières — le cheval de trait du « ce texel choisit son propre comportement » : part de reflets, phase de cycle, grain d'écume. Nourrissez-le de cellules *entières* (`vec3i`) ; c'est le bitcast qui fait tout l'intérêt.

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

La dernière ligne est l'idiome de bits qui transforme un hash en nombre : `v >> vec3u(8)` garde les 24 bits de poids fort de chaque canal (assez de dispersion, déjà avalanchés), et `/ 16777216.0` — c'est-à-dire ÷2²⁴ — les ramène sur 0–1.

### Un hash, plein de flux : des cellules salées

Les trois aléas d'un appel à `hashCell` sont indépendants *entre eux*, mais deux effets qui hashent **la même cellule** recevraient *les mêmes* trois valeurs — le texel qui scintille mousserait toujours au même instant. La solution est l'idiome de sel du pack de référence : donnez à chaque effet son propre décalage fixe et hashez la cellule salée. **Une fonction de hash, autant de flux aléatoires indépendants que nécessaire :**

```wgsl
let glint = pack_hashCell(texel + vec3i(5, 0, 37));      // scintillements du texel d'eau
let foam  = pack_hashCell(texel + vec3i(0, 77, 0));      // grain de l'écume de rive
let white = pack_hashCell(texel + vec3i(0, 1048576, 0)).x; // une 4e valeur pour la glace
```

N'importe quel **décalage entier distinct** donne un flux décorrélé : PCG3D est un hash par permutation, donc des entrées entières différentes s'avalanchent indépendamment — la référence sale avec des petits décalages (5, 0, 37) et (0, 77, 0) aussi librement qu'avec un lointain. Un décalage lointain comme (0, 1048576, 0) ("un texel bien plus haut") est une ceinture de sécurité : il ne peut jamais entrer en collision avec une vraie cellule voisine qu'un autre effet hasherait, et il se lit comme délibéré dans le source. Ce qu'il ne faut *pas* faire, c'est réutiliser un sel pour deux effets — c'est précisément la collision que l'idiome existe pour empêcher.

### Bruit de valeurs et son gradient analytique

Le bruit de valeurs interpole les quatre hashs des coins d'une cellule. Avec l'adoucissement **quintique**, l'interpolation est deux fois dérivable et la dérivée est exacte, donc la pente du bruit sort des quatre mêmes hashs — pas de différences finies, pas de lectures de texture en plus. Les triplets `(value, d/dx, d/dy)` sont ce qui incline l'eau ([Recettes d'eau](water.md)) et déforme les domaines de vagues.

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

Le `bloxdValueNoise2dSlope` du moteur donne la même forme `(value, slope)` depuis la texture de bruit — préférez-le quand sa période 256 et sa quantification vous conviennent ; écrivez le vôtre (comme ci-dessus) quand plusieurs effets doivent partager un hash, ou quand vous voulez une échelle arbitraire. Le **warping de domaine** — déplacer le point d'échantillonnage par la pente d'un autre bruit avant d'évaluer — change des bandes droites en bandes errantes ; exemples travaillés dans [Recettes d'eau W2](water.md).

## select() : l'opérateur ternaire que WGSL n'a pas

WGSL n'a **pas d'opérateur `?:`**. Chaque « cette valeur dépend d'une condition » est un `select()`, et l'ordre de ses arguments est le bug classique — **la valeur fausse vient en premier** :

```wgsl
select(falseValue, trueValue, condition)   // = condition ? trueValue : falseValue
```

```wgsl
// La direction du soleil, ou celle de la lune la nuit (exactement opposée) — sans branche.
let halfway = toEye + select(sun, -sun, moon);
```

La forme scalaire remplace un ternaire. La **forme vectorielle est une sélection par composante**, et c'est là qu'elle se distingue :

```wgsl
// Chaque axe avance avec son propre signe — une ligne pour quatre combinaisons de branches.
let forward = delta > vec2f(0.0);                    // vec2<bool>
let texelStep = select(vec2f(-1.0), vec2f(1.0), forward);
// texelStep.x = delta.x > 0 ? 1 : -1, indépendamment de texelStep.y
```

C'est le pas d'une marche texel par texel ([Recettes de nuages C7](clouds.md)) : franchir la prochaine arête en x ou en z, chaque axe décidant pour lui-même. En GLSL vous écririez deux ternaires ou une chaîne de ifs ; `select` fait tout le vecteur en une expression. D'autres formes tirées du pack de référence :

```wgsl
select(through, depth, top)        // face du dessus ? chute vers le fond : le long du rayon
select(0.0, fade, share < 1.0)     // couverture nuageuse : 0 sauf nuage réelle
select(byDay, byNight, moonward)   // couleur d'éclat du soleil, ou de la lune
select(1.0, unshadowed, smoothstep(0.0, 0.25, facing))  // mélange de la clause d'honnêteté
```

**Pourquoi être sans branche compte**, ce n'est pas la vitesse (les branches courtes s'aplatissent de toute façon) : `select` *se lit comme une valeur*. Une couleur bâtie de `select`s imbriqués est une expression par quantité — pas de `var` mué le long d'une chaîne de ifs, pas de chute, rien qui se désynchronise — c'est ainsi que le pack de référence garde tout un pipeline de shading lisible. Les conditions se composent normalement (`select(a, b, c1 && c2)`).

**Caractères fins.** La condition doit être `bool` (ou `vecN<bool>` de la longueur des opérandes — pas de vérité numérique implicite) ; les deux valeurs doivent avoir le même type ; et il n'y a pas de forme multi-voies — un choix parmi N valeurs est une chaîne de `select` à deux voies, ou un tableau indexé par un `i32`.

## Où la mathématique arrondit : f32(), i32() et la forme des expressions

Deux faits du WGSL en virgule flottante décident où un calcul arrondit, et le pack de référence les commente tous deux à dessein ("only set how the maths rounds" — deux fois).

**1. Les expressions const arrondissent une fois, à la fin.** L'arithmétique entre littéraux dans un initialiseur `const` s'évalue dans l'AbstractFloat de WGSL — des réels idéaux — et le résultat est arrondi à f32 une seule fois, là où la valeur se matérialise. La même arithmétique sur des **valeurs d'exécution** arrondit **à chaque opération**. Donc `const X = 0.1 * 0.7;` (les réels idéaux multipliés exactement, arrondi unique) et `let x = a * 0.7;` avec `a` portant les bits de `f32(0.1)` (deux opérandes déjà arrondis, la multiplication arrondit encore) peuvent différer d'un dernier bit. Un `f32(...)` explicite plante la frontière — la valeur devient un float 32 bits *au cast*, et tout autour est une arithmétique f32 sans ambiguïté. La référence enrobe ses réglages de casts là où ils entrent dans des expressions, et commente l'intention deux fois — "ne décide que de la façon dont la math arrondit" :

```wgsl
let height = f32(RING_STRENGTH) * 0.04 * (0.6 + 0.4 * f32(WIND_STRENGTH));
let gain = 1.0 + blue * (f32(COOL_GAIN) - 1.0);
```

**2. L'arithmétique f32 n'est pas associative.** Deux expressions algébriquement égales arrondissent différemment : la référence calcule le vecteur sortant d'une ride comme `away = world - source` avec `source = world + lean * 9.0` — *pas* l'équivalent `-lean * 9.0` — et note que ce choix ne concerne que l'arrondi. Par le chemin long, chaque soustraction se fait entre des valeurs déjà arrondies comme le reste de la fonction.

**Règles pratiques.**

- Fixez l'arrondi (`f32(K)` tôt) quand une valeur alimente une **décision** — un seuil de `step`/`smoothstep`, une entrée de hash, une comparaison exacte. Là, une différence d'ULP peut faire basculer un texel ; en math de couleur, elle ne se voit jamais.
- `i32(x)` **tronque vers zéro** — juste pour « combien de texels entiers » (`i32(ahead)`), faux quand les négatifs doivent descendre (`floor` d'abord).
- Les opérandes entiers doivent s'accorder : la référence écrit `bloxdRenderOffset() * i32(BLOCK_TEXELS)` — `vec3i × i32`, pas `vec3i × f32`.

## Des cycles à enroulement sûr sur le minuteur horaire

`bloxdSeconds()` s'enroule toutes les 3600 secondes. Animez directement depuis lui et votre effet saute une fois par heure. Le remède : faire tourner **exactement un nombre entier de cycles par heure**, pour que l'enroulement tombe entre deux cycles :

```wgsl
// 0-1 through a cycle that repeats floor(cyclesPerHour) times an hour.
fn pack_hourCycle(cyclesPerHour: f32, offset: f32) -> f32 {
    let hour = (bloxdSeconds() % 3600.0) / 3600.0;
    return fract(hour * floor(cyclesPerHour) + offset);
}
// 7-second lapping: pack_hourCycle(3600.0 / 7.0, 0.0)
// Per-texel 5-10 s glint cycle: pack_hourCycle(360.0 + random.x * 360.0, random.y)
```

Le `floor` compte : un nombre de cycles non entier laisse un cycle partiel à la frontière de l'heure — un saut plus petit, mais toujours un saut. Le décalage (un aléatoire par texel, disons) espace les phases pour que rien ne clignote à l'unisson. ([Temps et animation](animation.md) couvre l'enroulement lui-même ; les cycles qui *doivent* être non entiers devraient lire `bloxdSeconds()` et accepter la couture, ou se piloter depuis `bloxdSunDirection()` quand ils veulent dire « heure du jour ».)

## Luminance : deux normes, une décision

```wgsl
// BT.601 — the older video standard (what most shader examples use)
fn pack_luma601(c: vec3f) -> f32 { return dot(c, vec3f(0.299, 0.587, 0.114)); }
// BT.709 — relative luminance, the perceptually-current one (the reference pack's)
fn pack_luma709(c: vec3f) -> f32 { return dot(c, vec3f(0.2126, 0.7152, 0.0722)); }
```

Pour le travail de saturation et d'exposition, préférez 709 (c'est ce que « luminance » signifie en science des couleurs) ; 601 suffit pour tout ce qui n'exige que « à peu près combien c'est clair ». La différence est petite mais systématique — choisissez-en une par pack pour que vos étalonnages ne se contredisent pas.

## Canal pic

```wgsl
fn pack_peak(c: vec3f) -> f32 { return max(c.r, max(c.g, c.b)); }
```

Le canal le plus brillant. Utilisez-le (pas la luma) partout où la question est *« cela peut-il devenir plus clair sans écrêtage ? »* — planchers d'opacité, blanchiment (`mix(colour, vec3f(pack_peak(colour)), amount)` désature *vers* son propre pic, ce qui se lit pâle plutôt que blanc), et l'écrêtage doux ci-dessous.

## Écrêtage doux : franchir 1 en douceur en gardant la teinte

Un `clamp` dur change des reflets trop brillants en plaques de couleur plates. Un écrêtage doux abaisse la **couleur entière** à mesure que son pic franchit un genou, l'amenant vers 1 le long d'une hyperbole — les canaux gardent ainsi leurs rapports et la teinte survit :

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

`knee` 0.85–0.95 : là où l'adoucissement commence. Les valeurs bien au-delà de 1 (un reflet à 8) redescendent vers ~1 sans jamais s'aplatir en un rectangle blanc pur. C'est la moitié « tone map » d'un étalonnage ; la moitié saturation/tons moyens est dans [Recettes d'éclairage](lighting.md).

## Voir aussi

- [Fonctions](../api/functions.md) — les huit fonctions de bruit du moteur
- [Recettes d'eau](water.md) — pentes de bruit, warping et hashs au travail
- [Recettes de glace](ice.md) — hash par texel et rapports cycliques
- [Temps et animation](animation.md) — l'enroulement des 3600 s et autres faits temporels
