// Serveur d'envoi des notifications (essai). À coller dans un Worker Cloudflare.
// Secret requis : VAPID_KEY (contenu de cle-secrete.txt). Aucune donnée n'est enregistrée ici.
const SITE = 'https://simsim-1705.github.io';
const HOSTS = ['fcm.googleapis.com', 'push.apple.com', 'push.services.mozilla.com', 'notify.windows.com'];
const DELAY = 15000;

const b64u = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64u = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
const text = s => b64u(new TextEncoder().encode(s));

function allowed(endpoint) {
  try {
    const u = new URL(endpoint);
    return u.protocol === 'https:' && HOSTS.some(h => u.hostname === h || u.hostname.endsWith('.' + h));
  } catch (e) { return false; }
}

// Notification sans contenu, signée avec la clé VAPID.
async function send(endpoint, secret) {
  const jwk = JSON.parse(secret);
  const key = await crypto.subtle.importKey('jwk', jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const data = text(JSON.stringify({ typ: 'JWT', alg: 'ES256' })) + '.' +
    text(JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: SITE }));
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, new TextEncoder().encode(data));
  const pub = b64u([4, ...unb64u(jwk.x), ...unb64u(jwk.y)]);
  return fetch(endpoint, { method: 'POST', headers: { Authorization: `vapid t=${data}.${b64u(sig)}, k=${pub}`, TTL: '86400', Urgency: 'high' } });
}

export default {
  async fetch(req, env, ctx) {
    const origin = req.headers.get('Origin') || '';
    const cors = { 'Access-Control-Allow-Origin': SITE, 'Access-Control-Allow-Methods': 'POST', 'Access-Control-Allow-Headers': 'Content-Type' };
    const reply = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...cors } });
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    if (req.method === 'GET') return reply(200, { ok: true, cle: !!env.VAPID_KEY });
    if (req.method !== 'POST' || origin !== SITE) return reply(403, { error: 'refusé' });
    let body; try { body = await req.json(); } catch (e) { return reply(400, { error: 'demande illisible' }); }
    if (!body || !allowed(body.endpoint)) return reply(400, { error: 'adresse de notification refusée' });
    if (!env.VAPID_KEY) return reply(500, { error: 'secret VAPID_KEY absent' });
    try {
      if (body.later) {
        ctx.waitUntil(new Promise(r => setTimeout(r, DELAY)).then(() => send(body.endpoint, env.VAPID_KEY)));
        return reply(200, { ok: true });
      }
      const r = await send(body.endpoint, env.VAPID_KEY);
      return reply(200, { ok: r.ok, status: r.status, detail: r.ok ? '' : (await r.text()).slice(0, 200) });
    } catch (e) { return reply(500, { error: 'envoi impossible' }); }
  }
};
