// Serveur d'envoi des notifications (Worker Cloudflare).
// Secret requis : VAPID_KEY (contenu de cle-secrete.txt). Stockage KV « KV » : seulement pour le rappel quotidien
// (adresse de notification, clés de chiffrement du téléphone, dernier jour fait, série), et blocs chiffrés
// sur le téléphone pour le duel du jour (8 jours), le changement de téléphone (24 heures), la sauvegarde
// automatique (180 jours après la dernière copie) et le classement de la semaine (21 jours).
const SITE = 'https://simsim-1705.github.io';
const HOSTS = ['fcm.googleapis.com', 'push.apple.com', 'push.services.mozilla.com', 'notify.windows.com'];
const DELAY = 15000;
const MAX_SUBS = 40;
// Invitations : le serveur compose lui-même la phrase, aucun texte libre ne passe.
const INVITES = { orapa: "une partie d'Orapa Mine", codenames: 'une partie de Codenames Duo', skyjo: 'un Skyjo', yams: 'un Yams' };
const REMIND_HOUR = 20;
// Tour de jeu : phrases fixes, où seuls le pseudo et le jeu changent.
const AU = { orapa: 'à Orapa Mine', codenames: 'à Codenames Duo', skyjo: 'au Skyjo', yams: 'au Yams' };
const DE = { orapa: "d'Orapa Mine", codenames: 'de Codenames Duo', skyjo: 'de Skyjo', yams: 'de Yams' };
const TURNS = {
  turn: (n, g) => `${n} a joué ${AU[g]}, à vous.`, end: (n, g) => `${n} a terminé la partie ${DE[g]}.`,
  rematch: (n, g) => `${n} veut une revanche ${AU[g]}.`, start: (n, g) => `${n} a lancé la partie ${DE[g]}.`,
  nudge: (n, g) => `${n} vous attend ${AU[g]}.`,
};
const person = v => String(v || '').replace(/[\u0000-\u001f\u007f<>]/g, '').trim().slice(0, 20) || "Quelqu'un";
// Repère de la partie, pour que le toucher ouvre la bonne ; il ne désigne rien pour le serveur.
const mark = id => /^[0-9a-f]{12}$/.test(id || '') ? '\n#' + id : '';

const b64u = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64u = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
const text = s => b64u(new TextEncoder().encode(s));

function allowed(endpoint) {
  try {
    const u = new URL(endpoint);
    return u.protocol === 'https:' && HOSTS.some(h => u.hostname === h || u.hostname.endsWith('.' + h));
  } catch (e) { return false; }
}

const utf8 = s => new TextEncoder().encode(s);
const concat = (...parts) => { const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let i = 0; for (const p of parts) { out.set(p, i); i += p.length; } return out; };
async function hkdf(salt, ikm, info, length) {
  const k = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, k, length * 8));
}
// Chiffrement du contenu d'une notification (RFC 8291, aes128gcm).
async function encrypt(message, keys) {
  const ua = unb64u(keys.p256dh), auth = unb64u(keys.auth);
  const mine = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const as = new Uint8Array(await crypto.subtle.exportKey('raw', mine.publicKey));
  const theirs = await crypto.subtle.importKey('raw', ua, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: theirs }, mine.privateKey, 256));
  const ikm = await hkdf(auth, shared, concat(utf8('WebPush: info\0'), ua, as), 32);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const cek = await crypto.subtle.importKey('raw', await hkdf(salt, ikm, utf8('Content-Encoding: aes128gcm\0'), 16), 'AES-GCM', false, ['encrypt']);
  const iv = await hkdf(salt, ikm, utf8('Content-Encoding: nonce\0'), 12);
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, cek, concat(utf8(message), new Uint8Array([2]))));
  return concat(salt, new Uint8Array([0, 0, 16, 0, as.length]), as, cipher);
}

