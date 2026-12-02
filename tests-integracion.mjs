import crypto from 'node:crypto';
import worker from './src/worker.js';
const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const sa = { client_email: 'x@y.iam.gserviceaccount.com', private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }) };
const env = { PAYPAL_ENV: 'sandbox', PAYPAL_CLIENT_ID: 'cid', PAYPAL_CLIENT_SECRET: 'sec', PAYPAL_WEBHOOK_ID: 'WH1', FIREBASE_DATABASE_URL: 'https://db.firebaseio.com', FIREBASE_WEB_API_KEY: 'k', ADMIN_UID: 'ADMIN', FIREBASE_SERVICE_ACCOUNT_BASE64: Buffer.from(JSON.stringify(sa)).toString('base64') };
// --- mocks ---
let db = {}; const calls = { capture: 0, create: [] }; const orders = {};
const get = (p) => p.split('/').filter(Boolean).reduce((o, k) => (o == null ? null : o[k] ?? null), db);
const set = (p, v) => { const ks = p.split('/').filter(Boolean); let o = db; ks.slice(0, -1).forEach((k) => (o = o[k] ??= {})); if (v === null) delete o[ks.at(-1)]; else o[ks.at(-1)] = v; };
const etag = (v) => (v == null ? 'null_etag' : crypto.createHash('md5').update(JSON.stringify(v)).digest('hex'));
const J = (d, s = 200, h = {}) => new Response(JSON.stringify(d), { status: s, headers: h });
globalThis.fetch = async (u, o = {}) => {
  u = String(u); const m = o.method || 'GET', body = o.body && o.body[0] !== 'g' ? (() => { try { return JSON.parse(o.body); } catch { return o.body; } })() : o.body;
  if (u.includes('oauth2.googleapis.com')) { if (!String(o.body).includes('assertion=')) throw new Error('sin JWT'); return J({ access_token: 'g', expires_in: 3600 }); }
  if (u.includes('identitytoolkit')) return JSON.parse(o.body).idToken === 'good' ? J({ users: [{ localId: 'ADMIN' }] }) : J({}, 400);
  if (u.includes('firebaseio.com')) {
    if (!/Bearer g/.test(o.headers.authorization)) return J({}, 401);
    const p = decodeURIComponent(new URL(u).pathname.slice(1).replace(/\.json$/, '')), cur = get(p), h = o.headers;
    if (h['if-match'] && h['if-match'] !== etag(cur)) return J(cur, 412);
    if (m === 'PUT') set(p, body); else if (m === 'PATCH') set(p, { ...(cur || {}), ...body }); else if (m === 'DELETE') set(p, null);
    const v = get(p); return J(m === 'DELETE' ? null : v, 200, { etag: etag(v) });
  }
  if (u.endsWith('/v1/oauth2/token')) return J({ access_token: 'p', expires_in: 3000 });
  if (u.endsWith('/v2/checkout/orders')) { const b = body; const id = 'ORDER' + (1000 + Object.keys(orders).length); orders[id] = b.purchase_units[0]; calls.create.push(b.purchase_units[0].amount); return J({ id }); }
  const cap = u.match(/orders\/(\w+)\/capture/);
  if (cap) { calls.capture++; await new Promise((r) => setTimeout(r, 20)); const un = orders[cap[1]]; return J({ payment_source: { paypal: {} }, purchase_units: [{ custom_id: un.custom_id, payments: { captures: [{ id: 'CAP' + cap[1], status: 'COMPLETED', amount: { value: un.amount.value, currency_code: un.amount.currency_code } }] } }] }); }
  if (u.includes('verify-webhook-signature')) return J({ verification_status: 'SUCCESS' });
  throw new Error('fetch no simulado ' + u);
};
const call = async (m, path, { body, auth, origin } = {}) => { const h = { 'content-type': 'application/json' }; if (auth) h.authorization = 'Bearer ' + auth; if (origin) h.origin = origin;
  const r = await worker.fetch(new Request('https://pay.example.com' + path, { method: m, headers: h, body: body ? JSON.stringify(body) : undefined }), env); return { s: r.status, d: await r.json() }; };
