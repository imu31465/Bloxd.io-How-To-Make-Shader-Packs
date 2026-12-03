# Distribution

> API cible : 5 · État : Verified

## Format de publication

1. Zip avec `pack.json` à la racine, dans les limites de taille ([Structure du pack](pack-structure.md))
2. Vérifiez que `pack.json` se trouve à la racine du zip (un unique dossier racine commun est retiré automatiquement)
3. Soignez `name` / `author` / `description` pour la publication

## Le listage Shader Packs dans le jeu

Ouvrez **Shader Packs** depuis l'écran Shader Pack des réglages pour parcourir et utiliser les packs publiés.

- **Tri** : Popular / Updated / Newest
- **Filtres** : Terrain / Water / Sky / Models / Shadows / All Games
- **Aperçu** : captures comparatives avant/après (scènes Forest / Desert / Water / Night / Cave), taux de lag, taille, nombre de fichiers, date de mise à jour
- **Utilisation** : le bouton Use Pack installe un pack comme vôtre à l'instant (le jeu gère le téléchargement)
- **Favoris** : les packs que vous mettez en favori apparaissent sous « My Packs »

### Publier un pack (Publish Pack)

Vous pouvez publier votre propre pack depuis le même écran. Les règles principales :

| Élément | Limite |
|---|---|
| Taille du téléversement | **512 KB** (la charge JSON incluant chaque fichier) |
| Nom du pack | 3–32 caractères |
| Description | jusqu'à 300 caractères |

- Un pack publié apparaît immédiatement dans le listage, et ses **captures sont générées automatiquement** (pleine taille 3840×2160, miniature 640×360 ; la génération peut prendre quelques minutes, et la regénération au plus une fois toutes les 30 minutes)
- Une version dont la génération des captures a échoué n'est visible que de vous, jusqu'à ce que vous téléversiez une version corrigée
- **Unlist** retire le pack du listage (les joueurs qui l'utilisent déjà le conservent)
- Téléverser une nouvelle version (Upload New Version) permet aussi de le renommer et d'éditer la description, le tout depuis le même écran
- Publier exige d'être connecté
- Les packs cassés par une mise à jour du jeu (ceux qui échouent à la validation après un changement d'API) sont masqués du listage jusqu'à ce que l'auteur téléverse un correctif

## Liste de contrôle avant publication

- [ ] `apiVersion: 5` (nombre, pas une chaîne)
- [ ] Les 8 variantes passent la validation (liste d'erreurs vide sur l'écran du chargeur)
- [ ] Vérifié visuellement dans un jeu allow comme dans un jeu strict
- [ ] Packs à animation de sommets / `discard` clairement signalés comme allow uniquement
- [ ] Jeux testés et date consignés dans les notes de version (les builds changent)
- [ ] Si vous publiez dans le listage du jeu, apparence vérifiée dans chaque scène de capture (Forest / Desert / Water / Night / Cave)

## Après la publication

- Les packs enregistrés par les joueurs se revalident automatiquement quand l'en-tête du moteur ou le registre de textures change avec une mise à jour du jeu
- **Les packs distribués en v1–v4 deviennent silencieusement inactifs** en v5 (voir [pack.json](manifest.md)) — les joueurs ne voient que la ligne de statut ; publiez et annoncez donc une version à jour
- Un pack publié dans le listage du jeu qu'une mise à jour casse reçoit une ligne de statut indiquant aux joueurs qu'il « a cessé de fonctionner après une mise à jour de Bloxd — attendez que l'auteur le corrige ou supprimez-le » — téléversez un correctif
- Quand l'API évolue, suivez les étapes de migration de l'[Historique des versions](../history/), incrémentez la version et republiez
