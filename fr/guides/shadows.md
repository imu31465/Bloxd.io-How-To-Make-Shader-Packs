# Ombres

> API cible : 5 · Type : référence technique

Deux époques dans la fabrication des ombres : la recette classique par `skyLight` (fonctionne sur tout build depuis la v4), et les **vraies ombres de soleil/lune** que la v5 a ajoutées à l'API (`bloxdShadow()`). Pour un nouveau pack sur un build actuel, préférez la vraie chose.

## Possible / impossible (en API v5)

| Effet | Possible ? | Comment |
|---|---|---|
| Vraies ombres qui suivent le soleil (blocs, joueurs, mobs, objets) | ◎ | `bloxdShadow()` — [la véritable API d'ombres](#la-véritable-api-dombres-api-v5) |
| Rais de lumière / god rays dans l'air | ◎ | `bloxdAirShadow(t)` échantillonné le long du rayon de vue, ou `bloxdAirShadowSteps(offset, count)` qui moyenne de nombreux échantillons en un seul appel (offset borné à 0–1, count 1–2²⁴) |
| Direction d'ombrage fidèle au soleil pour vos propres calculs | ◎ | `bloxdShadowDirection()` |
| Les anciennes ombres circulaires sous les joueurs, conservées à côté des vraies ombres | ◎ | `pack.json` → `"keepCircleShadows": true` |
| Assombrir sous les arbres/toits sans l'API d'ombres (builds plus anciens) | ◎ | inversion du lift de `skyLight` + coupe par seuil (ci-dessous) |
| Les ombres suivent les éditions de blocs en temps réel | ◎ | les deux systèmes recalculent immédiatement — automatique |
| Ombres teintées froid / zones ensoleillées chaud | ◎ | décalage bicolore mélangé par `bloxdShadow()` |
| Accès à la profondeur de la shadow map / ombres portées personnalisées | ✕ | le volume d'ombre du moteur n'est pas une entrée de pack ; seul l'est le facteur final 0-1 |
| Pénombre physique | △ | le flou des ombres de blocs se fait au bloc entier ; la voie voxel du ciel est plafonnée par le BFS |

## La véritable API d'ombres (API v5)

Trois ajouts ont fait passer les « ombres » d'une astuce d'éclairage à une entrée de premier plan :

- **`bloxdShadow() -> f32`** — la lumière du soleil ou de la lune atteignant ce fragment : 0 à l'ombre, 1 éclairé. Les blocs, joueurs, mobs et objets projettent ces ombres (l'objet tenu en vue première personne est exclu exprès). S'éteint vers 0 quand le soleil/la lune se couche ou que la face se détourne ; 1 sur les faces `flags.emissive`.
- **`bloxdAirShadow(t: f32) -> f32`** — la même lumière, échantillonnée en un point entre la caméra (t = 0) et ce fragment (t = 1). Seuls les blocs projettent (floutée au bloc entier) — conçue pour les rais de lumière.
- **`bloxdShadowDirection() -> vec3f`** — la direction de propagation de la lumière qui les projette (le soleil le jour, la lune la nuit, le soleil du ciel par défaut sinon ; `y` jamais au-dessus de 0). L'uniform est passé à 80 octets pour elle ([Format de pack](../api/pack-format.md)).

La recette minimale de jour :

```wgsl
fn bloxdTerrainLight(surface: BloxdSurface, light: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(surface, light);
    // 0 in shadow, 1 lit — mix your own two colors
    let sun = mix(vec3f(0.62, 0.66, 0.78), vec3f(1.0), bloxdShadow());
    out.colour *= sun;
    return out;
}
```

Rais de lumière : échantillonnez `bloxdAirShadow` en quelques points le long du rayon de vue et accumulez la fraction éclairée, puis dispersez-la dans le brouillard :

```wgsl
// in a light hook — cheap 4-tap shaft
var shaft = 0.0;
for (var i = 1u; i <= 4u; i++) {
    shaft += bloxdAirShadow(f32(i) / 4.0);
}
let rays = shaft / 4.0;   // 0..1 how open the air is between you and this fragment
out.colour += rayColour * rays * rayStrength;
```

**`keepCircleShadows`** : quand un jeu projette des ombres solaires d'entités et que les shaders de votre pack atteignent `bloxdShadow()`, le moteur abandonne par défaut les anciennes ombres circulaires sous les joueurs et les mobs (elles doubleraient les vraies). Mettez `"keepCircleShadows": true` dans `pack.json` pour garder les deux.

