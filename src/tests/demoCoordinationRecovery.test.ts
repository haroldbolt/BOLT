import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {test, type TestContext} from 'node:test';
import {fileURLToPath} from 'node:url';

const root = fileURLToPath(new URL('../../',import.meta.url));
const worker = path.join(root,'scripts/demo-coordination-recovery.ts');

function run(t: TestContext, ...args: string[]) {
  const scratch = mkdtempSync(path.join(tmpdir(),'bolt-recovery-cli-test-'));
  t.after(() => rmSync(scratch,{recursive:true,force:true}));
  const canary = path.join(scratch,'existing-accounts.json');
  writeFileSync(canary,'existing account store must not be accessed');
  const result = spawnSync(process.execPath,['--import','tsx',worker,...args],{
    cwd:root, encoding:'utf8', timeout:20_000,
    env:{TMPDIR:scratch,TSX_DISABLE_CACHE:'1', BOLT_ADMIN_MFA_KEY:'invalid-live-key',
      BOLT_ADMIN_AUTH_FILE:canary, BOLT_ADMIN_MFA_CUSTODIANS:'invalid-live-custodians', BOLT_ADMIN_VOLUME_DIR:scratch},
  });
  assert.ifError(result.error);
  assert.equal(readFileSync(canary,'utf8'),'existing account store must not be accessed');
  assert.ok(!readdirSync(scratch).some(name => name.startsWith('bolt-coordination-recovery-')));
  return result;
}

for (const [mode, specific] of Object.entries({
  backup:['backup-single-use'],custody:['single-custodian-denied','two-custodians-accepted'],
})) {
  test('demo recovery uses fresh isolated accounts and returns only verified public checks for '+mode,t => {
    const result = run(t,mode);
    assert.equal(result.status,0,result.stderr);
    const ids = ['password-alone-blocked',...specific,'old-session-revoked','new-authenticator-required',
      'original-access-revoked','coordination-after-restart'];
    assert.deepEqual(JSON.parse(result.stdout),{mode,checks:ids.map(id => ({id,ok:true}))});
    assert.equal(result.stderr,'');
  });
}

test('the worker refuses unknown options and paths with no secret or stack in its output', t => {
  for (const args of [[],['other'],['custody','some-private-information']]) {
    const result = run(t,...args);
    assert.equal(result.status,1);
    assert.equal(result.stdout,'');
    assert.equal(result.stderr,'No fue posible verificar el ensayo de recuperación.\n');
  }
});
