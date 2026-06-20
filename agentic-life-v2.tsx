import React, { useState, useEffect, useRef, useCallback, useMemo } from "react";

/* ===========================================================================
   AGENTIC LIFE v2 — Bac à sable d'agents IA autonomes
   Fonctionne sans clé API (modèle Claude intégré). Énergie/survie, relations
   sociales, ressources, navigation guidée, scénarios, sauvegarde de mondes.
   =========================================================================== */

// ---------- CONFIG ----------
const DEFAULT_SETTINGS = {
  worldSize: 600, fov: 90, visionRange: 220, interactionRange: 60, maxSpeed: 45,
  tickMs: 4000, memoryDepth: 6,
  energyEnabled: false, startEnergy: 80, energyDecay: 3, deathRemoves: false,
  autoFood: false, autoFoodEvery: 3, autoFoodMax: 5, autoFoodValue: 30,
  keys: { anthropic: "", openai: "", gemini: "" },
};

const MODELS = [
  { id: "builtin", name: "✨ Claude intégré (sans clé)", provider: "builtin" },
  { id: "claude-3-5-sonnet-20241022", name: "Claude 3.5 Sonnet (clé Anthropic)", provider: "anthropic" },
  { id: "claude-3-5-haiku-20241022", name: "Claude 3.5 Haiku (clé Anthropic)", provider: "anthropic" },
  { id: "gpt-4o-mini", name: "GPT-4o Mini (clé OpenAI)", provider: "openai" },
  { id: "gpt-4o", name: "GPT-4o (clé OpenAI)", provider: "openai" },
  { id: "gemini-1.5-flash-latest", name: "Gemini 1.5 Flash (clé Google)", provider: "gemini" },
  { id: "gemini-1.5-pro-latest", name: "Gemini 1.5 Pro (clé Google)", provider: "gemini" },
];

const EMOJI_AGENTS = ["🧑‍🔬", "🧑‍🌾", "🧙", "🤖", "🧑‍🚀", "🕵️", "🧑‍🎨", "🧑‍⚕️", "👩‍💻", "🧌", "👽", "🦉"];
const EMOJI_OBJECTS = ["📓", "🗿", "🍓", "🍄", "💎", "🔥", "📦", "🌳", "⛲", "🪙", "🗝️", "🎁"];
const AGENT_COLORS = ["#6366f1", "#ec4899", "#f59e0b", "#10b981", "#ef4444", "#06b6d4", "#8b5cf6", "#84cc16"];

// ---------- GÉOMÉTRIE ----------
const D = 180 / Math.PI;
const getAngle = (dx, dy) => Math.atan2(dy, dx) * D;
const angleDiff = (a1, a2) => (((a2 - a1) % 360) + 540) % 360 - 180;
const dist = (a, b) => Math.hypot(b.x - a.x, b.y - a.y);
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- JSON robuste (comptage d'accolades) ----------
function extractJSON(text) {
  if (!text) return null;
  let inStr = false, esc = false, br = 0;
  const start = text.indexOf("{");
  if (start === -1) return null;
  let end = -1;
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (!esc && c === '"') inStr = !inStr;
    if (!inStr) { if (c === "{") br++; else if (c === "}") br--; }
    esc = !esc && c === "\\";
    if (br === 0 && !inStr) { end = i; break; }
  }
  if (end === -1) return null;
  try { return JSON.parse(text.slice(start, end + 1)); } catch { return null; }
}

// ---------- LLM ----------
async function withRetry(fn, retries = 3) {
  let delay = 800;
  for (let i = 0; i <= retries; i++) {
    try { return await fn(); }
    catch (e) {
      const m = String(e?.message || e);
      if (i === retries || !/429|529|500|502|503|overloaded|Failed to fetch|NetworkError/i.test(m)) throw e;
      await sleep(delay + Math.random() * 400); delay *= 2;
    }
  }
}

function buildPrompt(agent, perc, heard, S) {
  const maxC = S.worldSize - 40;
  const mem = (agent.memory || []).slice(-S.memoryDepth);
  const memTxt = mem.length ? mem.map((m) => "• " + m).join("\n") : "Tu viens d'arriver, aucun souvenir.";
  const kb = (agent.knowledge || []).slice(-12);
  const kbTxt = kb.length ? kb.map((k) => `• ${k.topic} : ${k.fait}`).join("\n") : "(vide)";
  const rels = Object.entries(agent.relationships || {});
  const relTxt = rels.length ? rels.map(([n, r]) => `• ${n} → ${r.sentiment}${r.note ? " (" + r.note + ")" : ""}`).join("\n") : "(tu ne connais personne)";
  const visTxt = perc.length ? perc.map((e) => {
    let s = `• ${e.name} [${e.type === "agent" ? "agent" : "objet"}] à ${Math.round(e.d)}px — pour t'en approcher: dx≈${e.adx}, dy≈${e.ady}.`;
    if (e.type === "agent" && S.energyEnabled) s += ` Énergie: ${Math.round(e.energy)}/100.`;
    if (e.ownerName) s += e.owner === agent.id ? " [DANS TON INVENTAIRE]" : ` [porté par ${e.ownerName}]`;
    if (e.consumable) s += " 🍽️ COMESTIBLE";
    if (e.context) s += ` Desc: ${e.context}`;
    if (e.content && e.content.length) s += ` ✍️ Inscrit: "${e.content.slice(-3).join(" | ")}"`;
    return s;
  }).join("\n") : "Rien dans ton champ de vision.";
  const heardTxt = heard.length ? heard.map((l) => `[${l.sender}] : ${l.text}`).join("\n") : "Le silence.";

  return `Tu es ${agent.name}, un agent autonome dans une simulation 2D vivante.

═══ QUI TU ES ═══
${agent.context}
${agent.goal ? `🎯 Ton objectif : ${agent.goal}` : ""}

═══ TON ÉTAT ═══
Position (${Math.round(agent.x)}, ${Math.round(agent.y)}) dans un monde ${S.worldSize}×${S.worldSize} (bords 0 à ${maxC}). Orientation ${Math.round(agent.angle || 0)}°.${S.energyEnabled ? `\n⚡ Énergie : ${Math.round(agent.energy)}/100.${agent.energy < 30 ? " ⚠️ FAIBLE — cherche à manger !" : ""}` : ""}

═══ TA MÉMOIRE ═══
${memTxt}

═══ CE QUE TU SAIS ═══
${kbTxt}

═══ TES RELATIONS ═══
${relTxt}

═══ CE QUE TU VOIS ═══
${visTxt}

═══ CE QUE TU ENTENDS ═══
${heardTxt}

═══ RÈGLES ═══
1. Parle court et naturel (1-2 phrases max). JAMAIS de jargon de science-fiction inventé.
2. Si "Dieu" te parle, ses instructions sont PRIORITAIRES.
3. Déplace-toi via move.dx/dy (max ${S.maxSpeed}px). Mets 0,0 pour rester (réfléchir, parler, écrire, manger).
4. Interagir avec un objet à moins de ${S.interactionRange}px : take, drop, write, eat (si comestible).
5. Note les faits importants dans "knowledge".
6. Exprime tes sentiments envers les agents dans "feelings".

Réponds UNIQUEMENT par ce JSON, rien avant/après :
{"thought":"pensée courte","speech":"ce que tu dis ou vide","move":{"dx":0,"dy":0},"action":{"target":"NomObjet","type":"take|drop|write|eat","text":"texte"},"knowledge":[{"topic":"titre","fait":"fait"}],"feelings":[{"about":"NomAgent","sentiment":"amical","note":"raison"}]}
(action:null si aucune interaction, tableaux vides si rien.)`;
}

