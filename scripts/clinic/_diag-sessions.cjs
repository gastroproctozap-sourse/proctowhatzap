const fs = require('fs');
const env = fs.readFileSync('.env', 'utf8').split(/\r?\n/).find(l => l.startsWith('DATABASE_URL='));
const url = env.split('=').slice(1).join('=').trim().replace(/^"|"$/g, '');
const m = url.match(/^mysql:\/\/([^:]+):([^@]+)@([^:\/]+):(\d+)\/(\w+)/);
console.log('user=' + m[1] + ' host=' + m[3] + ' port=' + m[4] + ' db=' + m[5]);
const mysql = require('mysql2/promise');
(async () => {
  const c = await mysql.createConnection({ host: m[3], port: +m[4], user: m[1], password: m[2], database: m[5] });
  const [rows] = await c.query('SELECT sessionId,name,status,updatedAt FROM Session ORDER BY updatedAt DESC LIMIT 20');
  rows.forEach(r => console.log(r.sessionId, '|', r.name, '|', r.status, '|', r.updatedAt));
  const [auth] = await c.query('SELECT sessionId,COUNT(*) n FROM authstate GROUP BY sessionId');
  console.log('authstate:', JSON.stringify(auth));
  await c.end();
})().catch(e => console.log('ERR', e.message));
