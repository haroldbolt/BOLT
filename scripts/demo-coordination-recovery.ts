// Private meeting demo worker. The gateway runs this CLI in a separate process.
// The only command argument is a scenario name; all identities and factors are disposable.
import assert from 'node:assert/strict';
import {generateKeyPairSync, randomBytes, randomUUID, sign} from 'node:crypto';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {base32} from '@better-auth/utils/base32';
import {createOTP} from '@better-auth/utils/otp';
import {AdminAuthService} from '../src/lib/adminAuthService';
import {AdminMfaError} from '../src/lib/adminMfa';

type Scenario = 'backup' | 'custody';

function invalidFactor(action: () => unknown) {
  assert.throws(action, (error: unknown) => error instanceof AdminMfaError && error.code === 'MFA_INVALID');
}

// Each signer owns its own throwaway private key. Human approval is outside this exercise.
function simulatedCustodian() {
  const {privateKey, publicKey} = generateKeyPairSync('ed25519');
  return {
    publicKey: publicKey.export({format:'pem',type:'spki'}).toString(),
    signRequest: (request: string) => sign(null, Buffer.from(request), privateKey).toString('base64'),
  };
}

async function runScenario(mode: Scenario, directory: string) {
  const checks: {id:string; ok:true}[] = [];
  const checked = (id: string) => checks.push({id,ok:true});
  const account = {email:'coordinacion@example.invalid', name:'Coordinación de ensayo', password:randomBytes(24).toString('base64url')};
  const settings = {
    BOLT_ADMIN_INSTALLATION_ID: randomUUID(), BOLT_ADMIN_MFA_REQUIRED:'1',
    BOLT_ADMIN_MFA_KEY:randomBytes(32).toString('base64'), BOLT_FIRST_PARTY_SESSIONS:'1',
    BOLT_ADMIN_MFA_CUSTODIANS:'{}',
  };
  // A local clock lets the worker wait a TOTP period without delaying the exercise.
  let now = Date.now();
  const otp = (seed: string, offset = 0) => createOTP(base32.decode(seed)).hotp(Math.floor(now / 30_000) + offset);
  const file = path.join(directory,'accounts.json');
  const restart = () => new AdminAuthService(file,{mode:'isolated', env:settings, now:() => now});
  let auth = restart();
  const login = () => {
    const result = auth.login(account.email, account.password);
    assert.ok(result.success && result.mfa && !result.token && !result.user);
    return result.mfa;
  };
  assert.ok(auth.setupMasterAdmin(account).success);
  const initialTicket = auth.issueMfaEnrollment(account.email);
  const initialChallenge = login();
  const original = auth.beginMfaEnrollment(initialChallenge.challenge, initialTicket);
  const initial = auth.completeMfa(initialChallenge.challenge, await otp(original.secret));
  assert.ok(initial.token && initial.backupCodes?.length === 8);
  const owner = auth.verifySession(initial.token);
  assert.ok(owner && owner.role === 'ADMINISTRADOR');

  const passwordOnly = login();
  assert.equal(passwordOnly.stage,'verify');
  assert.equal(auth.verifyStaffSession(passwordOnly.challenge),null);
  checked('password-alone-blocked');

  let enrollmentChallenge: string;
  let enrollmentTicket = '';
  if (mode === 'backup') {
    const interrupted = auth.completeMfa(passwordOnly.challenge,initial.backupCodes[0]);
    assert.ok(interrupted.mfa && !interrupted.token);
    // Starting again represents an interrupted recovery before a replacement phone is enrolled.
    const retry = login();
    invalidFactor(() => auth.completeMfa(retry.challenge,initial.backupCodes![0]));
    const resumed = auth.completeMfa(retry.challenge,initial.backupCodes[1]);
    assert.ok(resumed.mfa && resumed.mfa.stage === 'enroll' && !resumed.mfa.ticketRequired && !resumed.token);
    enrollmentChallenge = resumed.mfa.challenge;
    checked('backup-single-use');
  } else {
    const first = simulatedCustodian(), second = simulatedCustodian();
    settings.BOLT_ADMIN_MFA_CUSTODIANS = JSON.stringify({first:first.publicKey, alias:first.publicKey, second:second.publicKey});
    const request = auth.requestMfaReset(account.email);
    const a = first.signRequest(request), b = second.signRequest(request);
    invalidFactor(() => auth.approveMfaReset(account.email,{first:a}));
    invalidFactor(() => auth.approveMfaReset(account.email,{first:a,alias:a}));
    assert.equal(auth.verifySession(initial.token)?.userId,owner.userId);
    checked('single-custodian-denied');
    const signatures = {first:a,second:b};
    enrollmentTicket = auth.approveMfaReset(account.email,signatures);
    invalidFactor(() => auth.approveMfaReset(account.email,signatures));
    const approved = login();
    assert.ok(approved.stage === 'enroll' && approved.ticketRequired);
    invalidFactor(() => auth.beginMfaEnrollment(approved.challenge,''));
    enrollmentChallenge = approved.challenge;
    checked('two-custodians-accepted');
  }

  assert.equal(auth.verifySession(initial.token),null);
  checked('old-session-revoked');
  const replacement = auth.beginMfaEnrollment(enrollmentChallenge,enrollmentTicket);
  assert.notEqual(replacement.secret,original.secret);
  assert.equal(auth.verifySession(enrollmentChallenge),null);
  invalidFactor(() => auth.completeMfa(enrollmentChallenge,''));
  const recovered = auth.completeMfa(enrollmentChallenge,await otp(replacement.secret));
  assert.ok(recovered.token && recovered.backupCodes?.length === 8);
  assert.equal(auth.verifySession(recovered.token)?.userId,owner.userId);
  checked('new-authenticator-required');

  // Six-digit OTPs can coincide by chance across two genuine devices. Choose a
  // synthetic clock step where the old code differs throughout the new factor's window.
  let oldCode: string, replacementWindow: string[];
  do {
    now += 30_000;
    oldCode = await otp(original.secret);
    replacementWindow = await Promise.all([-1,0,1].map(offset => otp(replacement.secret,offset)));
  } while (replacementWindow.includes(oldCode));
  const again = login();
  invalidFactor(() => auth.completeMfa(again.challenge,oldCode));
  invalidFactor(() => auth.completeMfa(again.challenge,initial.backupCodes![2]));
  checked('original-access-revoked');

  auth = restart();
  assert.equal(auth.setupState(),'closed');
  assert.equal(auth.verifySession(recovered.token),null);
  const finalLogin = login();
  assert.equal(finalLogin.stage,'verify');
  const restored = auth.completeMfa(finalLogin.challenge,await otp(replacement.secret));
  const session = auth.verifySession(restored.token);
  assert.ok(session && session.role === 'ADMINISTRADOR' && session.userId === owner.userId && session.email === account.email);
  checked('coordination-after-restart');
  return {mode,checks};
}

async function main() {
  const [mode,...extra] = process.argv.slice(2);
  if ((mode !== 'backup' && mode !== 'custody') || extra.length) throw Error();
  // Staff MFA normally writes its audit events with console.info. This ephemeral
  // worker has one machine-readable output; installation audit settings stay untouched.
  console.info = () => {};
  const directory = mkdtempSync(path.join(tmpdir(),'bolt-coordination-recovery-'));
  let report: Awaited<ReturnType<typeof runScenario>>;
  try { report = await runScenario(mode,directory); }
  finally { rmSync(directory,{recursive:true,force:true}); }
  process.stdout.write(JSON.stringify(report)+'\n');
}

main().catch(() => {
  process.stderr.write('No fue posible verificar el ensayo de recuperación.\n');
  process.exitCode = 1;
});
