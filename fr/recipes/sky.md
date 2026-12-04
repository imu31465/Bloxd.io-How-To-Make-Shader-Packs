# Recettes de ciel, soleil et lune

> API cible : 5 · État : Analyzed (rédigé contre l'en-tête v5 ; chaque bloc de code passe un validateur WGSL dans les 8 variantes et a été rendu dans un environnement WebGPU hors ligne — pas encore vérifié sur appareil)

Le hook Sky peint la couleur du ciel « terre » — et c'est le seul canevas que le ciel vous offre. Le soleil, la lune et les étoiles propres au moteur **n'ont pas de hook** : ce sont des billboards texturés que le moteur dessine *après* votre couleur de ciel, par-dessus le brouillard. Ce qu'un pack *peut* faire est double, et ensemble ces deux leviers suffisent à remodeler tout le ciel :

1. **Peindre sur le ciel** — `bloxdSkyLight` renvoie une couleur par pixel, avec `sky.direction`, les réglages de ciel du jeu et les opacités du soleil, de la lune et des étoiles comme entrées ([le hook Sky](../api/hooks.md)).
2. **Régler la couverture de nuages** — `bloxdSetCloudCover(cover)` par pixel (hook Sky uniquement). Le moteur dessine les étoiles, le soleil et la lune *« selon la part laissée dégagée »*, donc une couverture de 1 les cache là : derrière vos nuages, un horizon peint, ou le soleil de remplacement que vous êtes sur le point de dessiner.

Pour savoir ce que dessine le moteur et dans quel ordre, lisez d'abord [Le soleil et la lune](../internals/sun-and-moon.md). Les recettes de nuages vivent sur leur propre page : [Nuages](clouds.md).

## Cacher le soleil natif (l'astuce clé)

```wgsl
// Un vecteur « droite » stable, perpendiculaire à la direction du soleil.
fn pack_sunRight(sunDir: vec3f) -> vec3f {
    let up = select(vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), abs(sunDir.y) < 0.99);
    return normalize(cross(up, sunDir));
}

// Demi-largeur angulaire du soleil natif : un plan billboard de 1x1, large de
// 12 % de sa distance. atan(0.12 / 2) = 0.0599.
const packSunHalfWidth = 0.0599;

// Couverture qui cache le soleil natif : le billboard est un carré de
// demi-largeur packSunHalfWidth, donc ses coins sont à sqrt(2) × cela. Un
// disque de ~1.05 × ce rayon, au bord adouci, couvre toute orientation du carré.
fn pack_hideSunCover(u: f32, v: f32) -> f32 {
    let r = length(vec2f(u, v)) / (packSunHalfWidth * 1.4142);
    return 1.0 - smoothstep(1.03, 1.15, r);
}
```

Le schéma partagé par toutes les recettes de formes ci-dessous : calculez le décalage angulaire `(u, v)` de ce pixel par rapport au soleil, cachez le billboard natif derrière un disque de couverture, puis peignez votre propre forme dans la couleur du ciel au même endroit. Multipliez tout par `sky.sunOpacity` pour que votre soleil suive la visibilité jour/nuit du jeu, et vérifiez que `bloxdSunDirection()` n'est pas nul.

## S1. Un ton chaud (le repeint en une ligne)

La base : partez de `bloxdDefaultSkyLight` et teintez. Tout ce qui suit en est une variation.

```wgsl
fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    var out = bloxdDefaultSkyLight(sky);
    let warm = 1.0 - smoothstep(0.35, 0.0, sky.direction.y);   // plus fort près de l'horizon
    out.colour = mix(out.colour, out.colour * vec3f(1.04, 0.94, 0.86), warm * 0.5);
    return out;
}
```

> Le ciel par défaut est un modèle de diffusion de style Preetham qui lit `luminance` / `turbidity` / `rayleigh` / `tint`. Écraser `colour` remplace tout ; le petit disque solaire propre au défaut (environ un demi-degré, partie de la couleur du ciel — pas le billboard) disparaît avec, sauf si vous partez de `bloxdDefaultSkyLight`.

## S2. Un soleil en losange

L'effet classique du « j'ai vu un pack faire ça » : le soleil carré du moteur remplacé par un losange. Cacher, puis peindre.

```wgsl
// Un vecteur « droite » stable, perpendiculaire à la direction du soleil.
fn pack_sunRight(sunDir: vec3f) -> vec3f {
    let up = select(vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), abs(sunDir.y) < 0.99);
    return normalize(cross(up, sunDir));
}

// Demi-largeur angulaire du soleil natif (atan(0.12 / 2)).
const packSunHalfWidth = 0.0599;

// Couverture qui cache le soleil natif derrière un disque opaque sur ses coins.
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
        // Décalages angulaires depuis le centre du soleil, en radians.
        let u = dot(sky.direction, right);
        let v = dot(sky.direction, trueUp);

        // 1. Cacher le soleil billboard natif derrière la forme que nous peignons.
        bloxdSetCloudCover(pack_hideSunCover(u, v));

        // 2. Peindre le remplaçant : un losange |u| + |v| < 1 (en demi-largeurs).
        let d = (abs(u) + abs(v)) / packSunHalfWidth;
        let diamond = 1.0 - smoothstep(0.86, 1.0, d);
        // Un liseré chaud juste à l'intérieur du bord.
        let rim = smoothstep(0.55, 0.86, d) * diamond;
        let sunColour = mix(vec3f(1.00, 0.99, 0.92), vec3f(1.00, 0.82, 0.45), rim);
        out.colour = mix(out.colour, sunColour, diamond * sky.sunOpacity);
    }
    return out;
}
```

La même structure avec `packMoonHalfWidth = 0.0500` et `-bloxdSunDirection()` remplace la lune (voir S5).

## S3. Une bibliothèque de formes

Échangez le masque — le reste de S2 ne change pas. Les distances sont en demi-largeurs natives (1.0 = la demi-largeur du soleil natif) ; chaque masque renvoie 1 à l'intérieur et 0 à l'extérieur, au bord adouci.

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

// Une étoile à quatre branches : un losange dont les pointes dépassent sa taille.
fn pack_shapeStar4(u: f32, v: f32, tip: f32, waist: f32) -> f32 {
    let d = (abs(u) + abs(v)) / mix(waist, tip, abs(abs(v) - abs(u)) / max(abs(u) + abs(v), 1e-5));
    return 1.0 - smoothstep(0.86, 1.0, d);
}
```

## S4. Halo et couleur

Un halo ne coûte qu'un smoothstep sur l'angle vers le soleil, et la couleur peut se régler sur la hauteur du soleil pour un soleil bas et orangé.

```wgsl
fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    var out = bloxdDefaultSkyLight(sky);
    let sunLen = length(bloxdSunDirection());
    if (sunLen > 0.0 && sky.sunOpacity > 0.0) {
        let sunDir = bloxdSunDirection() / sunLen;
        let angle = acos(clamp(dot(sky.direction, sunDir), -1.0, 1.0));

        let halo = pow(1.0 - smoothstep(0.0, 0.5, angle), 2.0);       // large, doux
        let core = pow(1.0 - smoothstep(0.0, 0.09, angle), 1.5);      // cœur serré
        let glow = (halo * 0.35 + core * 0.65) * sky.sunOpacity;
        // Plus orangé quand le soleil approche de l'horizon.
        let lowness = 1.0 - clamp(sunDir.y * 3.0, 0.0, 1.0);
        let glowColour = mix(vec3f(1.00, 0.95, 0.80), vec3f(1.00, 0.55, 0.25), lowness);
        out.colour += glow * glowColour * (1.0 - out.colour);
        out.colour = clamp(out.colour, vec3f(0.0), vec3f(1.0));
    }
    return out;
}
```

## S5. Une lune à vous

La lune native est un billboard carré pâle (large de 10 % de sa distance, `atan(0.10 / 2) = 0.05` de demi-largeur), toujours à l'opposé du soleil. Cachez-la de la même façon et peignez un croissant — ou une pleine lune avec des « maria » obtenus par hash et un halo ténu.

```wgsl
// Un vecteur « droite » stable, perpendiculaire à une direction.
fn pack_sunRight(sunDir: vec3f) -> vec3f {
    let up = select(vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), abs(sunDir.y) < 0.99);
    return normalize(cross(up, sunDir));
}

