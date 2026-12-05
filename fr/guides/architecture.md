# Architecture d'un pack

> API cible : 5 · Type : référence technique

Comment tient ensemble un pack de shaders *volumineux* : interrupteurs de fonctionnalités, découpage des sources, fonctions partagées, le passage de relais surface→light, et ce que coûte chaque choix. Écrit depuis la structure du pack de référence « Ultra » (`preset_ultra`) — un pack complet avec de vraies ombres, de l'eau et de la glace qui reflètent, de l'écume de rivage et des nuages 3D — mais les motifs valent pour tout pack qui dépasse quelques écrans de code.

## Un pack, un fichier, plusieurs sources

Le chargeur lit **tous les fichiers `.wgsl` du zip** (plus `pack.json`) et les concatène en un seul module, dans **l'ordre des chemins** — il n'existe ni `#include` ni fichier d'entrée particulier. `pack.wgsl` n'est que la *convention* pour l'entrée (le pack par défaut du moteur lui-même porte ce nom) ; le chargeur ne lui accorde aucun traitement particulier, et dans le zip du pack de référence, l'ordre des chemins la place sixième, entre `light.wgsl` et `water.wgsl`. Rien ne casse, pour deux raisons : les déclarations à portée de module du WGSL sont indépendantes de l'ordre, et **les flags du préprocesseur sont globaux au pack** — chaque `#define` est rassemblé depuis chaque fichier avant qu'un `#ifdef` soit évalué, si bien que `light.wgsl` peut tester un `#ifdef SHADOWS` défini dans `pack.wgsl` bien qu'il soit classé avant ([Préprocesseur](../api/preprocessor.md)). Le seul ordre qui compte est l'initialisation des `var` à portée de module ([Structure du pack](../getting-started/pack-structure.md)).

```
pack.wgsl        interrupteurs de fonctionnalités (#define), constantes de réglage, les hooks
common.wgsl      hashs, softClip, utilitaires soleil/golden — mathématiques pures
waves.wgsl       la surface de l'eau : trains de vagues, couches, normales, anneaux
water.wgsl       l'ombrage de l'eau : miroir du ciel, reflets, écume, profondeur
foam.wgsl        l'écume de rivage (la géométrie derrière l'eau)
ice.wgsl         le matériau glace : éclairage des faces, reflets, blanchiment
light.wgsl       le pipeline d'éclairage : ombres, lumière de bloc, étalonnage
clouds.wgsl      le précalcul des nuages + la marche du ciel
```

**Répartition des responsabilités.** Les mathématiques vivent dans `common` ; un *matériau* par fichier ; le pipeline d'éclairage — que chaque matériau appelle — dans `light` ; l'atmosphère indépendante de la géométrie dans `clouds` ; et les hooks, le seul code sur lequel le moteur a des opinions, dans `pack`. Si une fonction sert à deux matériaux, elle descend d'un niveau. Le gain, c'est la lisibilité des diffs et la réutilisation : les reflets de la glace et ceux de l'eau partagent `hashCell` et `hourCycle` sans qu'aucun des deux matériaux sache que l'autre existe.

