// On/off control for the Satisfactory instance. Served through a Lambda Function URL.
// The whole page lives under a secret path, so the bookmarked link is the only credential.
// GET  /<secret>/             -> small HTML page
// POST /<secret>/api/{status|start|stop}
// GET  /<secret>/api/saves          -> latest save of each game, from S3
// GET  /<secret>/api/download?key=  -> 302 to a short-lived S3 link for that save
import { S3Client, ListObjectsV2Command, GetObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { EC2Client, DescribeInstancesCommand, StartInstancesCommand, StopInstancesCommand } from '@aws-sdk/client-ec2';

const ec2 = new EC2Client({});
const s3 = new S3Client({});
const { INSTANCE_ID, SECRET, GAME_RECORD, SAVES_BUCKET } = process.env;

const json = (code, body) => ({ statusCode: code, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

async function status() {
  const r = await ec2.send(new DescribeInstancesCommand({ InstanceIds: [INSTANCE_ID] }));
  const i = r.Reservations?.[0]?.Instances?.[0];
  return { state: i?.State?.Name ?? 'unknown', ip: i?.PublicIpAddress ?? null, address: GAME_RECORD };
}

// A game is a session name. Save files are <Session>_autosave_N[_continue].sav or <Session>_<stamp>.sav.
const gameOf = (key) => key.split('/').pop().replace(/\.sav$/, '').replace(/_(autosave_\d+(_continue)?|\d{6,8}-\d{6})$/, '');

async function latestSaves() {
  const all = [];
  let token;
  do {
    const r = await s3.send(new ListObjectsV2Command({ Bucket: SAVES_BUCKET, Prefix: 'saves/server/', ContinuationToken: token }));
    all.push(...(r.Contents ?? []));
    token = r.NextContinuationToken;
  } while (token);
  const best = {};
  for (const o of all.filter((o) => o.Key.endsWith('.sav'))) {
    const g = gameOf(o.Key);
    if (!best[g] || o.LastModified > best[g].LastModified) best[g] = o;
  }
  return Object.entries(best)
    .map(([game, o]) => ({ game, file: o.Key.split('/').pop(), key: o.Key, size: o.Size, modified: o.LastModified.toISOString() }))
    .sort((a, b) => b.modified.localeCompare(a.modified));
}

const PAGE = `<!doctype html><meta name=viewport content="width=device-width,initial-scale=1"><title>Factory</title>
<style>body{font:16px system-ui;max-width:28rem;margin:3rem auto;padding:0 16px}button{font:inherit;padding:.6rem 1rem;margin:.25rem .25rem .25rem 0}</style>
<h1>Satisfactory server</h1><p id=s>Loading...</p>
<button onclick="go('start')">Start</button><button onclick="go('stop')">Stop</button>
<h2>Latest saves</h2><div id=v>Loading...</div>
<p><small>Address: <b>${GAME_RECORD}</b>. It takes about 2 minutes after Start. It stops itself after the server is empty.</small></p>
<script>
const base=location.pathname.replace(/\\/?$/,'/');
async function go(a){const r=await fetch(base+'api/'+a,{method:'POST'});const j=await r.json();show(j)}
function show(j){s.textContent=j.error?j.error:j.state+(j.ip?' ('+j.ip+')':'')}
async function saves(){try{const r=await fetch(base+'api/saves');const j=await r.json();
const f=n=>n>1048576?(n/1048576).toFixed(1)+' MB':Math.ceil(n/1024)+' KB';
v.innerHTML=j.saves.length?j.saves.map(x=>'<p><b>'+x.game+'</b><br><a href="'+base+'api/download?key='+encodeURIComponent(x.key)+'">'+x.file+'</a><br><small>'+new Date(x.modified).toLocaleString()+', '+f(x.size)+'</small></p>').join(''):'No saves yet.'}catch(e){v.textContent='Could not load saves.'}}
saves();
go('status');setInterval(()=>go('status'),15000);
</script>`;

export const handler = async (event) => {
  const method = event.requestContext.http.method;
  const prefix = `/${SECRET}`;
  const path = event.rawPath;
  if (path !== prefix && !path.startsWith(prefix + '/')) return json(404, { error: 'not found' });
  const rest = path.slice(prefix.length) || '/';

  if (method === 'GET' && rest === '/') return { statusCode: 200, headers: { 'content-type': 'text/html' }, body: PAGE };
  if (method === 'GET' && rest === '/api/saves') return json(200, { saves: await latestSaves() });
  if (method === 'GET' && rest === '/api/download') {
    const key = event.queryStringParameters?.key ?? '';
    if (!key.startsWith('saves/server/') || key.includes('..') || !key.endsWith('.sav')) return json(400, { error: 'bad key' });
    const url = await getSignedUrl(s3, new GetObjectCommand({ Bucket: SAVES_BUCKET, Key: key }), { expiresIn: 300 });
    return { statusCode: 302, headers: { location: url }, body: '' };
  }
  if (method !== 'POST' || !rest.startsWith('/api/')) return json(404, { error: 'not found' });

  const action = rest.slice(5);
  const cur = await status();
  if (action === 'start' && ['stopped', 'stopping'].includes(cur.state)) {
    await ec2.send(new StartInstancesCommand({ InstanceIds: [INSTANCE_ID] }));
    return json(200, { ...cur, state: 'pending' });
  }
  if (action === 'stop' && ['running', 'pending'].includes(cur.state)) {
    await ec2.send(new StopInstancesCommand({ InstanceIds: [INSTANCE_ID] }));
    return json(200, { ...cur, state: 'stopping' });
  }
  return json(200, cur);
};
