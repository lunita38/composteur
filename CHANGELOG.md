# Changelog

## Non publié

**Trajets SNCF : voie d'arrivée et arrêts intermédiaires** (idées reprises de SNCF API HA 2.2.7).

- La voie d'arrivée est lue dans le flux ouvert SNCF temps réel, avec la voie de départ. Elle s'affiche en pastille « Arrivée voie X » quand le flux l'annonce (souvent absente au terminus).
- Chaque train d'un trajet liste ses arrêts intermédiaires (nom, heure réelle, heure prévue), repliés dans la carte « Trains » : « Voir les N arrêts intermédiaires ».
- Le cas « aucun train dans le créneau » (404 `no_solution`) était déjà traité comme une liste vide : rien à changer.

## 1.7.4

**Train, TER, autocar : on les distingue d'un coup d'œil.** Dans la carte « Trains d'un trajet », chaque type de transport a maintenant sa couleur, son icône et son style.

- Autocar : 🚌 orange, bordure en pointillés. TER : 🚆 violet. TGV : 🚄 bordeaux. Ouigo : 🚄 rose. Intercités : 🚂 vert. RER : 🚈 rouge. Train Transilien : 🚆 bleu-vert.
- La bordure gauche, le fond teinté, la barre de progression, l'icône du train en route et la pastille du type reprennent la couleur du type.
- La pastille « arrive dans… » garde sa couleur de retard (vert, orange, rouge), pour ne pas mélanger type et état.
- Trains déjà arrivés : même code couleur, atténué.

## 1.7.3

**Suivi de train plus rapide.** Correctif du tracé des voies de 1.7.2, qui pouvait rendre `suivi_train` très lent sur un long trajet (carte « Mon trajet » bloquée sur « Recherche du train »).

- Un tronçon entre deux gares de plus de 150 km reste en ligne droite (la zone OpenStreetMap à télécharger serait énorme).
- Durée totale limitée à 25 s pour toutes les voies d'un suivi ; au-delà, le reste est en ligne droite (non gardé en mémoire, réessayé au suivi suivant).
- Délais plus courts par requête OpenStreetMap (25 s).

## 1.7.2

**Coordonnées GPS des gares dans le suivi de train.** Prépare la carte « Mon trajet » (avancée GPS du téléphone pendant un trajet).

