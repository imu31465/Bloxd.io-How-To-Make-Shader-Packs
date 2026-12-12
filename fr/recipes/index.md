# Recettes

Exemples de code classés par objectif. Pour comprendre les mécanismes, consultez les [Guides](../guides/). Les exemples utilisent la terminologie de l’API v5 (`flags`, `bloxdLit()`, `fogAlpha`, `bloxdSeconds()`) et prévoient les protections nécessaires pour les 8 variantes (strict / allow × terrain / liquid / model / sky).

## Carte

| Page | Contenu |
|---|---|
| [Recettes de couleur](colors.md) | teinte, saturation, température de couleur, sépia, dégradés d'altitude |
| [Recettes d'éclairage](lighting.md) | courbes en S, brouillard maison, nuit, grottes, couchant |
| [Recettes d'émission](emission.md) | lampes pulsantes, minerais lumineux, lucioles |
| [Recettes de coordonnées](coordinates.md) | coordonnées monde/bloc, damiers, hachages, vecteurs de vue |
| [Recettes d'animation](animation.md) | cycles jour, oscillation, aurore |
| [Recettes de liquides](liquids.md) | ondulations, alpha, trouble sous-marin |
| [Recettes d'eau](water.md) | le système de vagues en couches, reflets, scintillements, absorption par profondeur, écume de rivage |
| [Recettes de glace](ice.md) | éclairage des faces de glace, reflets stables par texel, scintillement préservant l'AO, blanchiment |
| [Recettes de nuages](clouds.md) | la texture de nuages, cumulus/cirrus, ombrage, dérive, ombres au sol |
| [Recettes de ciel, soleil et lune](sky.md) | cacher-puis-repeindre les corps natifs, formes, halo, étoiles, couchants |
| [Recettes de sommets (allow seul)](vertices.md) | balancement de l'herbe, vagues, terrain pulsant |
| [Boîte à outils mathématiques](math.md) | hashs, bruit et son gradient analytique, cycles à enroulement sûr, écrêtage doux, luma, select(), arrondi |
| [Recettes de réalisme](realism.md) | chaud×froid, specular, ACES, ombres projetées |
| [Shaders de modèle](model-shaders.md) | v5 — objets tenus, skins, balancement des plantes |
| [Effets d'enchantement](enchant-effects.md) | v5 — retirer, booster, recolorer le scintillement |

> API cible : 5 · État : Verified (ports v5 des recettes originales — vérifiez malgré tout par compilation en jeu avant de distribuer)
