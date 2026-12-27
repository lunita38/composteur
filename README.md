<img src="images/logo.png" alt="Composteur" width="340">

Composteur réunit dans Home Assistant les départs, les trajets et l'info trafic des transports en commun : **Île-de-France Mobilités** (temps réel, info trafic) et **SNCF** (trajets et gares partout en France, avec la voie).

## Dernière version : 1.6.1

**Le moment de la journée dans les mini-calendriers des travaux.** Case pleine = toute la journée, case rayée = nuit ou soir, demi-case = en journée, avec une pastille d'horaire (« 🌙 22h → 5h », « ☀️ 9h → 17h »). Seule la carte change : il suffit de « Réinitialiser le cache du frontend ». Le détail est dans le [CHANGELOG](CHANGELOG.md).

## Installation

1. Dans **Paramètres › Marketplace**, ajoute ce dépôt (**Ajouter depuis un lien**) comme intégration, puis installe **Composteur**.
2. Redémarre Home Assistant.
3. **Paramètres › Appareils et services › Ajouter une intégration › Composteur**.
4. Saisis au moins une clé :
   - **Clé PRIM** (facultative) : sur [prim.iledefrance-mobilites.fr](https://prim.iledefrance-mobilites.fr/), pour l'Île-de-France.
   - **Jeton SNCF** (facultatif) : sur [numerique.sncf.com](https://numerique.sncf.com/startup/api/), pour toute la France.
5. Sur la page de l'intégration, ajoute tes **gares**, **lignes** et **trajets** (bouton « Ajouter » de chaque type) :
   - **Gare** : tape un nom, choisis dans une seule liste, c'est tout. Composteur ajoute d'un coup les départs IDFM, les départs SNCF avec la voie et les infos de la gare, dans un seul appareil, selon les clés que tu as saisies.
   - **Ligne** (Île-de-France) : tu choisis le mode (métro, RER, Transilien, tram, bus, autre), puis la ligne dans une liste, sans rien taper. Pour un bus, tape son numéro.
   - **Trajet** : départ, arrivée et créneau ; coche « Ajouter aussi le trajet retour » pour créer l'aller et le retour d'un coup.

## Ce que tu obtiens

| Ajout | Entité | État | Attributs principaux |
| --- | --- | --- | --- |
| Gare | Prochain départ IDFM | horodatage | `departs` (ligne, couleur, mode, destination, voie, numéro, mission, statut), `fin_service` (lignes en fin de service), `memorise` |
| Gare | Prochain départ SNCF | horodatage | `departs` (destination, numéro, voie, retard, hall, perturbations) |
| Gare | Infos gare | nombre d'ascenseurs/escaliers en panne | `ascenseurs`, `horaires`, `guichets`, `services`, `accessibilite`, `proprete` |
| Ligne IDFM | Info trafic | OK, Travaux, Perturbé, Interrompu, Info | `perturbations` (période, arrêts concernés, cause), `en_cours`, `a_venir`, `couleur`, `reseau`, `type_ligne` |
| Ligne IDFM | Ascenseurs en panne | nombre d'ascenseurs en panne sur la ligne | `pannes` (gare, emplacement, début, fin, source) |
| Trajet SNCF | Prochain train | horodatage | `trains` (départ, arrivée, retard, voie, numéro, messages), `passes` (trains partis depuis moins de 6 h), `voie`, `retard` |
| Chaque source | Actualiser (bouton), Dernière actualisation | horodatage | `refus_429`, `erreur` |

Dans les départs SNCF d'une gare, le métro, le tram et le bus sont écartés (ils sont dans les départs IDFM) et les RER et Transilien sont limités à 40, pour que les grandes lignes restent visibles.

Une gare n'a que les capteurs que permettent tes clés : sans clé PRIM, pas de départs IDFM ; sans jeton SNCF, ni départs SNCF ni infos gare. Les deux arrêts d'une même gare sont rapprochés par leur position, pas par leur nom.

**Si tu viens d'une version précédente** (1.2.x ou avant) : au premier démarrage, tes gares IDFM et SNCF ajoutées séparément sont fusionnées en une seule « gare » par lieu. Leurs capteurs changent de nom (`…_prochain_depart` devient `…_prochain_depart_idfm` et `…_prochain_depart_sncf`) : pense à mettre à jour tes cartes. Si une API ne répond pas à ce moment-là, la fusion est reportée au démarrage suivant et rien n'est cassé.

Les longues listes ne sont pas enregistrées dans l'historique, pour ne pas alourdir la base de données.

## La voie des trains SNCF

L'API SNCF ne donne pas la voie. Composteur la prend dans le [flux SNCF temps réel](https://transport.data.gouv.fr/datasets/horaires-sncf) (SIRI Lite, sans clé, trains de l'heure qui vient, environ 12 Mo toutes les 2 minutes) et, pour les trains d'Île-de-France, dans les départs IDFM. Elle apparaît dès qu'elle est annoncée en gare.

## Infos gare (Gares & Connexions)

Pour chaque gare ajoutée avec un jeton SNCF, un capteur « Infos gare » rassemble des données ouvertes Gares & Connexions (sans clé) : état des ascenseurs et escaliers mécaniques, horaires d'ouverture, guichets et points de vente (avec les moyens de paiement acceptés), services en gare, équipements d'accessibilité et taux de propreté. Son état est le nombre d'ascenseurs ou escaliers en panne (0 = tout va bien).

## Les cartes

Les cartes sont servies par l'intégration : rien à ajouter dans les ressources du tableau de bord. Elles apparaissent dans « Ajouter une carte », avec un aperçu et un éditeur en français.

| Carte | À quoi elle sert |
| --- | --- |
| `composteur-departs-card` | Départs en gare, panneau sombre dans les deux thèmes, onglets si plusieurs gares |
| `composteur-trajet-card` | Trajets SNCF : départ, arrivée, retard, voie, correspondances |
| `composteur-tableau-card` | Le tableau complet des départs d'une gare : IDFM et grandes lignes, voie, retards, détail des perturbations |
| `composteur-trains-card` | Trains d'un trajet : en route, déjà arrivés, prochains départs |
| `composteur-travaux-card` | Travaux et déviations de tes lignes |
| `composteur-ascenseurs-card` | Ascenseurs en panne par gare (`vue: anciennete` : leur ancienneté) |
| `composteur-trafic-card` | Info trafic par ligne, perturbations en cours et à venir |
| `composteur-gare-card` | Infos Gares & Connexions d'une gare |
| `composteur-gares-card` | Résumé de toutes tes gares : pannes d'ascenseurs, horaire du jour, propreté, services (détail au toucher) |
| `composteur-sources-card` | Une tuile par source, appui = actualiser |
| `composteur-accueil-card` | Tuiles de navigation vers les vues, avec un sous-titre (prochain départ, état d'une ligne) |
| `composteur-menu-card` | Menu transports : tuiles résumées (ascenseurs, travaux, départs, gares, trajets, une ligne) et tuiles d'actualisation, réglables par formulaire |

## Options

Intervalles d'actualisation par source (départs IDFM 5 min, ascenseurs 60 min, infos gare 2 h…) et pause de nuit (par défaut de 1 h à 5 h) pour ménager les quotas des API. Un appui sur un bouton « Actualiser » passe outre la pause.

## Données

Île-de-France Mobilités (PRIM, dont les pannes d'ascenseur, et référentiel des lignes en données ouvertes pour les couleurs), SNCF (api.sncf.com), SNCF Voyageurs (flux temps réel sur transport.data.gouv.fr) et Gares & Connexions (ressources.data.sncf.com), sous leurs licences respectives.

## Remerciements

Composteur remplace et s'inspire de deux intégrations existantes, qui ont montré la voie avant lui :

- **[IDF Mobilité Assistant](https://github.com/yyrkoon94/idf_mobilite_assistant)** par [@yyrkoon94](https://github.com/yyrkoon94), pour les départs et l'info trafic Île-de-France Mobilités.
- **[SNCF API HA](https://github.com/Master13011/SNCF-API-HA)** (`sncf_trains`) par [@Master13011](https://github.com/Master13011), pour le suivi de trajets SNCF.

Merci à leurs auteurs. Composteur n'est affilié à aucun des deux.

### Suivi des intégrations d'origine

Composteur est écrit à part (aucun code copié) : quand une de ces intégrations évolue, on compare à la main et on reporte ce qui est utile. Dernière comparaison :

| Intégration | Version vue | Date | Reporté dans Composteur |
|---|---|---|---|
| SNCF API HA (`sncf_trains`) | 2.2.6 | 27/12/2026 | plage de nuit, 1 à 10 trains par trajet, 404 « aucun résultat » (voir CHANGELOG) ; alertes de retard, quota API et trajets directs seuls non repris |
| IDF Mobilité Assistant | non comparée | | |

