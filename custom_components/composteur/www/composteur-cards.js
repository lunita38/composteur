/* Cartes de Composteur. Chargées par l'intégration : aucune ressource à ajouter. */

const MCC = "composteur";

/* --- Outils communs ------------------------------------------------------ */

/** Échappe le texte venu des API avant de l'insérer dans du HTML. */
const esc = (value) =>
  String(value ?? "").replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])
  );

/** « 2026-12-20T14:03:00 » → objet Date. Sans fuseau, l'heure locale du
 *  navigateur fait foi : c'est celle de la gare, été comme hiver. */
const toDate = (value) => {
  if (!value) return null;
  const d = new Date(value);
  return isNaN(d) ? null : d;
};

const heure = (value) => {
  const d = toDate(value);
  return d ? d.toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" }) : "--:--";
};

const minutes = (value) => {
  const d = toDate(value);
  return d ? Math.round((d - new Date()) / 60000) : null;
};

/** Compte à rebours court : « IMMINENT », « 3 min », « 1 h 20 ». */
const attente = (value) => {
  const m = minutes(value);
  if (m === null) return "";
  if (m <= 0) return "IMMINENT";
  if (m < 60) return `${m} min`;
  return `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, "0")}`;
};

/** « il y a 3 min », pour les horodatages d'actualisation. */
const depuis = (value) => {
  const m = minutes(value);
  if (m === null) return "jamais";
  const e = -m;
  if (e < 1) return "à l'instant";
  if (e < 60) return `il y a ${e} min`;
  if (e < 1440) return `il y a ${Math.floor(e / 60)} h`;
  return `il y a ${Math.floor(e / 1440)} j`;
};

const MODES = {
  train: { libelle: "Train", couleur: "#6e4fa3" },
  rer: { libelle: "RER", couleur: "#2b63b0" },
  metro: { libelle: "Métro", couleur: "#0a7d53" },
  tram: { libelle: "Tram", couleur: "#9c5a00" },
  bus: { libelle: "Bus", couleur: "#38618f" },
  autre: { libelle: "Autre", couleur: "#4a5568" },
};

/** Base commune : garde la config, ne redessine que si l'état lu a changé. */
class CompCard extends HTMLElement {
  setConfig(config) {
    this._config = { ...config };
    this._dernier = null;
    this.render();
  }

  set hass(hass) {
    this._hass = hass;
    const signature = this.signature();
    if (signature !== this._dernier) {
      this._dernier = signature;
      this.render();
    }
  }

  get hass() {
    return this._hass;
  }

  /** Entités dont un changement doit redessiner la carte. */
  entites() {
    const c = this._config || {};
    return [c.entity, ...(c.entities || [])].filter(Boolean);
  }

  signature() {
    if (!this._hass) return null;
    return this.entites()
      .map((id) => {
        const s = this._hass.states[id];
        return s ? `${id}:${s.state}:${s.last_updated}` : `${id}:absent`;
      })
      .join("|");
  }

  etat(id) {
    return (this._hass && this._hass.states[id]) || null;
  }

  /** Carte d'erreur lisible plutôt qu'une carte vide. */
  manquant(id) {
    return `<div class="vide">Capteur introuvable : ${esc(id || "aucun capteur choisi")}</div>`;
  }

  ecrire(titre, corps, classe = "") {
    this.innerHTML = `
      <ha-card class="${classe}">
        ${titre ? `<div class="entete"><h2>${esc(titre)}</h2></div>` : ""}
        <div class="corps">${corps}</div>
      </ha-card>
      <style>${this.constructor.styles}</style>`;
  }

  getCardSize() {
    return 4;
  }

  static get styles() {
    return `
      ha-card { overflow: hidden; }
      .entete { padding: 12px 14px 0; }
      .entete h2 { margin: 0; font-size: 15px; font-weight: 700; color: var(--primary-text-color); }
      .corps { padding: 10px 14px 14px; }
      .vide {
        padding: 14px; border-radius: 10px; font-size: 13px;
        color: var(--secondary-text-color);
        background: color-mix(in srgb, var(--primary-text-color) 6%, transparent);
      }
      .memorise {
        margin-top: 10px; font-size: 11px; color: var(--secondary-text-color);
      }
      @media (max-width: 420px) { .corps { padding: 10px 10px 12px; } }
    `;
  }
}

/* --- Départs en gare ----------------------------------------------------- */

class ComposteurDepartsCard extends CompCard {
  setConfig(config) {
    if (!config.entity && !(config.entities || []).length) {
      throw new Error("Choisis au moins une gare.");
    }
    this._onglet = 0;
    super.setConfig(config);
  }

  entites() {
    const c = this._config || {};
    return (c.entities && c.entities.length ? c.entities : [c.entity]).filter(Boolean);
  }

  /** Un onglet par gare : [{id, nom}]. */
  onglets() {
    return this.entites().map((id) => {
      const s = this.etat(id);
      return { id, nom: s ? s.attributes.friendly_name || id : id };
    });
  }

  departs(id) {
    const s = this.etat(id);
    if (!s) return null;
    const modes = this._config.modes || [];
    const liste = s.attributes.departs || [];
    return modes.length ? liste.filter((d) => modes.includes(d.mode || "autre")) : liste;
  }

  ligne(depart) {
    const mode = MODES[depart.mode] || MODES.autre;
    const nom = depart.ligne || mode.libelle;
    return `<span class="ligne" style="background:${mode.couleur}">${esc(nom)}</span>`;
  }

  rang(depart) {
    const retard = Number(depart.retard || 0);
    const reste = attente(depart.depart);
    const imminent = reste === "IMMINENT";
    const voie = this._config.show_voie === false ? "" : depart.voie;
    return `
      <div class="rang">
        ${this.ligne(depart)}
        <div class="dest">
          <div class="nom">${esc(depart.destination || depart.direction || "—")}</div>
          <div class="sous">
            <span>${esc(heure(depart.depart))}</span>
            ${retard > 0 ? `<span class="retard">+${retard} min</span>` : ""}
            ${depart.mission ? `<span class="mission">${esc(depart.mission)}</span>` : ""}
            ${depart.numero && !depart.mission ? `<span class="mission">n° ${esc(depart.numero)}</span>` : ""}
          </div>
        </div>
        ${voie ? `<span class="voie">voie ${esc(voie)}</span>` : ""}
        <div class="reste">
          ${imminent ? `<span class="pastille">IMMINENT</span>` : esc(reste)}
        </div>
      </div>`;
  }

  render() {
    if (!this._hass || !this._config) return;
    const onglets = this.onglets();
    const actif = Math.min(this._onglet, onglets.length - 1);
    const courant = onglets[actif];
    if (!courant) return;
    const s = this.etat(courant.id);
    const liste = (this.departs(courant.id) || []).slice(0, this._config.count || 8);

    const barre =
      onglets.length > 1
        ? `<div class="onglets">${onglets
            .map(
              (o, i) =>
                `<button type="button" data-i="${i}" class="${i === actif ? "actif" : ""}">${esc(o.nom)}</button>`
            )
            .join("")}</div>`
        : "";

    const corps = !s
      ? this.manquant(courant.id)
      : `
        ${barre}
        <div class="panneau">
          <div class="tete">
            <span>Départs en gare</span>
            <span class="maj">${esc(depuis(s.attributes.maj))}</span>
          </div>
          ${
            liste.length
              ? liste.map((d) => this.rang(d)).join("")
              : `<div class="aucun">Aucun départ annoncé</div>`
          }
        </div>
        ${s.attributes.memorise ? `<div class="memorise">Données mémorisées : l'API n'a pas répondu.</div>` : ""}`;

    this.ecrire(this._config.title || courant.nom, corps, "departs");

    this.querySelectorAll(".onglets button").forEach((b) =>
      b.addEventListener("click", () => {
        this._onglet = Number(b.dataset.i);
        this.render();
      })
    );
  }

  getCardSize() {
    return 2 + Math.min(this._config?.count || 8, 10);
  }

  static getConfigElement() {
    return document.createElement("composteur-departs-card-editor");
  }

  static getStubConfig(hass) {
    const id = Object.keys(hass.states).find(
      (e) => e.startsWith("sensor.") && hass.states[e].attributes.departs
    );
    return { entity: id || "", count: 8 };
  }

  static get styles() {
    return `
      ${CompCard.styles}
      .onglets { display: flex; gap: 6px; margin-bottom: 8px; flex-wrap: wrap; }
      .onglets button {
        flex: 1 1 auto; min-width: 0; padding: 6px 10px; border: none; cursor: pointer;
        border-radius: 8px; font: inherit; font-size: 12px; font-weight: 700;
        color: var(--secondary-text-color);
        background: color-mix(in srgb, var(--primary-text-color) 8%, transparent);
      }
      .onglets button.actif { color: #fff; background: #1e4278; }
      /* Le panneau reste sombre dans les deux modes, comme en gare. */
      .panneau { background: #0f1b2d; border-radius: 12px; padding: 8px 10px 4px; }
      .tete {
        display: flex; justify-content: space-between; align-items: baseline; gap: 8px;
        font-size: 11px; font-weight: 800; letter-spacing: 0.6px; text-transform: uppercase;
        color: #ffc62e; padding: 2px 2px 8px;
      }
      .tete .maj { font-weight: 600; letter-spacing: 0; text-transform: none; color: #8fa3bf; }
      .rang {
        display: flex; align-items: center; gap: 8px; padding: 7px 2px;
        border-top: 1px solid rgba(255, 255, 255, 0.08);
      }
      .ligne {
        flex-shrink: 0; min-width: 40px; text-align: center; padding: 3px 7px;
        border-radius: 6px; color: #fff; font-size: 12px; font-weight: 800;
      }
      .dest { flex: 1 1 auto; min-width: 0; }
      .dest .nom { color: #f6f9fd; font-size: 14px; font-weight: 700; overflow-wrap: anywhere; }
      .dest .sous { display: flex; flex-wrap: wrap; gap: 6px; font-size: 11px; color: #8fa3bf; }
      .retard { color: #ff9f43; font-weight: 700; }
      .mission { color: #7f93b0; }
      .voie {
        flex-shrink: 0; padding: 3px 7px; border-radius: 6px; font-size: 11px; font-weight: 700;
        color: #0f1b2d; background: #ffc62e; white-space: nowrap;
      }
      .reste {
        flex-shrink: 0; min-width: 56px; text-align: right; white-space: nowrap;
        color: #f6f9fd; font-size: 13px; font-weight: 700;
      }
      .pastille {
        display: inline-block; padding: 0 5px; border-radius: 5px;
        background: #00a85a; color: #fff;
        font-size: 9px; font-weight: 800; line-height: 14px; letter-spacing: 0; white-space: nowrap;
      }
      .aucun { padding: 14px 2px; color: #8fa3bf; font-size: 13px; border-top: 1px solid rgba(255,255,255,.08); }
    `;
  }
}

/* --- Trajet SNCF --------------------------------------------------------- */

class ComposteurTrajetCard extends CompCard {
  setConfig(config) {
    if (!config.entity) throw new Error("Choisis un trajet.");
    super.setConfig(config);
  }

  rang(train) {
    const retard = Number(train.retard || 0);
    const supprime = (train.statut || "").includes("supprim");
    return `
      <div class="train ${supprime ? "supprime" : ""}">
        <div class="horaires">
          <span class="depart ${retard > 0 ? "decale" : ""}">${esc(heure(train.depart))}</span>
          <span class="fleche">→</span>
          <span>${esc(heure(train.arrivee))}</span>
        </div>
        <div class="infos">
          ${retard > 0 ? `<span class="retard">+${retard} min</span>` : ""}
          ${supprime ? `<span class="supprime-pastille">supprimé</span>` : ""}
          ${train.voie ? `<span class="voie">voie ${esc(train.voie)}</span>` : ""}
          ${train.numero ? `<span class="num">n° ${esc(train.numero)}</span>` : ""}
          ${
            train.correspondances
              ? `<span class="corr">${train.correspondances} corresp.</span>`
              : `<span class="corr">direct</span>`
          }
          <span class="duree">${esc(train.duree || "?")} min</span>
        </div>
        ${
          (train.messages || []).length
            ? `<div class="messages">${train.messages.map((m) => `<div>${esc(m)}</div>`).join("")}</div>`
            : ""
        }
      </div>`;
  }

  render() {
    if (!this._hass || !this._config) return;
    const id = this._config.entity;
    const s = this.etat(id);
    if (!s) return this.ecrire(this._config.title || "Trajet", this.manquant(id), "trajet");

    const trains = (s.attributes.trains || []).slice(0, this._config.count || 5);
    const corps = `
      ${
        trains.length
          ? trains.map((t) => this.rang(t)).join("")
          : `<div class="vide">Aucun train sur ce créneau.</div>`
      }
      ${s.attributes.memorise ? `<div class="memorise">Données mémorisées : l'API n'a pas répondu.</div>` : ""}`;

    this.ecrire(this._config.title || s.attributes.friendly_name || "Trajet", corps, "trajet");
  }

  getCardSize() {
    return 2 + (this._config?.count || 5);
  }

  static getConfigElement() {
    return document.createElement("composteur-trajet-card-editor");
  }

  static getStubConfig(hass) {
    const id = Object.keys(hass.states).find(
      (e) => e.startsWith("sensor.") && hass.states[e].attributes.trains
    );
    return { entity: id || "", count: 5 };
  }

  static get styles() {
    return `
      ${CompCard.styles}
      .train {
        padding: 9px 0; border-top: 1px solid color-mix(in srgb, var(--primary-text-color) 10%, transparent);
      }
      .train:first-child { border-top: none; }
      .horaires {
        display: flex; align-items: baseline; gap: 8px;
        font-size: 17px; font-weight: 800; color: var(--primary-text-color);
      }
      .fleche { color: var(--secondary-text-color); font-size: 14px; }
      .depart.decale { color: #d9780f; }
      .infos {
        display: flex; flex-wrap: wrap; gap: 6px; margin-top: 4px;
        font-size: 11px; color: var(--secondary-text-color);
      }
      .infos > span {
        padding: 2px 6px; border-radius: 6px;
        background: color-mix(in srgb, var(--primary-text-color) 8%, transparent);
      }
      .retard { color: #fff; background: #d9780f !important; font-weight: 700; }
      .supprime-pastille { color: #fff; background: #c0392b !important; font-weight: 700; }
      .voie { color: #0f1b2d; background: #ffc62e !important; font-weight: 700; }
      .train.supprime .horaires { text-decoration: line-through; opacity: 0.6; }
      .messages {
        margin-top: 6px; font-size: 12px; line-height: 1.35;
        color: var(--primary-text-color); overflow-wrap: anywhere;
      }
    `;
  }
}

/* --- Info trafic --------------------------------------------------------- */

const COULEURS_TRAFIC = {
  OK: "#0a7d53",
  Travaux: "#9c5a00",
  "Perturbé": "#d9780f",
  Interrompu: "#c0392b",
  Info: "#2b63b0",
};

class ComposteurTraficCard extends CompCard {
  setConfig(config) {
    if (!config.entity && !(config.entities || []).length) {
      throw new Error("Choisis au moins une ligne.");
    }
    this._ouverts = new Set();
    super.setConfig(config);
  }

  entites() {
    const c = this._config || {};
    return (c.entities && c.entities.length ? c.entities : [c.entity]).filter(Boolean);
  }

  perturbation(p) {
    return `
      <div class="pert ${p.en_cours ? "encours" : "avenir"}">
        <div class="quand">${p.en_cours ? "En cours" : "À venir"} · ${esc(heure(p.debut))} → ${esc(heure(p.fin))}</div>
        ${p.titre ? `<div class="titre">${esc(p.titre)}</div>` : ""}
        ${p.message ? `<div class="texte">${esc(p.message)}</div>` : ""}
        ${(p.arrets || []).length ? `<div class="arrets">${esc(p.arrets.join(", "))}</div>` : ""}
      </div>`;
  }

  bloc(id) {
    const s = this.etat(id);
    if (!s) return this.manquant(id);
    const a = s.attributes;
    const couleur = COULEURS_TRAFIC[s.state] || "#4a5568";
    const items = a.perturbations || [];
    const ouvert = this._ouverts.has(id);
    const compte = (a.en_cours || 0) + (a.a_venir || 0);
    return `
      <div class="bloc">
        <button type="button" class="ligne-tete" data-id="${esc(id)}">
          <span class="badge" style="background:${couleur}">${esc(a.code || a.ligne || "—")}</span>
          <span class="nom">${esc(a.ligne || s.attributes.friendly_name || id)}</span>
          <span class="etat" style="color:${couleur}">${esc(s.state)}</span>
          ${compte ? `<span class="fleche ${ouvert ? "ouvert" : ""}">▾</span>` : ""}
        </button>
        <div class="resume">
          ${a.en_cours ? `<span>${a.en_cours} en cours</span>` : ""}
          ${a.a_venir ? `<span>${a.a_venir} à venir</span>` : ""}
          ${a.ascenseurs_en_panne ? `<span>${a.ascenseurs_en_panne} ascenseur(s)</span>` : ""}
          ${!compte && !a.ascenseurs_en_panne ? `<span>Trafic normal</span>` : ""}
        </div>
        ${ouvert && items.length ? `<div class="perts">${items.map((p) => this.perturbation(p)).join("")}</div>` : ""}
      </div>`;
  }

  render() {
    if (!this._hass || !this._config) return;
    const corps = this.entites().map((id) => this.bloc(id)).join("");
    this.ecrire(this._config.title || "Info trafic", corps, "trafic");
    this.querySelectorAll(".ligne-tete").forEach((b) =>
      b.addEventListener("click", () => {
        const id = b.dataset.id;
        this._ouverts.has(id) ? this._ouverts.delete(id) : this._ouverts.add(id);
        this.render();
      })
    );
  }

  getCardSize() {
    return 1 + this.entites().length;
  }

  static getConfigElement() {
    return document.createElement("composteur-trafic-card-editor");
  }

  static getStubConfig(hass) {
    const ids = Object.keys(hass.states).filter(
      (e) => e.startsWith("sensor.") && hass.states[e].attributes.perturbations
    );
    return { entities: ids.slice(0, 4) };
  }

  static get styles() {
    return `
      ${CompCard.styles}
      .bloc {
        padding: 8px 0; border-top: 1px solid color-mix(in srgb, var(--primary-text-color) 10%, transparent);
      }
      .bloc:first-child { border-top: none; }
      .ligne-tete {
        display: flex; align-items: center; gap: 8px; width: 100%; padding: 0;
        border: none; background: none; cursor: pointer; font: inherit; text-align: left;
      }
      .badge {
        flex-shrink: 0; min-width: 38px; text-align: center; padding: 3px 7px;
        border-radius: 6px; color: #fff; font-size: 12px; font-weight: 800;
      }
      .nom {
        flex: 1 1 auto; min-width: 0; font-size: 14px; font-weight: 700;
        color: var(--primary-text-color); overflow-wrap: anywhere;
      }
      .etat { flex-shrink: 0; font-size: 12px; font-weight: 800; }
      .fleche { flex-shrink: 0; color: var(--secondary-text-color); transition: transform .15s; }
      .fleche.ouvert { transform: rotate(180deg); }
      .resume {
        display: flex; flex-wrap: wrap; gap: 6px; margin: 4px 0 0 46px;
        font-size: 11px; color: var(--secondary-text-color);
      }
      .perts { margin: 8px 0 2px 46px; display: flex; flex-direction: column; gap: 8px; }
      .pert {
        padding: 8px 10px; border-radius: 10px; border-left: 3px solid #2b63b0;
        background: color-mix(in srgb, var(--primary-text-color) 6%, transparent);
      }
      .pert.encours { border-left-color: #d9780f; }
      .quand { font-size: 10px; font-weight: 800; letter-spacing: .4px; text-transform: uppercase; color: var(--secondary-text-color); }
      .pert .titre { margin-top: 2px; font-size: 13px; font-weight: 700; color: var(--primary-text-color); }
      .pert .texte { margin-top: 2px; font-size: 12px; line-height: 1.35; color: var(--primary-text-color); white-space: pre-line; overflow-wrap: anywhere; }
      .arrets { margin-top: 4px; font-size: 11px; color: var(--secondary-text-color); overflow-wrap: anywhere; }
      @media (max-width: 420px) { .resume, .perts { margin-left: 0; } }
    `;
  }
}

/* --- Infos gare (Gares & Connexions) ------------------------------------- */

const JOURS = ["Lundi", "Mardi", "Mercredi", "Jeudi", "Vendredi", "Samedi", "Dimanche"];

class ComposteurGareCard extends CompCard {
  setConfig(config) {
    if (!config.entity && !(config.entities || []).length) {
      throw new Error("Choisis au moins une gare.");
    }
    this._ouverts = new Set();
    super.setConfig(config);
  }

  entites() {
    const c = this._config || {};
    return (c.entities && c.entities.length ? c.entities : [c.entity]).filter(Boolean);
  }

  pliable(id, cle, titre, contenu) {
    if (!contenu) return "";
    const clef = `${id}|${cle}`;
    const ouvert = this._ouverts.has(clef);
    return `
      <div class="section">
        <button type="button" class="section-tete" data-clef="${esc(clef)}">
          <span>${esc(titre)}</span>
          <span class="fleche ${ouvert ? "ouvert" : ""}">▾</span>
        </button>
        ${ouvert ? `<div class="section-corps">${contenu}</div>` : ""}
      </div>`;
  }

  horaires(h) {
    const jours = JOURS.filter((j) => h[j]);
    if (!jours.length) return "";
    return `<table class="horaires">${jours
      .map(
        (j) =>
          `<tr><th>${esc(j)}</th><td>${esc(h[j].normal || "—")}</td><td>${
            h[j].ferie && h[j].ferie !== h[j].normal ? `férié ${esc(h[j].ferie)}` : ""
          }</td></tr>`
      )
      .join("")}</table>`;
  }

  guichets(liste) {
    if (!liste.length) return "";
    return liste
      .map((g) => {
        const paiements = [g.cb && "CB", g.especes && "espèces", g.cheque && "chèque"].filter(Boolean);
        return `<div class="item"><span class="item-nom">${esc(g.type)}</span>${
          paiements.length ? `<span class="item-sous">${esc(paiements.join(" · "))}</span>` : ""
        }</div>`;
      })
      .join("");
  }

  puces(liste) {
    if (!liste.length) return "";
    return `<div class="puces">${liste.map((x) => `<span>${esc(x)}</span>`).join("")}</div>`;
  }

  bloc(id) {
    const s = this.etat(id);
    if (!s) return this.manquant(id);
    const a = s.attributes;
    const panne = (a.ascenseurs || []).filter((e) => e.etat && !["OK", "INCONNU"].includes(e.etat));
    const total = (a.ascenseurs || []).length;
    const proprete = a.proprete || {};

    return `
      <div class="gare">
        <div class="gare-tete">
          <span class="gare-nom">${esc(a.friendly_name || s.attributes.friendly_name || id)}</span>
          <span class="pastille ${panne.length ? "ko" : "ok"}">
            ${panne.length ? `${panne.length} en panne` : "tout fonctionne"}
          </span>
        </div>

        ${
          panne.length
            ? `<div class="pannes">${panne
                .map(
                  (e) => `
                  <div class="panne">
                    <div class="panne-nom">${esc(e.libelle)}</div>
                    ${e.localisation ? `<div class="panne-loc">${esc(e.localisation)}</div>` : ""}
                  </div>`
                )
                .join("")}</div>`
            : ""
        }

        ${this.pliable(
          id,
          "asc",
          `Ascenseurs et escaliers (${total})`,
          total ? (a.ascenseurs || []).map((e) =>
            `<div class="item"><span class="item-nom">${esc(e.libelle)}</span><span class="item-sous">${esc(
              e.localisation || ""
            )}</span><span class="etat-${e.etat === "OK" ? "ok" : e.etat === "INCONNU" ? "inc" : "ko"}">${esc(
              e.etat
            )}</span></div>`
          ).join("") : ""
        )}
        ${this.pliable(id, "hor", "Horaires d'ouverture", this.horaires(a.horaires || {}))}
        ${this.pliable(id, "gui", "Guichets et automates", this.guichets(a.guichets || []))}
        ${this.pliable(id, "ser", "Services en gare", this.puces(a.services || []))}
        ${this.pliable(id, "acc", "Accessibilité", this.puces(a.accessibilite || []))}
        ${
          proprete.taux
            ? `<div class="proprete">Propreté : ${Number(proprete.taux).toFixed(1)} % de conformité${
                proprete.mois ? ` (${esc(proprete.mois)})` : ""
              }</div>`
            : ""
        }
        ${s.attributes.memorise ? `<div class="memorise">Données mémorisées : l'API n'a pas répondu.</div>` : ""}
      </div>`;
  }