// Notification signée avec la clé VAPID, vide ou avec un texte chiffré.
async function send(endpoint, secret, payload, ttl = 86400) {
  const jwk = JSON.parse(secret);
  const key = await crypto.subtle.importKey('jwk', jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const data = text(JSON.stringify({ typ: 'JWT', alg: 'ES256' })) + '.' +
    text(JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: SITE }));
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, new TextEncoder().encode(data));
  const pub = b64u([4, ...unb64u(jwk.x), ...unb64u(jwk.y)]);
  const headers = { Authorization: `vapid t=${data}.${b64u(sig)}, k=${pub}`, TTL: String(ttl), Urgency: 'high' };
  if (payload) { headers['Content-Encoding'] = 'aes128gcm'; headers['Content-Type'] = 'application/octet-stream'; }
  return fetch(endpoint, { method: 'POST', headers, body: payload });
}

function paris(date) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Paris', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' })
    .formatToParts(date).map(x => [x.type, x.value]));
  return { day: `${p.year}-${p.month}-${p.day}`, hour: +p.hour };
}
const dayBefore = day => new Date(Date.parse(day + 'T12:00:00Z') - 86400000).toISOString().slice(0, 10);
const reminderText = (s, today) => s.streak > 0 && s.last === dayBefore(today)
  ? `Votre série de ${s.streak} jour${s.streak > 1 ? 's' : ''} s'arrête à minuit.`
  : "L'énigme du jour vous attend.";
const subKey = async endpoint => 'sub:' + b64u(await crypto.subtle.digest('SHA-256', utf8(endpoint)));
const isDay = v => typeof v === 'string' && /^\d{4}-\d\d-\d\d$/.test(v);
function record(body) {
  const k = body.keys || {};
  if (!/^[A-Za-z0-9_-]{80,100}$/.test(k.p256dh || '') || !/^[A-Za-z0-9_-]{16,30}$/.test(k.auth || '')) return null;
  return { endpoint: body.endpoint, keys: { p256dh: k.p256dh, auth: k.auth }, done: isDay(body.done) ? body.done : '', last: isDay(body.last) ? body.last : '', streak: Math.min(99999, Math.max(0, body.streak | 0)) };
}

async function remind(env, now) {
  const { day, hour } = paris(now);
  if (hour !== REMIND_HOUR || !env.KV || !env.VAPID_KEY) return;
  const { keys } = await env.KV.list({ prefix: 'sub:', limit: MAX_SUBS });
  for (const { name } of keys) {
    try {
      const s = JSON.parse(await env.KV.get(name));
      if (!s || s.done === day) continue;
      // Gardée trois heures au plus : un rappel reçu le lendemain n'aurait pas de sens.
      const r = await send(s.endpoint, env.VAPID_KEY, await encrypt(reminderText(s, day), s.keys), 10800);
      if (r.status === 404 || r.status === 410) await env.KV.delete(name);
    } catch (e) { console.log('rappel non envoyé', String(e)); }
  }
}

