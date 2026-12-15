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
    return [t.id,attempt,...pair.map(q=>q.fields?q.fields.map(f=>String(f[2]).replace('.',',')):q.o?q.c:String(q.a).replace('.',',')),2];
  };
  const play=(auth,object,checks=[],status=200,extra={})=>request('hunt',auth,
    {name:'Қонақ',curator:'Самал',object,checks,place:1,won:true,...extra},status);
  const all=TP.map(t=>proof(slow,t));
  const fakeSave={ver:3,chk:90,chkOk:90,st:TP.map(t=>[t.id,2,3])};
  assert.equal((await play(slow,objects[0],[],403,{save:fakeSave,legacy:fakeSave})).allowed,0);
  await request('progress',a.auth,{save:fakeSave},200,'PUT');
  assert.equal((await play(a.auth,objects[0],[],403,{save:fakeSave})).allowed,0);
  assert.equal((await play(slow,objects[0],[[...all[0].slice(0,3),null,2],['bogus',1,2,3]],403)).allowed,0);
  const partial=structuredClone(all[0]);
  assert.equal(partial[3].length,3);
  partial[3][2]='0';
  assert.equal((await play(slow,objects[0],[partial],403)).allowed,0);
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

test('Guest cloud restore, stale tabs, private leaderboard and admin analytics',async t=>{
  const DB=database(),env={DB,ADMINS:'77777777777'};
  const get=async (path,key,body,method=body?'POST':'GET',status=200)=>{
    const response=await worker.fetch(new Request('https://test/api/'+path,{headers:{authorization:key},method,body:JSON.stringify(body)}),env);
    const data=await response.json();
    assert.equal(response.status,status,JSON.stringify(data).slice(0,160));return data;
  };
  const guest='Guest '+'7'.repeat(64),profile={name:'Оқушы А',curator:'Куратор А'};
  const save=(from,n,edit,epoch=0)=>({ver:3,seed:1443,name:'Карта',epoch,edit,chk:n*2,chkOk:n*2,unt:70,
    st:TP.map((t,i)=>[t.id,i>=from&&i<from+n?2:0,0]),found:['lab'],rare:['pen'],workDone:['2.4']});
  const put=(key,save)=>get('progress',key,{save},'PUT');
  await get('guest','',profile,'POST',401);
  const opened=await get('guest',guest,profile);
  assert.equal(opened.save,null);
  assert.equal(opened.rank.total,1);
  await put(guest,{ver:3,st:[],testOnly:true,unt:60});
  assert.equal((await get('me',guest)).save.unt,60);
  await put(guest,save(0,5,2));
  await put(guest,{ver:3,st:[],testOnly:true,unt:40});
  const again=await get('guest',guest,profile);
  assert.equal(again.user.built,5);
  assert.equal(again.user.id,opened.user.id);
  assert.equal(again.user.curator,profile.curator);
  const large=save(5,1,3);
  large.mis=Array.from({length:40},()=>({tid:'1.2',q:'test',ex:'a'.repeat(1360)}));
  await Promise.all([put(guest,save(0,0,1)),put(guest,large)]);
  const fresh=await get('me',guest);
  assert.equal(fresh.user.built,6);
  assert.equal(fresh.save.mis[39].ex.length,1360);
  assert.equal(fresh.save.unt,70);
  const other='Guest '+'9'.repeat(64);
  assert.equal((await get('guest',other,profile)).save,null);
  await get('staff/admin',guest,undefined,'GET',403);
  let profileJ={id:'admin',firstname:'Әкімші',phone:env.ADMINS};
  t.mock.method(globalThis,'fetch',async()=>Response.json(profileJ));
  const admin='Bearer '+(await get('juz','',{token:'t'.repeat(25)})).token;
  profileJ={id:'abc',firstname:'Басқа'};
  const signed='Bearer '+(await get('juz','',{token:'k'.repeat(25)})).token;
  await put(signed,save(0,2,1));
  await put(signed,save(0,0,3));
  assert.equal((await get('me',signed)).user.built,2);
  for(const key of ['',guest,signed]){
    const board=await get('rating',key);
    assert.equal(board.list.length,3);
    assert.ok(!JSON.stringify(board.list).includes(profile.name));
    assert.ok(!JSON.stringify(board).includes(profile.curator));
    assert.ok(!board.list.some(u=>u.role==='admin'));
    if(key)assert.equal(board.list[board.me.rank.all-1].id,board.me.id);
  }
  const detail=await get('rating',admin);
  assert.equal(detail.list[0].fn,profile.name);
  assert.equal(detail.list[0].curator,profile.curator);
  const stats=await get('staff/admin',admin);
  assert.equal(stats.totals.users,3);
  assert.equal(stats.users[0].rank,1);
  assert.deepEqual(stats.users[0].regions,[5,1,0,0,0,0,0,0,0]);
  await get('staff/curator',admin,{user:opened.user.id,curator:'Өзгерді'});
  assert.equal((await get('guest',guest,profile)).user.curator,'Өзгерді');
  await put(guest,save(0,0,5,1));
  await put(guest,save(0,5,7));
  assert.equal((await get('me',guest)).user.built,0);
  for(let i=0;i<50;i++)DB.prepare("INSERT INTO users(id,fn,created) VALUES (?,'Test',?)").bind('x'+i,10+i).run();
  const head=await get('rating',guest),tail=await get('rating?offset=50',guest);
  assert.ok(head.more&&!tail.more);
  assert.equal(new Set([...head.list,...tail.list].map(u=>u.id)).size,53);
});