## skyLight est une carte d'ombres par voxel (la recette classique)

`l.skyLight` n'est pas qu'un paramètre de luminosité. Le LightEngine du mesher calcule à la façon Minecraft des **données d'occlusion voxel « cette position voit-elle le ciel » — une carte d'ombres** :

1. **Balayage de colonnes** : chaque colonne (x,z) de haut en bas ; la lumière du ciel part de 15, tombe à 0 aux blocs opaques, s'atténue par `lightFilter` (air 1 / eau 3 / opaque 15)
2. **Remplissage BFS** : s'étend horizontalement vers 6 voisins (-1 par bloc) — ceci adoucit les bords d'ombre. Sous une occlusion de rayon r, la valeur brute est (15-r)/15
3. blockLight (torches) est un BFS séparé à 3 canaux RGB (empaqueté 4 bits)

Sous les arbres, sous les toits et à l'intérieur des bâtiments, la valeur est déjà basse et s'interpole en douceur par sommet. Poser ou casser un bloc recalcule immédiatement — **des ombres qui suivent en temps réel**.

## Le piège de la courbe de lift

`l.skyLight` arrive **après la courbe de lift** (`y = 1-(1-x/(3-2x))³`, une courbe en S qui relève les valeurs sombres) :

| Endroit | Voxel brut | Lifté (= l.skyLight) | pow(·, 5.0) |
|---|---|---|---|
| ciel ouvert | 1.00 | 1.00 | 1.00 |
| sous un arbre (rayon 2) | 0.87 | **0.97** | **0.86** ← quasi conservée |
| rayon 3 | 0.80 | **0.92** | 0.66 |
| rayon 5 | 0.67 | 0.78 | 0.29 |

**C'est la cause racine démontrée de « le gamma n'assombrit pas les ombres »** — même γ=5 ne fait descendre le 0.97 sous arbre qu'à 0.86.

## Le correctif : inversion du lift + coupe par seuil

La courbe est monotone et s'inverse exactement : `c=(1-y)^(1/3); x=3(1-c)/(3-2c)`. Restaurez la valeur brute, puis binarisez avec un **seuil `smoothstep`**. La dispersion BFS du LightEngine est à « -1 par bloc adjacent », donc `th = 1 - r/15` est directement la manette du « rayon d'occlusion compté comme ombre ».

L'implémentation complète (porte solaire + séparation chaud/froid + passage du blockLight) est dans [les recettes réalisme](../recipes/realism.md). Étapes clés :

```wgsl
// 1. restore the raw value (skipping this means shadows never appear)
let skyRaw = sh_unlift(l.skyLight);
// 2. threshold-cut — sunlit 1 / shadow 0
let sky = smoothstep(shTh - shSoft, shTh + shSoft, skyRaw);
// the essence of projection: direct sun only reaches places that see the sky
let lit = sunL * sky;
```

Manettes : **étendue** = `shTh` (0.93→rayon 1.5 / 0.87→2 / 0.80→3 / 0.67→5) ; **douceur des bords** = `shSoft` ; **obscurité du cœur** = l'ambiant minimum et le décalage à deux points de la diffusion du ciel ; ombres longues du soir ≈ `thEff = shTh + 0.10 * (1 - clamp(sunDir.y, 0.0, 1.0))`.

**Sur les builds actuels, vous pouvez piloter toute cette recette avec `bloxdShadow()`** au lieu de la coupe par seuil — la voie voxel du ciel reste utile pour des ombres en demi-teinte stylisées ou en solution de repli quand vous voulez un seul chemin de code pour tous les builds.

## Limites honnêtes

- La voie voxel du ciel se réfère au **ciel vers le haut**, donc elle **ne tourne pas avec le soleil** (les bords doux viennent de la dispersion BFS) — `bloxdShadow()` est l'API qui le fait
- Le volume d'ombre du moteur n'est pas exposé — les packs consomment le facteur final 0-1, jamais la shadow map elle-même
- La pénombre précise au pixel reste hors de portée : `bloxdAirShadow` floute au bloc entier, et la voie voxel du ciel est plafonnée par la dispersion BFS

## Voir aussi

- [Fonctions : fonctions d'ombres](../api/functions.md) · [recettes réalisme](../recipes/realism.md) (la recette classique des ombres projetées) · [Internes de l'éclairage](../internals/lighting-internals.md) · [Astuces de débogage](debugging.md)