  render() {
    if (!this._hass || !this._config) return;
    const corps = this.entites().map((id) => this.bloc(id)).join("");
    this.ecrire(this._config.title || "Infos gare", corps, "gare");
    this.querySelectorAll(".section-tete").forEach((b) =>
      b.addEventListener("click", () => {
        const clef = b.dataset.clef;
        this._ouverts.has(clef) ? this._ouverts.delete(clef) : this._ouverts.add(clef);
        this.render();
      })
    );
  }

  static getConfigElement() {
    return document.createElement("composteur-gare-card-editor");
  }

  static getStubConfig(hass) {
    const ids = Object.keys(hass.states).filter(
      (e) => e.startsWith("sensor.") && hass.states[e].attributes.ascenseurs
    );
    return { entities: ids.slice(0, 3) };
  }

  static get styles() {
    return `
      ${CompCard.styles}
      .gare { padding: 8px 0; border-top: 1px solid color-mix(in srgb, var(--primary-text-color) 10%, transparent); }
      .gare:first-child { border-top: none; }
      .gare-tete { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
      .gare-nom { flex: 1 1 auto; min-width: 0; font-size: 14px; font-weight: 700; color: var(--primary-text-color); }
      .pastille {
        padding: 2px 8px; border-radius: 999px; font-size: 11px; font-weight: 800;
        white-space: nowrap; color: #fff;
      }
      .pastille.ok { background: #0a7d53; }
      .pastille.ko { background: #c0392b; }
      .pannes { margin-top: 8px; display: flex; flex-direction: column; gap: 6px; }
      .panne {
        padding: 8px 10px; border-radius: 10px; border-left: 3px solid #c0392b;
        background: color-mix(in srgb, #c0392b 12%, transparent);
      }
      .panne-nom { font-size: 13px; font-weight: 700; color: var(--primary-text-color); overflow-wrap: anywhere; }
      .panne-loc { font-size: 11px; color: var(--secondary-text-color); overflow-wrap: anywhere; }
      .section { margin-top: 6px; }
      .section-tete {
        display: flex; justify-content: space-between; align-items: center; gap: 8px;
        width: 100%; padding: 6px 0; border: none; background: none; cursor: pointer;
        font: inherit; font-size: 12px; font-weight: 700; color: var(--secondary-text-color); text-align: left;
      }
      .section-corps { padding-bottom: 4px; }
      .item {
        display: flex; flex-wrap: wrap; align-items: baseline; gap: 6px; padding: 4px 0;
        border-top: 1px solid color-mix(in srgb, var(--primary-text-color) 7%, transparent);
      }
      .item-nom { flex: 1 1 60%; font-size: 12px; color: var(--primary-text-color); overflow-wrap: anywhere; }
      .item-sous { font-size: 11px; color: var(--secondary-text-color); overflow-wrap: anywhere; }
      .etat-ok { font-size: 11px; font-weight: 800; color: #0a7d53; }
      .etat-ko { font-size: 11px; font-weight: 800; color: #c0392b; }
      .etat-inc { font-size: 11px; font-weight: 800; color: var(--secondary-text-color); }
      table.horaires { width: 100%; border-collapse: collapse; font-size: 12px; }
      table.horaires th { text-align: left; font-weight: 600; color: var(--secondary-text-color); padding: 3px 0; }
      table.horaires td { text-align: right; color: var(--primary-text-color); padding: 3px 0; }
      .puces { display: flex; flex-wrap: wrap; gap: 6px; }
      .puces span {
        padding: 3px 8px; border-radius: 999px; font-size: 11px; color: var(--primary-text-color);
        background: color-mix(in srgb, var(--primary-text-color) 8%, transparent); overflow-wrap: anywhere;
      }
      .proprete { margin-top: 8px; font-size: 11px; color: var(--secondary-text-color); }
    `;
  }
}

/* --- Sources (diagnostic et actualisation) ------------------------------- */

class ComposteurSourcesCard extends CompCard {
  setConfig(config) {
    this._ouverts = new Set();
    super.setConfig(config);
  }

  /** Capteurs « Dernière actualisation » de Composteur, choisis ou trouvés seuls. */
  entites() {
    const c = this._config || {};
    if (c.entities && c.entities.length) return c.entities;
    if (!this._hass) return [];
    return Object.keys(this._hass.states).filter(
      (e) => e.startsWith("sensor.") && this._hass.states[e].attributes.refus_429 !== undefined
    );
  }

  /** Bouton « Actualiser » de la même source, pour l'appui sur la tuile. */
  bouton(source) {
    return boutonDe(this._hass, source);
  }

  tuile(id) {
    const s = this.etat(id);
    if (!s) return this.manquant(id);
    const a = s.attributes;
    const erreur = a.erreur;
    return `
      <button type="button" class="tuile ${erreur ? "erreur" : ""}" data-id="${esc(id)}" data-source="${esc(a.source || "")}">
        <span class="t-nom">${esc((a.friendly_name || id).replace(/^Composteur\s+/i, ""))}</span>
        <span class="t-maj">${esc(depuis(s.state))}</span>
        <span class="t-bas">
          ${a.abonnements !== undefined ? `<span>${a.abonnements} suivi(s)</span>` : ""}
          ${a.refus_429 ? `<span class="t-429">${a.refus_429} refus 429</span>` : ""}
        </span>
        ${erreur ? `<span class="t-err">${esc(erreur)}</span>` : ""}
      </button>`;
  }

  render() {
    if (!this._hass || !this._config) return;
    const ids = this.entites();
    const corps = ids.length
      ? `<div class="tuiles">${ids.map((id) => this.tuile(id)).join("")}</div>`
      : `<div class="vide">Aucune source : l'intégration n'est pas encore configurée.</div>`;
    this.ecrire(this._config.title || "Sources", corps, "sources");

    this.querySelectorAll(".tuile").forEach((b) =>
      b.addEventListener("click", () => {
        const source = b.dataset.source;
        const bouton = this.bouton(source);
        if (bouton) this._hass.callService("button", "press", { entity_id: bouton });
      })
    );
  }

  getCardSize() {
    return 1 + Math.ceil(this.entites().length / 2);
  }

  static getConfigElement() {
    return document.createElement("composteur-sources-card-editor");
  }

  static getStubConfig() {
    return {};
  }

  static get styles() {
    return `
      ${CompCard.styles}
      .tuiles { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 8px; }
      .tuile {
        display: flex; flex-direction: column; gap: 2px; padding: 10px; cursor: pointer;
        border: none; border-radius: 12px; font: inherit; text-align: left;
        background: linear-gradient(135deg,
          color-mix(in srgb, var(--primary-text-color) 10%, transparent),
          color-mix(in srgb, var(--primary-text-color) 5%, transparent));
      }
      .tuile.erreur { background: color-mix(in srgb, #c0392b 15%, transparent); }
      .t-nom { font-size: 12px; font-weight: 700; color: var(--primary-text-color); overflow-wrap: anywhere; }
      .t-maj { font-size: 15px; font-weight: 800; color: var(--primary-text-color); }
      .t-bas { display: flex; flex-wrap: wrap; gap: 6px; font-size: 11px; color: var(--secondary-text-color); }
      .t-429 { color: #d9780f; font-weight: 700; }
      .t-err { font-size: 11px; color: #c0392b; overflow-wrap: anywhere; }
    `;
  }
}

/* --- Accueil (tuiles de navigation) -------------------------------------- */

class ComposteurAccueilCard extends CompCard {
  setConfig(config) {
    super.setConfig({ tiles: [], ...config });
  }

  entites() {
    return (this._config?.tiles || []).map((t) => t.entity).filter(Boolean);
  }

  /** Sous-titre d'une tuile : état de l'entité liée, s'il y en a une. */
  sous(tuile) {
    if (!tuile.entity) return tuile.subtitle || "";
    const s = this.etat(tuile.entity);
    if (!s) return "capteur absent";
    if (s.attributes.departs || s.attributes.trains) {
      const liste = s.attributes.departs || s.attributes.trains;
      return liste.length ? `prochain ${heure(liste[0].depart)}` : "aucun départ";
    }
    if (s.attributes.ascenseurs) {
      const panne = s.attributes.ascenseurs.filter((e) => !["OK", "INCONNU"].includes(e.etat)).length;
      return panne ? `${panne} ascenseur(s) en panne` : "ascenseurs OK";
    }
    return s.state;
  }

  tuile(t) {
    const alerte =
      t.entity && ["Perturbé", "Interrompu"].includes((this.etat(t.entity) || {}).state || "");
    return `
      <button type="button" class="nav ${alerte ? "alerte" : ""}" data-path="${esc(t.path || "")}">
        <ha-icon icon="${esc(t.icon || "mdi:train")}"></ha-icon>
        <span class="n-nom">${esc(t.name || "Sans titre")}</span>
        <span class="n-sous">${esc(this.sous(t))}</span>
      </button>`;
  }

  render() {
    if (!this._hass || !this._config) return;
    const tuiles = this._config.tiles || [];
    const corps = tuiles.length
      ? `<div class="nav-grille">${tuiles.map((t) => this.tuile(t)).join("")}</div>`
      : `<div class="vide">Ajoute des tuiles dans l'éditeur de la carte.</div>`;
    this.ecrire(this._config.title || "Transports", corps, "accueil");

    this.querySelectorAll(".nav").forEach((b) =>
      b.addEventListener("click", () => {
        const path = b.dataset.path;
        if (!path) return;
        history.pushState(null, "", path);
        window.dispatchEvent(new CustomEvent("location-changed", { bubbles: true, composed: true }));
      })
    );
  }

  getCardSize() {
    return 1 + Math.ceil((this._config?.tiles || []).length / 2);
  }

  static getConfigElement() {
    return document.createElement("composteur-accueil-card-editor");
  }

  static getStubConfig() {
    return { tiles: [{ name: "Départs", icon: "mdi:train", path: "" }] };
  }

  static get styles() {
    return `
      ${CompCard.styles}
      .nav-grille { display: grid; grid-template-columns: repeat(auto-fit, minmax(140px, 1fr)); gap: 8px; }
      .nav {
        display: flex; flex-direction: column; gap: 2px; padding: 12px 10px; cursor: pointer;
        border: none; border-radius: 14px; font: inherit; text-align: left;
        background: linear-gradient(135deg, #1e4278, #0d1f3c); color: #f6f9fd;
      }
      .nav.alerte { background: linear-gradient(135deg, #a33b2a, #5c1f16); }
      .nav ha-icon { --mdc-icon-size: 22px; color: #ffc62e; }
      .n-nom { font-size: 13px; font-weight: 700; overflow-wrap: anywhere; }
      .n-sous { font-size: 11px; color: #a9bcd6; overflow-wrap: anywhere; }
    `;
  }
}

/* --- Éditeurs graphiques ------------------------------------------------- */

const capteur = (attribut, multiple = false) => ({
  entity: { multiple, filter: [{ integration: MCC, domain: "sensor" }] },
});

const LIBELLES = {
  title: "Titre (facultatif)",
  gares: "Gares affichées (noms ou fragments ; vide : toutes)",
  vue: "Affichage",
  entity: "Capteur",
  entities: "Capteurs",
  count: "Nombre de lignes",
  modes: "Modes affichés",
  show_voie: "Afficher la voie",
  tiles: "Tuiles",
  name: "Nom",
  icon: "Icône",
  path: "Lien (chemin du tableau)",
  subtitle: "Sous-titre",
};

/** Éditeur ha-form commun : le schéma suffit à décrire le formulaire. */
class CompEditor extends HTMLElement {
  setConfig(config) {
    this._config = config;
    this.rendre();
  }

  set hass(hass) {
    this._hass = hass;
    if (this._form) this._form.hass = hass;
  }

  rendre() {
    if (!this._form) {
      this._form = document.createElement("ha-form");
      this._form.computeLabel = (s) => LIBELLES[s.name] || s.name;
      this._form.addEventListener("value-changed", (ev) => {
        this.dispatchEvent(
          new CustomEvent("config-changed", {
            detail: { config: ev.detail.value },
            bubbles: true,
            composed: true,
          })
        );
      });
      this.appendChild(this._form);
    }
    this._form.hass = this._hass;
    this._form.schema = this.constructor.schema;
    this._form.data = this._config;
  }
}

class DepartsEditor extends CompEditor {
  static get schema() {
    return [
      { name: "title", selector: { text: {} } },
      { name: "entities", selector: capteur("departs", true) },
      { name: "count", selector: { number: { min: 1, max: 20, mode: "box" } } },
      {
        name: "modes",
        selector: {
          select: {
            multiple: true,
            mode: "list",
            options: Object.entries(MODES).map(([value, m]) => ({ value, label: m.libelle })),
          },
        },
      },
      { name: "show_voie", selector: { boolean: {} } },
    ];
  }
}

class TrajetEditor extends CompEditor {
  static get schema() {
    return [
      { name: "title", selector: { text: {} } },
      { name: "entity", selector: capteur("trains") },
      { name: "count", selector: { number: { min: 1, max: 15, mode: "box" } } },
    ];
  }
}

class TraficEditor extends CompEditor {
  static get schema() {
    return [
      { name: "title", selector: { text: {} } },
      { name: "entities", selector: capteur("perturbations", true) },
    ];
  }
}

class GareEditor extends CompEditor {
  static get schema() {
    return [
      { name: "title", selector: { text: {} } },
      { name: "entities", selector: capteur("ascenseurs", true) },
    ];
  }
}

class SourcesEditor extends CompEditor {
  static get schema() {
    return [
      { name: "title", selector: { text: {} } },
      { name: "entities", selector: capteur("refus_429", true) },
    ];
  }
}

class AccueilEditor extends CompEditor {
  static get schema() {
    return [
      { name: "title", selector: { text: {} } },
      {
        name: "tiles",
        type: "expandable",
        schema: [],
      },
    ];
  }

  /** Les tuiles se gèrent à la main : une ligne par tuile, plus un bouton d'ajout. */
  rendre() {
    const tuiles = this._config?.tiles || [];
    this.innerHTML = `
      <div class="ed">
        <ha-textfield label="Titre (facultatif)" .value="${esc(this._config?.title || "")}" id="titre"></ha-textfield>
        <div class="liste">
          ${tuiles
            .map(
              (t, i) => `
              <div class="tuile-ed" data-i="${i}">
                <ha-textfield label="Nom" value="${esc(t.name || "")}" data-champ="name"></ha-textfield>
                <ha-textfield label="Icône" value="${esc(t.icon || "")}" data-champ="icon"></ha-textfield>
                <ha-textfield label="Lien" value="${esc(t.path || "")}" data-champ="path"></ha-textfield>
                <ha-textfield label="Capteur (facultatif)" value="${esc(t.entity || "")}" data-champ="entity"></ha-textfield>
                <button type="button" class="suppr" data-i="${i}">Supprimer</button>
              </div>`
            )
            .join("")}
        </div>
        <button type="button" id="ajout">Ajouter une tuile</button>
      </div>
      <style>
        .ed { display: flex; flex-direction: column; gap: 10px; padding: 4px 0; }
        .tuile-ed {
          display: flex; flex-direction: column; gap: 6px; padding: 10px;
          border-radius: 10px; background: color-mix(in srgb, var(--primary-text-color) 6%, transparent);
        }
        .ed button {
          padding: 8px 12px; border: none; border-radius: 8px; cursor: pointer; font: inherit;
          font-size: 13px; font-weight: 700; color: #fff; background: #1e4278;
        }
        .ed .suppr { background: #c0392b; align-self: flex-start; }
      </style>`;

    const emettre = (config) =>
      this.dispatchEvent(
        new CustomEvent("config-changed", { detail: { config }, bubbles: true, composed: true })
      );

    this.querySelector("#titre").addEventListener("change", (ev) =>
      emettre({ ...this._config, title: ev.target.value })
    );

    this.querySelectorAll(".tuile-ed ha-textfield").forEach((champ) =>
      champ.addEventListener("change", (ev) => {
        const i = Number(champ.closest(".tuile-ed").dataset.i);
        const liste = [...tuiles];
        liste[i] = { ...liste[i], [champ.dataset.champ]: ev.target.value };
        emettre({ ...this._config, tiles: liste });
      })
    );

    this.querySelectorAll(".suppr").forEach((b) =>
      b.addEventListener("click", () => {
        const liste = tuiles.filter((_, i) => i !== Number(b.dataset.i));
        emettre({ ...this._config, tiles: liste });
      })
    );

    this.querySelector("#ajout").addEventListener("click", () =>
      emettre({ ...this._config, tiles: [...tuiles, { name: "Nouvelle tuile", icon: "mdi:train" }] })
    );
  }
}



/* --- Cartes « habillées » : les vues de tableau de bord reprises à l'identique ------------------ */

/** Bouton « Actualiser » de chaque source (l'identifiant du bouton ne reprend pas toujours le nom de la source). */
const BOUTONS = {
  idfm_departs: /idfm_departs/,
  idfm_trafic: /info_trafic/,
  idfm_ascenseurs: /ascenseurs/,
  sncf: /actualiser_sncf_composteur$/,
  sncf_voies: /sncf_voies/,
  gares_infos: /gares_connexions/,
};
const boutonDe = (hass, source) => {
  const re = BOUTONS[source];
  if (!re || !hass) return null;
  return Object.keys(hass.states).find((e) => e.startsWith("button.") && e.includes("composteur") && re.test(e)) || null;
};

/** Heure courte, ou date + heure si ce n'est pas aujourd'hui. */
const heureOuDate = (ts) => {
  if (!ts) return "--:--";
  const d = new Date(ts);
  const meme = d.toLocaleDateString("fr-FR", { timeZone: "Europe/Paris" }) === new Date().toLocaleDateString("fr-FR", { timeZone: "Europe/Paris" });
  return meme
    ? d.toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/Paris" })
    : d.toLocaleString("fr-FR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", timeZone: "Europe/Paris" }).replace(",", "");
};

/** Capteurs d'une source de Composteur qui portent une liste (départs, perturbations, pannes…). */
const capteursDe = (hass, source, liste) =>
  Object.values(hass.states).filter(
    (s) => s.entity_id.startsWith("sensor.") && s.attributes.source === source && Array.isArray(s.attributes[liste])
  );

/** Base : bandeau coloré avec titre, bouton d'actualisation, puis le contenu de la vue d'origine. */
class HabilleeCard extends HTMLElement {
  setConfig(config) {
    this._config = { ...config };
    this._dernier = null;
    this._rendre();
  }

  set hass(hass) {
    this._hass = hass;
    const signature = this.surveille()
      .map((s) => `${s.entity_id}:${s.last_updated}`)
      .join("|");
    if (signature !== this._dernier) {
      this._dernier = signature;
      this._rendre();
    }
    if (!this._minuteur) {
      // Compte à rebours, « imminent », « arrive dans » : le temps passe même quand les capteurs ne changent pas.
      this._minuteur = setInterval(() => this._rendre(), 30000);
    }
  }

  get hass() {
    return this._hass;
  }

  disconnectedCallback() {
    clearInterval(this._minuteur);
    this._minuteur = null;
  }

  /** À définir : capteurs dont un changement redessine la carte. */
  surveille() {
    return [];
  }

  /** À définir : couleur du bandeau, titre par défaut, source du bouton rond, bandeau de tuiles, contenu. */
  couleur() {
    return "#00A88F";
  }
  titreDefaut() {
    return "";
  }
  sourceBouton() {
    return null;
  }
  tuiles() {
    return "";
  }
  contenu() {
    return "";
  }

  _tuile(source, couleur, fond, emoji, titre, soustitre, ligne = false) {
    const f = "font-family:Arial,Helvetica,sans-serif;";
    const cap = Object.values(this._hass.states).filter(
      (s) => s.entity_id.startsWith("sensor.") && s.attributes.source === source && s.attributes.erreur !== undefined
    );
    const etat = Object.values(this._hass.states).find(
      (s) => s.entity_id.startsWith("sensor.") && s.attributes.source === source && s.attributes.refus_429 !== undefined
    );
    const refus = cap.filter((s) => /429/.test(String(s.attributes.erreur || ""))).length;
    const panne = cap.filter((s) => s.attributes.erreur && !/429/.test(String(s.attributes.erreur))).length;
    const quand = !etat ? "pas encore de données" : `↻ ${heureOuDate(etat.state)}${refus ? " · ⛔ 429" : ""}${panne ? " · ⚠️" + panne : ""}`;
    if (ligne) {
      return `<div data-source="${esc(source)}" role="button" style="cursor:pointer;${f}box-sizing:border-box;display:flex;align-items:center;justify-content:space-between;gap:10px;padding:8px 10px;border-left:5px solid ${couleur};border-radius:10px;background:${fond};color:var(--primary-text-color)">`
        + `<div style="display:flex;align-items:center;gap:8px;min-width:0"><span style="font-size:20px;line-height:1">${emoji}</span><div style="min-width:0"><div style="font-weight:700;font-size:13px;line-height:1.2">${esc(titre)}</div><div style="font-size:10px;color:var(--secondary-text-color);line-height:1.2">${esc(soustitre)}</div></div></div>`
        + `<div style="font-size:12px;font-weight:700;white-space:nowrap">${esc(quand)}</div></div>`;
    }
    return `<div data-source="${esc(source)}" role="button" style="cursor:pointer;${f}height:100%;min-height:84px;box-sizing:border-box;display:flex;flex-direction:column;justify-content:space-between;gap:3px;padding:8px 9px;border-left:5px solid ${couleur};border-radius:10px;background:${fond};color:var(--primary-text-color)">`
      + `<div style="display:flex;align-items:center;gap:6px"><span style="font-size:18px;line-height:1">${emoji}</span><span style="font-weight:700;font-size:12px;line-height:1.15">${esc(titre)}</span></div>`
      + `<div style="font-size:10px;color:var(--secondary-text-color);line-height:1.2">${esc(soustitre)}</div>`
      + `<div style="font-size:11px;font-weight:700">${esc(quand)}</div></div>`;
  }

  _rendre() {
    if (!this._hass || !this._config) return;
    let contenu = "";
    try {
      contenu = this.contenu();
    } catch (e) {
      contenu = `<div style="padding:16px;color:var(--error-color)">Carte indisponible : ${esc(e.message)}</div>`;
    }
    const rond = this.sourceBouton();
    const titre = esc(this._config.title || this.titreDefaut());
    this.innerHTML = `
      <ha-card style="display:block;border-radius:14px;overflow:hidden;cursor:default;background:linear-gradient(to bottom, ${this.couleur()} 52px, var(--card-background-color, #ffffff) 52px)">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;height:52px;padding-right:${rond ? 8 : 0}px;box-sizing:border-box">
          <div style="font-family:'Avenir Next',Avenir,Arial,Helvetica,sans-serif;color:#fff;font-weight:700;font-size:20px;letter-spacing:.3px;padding:0 16px;display:flex;align-items:center;min-width:0">${titre}</div>
          ${rond ? `<div data-source="${esc(rond)}" role="button" title="Actualiser" style="cursor:pointer;flex-shrink:0;width:36px;height:36px;border-radius:50%;background:rgba(255,255,255,.22);display:flex;align-items:center;justify-content:center"><ha-icon icon="mdi:refresh" style="color:#fff;--mdc-icon-size:22px"></ha-icon></div>` : ""}
        </div>
        ${this.tuiles()}
        <div style="width:100%;min-width:0;overflow:hidden;text-align:left;white-space:normal;overflow-wrap:anywhere;background:var(--card-background-color, #ffffff)">${contenu}</div>
      </ha-card>`;
    this.querySelectorAll("[data-source]").forEach((t) =>
      t.addEventListener("click", () => {
        const bouton = boutonDe(this._hass, t.dataset.source);
        if (bouton) this._hass.callService("button", "press", { entity_id: bouton });
      })
    );
  }

  getCardSize() {
    return 8;
  }
}

const bandeau2 = (a, b) =>
  `<div style="display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);background:var(--card-background-color, #ffffff)">`
  + `<div style="min-width:0;padding:12px 6px 0 16px">${a}</div><div style="min-width:0;padding:12px 16px 0 6px">${b}</div></div>`;
const bandeau1 = (a) => `<div style="background:var(--card-background-color, #ffffff);padding:12px 16px 0 16px">${a}</div>`;

/** Éditeur simple : titre, et éventuellement une liste de fragments de noms. */
/* --- Tableau des départs (ex « Tableau SNCF ») : IDFM et grandes lignes par gare, avec la voie --- */