const packMoonHalfWidth = 0.0500;   // demi-largeur de la lune native (atan(0.10 / 2))

fn pack_hideMoonCover(u: f32, v: f32) -> f32 {
    let r = length(vec2f(u, v)) / (packMoonHalfWidth * 1.4142);
    return 1.0 - smoothstep(1.03, 1.15, r);
}

fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    var out = bloxdDefaultSkyLight(sky);
    let sunLen = length(bloxdSunDirection());
    if (sunLen > 0.0 && sky.moonOpacity > 0.0) {
        let moonDir = -bloxdSunDirection() / sunLen;      // la lune est à l'opposé du soleil
        let right = pack_sunRight(moonDir);
        let trueUp = cross(moonDir, right);
        let u = dot(sky.direction, right) / packMoonHalfWidth;    // en demi-largeurs
        let v = dot(sky.direction, trueUp) / packMoonHalfWidth;

        bloxdSetCloudCover(pack_hideMoonCover(u, v));

        // Disque plein...
        let disc = 1.0 - smoothstep(0.92, 1.0, length(vec2f(u, v)));
        // ...moins un disque décalé vers le haut-gauche : un croissant.
        let bite = 1.0 - smoothstep(0.92, 1.0, length(vec2f(u - 0.55, v - 0.35)));
        let moonMask = disc * (1.0 - bite * 0.92);

        // Détail de surface : des maria bon marché par hash du réseau de bruit.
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

> Quand le jeu montre les deux corps à l'aube ou au crépuscule, le soleil et la lune sont sur des côtés opposés du ciel, donc les deux disques de couverture ne se marchent jamais dessus. La couverture cache ensemble les étoiles, le soleil **et** la lune — derrière un disque de la taille de la lune, c'est exactement ce qu'il vous faut.

## S6. Un champ d'étoiles à vous

Cachez le cube d'étoiles du moteur avec une couverture totale et semez vos propres étoiles avec le réseau de bruit de valeurs — l'usage que l'en-tête lui-même suggère (« par cellule d'une grille qui sème des étoiles »). Une carte octaédrique transforme chaque direction en adresse de cellule carrée, pour que les étoiles restent à peu près rondes et régulières sur tout le ciel.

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

