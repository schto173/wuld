// Minimal GitHub deploy webhook: verifies the HMAC signature, and on a push to the
// deploy branch runs `git reset --hard` + `docker compose up -d --build <service>`.
// No dependencies — Node built-ins only. Runs in a docker:cli container with the
// docker socket mounted, and the repo bind-mounted at its real host path (so build
// contexts the host daemon sees resolve correctly).
const http = require('http');
const crypto = require('crypto');
const { execFile } = require('child_process');

const SECRET  = process.env.WEBHOOK_SECRET || '';
const BRANCH  = process.env.DEPLOY_BRANCH  || 'main';
const REPO    = process.env.REPO_DIR       || '/repo';
const SERVICE = process.env.DEPLOY_SERVICE || 'web';
const HOOK    = process.env.HOOK_PATH      || '/__deploy';
const PORT    = +(process.env.PORT || 9000);

if (!SECRET) { console.error('WEBHOOK_SECRET not set — refusing to start'); process.exit(1); }

const sh = (cmd, args) => new Promise((res, rej) =>
  execFile(cmd, args, { cwd: REPO, timeout: 15 * 60 * 1000, maxBuffer: 8 << 20 },
    (e, so, se) => e ? rej(Object.assign(e, { out: (so || '') + (se || '') })) : res(so)));

let busy = false, again = false;
async function deploy() {
  if (busy) { again = true; return; }
  busy = true;
  try {
    console.log(new Date().toISOString(), 'deploy: pulling', BRANCH);
    await sh('git', ['fetch', '--depth', '1', 'origin', BRANCH]);
    await sh('git', ['reset', '--hard', 'origin/' + BRANCH]);
    console.log('deploy: building', SERVICE);
    await sh('docker', ['compose', 'up', '-d', '--build', SERVICE]);
    sh('docker', ['image', 'prune', '-f']).catch(() => {});
    console.log('deploy: done');
  } catch (e) { console.error('deploy FAILED:', e.message, '\n', (e.out || '').slice(-2000)); }
  busy = false;
  if (again) { again = false; deploy(); }
}

http.createServer((req, res) => {
  if (req.method !== 'POST' || new URL(req.url, 'http://x').pathname !== HOOK) { res.writeHead(404); return res.end(); }
  const chunks = [];
  req.on('data', c => { chunks.push(c); if (chunks.reduce((n, b) => n + b.length, 0) > 2e6) req.destroy(); });
  req.on('end', () => {
    const body = Buffer.concat(chunks);
    const sig = String(req.headers['x-hub-signature-256'] || '');
    const mac = 'sha256=' + crypto.createHmac('sha256', SECRET).update(body).digest('hex');
    if (sig.length !== mac.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(mac))) { res.writeHead(401); return res.end('bad signature'); }
    const event = req.headers['x-github-event'];
    if (event === 'ping') { res.writeHead(200); return res.end('pong'); }
    if (event !== 'push') { res.writeHead(204); return res.end(); }
    let p; try { p = JSON.parse(body.toString()); } catch { res.writeHead(400); return res.end(); }
    if (p.ref !== 'refs/heads/' + BRANCH) { res.writeHead(204); return res.end('ignored ' + p.ref); }
    res.writeHead(202); res.end('deploying');
    deploy();
  });
}).listen(PORT, () => console.log('deploy webhook on :' + PORT + HOOK + ' (branch ' + BRANCH + ', service ' + SERVICE + ')'));