// Duel, changement de téléphone, sauvegarde, classement : le serveur ne voit que des blocs chiffrés sous un identifiant secret.
// Seul le tableau du jour est lisible.
const isId = v => typeof v === 'string' && /^[0-9a-f]{32}$/.test(v);
const isBlob = (v, max) => typeof v === 'string' && v.length > 0 && v.length <= max && /^[A-Za-z0-9_-]+$/.test(v);
async function exchange(env, body, reply) {
  const { action, id, day, who, data } = body;
  if (!env.KV) return reply(503, { error: 'stockage non configuré' });
  if (!isId(id)) return reply(400, { error: 'demande incomplète' });
  if (action === 'duelPut' || action === 'duelGet') {
    if (!isDay(day) || (who !== 'a' && who !== 'b')) return reply(400, { error: 'demande incomplète' });
    const key = `duel:${id}:${day}:${who}`;
    if (action === 'duelGet') return reply(200, { ok: true, data: await env.KV.get(key) });
    if (!isBlob(data, 600)) return reply(400, { error: 'contenu refusé' });
    if (await env.KV.get(key) === null) await env.KV.put(key, data, { expirationTtl: 8 * 86400 });
    return reply(200, { ok: true });
  }
  // Classement de la semaine : day est le lundi, chacun écrit sous sa place et lit celle des autres.
  if (action === 'semPut' || action === 'semGet') {
    if (!isDay(day) || !['host', 'guest', 'third'].includes(who)) return reply(400, { error: 'demande incomplète' });
    const key = `sem:${id}:${day}:${who}`;
    if (action === 'semGet') return reply(200, { ok: true, data: await env.KV.get(key) });
    if (!isBlob(data, 1500)) return reply(400, { error: 'contenu refusé' });
    if (await env.KV.get(key) !== data) await env.KV.put(key, data, { expirationTtl: 21 * 86400 });
    return reply(200, { ok: true });
  }
  // Sauvegarde automatique : la copie du jour, et la dernière d'un jour précédent.
  if (action === 'gardePut' || action === 'gardeGet' || action === 'gardeDel') {
    const now = 'garde:' + id, before = 'garde-avant:' + id, opt = { expirationTtl: 180 * 86400 };
    if (action === 'gardeGet') return reply(200, { ok: true, data: await env.KV.get(now), avant: await env.KV.get(before) });
    if (action === 'gardeDel') { await env.KV.delete(now); await env.KV.delete(before); return reply(200, { ok: true }); }
    if (!isBlob(data, 2000000)) return reply(400, { error: 'contenu trop gros ou refusé' });
    const today = paris(new Date()).day, old = await env.KV.getWithMetadata(now);
    if (old.value && (old.metadata || {}).day !== today) await env.KV.put(before, old.value, opt);
    await env.KV.put(now, data, { ...opt, metadata: { day: today } });
    return reply(200, { ok: true });
  }
  // Tableau du jour d'Orapa : en clair, lu par tous les joueurs du site. Une ligne par téléphone, le premier résultat compte, le nom peut changer.
  if (action === 'tabPut' || action === 'tabGet') {
    if (!isDay(day) || !(Math.abs(Date.parse(day) - Date.now()) < 2 * 86400000)) return reply(400, { error: 'demande incomplète' });
    const pre = `tab:${day}:`, mine = pre + id;
    if (action === 'tabGet') {
      const { keys } = await env.KV.list({ prefix: pre, limit: 300 });
      return reply(200, { ok: true, rows: keys.filter(k => k.metadata).map(k => ({ ...k.metadata, moi: k.name === mine })) });
    }
    const int = v => Math.min(199, Math.max(0, v | 0)), old = (await env.KV.getWithMetadata(mine)).metadata;
    const row = { ...(old || { s: !!body.solved, a: int(body.actions), r: int(body.rays), q: int(body.asks), f: int(body.faux) }), n: person(body.name) };
    if (!old || old.n !== row.n) await env.KV.put(mine, '1', { expirationTtl: 3 * 86400, metadata: row });
    return reply(200, { ok: true });
  }
  const key = 'move:' + id;
  if (action === 'moveGet') return reply(200, { ok: true, data: await env.KV.get(key) });
  if (action === 'moveDel') { await env.KV.delete(key); return reply(200, { ok: true }); }
  if (!isBlob(data, 2000000)) return reply(400, { error: 'contenu trop gros ou refusé' });
  await env.KV.put(key, data, { expirationTtl: 86400 });
  return reply(200, { ok: true });
}
const EXCHANGES = ['duelPut', 'duelGet', 'movePut', 'moveGet', 'moveDel', 'semPut', 'semGet', 'tabPut', 'tabGet', 'gardePut', 'gardeGet', 'gardeDel'];