Gardez votre étape de build triviale et visible (un `cat` dans un script, ou la fonction d'export de votre éditeur) ; un pack qui ne peut pas être réassemblé depuis sa source en une commande dérivera de sa source en une semaine.

## Quels hooks la référence redéfinit

Un pack peut définir dix hooks de rendu plus le bake des nuages ; la référence en implémente exactement six, et chaque absence est une décision elle aussi :

| Hook | Vit dans | Pourquoi
|---|---|---|
| `bloxdTerrainLight` | `pack.wgsl` | le répartiteur : glace contre chemin solide
| `bloxdModelLight` | `pack.wgsl` | une ligne — `return solidLight(surface, light);` — les modèles partagent le rendu solide du terrain, donc mobs, objets et joueurs ne font jamais plaqués sur le monde
| `bloxdLiquidSurface` | `pack.wgsl` | normales de vagues, couleur de profondeur, la pile d'opacité
| `bloxdLiquidLight` | `pack.wgsl` | ciel réfléchi, reflets, écume, étalonnage, brouillard
| `bloxdSkyLight` | `pack.wgsl` | la couche de nuages, derrière `#ifdef CLOUDS`
| `bloxdCloudTexture` | `clouds.wgsl` | le bake des nuages, avec ses auxiliaires

Les cinq qui restent aux valeurs par défaut du moteur : les trois **hooks de sommet** (le pack déplace les vagues dans les normales, pas la géométrie — la règle la plus stricte satisfaite en ne jouant pas), **`bloxdTerrainSurface`** (pas de distorsion du terrain par texel) et **`bloxdModelSurface`** (les modèles gardent le traitement de surface propre au moteur). Chaque hook que vous écrivez est une variante à tester ; un hook dont vous n'avez pas besoin est un hook que vous n'écrivez pas.

## Interrupteurs de fonctionnalités : vos propres `#define`

Le pack de la référence commence par six interrupteurs :

```wgsl
// Switches: put // before one to turn it off, or remove it to turn it on.
#define SHADOWS        // Real shadows, not shade under cover
#define SCENE_DEPTH    // Water deepens over its floor, with shore foam
#define SPARKLES       // Glitter in water's glint, and texels that catch light
#define RINGS          // Rings spreading on water
#define ICE_GLINTS     // Ice texels glint now and then
#define CLOUDS         // Clouds as blocks in the sky
```

Tout ce qui est en aval s'y fie : `#ifdef RINGS` autour de la fonction d'anneaux *et* les constantes d'anneaux *et* le terme d'anneaux dans la normale. L'intérêt, c'est **la suppression au niveau fonctionnalité** : commentez une ligne et la fonctionnalité entière — code, constantes et coût — disparaît de toutes les variantes du pack compilé.

Lisez les petites lignes avant d'adopter ceci :

- Ce sont des **interrupteurs de rédaction**, pas des options d'exécution. Chaque combinaison compile vers un pack différent ; le pack livré les a tous fixés. Les macros du moteur (`BLOXD_STRICT` / `BLOXD_ALPHA` / `BLOXD_SCENE_DEPTH`) sont le système de variantes à l'exécution — vos interrupteurs s'emboîtent *à l'intérieur* ([Préprocesseur](../api/preprocessor.md)).
- Un interrupteur qui ne retire qu'un *terme additif* tient surtout de la discipline décorative — le compilateur retire de toute façon le code mort. Les interrupteurs qui comptent suppriment **des boucles et des lectures de texture** (la boucle de bruit des anneaux, l'API d'ombres) ou des hooks entiers (CLOUDS retire `bloxdSkyLight` complètement, restaurant le ciel par défaut).
- Les constantes derrière un interrupteur doivent être gardées aussi (`#ifdef RINGS const RING_STRENGTH ... #endif`) — le validateur rejette les références inutilisées-mais-indéfinies dès que vous coupez l'interrupteur. Recompilez votre pack de test avec tous les interrupteurs coupés de temps en temps ; un pack qui ne compile que tout allumé n'a pas d'interrupteurs, seulement de la décoration.

## Le passage de relais surface → light

Le pipeline appelle **votre hook surface au milieu du shader et votre hook light à la fin, dans le même fragment** ([Intérieurs de l'invocation des hooks](../internals/hook-invocation.md)). Cela fait d'une `var<private>` à portée de module le canal naturel pour « ce que la surface a appris, la lumière en a besoin » :

```wgsl
#define SPARKLES   // (the pack's own feature switch, defined in pack.wgsl)

// What the surface hook leaves the light hook.
struct PackWaterLayers {
    waves: vec3f,
    rough: f32,
    drift: vec3f,
    chop: vec3f,
}
struct PackWaterSurface {
    layers: PackWaterLayers,
    rippled: vec3f,   // the normal, tilted by the layers
    thickness: f32,   // of the water the eye looks through
    foam: f32,        // with BLOXD_SCENE_DEPTH, else 0
#ifdef SPARKLES
    glint: vec2f,     // texelGlint()
#else
    sheen: f32,       // sheenTowards()
#endif
}
var<private> packWater: PackWaterSurface;
```

Les règles qui le gardent sûr :

- **L'initialisation à zéro est garantie.** Une `var<private>` démarre à zéro ; une variante dont le hook surface est absent ou rend la main tôt lit des zéros sains, jamais des déchets.
- **Écrivez avant tout `return` anticipé.** Deux raisons : votre propre hook light ne doit pas lire les valeurs du fragment précédent, et — plus pointu — **les dérivées lisent les pixels voisins** : si des invocations helper rendent la main avant la ligne qui calcule les valeurs fondées sur `bloxdOpaqueBehind()`, le `dpdx`/`dpdy` partagé du quad est un poison ([Recettes d'eau W11](../recipes/water.md) raconte tout).
- **Les champs conditionnels reflètent le motif du moteur.** Un `#ifdef` dans vos propres structures, c'est exactement ainsi qu'existe `BloxdSurface.alpha` ; cela garde compilables les variantes fonctions-coupées.
- **C'est un état par fragment, pas de la mémoire.** Rien ne survit d'un fragment, d'un draw ou d'une image à l'autre. Si vous avez aussi besoin de données par fragment dans le hook de *sommets* — c'est une invocation différente ; recalculez.

Le même mécanisme fait passer des données que l'API ne fournit pas : `bloxdOpaqueBehind()` est appelable depuis les deux hooks, mais la *normale arrière reconstruite* (une astuce de dérivées) est calculée une fois, dans le hook surface, et passée.

## Un pipeline d'éclairage, plusieurs matériaux

Les hooks light de la référence sont trois adaptateurs minces sur un seul pipeline :

```wgsl
// The pipeline's shared analysis (Lighting recipes L4): day, sunlit,
// block light and the composed world light, computed once per fragment.
struct PackLighting {
    day: f32,
    sunlit: f32,
    block: vec3f,
    world: vec3f,
}
fn pack_lighting(light: BloxdLightIn) -> PackLighting {
    let day = smoothstep(0.35, 0.85,
        dot(light.skyLightColour, vec3f(0.2126, 0.7152, 0.0722)));
    return PackLighting(day, 1.0, vec3f(0.0), vec3f(1.0));
}

// The hooks are thin adapters over it.
fn bloxdTerrainLight(surface: BloxdSurface, light: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(surface, light);
    let lit = pack_lighting(light);          // once per fragment
    var colour: vec3f;
    if (light.textureId == bloxdTextureIdIce) {
        colour = surface.colour * lit.world; // (material branch: ice)
    } else {
        colour = surface.colour * lit.world; // (the solid path)
    }
    out.colour = bloxdApplyFog(colour, light);
    return out;
}

fn bloxdModelLight(surface: BloxdSurface, light: BloxdLightIn) -> BloxdLight {
    // Models: the same solid path.
    var out = bloxdDefaultLight(surface, light);
    let lit = pack_lighting(light);
    out.colour = bloxdApplyFog(surface.colour * lit.world, light);
    return out;
}
```

Le point de branchement des matériaux est `textureId` (terrain seulement — les faces de modèle portent 0) ou `flags` (`surface.flags.emissive` sort la lave et les blocs lumineux du chemin de l'eau entièrement). Tout ce qui est indépendant du matériau — jour/nuit, ombres, lumière de bloc, étalonnage, brouillard — vit dans le pipeline ; tout ce qui est propre au matériau vit derrière une fonction de même forme : `(surface, light, lit) -> vec3f`.

**Le mémo, c'est le but.** `pack_lighting(light)` renvoie une structure (`day`, `sunlit`, `block`, `world`) que la glace, l'eau et le terrain consomment toutes ; `bloxdShadow()` est lu exactement une fois par fragment, à l'intérieur. Sans la structure, un pack redérive jour/nuit trois fois par fragment et lit trois fois la carte d'ombres.

## Les constantes comme tableau de réglage

Le `pack.wgsl` de la référence est un tiers de constantes, chacune avec un commentaire d'une ligne nommant ce qu'elle fait et (quand ce n'est pas évident) sa plage approximative :

```wgsl
const WHITECAP_STRENGTH = 0.08;         // On tall, rough crests.
const CREST_GLOW_STRENGTH = 0.5;        // Sunlight through wave tops.
const DRIFT_FOAM_STRENGTH = 0.32;
const FOAM_WIDTH = 0.7;                 // Blocks out from the shore,
const FOAM_SOLID = 0.45;                // solid this share, then fading.
```

Prenez-les pour **l'étalonnage de ce pack**, pas pour des valeurs standard : elles ont été réglées contre les couleurs de ciel, les hauteurs de vagues et l'étalonnage de ce pack. Quand vous empruntez une technique, empruntez sa *structure* et re-réglez les nombres contre votre propre ciel et votre propre étalonnage — les recettes [Eau](../recipes/water.md), [Glace](../recipes/ice.md) et [Nuages](../recipes/clouds.md) listent chaque constante avec sa plage fonctionnelle exactement pour cette raison. Deux disciplines gardent honnête un tableau de constantes :

- **Une constante, un sens.** Si `WIND_STRENGTH` met à l'échelle les anneaux, l'écume de dérive *et* la brume du ciel, régler le vent veut dire re-régler le ciel — gardez orthogonaux les réglages orthogonaux, ou documentez le couplage.
- **Les constantes dérivées dérivent visiblement.** `SHADE_COLOUR = vec3f(...) / (SUN_TINT * 1.25)` énonce sa relation à la teinte du soleil ; un nombre magique là casse en silence quand vous re-réglez le soleil.

## strict / allow dans un gros pack

La matrice de variantes ([Préprocesseur](../api/preprocessor.md)) fait qu'un pack compile de huit façons. En pratique, dans un pack de cette forme :

- **Hooks de sommets** : aucun du tout (la référence déplace ses vagues dans les normales, pas dans la géométrie) — la règle la plus stricte satisfaite en ne jouant pas.
- **`BLOXD_ALPHA`** : seul le hook surface des liquides écrit l'alpha ; il garde le plancher strict : `#ifdef BLOXD_STRICT alpha = max(alpha, surface.alpha)` — les jeux stricts ne reçoivent jamais une eau plus transparente que celle du moteur.
- **`BLOXD_SCENE_DEPTH`** : chaque appel à `bloxdOpaqueBehind()`, et l'écume qui en dépend, se tient derrière `#ifdef BLOXD_SCENE_DEPTH` avec un chemin `#else` (profondeur supposée, pas d'écume) — ainsi les variantes côté terrain compilent avec la même source.
- **Les interrupteurs se composent avec les macros de variante.** `#ifdef SPARKLES` à l'intérieur de `#ifdef BLOXD_ALPHA` marche ; ce que vous ne pouvez pas faire, c'est tester une macro de variante pour *décider d'un comportement* au-delà des faits documentés de visibilité des champs — les macros disent quels champs existent, pas dans quel jeu vous êtes.

## Ce que coûte chaque fonctionnalité

Aucune mesure ici — la *forme* des coûts, pour guider où tendre la main en premier quand les FPS chutent (voir [Performance](performance.md) pour la méthode) :

| Fonctionnalité | Coût par fragment | Remarques |
|---|---|---|
| Le pipeline d'éclairage (sections L) | ~2 produits scalaires de luma, une chaîne de `pow`, une lecture d'ombre | tourne sur *chaque* fragment — le coût plancher |
| Les couches d'eau | 4–6 pentes de bruit (16–24 hashs), 6 sinus | aucune lecture de texture ; coupez par distance les extras |
| Reflets de texels / paillettes | 1 PCG3D + 1–2 bruits de valeurs, glace seule / dessus de l'eau | le second hash seulement sur les texels éclairés |
| L'écume de rivage | mathématiques de géométrie + 2 PCG3D | seulement là où `behind.hit` sous des dessus d'eau |
| Les anneaux | 3 pentes de bruit en boucle | la fonctionnalité d'eau la plus facile à couper |
| La marche des nuages | 2–4 lectures de distance signée par pixel de *ciel* | le saut-en-avant fait le gros du travail |
| Le précalcul des nuages | une fois, hors du chemin de l'image | dépensez sans compter |

Deux gains structurels plus grands que n'importe quelle micro-optimisation : la sortie anticipée sur `fogAlpha` (sauter tout l'ombrage des liquides quand le brouillard a gagné — de l'eau d'horizon gratuite) et `bloxdSetCloudCover` seulement depuis le hook Sky (c'est une no-op ailleurs, ne perdez donc pas le temps des autres hooks à la calculer).

## Liste de vérification pour faire grandir un pack

1. Partez des hooks vers l'extérieur : d'abord les défauts, un effet, mesurez.
2. Introduisez `pack_lighting()` dès qu'un second matériau veut jour/nuit.
3. Ajoutez un interrupteur par fonctionnalité, avec ses constantes, et recompilez-le coupé.
4. Déplacez toute fonction utilisée deux fois dans la couche partagée ; nommez les constantes d'après ce qu'elles règlent.
5. Gardez l'assemblage en un seul fichier à une commande ; vérifiez que le fichier livré compile dans les 8 variantes avant de distribuer ([Liste de vérification en jeu](testing.md)).

## Voir aussi

- [Hooks de shader](../api/hooks.md) · [Préprocesseur](../api/preprocessor.md) · [Intérieurs de l'invocation des hooks](../internals/hook-invocation.md)
- [Recettes d'eau](../recipes/water.md) — le passage de relais et les règles de dérivées en contexte
- [Performance](performance.md) · [Liste de vérification en jeu](testing.md)