function tableauHtml(hass, cfg) {
  // ── Charte graphique : adaptation au mode clair / sombre de Home Assistant ──
  const DARK_MODE = !!(hass.themes && hass.themes.darkMode);
  const THEME_MAP = [
    ['background:#fff;color:#003d8f', '§PILL§'],
    ['background:#fff;border:1px solid #cfd8dc', 'background:transparent;border:1px solid rgba(255,255,255,.22)'],
    ['font-weight:700;color:#CE0033">VOIE', '§VOIE§'],
    ["'#ffffff':'#CE0033'", "'#ffffff':'#ff6b86'"],
    ['color:#CE0033', 'color:#ff6b86'],
    ['#1d1d1b', '#e8e8e8'],
    ['#6b6b6b', '#a8b0b7'],
    ['#8a8a8a', '#8f989f'],
    ['#37474f', '#d5dde2'],
    ['#eceff1', 'rgba(255,255,255,.12)'],
    ['#f1f1f1', 'rgba(255,255,255,.12)'],
    ['#e8eaf6', 'rgba(138,180,248,.18)'],
    ['color:#003d8f', 'color:#8ab4f8'],
    ['#f6f6f6', 'rgba(255,255,255,.06)'],
    ['#fafafa', 'rgba(255,255,255,.06)'],
    ['#e3f2fd', 'rgba(100,181,246,.18)'],
    ['#e0e0e0', 'rgba(255,255,255,.16)'],
    ['#cfd8dc', 'rgba(255,255,255,.22)'],
    ['#fff3e0', 'rgba(239,102,47,.16)'],
    ['#8d4b00', '#ffb68a'],
    ['#fdecea', 'rgba(198,40,40,.22)'],
    ['#8e1b1b', '#ff9e9e'],
    ['#fff8e1', 'rgba(224,168,0,.18)'],
    ['#6b4e00', '#ffd466'],
    ['#8d6e00', '#ffd466'],
    ['#e6f6f3', 'rgba(0,168,143,.16)'],
    ['#00614f', '#6fe3cf'],
    ['§PILL§', 'background:#fff;color:#003d8f'],
    ['§VOIE§', 'font-weight:700;color:#CE0033">VOIE']
  ];
  const themed = str => DARK_MODE ? THEME_MAP.reduce((h, p) => h.split(p[0]).join(p[1]), str) : str;

  // Grandes lignes : seuls les départs des N prochaines minutes sont affichés, le reste est replié
  const GL_WINDOW_MIN = 90;
  const TER_WINDOW_MIN = 120;
  const CD_WINDOW_MIN = 90;     // compte à rebours affiché à droite pour les départs dans les N prochaines minutes
  const IMMINENT_MIN = 5;       // pastille « IMMINENT » sous le compte à rebours à partir de N minutes   // TER : départs affichés sur les N prochaines minutes, le reste est replié

  const RED = '#CE0033';
  const DARK = '#101820';
  const YEL = '#FFD200';
  const MUTED = '#a9b4c2';
  const LIGHT = '#f1f1f1';

  const pad = n => String(n).padStart(2, '0');
  const esc = v => String(v == null ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;');
  const val = x => {
    if (Array.isArray(x)) return x.length ? val(x[0]) : '';
    if (x && typeof x === 'object') return x.value || '';
    return x || '';
  };
  const cleanPlat = v => /^(unknown|n\/a|-)?$/i.test(String(v).trim()) ? '' : String(v).trim();
  const now = new Date();
  const fmtT = d => d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Paris' });
  const fmtD = d => d.toLocaleDateString('fr-FR', { timeZone: 'Europe/Paris' });
  const todayStr = fmtD(now);
  const tomorrowStr = fmtD(new Date(now.getTime() + 864e5));
  const winTxt = GL_WINDOW_MIN >= 60 ? `${Math.floor(GL_WINDOW_MIN / 60)} h${GL_WINDOW_MIN % 60 ? ' ' + pad(GL_WINDOW_MIN % 60) : ''}` : `${GL_WINDOW_MIN} min`;
  const winTxtT = TER_WINDOW_MIN >= 60 ? `${Math.floor(TER_WINDOW_MIN / 60)} h${TER_WINDOW_MIN % 60 ? ' ' + pad(TER_WINDOW_MIN % 60) : ''}` : `${TER_WINDOW_MIN} min`;


  const METRO = { C01371: '1', C01372: '2', C01373: '3', C01374: '4', C01375: '5', C01376: '6', C01377: '7', C01378: '8', C01379: '9', C01380: '10', C01381: '11', C01382: '12', C01383: '13', C01384: '14', C01386: '3bis', C01387: '7bis' };
  const RER = { C01742: 'A', C01743: 'B', C01727: 'C', C01728: 'D', C01729: 'E' };
  const TRN = { C01730: 'P', C01731: 'R', C01736: 'N', C01737: 'H', C01738: 'K', C01739: 'J', C01740: 'L', C01741: 'U' };
  const TER = { C01744: 'TER', C02370: 'TER' };
  const COL = {
    M1: ['#FFCD00', '#000'], M2: ['#003CA6', '#fff'], M3: ['#837902', '#fff'], M4: ['#CF009E', '#fff'], M5: ['#FF7E2E', '#000'],
    M6: ['#6ECA97', '#000'], M7: ['#FA9ABA', '#000'], M8: ['#E19BDF', '#000'], M9: ['#B6BD00', '#000'], M10: ['#C9910D', '#000'],
    M11: ['#704B1C', '#fff'], M12: ['#007852', '#fff'], M13: ['#6EC4E8', '#000'], M14: ['#62259D', '#fff'],
    M3bis: ['#6EC4E8', '#000'], M7bis: ['#6ECA97', '#000'],
    RA: ['#E2231A', '#fff'], RB: ['#5291CE', '#fff'], RC: ['#F2C931', '#000'], RD: ['#00814F', '#fff'], RE: ['#BD76A1', '#fff'],
    TP: ['#F2C931', '#000'], TR: ['#F39AA3', '#000'], TN: ['#00A092', '#fff'], TH: ['#84C28E', '#000'],
    TK: ['#C0A000', '#000'], TJ: ['#CEC73D', '#000'], TL: ['#C04191', '#fff'], TU: ['#D60058', '#fff']
  };
  // Modes : gl = grandes lignes (API SNCF) · train = Transilien/TER (IDFM) · rer · metro · bus
  const lineInfo = (ref, op, bus) => {
    const m = String(ref).match(/C\d{5}/);
    const c = m ? m[0] : '';
    if (METRO[c]) { const k = COL['M' + METRO[c]] || ['#003d8f', '#fff']; return { mode: 'metro', label: METRO[c], bg: k[0], fg: k[1] }; }
    if (RER[c]) { const k = COL['R' + RER[c]]; return { mode: 'rer', label: 'RER ' + RER[c], bg: k[0], fg: k[1] }; }
    if (TRN[c]) { const k = COL['T' + TRN[c]]; return { mode: 'train', label: TRN[c], bg: k[0], fg: k[1] }; }
    if (TER[c]) return { mode: 'train', label: 'TER', bg: '#6c3fa0', fg: '#fff' };
    if (/SNCF/i.test(op)) return { mode: 'train', label: 'SNCF', bg: RED, fg: '#fff' };
    if (bus && bus.ligne) return { mode: 'bus', label: bus.ligne, bg: bus.couleur || '#4d5560', fg: bus.couleur_texte || '#ffffff' };
    return { mode: 'bus', label: 'Bus', bg: '#4d5560', fg: '#fff' };
  };
  const MODES = [['gl', 'Grandes lignes'], ['ter', 'TER'], ['train', 'Trains SNCF'], ['rer', 'RER'], ['metro', 'Métro'], ['bus', 'Bus'], ['all', 'Tous']];

  const bchip = (txt, bg, fg) => `<span style="background:${bg};color:${fg};border-radius:8px;padding:0 7px;font-size:11px;font-weight:700;line-height:18px">${txt}</span>`;
  const inTxt = (d, atStop) => {
    if (atStop) return 'à quai';
    const m = Math.round((d - now) / 60000);
    if (m <= 0) return 'imminent';
    if (m < 60) return `dans ${m} min`;
    return `dans ${Math.floor(m / 60)} h ${pad(m % 60)}`;
  };

  const rowHtml = r => {
    const li = r.info;
    const isRail = li.mode === 'train' || li.mode === 'rer' || li.mode === 'gl' || li.mode === 'ter';
    const cancelled = r.status === 'cancelled';
    const late = r.delay >= 2 || r.status === 'delayed';
    const minLeft = Math.round((r.dep - now) / 60000);
    const showCd = !cancelled && (r.atStop || (minLeft <= CD_WINDOW_MIN && minLeft >= -2));
    const imminent = !cancelled && (r.atStop || (minLeft <= IMMINENT_MIN && minLeft >= -2));
    const cdTxt = r.atStop ? '' : (minLeft < 1 ? '< 1 min' : (minLeft < 60 ? `${minLeft} min` : `${Math.floor(minLeft / 60)} h ${pad(minLeft % 60)}`));
    const cdSlot = `<div style="flex-shrink:0;align-self:flex-start;min-width:56px;text-align:right">`
      + (showCd ? (cdTxt ? `<div style="font-size:15px;font-weight:700;line-height:1.1;color:${late ? '#ff6b6b' : YEL}">${esc(cdTxt)}</div>` : '')
        + (imminent ? `<div style="display:inline-block;margin-top:3px;background:${r.atStop ? '#00A88F' : '#EF662F'};color:#fff;border-radius:8px;padding:0 5px;font-size:9px;font-weight:800;line-height:14px;letter-spacing:0;white-space:nowrap">${r.atStop ? 'À QUAI' : 'IMMINENT'}</div>` : '') : '')
      + `</div>`;
    const tcol = (cancelled || late) ? '#ff6b6b' : YEL;
    const dayTag = fmtD(r.dep) === todayStr ? '' : `<div style="font-size:10px;font-weight:400;color:${MUTED}">${fmtD(r.dep) === tomorrowStr ? 'demain' : fmtD(r.dep).slice(0, 5)}</div>`;
    const aimedTag = (late && r.aimed) ? `<div style="font-size:11px;font-weight:400;color:${MUTED};text-decoration:line-through">${fmtT(r.aimed)}</div>` : '';
    const hallM2 = String(r.hall || '').match(/hall\s*(.+)$/i);
    const hallTag = hallM2 ? `<div style="display:block;max-width:100%;box-sizing:border-box;margin-top:3px;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;background:${YEL};color:${DARK};border-radius:5px;padding:0 4px;font-size:9.5px;font-weight:800;line-height:15px;text-decoration:none;text-align:center">HALL ${esc(hallM2[1].trim())}</div>` : '';
    // La voie passe sous l'heure et le hall : un seul bloc à gauche, la destination garde toute la largeur.
    const plat = r.plat
      ? `<div style="display:flex;align-items:baseline;justify-content:center;gap:4px;box-sizing:border-box;margin-top:3px;max-width:100%;overflow:hidden;white-space:nowrap;background:#fff;color:${DARK};border-radius:6px;padding:1px 6px;font-weight:800;font-size:15px;line-height:1.2"><span style="font-size:8.5px;font-weight:800;color:${RED}">VOIE</span>${esc(r.plat)}</div>`
      : '';
    const meta = [];
    if (!showCd) meta.push(`<span>${esc(inTxt(r.dep, r.atStop))}</span>`);
    if (cancelled) meta.push(bchip('Supprimé', '#d32f2f', '#fff'));
    else if (late) meta.push(bchip(r.delay >= 2 ? `Retard +${r.delay} min` : 'Retardé', '#EF662F', '#fff'));
    else if (r.status === 'noReport') meta.push(bchip('Horaire théorique', 'rgba(255,255,255,.12)', MUTED));
    else if (r.status === 'early') meta.push(bchip('En avance', '#00A88F', '#fff'));
    if (r.atStop) meta.push(bchip('À quai', '#00A88F', '#fff'));
    if (r.last) meta.push(bchip('Dernier départ', YEL, DARK));
    if (isRail && r.num) meta.push(`<span>${li.mode === 'rer' ? 'Mission' : 'N°'} ${esc(r.num)}</span>`);
    if (r.name && !(li.mode === 'gl' || li.mode === 'ter')) meta.push(`<span>${esc(r.name)}</span>`);
    if (li.mode === 'gl' || li.mode === 'ter') {
      // Pas de doublon : le badge dit déjà « TGV » / « IC » / « TER », la destination dit déjà « Paris - Lyon »,
      // et « Temps réel » est l'état normal (seul « Horaire théorique » est signalé).
      if (li.night) meta.push(bchip('🌙 Train de nuit', '#2b2f77', '#fff'));
      if (r.lineCode) meta.push(`<span>Ligne ${esc(r.lineCode)}${r.net ? ' · ' + esc(r.net) : ''}</span>`);
      else if (r.net) meta.push(`<span>${esc(r.net)}</span>`);
      if (r.disrupt && !late && !cancelled) meta.push(bchip('Perturbation', '#EF662F', '#fff'));
      if (r.bike) meta.push('<span>🚲 vélos</span>');
      if (r.co2) meta.push(`<span style="opacity:.75">🌱 ${String(Math.round(r.co2 * 10) / 10).replace('.', ',')} g CO₂/km</span>`);
    }
    // ── Perturbation : un appui sur la ligne ouvre une fenêtre de détail ──
    const perturbed = !!r.disrupt || cancelled || late;
    let clickable = false;
    let popBlock = '';
    let popJs = '';
    if (perturbed) {
      clickable = true;
      popJs = `event.stopPropagation();var d=this.querySelector('[data-pop]');if(!d)return;var o=document.createElement('div');o.style.cssText='position:fixed;top:0;left:0;right:0;bottom:0;z-index:99999;background:rgba(0,0,0,.6);display:flex;align-items:center;justify-content:center;padding:16px;box-sizing:border-box';o.innerHTML='<div style=&quot;max-width:520px;width:100%;max-height:85vh;overflow:auto;background:#101820;color:#fff;border-radius:14px;border-top:4px solid #CE0033;padding:14px 16px;box-sizing:border-box;font-family:Arial,Helvetica,sans-serif&quot;>'+d.innerHTML+'<div style=&quot;margin-top:12px;text-align:center&quot;><span style=&quot;display:inline-block;background:#CE0033;color:#fff;border-radius:10px;padding:6px 18px;font-weight:700;font-size:13px;cursor:pointer&quot;>Fermer</span></div></div>';o.onclick=function(e){e.stopPropagation();o.remove()};document.body.appendChild(o);`;
      meta.push('<span style="color:#ffb68a;font-weight:700">ⓘ détail</span>');
      const EFFECTS = { NO_SERVICE: 'Service supprimé', REDUCED_SERVICE: 'Service réduit', SIGNIFICANT_DELAYS: 'Retards importants', DETOUR: 'Déviation', ADDITIONAL_SERVICE: 'Service supplémentaire', MODIFIED_SERVICE: 'Service modifié', OTHER_EFFECT: 'Autre effet', STOP_MOVED: 'Arrêt déplacé' };
      const hm6 = t => /^\d{6}$/.test(String(t || '')) ? `${String(t).slice(0, 2)}h${String(t).slice(2, 4)}` : '';
      const navDT = v => { const d0 = parseNav(v); return d0 ? fmtT(d0) + (fmtD(d0) === todayStr ? '' : ' le ' + fmtD(d0).slice(0, 5)) : ''; };
      const PL = [];
      const stTxt = cancelled ? 'Train supprimé' : (late ? (r.delay >= 2 ? `Retard de ${r.delay} min` : 'Train retardé') : 'Perturbation signalée');
      PL.push(`<div style="font-size:16px;font-weight:700;margin-bottom:6px">${esc(li.label)} · ${esc(r.dest)}</div>`);
      PL.push(`<div style="font-size:14px;color:#ffb68a;font-weight:700;margin-bottom:6px">${esc(stTxt)}</div>`);
      const t0 = [];
      t0.push(`Départ ${fmtT(r.dep)}${(r.aimed && r.delay >= 2) ? ' (prévu ' + fmtT(r.aimed) + ')' : ''}`);
      if (r.num) t0.push(`N° ${esc(r.num)}`);
      if (r.plat) t0.push(`voie ${esc(r.plat)}`);
      PL.push(`<div style="font-size:12px;color:#a9b4c2;margin-bottom:8px">${t0.join(' · ')}</div>`);
      (Array.isArray(r.dis) ? r.dis : []).forEach(x => {
        const sev = x.severity || {};
        const eff = EFFECTS[String(sev.effect || '').toUpperCase()] || '';
        const per = (Array.isArray(x.application_periods) && x.application_periods[0]) ? x.application_periods[0] : null;
        const msgs = [];
        (Array.isArray(x.messages) ? x.messages : []).forEach(m => { const t = String((m && m.text) || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim(); if (t && msgs.indexOf(t) < 0) msgs.push(t); });
        const chg = [];
        (Array.isArray(x.impacted_objects) ? x.impacted_objects : []).forEach(io => (Array.isArray(io.impacted_stops) ? io.impacted_stops : []).forEach(is => {
          const eff2 = String(is.stop_time_effect || '').toLowerCase();
          if (!eff2 || eff2 === 'unchanged') return;
          const nm2 = (is.stop_point && is.stop_point.name) ? is.stop_point.name : '';
          const b = hm6(is.base_departure_time || is.base_arrival_time);
          const a = hm6(is.amended_departure_time || is.amended_arrival_time);
          chg.push(`${esc(nm2)}${eff2 === 'deleted' ? ' : non desservi' : (b && a && b !== a ? ' : ' + b + ' → ' + a : (eff2 === 'delayed' ? ' : retardé' : ''))}${is.cause ? ' (' + esc(is.cause) + ')' : ''}`);
        }));
        let h = `<div style="border-top:1px solid rgba(255,255,255,.18);padding-top:8px;margin-top:6px">`;
        h += `<div style="font-size:14px;font-weight:700">${esc(sev.name || 'Perturbation')}${eff ? ' · ' + esc(eff) : ''}</div>`;
        if (x.cause || x.category) h += `<div style="font-size:12px;color:#a9b4c2;margin-top:2px">Cause : ${esc(x.cause || x.category)}</div>`;
        msgs.forEach(t => { h += `<div style="font-size:13px;line-height:1.4;margin-top:6px">${esc(t)}</div>`; });
        if (chg.length) h += `<div style="font-size:12px;margin-top:6px;color:#e8e8e8">${chg.slice(0, 8).map(c => '• ' + c).join('<br>')}</div>`;
        if (per && (per.begin || per.end)) h += `<div style="font-size:11px;color:#a9b4c2;margin-top:6px">Période : ${esc(navDT(per.begin))}${per.end ? ' → ' + esc(navDT(per.end)) : ''}</div>`;
        if (x.updated_at) h += `<div style="font-size:11px;color:#a9b4c2">Mis à jour à ${esc(navDT(x.updated_at))}</div>`;
        h += `</div>`;
        PL.push(h);
      });
      if (!(Array.isArray(r.dis) && r.dis.length) && r.disNone !== undefined) {
        PL.push(`<div style="font-size:12px;color:#a9b4c2;border-top:1px solid rgba(255,255,255,.18);padding-top:8px;margin-top:6px">${r.disNone ? 'Le détail de la perturbation n\'est pas transmis : ajoutez « disruptions » dans les json_attributes du capteur REST.' : 'L\'API ne fournit aucun détail supplémentaire pour ce train.'}</div>`);
      }
      popBlock = `<div data-pop style="display:none">${PL.join('')}</div>`;
    }
    if (!isRail && r.stop) meta.push(`<span>${esc(r.stop)}</span>`);
    return `<div ${clickable ? stop + ' onclick="' + popJs + '" role="button"' : ''} style="padding:9px 10px;border-bottom:1px solid rgba(255,255,255,.12);${clickable ? 'cursor:pointer;' : ''}">`
      + `<div style="display:flex;align-items:flex-start;gap:10px">`
      + `<div style="width:68px;flex-shrink:0;font-size:22px;font-weight:700;line-height:1.15;color:${tcol};${cancelled ? 'text-decoration:line-through;' : ''}">${fmtT(r.dep)}${aimedTag}${hallTag}${plat}${dayTag}</div>`
      + `<div style="flex:1;min-width:0">`
      + `<div style="display:flex;align-items:flex-start;gap:8px">`
      + `<span style="flex-shrink:0;margin-top:1px;background:${li.bg};color:${li.fg};border-radius:6px;padding:2px 8px;font-weight:700;font-size:13px;min-width:20px;text-align:center">${esc(li.label)}</span>`
      + `<div style="flex:1;min-width:0;color:#fff;font-weight:700;font-size:16px;line-height:1.25;overflow-wrap:anywhere">${esc(r.dest)}</div>`
      + cdSlot + `</div>`
      + `<div style="margin-top:5px;font-size:12px;color:${MUTED};display:flex;flex-wrap:wrap;gap:4px 8px;align-items:center">${meta.join('')}</div>`
      + `</div></div>${clickable ? popBlock : ''}</div>`;
  };

  const parseNav = s => {
    const m = String(s || '').match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})$/);
    return m ? new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]) : null;
  };
  const glInfo = (cm, di) => {
    const u = String(cm).toUpperCase();
    const nw = String((di && di.network) || '').toUpperCase();
    const all = u + ' ' + nw;
    if (/OUIGO/.test(all)) return { mode: 'gl', label: 'OUIGO', full: 'OUIGO', bg: '#E6007E', fg: '#fff' };
    if (/LYRIA/.test(all)) return { mode: 'gl', label: 'LYRIA', full: 'Lyria', bg: '#1b2d5b', fg: '#fff' };
    if (/NUIT/.test(nw)) return { mode: 'gl', label: 'IC NUIT', full: 'Intercités de nuit', bg: '#2b2f77', fg: '#fff', night: true };
    if (/INTERCIT/.test(all)) return { mode: 'gl', label: 'IC', full: 'Intercités', bg: '#00897b', fg: '#fff' };
    if (/^TER/.test(u) || /^TER/.test(nw)) return { mode: 'ter', label: 'TER', full: 'TER', bg: '#6c3fa0', fg: '#fff' };
    if (/INOUI|TGV|THALYS|EUROSTAR/.test(all) || u === 'TRAIN') return { mode: 'gl', label: 'TGV', full: 'Train grande vitesse', bg: '#1b2d5b', fg: '#fff' };
    return { mode: 'gl', label: String(cm).slice(0, 8) || 'Train', full: '', bg: RED, fg: '#fff' };
  };

  // ── Données : capteurs Composteur (départs IDFM et SNCF d'une gare) ──
  const dateOf = s => { if (!s) return null; const d = new Date(s); return isNaN(d) ? null : d; };
  const toIdfmRow = d => {
    const dep = dateOf(d.depart);
    if (!dep) return null;
    const aimed = dateOf(d.prevu);
    const info = lineInfo(d.ligne_id || d.ligne, d.operateur || '', { ligne: d.ligne && !/^C\d{5}$/.test(d.ligne) ? d.ligne : '', couleur: d.couleur, couleur_texte: d.couleur_texte });
    return {
      dep: dep, aimed: aimed,
      delay: aimed ? Math.round((dep - aimed) / 60000) : 0,
      info: info,
      dest: d.destination || '—',
      plat: cleanPlat(d.voie || ''),
      stop: d.arret || '',
      num: d.numero || '',
      status: d.statut || '',
      atStop: d.a_quai === true,
      last: d.dernier === true
    };
  };
  // Une perturbation Composteur → la forme Navitia que lit la fenêtre de détail.
  const toNavDis = p => ({
    id: p.id, status: p.statut,
    severity: { name: p.nom, effect: p.effet },
    cause: p.cause,
    messages: (p.messages || []).map(t => ({ text: t })),
    application_periods: (p.debut || p.fin) ? [{ begin: p.debut, end: p.fin }] : [],
    updated_at: p.maj,
    impacted_objects: [{ impacted_stops: (p.arrets || []).map(a => ({ stop_point: { name: a.nom }, stop_time_effect: a.effet, base_departure_time: a.prevu, amended_departure_time: a.modifie, cause: a.cause })) }]
  });
  const toGlRow = d => {
    const cm = String(d.mode || '');
    if (/transilien|^rer|\brer\b|tram|m[ée]tro|^bus/i.test(cm) || /transilien/i.test(String(d.reseau || ''))) return null;
    const dep = dateOf(d.depart);
    if (!dep) return null;
    const base = dateOf(d.depart_prevu) || dep;
    const delay = Math.round((dep - base) / 60000);
    const cancelled = d.annule === true;
    const plat = cleanPlat(d.voie || '');
    const dis = (Array.isArray(d.perturbations) ? d.perturbations : []).map(toNavDis);
    return {
      dep: dep, aimed: base, delay: delay,
      info: glInfo(cm, { network: d.reseau }),
      dest: String(d.destination || '—'),
      plat: plat, stop: '',
      num: String(d.numero || ''),
      name: d.nom || '',
      status: cancelled ? 'cancelled' : (String(d.fraicheur || '') === 'base_schedule' ? 'noReport' : (delay >= 2 ? 'delayed' : '')),
      atStop: false, last: false,
      lineCode: String(d.ligne || ''),
      net: d.reseau || '',
      hall: String(d.hall || ''),
      bike: d.velo === true,
      co2: Number(d.co2) || 0,
      disrupt: d.perturbation === true,
      fresh: String(d.fraicheur || ''),
      dis: dis,
      disNone: false
    };
  };
  // Gare de Lyon : le hall 1 a des voies à lettres, le hall 2 des voies à chiffres. L'API donne parfois « Hall 2 » à la place de la voie.
  const corrigeHall = (r, gare) => {
    const mh = String(r.plat || '').match(/^hall\s*(\d)\b/i);
    if (mh) { r.hall = 'Hall ' + mh[1]; r.plat = ''; return r; }
    if (/lyon/i.test(gare) && /1\s*-\s*2/.test(String(r.hall || ''))) {
      if (/^[A-Za-z]$/.test(r.plat)) r.hall = 'Hall 1';
      else if (/^\d+$/.test(r.plat)) r.hall = 'Hall 2';
    }
    return r;
  };
  const SUFFIXE = /\s+Prochain départ(?:\s+(?:IDFM|SNCF))?\s*$/i;
  const filtre = (cfg.gares || []).map(x => String(x).toLowerCase());
  window.__idfbData = window.__idfbData || {};
  window.__idfbGL = window.__idfbGL || {};
  const groupes = {};
  Object.values(hass.states).forEach(s => {
    const a = s.attributes || {};
    if (!s.entity_id.startsWith('sensor.') || !Array.isArray(a.departs)) return;
    if (a.source !== 'idfm_departs' && a.source !== 'sncf') return;
    const nm = String(a.friendly_name || s.entity_id).replace(SUFFIXE, '');
    if (filtre.length && !filtre.some(k => nm.toLowerCase().includes(k))) return;
    const g = groupes[nm] = groupes[nm] || { nm: nm, idfm: null, sncf: null };
    g[a.source === 'sncf' ? 'sncf' : 'idfm'] = s;
  });
  const panels = [];
  Object.values(groupes).forEach(g => {
    const nm = g.nm;
    const key = nm.replace(/[^A-Za-z0-9]/g, '');
    let rows = [];
    let resp = null;
    let err = null;
    let cached = false;
    if (g.idfm) {
      const a = g.idfm.attributes;
      rows = a.departs.map(toIdfmRow).filter(Boolean).sort((x, y) => x.dep - y.dep);
      resp = dateOf(a.maj);
      cached = rows.length > 0;
      if (a.erreur) {
        const m = String(a.erreur).match(/\d{3}/);
        err = { kind: /429/.test(a.erreur) ? 'rate' : 'error', code: m ? Number(m[0]) : 0, state: String(a.erreur), at: resp || new Date(g.idfm.last_updated) };
      }
      window.__idfbData[key] = { rows: rows, resp: resp, ex: Number(a.fin_service) || 0 };
    }
    let gl = [];
    let glState = 'none';
    let glAt = null;
    if (g.sncf) {
      const a = g.sncf.attributes;
      gl = a.departs.map(toGlRow).filter(Boolean).map(r => corrigeHall(r, nm)).sort((x, y) => x.dep - y.dep);
      glAt = dateOf(a.maj) || new Date(g.sncf.last_updated);
      glState = a.erreur && !gl.length ? 'down' : (a.memorise ? 'stale' : 'ok');
    }
    panels.push({ key: key, label: nm, rows: rows, resp: resp, ex: g.idfm ? (Number(g.idfm.attributes.fin_service) || 0) : 0, err: err, cached: cached, gl: gl, glState: glState, glAt: glAt });
  });
  panels.sort((a, b) => a.label.localeCompare(b.label, 'fr'));

  // Ouverture directe d'un onglet depuis le menu : ?gare=montparnasse ou ?gare=lyon
  const want = new URLSearchParams(location.search).get('gare');
  if (want) {
    const hit = panels.find(p => p.label.toLowerCase().indexOf(want) >= 0);
    if (hit) {
      window.__idfbS = hit.key;
      history.replaceState(null, '', location.pathname);
    }
  }

  const errBanner = p => {
    if (!p.err) return '';
    const at = isNaN(p.err.at) ? '' : ` Dernière tentative à ${fmtT(p.err.at)}.`;
    const known = (p.cached && p.resp)
      ? ` Les départs ci-dessous datent de ${fmtT(p.resp)} (il y a ${Math.round((now - p.resp) / 60000)} min) : ils peuvent être périmés.`
      : ' Aucune donnée en mémoire pour cette gare.';
    if (p.err.kind === 'rate') {
      return `<div style="background:#fdecea;border-left:5px solid #c62828;border-radius:6px;padding:10px 12px;margin-bottom:8px"><div style="font-weight:700;color:#8e1b1b">⛔ Limite de requêtes atteinte (HTTP 429)</div><div style="font-size:13px;margin-top:3px">L'API PRIM (IDF Mobilités) refuse temporairement les appels.${at} Patientez quelques minutes avant d'actualiser à nouveau.${known}</div></div>`;
    }
    if (p.err.kind === 'wait') {
      return `<div style="background:#e8eaf6;border-left:5px solid #003d8f;border-radius:6px;padding:10px 12px;margin-bottom:8px"><div style="font-weight:700;color:#003d8f">⏳ Actualisation en cours…</div><div style="font-size:13px;margin-top:3px">Le capteur est momentanément indisponible.${known}</div></div>`;
    }
    return `<div style="background:#fff3e0;border-left:5px solid #EF662F;border-radius:6px;padding:10px 12px;margin-bottom:8px"><div style="font-weight:700;color:#8d4b00">⚠️ Erreur de l'API (${p.err.code ? 'HTTP ' + p.err.code : esc(p.err.state)})</div><div style="font-size:13px;margin-top:3px">Les données de cette gare n'ont pas pu être récupérées.${at}${known}</div></div>`;
  };

  const emptyText = (modeKey, p) => {
    if (modeKey === 'ter') {
      if (p.glState === 'none') return 'Pas de départs SNCF pour cette gare : ajoute la gare avec sa partie SNCF dans Composteur.';
      if (p.glState === 'down') return 'API SNCF indisponible pour le moment.';
      return 'Aucun TER annoncé';
    }
    if (modeKey === 'gl') {
      if (p.glState === 'none') return 'Pas de départs SNCF pour cette gare : ajoute la gare avec sa partie SNCF dans Composteur pour voir les TGV, OUIGO et Intercités.';
      if (p.glState === 'down') return 'API SNCF indisponible pour le moment.';
      return 'Aucune grande ligne annoncée';
    }
    return (p.err && !p.cached) ? 'Données indisponibles pour le moment' : 'Aucun départ annoncé';
  };

  const hasGL = panels.some(p => p.glState === 'ok' || p.glState === 'stale');
  const curS = panels.some(p => p.key === window.__idfbS) ? window.__idfbS : (panels[0] ? panels[0].key : '');
  const curM = MODES.some(m => m[0] === window.__idfbM) ? window.__idfbM : (hasGL ? 'gl' : 'train');
  const stop = 'ontouchstart="event.stopPropagation()" ontouchend="event.stopPropagation()" onmousedown="event.stopPropagation()" onmouseup="event.stopPropagation()" onpointerdown="event.stopPropagation()" onpointerup="event.stopPropagation()"';
  const tabJs = "event.stopPropagation();var r=this.closest('[data-idfb]');var k=this.dataset.s;r.querySelectorAll('[data-panel]').forEach(function(p){p.style.display=p.dataset.panel===k?'block':'none'});r.querySelectorAll('[data-tab]').forEach(function(t){var on=t.dataset.tab===k;t.style.background=on?'" + RED + "':'" + LIGHT + "';t.style.color=on?'#ffffff':'" + RED + "'});window.__idfbS=k;";
  const modeJs = "event.stopPropagation();var r=this.closest('[data-idfb]');var m=this.dataset.m;r.querySelectorAll('[data-list]').forEach(function(l){l.style.display=l.dataset.list===m?'block':'none'});r.querySelectorAll('[data-mchip]').forEach(function(c){var on=c.dataset.mchip===m;c.style.background=on?'" + RED + "':'" + LIGHT + "';c.style.color=on?'#ffffff':'#1d1d1b'});window.__idfbM=m;";
  const f = "font-family:'Avenir Next',Avenir,Arial,Helvetica,sans-serif;";

  // Bandeau repliable (état conservé entre deux actualisations)
  const openMap = window.__idfbOpen || {};
  const foldBlock = (key, showTxt, hideTxt, inner) => {
    const isOpen = !!openMap[key];
    const js = `event.stopPropagation();var b=this.nextElementSibling;var o=b.style.display==='none';b.style.display=o?'block':'none';var s=this.children;s[0].style.display=o?'none':'inline';s[1].style.display=o?'inline':'none';s[2].style.transform=o?'rotate(180deg)':'none';window.__idfbOpen=window.__idfbOpen||{};window.__idfbOpen['${key}']=o;`;
    return `<div ${stop} onclick="${js}" role="button" style="cursor:pointer;display:flex;align-items:center;justify-content:center;gap:8px;background:rgba(255,255,255,.1);color:#fff;padding:10px 12px;font-weight:700;font-size:13px;user-select:none;-webkit-tap-highlight-color:transparent;border-bottom:1px solid rgba(255,255,255,.12)">`
      + `<span style="display:${isOpen ? 'none' : 'inline'}">${showTxt}</span>`
      + `<span style="display:${isOpen ? 'inline' : 'none'}">${hideTxt}</span>`
      + `<span style="display:inline-block;transition:transform .2s;transform:${isOpen ? 'rotate(180deg)' : 'none'}">▾</span></div>`
      + `<div style="display:${isOpen ? 'block' : 'none'}">${inner}</div>`;
  };

  let out = `<div data-idfb style="${f}padding:12px 16px 16px;color:#1d1d1b">`;
  if (panels.length === 0) {
    out += `<div style="background:#fff3e0;border-left:5px solid #EF662F;border-radius:6px;padding:12px;font-weight:700">Aucune gare Composteur trouvée : ajoute une gare dans l'intégration</div>`;
  } else {
    out += `<div style="display:flex;gap:8px;margin-bottom:10px">`;
    panels.forEach(p => {
      const on = p.key === curS;
      const mark = p.err ? (p.err.kind === 'rate' ? ' ⛔' : (p.err.kind === 'wait' ? ' ⏳' : ' ⚠️')) : '';
      out += `<div ${stop} data-tab="${p.key}" data-s="${p.key}" onclick="${tabJs}" role="button" style="flex:1;text-align:center;cursor:pointer;border-radius:8px;padding:9px 6px;font-weight:700;font-size:14px;user-select:none;-webkit-tap-highlight-color:transparent;background:${on ? RED : LIGHT};color:${on ? '#ffffff' : RED}">${esc(p.label)}${mark}</div>`;
    });
    out += `</div>`;
    panels.forEach(p => {
      const live = p.rows.filter(r => r.dep.getTime() >= now.getTime() - 30000);
      const glLive = p.gl.filter(r => r.dep.getTime() >= now.getTime() - 30000);
      const limit = now.getTime() + GL_WINDOW_MIN * 60000;
      const glSoon = glLive.filter(r => r.dep.getTime() <= limit);
      const glLater = glLive.filter(r => r.dep.getTime() > limit);
      const glMain = glLive.filter(r => r.info.mode !== 'ter');
      const terLive = glLive.filter(r => r.info.mode === 'ter');
      const limitT = now.getTime() + TER_WINDOW_MIN * 60000;
      const nums = new Set(live.map(r => r.num).filter(Boolean));
      const allRows = live.concat(glLive.filter(r => !r.num || !nums.has(r.num))).sort((a, b) => a.dep - b.dep);
      const cnt = { gl: glMain.filter(r => r.dep.getTime() <= limit).length, ter: terLive.filter(r => r.dep.getTime() <= limitT).length, train: 0, rer: 0, metro: 0, bus: 0, all: allRows.length };
      live.forEach(r => { cnt[r.info.mode]++; });
      out += `<div data-panel="${p.key}" style="display:${p.key === curS ? 'block' : 'none'}">`;
      out += errBanner(p);
      out += `<div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:8px">`;
      MODES.forEach(m => {
        const on = m[0] === curM;
        out += `<span ${stop} data-mchip="${m[0]}" data-m="${m[0]}" onclick="${modeJs}" role="button" style="cursor:pointer;border-radius:12px;padding:3px 11px;font-size:12px;font-weight:700;user-select:none;-webkit-tap-highlight-color:transparent;background:${on ? RED : LIGHT};color:${on ? '#ffffff' : '#1d1d1b'}">${m[1]} · ${cnt[m[0]]}</span>`;
      });
      out += `</div>`;
      const infoParts = [];
      let infoLate = false;
      if (!p.err && p.resp) {
        const age = Math.round((now - p.resp) / 60000);
        infoLate = age > 10;
        infoParts.push(`Données IDFM de ${fmtT(p.resp)} (il y a ${age} min)`);
      }
      if (p.glState === 'ok' && p.glAt) infoParts.push(`API SNCF de ${fmtT(p.glAt)}`);
      else if (p.glState === 'stale') infoParts.push('grandes lignes mémorisées');
      if (infoParts.length) {
        out += `<div style="font-size:12px;color:${infoLate ? '#EF662F' : '#6b6b6b'};margin-bottom:6px">${infoParts.join(' · ')}</div>`;
      }
      out += `<div style="background:${DARK};border-radius:10px;overflow:hidden;border-top:4px solid ${RED}">`;
      MODES.forEach(m => {
        let body = '';
        if (m[0] === 'gl' || m[0] === 'ter') {
          const isT = m[0] === 'ter';
          const gAll = isT ? terLive : glMain;
          const lim = isT ? limitT : limit;
          const wTxt = isT ? winTxtT : winTxt;
          const gSoon = gAll.filter(r => r.dep.getTime() <= lim);
          const gLater = gAll.filter(r => r.dep.getTime() > lim);
          if (!gAll.length) {
            body = `<div style="padding:16px 12px;color:${MUTED};font-size:13px">${esc(emptyText(m[0], p))}</div>`;
          } else {
            body = gSoon.length
              ? gSoon.slice(0, 20).map(rowHtml).join('')
              : `<div style="padding:14px 12px;color:${MUTED};font-size:13px">Aucun départ dans les ${wTxt} à venir</div>`;
            if (gLater.length) {
              const last = gLater[Math.min(gLater.length, 30) - 1];
              const lastDay = fmtD(last.dep) === todayStr ? '' : (fmtD(last.dep) === tomorrowStr ? ' (demain)' : ` (${fmtD(last.dep).slice(0, 5)})`);
              const what = gLater.length > 1 ? `les ${gLater.length} ${isT ? 'TER' : 'trains'} suivants` : (isT ? 'le TER suivant' : 'le train suivant');
              body += foldBlock(p.key + (isT ? 'TER' : 'GL'), `Voir ${what} · jusqu'à ${fmtT(last.dep)}${lastDay}`, `Masquer ${what}`, gLater.slice(0, 30).map(rowHtml).join(''));
            }
          }
        } else {
          const rows = m[0] === 'all' ? allRows : live.filter(r => r.info.mode === m[0]);
          const list = rows.slice(0, 12);
          body = list.length ? list.map(rowHtml).join('') : `<div style="padding:16px 12px;color:${MUTED};font-size:13px">${esc(emptyText(m[0], p))}</div>`;
        }
        out += `<div data-list="${m[0]}" style="display:${m[0] === curM ? 'block' : 'none'}">${body}</div>`;
      });
      out += `</div>`;
      if (!p.err && p.ex > 0) {
        out += `<div style="font-size:12px;color:#6b6b6b;margin-top:8px">🌙 Service terminé sur ${p.ex} ligne${p.ex > 1 ? 's' : ''} à cet arrêt</div>`;
      }
      out += `</div>`;
    });
  }
  out += `</div>`;

  if (panels.length > 0) {
    window.__idfbCache = out;
  } else if (window.__idfbCache) {
    out = `<div style="${f}background:#fff3e0;color:#8d4b00;font-size:13px;font-weight:700;padding:8px 16px">⏳ Actualisation en cours…</div>` + window.__idfbCache;
  }
  return themed(out);
}

