# Guides

Cette section explique le fonctionnement des shader packs et les principes qui les sous-tendent. Pour connaître leurs possibilités et leurs limites, consultez [Ce que les packs de shaders peuvent et ne peuvent pas faire](constraints.md). Les exemples de code classés par objectif se trouvent dans les [Recettes](../recipes/).

## Carte

| Page | Contenu |
|---|---|
| [Architecture d'un pack](architecture.md) | interrupteurs de fonctionnalités, découpage des sources, le passage de relais surface→light, un pipeline pour plusieurs matériaux |
| [Comment fonctionne l'éclairage](lighting.md) | ce que fait l'éclairage par défaut du moteur, et jusqu'où vous pouvez le reconstruire |
| [Ombres](shadows.md) | skyLight comme carte d'ombres par voxel ; l'inversion du lift |
| [Rendre l'eau d'aspect naturel](water.md) | la recette d'eau intégrée et la réalité sous-marine en 3 couches (le système complet : [Recettes d'eau](../recipes/water.md)) |
| [Concevoir des looks nocturnes](night.md) | le problème « ombres sombres mais surfaces brillantes » |
| [Modèles et textures](models.md) | ce que le programme Model dessine et lit |
| [Réalisme : deux écoles](realism.md) | les écoles additive et de rééclairage complet |
| [Ce que les packs de shaders peuvent et ne peuvent pas faire](constraints.md) | la carte des capacités : atteignable, inatteignable, conditionnel, et pourquoi |
| [Performance](performance.md) | table des coûts et conseils pratiques |
| [Liste de vérification en jeu](testing.md) | la liste de contrôle avant publication |
| [Combiner avec des packs de textures](combinations.md) | l'appariement avec les packs de textures |
| [Astuces de débogage](debugging.md) | diagnostics symptôme → cause |

> API cible : 5
