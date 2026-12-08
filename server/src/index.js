// Химия әлемі — сервер (Cloudflare Worker + D1).
// Оқушы Химлабтағыдай JUZ40 аккаунтымен кіреді: құпиясөз тек JUZ40-қа жіберіледі, біз оны сақтамаймыз.
// Кіргеннен кейін өз сессия токенімізді береміз (Bearer), прогресс пен рейтинг D1-де сақталады.

const JUZ40 = 'https://api.juz40-edu.kz';
const JH = { Accept: 'application/json', 'X-Device-Name': 'WEB', 'Accept-Language': 'kk' };
const SESSION_DAYS = 60;
const TOPICS = 36;

const ALLOWED = [
  /^https:\/\/rustembekuali\.github\.io$/,
  /^https:\/\/([a-z0-9-]+\.)?himiya-alemi\.pages\.dev$/,
  /^http:\/\/localhost(:\d+)?$/,
  /^http:\/\/127\.0\.0\.1(:\d+)?$/,
  /^https:\/\/[a-z0-9-]+\.claudeusercontent\.com$/,
  /^https:\/\/claude\.ai$/,
];

function cors(req) {
  const o = req.headers.get('origin') || '';
  const ok = ALLOWED.some((r) => r.test(o)) || o === 'null';
  return {
    'Access-Control-Allow-Origin': ok ? o || '*' : 'https://rustembekuali.github.io',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
}
const json = (req, status, data) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...cors(req) },
  });

const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
const sha = async (s) => hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)));
const rnd = (n) => hex(crypto.getRandomValues(new Uint8Array(n)));
const str = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const int = (v, max) => (Number.isFinite(+v) ? Math.max(0, Math.min(max, Math.round(+v))) : 0);

function normLogin(v) {
  let u = str(v, 254);
  if (!u) return '';
  if (u.includes('@')) return u.toLowerCase();
  let d = u.replace(/\D/g, '');
  if (d.length === 10) d = '7' + d;
  if (d.length === 11 && d.startsWith('8')) d = '7' + d.slice(1);
  return d;
}

async function juzSignin(username, password) {
  const r = await fetch(JUZ40 + '/v1/auth/signin', {
    method: 'POST',
    headers: { ...JH, 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password, fcmToken: '' }),
    redirect: 'manual',
    signal: AbortSignal.timeout(12000),
  });
  if (!r.ok) return { err: r.status };
  const s = await r.json().catch(() => null);
  const token = s && s.token;
  if (typeof token !== 'string' || token.length > 3800) return { err: 502 };
  const p = await fetch(JUZ40 + '/v1/users/profile', { headers: { ...JH, Authorization: 'Bearer ' + token }, redirect: 'manual', signal: AbortSignal.timeout(12000) });
  if (!p.ok) return { err: 502 };
  const u = await p.json().catch(() => null);
  if (!u || typeof u.id !== 'string' || !u.id) return { err: 502 };
  return { id: u.id, fn: str(u.firstname, 40) || 'Оқушы', ln: str(u.lastname, 40), token, keys: identifiers(u, username) };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isUuid = (v) => typeof v === 'string' && UUID.test(v);
// Пошта → кіші әріп; телефон → 7XXXXXXXXXX; UUID → кіші әріп (Химлабтағыдай).
function normId(value) {
  if (typeof value !== 'string' && typeof value !== 'number') return '';
  const v = String(value).trim().toLowerCase();
  if (!v || v.length > 254) return '';
  if (UUID.test(v)) return v;
  if (v.includes('@')) return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v) ? v : '';
  if (!/^[+\d\s()-]+$/.test(v)) return '';
  let d = v.replace(/\D/g, '');
  if (d.length === 10) d = '7' + d;
  if (d.length === 11 && d.startsWith('8')) d = '7' + d.slice(1);
  return d.length >= 11 && d.length <= 15 ? d : '';
}
// Профильдегі пошта / телефон / логин / ID — куратор мен оқушыны тану белгілері.
function identifiers(p, login) {
  const out = new Set([String(p.id).toLowerCase()]);
  const l = normId(login); if (l) out.add(l);
  const walk = (o, depth) => {
    for (const [k, v] of Object.entries(o || {})) {
      if (v && typeof v === 'object' && !Array.isArray(v) && depth < 1) walk(v, depth + 1);
      else if (/mail|phone|user ?name|login/i.test(k)) { const n = normId(v); if (n) out.add(n); }
    }
  };
  walk(p, 0);
  return [...out].slice(0, 8);
}
const userIdOf = async (juzId) => (await sha('himiya:' + String(juzId).toLowerCase())).slice(0, 32);
const identHash = (k) => sha('hid:' + k);