test('Lesson challenges require every value and stay out of the timed quiz',async()=>{
  const js=read('../index.html').split('<script>\n')[1].split('/* End topic practice data */')[0];
  const ui=runInNewContext(js+'\n;({TP,lessonPair,studyBank,fullProblems,examSet});}',{innerWidth:375});
  const {fieldsOK}=await import('../.generated/assessment.mjs');
  const prompts=new Set(ui.fullProblems.map(q=>q.q));
  const subjects=new Set(ui.fullProblems.map(q=>q.tid));
  assert.equal(new Set(ui.studyBank.map(q=>q.q)).size,137);
  assert.equal(subjects.size,29);
  assert.equal(prompts.size,49);
  assert.equal(ui.fullProblems.filter(q=>q.fields.length>1).length,31);
  for(const q of ui.fullProblems){
    const inputs=q.fields.map(f=>String(f[2]));
    assert.ok(!q.o && q.ex);
    assert.ok(fieldsOK(q,inputs));
    assert.ok(fieldsOK(q,inputs.map(x=>x.replace('.',','))));
    assert.ok(!fieldsOK(q,inputs.slice(1)));
    assert.ok(!fieldsOK(q,[...inputs,'0']));
    for(const i of inputs.keys()){
      for(const bad of ['',' ','9999','1/0','NaN',null]){
        const wrong=inputs.slice();
        wrong[i]=bad;
        assert.ok(!fieldsOK(q,wrong));
      }
    }
  }
  const drawn=new Set();
  for(const t of ui.TP){
    for(let n=1;n<=120;n++){
      const [a,b]=ui.lessonPair(t,'a'.repeat(64),n*33733913);
      assert.ok(a.q && b.q && a.q!==b.q);
      if(t.id!=='9.5')assert.equal(b.tid,t.id);
      if(subjects.has(t.id)){
        assert.ok(b.fields);
        drawn.add(b.q);
      }
    }
  }
  assert.deepEqual(drawn,prompts);
  for(let n=0;n<500;n++){
    const set=ui.examSet();
    assert.equal(set.length,10);
    assert.ok(set.every(q=>!prompts.has(q[2])&&Array.isArray(q[3])));
  }
});
