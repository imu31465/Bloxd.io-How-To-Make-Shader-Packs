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

Besoin d'une **quatrième** valeur indépendante depuis la même cellule ? Hashez une cellule lointaine : `pack_hashCell(cell + vec3i(0, 1048576, 0)).x`. Le décalage est arbitraire mais doit être grand — les petits décalages corrèlent avec le hash de base.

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