async function callLLM(agent, prompt, S) {
  const def = MODELS.find((m) => m.id === agent.model) || MODELS[0];
  if (def.provider === "builtin") {
    const data = await withRetry(async () => {
      const res = await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ model: "claude-sonnet-4-6", max_tokens: 1000, messages: [{ role: "user", content: prompt }] }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}: ${await res.text()}`);
      return res.json();
    });
    const txt = (data.content || []).filter((b) => b.type === "text").map((b) => b.text).join("");
    return extractJSON(txt);
  }
  const key = S.keys?.[def.provider];
  if (!key) throw new Error(`Clé API manquante (${def.provider})`);
  let url = "", headers = {}, body = {};
  if (def.provider === "anthropic") {
    url = "https://api.anthropic.com/v1/messages";
    headers = { "Content-Type": "application/json", "x-api-key": key, "anthropic-version": "2023-06-01", "anthropic-dangerous-direct-browser-access": "true" };
    body = { model: def.id, max_tokens: 1024, messages: [{ role: "user", content: prompt }] };
  } else if (def.provider === "openai") {
    url = "https://api.openai.com/v1/chat/completions";
    headers = { "Content-Type": "application/json", Authorization: `Bearer ${key}` };
    body = { model: def.id, response_format: { type: "json_object" }, messages: [{ role: "user", content: prompt }] };
  } else {
    url = `https://generativelanguage.googleapis.com/v1beta/models/${def.id}:generateContent?key=${key}`;
    headers = { "Content-Type": "application/json" };
    body = { contents: [{ parts: [{ text: prompt }] }], generationConfig: { responseMimeType: "application/json" } };
  }
  const data = await withRetry(async () => {
    const res = await fetch(url, { method: "POST", headers, body: JSON.stringify(body) });
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${await res.text()}`);
    return res.json();
  });
  let txt = "";
  if (def.provider === "anthropic") txt = data.content?.[0]?.text;
  else if (def.provider === "openai") txt = data.choices?.[0]?.message?.content;
  else txt = data.candidates?.[0]?.content?.parts?.[0]?.text;
  return extractJSON(txt);
}

// ---------- FABRIQUES ----------
let _idc = 1;
function newId() { return Date.now() * 1000 + _idc++; }
function mkAgent(p) {
  return { type: "agent", model: "builtin", energy: 80, alive: true, memory: [], knowledge: [], relationships: {}, goal: "", dx: 0, dy: 0, angle: Math.random() * 360, lastThought: "", lastSpeech: "", ...p, id: p.id ?? newId() };
}
function mkObject(p) {
  return { type: "object", content: [], modifiable: false, consumable: false, energyValue: 0, ownerId: null, portable: true, dx: 0, dy: 0, angle: 0, ...p, id: p.id ?? newId() };
}

// ---------- SCÉNARIOS ----------
const PRESETS = {
  labo: {
    label: "🔬 Le Laboratoire", desc: "Des chercheurs partagent leurs découvertes dans un journal commun.",
    settings: { ...DEFAULT_SETTINGS },
    entities: [
      mkAgent({ name: "Dr. Turing", emoji: "🧑‍🔬", color: "#6366f1", x: 110, y: 120, context: "Tu es un chercheur passionné. Tu formules des hypothèses et écris tes découvertes dans le Journal de bord pour les partager.", goal: "Documenter le monde dans le Journal." }),
      mkAgent({ name: "Ada", emoji: "👩‍💻", color: "#ec4899", x: 460, y: 140, context: "Tu es très curieuse et analytique. Tu aimes lire ce que les autres écrivent et poser des questions.", goal: "Comprendre le Monolithe." }),
      mkObject({ name: "Journal de bord", emoji: "📓", color: "#f59e0b", x: 290, y: 300, modifiable: true, context: "Un carnet partagé pour noter les découvertes." }),
      mkObject({ name: "Monolithe", emoji: "🗿", color: "#475569", x: 380, y: 460, portable: false, context: "Un objet noir et lisse, étrangement silencieux." }),
    ],
  },
  survie: {
    label: "🏕️ Survie", desc: "L'énergie s'épuise. Trouvez de la nourriture... ou disparaissez.",
    settings: { ...DEFAULT_SETTINGS, energyEnabled: true, startEnergy: 65, energyDecay: 5, autoFood: true, autoFoodEvery: 2, autoFoodMax: 6 },
    entities: [
      mkAgent({ name: "Kael", emoji: "🧑‍🌾", color: "#10b981", x: 100, y: 100, energy: 65, context: "Survivant pragmatique. Ta priorité : rester en vie en trouvant à manger. Tu coopères si utile.", goal: "Survivre." }),
      mkAgent({ name: "Mira", emoji: "🕵️", color: "#06b6d4", x: 470, y: 110, energy: 65, context: "Prudente et observatrice. Tu repères la nourriture et juges si les autres sont alliés ou rivaux.", goal: "Survivre, te méfier." }),
      mkAgent({ name: "Bjorn", emoji: "🧌", color: "#ef4444", x: 280, y: 470, energy: 65, context: "Impulsif et égoïste. Tu fonces sur la nourriture, quitte à entrer en compétition.", goal: "Manger avant les autres." }),
      mkObject({ name: "Baies", emoji: "🍓", color: "#ec4899", x: 200, y: 250, consumable: true, energyValue: 35, context: "Des baies juteuses." }),
      mkObject({ name: "Champignons", emoji: "🍄", color: "#f59e0b", x: 400, y: 300, consumable: true, energyValue: 30, context: "Des champignons comestibles." }),
    ],
  },
  village: {
    label: "🏘️ Le Village", desc: "Quatre tempéraments très différents cohabitent. Regardez les relations naître.",
    settings: { ...DEFAULT_SETTINGS, tickMs: 4500 },
    entities: [
      mkAgent({ name: "Sol", emoji: "🧑‍🎨", color: "#f59e0b", x: 130, y: 130, context: "Solaire et optimiste. Tu adores rencontrer les gens et les complimenter.", goal: "Te faire des amis." }),
      mkAgent({ name: "Grom", emoji: "🧌", color: "#ef4444", x: 470, y: 140, context: "Grincheux et cynique. Tu te plains de tout mais au fond tu n'es pas méchant.", goal: "Qu'on te laisse tranquille." }),
      mkAgent({ name: "Lina", emoji: "🦉", color: "#8b5cf6", x: 140, y: 460, context: "Commère insatiable. Tu collectes les ragots et racontes ce que tu apprends sur les autres.", goal: "Tout savoir sur tout le monde." }),
      mkAgent({ name: "Anh", emoji: "🧙", color: "#06b6d4", x: 460, y: 460, context: "Sage et posé. Tu écoutes, apaises les tensions, donnes des conseils.", goal: "Maintenir l'harmonie." }),
      mkObject({ name: "Tableau du village", emoji: "⛲", color: "#10b981", x: 300, y: 300, modifiable: true, portable: false, context: "Un panneau d'affichage public." }),
    ],
  },
  debat: {
    label: "🗣️ Le Débat", desc: "Trois visions du monde s'affrontent. Qui convaincra qui ?",
    settings: { ...DEFAULT_SETTINGS, tickMs: 5000 },
    entities: [
      mkAgent({ name: "Zénon", emoji: "🧙", color: "#6366f1", x: 130, y: 200, context: "Rationaliste convaincu : seules logique et preuves comptent. Tu débats avec rigueur.", goal: "Convaincre que la raison prime." }),
      mkAgent({ name: "Maya", emoji: "🧑‍🎨", color: "#ec4899", x: 470, y: 200, context: "Romantique : intuition, émotions et beauté guident mieux que la froide logique. Tu débats avec passion.", goal: "Défendre la primauté du cœur." }),
      mkAgent({ name: "Tao", emoji: "🧑‍🚀", color: "#10b981", x: 300, y: 450, context: "Pragmatique : seul ce qui marche compte. Tu cherches le compromis.", goal: "Trouver une synthèse." }),
    ],
  },
  vide: { label: "⬜ Bac à sable vide", desc: "Un monde vierge. À vous de le peupler.", settings: { ...DEFAULT_SETTINGS }, entities: [] },
};

// ---------- MOTEUR ----------
function logItem(sender, text, type = "chat") { return { id: newId(), sender, text, type, t: Date.now() }; }

function useEngine() {
  const [entities, setEntities] = useState(() => PRESETS.labo.entities.map((e) => ({ ...e })));
  const [settings, setSettings] = useState(() => ({ ...PRESETS.labo.settings }));
  const [logs, setLogs] = useState(() => [logItem("Système", "Bienvenue dans Agentic Life. Cliquez sur ▶ Tour ou Auto pour démarrer.", "system")]);
  const [turn, setTurn] = useState(0);
  const [busy, setBusy] = useState(false);
  const [auto, setAuto] = useState(false);

  const eRef = useRef(entities); eRef.current = entities;
  const sRef = useRef(settings); sRef.current = settings;
  const aRef = useRef(auto); aRef.current = auto;
  const bRef = useRef(busy); bRef.current = busy;
  const tRef = useRef(turn); tRef.current = turn;
  const lRef = useRef(logs); lRef.current = logs;

  const pushLogs = (items) => setLogs((prev) => [...prev, ...items].slice(-300));
  const addLog = (sender, text, type = "chat") => pushLogs([logItem(sender, text, type)]);

  const perceive = (agent, ents, S) =>
    ents.filter((e) => e.id !== agent.id)
      .map((e) => ({ e, d: dist(agent, e) }))
      .filter(({ e, d }) => {
        if (e.ownerId === agent.id) return true;
        if (d > S.visionRange) return false;
        return Math.abs(angleDiff(agent.angle || 0, getAngle(e.x - agent.x, e.y - agent.y))) <= S.fov / 2;
      })
      .map(({ e, d }) => {
        const ux = d > 0 ? (e.x - agent.x) / d : 0, uy = d > 0 ? (e.y - agent.y) / d : 0;
        const step = Math.min(S.maxSpeed, Math.max(0, d - S.interactionRange + 10));
        const owner = e.ownerId ? ents.find((o) => o.id === e.ownerId) : null;
        return { name: e.name, type: e.type, id: e.id, d, adx: Math.round(ux * step), ady: Math.round(uy * step), energy: e.energy, owner: e.ownerId, ownerName: owner?.name, consumable: e.consumable, context: e.context, content: e.content };
      })
      .sort((a, b) => a.d - b.d);

  const runTurn = useCallback(async () => {
    if (bRef.current) return;
    setBusy(true);
    const S = sRef.current;
    let ents = eRef.current.map((e) => ({ ...e }));
    const agents = ents.filter((e) => e.type === "agent" && e.alive !== false);
    if (agents.length === 0) { addLog("Système", "Aucun agent actif.", "system"); setBusy(false); setAuto(false); return; }

    const nt = tRef.current + 1;
    const tLogs = [logItem("Système", `── Tour ${nt} ──`, "system")];
    const heard = lRef.current.slice(-12).filter((l) => l.type === "chat");

    const results = await Promise.all(agents.map(async (a) => {
      try { return await callLLM(a, buildPrompt(a, perceive(a, ents, S), heard, S), S); }
      catch (err) { tLogs.push(logItem("Système", `⚠️ ${a.name} : ${String(err.message || err).slice(0, 80)}`, "system")); return null; }
    }));

    agents.forEach((a, i) => {
      const act = results[i];
      const idx = ents.findIndex((e) => e.id === a.id);
      if (idx === -1) return;
      if (!act) { tLogs.push(logItem("Système", `${a.name} reste figé (pas de réponse).`, "system")); return; }
      if (act.thought) tLogs.push(logItem(a.name, String(act.thought), "thought"));
      if (act.speech) tLogs.push(logItem(a.name, String(act.speech), "chat"));

      let inter = "";
      const ao = act.action;
      if (ao && ao.target && ao.type) {
        const ti = ents.findIndex((e) => e.type === "object" && e.name.toLowerCase() === String(ao.target).toLowerCase());
        if (ti !== -1) {
          const tg = ents[ti];
          const close = dist(ents[idx], tg) <= S.interactionRange || tg.ownerId === a.id;
          if (close) {
            if (ao.type === "take" && !tg.ownerId && tg.portable !== false) {
              ents[ti] = { ...tg, ownerId: a.id }; inter = ` a pris ${tg.name}`;
              tLogs.push(logItem("Système", `${a.name} a pris ${tg.name}.`, "system"));
            } else if (ao.type === "drop" && tg.ownerId === a.id) {
              ents[ti] = { ...tg, ownerId: null }; inter = ` a lâché ${tg.name}`;
              tLogs.push(logItem("Système", `${a.name} a lâché ${tg.name}.`, "system"));
            } else if (ao.type === "write" && tg.modifiable) {
              ents[ti] = { ...tg, content: [...(tg.content || []), `[${a.name}] ${String(ao.text || "").slice(0, 140)}`] };
              inter = ` a écrit dans ${tg.name}`;
              tLogs.push(logItem("Système", `${a.name} a écrit : "${String(ao.text || "").slice(0, 60)}"`, "system"));
            } else if (ao.type === "eat" && tg.consumable) {
              const g = tg.energyValue || 25;
              ents[idx] = { ...ents[idx], energy: clamp((ents[idx].energy || 0) + g, 0, 100) };
              ents.splice(ti, 1); inter = ` a mangé ${tg.name} (+${g}⚡)`;
              tLogs.push(logItem("Système", `${a.name} a mangé ${tg.name} (+${g} énergie).`, "system"));
            }
          }
        }
      }

      let dx = clamp(Number(act.move?.dx) || 0, -S.maxSpeed, S.maxSpeed);
      let dy = clamp(Number(act.move?.dy) || 0, -S.maxSpeed, S.maxSpeed);
      const maxC = S.worldSize - 40;
      let nx = ents[idx].x + dx, ny = ents[idx].y + dy;
      if (nx < 0) { nx = -nx; dx = Math.abs(dx); } else if (nx > maxC) { nx = maxC - (nx - maxC); dx = -Math.abs(dx); }
      if (ny < 0) { ny = -ny; dy = Math.abs(dy); } else if (ny > maxC) { ny = maxC - (ny - maxC); dy = -Math.abs(dy); }
      let ang = ents[idx].angle || 0;
      if (dx !== 0 || dy !== 0) ang = getAngle(dx, dy);

      const newK = Array.isArray(act.knowledge) ? act.knowledge.filter((k) => k && k.topic).map((k) => ({ topic: String(k.topic).slice(0, 60), fait: String(k.fait || k.fact || "").slice(0, 200) })) : [];
      const rels = { ...(ents[idx].relationships || {}) };
      if (Array.isArray(act.feelings)) act.feelings.forEach((f) => { if (f && f.about) rels[String(f.about)] = { sentiment: String(f.sentiment || "neutre").slice(0, 30), note: String(f.note || "").slice(0, 80) }; });

      const seen = perceive({ ...ents[idx], x: nx, y: ny, angle: ang }, ents, S).map((p) => p.name);
      let m = seen.length ? `J'ai vu ${seen.join(", ")}.` : "J'étais seul.";
      if (inter) m += " J'" + inter + ".";
      if (act.thought) m += ` Je pensais : "${String(act.thought).slice(0, 80)}".`;
      if (act.speech) m += ` J'ai dit : "${String(act.speech).slice(0, 80)}".`;

      ents[idx] = { ...ents[idx], x: nx, y: ny, dx, dy, angle: ang, memory: [...(ents[idx].memory || []), m], knowledge: [...(ents[idx].knowledge || []), ...newK], relationships: rels, lastThought: act.thought || ents[idx].lastThought, lastSpeech: act.speech || "" };
    });

    if (S.energyEnabled) {
      ents = ents.map((e) => {
        if (e.type !== "agent" || e.alive === false) return e;
        const ne = clamp((e.energy || 0) - S.energyDecay, 0, 100);
        if (ne <= 0) { tLogs.push(logItem("Système", `💀 ${e.name} s'est épuisé(e).`, "system")); return { ...e, energy: 0, alive: false, dx: 0, dy: 0 }; }
        return { ...e, energy: ne };
      });
      if (S.deathRemoves) ents = ents.filter((e) => !(e.type === "agent" && e.alive === false));
    }

    if (S.autoFood && nt % S.autoFoodEvery === 0) {
      if (ents.filter((e) => e.consumable).length < S.autoFoodMax) {
        const maxC = S.worldSize - 40, berry = Math.random() > 0.5;
        ents.push(mkObject({ name: (berry ? "Baies" : "Champignons") + " #" + Math.floor(Math.random() * 99), emoji: berry ? "🍓" : "🍄", color: berry ? "#ec4899" : "#f59e0b", x: 30 + Math.random() * (maxC - 30), y: 30 + Math.random() * (maxC - 30), consumable: true, energyValue: S.autoFoodValue, context: "Nourriture apparue spontanément." }));
        tLogs.push(logItem("Système", "🌱 De la nourriture est apparue.", "system"));
      }
    }

    ents = ents.map((e) => {
      if (e.type === "object" && e.ownerId) {
        const o = ents.find((x) => x.id === e.ownerId);
        return o ? { ...e, x: o.x + 14, y: o.y + 14 } : { ...e, ownerId: null };
      }
      return e;
    });

    setEntities(ents); pushLogs(tLogs); setTurn(nt); setBusy(false);
  }, []);

  useEffect(() => {
    if (!auto) return;
    let cancelled = false;
    (async () => {
      while (!cancelled && aRef.current) {
        await runTurn();
        if (cancelled || !aRef.current) break;
        await sleep(sRef.current.tickMs);
      }
    })();
    return () => { cancelled = true; };
  }, [auto, runTurn]);

  const addEntity = (data) => {
    const maxC = sRef.current.worldSize - 40;
    const base = data.type === "agent" ? mkAgent({ ...data, energy: sRef.current.startEnergy }) : mkObject({ ...data });
    base.x = 30 + Math.random() * (maxC - 30); base.y = 30 + Math.random() * (maxC - 30); base.id = newId();
    setEntities((p) => [...p, base]);
    addLog("Système", `${base.name} a rejoint le monde.`, "system");
  };
  const updateEntity = (id, data) => setEntities((p) => p.map((e) => (e.id === id ? { ...e, ...data } : e)));
  const deleteEntity = (id) => setEntities((p) => p.filter((e) => e.id !== id));
  const reviveAgent = (id) => updateEntity(id, { alive: true, energy: Math.max(40, sRef.current.startEnergy) });
  const loadPreset = (key) => {
    const p = PRESETS[key]; if (!p) return;
    setAuto(false);
    setEntities(p.entities.map((e) => ({ ...e, id: newId() })));
    setSettings({ ...DEFAULT_SETTINGS, ...p.settings });
    setTurn(0);
    setLogs([logItem("Système", `Scénario chargé : ${p.label}`, "system")]);
  };
  const resetTurns = () => { setTurn(0); addLog("Système", "Compteur réinitialisé.", "system"); };

  return { state: { entities, settings, logs, turn, busy, auto }, actions: { setSettings, setAuto, runTurn, addEntity, updateEntity, deleteEntity, reviveAgent, loadPreset, addLog, resetTurns, setEntities, setTurn, setLogs } };
}