- `composteur.suivi_train` renvoie maintenant `lon` et `lat` pour chaque arrêt (`null` si l'API SNCF ne les donne pas).
- Il renvoie aussi `jambes` : pour chaque couple de gares consécutives, les points `[lon, lat]` de la voie ferrée. Source au choix dans les options (« Tracé des voies ») ou avec le champ `voies` de l'action : `osm` (OpenStreetMap, complet, par défaut), `sncf` (données ouvertes SNCF, incomplètes : les trous sont comblés en ligne droite) ou `droite` (lignes droites). Si une source ne répond pas ou ne trouve pas de chemin, la jambe est une ligne droite. Le premier suivi d'un trajet peut prendre quelques secondes ; les voies sont ensuite gardées en mémoire jusqu'au redémarrage.

## 1.7.1

**Réglages graphiques pour les 4 dernières cartes.** Les cartes Tableau des départs, Trains d'un trajet, Travaux et déviations et Ascenseurs ont maintenant un éditeur graphique (ha-form), comme les autres cartes Composteur.

- Tableau des départs : titre et liste des gares.
- Trains d'un trajet et Travaux et déviations : titre.
- Ascenseurs : choix de l'affichage (pannes en cours ou ancienneté) et titre.
- Les réglages déjà enregistrés dans tes tableaux ne changent pas.

## 1.7.0

**Suivre un train par son numéro, avec son retard.** Version stable : elle reprend tout le contenu des versions bêta 1.7.0b1 à 1.7.0b6 (détaillées plus bas).

- Nouvelle action `composteur.suivi_train` (numéro, jour, `depuis`, `vers` facultatifs) : renvoie tous les arrêts du train, avec heure prévue, heure réelle et retard à chaque arrêt, les perturbations et leurs messages. Le train est retrouvé dans les horaires des gares ; seules les perturbations de CE train comptent.
- **Quota de l'API SNCF** (repris de SNCF API HA 2.2.6) : option, capteur « Requêtes SNCF (24 h) » et pause automatique sur une réponse 429.
- Une réponse 404 « aucun résultat » de l'API SNCF n'est plus une erreur.
- L'attribut `arrivees` des capteurs de gare (1.7.0b1) est retiré.
- Limite : l'API ouverte de la SNCF ne donne ni cause ni heure d'arrivée corrigée pour certains trains (ex. Intercités de nuit) ; rien n'est estimé.

## 1.7.0b6

**Version bêta. Suivi de train : les perturbations des autres trains ne sont plus mélangées.** En 1.7.0b5, la réponse du trajet contenait encore les perturbations d'autres trains, ce qui pouvait fausser le retard à l'arrivée.

- Les perturbations du trajet lui-même sont aussi filtrées sur celles liées au train suivi.

## 1.7.0b5

**Version bêta. Suivi de train : seules les perturbations de CE train comptent.** En 1.7.0b4, les retards de tous les trains de la gare étaient mélangés : un train sans retard pouvait afficher le retard d'un autre.

- Les perturbations sont filtrées sur celles liées au train suivi.

## 1.7.0b4

**Version bêta. Suivi de train : le train est retrouvé dans les horaires des gares.** En 1.7.0b3, l'API SNCF répondait « objet introuvable » : le numéro n'est pas un filtre utilisable sur les trajets.

- L'action `composteur.suivi_train` accepte `depuis` et `vers` (noms de gares). Elle cherche le train par son numéro dans les arrivées de la gare d'arrivée, les départs de la gare de départ, puis dans tes gares suivies, et lit ensuite son trajet complet.
- Le retard de chaque arrêt vient de la différence entre le temps réel et l'horaire de base, complété par les retards annoncés dans les perturbations.
- Chaque échec écrit la cause dans le journal (« Suivi train … »). Non vérifié avec la vraie API SNCF.

## 1.7.0b3

**Version bêta. Suivi de train : le numéro est cherché avec le filtre documenté de l'API SNCF.** En 1.7.0b2, l'API répondait « aucun résultat » pour tous les trains (paramètre `headsign` simple).

- Le suivi essaie d'abord `filter=vehicle_journey.has_headsign(numéro)`, puis l'ancien paramètre. Chaque essai sans résultat écrit dans le journal l'erreur renvoyée par l'API (« Suivi train … : rien avec … »).
- Non vérifié avec la vraie API SNCF.

## 1.7.0b2

**Version bêta. Suivre un train par son numéro, sans gare à suivre.** Remplace les arrivées de gare de la 1.7.0b1 (retirées).

- Nouvelle action `composteur.suivi_train` (numéro, jour facultatif) : renvoie tous les arrêts du train, avec heure prévue, heure réelle et retard à chaque arrêt, le retard à l'arrivée, l'annulation et les perturbations. Elle compare le temps réel de l'API SNCF à l'horaire de base.
- L'attribut `arrivees` ajouté aux capteurs de gare en 1.7.0b1 est retiré, ainsi que l'appel API supplémentaire par gare.
- **Quota de l'API SNCF** (repris de SNCF API HA 2.2.6) : chaque requête de la clé SNCF est comptée sur 24 h glissantes (5000 par défaut, réglable dans les options). Un nouveau capteur « Requêtes SNCF (24 h) » montre l'usage ; au quota ou sur une erreur 429, les requêtes sont mises en pause (durée donnée par l'API) et les derniers trains restent affichés. Le compteur survit aux redémarrages. Les recherches de gare du formulaire ne sont pas comptées.
- Une réponse 404 « aucun résultat » de l'API SNCF (`no_solution`, `unknown_object`) n'est plus une erreur : liste vide. Repris de SNCF API HA 2.2.6.
- Non vérifié avec la vraie API SNCF : si aucun train n'est trouvé, la réponse brute est écrite dans le journal (« Suivi train … »).

## 1.7.0b1

**Version bêta. Arrivées SNCF : le retard d'un train qui arrive dans une de tes gares.** Jusqu'ici Composteur ne lisait que les départs : un train parti d'une gare non suivie (par exemple Gap → Paris Austerlitz) n'apparaissait nulle part.

- Chaque capteur « Prochain départ SNCF » d'une gare a un nouvel attribut `arrivees` : numéro du train, heure prévue et réelle, retard en minutes, voie, annulation et perturbations. Les trains urbains (métro, tram, bus) sont écartés.
- Un appel de plus à l'API SNCF par gare et par actualisation. Si cet appel échoue, les départs restent affichés.
- La carte « Mes billets » (tableau perso, hors Composteur) peut retrouver ton train par son numéro et afficher son retard.

## 1.6.3

**Trajets SNCF : créneaux qui passent minuit, et suivi des intégrations d'origine.** Correctifs repris de SNCF API HA 2.2.5.

- Un créneau comme 22:00 → 02:00 cherchait les trains du mauvais jour (demain au lieu de ce soir) et ne montrait rien après minuit. Il vise maintenant le bon créneau, y compris après minuit.
- Le nombre de trains d'un trajet est limité à 10 dans le formulaire (les trajets existants ne changent pas).
- Le README note désormais la version d'origine comparée de chaque intégration qui a inspiré Composteur.

## 1.6.2

**Nouvelle carte `composteur-menu-card` : le menu « Transports parisiens ».** Bandeau, tuiles d'actualisation (IDF Mobilités, trajets SNCF, grandes lignes) et tuiles résumées (ascenseurs en panne, travaux et déviations, prochains départs, gares, trajets, une ligne au choix). Tout se règle dans le formulaire : type, nom, emoji, lien, dégradé, capteur.

## 1.6.1

**Le moment de la journée dans les mini-calendriers des travaux.** Chaque jour de travaux se distingue : case pleine = toute la journée, case rayée = nuit ou soir (de 18 h à 6 h), demi-case = en journée (6 h à 18 h). Une pastille d'horaire s'ajoute en tête : « Toute la journée », « 🌙 22h → 5h » ou « ☀️ 9h → 17h ». Une nuit qui finit avant 6 h compte sur le jour de départ. Les horaires viennent des périodes données par l'API : des travaux annoncés en une seule longue période, avec l'horaire seulement dans le texte, restent en case pleine.

## 1.6.0

**Calendrier des travaux dans la carte `composteur-travaux-card`.** Chaque travaux ou perturbation (en cours ou prévu) a son mini-calendrier du mois : jours concernés en couleur de gravité, week-ends grisés, aujourd'hui entouré, avec « N j semaine / N j week-end ». Si les travaux chevauchent deux mois, les deux s'affichent côte à côte. L'intégration expose maintenant toutes les périodes non terminées (attribut `periodes` de chaque perturbation) : des travaux « chaque week-end » ou « de nuit » montrent leurs jours exacts. Les attributs `debut` et `fin` ne changent pas.

## 1.5.2

**Fin de l'alerte « via_device obsolète » dans Réparations.** Home Assistant déprécie le paramètre `via_device` (retrait prévu en 2027.8). Composteur rattache maintenant chaque gare, ligne ou trajet à l'appareil principal avec `via_device_id`, une fois les appareils créés. Rien ne change dans l'affichage ni dans les capteurs.

## 1.5.1

**Tableau des départs plus lisible, avec le bon hall à Gare de Lyon.** La voie passe sous l'heure et le hall, dans la colonne de gauche, et la destination reprend toute la largeur. À Gare de Lyon, une voie à lettres est au hall 1 et une voie à chiffres au hall 2 ; quand l'API donne « Hall 2 » à la place de la voie, il s'affiche comme hall. Les doublons disparaissent des grandes lignes (nom du type de train déjà dans le badge, nom du parcours, « Temps réel » sur chaque ligne) : il reste le numéro, la ligne et le réseau, les vélos et le CO₂.

## 1.5.0

**Nouvelle carte `composteur-gares-card` : le résumé de toutes tes gares.** Une tuile par gare (trouvées automatiquement) avec une pastille « tout fonctionne » ou « 3/5 en panne », l'horaire d'ouverture du jour, la propreté, le nombre de guichets et de services, et les équipements en panne avec leur localisation. Au toucher, le détail : horaires de la semaine, services et accessibilité. En haut, un bilan de toutes les gares.

## 1.4.2

**Gare de Lyon : les grandes lignes ne sont plus coupées par les RER.** Le capteur SNCF d'une gare gardait 80 départs, presque tous des RER à Gare de Lyon. Les RER et Transilien sont désormais limités à 40 par capteur et le total passe à 120, pour que les TGV, Intercités et TER suivants restent visibles.

## 1.4.1

**Les trains grandes lignes manquants à Montparnasse réapparaissent.** Le capteur SNCF d'une gare était rempli par le métro (35 départs, presque tous RATP) et coupait les TGV et trains Rémi. Le métro, le tram et le bus sont désormais écartés du capteur SNCF (ils restent dans les départs IDFM), 300 départs sont demandés à l'API et 80 sont gardés dans le capteur.

## 1.4.0

**Tes quatre vues de tableau de bord deviennent des cartes Composteur, identiques à aujourd'hui, avec la voie en plus.**

Nouvelles cartes (le fichier est chargé par l'intégration, aucune ressource à ajouter) :

- **`composteur-tableau-card`** : le « Tableau SNCF » (départs IDFM et grandes lignes par gare, onglets, modes, compte à rebours, « imminent », détail des perturbations en fenêtre, « service terminé »). La **voie** s'affiche pour les départs SNCF et IDFM.
- **`composteur-trains-card`** : « Trains Dreux ⇄ Paris » (trains en route avec leur progression, trains déjà arrivés, prochains départs, avertissements). La voie du train est ajoutée.
- **`composteur-travaux-card`** : « Travaux et déviations » (par ligne : couleur, réseau, sévérité, période, arrêts concernés, barre d'avancement).
- **`composteur-ascenseurs-card`** : « Ascenseurs en panne » (par gare, filtre par ligne) et, avec `vue: anciennete`, « Ancienneté des pannes ».

Pour que ces cartes aient tout ce que lisaient les anciennes vues, l'intégration apporte :

- **Départs IDFM** : numéro public et couleur de chaque ligne (le « 91 » jaune, le métro 14 violet…), tirés du référentiel ouvert d'IDFM ; opérateur, arrêt, « à quai », note, « dernier départ » ; nombre de lignes dont le service est terminé (`fin_service`).
- **Départs SNCF** : hall, réseau, nom commercial, code de la ligne, « vélo accepté », CO₂, fraîcheur, « supprimé » et détail des perturbations en cours (effet, cause, messages, période, arrêts touchés). Au moins 40 départs sont demandés pour que les TGV ne soient pas noyés par les métros et les RER.
- **Trajets** : effet et cause de la perturbation ; les trains déjà partis sont gardés 6 heures (attribut `passes`) pour montrer « en route » et « déjà arrivés ».
- **Info trafic** : couleur, réseau et type de chaque ligne ; l'état « Travaux » est de nouveau reconnu (la cause arrive en « TRAVAUX »).
- **Pannes d'ascenseur** : nouvelle source « IDFM ascenseurs » (un capteur « Ascenseurs en panne » par ligne suivie, un bouton Actualiser, intervalle réglable, 60 min par défaut). Ces pannes ne figurent pas dans l'envoi groupé des perturbations : elles viennent des messages de chaque ligne.
- **Boutons d'actualisation** : les cartes retrouvent le bon bouton de chaque source (l'info trafic n'était pas reconnue par la carte Sources).
- **Bus** : le nom du réseau n'est plus affiché dans la liste d'ajout quand il ne sert à rien (« Bus 91 » au lieu de « Bus 91 · Seine Orly »).

## 1.3.4

**Paris Gare de Lyon : la partie SNCF est enfin proposée.**

- Dans la couverture de l'API SNCF, Paris Gare de Lyon n'existe que sous son identifiant IDFM (`stop_area:IDFM:73626`), mais c'est bien avec lui que l'API donne les départs, grandes lignes comprises. Quand aucune gare SNCF distincte n'est trouvée, Composteur utilise cet identifiant pour la partie SNCF de la gare.

## 1.3.3

**Paris Gare de Lyon : la partie SNCF est de nouveau trouvée.**

- Pour certaines gares (Paris Gare de Lyon), la recherche par nom de la SNCF ne renvoie que l'arrêt IDFM. Composteur cherche maintenant aussi les gares SNCF autour de cet arrêt (moins de 800 m, avec un mot commun dans le nom) et les rapproche, comme pour les autres gares.

## 1.3.2

**Diagnostic de la recherche de gares.**

- La recherche de gare et de trajet écrit dans le journal de Home Assistant ce que renvoient les API SNCF et PRIM (identifiants reçus, erreurs), pour comprendre pourquoi une gare SNCF n'apparaît pas.

## 1.3.1

**Correctif : la recherche SNCF ne trouvait plus rien.**

- Les gares SNCF ont des identifiants de formes variées (`stop_area:SNC:FR::LMU:…`, pas seulement `stop_area:SNCF:…`). Le filtre de la 1.1.1 les écartait, d'où « gare introuvable » pour les trajets et seulement des arrêts IDFM pour les gares. Tous les arrêts de la couverture SNCF sont de nouveau proposés, avec leur identifiant d'origine.

## 1.3.0

**Ajout par type, en une fois.**

- **Gare** : un seul ajout remplace « Gare IDFM » et « Gare SNCF ». Tu tapes un nom, tu choisis dans une seule liste, et Composteur ajoute les départs IDFM, les départs SNCF avec la voie et les infos Gares & Connexions, dans un seul appareil. Les deux arrêts d'une même gare sont rapprochés par leur position (moins de 800 m) et par un mot du nom, ce qui évite d'enregistrer un arrêt IDFM comme une gare SNCF.
- **Fusion automatique** : au premier démarrage, les anciennes gares IDFM et SNCF sont fusionnées en une « gare » par lieu. Si une API ne répond pas à ce moment-là, la fusion est reportée et les anciens ajouts continuent de fonctionner.
- **Breaking change** : les capteurs « Prochain départ » d'une gare deviennent « Prochain départ IDFM » et « Prochain départ SNCF » (nouveaux identifiants d'entité) ; à reporter dans les cartes.
- **Trajet** : case « Ajouter aussi le trajet retour » pour créer l'aller et le retour d'un coup.
- **Ligne** : plus de recherche par nom. Tu choisis le mode (métro, RER, Transilien, tram, bus, autre), puis la ligne dans une liste ; le bus se cherche par numéro. La liste vient du référentiel officiel des lignes d'Île-de-France Mobilités (données ouvertes, sans clé).

Aussi dans cette version :

- Infos gare : la gare est maintenant retrouvée par sa position, et non par son code UIC. Deux raisons : un arrêt IDFM n'a pas de code UIC, et le champ « codes_uic » de Gares & Connexions est multivalué (« 87686030;87686006 »), donc l'API ne sait pas le filtrer partiellement. Les six jeux de données sont interrogés avec tous les codes UIC de la gare. Cela corrige « Infos gare » restée indisponible pour Paris Gare de Lyon.

## 1.2.0

- L'icône et le bandeau sont maintenant livrés dans l'intégration (`brand/`), donc Home Assistant et le marketplace les affichent sans passer par le dépôt `home-assistant/brands` (Home Assistant 2026.3 ou plus récent).

## 1.1.1

- Recherche de gare SNCF : les arrêts IDFM ne sont plus proposés. La couverture « sncf » de Navitia les renvoie aussi, mais ils n'ont ni départs grandes lignes ni code UIC, donc ni infos Gares & Connexions.
- Une gare qui ne peut pas être résolue affiche maintenant la raison, au lieu de laisser toute la source sans données.

## 1.1.0

Les six cartes de tableau de bord, servies automatiquement par l'intégration (aucune ressource à ajouter).

- `composteur-departs-card` : départs en gare, panneau sombre en thème clair comme en thème sombre, onglets quand il y a plusieurs gares, pastille « IMMINENT » qui ne déborde plus.
- `composteur-trajet-card` : trajets SNCF, retards, voie, correspondances, trains supprimés barrés.
- `composteur-trafic-card` : info trafic par ligne, encarts repliables, perturbations en cours et à venir.
- `composteur-gare-card` : infos Gares & Connexions (ascenseurs en panne en premier, horaires, guichets, services, accessibilité, propreté).
- `composteur-sources-card` : une tuile par source, appui = actualisation.
- `composteur-accueil-card` : tuiles de navigation vers les vues.
- Chaque carte a son éditeur graphique en français, avec aperçu dans la liste des cartes.

## 1.0.0

Première version de Composteur.

- Une seule intégration pour les transports en commun : clé PRIM (Île-de-France Mobilités) et jeton SNCF, chacun facultatif.
- Gares et arrêts IDFM : départs en temps réel (train, RER, métro, tram, bus), numéro de train, mission et voie.
- Lignes IDFM : info trafic (OK, Travaux, Perturbé, Interrompu, Info), perturbations en cours et à venir, ascenseurs en panne. Toutes les lignes en un seul appel à l'API.
- Trajets SNCF partout en France sur un créneau horaire : prochains trains, retards, messages de perturbation.
- Gares SNCF partout en France : prochains départs.
- Infos Gares & Connexions (sans clé) pour chaque gare SNCF : ascenseurs et escaliers en panne, horaires d'ouverture, guichets et points de vente, services en gare, accessibilité, propreté.
- Voie des trains SNCF grâce au flux ouvert SNCF temps réel (TGV, Intercités, TER), et aux départs IDFM pour les trains d'Île-de-France.
- Mémoire côté Home Assistant : en cas de refus de l'API (429), la dernière réponse reste affichée, marquée « mémorisée », y compris après un redémarrage.
- Un bouton « Actualiser » et un capteur « Dernière actualisation » (avec le nombre de refus 429) par source.
- Pause de nuit et intervalles d'actualisation réglables dans les options (défaut 5 min pour les départs IDFM, afin de rester sous le quota gratuit de PRIM avec 3 ou 4 gares).