export default {
  // Deux passages par jour (18 h et 19 h UTC) : seul celui qui tombe à 20 h à Paris envoie, été comme hiver.
  async scheduled(event, env, ctx) { ctx.waitUntil(remind(env, new Date(event.scheduledTime))); },
  async fetch(req, env, ctx) {
    const origin = req.headers.get('Origin') || '';
    const cors = { 'Access-Control-Allow-Origin': SITE, 'Access-Control-Allow-Methods': 'POST', 'Access-Control-Allow-Headers': 'Content-Type' };
    const reply = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...cors } });
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    if (req.method === 'GET') return reply(200, { ok: true, cle: !!env.VAPID_KEY, rappel: !!env.KV, partage: !!env.KV, garde: !!env.KV, tableau: !!env.KV });
    if (req.method !== 'POST' || origin !== SITE) return reply(403, { error: 'refusé' });
    let body; try { body = await req.json(); } catch (e) { return reply(400, { error: 'demande illisible' }); }
    if (body && EXCHANGES.includes(body.action)) {
      try { return await exchange(env, body, reply); } catch (e) { return reply(500, { error: 'stockage indisponible' }); }
    }
    if (!body || !allowed(body.endpoint)) return reply(400, { error: 'adresse de notification refusée' });
    if (!env.VAPID_KEY) return reply(500, { error: 'secret VAPID_KEY absent' });
    try {
      if (body.action) {
        if (!env.KV) return reply(503, { error: 'rappel non configuré' });
        const key = await subKey(body.endpoint);
        if (body.action === 'unremind') { await env.KV.delete(key); return reply(200, { ok: true }); }
        const s = record(body);
        if (!s) return reply(400, { error: 'demande incomplète' });
        if (body.action === 'remindNow') {
          const r = await send(s.endpoint, env.VAPID_KEY, await encrypt(reminderText(s, paris(new Date()).day), s.keys), 3600);
          return reply(200, { ok: r.ok, status: r.status });
        }
        if (body.action !== 'remind') return reply(400, { error: 'demande inconnue' });
        const old = await env.KV.get(key), value = JSON.stringify(s);
        if (old === null && (await env.KV.list({ prefix: 'sub:', limit: MAX_SUBS })).keys.length >= MAX_SUBS) return reply(429, { error: 'trop d\'abonnés' });
        if (old !== value) await env.KV.put(key, value);
        return reply(200, { ok: true });
      }
      if (body.turn) {
        const s = record(body), { game, kind } = body.turn;
        if (!s || !Object.hasOwn(AU, game) || !Object.hasOwn(TURNS, kind)) return reply(400, { error: 'demande incomplète' });
        const r = await send(s.endpoint, env.VAPID_KEY, await encrypt(TURNS[kind](person(body.turn.name), game) + mark(body.turn.id), s.keys));
        return reply(200, { ok: r.ok, status: r.status });
      }
      if (body.chat) {
        const s = record(body);
        if (!s) return reply(400, { error: 'demande incomplète' });
        const name = person(body.chat.name);
        const r = await send(s.endpoint, env.VAPID_KEY, await encrypt(`${name} vous a écrit.${mark(body.chat.id)}`, s.keys));
        return reply(200, { ok: r.ok, status: r.status });
      }
      if (body.invite) {
        const s = record(body), what = INVITES[body.invite.game];
        if (!s || !Object.hasOwn(INVITES, body.invite.game)) return reply(400, { error: 'demande incomplète' });
        const name = person(body.invite.name);
        const r = await send(s.endpoint, env.VAPID_KEY, await encrypt(`${name} vous propose ${what}.`, s.keys));
        return reply(200, { ok: r.ok, status: r.status });
      }
      if (body.later) {
        ctx.waitUntil(new Promise(r => setTimeout(r, DELAY)).then(() => send(body.endpoint, env.VAPID_KEY)));
        return reply(200, { ok: true });
      }
      const r = await send(body.endpoint, env.VAPID_KEY);
      return reply(200, { ok: r.ok, status: r.status, detail: r.ok ? '' : (await r.text()).slice(0, 200) });
    } catch (e) { return reply(500, { error: 'envoi impossible' }); }
  }
};