class ComposteurTableauCard extends HabilleeCard {
  couleur() { return "#CE0033"; }
  titreDefaut() { return "🚉 Départs en gare"; }
  surveille() { return [...capteursDe(this._hass, "idfm_departs", "departs"), ...capteursDe(this._hass, "sncf", "departs")]; }
  tuiles() {
    return bandeau2(
      this._tuile("idfm_departs", "#00A88F", "rgba(0,168,143,.14)", "🚇", "IDF Mobilités", "Composteur · RER, Transilien, métro, bus"),
      this._tuile("sncf", "#CE0033", "rgba(206,0,51,.12)", "🚄", "Grandes lignes", "Composteur · TGV, Intercités, TER")
    );
  }
  contenu() { return tableauHtml(this._hass, this._config); }
  static getConfigElement() { return document.createElement("composteur-tableau-card-editor"); }
  static getStubConfig() { return {}; }
}
class TableauEditor extends CompEditor {
  static get schema() {
    return [
      { name: "title", selector: { text: {} } },
      { name: "gares", selector: { text: { multiple: true } } },
    ];
  }
}

/* --- Trains d'un trajet (ex « Trains Dreux ⇄ Paris ») : en route, déjà arrivés et prochains départs --- */

function trainsHtml(hass, cfg) {
  // ── Charte graphique : adaptation au mode clair / sombre de Home Assistant ──
  const DARK_MODE = !!(hass.themes && hass.themes.darkMode);
  const THEME_MAP = [
    ['background:#fff;color:#003d8f', '§PILL§'],
    ['background:#fff;border:1px solid #cfd8dc', 'background:transparent;border:1px solid rgba(255,255,255,.22)'],
    ['font-weight:700;color:#CE0033">VOIE', '§VOIE§'],
    ["'#ffffff':'#CE0033'", "'#ffffff':'#ff6b86'"],
    ['color:#CE0033', 'color:#ff6b86'],
    ['#1d1d1b', '#e8e8e8'],
    ['#6b6b6b', '#a8b0b7'],
    ['#8a8a8a', '#8f989f'],
    ['#37474f', '#d5dde2'],
    ['#eceff1', 'rgba(255,255,255,.12)'],
    ['#f1f1f1', 'rgba(255,255,255,.12)'],
    ['#e8eaf6', 'rgba(138,180,248,.18)'],
    ['color:#003d8f', 'color:#8ab4f8'],
    ['#f6f6f6', 'rgba(255,255,255,.06)'],
    ['#fafafa', 'rgba(255,255,255,.06)'],
    ['#e3f2fd', 'rgba(100,181,246,.18)'],
    ['#e0e0e0', 'rgba(255,255,255,.16)'],
    ['#cfd8dc', 'rgba(255,255,255,.22)'],
    ['#fff3e0', 'rgba(239,102,47,.16)'],
    ['#8d4b00', '#ffb68a'],
    ['#fdecea', 'rgba(198,40,40,.22)'],
    ['#8e1b1b', '#ff9e9e'],
    ['#fff8e1', 'rgba(224,168,0,.18)'],
    ['#6b4e00', '#ffd466'],
    ['#8d6e00', '#ffd466'],
    ['#e6f6f3', 'rgba(0,168,143,.16)'],
    ['#00614f', '#6fe3cf'],
    ['§PILL§', 'background:#fff;color:#003d8f'],
    ['§VOIE§', 'font-weight:700;color:#CE0033">VOIE']
  ];
  const themed = str => DARK_MODE ? THEME_MAP.reduce((h, p) => h.split(p[0]).join(p[1]), str) : str;

  const HIST_H = 12;          // heures d'historique relues dans Home Assistant
  const KEEP_ARRIVED_H = 6;   // on garde les trains arrivés depuis moins de N heures

  const pad = n => String(n).padStart(2, '0');
  const ok = v => v !== null && v !== undefined && v !== '' && v !== 'N/A' && v !== 'unknown' && v !== 'unavailable';
  const esc = v => String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;');
  const now = new Date();
  const fmtDay = t => t.toLocaleDateString('fr-FR', { timeZone: 'Europe/Paris' });
  const todayStr = fmtDay(now);
  const tomorrowStr = fmtDay(new Date(now.getTime() + 864e5));
  const dateOf = s => { const p = s.split('/'); return new Date(Date.UTC(+p[2], +p[1] - 1, +p[0], 12)); };
  const wdShort = d => dateOf(d).toLocaleDateString('fr-FR', { weekday: 'short', timeZone: 'Europe/Paris' });
  const isWE = d => { const w = dateOf(d).getUTCDay(); return w === 0 || w === 6; };

  const easter = y => {
    const a = y % 19, b = Math.floor(y / 100), c = y % 100;
    const d = Math.floor(b / 4), e = b % 4;
    const f = Math.floor((b + 8) / 25);
    const g = Math.floor((b - f + 1) / 3);
    const h = (19 * a + b - d - g + 15) % 30;
    const i = Math.floor(c / 4), k = c % 4;
    const l = (32 + 2 * e + 2 * i - h - k) % 7;
    const m = Math.floor((a + 11 * h + 22 * l) / 451);
    const mo = Math.floor((h + l - 7 * m + 114) / 31);
    const da = ((h + l - 7 * m + 114) % 31) + 1;
    return new Date(Date.UTC(y, mo - 1, da, 12));
  };
  const dmKey = dt => `${pad(dt.getUTCDate())}/${pad(dt.getUTCMonth() + 1)}`;
  const holidaysOf = y => {
    const e = easter(y);
    const plus = n => new Date(e.getTime() + n * 864e5);
    const m = {
      '01/01': "Jour de l'An", '01/05': 'Fête du Travail', '08/05': 'Victoire 1945',
      '14/07': 'Fête nationale', '15/08': 'Assomption', '01/11': 'Toussaint',
      '11/11': 'Armistice', '25/12': 'Noël'
    };
    m[dmKey(plus(1))] = 'Lundi de Pâques';
    m[dmKey(plus(39))] = 'Ascension';
    m[dmKey(plus(50))] = 'Lundi de Pentecôte';
    return m;
  };
  const holidayOf = d => holidaysOf(+d.split('/')[2])[d.slice(0, 5)] || '';
  const isOff = d => isWE(d) || holidayOf(d) !== '';

  const dayLabel = d => {
    if (d === todayStr) return '';
    const base = d === tomorrowStr ? `demain ${wdShort(d)}` : `${wdShort(d)} ${d.slice(0, 5)}`;
    let tag = '';
    if (holidayOf(d)) tag = ' (férié)';
    else if (isOff(d) !== isOff(todayStr)) tag = isOff(d) ? ' (WE)' : ' (semaine)';
    return base + tag + ' ';
  };
  const split = s => { const p = String(s || '').split(' - '); return { d: p[0], t: p[1] || '' }; };
  const parseLocal = s => {
    const m = String(s || '').match(/^(\d{2})\/(\d{2})\/(\d{4}) - (\d{2}):(\d{2})$/);
    return m ? Date.UTC(+m[3], +m[2] - 1, +m[1], +m[4], +m[5]) : NaN;
  };
  // Heure d'arrivée absolue = départ + (arrivée - départ) lus dans les attributs
  const arrOf = t => {
    const d = parseLocal(t.a.departure_time);
    const r = parseLocal(t.a.arrival_time);
    if (!isNaN(d) && !isNaN(r) && r > d) return new Date(t.dep.getTime() + (r - d));
    const m = Number(t.a.duration_minutes);
    return m > 0 ? new Date(t.dep.getTime() + m * 60000) : null;
  };
  const label = n => n.replace(/\s*\([^)]*\)/g, '').replace(/\s*Hall\s+[\d\s-]+/, ' ').replace(/\s+/g, ' ').trim();
  const until = d => {
    const m = Math.round((d - now) / 60000);
    if (m <= 0) return "à l'instant";
    if (m < 60) return `dans ${m} min`;
    return `dans ${Math.floor(m / 60)} h ${pad(m % 60)}`;
  };
  const chip = (txt, bg, fg) => `<span style="background:${bg};color:${fg};border-radius:10px;padding:1px 9px;font-size:12px;font-weight:700">${txt}</span>`;

  const noisy = v => !ok(v) || /^(unknown|unknown_effect|no_effect|normal|normal_service|on_?time|ok)$/i.test(String(v));
  const EFFECTS = {
    NO_SERVICE: 'Service interrompu', REDUCED_SERVICE: 'Service réduit', SIGNIFICANT_DELAYS: 'Retards importants',
    DETOUR: 'Itinéraire dévié', ADDITIONAL_SERVICE: 'Service supplémentaire', MODIFIED_SERVICE: 'Service modifié',
    OTHER_EFFECT: 'Perturbation', STOP_MOVED: 'Arrêt déplacé', ACCESSIBILITY_ISSUE: "Problème d'accessibilité"
  };
  const norm = x => String(x).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\b(gare|de|du|des|d|paris|hall|\d+)\b/g, ' ').replace(/[^a-z]+/g, ' ').trim();

  // Trajets : les capteurs « Prochain train » de Composteur (trains à venir + trains déjà partis gardés 6 h)
  const dOf = v => { if (!v) return null; const d0 = new Date(v); return isNaN(d0) ? null : d0; };
  const dmyhm = d0 => d0 ? `${pad(d0.getDate())}/${pad(d0.getMonth() + 1)}/${d0.getFullYear()} - ${pad(d0.getHours())}:${pad(d0.getMinutes())}` : '';
  const toAttrs = t => {
    const m = Number(t.retard) || 0;
    return {
      departure_time: dmyhm(dOf(t.depart)), base_departure_time: dmyhm(dOf(t.depart_prevu)),
      arrival_time: dmyhm(dOf(t.arrivee)), base_arrival_time: dmyhm(dOf(t.arrivee_prevue)),
      delay_minutes: m, has_delay: m > 0, journey_status: null,
      disruption_effect: t.effet || null, disruption_cause: t.cause || null,
      disruption_message: (t.messages || []).length ? t.messages.join(' · ') : null,
      commercial_mode: t.mode, train_num: t.numero, duration_minutes: t.duree, direction: t.direction,
      platform: t.voie || null, arrival_platform: t.voie_arrivee || null,
      intermediate_stops: Array.isArray(t.arrets_intermediaires) ? t.arrets_intermediaires : [],
      train_family: t.famille, train_type: t.type_train, train_units: t.unites, train_cars: t.voitures,
      train_length: t.longueur, train_composition: t.composition
    };
  };
  const routeName = fn => String(fn || '').replace(/\s*\(\d{2}:\d{2}-\d{2}:\d{2}\)/, '').replace(/\s*Prochain train\s*$/i, '').trim();
  const routes = {};
  let ts = 0;
  Object.values(hass.states).forEach(s => {
    if (!s.entity_id.startsWith('sensor.') || !Array.isArray(s.attributes.trains)) return;
    ts = Math.max(ts, new Date(s.attributes.maj || s.last_updated).getTime());
    const name = routeName(s.attributes.friendly_name || s.entity_id);
    routes[name] = routes[name] || [];
    (s.attributes.passes || []).concat(s.attributes.trains).forEach(t => {
      const dep = dOf(t.depart);
      if (dep) routes[name].push({ dep: dep, a: toAttrs(t) });
    });
  });
  const names = Object.keys(routes).sort((x, y) => label(x).localeCompare(label(y), 'fr'));

  // Style par type de transport : couleur, icône et libellé court (train, TER, autocar…)
  const modeStyle = m => {
    const x = String(m || '').toLowerCase();
    if (/autocar|car\b|bus|route/.test(x)) return { ico: '🚌', col: '#d9731a', tint: 14, dash: true };
    if (/ter\b|\bter/.test(x)) return { ico: '🚆', col: '#6c3fa0', tint: 10 };
    if (/ouigo/.test(x)) return { ico: '🚄', col: '#e2007a', tint: 9 };
    if (/tgv|inoui|lyria|eurostar/.test(x)) return { ico: '🚄', col: '#8a1538', tint: 9 };
    if (/intercit|lunea|nuit/.test(x)) return { ico: '🚂', col: '#2e7d32', tint: 10 };
    if (/rer/.test(x)) return { ico: '🚈', col: '#d32f2f', tint: 9 };
    if (/transilien|train/.test(x)) return { ico: '🚆', col: '#00859b', tint: 8 };
    return { ico: '🚆', col: '#546e7a', tint: 8 };
  };
  const modeBg = (ms, base) => `color-mix(in srgb, ${ms.col} ${ms.tint}%, ${base})`;

  const describe = (t, dest) => {
    const a = t.a;
    const ms = modeStyle(a.commercial_mode);
    const delay = Number(a.delay_minutes) || 0;
    const late = delay > 0 || a.has_delay === true;
    const dp = split(a.departure_time);
    const ap = split(a.arrival_time);
    const bdp = split(a.base_departure_time);
    const bap = split(a.base_arrival_time);
    const warn = [];
    if (!noisy(a.journey_status)) warn.push(`Statut : ${esc(a.journey_status)}`);
    if (!noisy(a.disruption_effect)) warn.push(EFFECTS[String(a.disruption_effect).toUpperCase()] || esc(a.disruption_effect));
    if (!noisy(a.disruption_cause)) warn.push(`Cause : ${esc(a.disruption_cause)}`);
    if (ok(a.disruption_message)) warn.push(esc(a.disruption_message));
    const color = (delay >= 10 || warn.length) ? '#c62828' : (late ? '#EF662F' : '#00A88F');
    const cut = (base, real) => (late && base && base !== real)
      ? `<span style="text-decoration:line-through;color:#9e9e9e;font-weight:400;font-size:.65em">${base}</span> <span style="color:#c62828">${real}</span>`
      : real;
    const dep = `${dayLabel(dp.d)}${cut(bdp.t, dp.t)}`;
    const arr = `${dayLabel(ap.d) === dayLabel(dp.d) ? '' : dayLabel(ap.d)}${cut(bap.t, ap.t)}`;

    const c = [];
    const grey = ['#eceff1', '#37474f'];
    if (ok(a.commercial_mode)) c.push(chip(`${ms.ico} ${esc(a.commercial_mode)}`, ms.col, '#fff'));
    if (late) c.push(chip(`+${delay} min`, '#c62828', '#fff'));
    if (ok(a.train_num)) c.push(chip(`N° ${esc(a.train_num)}`, grey[0], grey[1]));
    if (ok(a.duration_minutes)) c.push(chip(`⏱ ${a.duration_minutes} min`, grey[0], grey[1]));
    const dn = ok(a.direction) ? String(a.direction).replace(/\s*\(.*$/, '') : '';
    const nd = norm(dn);
    const nt = norm(dest);
    if (nd && nt && nd.indexOf(nt) < 0 && nt.indexOf(nd) < 0) c.push(chip(`➜ Direction ${esc(dn)}`, '#e8eaf6', '#003d8f'));
    if (ok(a.platform)) c.push(chip(`Voie ${esc(a.platform)}`, '#fff8e1', '#8d6e00'));
    if (ok(a.arrival_platform)) c.push(chip(`Arrivée voie ${esc(a.arrival_platform)}`, '#fff8e1', '#8d6e00'));
    const fam = Array.from(new Set([a.train_family, a.train_type].filter(ok)));
    if (fam.length) c.push(chip(`🚆 ${esc(fam.join(' · '))}`, grey[0], grey[1]));
    if (ok(a.train_units)) c.push(chip(`${a.train_units} unité${Number(a.train_units) > 1 ? 's' : ''}`, grey[0], grey[1]));
    if (ok(a.train_cars)) c.push(chip(`${a.train_cars} voitures`, grey[0], grey[1]));
    if (ok(a.train_length)) {
      const tl = String(a.train_length);
      c.push(chip(/^\d+([.,]\d+)?$/.test(tl) ? `${tl} m` : `Train ${esc(tl.toLowerCase())}`, grey[0], grey[1]));
    }
    const comp = Array.isArray(a.train_composition) ? a.train_composition.join(', ') : a.train_composition;
    if (ok(comp)) c.push(chip(`Rame ${esc(comp)}`, grey[0], grey[1]));

    const warnHtml = warn.length
      ? `<div style="background:#fff3e0;border-left:4px solid #EF662F;border-radius:6px;padding:6px 10px;margin-top:8px;font-size:13px">⚠️ ${warn.join(' · ')}</div>`
      : '';
    // Arrêts intermédiaires : repliés, heure réelle (heure prévue barrée si elle change)
    let stopsHtml = '';
    const arrets = Array.isArray(a.intermediate_stops) ? a.intermediate_stops : [];
    if (arrets.length) {
      const hm = v => { const x = dOf(v); return x ? `${pad(x.getHours())}:${pad(x.getMinutes())}` : ''; };
      const rows = arrets.map(x => {
        const r = hm(x.heure), p = hm(x.prevue);
        const h = (p && p !== r) ? `<span style="text-decoration:line-through;color:#9e9e9e;font-weight:400">${p}</span> <span style="color:#c62828">${r}</span>` : r;
        return `<div style="display:flex;gap:10px;font-size:13px;padding:2px 4px"><span style="min-width:96px;font-weight:700">${h}</span><span>${esc(x.nom)}</span></div>`;
      }).join('');
      const k = `S${String(a.train_num || '')}${String(a.departure_time || '').replace(/[^0-9]/g, '')}`;
      stopsHtml = toggleBlock(k, `Voir les ${arrets.length} arrêt${arrets.length > 1 ? 's' : ''} intermédiaire${arrets.length > 1 ? 's' : ''}`, 'Masquer les arrêts', rows);
    }
    return { ms: ms, dep: dep, arr: arr, day: dp.d, color: color, chips: c.join(''), warnHtml: warnHtml + stopsHtml };
  };

  const SHOW = 3;
  const openMap = window.__sncfOpen || {};
  const stop = 'ontouchstart="event.stopPropagation()" ontouchend="event.stopPropagation()" onmousedown="event.stopPropagation()" onmouseup="event.stopPropagation()" onpointerdown="event.stopPropagation()" onpointerup="event.stopPropagation()"';
  const toggleBlock = (key, showTxt, hideTxt, inner) => {
    const isOpen = !!openMap[key];
    const js = `event.stopPropagation();var b=this.nextElementSibling;var o=b.style.display==='none';b.style.display=o?'block':'none';var s=this.children;s[0].style.display=o?'none':'inline';s[1].style.display=o?'inline':'none';s[2].style.transform=o?'rotate(180deg)':'none';window.__sncfOpen=window.__sncfOpen||{};window.__sncfOpen['${key}']=o;`;
    return `<div ${stop} onclick="${js}" role="button" style="cursor:pointer;display:flex;align-items:center;justify-content:center;gap:8px;background:#e8eaf6;color:#003d8f;border-radius:8px;padding:10px 12px;margin:8px 0 4px;font-weight:700;font-size:13px;user-select:none;-webkit-tap-highlight-color:transparent">`
      + `<span style="display:${isOpen ? 'none' : 'inline'}">${showTxt}</span>`
      + `<span style="display:${isOpen ? 'inline' : 'none'}">${hideTxt}</span>`
      + `<span style="display:inline-block;transition:transform .2s;transform:${isOpen ? 'rotate(180deg)' : 'none'}">▾</span></div>`
      + `<div style="display:${isOpen ? 'block' : 'none'}">${inner}</div>`;
  };

  const f = 'font-family:Arial,Helvetica,sans-serif;';
  const upd = ts ? new Date(ts).toLocaleString('fr-FR', { timeZone: 'Europe/Paris', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }).replace(',', ' à') : '--';
  const todayHol = holidayOf(todayStr);
  const todayChip = todayHol ? `Férié · ${esc(todayHol)}` : (isWE(todayStr) ? 'Week-end' : 'Semaine');
  const todayTxt = dateOf(todayStr).toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'Europe/Paris' });

  let out = `<div style="${f}padding:12px 16px 16px;color:#1d1d1b">`;
  out += `<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:6px"><span style="font-weight:700;font-size:15px">📅 ${todayTxt.charAt(0).toUpperCase() + todayTxt.slice(1)}</span>${chip(todayChip, isOff(todayStr) ? '#EF662F' : '#003d8f', '#fff')}</div>`;
  out += `<div style="font-size:12px;color:#6b6b6b;margin-bottom:6px">Trains en route et prochains départs · données SNCF (api.sncf.com, via Composteur) · données du ${upd}</div>`;

  if (names.length === 0) {
    out += `<div style="background:#fff3e0;border-left:5px solid #EF662F;border-radius:6px;padding:12px;font-weight:700">Aucun trajet Composteur trouvé : ajoute un trajet dans l'intégration</div>`;
  }
  names.forEach(n => {
    const lab = label(n);
    const parts = lab.split('→');
    const origin = (parts[0] || '').trim();
    const dest = (parts[1] || '').trim();
    const key = n.replace(/[^A-Za-z0-9]/g, '');

    const all = routes[n].slice().sort((x, y) => x.dep - y.dep);
    const upcoming = all.filter(t => t.dep.getTime() >= now.getTime());
    const enRoute = [];
    const arrived = [];
    all.filter(t => t.dep.getTime() < now.getTime()).forEach(t => {
      t.arr = arrOf(t);
      if (t.arr && t.arr.getTime() > now.getTime()) enRoute.push(t);
      else if (!t.arr || t.arr.getTime() >= now.getTime() - KEEP_ARRIVED_H * 36e5) arrived.push(t);
    });

    out += `<div style="display:flex;align-items:center;gap:10px;background:#003d8f;color:#fff;border-radius:6px;padding:8px 12px;margin:14px 0 5px;font-weight:700;font-size:15px"><span style="flex:1;min-width:0">🚉 ${esc(lab)}</span>`
      + (enRoute.length ? `<span style="flex-shrink:0;background:#00A88F;color:#fff;border-radius:10px;padding:0 9px;font-size:12px">🚆 ${enRoute.length} en route</span>` : '')
      + `<span style="flex-shrink:0;background:#fff;color:#003d8f;border-radius:10px;padding:0 10px;font-size:13px">${upcoming.length}</span></div>`;

    // Trains déjà arrivés (repliés)
    if (arrived.length) {
      const rows = arrived.map(t => {
        const a = t.a;
        const dp = split(a.departure_time);
        const ap = split(a.arrival_time);
        const dl = Number(a.delay_minutes) || 0;
        const info = [t.arr ? `✔ Arrivé à ${ap.t}` : 'Parti'];
        if (dl > 0) info.push(`+${dl} min`);
        if (ok(a.train_num)) info.push(`N° ${esc(a.train_num)}`);
        const ms = modeStyle(a.commercial_mode);
        if (ok(a.commercial_mode)) info.push(`${ms.ico} ${esc(a.commercial_mode)}`);
        return `<div style="background:${modeBg(ms, '#fafafa')};border-left:4px ${ms.dash ? 'dashed' : 'solid'} ${ms.col};opacity:.8;border-radius:6px;padding:6px 10px;margin:4px 0 4px 6px;display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap"><div style="font-size:14px;font-weight:700;color:#78909c">${dp.t}<span style="font-weight:400"> → ${ap.t}</span></div><div style="font-size:12px;color:#78909c">${info.join(' · ')}</div></div>`;
      }).join('');
      const plural = arrived.length > 1;
      out += toggleBlock(key + 'A', `Voir ${plural ? 'les ' + arrived.length + ' trains déjà arrivés' : 'le train déjà arrivé'}`, `Masquer ${plural ? 'les ' + arrived.length + ' trains arrivés' : 'le train arrivé'}`, rows);
    }

    // Trains en route avec progression
    enRoute.forEach(t => {
      const d = describe(t, dest);
      const total = t.arr - t.dep;
      const pct = Math.max(0, Math.min(100, Math.round((now - t.dep) / total * 100)));
      const ago = Math.max(0, Math.round((now - t.dep) / 60000));
      let r = `<div style="background:${modeBg(d.ms, '#f6f6f6')};border-left:6px ${d.ms.dash ? 'dashed' : 'solid'} ${d.ms.col};border-radius:8px;padding:10px 12px;margin:6px 0">`;
      r += `<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap">`;
      r += `<div style="font-size:20px;font-weight:700;color:#003d8f">${d.dep}<span style="font-size:14px;color:#6b6b6b;font-weight:400"> → ${d.arr}</span></div>`;
      r += `<span style="background:${d.color};color:#fff;border-radius:12px;padding:2px 11px;font-weight:700;font-size:13px">arrive ${until(t.arr)}</span></div>`;
      r += `<div style="position:relative;height:22px;margin:10px 12px 4px">`;
      r += `<div style="position:absolute;top:9px;left:0;right:0;height:4px;background:#d9dee8;border-radius:2px"></div>`;
      r += `<div style="position:absolute;top:9px;left:0;width:${pct}%;height:4px;background:${d.ms.col};border-radius:2px"></div>`;
      r += `<div style="position:absolute;top:3px;left:${pct}%;transform:translateX(-50%);font-size:16px;line-height:16px">${d.ms.ico}</div></div>`;
      r += `<div style="display:flex;justify-content:space-between;gap:8px;font-size:11px;color:#6b6b6b"><span>${esc(origin)}</span><span style="font-weight:700;color:${d.color}">${pct} %</span><span style="text-align:right">${esc(dest)}</span></div>`;
      r += `<div style="font-size:12px;color:#6b6b6b;margin:6px 0">Parti il y a ${ago} min · progression estimée d'après les horaires</div>`;
      r += `<div style="display:flex;flex-wrap:wrap;gap:6px">${d.chips}</div>${d.warnHtml}</div>`;
      out += r;
    });

    // Prochains départs
    if (!upcoming.length) {
      out += `<div style="font-size:13px;color:#6b6b6b;padding:6px 4px">Aucun départ à venir dans les données actuelles</div>`;
      return;
    }
    const refDay = split(upcoming[0].a.departure_time).d;
    const renderTrain = (t, i) => {
      const d = describe(t, dest);
      const otherDay = d.day !== refDay;
      let r = '';
      if (i === 0) {
        r += `<div style="background:${modeBg(d.ms, '#f6f6f6')};border-left:6px ${d.ms.dash ? 'dashed' : 'solid'} ${d.ms.col};border-radius:8px;padding:10px 12px;margin:6px 0">`;
        r += `<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap">`;
        r += `<div style="font-size:24px;font-weight:700;color:#003d8f">${d.dep}<span style="font-size:15px;color:#6b6b6b;font-weight:400"> → ${d.arr}</span></div>`;
        r += `<span style="background:${d.color};color:#fff;border-radius:12px;padding:2px 11px;font-weight:700;font-size:13px">${until(t.dep)}</span></div>`;
        r += `<div style="font-size:12px;color:#6b6b6b;margin:2px 0 8px">Prochain départ</div>`;
        r += `<div style="display:flex;flex-wrap:wrap;gap:6px">${d.chips}</div>${d.warnHtml}</div>`;
      } else {
        r += `<div style="background:${otherDay ? '#e3f2fd' : modeBg(d.ms, '#fafafa')};border-left:5px ${d.ms.dash ? 'dashed' : 'solid'} ${d.ms.col};border-radius:6px;padding:7px 10px;margin:5px 0 5px 6px">`;
        r += `<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap"><div style="font-size:16px;font-weight:700;color:#003d8f">${d.dep}<span style="font-size:13px;color:#6b6b6b;font-weight:400"> → ${d.arr}</span></div><span style="font-size:12px;color:#6b6b6b">${until(t.dep)}</span></div>`;
        r += `<div style="display:flex;flex-wrap:wrap;gap:5px;margin-top:5px">${d.chips}</div>${d.warnHtml}</div>`;
      }
      return r;
    };

    upcoming.slice(0, SHOW).forEach((t, i) => { out += renderTrain(t, i); });
    const rest = upcoming.slice(SHOW);
    if (rest.length) {
      const last = split(rest[rest.length - 1].a.departure_time);
      const what = rest.length > 1 ? `les ${rest.length} autres trains` : "l'autre train";
      const inner = rest.map((t, i) => renderTrain(t, SHOW + i)).join('');
      out += toggleBlock(key, `Voir ${what} · jusqu'à ${dayLabel(last.d)}${last.t}`, `Masquer ${what}`, inner);
    }
  });
  out += `</div>`;

  if (names.length > 0) {
    window.__sncfTrainsCache = out;
  } else if (window.__sncfTrainsCache) {
    out = `<div style="${f}background:#fff3e0;color:#8d4b00;font-size:13px;font-weight:700;padding:8px 16px">⏳ Actualisation en cours…</div>` + window.__sncfTrainsCache;
  }
  return themed(out);
}

