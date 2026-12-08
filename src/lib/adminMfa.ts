import crypto from 'node:crypto';

const CHALLENGE_MS = 5 * 60_000;
const LOCKOUT_MS = 15 * 60_000;
const TICKET_MS = 24 * 60 * 60_000;
const HEX_HASH = /^[a-f0-9]{64}$/;
const CODE_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export class AdminMfaError extends Error {
  constructor(public status: number, public code: string, message: string) { super(message); }
}

function denied(): never {
  throw new AdminMfaError(401, 'MFA_INVALID', 'El código o la solicitud no son válidos. Revisa el autenticador o vuelve a iniciar sesión.');
}
function unavailable(): never {
  throw new AdminMfaError(503, 'MFA_UNAVAILABLE', 'La verificación del personal requiere atención de administración.');
}

export interface StaffFactor {
  revision: number;
  enrollment?: { hash: string; expires: number };
  factor?: { sealed: string; lastStep: number; backups: string[] };
  failures?: { since: number; count: number };
  reset?: { nonce: string; expires: number };
}
export interface FactorOwner { id: string; email: string; mfa?: StaffFactor }
interface Challenge {
  email: string; revision: number; expires: number; attempts: number;
  stage: 'enroll' | 'verify'; fromBackup: boolean; seed?: Buffer;
}
export interface PublicMfaChallenge {
  challenge: string; stage: 'enroll' | 'verify'; ticketRequired: boolean; expiresAt: string;
}