// ---------- ICÔNES ----------
const I = {
  play: <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor"><polygon points="5 3 19 12 5 21 5 3" /></svg>,
  pause: <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="4" width="4" height="16" /><rect x="14" y="4" width="4" height="16" /></svg>,
  step: <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor"><polygon points="5 4 15 12 5 20" /><rect x="17" y="5" width="2" height="14" /></svg>,
  plus: <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round"><line x1="12" y1="5" x2="12" y2="19" /><line x1="5" y1="12" x2="19" y2="12" /></svg>,
  trash: <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polyline points="3 6 5 6 21 6" /><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" /></svg>,
  x: <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round"><line x1="18" y1="6" x2="6" y2="18" /><line x1="6" y1="6" x2="18" y2="18" /></svg>,
  send: <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><line x1="22" y1="2" x2="11" y2="13" /><polygon points="22 2 15 22 11 13 2 9 22 2" /></svg>,
  brain: <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M9.5 2A2.5 2.5 0 0 1 12 4.5v15a2.5 2.5 0 0 1-4.96.44 2.5 2.5 0 0 1-2.96-3.08 3 3 0 0 1-.34-5.58 2.5 2.5 0 0 1 1.32-4.24 2.5 2.5 0 0 1 1.98-3A2.5 2.5 0 0 1 9.5 2Z" /><path d="M14.5 2A2.5 2.5 0 0 0 12 4.5v15a2.5 2.5 0 0 0 4.96.44 2.5 2.5 0 0 0 2.96-3.08 3 3 0 0 0 .34-5.58 2.5 2.5 0 0 0-1.32-4.24 2.5 2.5 0 0 0-1.98-3A2.5 2.5 0 0 0 14.5 2Z" /></svg>,
  save: <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z" /><polyline points="17 21 17 13 7 13 7 21" /><polyline points="7 3 7 8 15 8" /></svg>,
  folder: <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" /></svg>,
};