class ComposteurTrainsCard extends HabilleeCard {
  couleur() { return "#00A88F"; }
  titreDefaut() { return "🚆 Trains Dreux ⇄ Paris"; }
  surveille() { return capteursDe(this._hass, "sncf", "trains"); }
  tuiles() {
    return bandeau1(this._tuile("sncf", "#6c3fa0", "rgba(108,63,160,.16)", "🚆", "Actualiser les trajets", "Composteur · API SNCF", true));
  }
  contenu() { return trainsHtml(this._hass, this._config); }
  static getConfigElement() { return document.createElement("composteur-trains-card-editor"); }
  static getStubConfig() { return {}; }
}
class TrainsEditor extends CompEditor {
  static get schema() {
    return [{ name: "title", selector: { text: {} } }];
  }
}

/* --- Travaux et déviations (ex « InfoTrafic General ») --- */

function traficHtml(hass, cfg) {
  // ── Charte graphique : adaptation au mode clair / sombre de Home Assistant ──
  const DARK_MODE = !!(hass.themes && hass.themes.darkMode);
  const THEME_MAP = [
    ['background:#fff;color:#003d8f', '§PILL§'],
    ['background:#fff;border:1px solid #cfd8dc', 'background:transparent;border:1px solid rgba(255,255,255,.22)'],
    ['font-weight:700;color:#CE0033">VOIE', '§VOIE§'],
    ["'#ffffff':'#CE0033'", "'#ffffff':'#ff6b86'"],
    ['color:#CE0033', 'color:#ff6b86'],
    ['#1d1d1b', '#e8e8e8'],
    ['#6b6b6b', '#a8b0b7'],
    ['#8a8a8a', '#8f989f'],
    ['#37474f', '#d5dde2'],
    ['#eceff1', 'rgba(255,255,255,.12)'],
    ['#f1f1f1', 'rgba(255,255,255,.12)'],
    ['#e8eaf6', 'rgba(138,180,248,.18)'],
    ['color:#003d8f', 'color:#8ab4f8'],
    ['#f6f6f6', 'rgba(255,255,255,.06)'],
    ['#fafafa', 'rgba(255,255,255,.06)'],
    ['#e3f2fd', 'rgba(100,181,246,.18)'],
    ['#e0e0e0', 'rgba(255,255,255,.16)'],
    ['#cfd8dc', 'rgba(255,255,255,.22)'],
    ['#fff3e0', 'rgba(239,102,47,.16)'],
    ['#8d4b00', '#ffb68a'],
    ['#fdecea', 'rgba(198,40,40,.22)'],
    ['#8e1b1b', '#ff9e9e'],
    ['#fff8e1', 'rgba(224,168,0,.18)'],
    ['#6b4e00', '#ffd466'],
    ['#8d6e00', '#ffd466'],
    ['#e6f6f3', 'rgba(0,168,143,.16)'],
    ['#00614f', '#6fe3cf'],
    ['§PILL§', 'background:#fff;color:#003d8f'],
    ['§VOIE§', 'font-weight:700;color:#CE0033">VOIE']
  ];
  const themed = str => DARK_MODE ? THEME_MAP.reduce((h, p) => h.split(p[0]).join(p[1]), str) : str;

  const pad = n => String(n).padStart(2, '0');
  const esc = v => String(v == null ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;');
  const parse = s => {
    const m = (s || '').match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})$/);
    return m ? new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]) : null;
  };
  const now = new Date();
  const dmy = t => `${pad(t.getDate())}/${pad(t.getMonth() + 1)}` + (t.getFullYear() !== now.getFullYear() ? '/' + t.getFullYear() : '');
  const hm = t => `${pad(t.getHours())}:${pad(t.getMinutes())}`;
  const cap = x => x ? x.charAt(0).toUpperCase() + x.slice(1) : '';
  const tok = x => String(x).toLowerCase().split(/[\s,]+/).filter(Boolean);
  const f = 'font-family:Arial,Helvetica,sans-serif;';
  const UPCOMING_DAYS = 30;
  const ICON = t => /bus/i.test(t) ? '🚌' : (/m[ée]tro/i.test(t) ? '🚇' : (/tram/i.test(t) ? '🚊' : (/val|orly/i.test(t) ? '🚈' : '🚆')));

  // Données : capteurs « Info trafic » de Composteur, mis sous la forme que lit la carte
  const stripIso = v => v ? String(v).replace(/[-:]/g, '') : '';
  const SEV = {
    BLOCKING: { name: 'bloquante', effect: 'NO_SERVICE', color: '#c62828' },
    DISTURBED: { name: 'perturbée', effect: 'SIGNIFICANT_DELAYS', color: '#EF662F' },
    INFORMATION: { name: 'information', effect: 'OTHER_EFFECT', color: '#4a7fc1' }
  };
  const msgData = s => {
    const a = s.attributes;
    if (a.source !== 'idfm_trafic' || !Array.isArray(a.perturbations)) return null;
    const disruptions = a.perturbations.map(p => ({
      tags: p.tags || [],
      cause: /travaux|works/i.test(String(p.cause)) ? 'travaux' : 'perturbation',
      severity: SEV[p.severite] || SEV.DISTURBED,
      application_periods: (Array.isArray(p.periodes) && p.periodes.length ? p.periodes : [{ debut: p.debut, fin: p.fin }]).map(q => ({ begin: stripIso(q.debut), end: stripIso(q.fin) })),
      updated_at: stripIso(p.maj),
      messages: [{ text: p.titre || '', channel: { types: ['title'] } }, { text: p.message || '', channel: { types: ['web'] } }],
      impacted_objects: (p.arrets || []).map(n => ({ pt_object: { id: n, name: n } }))
    }));
    const line = {
      code: a.code || '', name: a.ligne || '',
      color: String(a.couleur || '').replace('#', ''), text_color: String(a.couleur_texte || '').replace('#', ''),
      network: { name: a.reseau || '' }, commercial_mode: { name: a.type_ligne || '' }
    };
    const maj = a.maj ? new Date(a.maj) : null;
    return { a: { disruptions: disruptions, line_type: a.type_ligne || '', line_reports: [{ line: line }], friendly_name: a.friendly_name }, stale: a.memorise && maj && !isNaN(maj) ? maj : null };
  };

  // Mémoire des noms de ligne pour les capteurs sans cache
  window.__msgLabel = window.__msgLabel || {};

  // Calendrier : jours concernés par les périodes (une nuit qui finit avant 6 h ne compte pas le lendemain)
  const MOIS = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'];
  const dayKey = t => t.getFullYear() * 10000 + (t.getMonth() + 1) * 100 + t.getDate();
  // Par jour : minutes de nuit (0-6 h et 18-24 h), minutes de journée (6-18 h) et plages horaires
  const hmTxt = (h, m) => h >= 24 ? 'minuit' : `${h}h${m ? pad(m) : ''}`;
  const workDays = periods => {
    const set = new Map();
    const add = (t, from, to, ivB, ivE) => {
      const k = dayKey(t);
      const e = set.get(k) || { date: new Date(t.getFullYear(), t.getMonth(), t.getDate()), night: 0, day: 0, ivs: [] };
      for (let m = from; m < to; m++) {
        const h = Math.floor(m / 60);
        if (h >= 6 && h < 18) e.day++; else e.night++;
      }
      e.ivs.push(`${hmTxt(Math.floor(ivB / 60), ivB % 60)} → ${hmTxt(Math.floor(ivE / 60), ivE % 60)}`);
      set.set(k, e);
    };
    periods.forEach(q => {
      const dayOf = t => new Date(t.getFullYear(), t.getMonth(), t.getDate());
      const startDay = dayOf(q.b), last = dayOf(q.e);
      const mins = t => t.getHours() * 60 + t.getMinutes();
      const nextDay = new Date(startDay.getFullYear(), startDay.getMonth(), startDay.getDate() + 1);
      if (+last === +nextDay && q.e.getHours() < 6) {
        // une nuit : comptée sur le jour de départ
        add(startDay, mins(q.b), 1440, mins(q.b), mins(q.e));
        const e = set.get(dayKey(startDay));
        e.night += mins(q.e);
        return;
      }
      for (let t = startDay; t <= last; t = new Date(t.getFullYear(), t.getMonth(), t.getDate() + 1)) {
        const from = +t === +startDay ? mins(q.b) : 0;
        const to = +t === +last ? mins(q.e) : 1440;
        if (to <= from) continue;
        add(t, from, to, from, to);
      }
    });
    set.forEach(e => {
      const total = e.night + e.day;
      e.kind = total >= 20 * 60 ? 'full' : (e.day === 0 ? 'night' : (e.night === 0 ? 'day' : (e.night > e.day ? 'night' : 'day')));
    });
    return set;
  };
  const calHtml = (days, color) => {
    const entries = [...days.values()].sort((x, y) => x.date - y.date);
    const list = entries.map(e => e.date);
    const we = list.filter(t => t.getDay() === 0 || t.getDay() === 6).length;
    const mois = [];
    list.forEach(t => { const k = t.getFullYear() * 12 + t.getMonth(); if (mois.indexOf(k) < 0) mois.push(k); });
    const shown = mois.slice(0, 2);
    const cs = shown.length > 1 ? 20 : 26;
    const todayKey = dayKey(now);
    const grid = k => {
      const y = Math.floor(k / 12), m = k % 12;
      const off = (new Date(y, m, 1).getDay() + 6) % 7;
      const n = new Date(y, m + 1, 0).getDate();
      let h = `<div style="flex:0 0 auto"><div style="font-size:12px;font-weight:700;color:#6b6b6b;margin:2px 0 3px">${MOIS[m].charAt(0).toUpperCase() + MOIS[m].slice(1)} ${y}</div>`
        + `<div style="display:grid;grid-template-columns:repeat(7,${cs}px);gap:2px">`;
      'LMMJVSD'.split('').forEach((l, i) => { h += `<i style="font-style:normal;height:14px;font-size:10px;font-weight:700;text-align:center;color:${i > 4 ? '#1d1d1b' : '#6b6b6b'}">${l}</i>`; });
      for (let i = 0; i < off; i++) h += '<i></i>';
      for (let d = 1; d <= n; d++) {
        const t = new Date(y, m, d), key = dayKey(t);
        const wk = t.getDay() === 0 || t.getDay() === 6, ent = days.get(key), on = !!ent;
        let bg = wk ? 'background:#e0e0e0;' : '';
        if (on && ent.kind === 'full') bg = `background:${color};color:#fff;font-weight:700;`;
        else if (on && ent.kind === 'night') bg = `background:repeating-linear-gradient(135deg,${color},${color} 3px,color-mix(in srgb,${color} 30%,transparent) 3px,color-mix(in srgb,${color} 30%,transparent) 6px);color:#fff;font-weight:700;text-shadow:0 0 3px rgba(0,0,0,.65);`;
        else if (on) bg = `background:linear-gradient(${color},${color}) center/100% 50% no-repeat,color-mix(in srgb,${color} 22%,transparent);color:#fff;font-weight:700;text-shadow:0 0 3px rgba(0,0,0,.5);`;
        const td = key === todayKey ? 'outline:2px solid #1d1d1b;outline-offset:-2px;' : '';
        h += `<i style="font-style:normal;height:${cs}px;display:flex;align-items:center;justify-content:center;font-size:11px;border-radius:5px;${bg}${td}">${d}</i>`;
      }
      return h + '</div></div>';
    };
    const common = k => { const c = {}; entries.filter(e => e.kind === k).forEach(e => { const v = e.ivs[0]; c[v] = (c[v] || 0) + 1; }); return Object.keys(c).sort((x, y) => c[y] - c[x])[0]; };
    const kinds = ['full', 'night', 'day'].filter(k => entries.some(e => e.kind === k));
    const partial = kinds.some(k => k !== 'full');
    const horaire = kinds.map(k => k === 'full' ? (kinds.length > 1 ? 'Journée entière' : 'Toute la journée') : (k === 'night' ? '🌙 ' : '☀️ ') + common(k)).join(' · ');
    let h = `<div style="display:flex;flex-wrap:wrap;gap:5px;font-size:12px;margin:8px 0 4px">`
      + `<span style="background:${color};color:#fff;border-radius:10px;padding:1px 9px;font-weight:700">${horaire}</span>`
      + `<span style="background:#e8eaf6;color:#003d8f;border-radius:10px;padding:1px 9px;font-weight:700">${list.length - we} j semaine</span>`
      + `<span style="background:${we ? color : '#e8eaf6'};color:${we ? '#fff' : '#003d8f'};border-radius:10px;padding:1px 9px;font-weight:700">${we} j week-end</span></div>`;
    h += `<div style="display:flex;gap:14px;justify-content:center;flex-wrap:wrap">${shown.map(grid).join('')}</div>`;
    if (partial) {
      h += `<div style="font-size:11px;color:#6b6b6b;margin-top:6px;text-align:center">plein = toute la journée · rayé = nuit / soir · demi-case = en journée</div>`;
    }
    if (mois.length > shown.length) {
      h += `<div style="font-size:12px;color:#6b6b6b;margin-top:4px;text-align:center">puis ${mois.slice(2).map(k => MOIS[k % 12]).join(', ')}…</div>`;
    }
    return h;
  };

  const groups = {};
  const calm = [];
  const limited = [];
  const staleList = [];
  const seen = new Set();
  let ts = 0;
  let nSensors = 0;
  Object.values(hass.states).forEach(s => {
    if (!s.entity_id.startsWith('sensor.')) return;
    const md = msgData(s);
    if (!md) {
      if (String(s.state) === 'RATE_LIMIT' && /^Messages /.test(s.attributes.friendly_name || '')) {
        limited.push(esc(window.__msgLabel[s.entity_id] || String(s.attributes.friendly_name).replace(/^Messages /, '')));
      }
      return;
    }
    const a = md.a;
    nSensors++;
    if (!md.stale) ts = Math.max(ts, new Date(s.last_updated).getTime());
    const l = ((a.line_reports || [])[0] || {}).line || {};
    const type = String(a.line_type || (l.commercial_mode || {}).name || '');
    const code = String(l.code || l.name || '');
    const lname = String(l.name || '');
    const named = lname && lname.toLowerCase() !== code.toLowerCase() && lname.toLowerCase() !== type.toLowerCase();
    const tt = tok(type);
    const same = !code || tok(code).every(w => tt.indexOf(w) >= 0);
    const label = named ? lname : (same ? type : `${type} ${code}`);
    window.__msgLabel[s.entity_id] = label;
    const line = {
      key: s.entity_id,
      code: code,
      type: type,
      label: label,
      network: (l.network || {}).name || '',
      stale: md.stale,
      bg: l.color ? '#' + l.color : '#003d8f',
      fg: l.text_color ? '#' + l.text_color : '#ffffff'
    };
    let count = 0;
    a.disruptions.forEach(d => {
      if ((d.tags || []).includes('Ascenseur')) return;
      const periods = (d.application_periods || []).map(q => ({ b: parse(q.begin), e: parse(q.end) }))
        .filter(q => q.b && q.e && q.e >= now).sort((x, y) => x.b - y.b);
      if (!periods.length) return;
      const b = periods[0].b;
      const e = periods.reduce((m, q) => q.e > m ? q.e : m, periods[0].e);
      const upcoming = b > now;
      if (upcoming && (b - now) > UPCOMING_DAYS * 864e5) return;
      const msgs = d.messages || [];
      const pick = t => (msgs.find(m => (m.channel.types || []).includes(t)) || {}).text || '';
      const rawTitle = pick('title').replace(/\u00a0/g, ' ');
      let body = pick('web').replace(/<\/p>/gi, '\n').replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '').replace(/\u00a0/g, ' ').replace(/\n\s*\n+/g, '\n').trim();
      if (rawTitle && body.startsWith(rawTitle)) body = body.slice(rawTitle.length).trim();
      const key = rawTitle + '|' + body;
      if (seen.has(key)) return;
      seen.add(key);
      const stops = [];
      (d.impacted_objects || []).forEach(o => {
        const n = (o.pt_object || {}).name;
        if (n && stops.indexOf(n) < 0) stops.push(n);
      });
      groups[line.key] = groups[line.key] || { line: line, rows: [] };
      groups[line.key].rows.push({
        d: d, b: b, e: e, upcoming: upcoming, periods: periods,
        title: esc(rawTitle), body: esc(body), stops: stops,
        upd: parse(d.updated_at)
      });
      count++;
    });
    if (md.stale) staleList.push(`${esc(label)} (${hm(md.stale)})`);
    else if (count === 0) calm.push(esc(label));
  });

  // Une ligne dont le nom figure parmi les capteurs bloqués n'est jamais déclarée « rien à signaler »
  const limitedSet = new Set(limited);
  const calmShown = calm.filter(n => !limitedSet.has(n));

  const gl = Object.values(groups).sort((x, y) => x.line.label.localeCompare(y.line.label, 'fr'));
  const dup = {};
  gl.forEach(g => { dup[g.line.label] = (dup[g.line.label] || 0) + 1; });
  const total = gl.reduce((n, g) => n + g.rows.length, 0);
  const hhmm = ts ? hm(new Date(ts)) : '--:--';

  let out = `<div style="${f}padding:12px 16px 16px;color:#1d1d1b">`;
  out += `<div style="font-size:12px;color:#6b6b6b;margin-bottom:12px">En cours ou prévus sous ${UPCOMING_DAYS} jours, par ligne suivie · mis à jour à ${hhmm}</div>`;

  if (nSensors === 0) {
    out += `<div style="background:#fff3e0;border-left:5px solid #EF662F;border-radius:6px;padding:12px;font-weight:700">Aucune ligne Composteur trouvée : ajoute une ligne dans l'intégration</div>`;
  } else if (total === 0) {
    out += `<div style="background:#e6f6f3;border-left:5px solid #00A88F;border-radius:6px;padding:12px;font-weight:700;color:#00614f">✅ Aucun travaux ni déviation en cours ou prévu sur les lignes interrogées</div>`;
  } else {
    out += `<div style="font-weight:700;font-size:15px;margin-bottom:4px"><span style="background:#EF662F;color:#fff;border-radius:12px;padding:2px 11px;margin-right:8px">${total}</span>au total sur ${gl.length} ligne${gl.length > 1 ? 's' : ''}</div>`;
    gl.forEach(g => {
      const ln = g.line;
      const title = (dup[ln.label] > 1 && ln.code) ? `${ln.label} · ${ln.code}` : ln.label;
      g.rows.sort((x, y) => (x.upcoming - y.upcoming) || (x.upcoming ? x.b - y.b : x.e - y.e));
      out += `<div style="display:flex;align-items:center;gap:10px;background:#003d8f;color:#fff;border-radius:6px;padding:8px 12px;margin:14px 0 5px;font-weight:700;font-size:15px">`
        + `<span style="flex-shrink:0;background:${ln.bg};color:${ln.fg};border-radius:6px;padding:0 8px;line-height:22px;font-size:13px">${ICON(ln.type)} ${esc(ln.code || ln.type)}</span>`
        + `<span style="flex:1;min-width:0;white-space:normal;overflow-wrap:anywhere">${esc(title)}${ln.network ? `<span style="font-weight:400;font-size:12px;opacity:.85"> · ${esc(ln.network)}</span>` : ''}</span>`
        + (ln.stale ? `<span style="flex-shrink:0;background:#e0a800;color:#fff;border-radius:10px;padding:0 8px;font-size:11px">⏳ ${hm(ln.stale)}</span>` : '')
        + `<span style="flex-shrink:0;background:#fff;color:#003d8f;border-radius:10px;padding:0 10px;font-size:13px">${g.rows.length}</span></div>`;
      g.rows.forEach(r => {
        const sev = r.d.severity || {};
        const border = sev.color || (sev.effect === 'NO_SERVICE' ? '#c62828' : '#EF662F');
        const kind = r.d.cause === 'travaux' ? '🚧 Travaux' : '⚠️ Perturbation';
        const left = Math.ceil((r.e - now) / 864e5);
        const when = r.upcoming
          ? `Débute dans ${Math.max(1, Math.ceil((r.b - now) / 864e5))} j`
          : (left <= 0 ? "se termine aujourd'hui" : `reste ${left} j`);
        const pct = Math.max(2, Math.min(100, Math.round((now - r.b) / (r.e - r.b) * 100)));
        out += `<div style="background:#f6f6f6;border-left:5px solid ${border};border-radius:6px;padding:10px;margin:8px 0">`;
        out += `<div style="font-weight:700;font-size:14px;overflow-wrap:anywhere">${r.title || 'Information'}</div>`;
        out += `<div style="display:flex;flex-wrap:wrap;gap:6px;margin:8px 0;font-size:12px">`;
        out += `<span style="background:#e8eaf6;color:#003d8f;border-radius:10px;padding:1px 9px;font-weight:700">${kind}</span>`;
        out += `<span style="background:${border};color:#fff;border-radius:10px;padding:1px 9px;font-weight:700">${esc(cap(sev.name || ''))}</span>`;
        if (r.upcoming) out += `<span style="background:#003d8f;color:#fff;border-radius:10px;padding:1px 9px;font-weight:700">Prévu</span>`;
        out += `</div>`;
        out += calHtml(workDays(r.periods), border);
        if (r.body) out += `<div style="font-size:13px;white-space:pre-line;overflow-wrap:anywhere;margin-top:8px">${r.body}</div>`;
        if (r.stops.length) {
          out += `<div style="display:flex;flex-wrap:wrap;gap:5px;margin-top:8px">`
            + r.stops.slice(0, 6).map(n => `<span style="background:#fff;border:1px solid #cfd8dc;color:#37474f;border-radius:10px;padding:0 8px;font-size:12px">📍 ${esc(n)}</span>`).join('')
            + (r.stops.length > 6 ? `<span style="font-size:12px;color:#6b6b6b;padding:0 4px">+${r.stops.length - 6}</span>` : '')
            + `</div>`;
        }
        out += `<div style="margin-top:8px;font-size:12px;color:#6b6b6b">Du ${dmy(r.b)} au ${dmy(r.e)}${r.periods.length > 1 ? ` · ${r.periods.length} périodes` : ''} · <b>${when}</b>${r.upd ? ` · mis à jour le ${dmy(r.upd)} à ${hm(r.upd)}` : ''}</div>`;
        if (!r.upcoming) {
          out += `<div style="background:#e0e0e0;border-radius:4px;height:6px;overflow:hidden;margin-top:4px"><div style="width:${pct}%;height:6px;background:${border}"></div></div>`;
        }
        out += `</div>`;
      });
    });
  }
  if (calmShown.length) {
    out += `<div style="font-size:12px;color:#6b6b6b;margin-top:14px;overflow-wrap:anywhere">✅ Rien à signaler sur : ${calmShown.join(', ')}</div>`;
  }
  if (staleList.length) {
    out += `<div style="background:#fff8e1;border-left:5px solid #e0a800;border-radius:6px;padding:8px 12px;margin-top:10px;font-size:12px;color:#6b4e00;overflow-wrap:anywhere">⏳ Dernières données connues affichées pour ${staleList.join(', ')} (limite de requêtes 429 ou actualisation en cours). Elles peuvent être périmées.</div>`;
  }
  if (limited.length) {
    out += `<div style="background:#fdecea;border-left:5px solid #c62828;border-radius:6px;padding:8px 12px;margin-top:10px;font-size:12px;color:#8e1b1b;overflow-wrap:anywhere">⛔ Limite de requêtes (429) : aucune information pour ${limited.length} ligne${limited.length > 1 ? 's' : ''} (${limited.join(', ')}). Leurs travaux éventuels ne sont pas affichés.</div>`;
  }
  out += `</div>`;

  if (nSensors > 0) {
    window.__cacheTrav = out;
  } else if (window.__cacheTrav) {
    out = `<div style="${f}background:#fff3e0;color:#8d4b00;font-size:13px;font-weight:700;padding:8px 16px">⏳ Actualisation en cours…</div>` + window.__cacheTrav;
  }
  return themed(out);
}

