// Run against an isolated in-memory SQLite database, never the deployed D1.
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';

const read = file => readFileSync(new URL('../' + file, import.meta.url), 'utf8');
import {runInNewContext} from 'node:vm';
import {createHash} from 'node:crypto';
import '../build.mjs';
const {default:worker}=await import('../src/index.js');
const {TP,lessonPair}=await import('../.generated/assessment.mjs');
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
  return { prepare, exec:sql=>db.exec(sql), batch(statements) {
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
  const slow = 'Guest '+'f'.repeat(64);
  const owner = auth=>auth===a.auth?a.id:auth===b.auth?b.id:auth.slice(6);
  const proof=(auth,t,attempt=144)=>{
    const pair=lessonPair(t,owner(auth),attempt);
    return [t.id,attempt,...pair.map(q=>q.o?q.c:String(q.a).replace('.',','))];
  };
  const play=(auth,object,checks=[],status=200,extra={})=>request('hunt',auth,
    {name:'Қонақ',curator:'Самал',object,checks,place:1,won:true,...extra},status);
  const all=TP.map(t=>proof(slow,t));
  const fakeSave={ver:3,chk:90,chkOk:90,st:TP.map(t=>[t.id,2,3])};
  assert.equal((await play(slow,objects[0],[],403,{save:fakeSave,legacy:fakeSave})).allowed,0);
  await request('progress',a.auth,{save:fakeSave},200,'PUT');
  assert.equal((await play(a.auth,objects[0],[],403,{save:fakeSave})).allowed,0);
  assert.equal((await play(slow,objects[0],[[...all[0].slice(0,3),null],['bogus',1,2,3]],403)).allowed,0);
  const one=await play(slow,objects[0],[all[0]]);
  assert.equal(one.allowed,1);
  assert.equal(one.tiles.filter(Boolean).length,1);
  assert.equal((await play(slow,objects[0],[all[0],all[0]])).allowed,1);
  assert.equal((await play(slow,objects[1],all.slice(0,4),403)).allowed,1);
  const scattered=all.filter((_,i)=>i%5!==4);
  assert.equal((await play(slow,objects[1],scattered,403)).allowed,1);
  const two=await play(slow,undefined,[all[4]]);
  assert.equal(two.allowed,2);
  const raced=await Promise.all(objects.slice(1).map(async object=>{
    const res=await worker.fetch(new Request('https://test/api/hunt',{method:'POST',headers:{authorization:slow},
      body:JSON.stringify({object,name:'Оқушы',curator:'Самал'})}),env);
    assert.ok([200,403].includes(res.status));return res.status;
  }));
  assert.equal(raced.filter(r=>r===200).length,1);
  for(let i=1;i<=7;i++)assert.equal((await play(slow,objects[i+1],[all[5*i+4]])).allowed,i+2);
  const almost=await play(slow,undefined);
  assert.equal(almost.topics.length,44);
  assert.equal(almost.tiles.filter(Boolean).length,9);
  assert.equal(almost.complete,false);
  assert.equal((await play(slow,objects.at(-1),[],403)).allowed,9);
  assert.equal((await play(slow,undefined,[all[44]])).allowed,10);
  const players=[a.auth,guests[0],b.auth,...guests.slice(1)];
  for(const p of players){
    const open=await play(p,undefined,TP.map(t=>proof(p,t)));
    assert.ok(open.tiles.every(x=>x===null));
    assert.equal(open.allowed,10);
    for(const obj of objects.slice(0,-1).reverse()) {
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

test('Front end and Worker agree for every topic and all nine level boundaries',()=>{
  const js=read('../index.html').split('<script>\n')[1].split('/* End topic practice data */')[0];
  const ui=runInNewContext(js+'\n;({TP,lessonPair,wordLevels});}',{innerWidth:375});
  assert.equal(ui.TP.length,45);
  const owner='a'.repeat(64);
  for(const [i,t] of ui.TP.entries()){
    const done=ui.TP.slice(0,i+1).map(t=>t.id);
    assert.equal(ui.wordLevels(done).allowed,1+Math.floor((i+1)/5));
    for(let n=1;n<=100;n++){
      const seed=(n*37894613)>>>0;
      const pair=ui.lessonPair(t,owner,seed);
      assert.equal(JSON.stringify(pair),JSON.stringify(lessonPair(TP[i],owner,seed)));
    }
  }
});

test('Previous guest finds and authenticated builds survive an idempotent migration',async()=>{
  const DB=database(),token='c'.repeat(64);
  const player='guest:'+createHash('sha256').update('guest:'+token).digest('hex');
  const save={ver:3,chk:10,chkOk:10,st:TP.map((t,i)=>[t.id,i<5?2:0,0])};
  DB.prepare('INSERT INTO users (id,fn,save) VALUES (?,?,?)').bind('old','Тест',JSON.stringify(save)).run();
  DB.prepare('INSERT INTO word_letters(player,object_id) VALUES (?,?)').bind(player,objects[0]).run();
  DB.exec(read('migrate-6.sql'));
  DB.exec(read('migrate-6.sql'));
  assert.equal(DB.prepare('SELECT COUNT(*) AS n FROM word_mastery WHERE player=?').bind('old').first().n,5);
  const post=async legacy=>{
    const res=await worker.fetch(new Request('https://test/api/hunt',{method:'POST',headers:{authorization:'Guest '+token},
      body:JSON.stringify({legacy,name:'Оқушы',curator:'Самал'})}),{DB});
    assert.equal(res.status,200);return res.json();
  };
  const first=await post(save);
  assert.equal(first.allowed,2);
  assert.equal(first.tiles.filter(Boolean).length,1);
  const all={ver:3,chk:90,chkOk:90,st:TP.map(t=>[t.id,2,0])};
  assert.deepEqual(await post(all),first);
  DB.exec(read('migrate-6.sql'));
  assert.deepEqual(await post(all),first);
  const winnerCode='TESTONLY';
  DB.prepare('INSERT INTO word_finishes(place,player,code,finished) VALUES (?,?,?,?)').bind(2,player,winnerCode,1).run();
  for(const obj of objects.slice(1))DB.prepare('INSERT INTO word_letters(player,object_id) VALUES (?,?)').bind(player,obj).run();
  const won=await post();
  assert.ok(won.complete&&won.won);
  assert.equal(won.place,2);
  assert.equal(won.code,winnerCode);
  assert.equal(won.tiles.map(t=>t.letter).join(''),'ЭЛЕКТРОЛИТ');
});