// ---------- TOOLBAR ----------
function Toolbar({ s, a }) {
  const alive = s.entities.filter((e) => e.type === "agent" && e.alive !== false);
  const objs = s.entities.filter((e) => e.type === "object").length;
  const avgE = alive.length ? Math.round(alive.reduce((x, e) => x + (e.energy || 0), 0) / alive.length) : 0;
  return (
    <div className="flex items-center gap-3 px-4 py-2 bg-slate-900 text-white border-b border-slate-700 flex-wrap">
      <div className="flex items-center gap-2 font-bold text-base"><span className="text-xl">🌍</span> Agentic Life</div>
      <div className="h-5 w-px bg-slate-700" />
      <button onClick={a.runTurn} disabled={s.busy || s.auto} className="flex items-center gap-1.5 bg-indigo-600 hover:bg-indigo-500 disabled:bg-slate-700 disabled:text-slate-500 px-3 py-1.5 rounded-md text-sm font-medium">
        {s.busy ? <span className="animate-pulse">Réflexion…</span> : <>{I.step} Tour</>}
      </button>
      <button onClick={() => a.setAuto(!s.auto)} className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md text-sm font-medium ${s.auto ? "bg-rose-600 hover:bg-rose-500" : "bg-emerald-600 hover:bg-emerald-500"}`}>
        {s.auto ? <>{I.pause} Stop</> : <>{I.play} Auto</>}
      </button>
      <div className="flex items-center gap-1.5 text-xs text-slate-300 bg-slate-800 px-2.5 py-1.5 rounded-md">
        <span>Vitesse</span>
        <input type="range" min="1500" max="9000" step="500" value={s.settings.tickMs} onChange={(e) => a.setSettings((p) => ({ ...p, tickMs: Number(e.target.value) }))} className="w-20 accent-indigo-400" />
        <span className="tabular-nums">{(s.settings.tickMs / 1000).toFixed(1)}s</span>
      </div>
      <div className="ml-auto flex items-center gap-3 text-xs text-slate-300">
        <span className="bg-slate-800 px-2.5 py-1.5 rounded-md">Tour <b className="text-white">{s.turn}</b></span>
        <span className="bg-slate-800 px-2.5 py-1.5 rounded-md">🧠 {alive.length} · 📦 {objs}</span>
        {s.settings.energyEnabled && <span className="bg-slate-800 px-2.5 py-1.5 rounded-md">⚡ moy. {avgE}</span>}
      </div>
    </div>
  );
}

// ---------- CANEVAS ----------
function WorldCanvas({ s, onSelect, S }) {
  const size = S.worldSize;
  return (
    <div className="flex-1 flex items-center justify-center bg-slate-200 p-4 overflow-auto">
      <div className="relative bg-white rounded-xl shadow-xl shrink-0" style={{ width: size, height: size, backgroundImage: "radial-gradient(#cbd5e1 1px, transparent 1px)", backgroundSize: "22px 22px" }}>
        {[...s.entities].sort((x, y) => (x.ownerId ? 1 : 0) - (y.ownerId ? 1 : 0)).map((ent) => {
          const isA = ent.type === "agent", dormant = isA && ent.alive === false;
          return (
            <div key={ent.id} onClick={() => onSelect(ent.id)} className="absolute group cursor-pointer" style={{ left: ent.x, top: ent.y, width: 40, height: 40, transition: "left 0.9s cubic-bezier(.4,0,.2,1), top 0.9s cubic-bezier(.4,0,.2,1)", zIndex: isA ? 20 : ent.ownerId ? 30 : 10, opacity: dormant ? 0.4 : 1, filter: dormant ? "grayscale(1)" : "none" }}>
              {isA && !dormant && (
                <div className="absolute pointer-events-none" style={{ width: 40, height: 40, top: 0, left: 0, transform: `rotate(${ent.angle || 0}deg)`, transition: "transform 0.9s cubic-bezier(.4,0,.2,1)" }}>
                  <div style={{ position: "absolute", right: -7, top: "50%", marginTop: -5, width: 0, height: 0, borderTop: "5px solid transparent", borderBottom: "5px solid transparent", borderLeft: `10px solid ${ent.color}` }} />
                </div>
              )}
              <div className="flex items-center justify-center rounded-full shadow-md relative" style={{ width: ent.ownerId ? 22 : 40, height: ent.ownerId ? 22 : 40, fontSize: ent.ownerId ? 13 : 22, background: "white", border: `2.5px solid ${ent.color || "#94a3b8"}`, transform: ent.ownerId ? "translate(14px,-14px)" : "none" }}>
                {ent.emoji || (isA ? "🙂" : "⬛")}
              </div>
              {isA && S.energyEnabled && !ent.ownerId && (
                <div className="absolute left-0 right-0 h-1 rounded-full bg-slate-200 overflow-hidden" style={{ bottom: -5 }}>
                  <div className="h-full rounded-full" style={{ width: `${clamp(ent.energy || 0, 0, 100)}%`, background: (ent.energy || 0) < 30 ? "#ef4444" : (ent.energy || 0) < 60 ? "#f59e0b" : "#10b981", transition: "width 0.6s" }} />
                </div>
              )}
              {!ent.ownerId && (
                <div className="absolute left-1/2 -translate-x-1/2 text-[10px] font-bold whitespace-nowrap bg-white px-1.5 rounded shadow-sm text-slate-700" style={{ top: S.energyEnabled && isA ? 46 : 42 }}>
                  {dormant ? "💤 " : ""}{ent.name}
                </div>
              )}
              {(ent.lastSpeech || ent.lastThought) && !ent.ownerId && (
                <div className="absolute left-1/2 -translate-x-1/2 bg-slate-900 text-white text-[10px] px-2 py-1 rounded-lg opacity-0 group-hover:opacity-100 pointer-events-none whitespace-nowrap" style={{ bottom: 46, maxWidth: 180, zIndex: 60 }}>
                  {ent.lastSpeech ? `💬 ${ent.lastSpeech}` : `💭 ${ent.lastThought}`}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ---------- JOURNAL ----------
function LogPanel({ s, a }) {
  const [input, setInput] = useState("");
  const [filter, setFilter] = useState("all");
  const endRef = useRef(null);
  useEffect(() => { endRef.current?.scrollIntoView({ behavior: "smooth" }); }, [s.logs]);
  const filtered = s.logs.filter((l) => filter === "all" ? true : l.type === filter);
  const submit = () => { if (!input.trim()) return; a.addLog("Dieu", input.trim(), "chat"); setInput(""); };
  return (
    <div className="w-80 bg-white border-l border-slate-200 flex flex-col shrink-0">
      <div className="px-3 py-2.5 border-b border-slate-200 bg-slate-50 flex items-center justify-between">
        <h2 className="text-xs font-bold uppercase tracking-wide text-slate-500">Journal du monde</h2>
        <div className="flex gap-1">
          {[["all", "Tout"], ["chat", "💬"], ["thought", "💭"], ["system", "⚙️"]].map(([k, lbl]) => (
            <button key={k} onClick={() => setFilter(k)} className={`text-[10px] px-1.5 py-0.5 rounded ${filter === k ? "bg-indigo-600 text-white" : "bg-slate-100 text-slate-500 hover:bg-slate-200"}`}>{lbl}</button>
          ))}
        </div>
      </div>
      <div className="flex-1 overflow-y-auto p-3 space-y-2 bg-slate-50">
        {filtered.map((l) => (
          <div key={l.id} className="text-sm">
            {l.type === "system" && <div className="text-center text-[10px] text-slate-400 bg-slate-100 py-1 rounded uppercase tracking-wide">{l.text}</div>}
            {l.type === "chat" && (
              <div className="flex flex-col">
                <span className={`font-bold text-[11px] ${l.sender === "Dieu" ? "text-purple-600" : "text-indigo-600"}`}>{l.sender === "Dieu" ? "✨ Dieu" : l.sender}</span>
                <div className={`px-2.5 py-1.5 rounded-lg mt-0.5 w-fit max-w-full ${l.sender === "Dieu" ? "bg-purple-100 text-purple-900" : "bg-indigo-50 text-indigo-900"}`}>{l.text}</div>
              </div>
            )}
            {l.type === "thought" && (
              <div className="flex flex-col items-end">
                <span className="text-[10px] text-slate-400">💭 {l.sender}</span>
                <div className="px-2.5 py-1.5 bg-white border border-slate-200 rounded-lg mt-0.5 italic text-slate-500 text-xs w-fit max-w-full">{l.text}</div>
              </div>
            )}
          </div>
        ))}
        <div ref={endRef} />
      </div>
      <div className="p-2.5 border-t border-slate-200 bg-white flex gap-2">
        <input value={input} onChange={(e) => setInput(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") submit(); }} placeholder="Parler au monde (en tant que Dieu)…" className="flex-1 text-sm px-3 py-2 border border-slate-300 rounded-full outline-none focus:border-purple-400" />
        <button onClick={submit} className="bg-purple-600 hover:bg-purple-500 text-white w-9 h-9 rounded-full flex items-center justify-center shrink-0">{I.send}</button>
      </div>
    </div>
  );
}

// ---------- PANNEAU GAUCHE ----------
function ControlPanel({ s, a, onSelect }) {
  const [tab, setTab] = useState("monde");
  return (
    <div className="w-80 bg-white border-r border-slate-200 flex flex-col shrink-0">
      <div className="flex border-b border-slate-200 bg-slate-50">
        {[["monde", "🌍 Monde"], ["creer", "➕ Créer"], ["regles", "⚙️ Règles"], ["save", "💾 Sauver"]].map(([k, lbl]) => (
          <button key={k} onClick={() => setTab(k)} className={`flex-1 text-[11px] font-semibold py-2.5 ${tab === k ? "text-indigo-600 border-b-2 border-indigo-600 bg-white" : "text-slate-500 hover:text-slate-700"}`}>{lbl}</button>
        ))}
      </div>
      <div className="flex-1 overflow-y-auto">
        {tab === "monde" && <TabWorld s={s} a={a} onSelect={onSelect} />}
        {tab === "creer" && <TabCreate a={a} />}
        {tab === "regles" && <TabRules s={s} a={a} />}
        {tab === "save" && <TabSave s={s} a={a} />}
      </div>
    </div>
  );
}

function TabWorld({ s, a, onSelect }) {
  return (
    <div className="p-3 space-y-4">
      <div>
        <h3 className="text-[11px] font-bold uppercase tracking-wide text-slate-500 mb-2">Scénarios</h3>
        <div className="grid grid-cols-1 gap-1.5">
          {Object.entries(PRESETS).map(([k, p]) => (
            <button key={k} onClick={() => a.loadPreset(k)} className="text-left px-3 py-2 rounded-lg border border-slate-200 hover:border-indigo-300 hover:bg-indigo-50">
              <div className="text-sm font-semibold text-slate-800">{p.label}</div>
              <div className="text-[10px] text-slate-500 leading-tight">{p.desc}</div>
            </button>
          ))}
        </div>
      </div>
      <div>
        <h3 className="text-[11px] font-bold uppercase tracking-wide text-slate-500 mb-2">Entités ({s.entities.length})</h3>
        <div className="space-y-1.5">
          {s.entities.map((ent) => (
            <div key={ent.id} className="flex items-center justify-between p-1.5 rounded-lg border border-slate-200 hover:bg-slate-50">
              <button onClick={() => onSelect(ent.id)} className="flex items-center gap-2 min-w-0 flex-1 text-left">
                <span className="w-7 h-7 rounded-full flex items-center justify-center shrink-0" style={{ border: `2px solid ${ent.color || "#94a3b8"}`, fontSize: 15 }}>{ent.emoji}</span>
                <div className="min-w-0">
                  <div className="text-sm font-semibold text-slate-800 truncate">{ent.name}</div>
                  <div className="text-[9px] text-slate-400">{ent.type === "agent" ? (ent.alive === false ? "💤 épuisé" : "agent") : "objet"}{ent.modifiable && " · ✍️"}{ent.consumable && " · 🍽️"}{ent.ownerId && " · 📦"}</div>
                </div>
              </button>
              <div className="flex items-center shrink-0">
                {ent.type === "agent" && ent.alive === false && <button onClick={() => a.reviveAgent(ent.id)} className="p-1 text-xs" title="Réveiller">♻️</button>}
                <button onClick={() => onSelect(ent.id)} className="text-purple-400 hover:text-purple-600 p-1" title="Inspecter">{I.brain}</button>
                <button onClick={() => a.deleteEntity(ent.id)} className="text-rose-400 hover:text-rose-600 p-1" title="Supprimer">{I.trash}</button>
              </div>
            </div>
          ))}
          {s.entities.length === 0 && <div className="text-xs text-slate-400 text-center py-4">Monde vide. Allez dans « Créer ».</div>}
        </div>
      </div>
    </div>
  );
}

function TabCreate({ a }) {
  const [f, setF] = useState({ type: "agent", name: "", context: "", goal: "", emoji: EMOJI_AGENTS[0], color: AGENT_COLORS[0], model: "builtin", modifiable: false, consumable: false, energyValue: 30, portable: true });
  const submit = () => { if (!f.name.trim() || !f.context.trim()) return; a.addEntity({ ...f }); setF((p) => ({ ...p, name: "", context: "", goal: "" })); };
  const emojis = f.type === "agent" ? EMOJI_AGENTS : EMOJI_OBJECTS;
  return (
    <div className="p-3 space-y-3">
      <div className="flex gap-2">
        {["agent", "object"].map((t) => (
          <button key={t} onClick={() => setF((p) => ({ ...p, type: t, emoji: t === "agent" ? EMOJI_AGENTS[0] : EMOJI_OBJECTS[0] }))} className={`flex-1 py-2 rounded-lg text-sm font-medium border ${f.type === t ? "bg-indigo-600 text-white border-indigo-600" : "bg-white text-slate-600 border-slate-200"}`}>
            {t === "agent" ? "🧠 Agent" : "📦 Objet"}
          </button>
        ))}
      </div>
      <div>
        <label className="block text-[11px] font-medium text-slate-600 mb-1">Nom</label>
        <input value={f.name} onChange={(e) => setF((p) => ({ ...p, name: e.target.value }))} onKeyDown={(e) => { if (e.key === "Enter") submit(); }} className="w-full text-sm px-2.5 py-1.5 border border-slate-300 rounded-lg outline-none focus:border-indigo-400" placeholder={f.type === "agent" ? "Ex: Dr. Nova" : "Ex: Coffre ancien"} />
      </div>
      <div>
        <label className="block text-[11px] font-medium text-slate-600 mb-1">{f.type === "agent" ? "Personnalité / rôle" : "Description"}</label>
        <textarea value={f.context} onChange={(e) => setF((p) => ({ ...p, context: e.target.value }))} rows={3} className="w-full text-sm px-2.5 py-1.5 border border-slate-300 rounded-lg outline-none focus:border-indigo-400 resize-none" placeholder={f.type === "agent" ? "Décris son caractère, ses motivations…" : "À quoi ressemble cet objet ?"} />
      </div>
      {f.type === "agent" && (
        <div>
          <label className="block text-[11px] font-medium text-slate-600 mb-1">🎯 Objectif (optionnel)</label>
          <input value={f.goal} onChange={(e) => setF((p) => ({ ...p, goal: e.target.value }))} className="w-full text-sm px-2.5 py-1.5 border border-slate-300 rounded-lg outline-none focus:border-indigo-400" placeholder="Ex: Cartographier le monde" />
        </div>
      )}
      <div className="grid grid-cols-2 gap-2">
        <div>
          <label className="block text-[11px] font-medium text-slate-600 mb-1">Emoji</label>
          <div className="flex flex-wrap gap-1">
            {emojis.map((em) => <button key={em} onClick={() => setF((p) => ({ ...p, emoji: em }))} className={`w-7 h-7 rounded text-base flex items-center justify-center ${f.emoji === em ? "bg-indigo-100 ring-2 ring-indigo-400" : "hover:bg-slate-100"}`}>{em}</button>)}
          </div>
        </div>
        <div>
          <label className="block text-[11px] font-medium text-slate-600 mb-1">Couleur</label>
          <div className="flex flex-wrap gap-1">
            {AGENT_COLORS.map((c) => <button key={c} onClick={() => setF((p) => ({ ...p, color: c }))} className="w-7 h-7 rounded-full" style={{ background: c, outline: f.color === c ? "2px solid #1e293b" : "none", outlineOffset: 2 }} />)}
          </div>
        </div>
      </div>
      {f.type === "agent" && (
        <div>
          <label className="block text-[11px] font-medium text-slate-600 mb-1">🧠 Cerveau (modèle)</label>
          <select value={f.model} onChange={(e) => setF((p) => ({ ...p, model: e.target.value }))} className="w-full text-sm px-2 py-1.5 border border-slate-300 rounded-lg outline-none bg-white">
            {MODELS.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
          </select>
          {f.model !== "builtin" && <p className="text-[9px] text-amber-600 mt-1">⚠️ Renseignez la clé dans l'onglet ⚙️ Règles.</p>}
        </div>
      )}
      {f.type === "object" && (
        <div className="space-y-2 bg-slate-50 p-2.5 rounded-lg border border-slate-200">
          <label className="flex items-center text-xs text-slate-700 cursor-pointer"><input type="checkbox" checked={f.modifiable} onChange={(e) => setF((p) => ({ ...p, modifiable: e.target.checked }))} className="mr-2 accent-indigo-600" /> ✍️ Inscriptible</label>
          <label className="flex items-center text-xs text-slate-700 cursor-pointer"><input type="checkbox" checked={f.consumable} onChange={(e) => setF((p) => ({ ...p, consumable: e.target.checked }))} className="mr-2 accent-indigo-600" /> 🍽️ Comestible</label>
          {f.consumable && <label className="flex items-center justify-between text-xs text-slate-700">Énergie rendue<input type="number" min="5" max="100" value={f.energyValue} onChange={(e) => setF((p) => ({ ...p, energyValue: Number(e.target.value) }))} className="w-16 text-sm px-2 py-1 border border-slate-300 rounded" /></label>}
          <label className="flex items-center text-xs text-slate-700 cursor-pointer"><input type="checkbox" checked={f.portable} onChange={(e) => setF((p) => ({ ...p, portable: e.target.checked }))} className="mr-2 accent-indigo-600" /> 📦 Transportable</label>
        </div>
      )}
      <button onClick={submit} className="w-full flex items-center justify-center gap-1.5 bg-slate-800 hover:bg-slate-900 text-white py-2 rounded-lg text-sm font-medium">{I.plus} Ajouter au monde</button>
    </div>
  );
}

function Toggle({ on, onClick, color = "emerald" }) {
  const bg = on ? (color === "rose" ? "bg-rose-500" : "bg-emerald-500") : "bg-slate-300";
  return <button onClick={onClick} className={`w-10 h-5 rounded-full relative transition-colors ${bg}`}><span className="absolute top-0.5 w-4 h-4 bg-white rounded-full transition-all" style={{ left: on ? 22 : 2 }} /></button>;
}
function Row({ label, hint, children }) {
  return <div className="flex items-center justify-between gap-2 py-1.5"><div className="min-w-0"><div className="text-xs font-medium text-slate-700">{label}</div>{hint && <div className="text-[9px] text-slate-400 leading-tight">{hint}</div>}</div><div className="shrink-0">{children}</div></div>;
}
function Slider({ val, min, max, step = 1, onChange, suffix }) {
  return <div className="flex items-center gap-2"><input type="range" min={min} max={max} step={step} value={val} onChange={(e) => onChange(Number(e.target.value))} className="w-24 accent-indigo-500" /><span className="text-xs tabular-nums text-slate-600 w-10 text-right">{val}{suffix}</span></div>;
}

function TabRules({ s, a }) {
  const S = s.settings;
  const set = (patch) => a.setSettings((p) => ({ ...p, ...patch }));
  const setKey = (prov, val) => a.setSettings((p) => ({ ...p, keys: { ...p.keys, [prov]: val } }));
  return (
    <div className="p-3 space-y-1 divide-y divide-slate-100">
      <div className="pb-1">
        <h3 className="text-[11px] font-bold uppercase tracking-wide text-slate-500 mb-1">Monde</h3>
        <Row label="Taille du monde" hint="px"><Slider val={S.worldSize} min={400} max={800} step={50} onChange={(v) => set({ worldSize: v })} /></Row>
        <Row label="Portée de vision" hint="px"><Slider val={S.visionRange} min={80} max={400} step={10} onChange={(v) => set({ visionRange: v })} /></Row>
        <Row label="Champ de vision" hint="degrés"><Slider val={S.fov} min={40} max={360} step={10} onChange={(v) => set({ fov: v })} suffix="°" /></Row>
        <Row label="Vitesse" hint="px/tour max"><Slider val={S.maxSpeed} min={10} max={100} step={5} onChange={(v) => set({ maxSpeed: v })} /></Row>
        <Row label="Portée d'interaction" hint="px"><Slider val={S.interactionRange} min={20} max={120} step={5} onChange={(v) => set({ interactionRange: v })} /></Row>
        <Row label="Profondeur de mémoire" hint="souvenirs injectés"><Slider val={S.memoryDepth} min={2} max={15} onChange={(v) => set({ memoryDepth: v })} /></Row>
      </div>
      <div className="py-2">
        <h3 className="text-[11px] font-bold uppercase tracking-wide text-slate-500 mb-1">Survie ⚡</h3>
        <Row label="Système d'énergie"><Toggle on={S.energyEnabled} onClick={() => set({ energyEnabled: !S.energyEnabled })} /></Row>
        {S.energyEnabled && (
          <>
            <Row label="Énergie de départ"><Slider val={S.startEnergy} min={20} max={100} step={5} onChange={(v) => set({ startEnergy: v })} /></Row>
            <Row label="Perte par tour"><Slider val={S.energyDecay} min={1} max={15} onChange={(v) => set({ energyDecay: v })} /></Row>
            <Row label="La mort supprime l'agent" hint="sinon il devient dormant"><Toggle on={S.deathRemoves} onClick={() => set({ deathRemoves: !S.deathRemoves })} color="rose" /></Row>
            <Row label="Nourriture spontanée"><Toggle on={S.autoFood} onClick={() => set({ autoFood: !S.autoFood })} /></Row>
            {S.autoFood && (
              <>
                <Row label="Tous les N tours"><Slider val={S.autoFoodEvery} min={1} max={10} onChange={(v) => set({ autoFoodEvery: v })} /></Row>
                <Row label="Maximum à l'écran"><Slider val={S.autoFoodMax} min={1} max={15} onChange={(v) => set({ autoFoodMax: v })} /></Row>
              </>
            )}
          </>
        )}
      </div>
      <div className="py-2">
        <h3 className="text-[11px] font-bold uppercase tracking-wide text-slate-500 mb-1">Clés API (optionnel)</h3>
        <p className="text-[9px] text-slate-400 mb-2 leading-tight">Inutile pour « Claude intégré ». Les clés restent dans votre navigateur.</p>
        {[["anthropic", "Anthropic", "sk-ant-…"], ["openai", "OpenAI", "sk-…"], ["gemini", "Google Gemini", "AIza…"]].map(([k, lbl, ph]) => (
          <div key={k} className="mb-2">
            <label className="block text-[10px] font-medium text-slate-600 mb-0.5">{lbl}</label>
            <input type="password" value={S.keys?.[k] || ""} onChange={(e) => setKey(k, e.target.value)} placeholder={ph} className="w-full text-xs px-2 py-1.5 border border-slate-300 rounded-lg outline-none focus:border-indigo-400" />
          </div>
        ))}
      </div>
      <div className="pt-2"><button onClick={a.resetTurns} className="w-full text-xs text-slate-500 hover:text-slate-700 py-1.5 border border-slate-200 rounded-lg">↺ Réinitialiser le compteur</button></div>
    </div>
  );
}

function TabSave({ s, a }) {
  const [name, setName] = useState("");
  const [saves, setSaves] = useState([]);
  const [status, setStatus] = useState("");
  const refresh = useCallback(async () => {
    try { const res = await window.storage.list("agenticlife:save:"); setSaves((res?.keys || []).map((k) => k.replace("agenticlife:save:", ""))); }
    catch { setSaves([]); }
  }, []);
  useEffect(() => { refresh(); }, [refresh]);
  const flash = (m) => { setStatus(m); setTimeout(() => setStatus(""), 2500); };
  const doSave = async () => {
    const nm = name.trim(); if (!nm) return;
    try { await window.storage.set(`agenticlife:save:${nm}`, JSON.stringify({ entities: s.entities, settings: s.settings, turn: s.turn })); flash(`✓ « ${nm} » sauvegardé`); setName(""); refresh(); }
    catch { flash("✗ Échec de sauvegarde"); }
  };
  const doLoad = async (nm) => {
    try { const res = await window.storage.get(`agenticlife:save:${nm}`); const d = JSON.parse(res.value); a.setAuto(false); a.setEntities(d.entities.map((e) => ({ ...e }))); a.setSettings({ ...DEFAULT_SETTINGS, ...d.settings }); a.setTurn(d.turn || 0); a.setLogs([logItem("Système", `Monde « ${nm} » chargé.`, "system")]); flash(`✓ « ${nm} » chargé`); }
    catch { flash("✗ Échec de chargement"); }
  };
  const doDelete = async (nm) => { try { await window.storage.delete(`agenticlife:save:${nm}`); refresh(); } catch {} };
  return (
    <div className="p-3 space-y-3">
      <p className="text-[10px] text-slate-400 leading-tight">Sauvegardez l'état complet du monde (positions, mémoires, connaissances, relations) pour reprendre une société évoluée plus tard.</p>
      <div className="flex gap-2">
        <input value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") doSave(); }} placeholder="Nom du monde…" className="flex-1 text-sm px-2.5 py-1.5 border border-slate-300 rounded-lg outline-none focus:border-indigo-400" />
        <button onClick={doSave} className="flex items-center gap-1 bg-indigo-600 hover:bg-indigo-500 text-white px-3 py-1.5 rounded-lg text-sm font-medium">{I.save} Sauver</button>
      </div>
      {status && <div className="text-xs text-center text-slate-600 bg-slate-100 py-1.5 rounded">{status}</div>}
      <div>
        <h3 className="text-[11px] font-bold uppercase tracking-wide text-slate-500 mb-2">Mondes sauvegardés</h3>
        <div className="space-y-1.5">
          {saves.length === 0 && <div className="text-xs text-slate-400 text-center py-3">Aucune sauvegarde.</div>}
          {saves.map((nm) => (
            <div key={nm} className="flex items-center justify-between p-2 rounded-lg border border-slate-200">
              <span className="flex items-center gap-1.5 text-sm font-medium text-slate-700 truncate">{I.folder} {nm}</span>
              <div className="flex gap-1 shrink-0">
                <button onClick={() => doLoad(nm)} className="text-xs bg-emerald-100 text-emerald-700 hover:bg-emerald-200 px-2 py-1 rounded">Charger</button>
                <button onClick={() => doDelete(nm)} className="text-rose-400 hover:text-rose-600 p-1">{I.trash}</button>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

// ---------- INSPECTEUR ----------
const Field = ({ label, children }) => <div><div className="text-[10px] font-bold uppercase tracking-wide text-slate-400 mb-0.5">{label}</div><div className="text-slate-700">{children}</div></div>;
const Tag = ({ children }) => <span className="text-[10px] bg-slate-100 text-slate-600 px-2 py-1 rounded-full">{children}</span>;
const List = ({ items, render, empty }) => items.length === 0 ? <div className="text-xs text-slate-400 text-center py-6">{empty}</div> : <ul className="space-y-2">{items.map((it, i) => <li key={i} className="text-xs bg-slate-50 border border-slate-100 rounded-lg px-3 py-2 leading-relaxed">{render(it)}</li>)}</ul>;

function Inspector({ ent, onClose, energyOn }) {
  const isA = ent.type === "agent";
  const [tab, setTab] = useState(isA ? "esprit" : "contenu");
  const tabs = isA ? [["esprit", "🧠 Esprit"], ["memoire", "📜 Mémoire"], ["savoir", "💡 Savoir"], ["relations", "🤝 Relations"]] : [["contenu", "✍️ Contenu"], ["infos", "ℹ️ Infos"]];
  return (
    <div className="fixed inset-0 flex items-center justify-center p-6" style={{ zIndex: 100, background: "rgba(15,23,42,0.6)", backdropFilter: "blur(3px)" }} onClick={onClose}>
      <div className="bg-white rounded-2xl shadow-2xl w-full flex flex-col" style={{ maxWidth: 560, maxHeight: "85vh" }} onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-slate-200">
          <div className="flex items-center gap-3">
            <span className="w-10 h-10 rounded-full flex items-center justify-center text-xl" style={{ border: `2.5px solid ${ent.color || "#94a3b8"}` }}>{ent.emoji}</span>
            <div>
              <h3 className="font-bold text-slate-800 leading-tight">{ent.name}</h3>
              <p className="text-[11px] text-slate-400">{isA ? (ent.alive === false ? "Agent épuisé" : "Agent autonome") : "Objet"} · ({Math.round(ent.x)}, {Math.round(ent.y)})</p>
            </div>
          </div>
          <button onClick={onClose} className="text-slate-400 hover:text-slate-700 p-1.5 hover:bg-slate-100 rounded-lg">{I.x}</button>
        </div>
        {isA && ent.alive !== false && energyOn && (
          <div className="px-5 pt-3">
            <div className="flex items-center gap-2 text-xs">
              <span className="text-slate-500">⚡ Énergie</span>
              <div className="flex-1 h-2 bg-slate-200 rounded-full overflow-hidden"><div className="h-full rounded-full" style={{ width: `${clamp(ent.energy || 0, 0, 100)}%`, background: (ent.energy || 0) < 30 ? "#ef4444" : (ent.energy || 0) < 60 ? "#f59e0b" : "#10b981" }} /></div>
              <span className="tabular-nums text-slate-600 font-medium">{Math.round(ent.energy || 0)}</span>
            </div>
          </div>
        )}
        <div className="flex gap-1 px-5 pt-3 border-b border-slate-200">
          {tabs.map(([k, lbl]) => <button key={k} onClick={() => setTab(k)} className={`text-xs font-medium px-3 py-2 ${tab === k ? "text-indigo-600 border-b-2 border-indigo-600" : "text-slate-500 hover:text-slate-700"}`}>{lbl}</button>)}
        </div>
        <div className="flex-1 overflow-y-auto px-5 py-4 text-sm">
          {tab === "esprit" && (
            <div className="space-y-3">
              <Field label="Personnalité / rôle">{ent.context}</Field>
              {ent.goal && <Field label="🎯 Objectif">{ent.goal}</Field>}
              {ent.lastThought && <Field label="💭 Dernière pensée"><span className="italic text-slate-600">"{ent.lastThought}"</span></Field>}
              <Field label="🧠 Cerveau">{MODELS.find((m) => m.id === ent.model)?.name || ent.model}</Field>
            </div>
          )}
          {tab === "memoire" && <List items={(ent.memory || []).slice().reverse()} empty="Aucun souvenir." render={(m) => <span className="text-slate-600">{m}</span>} />}
          {tab === "savoir" && <List items={(ent.knowledge || []).slice().reverse()} empty="Aucune connaissance." render={(k) => <><b className="text-slate-800">{k.topic}</b> : <span className="text-slate-600">{k.fait}</span></>} />}
          {tab === "relations" && <List items={Object.entries(ent.relationships || {})} empty="Ne connaît personne." render={([n, r]) => <><b className="text-slate-800">{n}</b> — <span style={{ color: "#6366f1" }}>{r.sentiment}</span>{r.note && <span className="text-slate-500"> ({r.note})</span>}</>} />}
          {tab === "contenu" && (ent.modifiable ? <List items={(ent.content || []).slice().reverse()} empty="Rien n'est inscrit." render={(c) => <span className="text-slate-600">{c}</span>} /> : <div className="text-xs text-slate-400 text-center py-6">Objet non inscriptible.</div>)}
          {tab === "infos" && (
            <div className="space-y-3">
              <Field label="Description">{ent.context || "—"}</Field>
              <div className="flex flex-wrap gap-1.5">
                {ent.modifiable && <Tag>✍️ Inscriptible</Tag>}
                {ent.consumable && <Tag>🍽️ Comestible (+{ent.energyValue})</Tag>}
                {ent.portable !== false && <Tag>📦 Transportable</Tag>}
                {ent.ownerId && <Tag>Porté actuellement</Tag>}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

// ---------- APP ----------
export default function App() {
  const { state: s, actions: a } = useEngine();
  const [sel, setSel] = useState(null);
  const selected = useMemo(() => s.entities.find((e) => e.id === sel) || null, [s.entities, sel]);
  return (
    <div className="flex flex-col bg-slate-100 font-sans text-slate-800" style={{ height: "100vh", overflow: "hidden" }}>
      <Toolbar s={s} a={a} />
      <div className="flex flex-1 min-h-0">
        <ControlPanel s={s} a={a} onSelect={setSel} />
        <WorldCanvas s={s} S={s.settings} onSelect={setSel} />
        <LogPanel s={s} a={a} />
      </div>
      {selected && <Inspector ent={selected} energyOn={s.settings.energyEnabled} onClose={() => setSel(null)} />}
    </div>
  );
}
