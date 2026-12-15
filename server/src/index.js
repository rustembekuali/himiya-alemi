// Химия әлемі — сервер (Cloudflare Worker + D1).
// Оқушы Химлабтағыдай JUZ40 аккаунтымен кіреді: құпиясөз тек JUZ40-қа жіберіледі, біз оны сақтамаймыз.
// Кіргеннен кейін өз сессия токенімізді береміз (Bearer), прогресс пен рейтинг D1-де сақталады.

import {fieldsOK, mergeWorld, TPI, lessonPair, wordLevels, parseAns, okNum} from '../.generated/assessment.mjs';

const JUZ40 = 'https://api.juz40-edu.kz';
const JH = { Accept: 'application/json', 'X-Device-Name': 'WEB', 'Accept-Language': 'kk' };
const SESSION_DAYS = 60;
const TOPICS = 45;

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
  return juzProfile(token, username);
}

// Химлабтан келген JUZ40 токенін тексеру: профильді JUZ40-тан сұраймыз, токенді сақтамаймыз.
async function juzProfile(token, username) {
  const p = await fetch(JUZ40 + '/v1/users/profile', { headers: { ...JH, Authorization: 'Bearer ' + token }, redirect: 'manual', signal: AbortSignal.timeout(12000) });
  if (p.status === 401 || p.status === 403) return { err: 401 };
  if (!p.ok) return { err: 502 };
  const u = await p.json().catch(() => null);
  if (!u || typeof u.id !== 'string' || !u.id) return { err: 502 };
  return { id: u.id, fn: str(u.firstname, 40) || 'Оқушы', ln: str(u.lastname, 40), curator: curatorOf(u), keys: identifiers(u, username || '') };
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
      if (/curator|mentor/i.test(k)) continue; // Their contact information never grants the student a role.
      if (v && typeof v === 'object' && !Array.isArray(v) && depth < 1) walk(v, depth + 1);
      else if (/mail|phone|user ?name|login/i.test(k)) { const n = normId(v); if (n) out.add(n); }
    }
  };
  walk(p, 0);
  return [...out].slice(0, 8);
}
const userIdOf = async (juzId) => (await sha('himiya:' + String(juzId).toLowerCase())).slice(0, 32);

const isAdmin = (env, keys) => {
  const admins = String(env.ADMINS || '').split(',').map(normId).filter(Boolean);
  return keys.some((k) => admins.includes(k));
};
const brief = (u) => u && ({ cls: '11', avatar: safeJSON(u.avatar), built: u.built || 0, stars: u.stars || 0, acc: u.acc || 0, score: u.score || 0, created: u.created || 0, seen: u.seen || 0, logins: u.logins || 0 });