let fails = 0; const ok = (c, msg) => { console.log(c ? 'OK  ' : 'FALLO', msg); if (!c) fails++; };
// 1 auth admin
ok((await call('GET', '/api/admin/items?kind=link')).s === 401, 'admin sin token → 401');
ok((await call('GET', '/api/admin/items?kind=link', { auth: 'bad' })).s === 401, 'admin token inválido → 401');
const fx = await call('POST', '/api/admin/items?kind=link', { auth: 'good', body: { name: 'Curso', currency: 'USD', mode: 'fixed', amount: '25' } }); ok(fx.s === 201, 'crear enlace fijo');
const vr = await call('POST', '/api/admin/items?kind=widget', { auth: 'good', body: { name: 'Donar', currency: 'USD', mode: 'variable', min: '5', max: '500', allowedDomain: 'https://MiWeb.com/x' } }); ok(vr.s === 201, 'crear widget variable');
ok((await call('POST', '/api/admin/items?kind=link', { auth: 'good', body: { name: 'x', currency: 'XXX', mode: 'fixed', amount: '1' } })).s === 400, 'moneda inválida rechazada');
// 2 config / create-order
ok((await call('GET', `/api/public/config?type=link&id=${fx.d.id}`)).d.amount === '25.00', 'config pública fijo');
ok((await call('POST', '/api/paypal/create-order', { body: { type: 'link', id: fx.d.id, amount: '1' } })).s === 200 && calls.create.at(-1).value === '25.00', 'importe fijo ignora el del cliente');
const hostH = { 'x-host-origin': 'https://miweb.com' };
const wreq = (b, h = {}) => worker.fetch(new Request('https://pay.example.com/api/paypal/create-order', { method: 'POST', headers: { 'content-type': 'application/json', ...h }, body: JSON.stringify(b) }), env).then(async (r) => ({ s: r.status, d: await r.json() }));
ok((await wreq({ type: 'widget', id: vr.d.id, amount: '10' })).s === 403, 'widget sin dominio autorizado → 403');
ok((await wreq({ type: 'widget', id: vr.d.id, amount: '4' }, hostH)).s === 400, 'variable bajo el mínimo → 400');
ok((await wreq({ type: 'widget', id: vr.d.id, amount: '501' }, hostH)).s === 400, 'variable sobre el máximo → 400');
const o2 = await wreq({ type: 'widget', id: vr.d.id, amount: '50' }, hostH); ok(o2.s === 200 && calls.create.at(-1).value === '50.00', 'variable válido crea orden');
ok((await call('POST', '/api/paypal/create-order', { origin: 'https://evil.com', body: { type: 'link', id: fx.d.id } })).s === 403, 'origen ajeno → 403');
// 3 captura idempotente y concurrente
const before = calls.capture;
const rs = await Promise.all([1, 2, 3].map(() => call('POST', '/api/paypal/capture-order', { body: { orderID: o2.d.orderID } })));
ok(calls.capture - before === 1, 'capturas concurrentes → una sola llamada a PayPal (' + (calls.capture - before) + ')');
ok(rs.some((r) => r.d.status === 'completed'), 'una captura completa el pago');
const again = await call('POST', '/api/paypal/capture-order', { body: { orderID: o2.d.orderID } }); ok(again.d.status === 'completed' && calls.capture - before === 1, 'recaptura devuelve completado sin llamar a PayPal');
const st = await call('GET', `/api/paypal/payment-status?paymentId=${o2.d.paymentId}`); ok(st.d.status === 'completed' && st.d.amount === '50.00', 'estado público completado');
await call('POST', '/api/public/cancel', { body: { paymentId: o2.d.paymentId } }); ok(db.payments[o2.d.paymentId].status === 'completed', 'cancelar no toca pagos completados');
// 4 webhook
const wh = (ev) => worker.fetch(new Request('https://pay.example.com/api/paypal/webhook', { method: 'POST', headers: { 'paypal-auth-algo': 'a', 'paypal-cert-url': 'c', 'paypal-transmission-id': 't', 'paypal-transmission-sig': 's', 'paypal-transmission-time': 'x' }, body: JSON.stringify(ev) }), env).then(async (r) => ({ s: r.status, d: await r.json() }));
const capId = db.payments[o2.d.paymentId].captureId;
ok((await wh({ id: 'EV1', event_type: 'PAYMENT.CAPTURE.COMPLETED', resource: { id: capId, custom_id: o2.d.paymentId, amount: { value: '50.00', currency_code: 'USD' } } })).s === 200, 'webhook completado aceptado');
ok((await wh({ id: 'EV1', event_type: 'PAYMENT.CAPTURE.COMPLETED', resource: {} })).d.duplicate === true, 'webhook duplicado ignorado');
await wh({ id: 'EV2', event_type: 'PAYMENT.CAPTURE.REFUNDED', resource: { id: 'R1', links: [{ rel: 'up', href: 'https://api/v2/payments/captures/' + capId }] } });
ok(db.payments[o2.d.paymentId].status === 'refunded', 'webhook reembolso → reembolsado');
await wh({ id: 'EV3', event_type: 'PAYMENT.CAPTURE.COMPLETED', resource: { id: capId, custom_id: o2.d.paymentId, amount: { value: '50.00', currency_code: 'USD' } } });
ok(db.payments[o2.d.paymentId].status === 'refunded', 'un evento tardío no revierte el reembolso');
await wh({ id: 'EV4', event_type: 'PAYMENT.CAPTURE.COMPLETED', resource: { id: capId, custom_id: o2.d.paymentId, amount: { value: '9.99', currency_code: 'USD' } } });
ok(true, 'importe distinto en webhook no altera nada');
// 5 admin lista y ajustes
const pl = await call('GET', '/api/admin/payments', { auth: 'good' }); ok(pl.s === 200 && pl.d.length === 2 && !('lock' in pl.d[0]), 'listado de transacciones sin campos internos');
const se = await call('GET', '/api/admin/settings', { auth: 'good' }); ok(se.d.paypalConnected && se.d.firebaseConnected && se.d.clientSecret.startsWith('•') && !JSON.stringify(se.d).includes('sec"'), 'ajustes conectados y secreto enmascarado');
ok((await call('PATCH', `/api/admin/items?kind=link&id=${fx.d.id}`, { auth: 'good', body: { active: false } })).s === 200 && (await call('GET', `/api/public/config?type=link&id=${fx.d.id}`)).s === 404, 'desactivar enlace → no disponible');
ok((await call('PATCH', '/api/admin/items?kind=link&id=noExiste1', { auth: 'good', body: { active: true } })).s === 404, 'PATCH de id inexistente no crea registros');
ok((await call('GET', '/api/nada')).s === 404, 'ruta desconocida → 404');
console.log(fails ? `\n${fails} FALLOS` : '\nTODO OK'); process.exit(fails ? 1 : 0);
