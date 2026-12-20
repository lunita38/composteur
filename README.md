<img src="images/logo.png" alt="Composteur" width="340">

Composteur réunit dans Home Assistant les départs, les trajets et l'info trafic des transports en commun : **Île-de-France Mobilités** (temps réel, info trafic) et **SNCF** (trajets et gares partout en France, avec la voie).

## Dernière version : 1.1.0

Les six cartes de tableau de bord arrivent : départs, trajet, info trafic, infos gare, sources et accueil. Elles sont servies par l'intégration, donc il n'y a aucune ressource à ajouter, et chacune a son éditeur en français. Le détail est dans le [CHANGELOG](CHANGELOG.md).

## Installation

1. Dans **Paramètres › Marketplace**, ajoute ce dépôt (**Ajouter depuis un lien**) comme intégration, puis installe **Composteur**.
2. Redémarre Home Assistant.
3. **Paramètres › Appareils et services › Ajouter une intégration › Composteur**.
4. Saisis au moins une clé :
   - **Clé PRIM** (facultative) : sur [prim.iledefrance-mobilites.fr](https://prim.iledefrance-mobilites.fr/), pour l'Île-de-France.
   - **Jeton SNCF** (facultatif) : sur [numerique.sncf.com](https://numerique.sncf.com/startup/api/), pour toute la France.
5. Sur la page de l'intégration, ajoute tes **gares**, **lignes** et **trajets** (bouton « Ajouter » de chaque type). La recherche se fait par nom ; tu peux aussi saisir l'identifiant à la main.

## Ce que tu obtiens

| Ajout | Entité | État | Attributs principaux |
| --- | --- | --- | --- |
| Gare ou arrêt IDFM | Prochain départ | horodatage | `departs` (ligne, mode, destination, voie, numéro, mission), `memorise` |
| Ligne IDFM | Info trafic | OK, Travaux, Perturbé, Interrompu, Info | `perturbations`, `en_cours`, `a_venir`, `ascenseurs_en_panne` |
| Trajet SNCF | Prochain train | horodatage | `trains` (départ, arrivée, retard, voie, numéro, messages), `voie`, `retard` |
| Gare SNCF | Prochain départ | horodatage | `departs` (destination, numéro, voie, retard) |
| Gare SNCF | Infos gare | nombre d'ascenseurs/escaliers en panne | `ascenseurs`, `horaires`, `guichets`, `services`, `accessibilite`, `proprete` |
| Chaque source | Actualiser (bouton), Dernière actualisation | horodatage | `refus_429`, `erreur` |

Les longues listes ne sont pas enregistrées dans l'historique, pour ne pas alourdir la base de données.

## La voie des trains SNCF

L'API SNCF ne donne pas la voie. Composteur la prend dans le [flux SNCF temps réel](https://transport.data.gouv.fr/datasets/horaires-sncf) (SIRI Lite, sans clé, trains de l'heure qui vient, environ 12 Mo toutes les 2 minutes) et, pour les trains d'Île-de-France, dans les départs IDFM. Elle apparaît dès qu'elle est annoncée en gare.

## Infos gare (Gares & Connexions)

Pour chaque gare SNCF ajoutée, un capteur « Infos gare » rassemble des données ouvertes Gares & Connexions (sans clé) : état des ascenseurs et escaliers mécaniques, horaires d'ouverture, guichets et points de vente (avec les moyens de paiement acceptés), services en gare, équipements d'accessibilité et taux de propreté. Son état est le nombre d'ascenseurs ou escaliers en panne (0 = tout va bien).

## Les cartes

Les cartes sont servies par l'intégration : rien à ajouter dans les ressources du tableau de bord. Elles apparaissent dans « Ajouter une carte », avec un aperçu et un éditeur en français.

| Carte | À quoi elle sert |
| --- | --- |
| `composteur-departs-card` | Départs en gare, panneau sombre dans les deux thèmes, onglets si plusieurs gares |
| `composteur-trajet-card` | Trajets SNCF : départ, arrivée, retard, voie, correspondances |
| `composteur-trafic-card` | Info trafic par ligne, perturbations en cours et à venir |
| `composteur-gare-card` | Infos Gares & Connexions d'une gare SNCF |
| `composteur-sources-card` | Une tuile par source, appui = actualiser |
| `composteur-accueil-card` | Tuiles de navigation vers les vues |

## Options

Intervalles d'actualisation par source et pause de nuit (par défaut de 1 h à 5 h) pour ménager les quotas des API. Un appui sur un bouton « Actualiser » passe outre la pause.

## Données

Île-de-France Mobilités (PRIM), SNCF (api.sncf.com), SNCF Voyageurs (flux temps réel sur transport.data.gouv.fr) et Gares & Connexions (ressources.data.sncf.com), sous leurs licences respectives.

## Remerciements

Composteur remplace et s'inspire de deux intégrations existantes, qui ont montré la voie avant lui :

- **[IDF Mobilité Assistant](https://github.com/yyrkoon94/idf_mobilite_assistant)** par [@yyrkoon94](https://github.com/yyrkoon94), pour les départs et l'info trafic Île-de-France Mobilités.
- **[SNCF API HA](https://github.com/Master13011/SNCF-API-HA)** (`sncf_trains`) par [@Master13011](https://github.com/Master13011), pour le suivi de trajets SNCF.

Merci à leurs auteurs. Composteur n'est affilié à aucun des deux.