// Кураторлардың JUZ40 токені сессияда тек шифрланған күйде тұрады (AES-GCM, кілт — TOKEN_KEY құпиясы).
async function aesKey(env) {
  const raw = new Uint8Array((env.TOKEN_KEY || '').match(/../g).map((h) => parseInt(h, 16)));
  return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
}
async function seal(env, text) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await aesKey(env), new TextEncoder().encode(text));
  return hex(iv) + '.' + hex(ct);
}
async function unseal(env, box) {
  try {
    const [iv, ct] = String(box || '').split('.').map((h) => new Uint8Array(h.match(/../g).map((x) => parseInt(x, 16))));
    return new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, await aesKey(env), ct));
  } catch { return null; }
}
const juzGet = (path, token) => fetch(JUZ40 + path, { headers: { ...JH, Authorization: 'Bearer ' + token }, redirect: 'manual', signal: AbortSignal.timeout(12000) });

async function roleOf(env, keys) {
  const admins = String(env.ADMINS || '').split(',').map(normId).filter(Boolean);
  const groups = new Set();
  for (const k of keys) {
    const r = await env.DB.prepare('SELECT groups FROM curators WHERE k = ?').bind(k).first();
    for (const g of safeJSON(r?.groups) || []) if (isUuid(g)) groups.add(g.toLowerCase());
  }
  const role = keys.some((k) => admins.includes(k)) ? 'admin' : groups.size ? 'curator' : '';
  return { role, groups: [...groups] };
}

const rowsOf = (data) => (Array.isArray(data) ? data
  : [data?.students, data?.content, data?.items, data?.results, data?.data, data?.data?.students, data?.data?.items, data?.data?.content].find(Array.isArray) || []);
async function groupStudents(token, group) {
  const path = `/v3/curator/groups/${group}/students`;
  const first = await juzGet(path, token);
  if (!first.ok) return { group, error: first.status, rows: [] };
  const data = await first.json().catch(() => ({}));
  const rows = [...rowsOf(data)];
  const pages = Math.min(20, Number(data?.totalPages) || 1);
  for (let p = 1; p < pages; p++) {
    const r = await juzGet(`${path}?page=${p}`, token);
    if (!r.ok) break;
    rows.push(...rowsOf(await r.json().catch(() => ({}))));
  }
  return { group, rows: rows.filter((r) => r && typeof r === 'object' && !Array.isArray(r)) };
}
function nameOf(row) {
  for (const o of [row, row.user, row.student, row.profile, row.userDto].filter((x) => x && typeof x === 'object')) {
    const first = o.firstname ?? o.firstName ?? o.first_name, last = o.lastname ?? o.lastName ?? o.last_name;
    const full = [first, last].filter((x) => typeof x === 'string' && x.trim()).join(' ');
    if (full) return full.slice(0, 80);
    for (const k of ['fullName', 'fullname', 'full_name', 'name', 'fio']) if (typeof o[k] === 'string' && o[k].trim()) return o[k].trim().slice(0, 80);
  }
  return '';
}
function idsOf(row, exclude) {
  const found = [], other = new Set();
  let contact = '';
  const rank = (path) => /(^|\.)(user|student)_?id$/i.test(path) ? 0 : /^(user|student|profile)\.id$/i.test(path) ? 1 : path === 'id' ? 2 : 3;
  const walk = (o, depth, prefix) => {
    for (const [k, v] of Object.entries(o)) {
      const path = prefix ? prefix + '.' + k : k;
      if (v && typeof v === 'object') { if (depth < 3) walk(v, depth + 1, path); continue; }
      if (isUuid(v)) { const u = v.toLowerCase(); if (!exclude.has(u)) found.push([rank(path), u]); continue; }
      if (/mail|phone|user ?name|login/i.test(k)) { const n = normId(v); if (n) { other.add(n); if (!contact) contact = String(v).trim().slice(0, 60); } }
    }
  };
  walk(row, 0, '');
  return { uuids: [...new Set(found.sort((a, b) => a[0] - b[0]).map((x) => x[1]))], other: [...other], contact };
}
const brief = (u) => u && ({ cls: u.cls || '', avatar: safeJSON(u.avatar), built: u.built || 0, stars: u.stars || 0, acc: u.acc || 0, score: u.score || 0, created: u.created || 0, seen: u.seen || 0, logins: u.logins || 0 });

