// Run against an isolated in-memory SQLite database, never the deployed D1.
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';

const read = file => readFileSync(new URL('../' + file, import.meta.url), 'utf8');
const { default: worker } = await import('data:text/javascript;base64,' + Buffer.from(read('src/index.js')).toString('base64'));
function database() {
  const db = new DatabaseSync(':memory:');
  db.exec(read('schema.sql'));
  db.exec(read('migrate-5.sql'));
  const prepare = sql => {
    const stmt = db.prepare(sql);
    let args = [];
    return {
      bind(...values) { args = values; return this; },
      first: () => stmt.get(...args),
      all: () => ({ results: stmt.all(...args) }),
      run: () => ({ meta: stmt.run(...args) }),
    };
  };
  return { prepare, batch(statements) {
    db.exec('BEGIN');
    try {
      const result = statements.map(stmt => stmt.all());
      db.exec('COMMIT');
      return result;
    } catch (e) { db.exec('ROLLBACK'); throw e; }
  }};
}
const objects = 'geyser diamond lab storm salt crater barge aurora fum balloon'.split(' ');
test('Private curator, grade, mixed guest/student first five and repeat attempts', async t => {
  const env = { DB: database(), ADMINS: '77777777777' };
  const request = async (path, authorization='', body, status=200, method=body?'POST':'GET') => {
    const res = await worker.fetch(new Request('https://test/api/'+path, {
      method, headers:{authorization}, body:JSON.stringify(body),
    }), env);
    const data = await res.json();
    assert.equal(res.status,status,JSON.stringify(data));
    return data;
  };
  let profile;
  t.mock.method(globalThis,'fetch',async () => Response.json(profile));
  async function login(user) {
    profile = { firstname:'Тест', ...user };
    const res = await request('juz','',{token:'x'.repeat(25)});
    return {auth:'Bearer '+res.token, ...res.user};
  }
  const admin = await login({id:'admin', phone:env.ADMINS});
  const a = await login({id:'one',group:{curator:{firstname:'Ай',lastname:'Қанат'}}});
  const b = await login({id:'two'});
  assert.equal(a.curator,'Ай Қанат');
  assert.equal(a.cls,'11');
  assert.equal(b.curator,'');
  await request('staff/curator',b.auth,{user:b.id,curator:'X'},403);
  await request('staff/curator',admin.auth,{user:a.id,curator:'X'},409);
  await request('staff/curator',admin.auth,{user:b.id,curator:'Жанар'});
  assert.equal((await login({id:'two'})).curator,'Жанар');
  assert.equal((await request('me',b.auth)).user.curator,'Жанар');
  assert.ok((await request('rating')).list.every(u=>!('curator' in u)));
  const fake = await request('progress',a.auth,{save:{ver:3,found:objects},find:'WORD',cls:'8',curator:'X'},200,'PUT');
  assert.equal(fake.user.cls,'11');
  assert.equal(fake.user.curator,'Ай Қанат');
  assert.equal(fake.find,null);
  await request('hunt',admin.auth,{},403);
  await request('hunt','',{},401);
  await request('hunt',a.auth,{object:'unknown'},400);
  const guests = Array.from({length:5},(_,i)=>'Guest '+String(i).repeat(64));
  await request('hunt',guests[0],{},400);
  const saveWith = built => ({ver:3,st:Array.from({length:built},()=>[0,2,0])});
  // Әріптер сабақ санымен ашылады: 3 сабақ — 1 әріп.
  const slow = 'Guest '+'f'.repeat(64);
  const tryLetter = (object,built,status) => request('hunt',slow,{object,name:'Баяу',curator:'Самал',save:saveWith(built)},status);
  assert.equal((await tryLetter(objects[0],2,403)).need,3);
  assert.equal((await tryLetter(objects[0],3)).tiles.filter(Boolean).length,1);
  assert.equal((await tryLetter(objects[0],3)).tiles.filter(Boolean).length,1);
  const blocked = await tryLetter(objects[1],5,403);
  assert.equal(blocked.need,6);
  assert.equal((await request('hunt',slow,{object:objects[1],name:'Баяу',curator:'Самал',save:{ver:3,st:Array(40).fill([0,1,3])}},403)).allowed,0);
  const raced = await Promise.all(objects.slice(1).map(o=>request('hunt',slow,{object:o,name:'Баяу',curator:'Самал',save:saveWith(6)}).catch(()=>null)));
  assert.equal((await tryLetter(undefined,6)).tiles.filter(Boolean).length,2);
  assert.equal(raced.filter(r=>r).length,1);
  const play = (auth,object) => request('hunt',auth,{object,name:'Қонақ',curator:'Самал',place:1,won:true,save:saveWith(30)});
  const players = [a.auth,guests[0],b.auth,...guests.slice(1)];
  for(const p of players) {
    assert.ok((await play(p)).tiles.every(x=>x===null));
    for(const obj of [...objects.slice(0,-1).reverse(),objects[0]]) {
      const x=await play(p,obj);
      assert.equal(x.complete,false);
      assert.ok(!x.code);
    }
  }
  const results = await Promise.all([...players,...players].map(p=>play(p,objects.at(-1))));
  const wins = new Set();
  for(const [i,r] of results.entries()){
    assert.ok(r.complete);
    assert.equal(r.tiles.map(x=>x.letter).join(''),'ЭЛЕКТРОЛИТ');
    assert.deepEqual(r,await play(players[i%players.length]));
    if(r.won) { assert.ok(r.code); wins.add(r.place); }
    else assert.ok(!r.code && !r.place);
  }
  assert.deepEqual([...wins].sort(),[1,2,3,4,5]);
  assert.equal(results.filter(r=>!r.won).length,4);
  await request('staff/admin',a.auth,undefined,403);
  const report=await request('staff/admin',admin.auth);
  assert.equal(report.winners.length,5);
  assert.ok(report.winners.some(w=>w.guest && w.curator==='Самал'));
  assert.ok(report.winners.every(w=>results.some(r=>r.code===w.code && r.place===w.place)));
});