// Only a display name from a verified profile is used. Never include it in /rating.
function curatorOf(profile) {
  const person = (c) => {
    if (!c) return '';
    if (c.user && typeof c.user === 'object') c = c.user;
    const s = typeof c === 'string' ? c : c.fullname || c.fullName ||
      [c.firstname || c.firstName, c.lastname || c.lastName].filter(Boolean).join(' ') || c.name;
    const name = str(s, 80).replace(/\s+/g, ' ');
    return !isUuid(name) && /^[\p{L}\p{M} .’'-]+$/u.test(name) ? name : '';
  };
  for (const p of [profile, profile.student, profile.group, profile.student?.group]) {
    const name = person(p?.curator) || person(p?.curatorName) || person(p?.curator_name) ||
      person(p?.mentor) || person(p?.mentorName);
    if (name) return name;
  }
  return '';
}
async function privateUser(db, u) {
  const c = await db.prepare('SELECT profile_name, manual_name FROM student_curators WHERE user_id=?').bind(u.id).first();
  return { ...pub(u), curator: c?.profile_name || c?.manual_name || '' };
}

const OBJECTS = ['geyser','diamond','lab','storm','salt','crater','barge','aurora','fum','balloon'];
const LETTERS = Array.from('ЭЛЕКТРОЛИТ');
const PLACES = 5;
// A stage number, stars, a local score or a claimed level cannot earn a new letter.
function passed(pair,owner){
  if(!Array.isArray(pair)||!(pair.length===4||(pair.length===5&&pair[4]===2)))return false;
  const [id,attempt,...answers]=pair;
  if(typeof id!=='string'||!Object.hasOwn(TPI,id)||!Number.isInteger(attempt)||attempt<0||attempt>0xffffffff)return false;
  return lessonPair(TPI[id],owner,attempt,pair.length===5?2:1).every((q,i)=>{
    const a=answers[i];
    if(q.fields)return fieldsOK(q,a);
    return q.o ? Number.isInteger(a)&&a===q.c : typeof a==='string'&&a.length<=100&&okNum(q,parseAns(a));
  });
}

async function mastered(db,player,owner,body) {
  const proofs=Array.isArray(body?.checks)?body.checks.slice(0,TOPICS):[];
  const earned=new Set(proofs.filter(p=>passed(p,owner)).map(p=>p[0]));
  const batch=[];
  if(earned.size)batch.push(db.prepare(`INSERT OR IGNORE INTO word_mastery(player,topic)
    SELECT ?,value FROM json_each(?)`).bind(player,JSON.stringify([...earned])));
  // Only guests on the pre-migration roster may bring across a pre-upgrade local save.
  const old=body?.legacy;
  if(player.startsWith('guest:')&&old?.ver===3&&Array.isArray(old.st)&&old.st.length===TOPICS){
    const valid=old.st.every(s=>Array.isArray(s)&&typeof s[0]==='string'&&Object.hasOwn(TPI,s[0])&&[0,1,2].includes(s[1]));
    const built=old.st.filter(s=>s?.[1]===2).map(s=>s[0]);
    if(valid&&new Set(old.st.map(s=>s[0])).size===TOPICS&&Number.isInteger(old.chkOk)&&old.chkOk>=2*built.length&&old.chkOk<=old.chk){
      batch.push(db.prepare(`INSERT OR IGNORE INTO word_mastery(player,topic)
        SELECT ?,value FROM json_each(?) WHERE EXISTS
        (SELECT 1 FROM word_legacy WHERE player=? AND imported=0)`).bind(player,JSON.stringify(built),player),
        db.prepare('UPDATE word_legacy SET imported=1 WHERE player=? AND imported=0').bind(player));
    }
  }
  const query=db.prepare('SELECT topic FROM word_mastery WHERE player=? ORDER BY topic').bind(player);
  const {results}=batch.length?(await db.batch([...batch,query])).at(-1):await query.all();
  return results.map(x=>x.topic);
}

async function wordHunt(req, env) {
  const body = await req.json().catch(() => null);
  const id = body?.object;
  if (id !== undefined && !OBJECTS.includes(id)) return json(req, 400, { error: 'Нысан табылмады.' });
  const guest = /^Guest ([a-f0-9]{64})$/.exec(req.headers.get('authorization') || '');
  let player, name = null, curator = null;
  if (guest) {
    name = str(body?.name, 40).replace(/\s+/g, ' ');
    curator = str(body?.curator, 80).replace(/\s+/g, ' ');
    if (!name || !curator) return json(req, 400, { error: 'Аты-жөніңді және кураторыңды жаз.' });
    // Guest credentials cannot be used for student sessions, or vice versa.
    player = 'guest:' + await sha('guest:' + guest[1]);
  } else {
    const me = await auth(req, env);
    if (!me) return json(req, 401, { error: 'Химлабтан қайта кір.' });
    if (me.role === 'admin') return json(req, 403, { error: 'Әкімші жарысқа қатыспайды.' });
    player = me.id;
  }
  const db = env.DB, batch = [];
  const topics = await mastered(db,player,guest ? guest[1] : player,body);
  const {allowed} = wordLevels(topics);
  if (id !== undefined) {
    // D1 serializes the transaction. No client save, rank, clock or previous loot can grant a place.
    // The letter is stored only while the player still has an unlocked slot, so parallel requests cannot exceed it.
    batch.push(db.prepare(`INSERT OR IGNORE INTO word_letters(player, object_id)
        SELECT ?,? WHERE (SELECT COUNT(*) FROM word_letters WHERE player=?) < ?`).bind(player, id, player, allowed),
      db.prepare(`INSERT INTO word_finishes(player, finished, code, guest_name, guest_curator)
        SELECT ?,?,?,?,? WHERE (SELECT COUNT(*) FROM word_letters WHERE player=?)=?
        ON CONFLICT(player) DO NOTHING`).bind(player, Date.now(), rnd(6).toUpperCase(), name, curator, player, OBJECTS.length));
  }
  batch.push(db.prepare('SELECT object_id FROM word_letters WHERE player=?').bind(player),
    db.prepare('SELECT place, code FROM word_finishes WHERE player=?').bind(player));
  const [found, finish] = (await db.batch(batch)).slice(-2);
  const row = finish.results[0], won = !!row && row.place <= PLACES;
  const seen = new Set(found.results.map(r => r.object_id));
  if (id !== undefined && !seen.has(id)) {
    return json(req, 403, {error: 'Келесі әріп әлі ашылмады. Өлкедегі барлық ғимаратты салып, «Құпия» бөлімін тексер.', locked:true, allowed});
  }
  const tiles=OBJECTS.map((object,i)=>seen.has(object)?{object,letter:LETTERS[i]}:null);
  // Keep the spelling hidden until the last find, including in the API response.
  return json(req, 200, {
    tiles: row ? tiles : [4,7,2,5,9,1,8,6,0,3].map(i=>tiles[i]),
    complete: !!row, won, allowed, topics, ...(won ? { place: row.place, code: row.code } : {}),
  });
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
  const gid=await guestId(req);
  if(gid)return await env.DB.prepare('SELECT * FROM users WHERE id=?').bind(gid).first()||null;
  const h = req.headers.get('authorization') || '';
  const t = h.startsWith('Bearer ') ? h.slice(7) : '';
  if (!/^[a-f0-9]{64}$/.test(t)) return null;
  const row = await env.DB.prepare(
    'SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires > ?'
  ).bind(await sha(t), Date.now()).first();
  return row || null;
}

const pub = (u) => ({
  id: u.id, fn: u.fn, ln: u.ln, cls: '11', avatar: safeJSON(u.avatar),
  built: u.built || 0, stars: u.stars || 0, acc: u.acc || 0, score: u.score || 0, role: u.role || '',
});
const ITEM = /^(L[0-8]|R:(stone|flask|pen|medal|gem)|WORD)$/;
async function prizesOf(env, uid) {
  const { results } = await env.DB.prepare('SELECT item, prize AS note, prize_t AS t, seen FROM finds WHERE user_id = ? AND prize IS NOT NULL ORDER BY prize_t DESC').bind(uid).all();
  return results.map((r) => ({ item: r.item, note: r.note, t: r.t, seen: !!r.seen }));
}
function safeJSON(s) { try { return JSON.parse(s || 'null'); } catch { return null; } }

function cleanAvatar(a) {
  if (!a || typeof a !== 'object') return null;
  const o = {};
  for (const k of ['skin', 'hair', 'hc', 'eyes', 'top', 'tc', 'pants', 'shoes', 'acc', 'g']) {
    if (a[k] != null) o[k] = str(String(a[k]), 16).replace(/[^#a-zA-Z0-9_-]/g, '');
  }
  return o;
}

const guestId=async req=>{
  const m=/^Guest ([a-f0-9]{64})$/.exec(req.headers.get('authorization')||'');
  return m?'guest:'+await sha('guest:'+m[1]):null;
};
const isGuest=u=>u.id.startsWith('guest:');
function regionsOf(u){
  const st=safeJSON(u.stations);
  return wordLevels(Array.isArray(st)?st.filter(s=>s?.[1]===2).map(s=>s[0]):[]).counts;
}
const studentFilter="COALESCE(role,'') != 'admin'";
async function rank(env,u){
  if(u.role==='admin')return null;
  const row=await env.DB.prepare(`SELECT COUNT(*) AS total, 1+COALESCE(SUM(
    score>? OR (score=? AND (created<? OR (created=? AND id<?)))),0) AS pos
    FROM users WHERE ${studentFilter}`).bind(u.score||0,u.score||0,u.created,u.created,u.id).first();
  return {all:row.pos,total:row.total,cls:row.pos,clsTot:row.total};
}
async function openGuest(req,env){
  const id=await guestId(req);
  if(!id)return json(req,401,{error:'Қонақ кілті жарамсыз.'});
  const body=await req.json().catch(()=>null);
  const fn=str(body?.name,40).replace(/\s+/g,' '),curator=str(body?.curator,80).replace(/\s+/g,' ');
  if(!fn||!curator)return json(req,400,{error:'Аты-жөнің мен кураторыңды жаз.'});
  const db=env.DB,now=Date.now();
  const [, ,account]=await db.batch([
    db.prepare(`INSERT INTO users(id,fn,ln,cls,created,seen,role,logins) VALUES(?,?,'','11',?,?,'',1)
      ON CONFLICT(id) DO UPDATE SET seen=excluded.seen,logins=COALESCE(users.logins,0)+1`).bind(id,fn,now,now),
    db.prepare(`INSERT OR IGNORE INTO student_curators(user_id,manual_name) VALUES(?,?)`).bind(id,curator),
    db.prepare('SELECT * FROM users WHERE id=?').bind(id),
  ]);
  let u=account.results[0];
  if(body.save?.ver===3&&Array.isArray(body.save.st)){
    await storeWorld(db,u,body.save);
    u=await db.prepare('SELECT * FROM users WHERE id=?').bind(id).first();
  }
  return json(req,200,{user:await privateUser(db,u),save:safeJSON(u.save),rank:await rank(env,u)});
}
async function storeWorld(db,me,incoming){
  // Compare-and-swap prevents an older request or another tab rolling back newly saved stations.
  let previous=me.save;
  for(let i=0;i<5;i++){
    const merged=mergeWorld(safeJSON(previous),incoming),text=JSON.stringify(merged);
    if(text===previous)return;
    const s=statsFrom(merged);
    const r=await db.prepare(`UPDATE users SET save=?,built=?,stars=?,acc=?,score=?,seen=?
      WHERE id=? AND save IS ?`).bind(text,s.built,s.stars,s.acc,s.score,Date.now(),me.id,previous??null).run();
    if(r.meta.changes)return;
    previous=(await db.prepare('SELECT save FROM users WHERE id=?').bind(me.id).first()).save;
  }
  throw new Error('Progress write conflict');
}

export default {
  async fetch(req, env) {
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors(req) });
    const url = new URL(req.url);
    const p = url.pathname.replace(/\/+$/, '');
    try {
      if (p === '' || p === '/api') return json(req, 200, { ok: true, name: 'himiya-alemi' });

      if ((p === '/api/login' || p === '/api/juz') && req.method === 'POST') {
        const body = await req.json().catch(() => null);
        const viaJuz = p === '/api/juz';
        const login = viaJuz ? '' : normLogin(body?.login);
        const pw = typeof body?.password === 'string' ? body.password : '';
        const jt = viaJuz && typeof body?.token === 'string' ? body.token.trim() : '';
        if (viaJuz ? !/^[A-Za-z0-9._~+\/=-]{20,3800}$/.test(jt) : !login || !pw || pw.length > 512)
          return json(req, 400, { error: viaJuz ? 'Химлаб токені жарамсыз.' : 'Логин мен құпиясөзді жаз.' });
        const ip = req.headers.get('cf-connecting-ip') || '';
        const key = await sha('rl:' + ip);
        const now = Date.now();
        const rl = await env.DB.prepare('SELECT n, t FROM ratelimit WHERE k = ?').bind(key).first();
        if (rl && now - rl.t < 600000 && rl.n >= 20) return json(req, 429, { error: LOGIN_ERR[429] });
        await env.DB.prepare('INSERT INTO ratelimit (k, n, t) VALUES (?, 1, ?) ON CONFLICT(k) DO UPDATE SET n = CASE WHEN ? - t > 600000 THEN 1 ELSE n + 1 END, t = CASE WHEN ? - t > 600000 THEN ? ELSE t END')
          .bind(key, now, now, now, now).run();
        let j;
        try { j = viaJuz ? await juzProfile(jt, '') : await juzSignin(login, pw); } catch { return json(req, 502, { error: 'JUZ40-пен байланысу мүмкін болмады. Кейінірек қайталап көр.' }); }
        if (j.err) return json(req, j.err >= 500 ? 502 : j.err, { error: j.err >= 500 ? 'JUZ40 кіру қызметі қазір қолжетімсіз. Кейінірек қайталап көр.' : viaJuz ? 'Химлаб сессиясы аяқталған. Химлабқа қайта кіріп, ойынды сол жерден аш.' : LOGIN_ERR[j.err] || LOGIN_ERR[401] });
        const id = await userIdOf(j.id);
        const role = isAdmin(env, j.keys) ? 'admin' : '';
        await env.DB.prepare(
          'INSERT INTO users (id, fn, ln, cls, created, seen, role, cgroups, logins) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1) ON CONFLICT(id) DO UPDATE SET cls = excluded.cls, fn = excluded.fn, ln = excluded.ln, seen = excluded.seen, role = excluded.role, cgroups = excluded.cgroups, logins = COALESCE(users.logins, 0) + 1'
        ).bind(id, j.fn, j.ln, '11', now, now, role, null).run();
        await env.DB.prepare(`INSERT INTO student_curators(user_id,profile_name) VALUES (?,?)
          ON CONFLICT(user_id) DO UPDATE SET profile_name=excluded.profile_name`).bind(id, j.curator).run();
        const token = rnd(32);
        await env.DB.prepare('INSERT INTO sessions (token_hash, user_id, expires) VALUES (?, ?, ?)').bind(await sha(token), id, now + SESSION_DAYS * 864e5).run();
        const u = await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(id).first();
        return json(req, 200, { token, user: await privateUser(env.DB, u), save: safeJSON(u.save), rank: await rank(env, u), prizes: await prizesOf(env, id) });
      }

      if (p === '/api/guest' && req.method === 'POST') return await openGuest(req, env);
      if (p === '/api/hunt' && req.method === 'POST') return await wordHunt(req, env);

      if (p === '/api/rating' && req.method === 'GET') {
        const offset=int(url.searchParams.get('offset'),1e7);
        const me=await auth(req,env),admin=me?.role==='admin';
        const fields=admin?`, c.profile_name,c.manual_name,CASE WHEN json_valid(u.save) THEN json_extract(u.save,'$.st') END AS stations`:'';
        const join=admin?'LEFT JOIN student_curators c ON c.user_id=u.id':'';
        const {results}=await env.DB.prepare(`SELECT u.id,fn,ln,avatar,built,stars,acc,score,role ${fields}
          FROM users u ${join} WHERE ${studentFilter} ORDER BY score DESC,created ASC,u.id ASC LIMIT 51 OFFSET ?`).bind(offset).all();
        const list=results.slice(0,50).map(u=>{
          if(admin)return {...pub(u),guest:isGuest(u),regions:regionsOf(u),curator:u.profile_name||u.manual_name||''};
          return isGuest(u)?{...pub(u),guest:true,fn:'Зерттеуші '+u.id.slice(-6).toUpperCase(),ln:''}:pub(u);
        });
        return json(req,200,{list,offset,more:results.length>50,
          me:me&&me.role!=='admin'?{id:me.id,rank:await rank(env,me),user:{...pub(me),guest:isGuest(me)}}:null});
      }

      const me = await auth(req, env);
      if (!me) return json(req, 401, { error: 'Сессия аяқталды. Қайта кір.' });

      if (p === '/api/me' && req.method === 'GET') {
        return json(req, 200, { user: await privateUser(env.DB, me), save: safeJSON(me.save), rank: await rank(env, me), prizes: await prizesOf(env, me.id) });
      }

      if (p === '/api/progress' && req.method === 'PUT') {
        const raw = await req.text();
        if (raw.length > 120000) return json(req, 413, { error: 'Тым үлкен.' });
        const body = safeJSON(raw) || {};
        const sets = [], vals = [];
        if (body.save?.ver===3 && Array.isArray(body.save.st)) {
          await storeWorld(env.DB,me,body.save);
        }
        if (body.avatar) { sets.push('avatar = ?'); vals.push(JSON.stringify(cleanAvatar(body.avatar))); }
        let find = null;
        if (!isGuest(me) && typeof body.find === 'string' && body.find.startsWith('R:') && ITEM.test(body.find)) {
          const now = Date.now();
          const ins = await env.DB.prepare('INSERT OR IGNORE INTO finds (user_id, item, t) VALUES (?, ?, ?)').bind(me.id, body.find, now).run();
          const firstRow = await env.DB.prepare('SELECT user_id FROM finds WHERE item = ? ORDER BY t ASC, rowid ASC LIMIT 1').bind(body.find).first();
          const n = (await env.DB.prepare('SELECT COUNT(*) AS n FROM finds WHERE item = ?').bind(body.find).first()).n;
          find = { item: body.find, first: !!firstRow && firstRow.user_id === me.id, n, fresh: !!ins.meta?.changes };
        }
        if (body.prizeSeen === true) await env.DB.prepare('UPDATE finds SET seen = 1 WHERE user_id = ? AND prize IS NOT NULL').bind(me.id).run();
        sets.push('seen = ?'); vals.push(Date.now());
        await env.DB.prepare(`UPDATE users SET ${sets.join(', ')} WHERE id = ?`).bind(...vals, me.id).run();
        const u = await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(me.id).first();
        return json(req, 200, { user: await privateUser(env.DB, u), rank: await rank(env, u), save:safeJSON(u.save), find });
      }

      // ---------- әкімші кабинеті ----------
      if (p === '/api/staff/curator' && req.method === 'POST') {
        if (me.role !== 'admin') return json(req, 403, { error: 'Тек әкімшіге арналған.' });
        const body = await req.json().catch(() => null);
        const uid = str(body?.user, 80), name = str(body?.curator, 80).replace(/\s+/g, ' ');
        if (!name) return json(req, 400, { error: 'Куратордың атын жаз.' });
        const result = await env.DB.prepare(`INSERT INTO student_curators(user_id,manual_name)
          SELECT id, ? FROM users WHERE id=? AND role!='admin'
          ON CONFLICT(user_id) DO UPDATE SET manual_name=excluded.manual_name
          WHERE student_curators.profile_name=''`).bind(name, uid).run();
        if (!result.meta.changes) return json(req, 409, { error: 'Оқушы дерегін жаңартып көр.' });
        return json(req, 200, { curator: name });
      }
      if (p === '/api/staff/admin' && req.method === 'GET') {
        if (me.role !== 'admin') return json(req, 403, { error: 'Бұл бөлім тек әкімшіге арналған.' });
        const now = Date.now();
        const { results } = await env.DB.prepare(`SELECT u.id,u.fn,u.ln,u.role,u.created,u.seen,u.logins,u.avatar,
          u.built,u.stars,u.acc,u.score,c.profile_name,c.manual_name,
          CASE WHEN json_valid(u.save) THEN json_extract(u.save,'$.st') END AS stations,
          CASE WHEN json_valid(u.save) THEN json_extract(u.save,'$.unt') END AS best
          FROM users u LEFT JOIN student_curators c ON c.user_id=u.id
          WHERE ${studentFilter} ORDER BY u.score DESC,u.created ASC,u.id ASC`).all();
        const totals = {
          users:results.length,day:results.filter(x=>x.seen>now-864e5).length,
          week:results.filter(x=>x.seen>now-7*864e5).length,
          fresh:results.filter(x=>x.created>now-7*864e5).length,
          built:results.reduce((n,x)=>n+x.built,0),
        };
        const winners = await env.DB.prepare(`SELECT w.place, w.code, w.finished,
          COALESCE(w.guest_name, trim(u.fn || ' ' || COALESCE(u.ln,''))) AS name,
          COALESCE(w.guest_curator,NULLIF(c.profile_name,''),c.manual_name,'') AS curator,
          w.guest_name IS NOT NULL AS guest FROM word_finishes w
          LEFT JOIN users u ON u.id=w.player LEFT JOIN student_curators c ON c.user_id=w.player
          WHERE w.place<=? ORDER BY w.place`).bind(PLACES).all();
        return json(req, 200, { totals, winners: winners.results, users: results.map((u,i) => ({
          rank:i+1,guest:isGuest(u),best:int(u.best,100),
          regions:regionsOf(u),
          id: u.id, name: (u.fn + ' ' + (u.ln || '')).trim(), role: u.role || '', ...brief(u),
          curator: u.profile_name || u.manual_name || '', fromProfile: !!u.profile_name,
        })) });
      }

      if (p === '/api/staff/finds' && req.method === 'GET') {
        if (me.role !== 'admin') return json(req, 403, { error: 'Бұл бөлім тек әкімшіге арналған.' });
        const { results } = await env.DB.prepare(
          `SELECT f.user_id, f.item, f.t, f.prize, u.fn, u.ln, u.cls,
             (SELECT g.user_id FROM finds g WHERE g.item = f.item ORDER BY g.t ASC, g.rowid ASC LIMIT 1) AS first_user
           FROM finds f JOIN users u ON u.id = f.user_id ORDER BY f.t DESC LIMIT 300`
        ).all();
        return json(req, 200, { finds: results.map((r) => ({ user: r.user_id, item: r.item, t: r.t, prize: r.prize || '', name: (r.fn + ' ' + (r.ln || '')).trim(), cls: '11', first: r.first_user === r.user_id })) });
      }

      if (p === '/api/staff/prize' && req.method === 'POST') {
        if (me.role !== 'admin') return json(req, 403, { error: 'Бұл бөлім тек әкімшіге арналған.' });
        const body = await req.json().catch(() => null);
        const user = str(body?.user, 64), item = str(body?.item, 16), note = str(body?.note, 120);
        if (!user || !ITEM.test(item) || !note) return json(req, 400, { error: 'Сыйлықты жаз.' });
        const r = await env.DB.prepare('UPDATE finds SET prize = ?, prize_t = ?, seen = 0 WHERE user_id = ? AND item = ?').bind(note, Date.now(), user, item).run();
        if (!r.meta?.changes) return json(req, 404, { error: 'Олжа табылмады.' });
        return json(req, 200, { ok: true });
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
