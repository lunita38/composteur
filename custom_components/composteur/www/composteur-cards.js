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
    if (!this._hass) return null;
    return (
      Object.keys(this._hass.states).find(
        (e) => e.startsWith("button.") && e.includes(source.replace(/\W+/g, "_"))
      ) || null
    );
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

/* --- Enregistrement ------------------------------------------------------ */

const CARTES = [
  ["composteur-departs-card", ComposteurDepartsCard, DepartsEditor, "Composteur · Départs en gare", "Panneau des prochains départs d'une gare ou d'un arrêt."],
  ["composteur-trajet-card", ComposteurTrajetCard, TrajetEditor, "Composteur · Trajet", "Prochains trains d'un trajet SNCF, avec les retards."],
  ["composteur-trafic-card", ComposteurTraficCard, TraficEditor, "Composteur · Info trafic", "État et perturbations de tes lignes."],
  ["composteur-gare-card", ComposteurGareCard, GareEditor, "Composteur · Infos gare", "Ascenseurs, horaires, guichets, services et accessibilité."],
  ["composteur-sources-card", ComposteurSourcesCard, SourcesEditor, "Composteur · Sources", "Dernière actualisation de chaque source ; un appui actualise."],
  ["composteur-accueil-card", ComposteurAccueilCard, AccueilEditor, "Composteur · Accueil", "Tuiles de navigation vers tes vues transports."],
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