const packStarGrid = 24.0;   // cellules d'étoiles le long d'un bord de face de l'octaèdre

fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    var out = bloxdDefaultSkyLight(sky);
    if (sky.starOpacity > 0.0) {
        // Cacher entièrement le cube d'étoiles du moteur derrière la « couverture ».
        bloxdSetCloudCover(1.0);

        // Une étoile candidate par cellule de la grille octaédrique.
        let uv = pack_octa(sky.direction) * packStarGrid;
        let cell = floor(uv);
        let inCell = uv - cell - vec2f(0.5);
        let hash = bloxdValueNoise2dLattice(vec2i(cell));          // 4 canaux aléatoires
        let present = select(0.0, 1.0, hash.x > 0.82);             // ~18 % des cellules
        let jitter = vec2f(hash.y, hash.z) - vec2f(0.5);           // position dans la cellule
        let offset = inCell - jitter * vec2f(0.7);
        let star = present * (1.0 - smoothstep(0.0, 0.09, dot(offset, offset)));
        // Scintillement, et quelques brillantes.
        let twinkle = 0.72 + 0.28 * sin(bloxdSeconds() * (1.5 + 2.0 * hash.w) + hash.y * bloxdTau);
        let bright = 0.35 + 0.65 * smoothstep(0.82, 1.0, hash.x);
        let col = out.colour + vec3f(0.9, 0.93, 1.0) * star * bright * twinkle * sky.starOpacity;
        out.colour = clamp(col, vec3f(0.0), vec3f(1.0));
    }
    return out;
}
```

Combinez avec les [looks nocturnes](../guides/night.md) (assombrir le terrain quand le soleil est sous l'horizon) et la lune de S5. Dans les mondes à soleil statique, `starOpacity` reste à 0 et ce hook ne fait rien — ce qui est le comportement correct et sûr.

## S7. Bande d'aube et de crépuscule

Pas besoin de couverture — un dégradé d'horizon piloté par l'azimut et la hauteur du soleil. Il se lit bien seul et se superpose sous toute forme de soleil.

```wgsl
fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    var out = bloxdDefaultSkyLight(sky);
    let sunLen = length(bloxdSunDirection());
    if (sunLen > 0.0 && sky.sunOpacity > 0.0) {
        let sunDir = bloxdSunDirection() / sunLen;
        let horizonness = 1.0 - smoothstep(0.0, 0.35, abs(sunDir.y));          // le soleil rase l'horizon
        let cosAzimuth = dot(normalize(vec3f(sky.direction.x, 0.0, sky.direction.z)),
                             normalize(vec3f(sunDir.x, 0.0, sunDir.z)));
        let towardSun = smoothstep(-0.2, 1.0, cosAzimuth);                     // ce pixel fait face au soleil
        let band = 1.0 - smoothstep(0.0, 0.45, sky.direction.y);               // coller à l'horizon

        let warm = horizonness * towardSun * band;
        let cool = horizonness * (1.0 - towardSun) * band * 0.5;
        var col = mix(out.colour, vec3f(1.00, 0.45, 0.18), warm * 0.75);
        col = mix(col, vec3f(0.35, 0.35, 0.55), cool);
        out.colour = col;
    }
    return out;
}
```

## Limites et petites lignes

- **Les corps natifs eux-mêmes ne peuvent pas être remodelés.** Il n'existe pas de hook pour eux ; la seule façon de « changer » le soleil est cacher-puis-repeindre. Tout ce qu'un pack montre dans le ciel fait partie de la couleur du ciel et hérite de tout ce qui est dit plus bas.
- **Le brouillard est au-dessus de votre peinture.** Le moteur dessine le brouillard sur le ciel *après* le hook, puis les étoiles, puis le soleil et la lune. Un soleil peint se fond dans la brume de l'horizon ; le soleil billboard natif, non (il se dessinait par-dessus le brouillard). Vous ne pouvez pas dessiner après le brouillard — la sortie du hook est toujours pré-brouillard.
- **La couverture est tout ou rien par pixel.** Elle atténue étoiles, soleil et lune de la même part. Vous ne pouvez pas cacher le soleil mais garder les étoiles dans le même pixel ; cacher-puis-repeindre doit repeindre tout ce que vous avez caché.
- **Les reflets montrent votre peinture, pas les billboards.** `bloxdSky(direction)` renvoie ce que renvoie `bloxdSkyLight` — donc votre soleil peint *apparaît* bien dans les reflets-miroirs de l'eau, alors que le soleil et la lune billboard du moteur n'y sont jamais apparus. C'est généralement une amélioration ; soyez-en conscient.
- **`sunOpacity` / `moonOpacity` / `starOpacity` sont des entrées, pas des réglages.** Ce sont les réglages jour/nuit du jeu ; lisez-les pour que votre peinture suive le cycle du jeu.
- **Mondes à soleil statique :** `bloxdSunDirection()` est un vecteur fixe dans le monde par défaut ; les recettes fonctionnent quand même (le soleil ne bouge simplement jamais). Dans les mondes sans skybox « terre », le hook Sky ne s'exécute pas du tout.
- **Les aperçus UI** (le navigateur de packs) n'exécutent pas le ciel ; là, `bloxdSky` renvoie une seule couleur de jour. Testez les ciels en jeu.
- **Le mode strict est sans importance ici** — le hook Sky n'a besoin d'aucune garde `#ifndef BLOXD_STRICT` (pas d'animation de sommets, pas de `discard`).