class ComposteurTravauxCard extends HabilleeCard {
  couleur() { return "#00A88F"; }
  titreDefaut() { return "🚧 Travaux et déviations"; }
  sourceBouton() { return "idfm_trafic"; }
  surveille() { return capteursDe(this._hass, "idfm_trafic", "perturbations"); }
  contenu() { return traficHtml(this._hass, this._config); }
  static getConfigElement() { return document.createElement("composteur-travaux-card-editor"); }
  static getStubConfig() { return {}; }
}
class TravauxEditor extends CompEditor {
  static get schema() {
    return [{ name: "title", selector: { text: {} } }];
  }
}

/* --- Ascenseurs en panne, et leur ancienneté (ex vue « Ascenseurs ») --- */

function ascenseursHtml(hass, cfg) {
  // ── Charte graphique : adaptation au mode clair / sombre de Home Assistant ──
  const DARK_MODE = !!(hass.themes && hass.themes.darkMode);
  const THEME_MAP = [
    ['background:#fff;color:#003d8f', '§PILL§'],
    ['background:#fff;border:1px solid #cfd8dc', 'background:transparent;border:1px solid rgba(255,255,255,.22)'],
    ['font-weight:700;color:#CE0033">VOIE', '§VOIE§'],
    ["'#ffffff':'#CE0033'", "'#ffffff':'#ff6b86'"],
    ['color:#CE0033', 'color:#ff6b86'],
    ['#1d1d1b', '#e8e8e8'],
    ['#6b6b6b', '#a8b0b7'],
    ['#8a8a8a', '#8f989f'],
    ['#37474f', '#d5dde2'],
    ['#eceff1', 'rgba(255,255,255,.12)'],
    ['#f1f1f1', 'rgba(255,255,255,.12)'],
    ['#e8eaf6', 'rgba(138,180,248,.18)'],
    ['color:#003d8f', 'color:#8ab4f8'],
    ['#f6f6f6', 'rgba(255,255,255,.06)'],
    ['#fafafa', 'rgba(255,255,255,.06)'],
    ['#e3f2fd', 'rgba(100,181,246,.18)'],
    ['#e0e0e0', 'rgba(255,255,255,.16)'],
    ['#cfd8dc', 'rgba(255,255,255,.22)'],
    ['#fff3e0', 'rgba(239,102,47,.16)'],
    ['#8d4b00', '#ffb68a'],
    ['#fdecea', 'rgba(198,40,40,.22)'],
    ['#8e1b1b', '#ff9e9e'],
    ['#fff8e1', 'rgba(224,168,0,.18)'],
    ['#6b4e00', '#ffd466'],
    ['#8d6e00', '#ffd466'],
    ['#e6f6f3', 'rgba(0,168,143,.16)'],
    ['#00614f', '#6fe3cf'],
    ['§PILL§', 'background:#fff;color:#003d8f'],
    ['§VOIE§', 'font-weight:700;color:#CE0033">VOIE']
  ];
  const themed = str => DARK_MODE ? THEME_MAP.reduce((h, p) => h.split(p[0]).join(p[1]), str) : str;

  const pad = n => String(n).padStart(2, '0');
  const esc = v => String(v == null ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;');
  const parse = s => {
    const m = (s || '').match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})$/);
    return m ? new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]) : null;
  };
  const now = new Date();
  const today = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  const hm = t => `${pad(t.getHours())}:${pad(t.getMinutes())}`;
  const f = 'font-family:Arial,Helvetica,sans-serif;';
  const stop = 'ontouchstart="event.stopPropagation()" ontouchend="event.stopPropagation()" onmousedown="event.stopPropagation()" onmouseup="event.stopPropagation()" onpointerdown="event.stopPropagation()" onpointerup="event.stopPropagation()"';
  const lineChip = l => `<span style="background:${l.bg};color:${l.fg};border-radius:6px;padding:0 6px;font-weight:700;font-size:11px;line-height:18px;white-space:nowrap">${esc(l.code)}</span>`;
  const srcOf = r => /^GARES_CONNEXIONS/i.test(r || '') ? 'Gares & Connexions' : (/RATP/i.test(r || '') ? 'RATP' : (/SNCF/i.test(r || '') ? 'SNCF' : ''));
  const titleCase = s => s === s.toUpperCase() ? s.toLowerCase().replace(/(^|[\s'-])\S/g, c => c.toUpperCase()) : s;

  // Données : capteurs « Ascenseurs en panne » de Composteur, mis sous la forme que lit la carte
  const SRC_REF = { 'Gares & Connexions': 'GARES_CONNEXIONS_elevator', 'RATP': 'RATP_elevator', 'SNCF': 'SNCF_elevator' };
  const lignesInfo = {};
  Object.values(hass.states).forEach(x => { if (x.attributes && x.attributes.source === 'idfm_trafic' && x.attributes.line_id) lignesInfo[x.attributes.line_id] = x.attributes; });
  const msgData = s => {
    const a = s.attributes;
    if (a.source !== 'idfm_ascenseurs' || !Array.isArray(a.pannes)) return null;
    const li = lignesInfo[a.line_id] || {};
    const disruptions = a.pannes.map(p => ({
      tags: ['Ascenseur'],
      reference: SRC_REF[p.source] || '',
      application_periods: [{ begin: String(p.debut || '').replace(/[-:]/g, ''), end: String(p.fin || '').replace(/[-:]/g, '') }],
      messages: [{ text: `${p.station} Panne de l'ascenseur situé ${p.emplacement}${p.direction ? ', direction ' + p.direction : ''}`, channel: { types: ['web'] } }],
      impacted_objects: [{ pt_object: { id: p.arret_id || p.station, name: p.station } }]
    }));
    const line = { code: li.code || li.ligne || '', name: li.ligne || '', color: String(li.couleur || '').replace('#', ''), text_color: String(li.couleur_texte || '').replace('#', '') };
    const maj = a.maj ? new Date(a.maj) : null;
    return { a: { disruptions: disruptions, line_type: li.type_ligne || '', line_reports: [{ line: line }], friendly_name: li.friendly_name || a.friendly_name }, stale: a.memorise && maj && !isNaN(maj) ? maj : null };
  };

  const items = {};
  const limited = [];
  const stale = [];
  let ts = 0;
  let nSensors = 0;
  Object.values(hass.states).forEach(s => {
    if (!s.entity_id.startsWith('sensor.')) return;
    const md = msgData(s);
    if (!md) {
      if (String(s.state) === 'RATE_LIMIT' && /^Messages /.test(s.attributes.friendly_name || '')) {
        limited.push(esc(String(s.attributes.friendly_name).replace(/^Messages /, '')));
      }
      return;
    }
    const a = md.a;
    nSensors++;
    if (md.stale) stale.push(`${esc(String(a.friendly_name || s.entity_id).replace(/^Messages /, ''))} (${hm(md.stale)})`);
    else ts = Math.max(ts, new Date(s.last_updated).getTime());
    const l = ((a.line_reports || [])[0] || {}).line || {};
    const code = String(l.code || l.name || a.line_type || '?');
    const line = {
      key: code.replace(/[^A-Za-z0-9]/g, '') || 'x',
      code: code,
      bg: l.color ? '#' + l.color : '#003d8f',
      fg: l.text_color ? '#' + l.text_color : '#ffffff'
    };
    a.disruptions.forEach(d => {
      if (!(d.tags || []).includes('Ascenseur')) return;
      const ap = (d.application_periods || [])[0] || {};
      const e = parse(ap.end);
      if (e && e < now) return;
      const msg = (d.messages || []).find(m => (m.channel.types || []).includes('web'));
      if (!msg) return;
      const u = msg.text.match(/jusqu'au (\d{4}-\d{2}-\d{2})/);
      if (u && u[1] < today) return;
      const parts = msg.text.split(" Panne de l'ascenseur situé ");
      const pt = ((d.impacted_objects || [])[0] || {}).pt_object || {};
      const st = pt.name ? pt.name.replace(/\s*\([^)]*\)\s*$/, '') : titleCase(parts[0]);
      let rest = (parts[1] || 'Emplacement non précisé').replace(/,?\s*jusqu'au \d{4}-\d{2}-\d{2}/, '');
      let dir = '';
      const dm = rest.match(/^(.*?),\s*direction\s+(.*)$/);
      if (dm) { rest = dm[1]; dir = dm[2]; }
      const loc = rest.replace(/ <> /g, ' ↔ ');
      const key = (pt.id || st) + '§' + loc + '§' + dir;
      items[key] = items[key] || { st: st, loc: loc, dir: dir, lines: {}, src: srcOf(d.reference) };
      items[key].lines[line.key] = line;
    });
  });

  const list = Object.values(items).sort((x, y) => x.st.localeCompare(y.st, 'fr') || x.loc.localeCompare(y.loc, 'fr'));
  const lineStats = {};
  list.forEach(it => {
    Object.keys(it.lines).forEach(k => {
      lineStats[k] = lineStats[k] || { line: it.lines[k], n: 0 };
      lineStats[k].n++;
    });
  });
  const lineKeys = Object.keys(lineStats).sort((x, y) => lineStats[y].n - lineStats[x].n);
  const curF = (window.__elevF && lineStats[window.__elevF]) ? window.__elevF : '*';
  const visible = it => curF === '*' || !!it.lines[curF];
  const shown = list.filter(visible).length;
  const hhmm = ts ? hm(new Date(ts)) : '--:--';

  const fJs = "event.stopPropagation();var r=this.closest('[data-elev]');var k=this.dataset.f;"
    + "r.querySelectorAll('[data-it]').forEach(function(i){var on=k==='*'||(' '+i.dataset.l+' ').indexOf(' '+k+' ')>=0;i.style.display=on?'block':'none'});"
    + "var t=0;r.querySelectorAll('[data-st]').forEach(function(g){var v=0;g.querySelectorAll('[data-it]').forEach(function(i){if(i.style.display!=='none')v++});g.style.display=v?'block':'none';var c=g.querySelector('[data-n]');if(c)c.textContent=v;t+=v});"
    + "var tt=r.querySelector('[data-total]');if(tt)tt.textContent=t;"
    + "r.querySelectorAll('[data-fchip]').forEach(function(c){var on=c.dataset.fchip===k;c.style.opacity=on?'1':'.55';c.style.outline=on?'2px solid #1d1d1b':'none'});"
    + "window.__elevF=k;";
  const fchip = (k, label, n, bg, fg) => `<span ${stop} data-fchip="${k}" data-f="${k}" onclick="${fJs}" role="button" style="cursor:pointer;border-radius:12px;padding:2px 10px;font-size:12px;font-weight:700;user-select:none;-webkit-tap-highlight-color:transparent;background:${bg};color:${fg};opacity:${k === curF ? 1 : 0.55};outline:${k === curF ? '2px solid #1d1d1b' : 'none'}">${label} · ${n}</span>`;

  let out = `<div data-elev style="${f}padding:12px 16px 16px;color:#1d1d1b">`;
  out += `<div style="font-size:12px;color:#6b6b6b;margin-bottom:12px">Pannes déclarées sur ${nSensors} ligne${nSensors > 1 ? 's' : ''} suivie${nSensors > 1 ? 's' : ''} · mis à jour à ${hhmm}</div>`;

  if (nSensors === 0) {
    out += `<div style="background:#fff3e0;border-left:5px solid #EF662F;border-radius:6px;padding:12px;font-weight:700">Aucune ligne Composteur trouvée : ajoute une ligne dans l'intégration</div>`;
  } else if (list.length === 0) {
    out += `<div style="background:#e6f6f3;border-left:5px solid #00A88F;border-radius:6px;padding:12px;font-weight:700;color:#00614f">✅ Aucune panne d'ascenseur signalée</div>`;
  } else {
    out += `<div style="font-weight:700;font-size:15px;margin-bottom:8px"><span style="background:#EF662F;color:#fff;border-radius:12px;padding:2px 11px;margin-right:8px" data-total>${shown}</span>panne(s) en cours</div>`;
    if (lineKeys.length > 1) {
      out += `<div style="display:flex;flex-wrap:wrap;gap:6px;margin-bottom:6px">`
        + fchip('*', 'Toutes', list.length, '#eceff1', '#37474f')
        + lineKeys.map(k => fchip(k, esc(lineStats[k].line.code), lineStats[k].n, lineStats[k].line.bg, lineStats[k].line.fg)).join('')
        + `</div>`;
    }
    const groups = [];
    list.forEach(it => {
      const g = groups.length ? groups[groups.length - 1] : null;
      if (g && g.st === it.st) g.items.push(it); else groups.push({ st: it.st, items: [it] });
    });
    groups.forEach(g => {
      const n = g.items.filter(visible).length;
      out += `<div data-st style="display:${n ? 'block' : 'none'}">`;
      out += `<div style="display:flex;align-items:center;gap:10px;background:#003d8f;color:#fff;border-radius:6px;padding:8px 12px;margin:14px 0 5px;font-weight:700;font-size:15px"><span style="flex:1;min-width:0;white-space:normal;overflow-wrap:anywhere">🚉 ${esc(g.st)}</span><span data-n style="flex-shrink:0;background:#fff;color:#003d8f;border-radius:10px;padding:0 10px;font-size:13px">${n}</span></div>`;
      g.items.forEach(it => {
        out += `<div data-it data-l="${Object.keys(it.lines).join(' ')}" style="display:${visible(it) ? 'block' : 'none'};font-size:14px;background:#f6f6f6;border-left:4px solid #EF662F;padding:6px 10px;margin:3px 0 3px 4px;white-space:normal;overflow-wrap:anywhere">🛗 ${esc(it.loc)}`
          + (it.dir ? ` <span style="color:#6b6b6b">→ ${esc(it.dir)}</span>` : '')
          + `<div style="margin-top:4px;display:flex;flex-wrap:wrap;gap:4px;align-items:center">${Object.values(it.lines).map(lineChip).join('')}`
          + (it.src ? `<span style="font-size:11px;color:#8a8a8a">${esc(it.src)}</span>` : '')
          + `</div></div>`;
      });
      out += `</div>`;
    });
  }
  if (stale.length) {
    out += `<div style="background:#fff8e1;border-left:5px solid #e0a800;border-radius:6px;padding:8px 12px;margin-top:14px;font-size:12px;color:#6b4e00;overflow-wrap:anywhere">⏳ Dernières données connues affichées pour ${stale.join(', ')} (limite de requêtes 429 ou actualisation en cours). Elles peuvent être périmées.</div>`;
  }
  if (limited.length) {
    out += `<div style="background:#fdecea;border-left:5px solid #c62828;border-radius:6px;padding:8px 12px;margin-top:10px;font-size:12px;color:#8e1b1b;overflow-wrap:anywhere">⛔ Limite de requêtes (429) : aucune donnée pour ${limited.length} ligne${limited.length > 1 ? 's' : ''} (${limited.join(', ')}). Cette liste peut être incomplète.</div>`;
  }
  out += `</div>`;

  if (nSensors > 0) {
    window.__cacheElev = out;
  } else if (window.__cacheElev) {
    out = `<div style="${f}background:#fff3e0;color:#8d4b00;font-size:13px;font-weight:700;padding:8px 16px">⏳ Actualisation en cours…</div>` + window.__cacheElev;
  }
  return themed(out);
}
function ancienneteHtml(hass, cfg) {
  // ── Charte graphique : adaptation au mode clair / sombre de Home Assistant ──
  const DARK_MODE = !!(hass.themes && hass.themes.darkMode);
  const THEME_MAP = [
    ['background:#fff;color:#003d8f', '§PILL§'],
    ['background:#fff;border:1px solid #cfd8dc', 'background:transparent;border:1px solid rgba(255,255,255,.22)'],
    ['font-weight:700;color:#CE0033">VOIE', '§VOIE§'],
    ["'#ffffff':'#CE0033'", "'#ffffff':'#ff6b86'"],
    ['color:#CE0033', 'color:#ff6b86'],
    ['#1d1d1b', '#e8e8e8'],
    ['#6b6b6b', '#a8b0b7'],
    ['#8a8a8a', '#8f989f'],
    ['#37474f', '#d5dde2'],
    ['#eceff1', 'rgba(255,255,255,.12)'],
    ['#f1f1f1', 'rgba(255,255,255,.12)'],
    ['#e8eaf6', 'rgba(138,180,248,.18)'],
    ['color:#003d8f', 'color:#8ab4f8'],
    ['#f6f6f6', 'rgba(255,255,255,.06)'],
    ['#fafafa', 'rgba(255,255,255,.06)'],
    ['#e3f2fd', 'rgba(100,181,246,.18)'],
    ['#e0e0e0', 'rgba(255,255,255,.16)'],
    ['#cfd8dc', 'rgba(255,255,255,.22)'],
    ['#fff3e0', 'rgba(239,102,47,.16)'],
    ['#8d4b00', '#ffb68a'],
    ['#fdecea', 'rgba(198,40,40,.22)'],
    ['#8e1b1b', '#ff9e9e'],
    ['#fff8e1', 'rgba(224,168,0,.18)'],
    ['#6b4e00', '#ffd466'],
    ['#8d6e00', '#ffd466'],
    ['#e6f6f3', 'rgba(0,168,143,.16)'],
    ['#00614f', '#6fe3cf'],
    ['§PILL§', 'background:#fff;color:#003d8f'],
    ['§VOIE§', 'font-weight:700;color:#CE0033">VOIE']
  ];
  const themed = str => DARK_MODE ? THEME_MAP.reduce((h, p) => h.split(p[0]).join(p[1]), str) : str;

  const pad = n => String(n).padStart(2, '0');
  const esc = v => String(v == null ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;');
  const parse = s => {
    const m = (s || '').match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})$/);
    return m ? new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]) : null;
  };
  const fmt = t => `${pad(t.getDate())}/${pad(t.getMonth() + 1)}/${t.getFullYear()}`;
  const hm = t => `${pad(t.getHours())}:${pad(t.getMinutes())}`;
  const now = new Date();
  const today = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  const f = 'font-family:Arial,Helvetica,sans-serif;';
  const lineChip = l => `<span style="background:${l.bg};color:${l.fg};border-radius:6px;padding:0 6px;font-weight:700;font-size:11px;line-height:18px;white-space:nowrap">${esc(l.code)}</span>`;
  const srcOf = r => /^GARES_CONNEXIONS/i.test(r || '') ? 'Gares & Connexions' : (/RATP/i.test(r || '') ? 'RATP' : (/SNCF/i.test(r || '') ? 'SNCF' : ''));
  const titleCase = s => s === s.toUpperCase() ? s.toLowerCase().replace(/(^|[\s'-])\S/g, c => c.toUpperCase()) : s;

  // Données : capteurs « Ascenseurs en panne » de Composteur, mis sous la forme que lit la carte
  const SRC_REF = { 'Gares & Connexions': 'GARES_CONNEXIONS_elevator', 'RATP': 'RATP_elevator', 'SNCF': 'SNCF_elevator' };
  const lignesInfo = {};
  Object.values(hass.states).forEach(x => { if (x.attributes && x.attributes.source === 'idfm_trafic' && x.attributes.line_id) lignesInfo[x.attributes.line_id] = x.attributes; });
  const msgData = s => {
    const a = s.attributes;
    if (a.source !== 'idfm_ascenseurs' || !Array.isArray(a.pannes)) return null;
    const li = lignesInfo[a.line_id] || {};
    const disruptions = a.pannes.map(p => ({
      tags: ['Ascenseur'],
      reference: SRC_REF[p.source] || '',
      application_periods: [{ begin: String(p.debut || '').replace(/[-:]/g, ''), end: String(p.fin || '').replace(/[-:]/g, '') }],
      messages: [{ text: `${p.station} Panne de l'ascenseur situé ${p.emplacement}${p.direction ? ', direction ' + p.direction : ''}`, channel: { types: ['web'] } }],
      impacted_objects: [{ pt_object: { id: p.arret_id || p.station, name: p.station } }]
    }));
    const line = { code: li.code || li.ligne || '', name: li.ligne || '', color: String(li.couleur || '').replace('#', ''), text_color: String(li.couleur_texte || '').replace('#', '') };
    const maj = a.maj ? new Date(a.maj) : null;
    return { a: { disruptions: disruptions, line_type: li.type_ligne || '', line_reports: [{ line: line }], friendly_name: li.friendly_name || a.friendly_name }, stale: a.memorise && maj && !isNaN(maj) ? maj : null };
  };

  const items = {};
  const limited = [];
  const stale = [];
  let ts = 0;
  let nSensors = 0;
  Object.values(hass.states).forEach(s => {
    if (!s.entity_id.startsWith('sensor.')) return;
    const md = msgData(s);
    if (!md) {
      if (String(s.state) === 'RATE_LIMIT' && /^Messages /.test(s.attributes.friendly_name || '')) {
        limited.push(esc(String(s.attributes.friendly_name).replace(/^Messages /, '')));
      }
      return;
    }
    const a = md.a;
    nSensors++;
    if (md.stale) stale.push(`${esc(String(a.friendly_name || s.entity_id).replace(/^Messages /, ''))} (${hm(md.stale)})`);
    else ts = Math.max(ts, new Date(s.last_updated).getTime());
    const l = ((a.line_reports || [])[0] || {}).line || {};
    const code = String(l.code || l.name || a.line_type || '?');
    const line = {
      key: code.replace(/[^A-Za-z0-9]/g, '') || 'x',
      code: code,
      bg: l.color ? '#' + l.color : '#003d8f',
      fg: l.text_color ? '#' + l.text_color : '#ffffff'
    };
    a.disruptions.forEach(d => {
      if (!(d.tags || []).includes('Ascenseur')) return;
      const ap = (d.application_periods || [])[0] || {};
      const b = parse(ap.begin);
      const e = parse(ap.end);
      if (!b || (e && e < now)) return;
      const msg = (d.messages || []).find(m => (m.channel.types || []).includes('web'));
      if (!msg) return;
      const u = msg.text.match(/jusqu'au (\d{4}-\d{2}-\d{2})/);
      if (u && u[1] < today) return;
      const parts = msg.text.split(" Panne de l'ascenseur situé ");
      const pt = ((d.impacted_objects || [])[0] || {}).pt_object || {};
      const st = pt.name ? pt.name.replace(/\s*\([^)]*\)\s*$/, '') : titleCase(parts[0]);
      let rest = (parts[1] || 'Emplacement non précisé').replace(/,?\s*jusqu'au \d{4}-\d{2}-\d{2}/, '');
      let dir = '';
      const dm = rest.match(/^(.*?),\s*direction\s+(.*)$/);
      if (dm) { rest = dm[1]; dir = dm[2]; }
      const loc = rest.replace(/ <> /g, ' ↔ ');
      const key = (pt.id || st) + '§' + loc + '§' + dir;
      items[key] = items[key] || { st: st, loc: loc, dir: dir, lines: {}, src: srcOf(d.reference), t: [] };
      items[key].lines[line.key] = line;
      if (items[key].t.indexOf(b.getTime()) < 0) items[key].t.push(b.getTime());
    });
  });

  const rows = Object.values(items).map(it => {
    const t = it.t.slice().sort((x, y) => x - y);
    return Object.assign({}, it, { first: new Date(t[0]), last: new Date(t[t.length - 1]), n: t.length });
  });
  rows.forEach(r => { r.days = Math.max(0, Math.floor((now - r.last) / 864e5)); });
  rows.sort((x, y) => y.days - x.days);

  const col = d => d >= 60 ? '#c62828' : (d >= 14 ? '#EF662F' : '#e0a800');
  const nRed = rows.filter(r => r.days >= 60).length;
  const nOrange = rows.filter(r => r.days >= 14 && r.days < 60).length;
  const nYellow = rows.filter(r => r.days < 14).length;
  const hhmm = ts ? hm(new Date(ts)) : '--:--';

  let out = `<div style="${f}padding:12px 16px 16px;color:#1d1d1b">`;
  out += `<div style="font-size:12px;color:#6b6b6b;margin-bottom:12px">Ancienneté = date de la dernière déclaration pour l'ascenseur · mis à jour à ${hhmm}</div>`;

  if (nSensors === 0) {
    out += `<div style="background:#fff3e0;border-left:5px solid #EF662F;border-radius:6px;padding:12px;font-weight:700">Aucune ligne Composteur trouvée : ajoute une ligne dans l'intégration</div>`;
  } else if (rows.length === 0) {
    out += `<div style="background:#e6f6f3;border-left:5px solid #00A88F;border-radius:6px;padding:12px;font-weight:700;color:#00614f">✅ Aucune panne d'ascenseur signalée</div>`;
  } else {
    const worst = rows[0];
    out += `<div style="font-weight:700;font-size:15px;margin-bottom:6px"><span style="background:#EF662F;color:#fff;border-radius:12px;padding:2px 11px;margin-right:8px">${rows.length}</span>ascenseur(s) concerné(s)</div>`;
    out += `<div style="display:flex;flex-wrap:wrap;gap:6px;margin-bottom:6px;font-size:12px;font-weight:700">`
      + `<span style="background:#c62828;color:#fff;border-radius:10px;padding:1px 9px">${nRed} · 60 j et plus</span>`
      + `<span style="background:#EF662F;color:#fff;border-radius:10px;padding:1px 9px">${nOrange} · 14 à 59 j</span>`
      + `<span style="background:#e0a800;color:#fff;border-radius:10px;padding:1px 9px">${nYellow} · moins de 14 j</span></div>`;
    out += `<div style="font-size:12px;color:#6b6b6b;margin-bottom:6px;overflow-wrap:anywhere">Le plus ancien : ${worst.days} j · ${esc(worst.st)}</div>`;
    rows.forEach(r => {
      const c = col(r.days);
      const pct = Math.max(4, Math.min(100, Math.round(r.days / 90 * 100)));
      const age = r.days === 0 ? "Signalée aujourd'hui" : `Signalée il y a ${r.days} j`;
      out += `<div style="background:#f6f6f6;border-left:5px solid ${c};border-radius:6px;padding:8px 10px;margin:8px 0">`;
      out += `<div style="font-weight:700;font-size:14px;color:#003d8f;overflow-wrap:anywhere">🚉 ${esc(r.st)}</div>`;
      out += `<div style="font-size:13px;margin:2px 0 8px;overflow-wrap:anywhere">🛗 ${esc(r.loc)}${r.dir ? ` <span style="color:#6b6b6b">→ ${esc(r.dir)}</span>` : ''}</div>`;
      out += `<div style="background:#e0e0e0;border-radius:4px;height:6px;overflow:hidden"><div style="width:${pct}%;height:6px;background:${c}"></div></div>`;
      out += `<div style="display:flex;flex-wrap:wrap;gap:6px;margin-top:8px;font-size:12px">`;
      out += `<span style="background:${c};color:#fff;border-radius:10px;padding:1px 9px;font-weight:700">${age}</span>`;
      if (r.n > 1) {
        out += `<span style="background:#e8eaf6;color:#003d8f;border-radius:10px;padding:1px 9px;font-weight:700">🔁 ${r.n} déclarations</span>`;
        out += `<span style="color:#6b6b6b;padding:1px 0">1re : ${fmt(r.first)}</span>`;
      } else {
        out += `<span style="color:#6b6b6b;padding:1px 0">le ${fmt(r.last)}</span>`;
      }
      out += `</div>`;
      out += `<div style="display:flex;flex-wrap:wrap;gap:4px;align-items:center;margin-top:6px">${Object.values(r.lines).map(lineChip).join('')}${r.src ? `<span style="font-size:11px;color:#8a8a8a">${esc(r.src)}</span>` : ''}</div>`;
      out += `</div>`;
    });
  }
  if (stale.length) {
    out += `<div style="background:#fff8e1;border-left:5px solid #e0a800;border-radius:6px;padding:8px 12px;margin-top:14px;font-size:12px;color:#6b4e00;overflow-wrap:anywhere">⏳ Dernières données connues affichées pour ${stale.join(', ')} (limite de requêtes 429 ou actualisation en cours). Elles peuvent être périmées.</div>`;
  }
  if (limited.length) {
    out += `<div style="background:#fdecea;border-left:5px solid #c62828;border-radius:6px;padding:8px 12px;margin-top:10px;font-size:12px;color:#8e1b1b;overflow-wrap:anywhere">⛔ Limite de requêtes (429) : aucune donnée pour ${limited.length} ligne${limited.length > 1 ? 's' : ''} (${limited.join(', ')}). Cette liste peut être incomplète.</div>`;
  }
  out += `</div>`;

  if (nSensors > 0) {
    window.__cacheAnc = out;
  } else if (window.__cacheAnc) {
    out = `<div style="${f}background:#fff3e0;color:#8d4b00;font-size:13px;font-weight:700;padding:8px 16px">⏳ Actualisation en cours…</div>` + window.__cacheAnc;
  }
  return themed(out);
}

class ComposteurAscenseursCard extends HabilleeCard {
  _age() { return (this._config.vue || "pannes") === "anciennete"; }
  couleur() { return "#00A88F"; }
  titreDefaut() { return this._age() ? "⏱ Ancienneté des pannes" : "🛗 Ascenseurs en panne"; }
  sourceBouton() { return "idfm_ascenseurs"; }
  surveille() { return capteursDe(this._hass, "idfm_ascenseurs", "pannes"); }
  contenu() { return this._age() ? ancienneteHtml(this._hass, this._config) : ascenseursHtml(this._hass, this._config); }
  static getConfigElement() { return document.createElement("composteur-ascenseurs-card-editor"); }
  static getStubConfig() { return { vue: "pannes" }; }
}
class AscenseursEditor extends CompEditor {
  static get schema() {
    return [
      {
        name: "vue",
        selector: {
          select: {
            mode: "dropdown",
            options: [
              { value: "pannes", label: "Pannes en cours, par gare" },
              { value: "anciennete", label: "Ancienneté des pannes" },
            ],
          },
        },
      },
      { name: "title", selector: { text: {} } },
    ];
  }
}

/* --- Résumé de toutes les gares ------------------------------------------ */

class ComposteurGaresCard extends CompCard {
  setConfig(config) {
    this._ouverts = new Set();
    super.setConfig(config);
  }

  /** Capteurs « Infos gare » choisis, ou tous ceux de Composteur. */
  entites() {
    const c = this._config || {};
    if (c.entities && c.entities.length) return c.entities;
    if (!this._hass) return [];
    return Object.keys(this._hass.states)
      .filter((e) => e.startsWith("sensor.") && Array.isArray(this._hass.states[e].attributes.ascenseurs))
      .sort();
  }

  /** Horaire du jour : « 04:45-01:30 », en tenant compte des jours fériés non gérés (jour normal). */
  horaireDuJour(h) {
    const jour = JOURS[(new Date().getDay() + 6) % 7];
    return h && h[jour] ? h[jour].normal || "" : "";
  }

  resume(id) {
    const s = this.etat(id);
    if (!s) return null;
    const a = s.attributes;
    const asc = a.ascenseurs || [];
    const pannes = asc.filter((e) => e.etat && !["OK", "INCONNU"].includes(e.etat));
    return {
      id,
      nom: (a.friendly_name || id).replace(/\s*Infos gare\s*$/i, ""),
      total: asc.length,
      pannes,
      horaire: this.horaireDuJour(a.horaires || {}),
      proprete: a.proprete && a.proprete.taux ? Number(a.proprete.taux) : null,
      guichets: (a.guichets || []).length,
      services: a.services || [],
      accessibilite: a.accessibilite || [],
      horaires: a.horaires || {},
      memorise: !!a.memorise,
    };
  }

  tuile(g) {
    const ouvert = this._ouverts.has(g.id);
    const faits = [
      g.horaire && `<span>🕒 ${esc(g.horaire)}</span>`,
      g.proprete !== null && `<span>🧹 ${g.proprete.toFixed(0)} %</span>`,
      g.guichets && `<span>🎫 ${g.guichets}</span>`,
      g.services.length && `<span>🛎 ${g.services.length}</span>`,
    ].filter(Boolean);
    return `
      <div class="g-tuile ${g.pannes.length ? "ko" : "ok"}">
        <button type="button" class="g-tete" data-id="${esc(g.id)}">
          <span class="g-nom">${esc(g.nom)}</span>
          <span class="pastille ${g.pannes.length ? "ko" : "ok"}">
            ${g.pannes.length ? `${g.pannes.length}/${g.total} en panne` : g.total ? "tout fonctionne" : "aucun équipement"}
          </span>
          <span class="fleche ${ouvert ? "ouvert" : ""}">▾</span>
        </button>
        ${faits.length ? `<div class="g-faits">${faits.join("")}</div>` : ""}
        ${
          g.pannes.length
            ? `<div class="g-pannes">${g.pannes
                .map(
                  (e) => `<div class="g-panne"><b>${esc(e.libelle)}</b>${
                    e.localisation ? `<span>${esc(e.localisation)}</span>` : ""
                  }</div>`
                )
                .join("")}</div>`
            : ""
        }
        ${g.memorise ? `<div class="g-memo">Données mémorisées : l'API n'a pas répondu.</div>` : ""}
        ${ouvert ? this.detail(g) : ""}
      </div>`;
  }

  detail(g) {
    const jours = JOURS.filter((j) => g.horaires[j]);
    return `
      <div class="g-detail">
        ${
          jours.length
            ? `<div class="g-titre">Horaires</div><table>${jours
                .map((j) => `<tr><th>${esc(j)}</th><td>${esc(g.horaires[j].normal || "—")}</td></tr>`)
                .join("")}</table>`
            : ""
        }
        ${
          g.services.length
            ? `<div class="g-titre">Services</div><div class="puces">${g.services.map((x) => `<span>${esc(x)}</span>`).join("")}</div>`
            : ""
        }
        ${
          g.accessibilite.length
            ? `<div class="g-titre">Accessibilité</div><div class="puces">${g.accessibilite.map((x) => `<span>${esc(x)}</span>`).join("")}</div>`
            : ""
        }
      </div>`;
  }

  render() {
    if (!this._hass || !this._config) return;
    const ids = this.entites();
    const gares = ids.map((id) => this.resume(id)).filter(Boolean);
    const pannes = gares.reduce((n, g) => n + g.pannes.length, 0);
    const bilan = gares.length
      ? `<div class="g-bilan ${pannes ? "ko" : "ok"}">${gares.length} gare${gares.length > 1 ? "s" : ""} · ${
          pannes ? `${pannes} équipement${pannes > 1 ? "s" : ""} en panne` : "aucune panne"
        }</div>`
      : "";
    const corps = gares.length
      ? bilan + `<div class="g-liste">${gares.map((g) => this.tuile(g)).join("")}</div>`
      : `<div class="vide">Aucune gare trouvée : ajoute une gare SNCF dans Composteur.</div>`;
    this.ecrire(this._config.title || "Gares", corps, "gares");
    this.querySelectorAll(".g-tete").forEach((b) =>
      b.addEventListener("click", () => {
        const id = b.dataset.id;
        this._ouverts.has(id) ? this._ouverts.delete(id) : this._ouverts.add(id);
        this.render();
      })
    );
  }

  getCardSize() {
    return 1 + this.entites().length * 2;
  }

  static getConfigElement() {
    return document.createElement("composteur-gares-card-editor");
  }

  static getStubConfig() {
    return {};
  }

  static get styles() {
    return `
      ${CompCard.styles}
      .g-bilan { font-size: 12px; font-weight: 800; margin-bottom: 8px; }
      .g-bilan.ok { color: #0a7d53; }
      .g-bilan.ko { color: #c0392b; }
      .g-liste { display: grid; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); gap: 8px; }
      .g-tuile {
        padding: 10px 12px; border-radius: 10px; border-left: 4px solid #0a7d53;
        background: color-mix(in srgb, var(--primary-text-color) 5%, transparent);
      }
      .g-tuile.ko { border-left-color: #c0392b; }
      .g-tete {
        display: flex; align-items: center; gap: 8px; width: 100%; padding: 0; border: none; background: none;
        cursor: pointer; font: inherit; text-align: left; flex-wrap: wrap;
      }
      .g-nom { flex: 1 1 auto; min-width: 0; font-size: 14px; font-weight: 700; color: var(--primary-text-color); overflow-wrap: anywhere; }
      .pastille { padding: 2px 8px; border-radius: 999px; font-size: 11px; font-weight: 800; white-space: nowrap; color: #fff; }
      .pastille.ok { background: #0a7d53; }
      .pastille.ko { background: #c0392b; }
      .fleche { color: var(--secondary-text-color); transition: transform .15s; }
      .fleche.ouvert { transform: rotate(180deg); }
      .g-faits { display: flex; flex-wrap: wrap; gap: 4px 12px; margin-top: 6px; font-size: 12px; color: var(--secondary-text-color); }
      .g-pannes { margin-top: 8px; display: flex; flex-direction: column; gap: 5px; }
      .g-panne {
        display: flex; flex-direction: column; padding: 6px 8px; border-radius: 8px;
        background: color-mix(in srgb, #c0392b 12%, transparent); font-size: 12px; color: var(--primary-text-color);
      }
      .g-panne b { overflow-wrap: anywhere; }
      .g-panne span { font-size: 11px; color: var(--secondary-text-color); overflow-wrap: anywhere; }
      .g-memo { margin-top: 6px; font-size: 11px; color: var(--secondary-text-color); }
      .g-detail { margin-top: 8px; }
      .g-titre { margin: 8px 0 4px; font-size: 12px; font-weight: 700; color: var(--secondary-text-color); }
      .g-detail table { width: 100%; border-collapse: collapse; font-size: 12px; }
      .g-detail th { text-align: left; font-weight: 600; color: var(--secondary-text-color); padding: 2px 0; }
      .g-detail td { text-align: right; color: var(--primary-text-color); padding: 2px 0; }
      .puces { display: flex; flex-wrap: wrap; gap: 6px; }
      .puces span {
        padding: 3px 8px; border-radius: 999px; font-size: 11px; color: var(--primary-text-color);
        background: color-mix(in srgb, var(--primary-text-color) 8%, transparent); overflow-wrap: anywhere;
      }
    `;
  }
}

class GaresEditor extends CompEditor {
  static get schema() {
    return [
      { name: "title", selector: { text: {} } },
      { name: "entities", selector: capteur("ascenseurs", true) },
    ];
  }
}

/* --- Menu transports (tuiles de navigation résumées + tuiles d'actualisation) ---------------- */

const MENU_TYPES = {
  ascenseurs: { icon: "🛗", nom: "Ascenseurs en panne", couleur: "#00A88F, #00725f" },
  travaux: { icon: "🚧", nom: "Travaux et déviations", couleur: "#EF662F, #b8431a" },
  departs: { icon: "🚉", nom: "Départs", couleur: "#CE0033, #8f0024" },
  gares: { icon: "🏢", nom: "Gares", couleur: "#1e4278, #0f2447" },
  trajets: { icon: "🚆", nom: "Trajets", couleur: "#6c3fa0, #46276d" },
  ligne: { icon: "🚌", nom: "Ligne", couleur: "#DC9600, #9a6900" },
};
const MENU_MAJ = {
  idfm: (s) => String(s.attributes.source || "").startsWith("idfm"),
  trains: (s) => /^sensor\.prochain_train_/.test(s.entity_id),
  departs: (s) => /^sensor\.prochain_depart_sncf_/.test(s.entity_id),
};
const MENU_URBAIN = /rer|transilien|m[ée]tro|tram|bus/i;
const degrade = (couleur, defaut) => {
  const c = String(couleur || defaut || "");
  const parts = c.split(",").map((x) => x.trim()).filter(Boolean);
  const [a, b] = parts.length > 1 ? parts : [parts[0] || "#1e4278", parts[0] || "#1e4278"];
  return `linear-gradient(135deg, ${a}, ${b})`;
};

class ComposteurMenuCard extends CompCard {
  setConfig(config) {
    super.setConfig({ tiles: [], refresh: [], ...config });
  }

  /** Capteurs lus par les tuiles : leur changement redessine la carte (plus la minute, pour les comptes à rebours). */
  signature() {
    if (!this._hass) return null;
    const re = /^sensor\.(ascenseurs_en_panne_|info_trafic_|prochain_depart_sncf_|prochain_train_)/;
    const ids = Object.values(this._hass.states).filter(
      (s) => re.test(s.entity_id) || Array.isArray(s.attributes.ascenseurs) || s.attributes.source
    );
    return ids.map((s) => `${s.entity_id}:${s.state}:${s.last_updated}`).join("|") + "|" + Math.floor(Date.now() / 60000);
  }

  capteurs(filtre) {
    return Object.values(this._hass.states).filter((s) => s.entity_id.startsWith("sensor.") && filtre(s));
  }

  boite(icone, titre, sous, badge) {
    return `<span class="m-fond">${esc(icone)}</span>
      <div class="m-haut"><span class="m-ic">${esc(icone)}</span>${badge ? `<span class="m-badge">${esc(badge)}</span>` : ""}</div>
      <div class="m-bas"><div class="m-titre">${esc(titre)}</div><div class="m-sous">${sous}</div></div>`;
  }

  /** Résumé d'une tuile : [sous-titre en HTML, pastille]. */
  resume(t) {
    const maintenant = new Date();
    const hhmm = (d) => d.toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/Paris" });
    if (t.type === "ascenseurs") {
      const vus = {};
      this.capteurs((s) => s.entity_id.startsWith("sensor.ascenseurs_en_panne_")).forEach((s) =>
        (s.attributes.pannes || []).forEach((p) => {
          const k = `${p.station}|${p.emplacement}`;
          const d = new Date(p.debut).getTime();
          const v = isNaN(d) ? maintenant.getTime() : d;
          vus[k] = vus[k] ? Math.min(vus[k], v) : v;
        })
      );
      const cles = Object.keys(vus);
      const vieux = cles.reduce((m, k) => Math.max(m, Math.floor((maintenant - vus[k]) / 864e5)), 0);
      return [cles.length ? `Plus ancienne : ${vieux} j` : "Aucune panne", cles.length ? String(cles.length) : "✓"];
    }
    if (t.type === "travaux") {
      const vus = {};
      let cours = 0;
      let avenir = 0;
      this.capteurs((s) => s.entity_id.startsWith("sensor.info_trafic_")).forEach((s) =>
        (s.attributes.perturbations || []).forEach((p) => {
          if (p.ascenseur) return;
          const k = `${p.titre || ""}|${p.message || ""}`;
          if (vus[k]) return;
          vus[k] = 1;
          if (p.en_cours) cours++;
          else avenir++;
        })
      );
      const n = cours + avenir;
      return [n ? `${cours} en cours<br>${avenir} à venir` : "Rien à signaler", n ? String(n) : "✓"];
    }
    if (t.type === "departs") {
      const lignes = [];
      this.capteurs((s) => s.entity_id.startsWith("sensor.prochain_depart_sncf_")).forEach((s) => {
        const nom = (s.attributes.friendly_name || s.entity_id).replace(/\s*Prochain départ.*$/i, "").replace(/^Paris\s+(Gare\s+)?(de\s+)?/i, "");
        const d = (s.attributes.departs || []).find(
          (x) => !MENU_URBAIN.test(String(x.mode || "")) && !MENU_URBAIN.test(String(x.reseau || "")) && new Date(x.depart).getTime() >= maintenant.getTime() - 30000
        );
        if (d) lignes.push({ nom, dep: new Date(d.depart), voie: d.voie });
      });
      lignes.sort((a, b) => a.dep - b.dep);
      return [
        lignes.length
          ? lignes.map((r) => `${esc(r.nom)} ${hhmm(r.dep)}${r.voie && !/^(unknown|n\/a|-)$/i.test(String(r.voie)) ? " voie " + esc(r.voie) : ""}`).join("<br>")
          : "Aucun train annoncé",
        lignes.length ? attente(lignes[0].dep.toISOString()) : "",
      ];
    }
    if (t.type === "gares") {
      let n = 0;
      let total = 0;
      this.capteurs((s) => Array.isArray(s.attributes.ascenseurs)).forEach((s) => {
        total++;
        n += s.attributes.ascenseurs.filter((e) => e.etat && !["OK", "INCONNU"].includes(e.etat)).length;
      });
      return [!total ? "Aucune gare" : n ? `${n} équipement${n > 1 ? "s" : ""} en panne<br>${total} gares` : `Tout fonctionne<br>${total} gares`, n ? String(n) : "✓"];
    }
    if (t.type === "trajets") {
      const routes = {};
      this.capteurs((s) => /^sensor\.prochain_train_/.test(s.entity_id) && Array.isArray(s.attributes.trains)).forEach((s) => {
        const tr = s.attributes.trains.find((x) => new Date(x.depart).getTime() >= maintenant.getTime() - 60000);
        if (!tr) return;
        const nom = (s.attributes.friendly_name || s.entity_id).replace(/\s*Prochain train$/i, "");
        routes[nom] = { dep: new Date(tr.depart), retard: Number(tr.retard || 0) };
      });
      const noms = Object.keys(routes).sort((x, y) => routes[x].dep - routes[y].dep);
      if (!noms.length) return ["Aucun train à venir", ""];
      return [
        noms
          .map((n) => {
            const dest = (n.replace(/\s*\([^)]*\)/g, "").split("→")[1] || "").trim().split(" ")[0];
            const r = routes[n];
            return `→ ${esc(dest)} ${hhmm(r.dep)}${r.retard > 0 ? " ⚠️+" + r.retard : ""}`;
          })
          .join("<br>"),
        attente(routes[noms[0]].dep.toISOString()),
      ];
    }
    if (t.type === "ligne") {
      const s = this.etat(t.entity);
      if (!s) return ["Capteur introuvable", ""];
      const n = (s.attributes.perturbations || []).filter((p) => p.en_cours && !p.ascenseur).length;
      return [n ? `🚧 ${n} chantier${n > 1 ? "s" : ""}<br>${esc(s.state)}` : esc(s.state), ""];
    }
    return [esc(t.subtitle || ""), ""];
  }

  tuile(t) {
    const type = MENU_TYPES[t.type] ? t.type : "ligne";
    const def = MENU_TYPES[type];
    const [sous, badge] = this.resume({ ...t, type });
    return `<div class="m-tuile" data-path="${esc(t.path || "")}" style="background:${degrade(t.color, def.couleur)};${t.path ? "cursor:pointer" : ""}">
      ${this.boite(t.icon || def.icon, t.name || def.nom, sous, badge)}</div>`;
  }

  actualiser(r) {
    let ts = 0;
    const f = MENU_MAJ[r.maj];
    if (f) {
      this.capteurs(f).forEach((s) => {
        const m = new Date(s.attributes.maj || s.last_updated).getTime();
        if (!isNaN(m)) ts = Math.max(ts, m);
      });
    }
    const c = r.color || "#00A88F";
    return `<div class="m-maj" data-boutons="${esc((r.buttons || []).join(","))}" style="border-left-color:${esc(c)};background:color-mix(in srgb, ${esc(c)} 15%, transparent)">
      <div class="m-maj-h"><span style="font-size:18px;line-height:1">${esc(r.icon || "🔄")}</span><span class="m-maj-n">${esc(r.name || "Source")}</span></div>
      <div class="m-maj-s">${esc(r.subtitle || "")}</div>
      <div class="m-maj-t">↻ ${esc(heureOuDate(ts))}</div></div>`;
  }

  render() {
    if (!this._hass || !this._config) return;
    const c = this._config;
    const banniere = c.title
      ? `<div class="m-ban" style="background:${esc(c.banner_color || "#00A88F")}"><div class="m-ban-t">${esc(c.icon || "🚇")} ${esc(c.title)}</div>${c.subtitle ? `<div class="m-ban-s">${esc(c.subtitle)}</div>` : ""}</div>` : "";
    const colonnes = Math.max(1, Math.min(6, Number(c.columns) || 3));
    const maj = (c.refresh || []).length ? `<div class="m-grille" style="grid-template-columns:repeat(${colonnes}, minmax(0, 1fr))">${c.refresh.map((r) => this.actualiser(r)).join("")}</div>` : "";
    const tuiles = (c.tiles || []).length ? `<div class="m-grille" style="grid-template-columns:repeat(${colonnes}, minmax(0, 1fr))">${c.tiles.map((t) => this.tuile(t)).join("")}</div>` : `<div class="vide">Ajoute des tuiles dans l'éditeur de la carte.</div>`;
    this.innerHTML = `<div class="m-racine">${banniere}${maj}${tuiles}</div><style>${this.constructor.styles}</style>`;

    this.querySelectorAll(".m-tuile").forEach((el) =>
      el.addEventListener("click", () => {
        const path = el.dataset.path;
        if (!path) return;
        history.pushState(null, "", path);
        window.dispatchEvent(new CustomEvent("location-changed", { bubbles: true, composed: true }));
      })
    );
    this.querySelectorAll(".m-maj").forEach((el) =>
      el.addEventListener("click", () => {
        const ids = (el.dataset.boutons || "").split(",").filter(Boolean);
        if (ids.length) this._hass.callService("button", "press", { entity_id: ids });
      })
    );
  }

  getCardSize() {
    return 2 + Math.ceil((this._config?.tiles || []).length / 3) * 2;
  }

  static getConfigElement() {
    return document.createElement("composteur-menu-card-editor");
  }

  static getStubConfig() {
    return { title: "Transports", tiles: [{ type: "ascenseurs" }, { type: "travaux" }, { type: "departs" }] };
  }

  static get styles() {
    return `
      .m-racine { display: flex; flex-direction: column; gap: 8px; font-family: Arial, Helvetica, sans-serif; }
      .m-ban { border-radius: 14px; color: #fff; padding: 12px 16px; }
      .m-ban-t { font-size: 20px; font-weight: 700; letter-spacing: .3px; }
      .m-ban-s { font-size: 12px; opacity: .92; margin-top: 2px; }
      .m-grille { display: grid; gap: 8px; }
      .m-tuile { position: relative; overflow: hidden; box-sizing: border-box; min-height: 112px; border-radius: 14px; color: #fff;
        box-shadow: 0 2px 6px rgba(0,0,0,.28); padding: 10px 9px 9px; display: flex; flex-direction: column; justify-content: space-between; }
      .m-fond { position: absolute; right: -6px; bottom: -12px; font-size: 62px; line-height: 1; opacity: .13; }
      .m-haut { display: flex; align-items: flex-start; justify-content: space-between; gap: 4px; position: relative; }
      .m-ic { font-size: 24px; line-height: 1; }
      .m-badge { background: rgba(255,255,255,.26); border-radius: 10px; padding: 1px 7px; font-weight: 700; font-size: 11px; white-space: nowrap; }
      .m-bas { position: relative; }
      .m-titre { font-weight: 700; font-size: 13px; line-height: 1.2; margin-top: 6px; }
      .m-sous { font-size: 11px; opacity: .93; margin-top: 3px; line-height: 1.3; overflow-wrap: anywhere; }
      .m-maj { cursor: pointer; box-sizing: border-box; min-height: 84px; display: flex; flex-direction: column; justify-content: space-between; gap: 3px;
        padding: 8px 9px; border-left: 5px solid; border-radius: 10px; color: var(--primary-text-color); }
      .m-maj-h { display: flex; align-items: center; gap: 6px; }
      .m-maj-n { font-weight: 700; font-size: 12px; line-height: 1.15; }
      .m-maj-s { font-size: 10px; color: var(--secondary-text-color); line-height: 1.2; }
      .m-maj-t { font-size: 11px; font-weight: 700; }
      .vide { padding: 14px; border-radius: 10px; font-size: 13px; color: var(--secondary-text-color); background: color-mix(in srgb, var(--primary-text-color) 6%, transparent); }
    `;
  }
}

class MenuEditor extends CompEditor {
  static get schema() {
    return [
      { type: "grid", name: "", schema: [
        { name: "title", selector: { text: {} } },
        { name: "icon", selector: { text: {} } },
      ] },
      { name: "subtitle", selector: { text: {} } },
      { type: "grid", name: "", schema: [
        { name: "banner_color", selector: { text: {} } },
        { name: "columns", selector: { number: { min: 1, max: 6, mode: "box" } } },
      ] },
      { name: "refresh", selector: { object: { multiple: true, label_field: "name", fields: {
        name: { label: "Nom", selector: { text: {} } },
        icon: { label: "Emoji", selector: { text: {} } },
        subtitle: { label: "Sous-titre", selector: { text: {} } },
        color: { label: "Couleur (#rrggbb)", selector: { text: {} } },
        maj: { label: "Source de l'heure", selector: { select: { options: [
          { value: "idfm", label: "IDF Mobilités" }, { value: "trains", label: "Trajets SNCF" }, { value: "departs", label: "Grandes lignes" } ] } } },
        buttons: { label: "Boutons actualiser", selector: { entity: { domain: "button", multiple: true } } },
      } } } },
      { name: "tiles", selector: { object: { multiple: true, label_field: "name", fields: {
        type: { label: "Type", selector: { select: { options: [
          { value: "ascenseurs", label: "Ascenseurs en panne" }, { value: "travaux", label: "Travaux et déviations" },
          { value: "departs", label: "Prochains départs" }, { value: "gares", label: "Gares" },
          { value: "trajets", label: "Trajets SNCF" }, { value: "ligne", label: "Une ligne (capteur info trafic)" } ] } } },
        name: { label: "Nom (facultatif)", selector: { text: {} } },
        icon: { label: "Emoji (facultatif)", selector: { text: {} } },
        path: { label: "Lien (ex. /lovelace-absence/tgv)", selector: { text: {} } },
        color: { label: "Dégradé (ex. #00A88F, #00725f)", selector: { text: {} } },
        entity: { label: "Capteur (type Une ligne)", selector: { entity: { domain: "sensor", integration: MCC } } },
      } } } },
    ];
  }
}
Object.assign(LIBELLES, { refresh: "Tuiles d'actualisation", banner_color: "Couleur du bandeau (#rrggbb)", columns: "Colonnes" });

/* --- Enregistrement ------------------------------------------------------ */

const CARTES = [
  ["composteur-departs-card", ComposteurDepartsCard, DepartsEditor, "Composteur · Départs en gare", "Panneau des prochains départs d'une gare ou d'un arrêt."],
  ["composteur-trajet-card", ComposteurTrajetCard, TrajetEditor, "Composteur · Trajet", "Prochains trains d'un trajet SNCF, avec les retards."],
  ["composteur-trafic-card", ComposteurTraficCard, TraficEditor, "Composteur · Info trafic", "État et perturbations de tes lignes."],
  ["composteur-gare-card", ComposteurGareCard, GareEditor, "Composteur · Infos gare", "Ascenseurs, horaires, guichets, services et accessibilité."],
  ["composteur-gares-card", ComposteurGaresCard, GaresEditor, "Composteur · Résumé des gares", "Une tuile par gare : pannes d'ascenseurs, horaire du jour, propreté, services."],
  ["composteur-sources-card", ComposteurSourcesCard, SourcesEditor, "Composteur · Sources", "Dernière actualisation de chaque source ; un appui actualise."],
  ["composteur-tableau-card", ComposteurTableauCard, TableauEditor, "Composteur · Tableau des départs", "Le tableau complet : IDFM et grandes lignes par gare, avec la voie, les retards et le détail des perturbations."],
  ["composteur-trains-card", ComposteurTrainsCard, TrainsEditor, "Composteur · Trains d'un trajet", "Trains en route, déjà arrivés et prochains départs de tes trajets."],
  ["composteur-travaux-card", ComposteurTravauxCard, TravauxEditor, "Composteur · Travaux et déviations", "Travaux et perturbations en cours ou prévus sur tes lignes."],
  ["composteur-ascenseurs-card", ComposteurAscenseursCard, AscenseursEditor, "Composteur · Ascenseurs", "Ascenseurs en panne par gare, ou leur ancienneté."],
  ["composteur-accueil-card", ComposteurAccueilCard, AccueilEditor, "Composteur · Accueil", "Tuiles de navigation vers tes vues transports."],
  ["composteur-menu-card", ComposteurMenuCard, MenuEditor, "Composteur · Menu transports", "Menu de tuiles résumées (ascenseurs, travaux, départs, gares, trajets, lignes) et tuiles d'actualisation."],
];

for (const [nom, carte, editeur, titre, description] of CARTES) {
  if (!customElements.get(nom)) customElements.define(nom, carte);
  if (!customElements.get(`${nom}-editor`)) customElements.define(`${nom}-editor`, editeur);
  window.customCards = window.customCards || [];
  if (!window.customCards.some((c) => c.type === nom)) {
    window.customCards.push({ type: nom, name: titre, description, preview: true });
  }
}

console.info(
  `%c COMPOSTEUR %c ${CARTES.length} cartes `,
  "background:#1e4278;color:#fff;border-radius:3px 0 0 3px;padding:2px 4px",
  "background:#ffc62e;color:#0f1b2d;border-radius:0 3px 3px 0;padding:2px 4px"
);
