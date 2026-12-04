# Données du moteur

> API cible : 5 · Usage : résumé des spécifications

Cette page résume l'API accessible aux shader packs et les limites importantes lors de la création d'un pack. Consultez les références correspondantes pour les définitions et les exemples.

## Vue d'ensemble de l'API

| Élément | Spécification |
|---|---|
| Version de l'API | `5` |
| Hooks | 10 (Terrain / Liquid / Model × Vertex / Surface / Light + Sky), plus le hook de texture de nuages `bloxdCloudTexture` |
| Variantes | 8 (allow / strict × terrain / liquid / model / sky) |
| Macros | `BLOXD_STRICT`, `BLOXD_ALPHA` et `BLOXD_SCENE_DEPTH`. `BLOXD_LIGHTING` n'est pas disponible |
| Uniform du pack | 80 octets. Voir [Format du pack](../api/pack-format.md) pour les offsets |
| Textures | Utilisez les constantes nommées au format `bloxdTextureId<Name>`. Ne figez jamais les ID numériques |
| Noms réservés | Les identifiants commençant par `bloxd` sont réservés au moteur |

## Limites du pack

| Élément | Limite |
|---|---:|
| Fichiers WGSL | 256 |
| Total des sources WGSL | 256 KB |
| `pack.json` | 64 KB |
| Archive ZIP | 32 MB |
| Entrées ZIP | 1 024 |

Placez un seul manifeste à la racine du ZIP et enregistrez les fichiers en UTF-8. Les chemins dupliqués et les formats ZIP non pris en charge sont refusés. Voir [Format du pack](../api/pack-format.md) pour plus de détails.

## Principales fonctions de l'API v5

- `bloxdShadow()` et `bloxdAirShadow(t)` / `bloxdAirShadowSteps(offset, count)` exposent les informations d'ombre du soleil et de la lune.
- `bloxdShadowDirection()` renvoie la direction de la lumière qui projette l'ombre.
- Le hook Sky `bloxdSkyLight` peint le ciel de la Terre, et `bloxdCloudTexture` avec les fonctions de texture de nuages dessine les nuages ; pour les reflets, les hooks de surface / light peuvent appeler `bloxdSky(direction)`.
- Les 8 fonctions de bruit (`bloxdValueNoise*` / `bloxdGradientNoise*`) construisent le détail procédural.
- `bloxdTexelNeighbourhood` lit d'un coup le 3×3 qui entoure un texel.
- Définissez le champ facultatif `keepCircleShadows` de `pack.json` sur `true` pour conserver les ombres circulaires traditionnelles tout en utilisant l'API d'ombre.
- Vérifiez l'éclairage à l'exécution avec `bloxdLit()` ; la macro `BLOXD_LIGHTING` n'est pas prise en charge.

## Voir aussi

- [Référence de l’API](../api/) — fonctions, structures et constantes
- [Format du pack](../api/pack-format.md) — manifeste, uniform et limites du chargeur
- [Catalogue de textures](../api/texture-catalog.md) — noms de textures disponibles
- [Politique par jeu](policy.md) — couverture allow / strict
- [Guide de migration de l'API v4](../history/v4.md) — migration depuis la version précédente