function verifier(scope: string, value: string) {
  return crypto.createHash('sha256').update(scope).update('\0').update(value).digest('hex');
}
function equal(a: string, b: string) {
  const left = Buffer.from(a), right = Buffer.from(b);
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

function encodeSecret(bytes: Buffer) {
  let buffer = 0, bits = 0, result = '';
  for (const octet of bytes) {
    buffer = (buffer << 8) | octet; bits += 8;
    while (bits >= 5) { bits -= 5; result += CODE_ALPHABET[(buffer >>> bits) & 31]; }
  }
  if (bits) result += CODE_ALPHABET[(buffer << (5-bits)) & 31];
  return result;
}

/** RFC 6238, HMAC-SHA1, six digits, 30s. Return the counter so its use can be committed exactly once. */
function matchingStep(seed: Buffer, code: string, now: number, last: number): number | undefined {
  if (!/^\d{6}$/.test(code)) return;
  const current = Math.floor(now / 30_000);
  for (const step of [current, current - 1, current + 1]) {
    if (step <= last) continue;
    const counter = Buffer.alloc(8);
    counter.writeBigUInt64BE(BigInt(step));
    const mac = crypto.createHmac('sha1', seed).update(counter).digest();
    const offset = mac[mac.length - 1] & 15;
    const value = (mac.readUInt32BE(offset) & 0x7fffffff) % 1_000_000;
    if (equal(String(value).padStart(6, '0'), code)) return step;
  }
}

function makeBackups(owner: FactorOwner) {
  const codes = Array.from({length: 8}, () => crypto.randomBytes(16).toString('hex').toUpperCase().match(/.{4}/g)!.join('-'));
  return {codes, hashes: codes.map(code => verifier(owner.id, code.replace(/-/g, '')))};
}
function checkState(state: StaffFactor | undefined) {
  if (!state) return;
  if (!Number.isSafeInteger(state.revision) || state.revision < 1) unavailable();
  const {factor, enrollment, failures, reset} = state;
  if (factor && (typeof factor.sealed !== 'string' || !Number.isSafeInteger(factor.lastStep) || factor.lastStep < 0 ||
      !Array.isArray(factor.backups) || factor.backups.length > 8 || !factor.backups.every(h => HEX_HASH.test(h)))) unavailable();
  if (enrollment && (factor || !HEX_HASH.test(enrollment.hash) || !Number.isSafeInteger(enrollment.expires))) unavailable();
  if (failures && (!Number.isSafeInteger(failures.since) || !Number.isSafeInteger(failures.count) || failures.count < 1)) unavailable();
  if (reset && (!Number.isSafeInteger(reset.expires) || !/^[A-Za-z0-9_-]{43}$/.test(reset.nonce))) unavailable();
}

// The pilot preflight shares the exact policy used by the live account service.
// A v3 store pins the obligation as well as the environment's encryption key.
export function readStaffMfaSettings(env: NodeJS.ProcessEnv, pinnedKeyId?: string) {
  const flag = env.BOLT_ADMIN_MFA_REQUIRED;
  if (![undefined, '', '0', '1'].includes(flag)) unavailable();
  const required = flag === '1' || pinnedKeyId !== undefined;
  const encoded = env.BOLT_ADMIN_MFA_KEY;
  const key = encoded ? Buffer.from(encoded,'base64') : undefined;
  if (key && (key.length !== 32 || key.toString('base64') !== encoded)) unavailable();
  if (required && !key) unavailable();
  const keyId = key ? crypto.createHash('sha256').update(key).digest('hex') : undefined;
  if (pinnedKeyId !== undefined && pinnedKeyId !== keyId) unavailable();
  return {required,key,keyId};
}

export class StaffMfa {
  private pending = new Map<string, Challenge>();
  private key?: Buffer;
  readonly keyId?: string;
  required: boolean;

  constructor(private env: NodeJS.ProcessEnv, private now: () => number,
    private read: (email: string) => FactorOwner | undefined,
    private write: (email: string, state: StaffFactor, loginCompleted?: boolean) => void) {
    const settings = readStaffMfaSettings(env);
    this.required = settings.required;
    this.key = settings.key;
    this.keyId = settings.keyId;
  }

  resume(id: unknown) {
    this.required = true;
    if (!this.keyId || this.keyId !== id) unavailable();
  }
  inspect(user: FactorOwner) {
    checkState(user.mfa);
    if (user.mfa?.factor) this.decrypt(user.id, user.mfa.factor.sealed).fill(0);
  }

  private encrypt(id: string, seed: Buffer) {
    if (!this.key) unavailable();
    const iv = crypto.randomBytes(12), cipher = crypto.createCipheriv('aes-256-gcm', this.key, iv);
    cipher.setAAD(Buffer.from('bolt-staff-totp-v1:' + id));
    const encrypted = Buffer.concat([cipher.update(seed), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString('base64');
  }
  private decrypt(id: string, sealed: string) {
    if (!this.key) return unavailable();
    try {
      const bytes = Buffer.from(sealed,'base64');
      if (bytes.length !== 48) return unavailable();
      const decipher = crypto.createDecipheriv('aes-256-gcm', this.key, bytes.subarray(0,12));
      decipher.setAAD(Buffer.from('bolt-staff-totp-v1:' + id));
      decipher.setAuthTag(bytes.subarray(12,28));
      return Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]);
    } catch { return unavailable(); }
  }
  private current(owner: FactorOwner): StaffFactor { return owner.mfa ?? { revision: 1 }; }
  private allowed(owner: FactorOwner) {
    const failures = owner.mfa?.failures;
    if (failures && failures.count >= 6 && failures.since + LOCKOUT_MS > this.now())
      throw new AdminMfaError(429, 'MFA_RATE_LIMIT', 'Demasiados intentos. Espera quince minutos antes de volver a intentar.');
  }
  private failed(owner: FactorOwner): never {
    const state = this.current(owner), old = state.failures;
    const failures = old && old.since + LOCKOUT_MS > this.now()
      ? { since: old.since, count: old.count + 1 } : { since: this.now(), count: 1 };
    this.write(owner.email, {...state, failures});
    console.info(JSON.stringify({event:'staff_mfa',at:new Date(this.now()).toISOString(),actor:owner.id,action:'factor-check',result:'denied'}));
    this.allowed({...owner, mfa:{...state, failures}});
    return denied();
  }
  private remove(key: string) {
    this.pending.get(key)?.seed?.fill(0);
    this.pending.delete(key);
  }
  private open(owner: FactorOwner, fromBackup = false): PublicMfaChallenge {
    if (!this.required || !this.key) unavailable();
    this.allowed(owner);
    for (const [key, challenge] of this.pending) {
      if (challenge.expires <= this.now() || challenge.email === owner.email) this.remove(key);
    }
    if (this.pending.size >= 8192) unavailable();
    const token = crypto.randomBytes(32).toString('base64url');
    const stage = fromBackup || !owner.mfa?.factor ? 'enroll' : 'verify';
    const expires = this.now() + CHALLENGE_MS;
    this.pending.set(verifier('challenge',token), {email:owner.email, revision:this.current(owner).revision, expires, attempts:0, stage, fromBackup});
    return {challenge:token, stage, ticketRequired:stage === 'enroll' && !fromBackup, expiresAt:new Date(expires).toISOString()};
  }
  start(owner: FactorOwner) { return this.open(owner); }
  private claim(token: string) {
    if (typeof token !== 'string' || token.length !== 43) return denied();
    const key = verifier('challenge',token), challenge = this.pending.get(key);
    if (!challenge || challenge.expires <= this.now() || challenge.attempts >= 5) { this.remove(key); return denied(); }
    const owner = this.read(challenge.email);
    if (!owner || this.current(owner).revision !== challenge.revision) { this.remove(key); return denied(); }
    this.allowed(owner);
    challenge.attempts++;
    return {challenge, owner, key};
  }
  issue(owner: FactorOwner): string {
    if (!this.required || !this.key || owner.mfa?.factor) return denied();
    const ticket = crypto.randomBytes(32).toString('base64url'), state = this.current(owner);
    this.write(owner.email, {revision:state.revision+1, enrollment:{hash:verifier(owner.id,ticket),expires:this.now()+TICKET_MS}});
    return ticket;
  }
  begin(token: string, ticket: string) {
    const {challenge, owner} = this.claim(token);
    if (challenge.stage !== 'enroll') return denied();
    const granted = owner.mfa?.enrollment;
    if (!challenge.fromBackup && (!granted || granted.expires <= this.now() || typeof ticket !== 'string' ||
      ticket.length !== 43 || !equal(granted.hash, verifier(owner.id,ticket)))) return this.failed(owner);
    challenge.seed ??= crypto.randomBytes(20);
    const secret = encodeSecret(challenge.seed);
    const issuer = 'BOLT Admin';
    const params = new URLSearchParams({issuer,secret,algorithm:'SHA1',digits:'6',period:'30'});
    return {secret, otpauthUri:'otpauth://totp/' + encodeURIComponent(issuer + ':' + owner.email) + '?' + params};
  }
  complete(token: string, input: string, recordLogin: (owner: FactorOwner) => boolean = () => true): {email:string; backupCodes?:string[]; mfa?:PublicMfaChallenge} {
    const {challenge, owner, key} = this.claim(token);
    if (typeof input !== 'string' || input.length > 100) return this.failed(owner);
    const code = input.trim(), state = this.current(owner);
    if (challenge.stage === 'enroll') {
      if (!challenge.seed || (!challenge.fromBackup && (!state.enrollment || state.enrollment.expires <= this.now()))) return denied();
      const step = matchingStep(challenge.seed, code, this.now(), -1);
      if (step === undefined) return this.failed(owner);
      const {codes,hashes} = makeBackups(owner);
      const sealed = this.encrypt(owner.id, challenge.seed);
      this.write(owner.email,{revision:state.revision+1, factor:{sealed,lastStep:step,backups:hashes}},recordLogin(owner));
      this.remove(key);
      return {email:owner.email,backupCodes:codes};
    }
    if (!state.factor) return denied();
    const normalized = code.toUpperCase().replace(/-/g,'');
    if (/^[A-F0-9]{32}$/.test(normalized)) {
      const hash = verifier(owner.id,normalized);
      if (!state.factor.backups.includes(hash)) return this.failed(owner);
      // Consume first and invalidate old sessions. If interrupted before reenrollment the
      // old authenticator and the other recovery codes remain available.
      const mfa = {...state, revision:state.revision+1, failures:undefined, reset:undefined,
        factor:{...state.factor,backups:state.factor.backups.filter(v=>v!==hash)}};
      this.write(owner.email, mfa);
      this.remove(key);
      return {email:owner.email,mfa:this.open({...owner,mfa},true)};
    }
    this.verifyCode(owner, code, recordLogin(owner));
    this.remove(key);
    return {email:owner.email};
  }
  verifyCode(owner: FactorOwner, code: string, loginCompleted = false) {
    this.allowed(owner);
    const state = this.current(owner), factor = state.factor;
    if (!factor) return denied();
    const seed = this.decrypt(owner.id,factor.sealed);
    let step: number | undefined;
    try { step = matchingStep(seed,typeof code === 'string' ? code.trim() : '',this.now(),factor.lastStep); }
    finally { seed.fill(0); }
    if (step === undefined) return this.failed(owner);
    this.write(owner.email,{...state,failures:undefined,factor:{...factor,lastStep:step}},loginCompleted);
  }
  renewBackups(owner: FactorOwner) {
    const state = this.current(owner);
    if (!state.factor) return denied();
    const {codes,hashes} = makeBackups(owner);
    this.write(owner.email,{...state,revision:state.revision+1,reset:undefined,factor:{...state.factor,backups:hashes}});
    return codes;
  }

  private resetMessage(owner: FactorOwner) {
    if (!owner.mfa?.reset) return denied();
    return JSON.stringify({operation:'BOLT-R4-reset-v1',installation:this.env.BOLT_ADMIN_INSTALLATION_ID || this.keyId,
      userId:owner.id,email:owner.email,revision:owner.mfa.revision,...owner.mfa.reset}) + '\n';
  }
  requestReset(owner: FactorOwner) {
    if (!this.required || !owner.mfa?.factor) return denied();
    const state = {...owner.mfa,reset:{nonce:crypto.randomBytes(32).toString('base64url'),expires:this.now()+TICKET_MS}};
    this.write(owner.email,state);
    return this.resetMessage({...owner,mfa:state});
  }
  approveReset(owner: FactorOwner, signatures: Record<string,string>) {
    if (!owner.mfa?.factor || !owner.mfa.reset || owner.mfa.reset.expires <= this.now()) return denied();
    const message = Buffer.from(this.resetMessage(owner));
    const keys: Record<string,string> = JSON.parse(this.env.BOLT_ADMIN_MFA_CUSTODIANS || '{}');
    const valid = new Set<string>();
    for (const [id,sig] of Object.entries(signatures)) {
      if (!Object.hasOwn(keys,id) || typeof sig !== 'string' || sig.length > 128) continue;
      const pub = crypto.createPublicKey(keys[id]);
      if (pub.asymmetricKeyType === 'ed25519' && crypto.verify(null,message,pub,Buffer.from(sig,'base64')))
        valid.add(crypto.createHash('sha256').update(pub.export({format:'der',type:'spki'})).digest('hex'));
    }
    if (valid.size < 2) return denied();
    const ticket = crypto.randomBytes(32).toString('base64url');
    this.write(owner.email,{revision:owner.mfa.revision+1,enrollment:{hash:verifier(owner.id,ticket),expires:this.now()+TICKET_MS}});
    return {ticket, approverFingerprints:[...valid]};
  }
}
