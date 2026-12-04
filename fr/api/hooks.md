# Hooks de shader

> API cible : 5 · État : Verified

Les packs peuvent définir **10 hooks**. Trois des quatre cibles de rendu (programmes) — Terrain / Liquid / Model — se combinent avec les 3 étapes du pipeline, toutes optionnelles (non défini = défaut du moteur) ; la quatrième, Sky, est un hook unique. Un hook dédié, `bloxdCloudTexture`, précalcule la texture de nuages (optionnel).

## 10 hooks + le hook de texture de nuages

| Hook | Programme | Étape | Arguments | Retour | Condition d'exécution |
|---|---|---|---|---|---|
| `bloxdTerrainVertex` | Terrain | vertex | `BloxdVertexIn` | `BloxdVertex` | variantes allow uniquement (**le définir en strict est en soi une erreur**) |
| `bloxdTerrainSurface` | Terrain | surface | `BloxdSurfaceIn` | `BloxdSurface` | toujours |
| `bloxdTerrainLight` | Terrain | light | `BloxdSurface`, `BloxdLightIn` | `BloxdLight` | toujours |
| `bloxdLiquidVertex` | Liquid | vertex | `BloxdVertexIn` | `BloxdVertex` | allow uniquement |
| `bloxdLiquidSurface` | Liquid | surface | `BloxdSurfaceIn` | `BloxdSurface` | toujours |
| `bloxdLiquidLight` | Liquid | light | `BloxdSurface`, `BloxdLightIn` | `BloxdLight` | toujours |
| `bloxdModelVertex` | Model | vertex | `BloxdVertexIn` | `BloxdVertex` | allow uniquement |
| `bloxdModelSurface` | Model | surface | `BloxdSurfaceIn` | `BloxdSurface` | toujours |
| `bloxdModelLight` | Model | light | `BloxdSurface`, `BloxdLightIn` | `BloxdLight` | toujours |
| `bloxdSkyLight` | Sky | sky | `BloxdSkyIn` | `BloxdSky` | toujours |
| `bloxdCloudTexture` | (précalcul de la texture de nuages) | — | `vec2i` | `f32` | requis pour utiliser les fonctions de texture de nuages |

## Ce que dessine chaque programme