async function rosterFor(env, token, groups, selfId) {
  const results = await Promise.all(groups.map((g) => groupStudents(token, g)));
  if (results.length && results.every((r) => r.error === 401)) return { juz: 401 };
  const exclude = new Set([selfId, ...groups]);
  const seen = new Set(), students = [];
  for (const { group, rows } of results) {
    for (const row of rows) {
      const { uuids, other, contact } = idsOf(row, exclude);
      const primary = uuids[0] || other[0];
      if (!primary || seen.has(group + primary)) continue;
      seen.add(group + primary);
      let u = null;
      for (const id of uuids) { u = await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(await userIdOf(id)).first(); if (u) break; }
      if (!u) for (const k of other) {
        const m = await env.DB.prepare('SELECT u.* FROM ident i JOIN users u ON u.id = i.user_id WHERE i.h = ?').bind(await identHash(k)).first();
        if (m) { u = m; break; }
      }
      students.push({ group, name: nameOf(row) || (u ? (u.fn + ' ' + (u.ln || '')).trim() : contact || 'Аты белгісіз'), contact, joined: !!u, ...(brief(u) || {}) });
    }
  }
  return { groups: results.map((r) => ({ id: r.group, count: r.rows.length, error: r.error || null })), students };
}

const LOGIN_ERR = {
  401: 'Логин немесе құпиясөз қабылданбады. JUZ40 сайтында қолданатын деректерді тексер.',
  400: 'Логин немесе құпиясөз қабылданбады. JUZ40 сайтында қолданатын деректерді тексер.',
  403: 'JUZ40 бұл кіруге рұқсат бермеді. Аккаунтыңды JUZ40 сайтында тексер.',
  409: 'JUZ40-та белсенді сессияға байланысты кіру шектелді. JUZ40 сайтындағы ескертуді тексер.',
  429: 'Сұраулар тым көп. Біраз күтіп, қайталап көр.',
};

// Сақталған ойыннан рейтинг ұпайын серверде есептейміз (клиент жіберген санға сенбейміз).
function statsFrom(save) {
  const st = Array.isArray(save?.st) ? save.st.slice(0, 60) : [];
  let built = 0, stars = 0, frames = 0;
  for (const x of st) {
    if (!Array.isArray(x)) continue;
    const stage = int(x[1], 2), lv = int(x[2], 3);
    if (stage >= 1) frames++;
    if (stage >= 2) { built++; stars += 1 + lv; }
  }
  built = Math.min(built, TOPICS);
  const chk = int(save?.chk, 1e6), ok = Math.min(int(save?.chkOk, 1e6), chk);
  const found = Array.isArray(save?.found) ? Math.min(save.found.length, 20) : 0;
  const acc = chk ? Math.round((ok / chk) * 100) : 0;
  const score = built * 100 + stars * 25 + frames * 10 + ok * 3 + found * 15;
  return { built, stars, acc, score, chk };
}

async function auth(req, env) {
  const h = req.headers.get('authorization') || '';
  const t = h.startsWith('Bearer ') ? h.slice(7) : '';
  if (!/^[a-f0-9]{64}$/.test(t)) return null;
  const row = await env.DB.prepare(
    'SELECT u.*, s.juz AS juz, s.token_hash AS th FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires > ?'
  ).bind(await sha(t), Date.now()).first();
  return row || null;
}

const pub = (u) => ({
  id: u.id, fn: u.fn, ln: u.ln, cls: u.cls || '', avatar: safeJSON(u.avatar),
  built: u.built || 0, stars: u.stars || 0, acc: u.acc || 0, score: u.score || 0, role: u.role || '',
});
function safeJSON(s) { try { return JSON.parse(s || 'null'); } catch { return null; } }

