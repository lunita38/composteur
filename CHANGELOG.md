# Changelog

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