| Programme | Dessine | L'eau quand aucun hook Liquid n'existe |
|---|---|---|
| **Terrain** | tous les blocs sauf l'eau et les modèles de blocs | — |
| **Liquid** | l'eau | **aucun hook Terrain ne s'exécute non plus sur l'eau** (l'eau garde son apparence par défaut) |
| **Model** | modèles de blocs (dalles, escaliers, plantes, cultures, toiles d'araignée), objets tenus/lâchés/lancés, joueurs, mobs, PNJ, armures, cosmétiques | — |
| **Sky** | le ciel « terre » (le ciel que la plupart des jeux affichent). Les skyboxes et le soleil, la lune et les étoiles **n'ont pas de hook** | — |

Les packs sans hook Liquid n'exécutent **ni hooks Terrain ni hooks Liquid sur l'eau** (le comportement de l'époque v4 où « le terrain couvre l'eau » a disparu).

## Rôles des étapes

- **Vertex** — déplace les positions des sommets (balancement de l'herbe, vagues). L'animation de sommets désactive tout le pack dans les jeux stricts, donc `#ifndef BLOXD_STRICT` est obligatoire
- **Surface** — la sortie matériau : `colour` / `alpha` (conditionnel) / `emission` / `enchantColour` / `overlayColour`
- **Light** — la couleur finale ; prend la sortie de surface plus `BloxdLightIn`. Sa valeur de retour est la couleur affichée à l'écran
- **Sky** — la couleur du ciel, calculée à partir de `BloxdSkyIn` (voir ci-dessous)

## Signatures

Les types doivent correspondre exactement (les noms d'arguments sont libres) :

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

## Le hook Sky (`bloxdSkyLight`)

S'exécute quand le ciel « terre » (le ciel que la plupart des jeux affichent) est dessiné. Le ciel « terre » par défaut est exactement ce que renvoie `bloxdDefaultSkyLight(sky)`, calculé à partir des réglages de ciel du jeu (`luminance` / `turbidity` / `rayleigh` / `tint`, …). Pour faire un ciel à vous, partez de cette valeur de retour et écrasez la couleur.

- **Sans hook** : les skyboxes (`gloomy` / `interstellar` / `space_*`, …) et le soleil, la lune et les étoiles. Ils sont dessinés après le hook et ne se montrent que par la part que `bloxdSetCloudCover` laisse dégagée
- **Superpositions** : le brouillard, puis les étoiles du cycle jour/nuit, puis son soleil et sa lune sont dessinés sur le ciel après ce hook (leurs opacités sont dans `BloxdSkyIn`)
- **Le ciel pour les reflets** : les hooks surface / light peuvent lire la couleur du ciel dans n'importe quelle direction avec [`bloxdSky(direction)`](functions.md#bloxdsky)
- **Recettes** : [Ciel, soleil et lune](../recipes/sky.md) — cacher les corps natifs derrière `bloxdSetCloudCover` et peindre des remplacements

## Le hook de texture de nuages (`bloxdCloudTexture`)

Requis pour utiliser `bloxdCloudTexel` / `bloxdCloudSignedDistance` / `bloxdCloudSignedDistanceAhead`. La texture de nuages fait 512×512 (`bloxdCloudTextureSize`) et est précalculée une fois par texel en dehors de tout dessin (pour déplacer un motif, décalez les texels que vous lisez ; pour éviter une couture, faites répéter le hook tous les `bloxdCloudTextureSize`).

À l'intérieur de ce hook, vous **pouvez lire les fonctions de bruit**, mais pas les accesseurs (`bloxdTexel`, …), ni les dérivées, ni `discard`, ni les fonctions qui renvoient la même valeur pour toute l'image (`bloxdEyePosition`, …), ni `bloxdWorldPosition`.

Les recettes qui la précalculent et la lisent — cumulus, cirrus, dérive, ombres au sol — vivent dans [Recettes de nuages](../recipes/clouds.md).

## Restrictions d'appel des fonctions spéciales

Le validateur du moteur restreint les hooks autorisés à atteindre certaines fonctions (les violations échouent avec des diagnostics « reaches » dédiés) :

| Fonction | Appelable depuis | Garde |
|---|---|---|
| `bloxdTexel` | hooks surface / light uniquement | — |
| `bloxdTextureSize` | hooks surface / light uniquement | — |
| `bloxdTexelNeighbourhood` | hooks surface / light uniquement | — |
| `bloxdSky` | hooks surface / light uniquement (autres que `bloxdSkyLight`) | — |
| `bloxdOpaqueBehind` | hooks surface / light (pertinent dans les variantes liquid) | `#ifdef BLOXD_SCENE_DEPTH` |
| `bloxdSetCloudCover` | le hook sky uniquement | — |

> `bloxdFragmentBlockPosition` ne figure plus dans l'en-tête documenté, mais le moteur l'injecte et l'accepte toujours — voir [Fonctions : bloxdFragmentBlockPosition](functions.md#bloxdfragmentblockposition). C'était l'unique fonction spéciale appelable depuis les hooks de sommet ; pour du nouveau code, préférez `flags` pour « quel est ce bloc ».

## Replis et partage

- Hook non défini → cette étape se comporte comme le défaut du moteur (`bloxdDefaultVertex` / `bloxdDefaultSurface` / `bloxdDefaultLight` / `bloxdDefaultSkyLight`)
- **Partagez du traitement entre hooks** avec une fonction à portée module appelée depuis les deux :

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

## Voir aussi

- Le gabarit officiel par défaut avec les 10 hooks → [Prise en main : hooks de shader](../getting-started/hooks.md)
- Chaque champ de chaque structure → [Structures d'entrée et de sortie](structures.md)
- Fonctions de bruit et lecture de la texture de nuages → [Fonctions](functions.md)
- Internals de l'invocation des hooks → [Internals du moteur : invocation des hooks](../internals/hook-invocation.md)