## Notes de performance

- Le ciel exécute un fragment par pixel de ciel et par image : gardez le travail par pixel à quelques dizaines d'opérations ALU et 0–2 lectures de texture. Chaque recette ci-dessus tient dans ce budget.
- `bloxdSetCloudCover` est une écriture dans une variable privée (seul le dernier appel par pixel compte) — elle ne coûte rien en soi, mais le moteur ne réexécute le ciel en mode couverture que lorsqu'un corps céleste est réellement à l'écran, donc le code de masquage ne tourne que là où c'est utile.
- Le scintillement des étoiles et la dérive des nuages se recalculent par pixel ; sortez ce qui est constant sur l'image (comme le décalage du vent) dans des `let`, et préférez une lecture de `bloxdValueNoise2dLattice` à plusieurs hashs.

## Voir aussi

- [Le soleil et la lune](../internals/sun-and-moon.md) — ce que dessine le moteur, tailles, opacités, le pipeline de couverture
- [Nuages](clouds.md) — la texture de nuages, les nuages pilotés par la couverture, les ombres au sol
- [Hook Sky](../api/hooks.md) · [BloxdSkyIn / BloxdSky](../api/structures.md) · [bloxdSetCloudCover](../api/functions.md#bloxdsetcloudcover)
- [Looks nocturnes](../guides/night.md) · [Réalisme](../guides/realism.md)
