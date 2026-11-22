// On/off control for the Satisfactory instance. Served through a Lambda Function URL.
// GET /            -> small HTML page
// POST /api/{status|start|stop} with header x-token
import { EC2Client, DescribeInstancesCommand, StartInstancesCommand, StopInstancesCommand } from '@aws-sdk/client-ec2';

const ec2 = new EC2Client({});
const { INSTANCE_ID, TOKEN, GAME_RECORD } = process.env;

const json = (code, body) => ({ statusCode: code, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

async function status() {
  const r = await ec2.send(new DescribeInstancesCommand({ InstanceIds: [INSTANCE_ID] }));
  const i = r.Reservations?.[0]?.Instances?.[0];
  return { state: i?.State?.Name ?? 'unknown', ip: i?.PublicIpAddress ?? null, address: GAME_RECORD };
}

const PAGE = `<!doctype html><meta name=viewport content="width=device-width,initial-scale=1"><title>Factory</title>
<style>body{font:16px system-ui;max-width:28rem;margin:3rem auto;padding:0 16px}button{font:inherit;padding:.6rem 1rem;margin:.25rem .25rem .25rem 0}</style>
<h1>Satisfactory server</h1><p id=s>Loading...</p>
<button onclick="go('start')">Start</button><button onclick="go('stop')">Stop</button>
<p><small>Address: <b>${GAME_RECORD}</b>. It takes about 2 minutes after Start. It stops itself after the server is empty.</small></p>
<script>
const t=()=>localStorage.t||(localStorage.t=prompt('Token'));
async function go(a){const r=await fetch('/api/'+a,{method:'POST',headers:{'x-token':t()}});
 if(r.status==401){localStorage.removeItem('t')}const j=await r.json();show(j)}
function show(j){s.textContent=j.error?j.error:j.state+(j.ip?' ('+j.ip+')':'')}
go('status');setInterval(()=>go('status'),15000);
</script>`;

export const handler = async (event) => {
  const method = event.requestContext.http.method;
  const path = event.rawPath;
  if (method === 'GET' && path === '/') return { statusCode: 200, headers: { 'content-type': 'text/html' }, body: PAGE };
  if (method !== 'POST' || !path.startsWith('/api/')) return json(404, { error: 'not found' });
  if (event.headers['x-token'] !== TOKEN) return json(401, { error: 'bad token' });

  const action = path.slice(5);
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
