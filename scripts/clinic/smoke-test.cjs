const assert = require('node:assert/strict');
require('@next/env').loadEnvConfig(process.cwd());
const base = process.env.BASE_URL;
const jar = new Map();
async function call(path, options = {}, authenticated = true) {
 const headers = {...options.headers};
 if (authenticated) headers.Cookie = [...jar.values()].join('; ');
 const res = await fetch(base + path, {...options,headers,redirect:'manual'});
 if(authenticated) for(const raw of res.headers.getSetCookie()) {const part=raw.split(';')[0]; jar.set(part.split('=')[0],part);}
 const text = await res.text(); let data; try{data=JSON.parse(text)}catch{data=text}
 return {status:res.status,data};
}
async function post(body) {return call('/api/clinic',{method:'POST',headers:{'Content-Type':'application/json',Origin:base},body:JSON.stringify(body)})}
(async()=>{
 assert.equal((await call('/api/clinic',{},false)).status,401);
 const csrf = await call('/api/auth/csrf');
 await call('/api/auth/callback/credentials',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({csrfToken:csrf.data.csrfToken,email:process.env.ADMIN_EMAIL,password:process.env.ADMIN_PASSWORD,callbackUrl:base+'/dashboard'})});
 assert.equal((await call('/api/auth/session')).data.user.email,process.env.ADMIN_EMAIL);
 let overview = await call('/api/clinic'); assert.equal(overview.status,200,JSON.stringify(overview.data));
 assert.equal(overview.data.professionals.length,3);
 const patients=await call('/api/clinic?action=patients&q=DEMO'); assert.equal(patients.status,200,JSON.stringify(patients.data)); assert.equal(patients.data.length,3,JSON.stringify(patients.data));
 assert.deepEqual((await call('/api/clinic?action=patients&q=INEXISTENTE')).data,[]);
 const slot=overview.data.slots.find(s=>s.status==='AVAILABLE' && !overview.data.requests.some(r=>r.slotId===s.id)); assert.ok(slot);
 for(const p of patients.data.slice(0,2)) {
  const identity = await post({action:'authorizePatient',patientId:p.id,identityVerified:true,verificationNote:'TESTE SINTETICO: identidade DEMO conferida.'});
  assert.equal(identity.status,200,JSON.stringify(identity.data));
  assert.equal((await post({action:'request',slotId:slot.id,patientId:p.id,patientAuthorization:identity.data.patientAuthorization})).status,200);
 }
 overview=await call('/api/clinic'); const requests=overview.data.requests.filter(r=>r.slotId===slot.id);
 assert.equal(requests.length,2); assert.ok(requests.every(r=>r.status==='PENDING'));
 assert.equal(overview.data.slots.find(s=>s.id===slot.id).status,'AVAILABLE');
 assert.equal((await post({action:'confirm',requestId:requests[0].id,note:'Teste demo sem confirmação'})).status,400);
 const results=await Promise.all(requests.map(r=>post({action:'confirm',requestId:r.id,patientConfirmed:true,note:'TESTE DEMO: confirmação fictícia registrada pelo teste de integração.'})));
 assert.deepEqual(results.map(r=>r.status).sort(),[200,409]);
 overview=await call('/api/clinic'); const final=overview.data.requests.filter(r=>r.slotId===slot.id);
 assert.equal(final.filter(r=>r.status==='CONFIRMED').length,1);
 assert.equal(overview.data.slots.find(s=>s.id===slot.id).status,'BOOKED');
 const pending=final.find(r=>r.status==='PENDING'); assert.equal((await post({action:'cancel',requestId:pending.id})).status,200);
 assert.equal((await call('/api/clinic?kind=EXAM')).data.slots.every(s=>s.kind==='EXAM'),true);
 const page=await call('/dashboard/clinic'); assert.equal(page.status,200);
 console.log('PASS: autenticação; pacientes; busca vazia; agenda SQL; pendência sem reserva; confirmação obrigatória; concorrência (uma marcação); cancelamento; filtros; dashboard HTTP 200.');
})().catch(e=>{console.error(e);process.exit(1)});