function cleanAvatar(a) {
  if (!a || typeof a !== 'object') return null;
  const o = {};
  for (const k of ['skin', 'hair', 'hc', 'eyes', 'top', 'tc', 'pants', 'shoes', 'acc', 'g']) {
    if (a[k] != null) o[k] = str(String(a[k]), 16).replace(/[^#a-zA-Z0-9_-]/g, '');
  }
  return o;
}

async function rank(env, u) {
  const all = await env.DB.prepare('SELECT COUNT(*) AS n FROM users WHERE score > ?').bind(u.score || 0).first();
  const tot = await env.DB.prepare('SELECT COUNT(*) AS n FROM users').first();
  let cls = null, clsTot = null;
  if (u.cls) {
    cls = (await env.DB.prepare('SELECT COUNT(*) AS n FROM users WHERE cls = ? AND score > ?').bind(u.cls, u.score || 0).first()).n + 1;
    clsTot = (await env.DB.prepare('SELECT COUNT(*) AS n FROM users WHERE cls = ?').bind(u.cls).first()).n;
  }
  return { all: all.n + 1, total: tot.n, cls, clsTot };
}

export default {
  async fetch(req, env) {
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors(req) });
    const url = new URL(req.url);
    const p = url.pathname.replace(/\/+$/, '');
    try {
      if (p === '' || p === '/api') return json(req, 200, { ok: true, name: 'himiya-alemi' });

      if (p === '/api/login' && req.method === 'POST') {
        const body = await req.json().catch(() => null);
        const login = normLogin(body?.login);
        const pw = typeof body?.password === 'string' ? body.password : '';
        if (!login || !pw || pw.length > 512) return json(req, 400, { error: 'Логин мен құпиясөзді жаз.' });
        const ip = req.headers.get('cf-connecting-ip') || '';
        const key = await sha('rl:' + ip);
        const now = Date.now();
        const rl = await env.DB.prepare('SELECT n, t FROM ratelimit WHERE k = ?').bind(key).first();
        if (rl && now - rl.t < 600000 && rl.n >= 20) return json(req, 429, { error: LOGIN_ERR[429] });
        await env.DB.prepare('INSERT INTO ratelimit (k, n, t) VALUES (?, 1, ?) ON CONFLICT(k) DO UPDATE SET n = CASE WHEN ? - t > 600000 THEN 1 ELSE n + 1 END, t = CASE WHEN ? - t > 600000 THEN ? ELSE t END')
          .bind(key, now, now, now, now).run();
        let j;
        try { j = await juzSignin(login, pw); } catch { return json(req, 502, { error: 'JUZ40-пен байланысу мүмкін болмады. Кейінірек қайталап көр.' }); }
        if (j.err) return json(req, j.err >= 500 ? 502 : j.err, { error: j.err >= 500 ? 'JUZ40 кіру қызметі қазір қолжетімсіз. Кейінірек қайталап көр.' : LOGIN_ERR[j.err] || LOGIN_ERR[401] });
        const id = await userIdOf(j.id);
        const r = await roleOf(env, j.keys);
        await env.DB.prepare(
          'INSERT INTO users (id, fn, ln, cls, created, seen, role, cgroups, logins) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1) ON CONFLICT(id) DO UPDATE SET fn = excluded.fn, ln = excluded.ln, seen = excluded.seen, role = excluded.role, cgroups = excluded.cgroups, logins = COALESCE(users.logins, 0) + 1'
        ).bind(id, j.fn, j.ln, '', now, now, r.role, JSON.stringify(r.groups)).run();
        for (const k of j.keys) await env.DB.prepare('INSERT INTO ident (h, user_id) VALUES (?, ?) ON CONFLICT(h) DO UPDATE SET user_id = excluded.user_id').bind(await identHash(k), id).run();
        const token = rnd(32);
        await env.DB.prepare('INSERT INTO sessions (token_hash, user_id, expires, juz) VALUES (?, ?, ?, ?)')
          .bind(await sha(token), id, now + SESSION_DAYS * 864e5, r.role ? await seal(env, j.token) : null).run();
        const u = await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(id).first();
        return json(req, 200, { token, user: pub(u), save: safeJSON(u.save), rank: await rank(env, u) });
      }

      if (p === '/api/rating' && req.method === 'GET') {
        const cls = str(url.searchParams.get('cls') || '', 12);
        const q = cls
          ? env.DB.prepare('SELECT * FROM users WHERE cls = ? ORDER BY score DESC, seen DESC LIMIT 50').bind(cls)
          : env.DB.prepare('SELECT * FROM users ORDER BY score DESC, seen DESC LIMIT 50');
        const { results } = await q.all();
        const me = await auth(req, env);
        return json(req, 200, { list: results.map(pub), me: me ? { id: me.id, rank: await rank(env, me) } : null });
      }

      const me = await auth(req, env);
      if (!me) return json(req, 401, { error: 'Сессия аяқталды. Қайта кір.' });

      if (p === '/api/me' && req.method === 'GET') {
        return json(req, 200, { user: pub(me), save: safeJSON(me.save), rank: await rank(env, me) });
      }

      if (p === '/api/progress' && req.method === 'PUT') {
        const raw = await req.text();
        if (raw.length > 60000) return json(req, 413, { error: 'Тым үлкен.' });
        const body = safeJSON(raw) || {};
        const sets = [], vals = [];
        if (body.save && typeof body.save === 'object' && body.save.ver === 3) {
          const s = statsFrom(body.save);
          sets.push('save = ?', 'built = ?', 'stars = ?', 'acc = ?', 'score = ?');
          vals.push(JSON.stringify(body.save).slice(0, 50000), s.built, s.stars, s.acc, s.score);
        }
        if (body.avatar) { sets.push('avatar = ?'); vals.push(JSON.stringify(cleanAvatar(body.avatar))); }
        if (typeof body.cls === 'string') { sets.push('cls = ?'); vals.push(str(body.cls, 12)); }
        sets.push('seen = ?'); vals.push(Date.now());
        await env.DB.prepare(`UPDATE users SET ${sets.join(', ')} WHERE id = ?`).bind(...vals, me.id).run();
        const u = await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(me.id).first();
        return json(req, 200, { user: pub(u), rank: await rank(env, u) });
      }

      // ---------- куратор / әкімші ----------
      if (p.startsWith('/api/staff')) {
        if (me.role !== 'curator' && me.role !== 'admin') return json(req, 403, { error: 'Бұл бөлім тек кураторлар мен әкімшіге арналған.' });

        if (p === '/api/staff/juz' && req.method === 'POST') {
          // JUZ40 сессиясы ескірсе, куратор құпиясөзін қайта енгізеді (сақталмайды).
          const body = await req.json().catch(() => null);
          const pw = typeof body?.password === 'string' ? body.password : '';
          const login = normLogin(body?.login);
          if (!pw || !login) return json(req, 400, { error: 'Логин мен құпиясөзді жаз.' });
          let j;
          try { j = await juzSignin(login, pw); } catch { return json(req, 502, { error: 'JUZ40-пен байланысу мүмкін болмады.' }); }
          if (j.err) return json(req, j.err >= 500 ? 502 : 400, { error: LOGIN_ERR[j.err] || LOGIN_ERR[401] });
          if ((await userIdOf(j.id)) !== me.id) return json(req, 403, { error: 'Бұл басқа аккаунт. Өз JUZ40 аккаунтыңмен раста.' });
          await env.DB.prepare('UPDATE sessions SET juz = ? WHERE token_hash = ?').bind(await seal(env, j.token), me.th).run();
          return json(req, 200, { ok: true });
        }

        if (p === '/api/staff/roster' && req.method === 'GET') {
          let groups = safeJSON(me.cgroups) || [];
          if (me.role === 'admin') {
            const { results } = await env.DB.prepare('SELECT groups FROM curators').all();
            const all = new Set(groups);
            for (const r of results) for (const g of safeJSON(r.groups) || []) if (isUuid(g)) all.add(g.toLowerCase());
            groups = [...all];
          }
          const only = str(url.searchParams.get('group') || '', 40).toLowerCase();
          if (only) { if (!groups.includes(only)) return json(req, 403, { error: 'Бұл топқа рұқсат жоқ.' }); groups = [only]; }
          if (!groups.length) return json(req, 200, { groups: [], students: [], note: 'Саған әлі топ бекітілмеген.' });
          const tok = await unseal(env, me.juz);
          if (!tok) return json(req, 409, { error: 'JUZ40 сессиясын растау керек.', juz: true });
          const out = await rosterFor(env, tok, groups, me.id);
          if (out.juz) return json(req, 409, { error: 'JUZ40 сессиясы ескірді. Құпиясөзді қайта енгізіп раста.', juz: true });
          const { results: cur } = await env.DB.prepare('SELECT k, groups, note FROM curators').all();
          const names = {};
          for (const c of cur) for (const g of safeJSON(c.groups) || []) names[g] = names[g] || c.note || '';
          out.groups.forEach((g) => { g.name = names[g.id] || ''; });
          return json(req, 200, { ...out, at: Date.now() });
        }

        if (me.role !== 'admin') return json(req, 403, { error: 'Бұл бөлім тек әкімшіге арналған.' });

        if (p === '/api/staff/admin' && req.method === 'GET') {
          const now = Date.now();
          const n = async (q, ...b) => (await env.DB.prepare(q).bind(...b).first()).n;
          const totals = {
            users: await n('SELECT COUNT(*) AS n FROM users'),
            day: await n('SELECT COUNT(*) AS n FROM users WHERE seen > ?', now - 864e5),
            week: await n('SELECT COUNT(*) AS n FROM users WHERE seen > ?', now - 7 * 864e5),
            fresh: await n('SELECT COUNT(*) AS n FROM users WHERE created > ?', now - 7 * 864e5),
            built: await n('SELECT COALESCE(SUM(built), 0) AS n FROM users'),
          };
          const { results } = await env.DB.prepare('SELECT * FROM users ORDER BY seen DESC LIMIT 1000').all();
          const { results: cur } = await env.DB.prepare('SELECT k, groups, note, created FROM curators ORDER BY created DESC').all();
          return json(req, 200, {
            totals,
            users: results.map((u) => ({ id: u.id, name: (u.fn + ' ' + (u.ln || '')).trim(), role: u.role || '', ...brief(u) })),
            curators: cur.map((c) => ({ k: c.k, groups: safeJSON(c.groups) || [], note: c.note || '' })),
          });
        }

        if (p === '/api/staff/curator' && req.method === 'POST') {
          const body = await req.json().catch(() => null);
          const k = normId(body?.key);
          if (!k) return json(req, 400, { error: 'Куратордың JUZ40 поштасын, телефонын не ID-ін дұрыс жаз.' });
          if (body?.remove) {
            await env.DB.prepare('DELETE FROM curators WHERE k = ?').bind(k).run();
          } else {
            const groups = [...new Set((Array.isArray(body?.groups) ? body.groups : []).map((g) => String(g).trim().toLowerCase()).filter(isUuid))].slice(0, 20);
            if (!groups.length) return json(req, 400, { error: 'Кемінде бір JUZ40 топ ID-ін жаз (UUID форматында).' });
            await env.DB.prepare('INSERT INTO curators (k, groups, note, created) VALUES (?, ?, ?, ?) ON CONFLICT(k) DO UPDATE SET groups = excluded.groups, note = excluded.note')
              .bind(k, JSON.stringify(groups), str(body?.note, 60), Date.now()).run();
          }
          // Куратор бұрын кірген болса, рөлін бірден жаңартамыз (JUZ40 сессиясы келесі кіруде қосылады).
          const m = await env.DB.prepare('SELECT user_id FROM ident WHERE h = ?').bind(await identHash(k)).first();
          if (m) {
            const keys = [k];
            const r = await roleOf(env, keys);
            const u = await env.DB.prepare('SELECT role FROM users WHERE id = ?').bind(m.user_id).first();
            if (u && u.role !== 'admin') await env.DB.prepare('UPDATE users SET role = ?, cgroups = ? WHERE id = ?').bind(r.role, JSON.stringify(r.groups), m.user_id).run();
          }
          return json(req, 200, { ok: true });
        }
        return json(req, 404, { error: 'Табылмады.' });
      }

      if (p === '/api/logout' && req.method === 'POST') {
        const t = (req.headers.get('authorization') || '').slice(7);
        await env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(await sha(t)).run();
        return json(req, 200, { ok: true });
      }

      return json(req, 404, { error: 'Табылмады.' });
    } catch (e) {
      console.error(e);
      return json(req, 500, { error: 'Сервер қатесі.' });
    }
  },

  async scheduled(_, env) {
    await env.DB.prepare('DELETE FROM sessions WHERE expires < ?').bind(Date.now()).run();
    await env.DB.prepare('DELETE FROM ratelimit WHERE t < ?').bind(Date.now() - 864e5).run();
  },
};
