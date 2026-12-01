import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { atomicJson } from './fulfillmentStorage';
import { firstPartySessionsEnabled, staffIdleMs, staffLifetimeMs } from './firstPartySession';
import { AdminBootstrap, type AdminBinding } from './adminBootstrap';
import type { DemoCoordinationEmail } from './demoCoordinationEmail';
import { AdminMfaError, StaffMfa, type StaffFactor, type PublicMfaChallenge } from './adminMfa';

export interface AdminUser {
  id: string;
  email: string;
  name: string;
  passwordHash: string;
  salt: string;
  role: 'ADMINISTRADOR' | 'OPERADOR_SEDE';
  storeId?: string;
  rotationRecommended?: boolean;
  createdAt: string;
  lastLoginAt?: string;
  mfa?: StaffFactor;
  credentialRevision?: number;
  demoEmailBinding?: string;
}

export interface AdminSession {
  userId: string;
  email: string;
  name: string;
  role: 'ADMINISTRADOR' | 'OPERADOR_SEDE';
  storeId?: string;
  rotationRecommended?: boolean;
  createdAt: string;
  expiresAt: string;
  mfaMethod?: 'email';
  verificationLevel?: 'password' | 'mfa';
  lastActiveAt?: number;
  mfaVerifiedAt?: number;
  credentialRevision?: number;
}

const DEMO_COORDINATOR = 'coordinacion@bolt-demo.invalid';
type EmailConfig = { service: DemoCoordinationEmail | (() => DemoCoordinationEmail); recipient: string };
type AuthMode = { mode: 'managed'; env: NodeJS.ProcessEnv; offlineBootstrap?: true } | { mode: 'isolated'; env?: NodeJS.ProcessEnv; now?: () => number; demoEmail?: EmailConfig };
type SetupState = 'open' | 'closed' | 'recovery-required';
const RECOVERY = 'Almacenamiento de administración pendiente de recuperación. Recupera la copia autorizada antes de iniciar.';

const AUTH_FILE_PATH = path.join(process.cwd(), 'src', 'data', 'persisted-admin-auth.json');
const SESSION_DURATION_HOURS = 24;

type PublicAdmin = Omit<AdminUser, 'passwordHash' | 'salt' | 'mfa' | 'credentialRevision' | 'demoEmailBinding'>;

export interface AdminLoginResult {
  success: boolean; user?: PublicAdmin; token?: string; error?: string; status?: number;
  mfa?: PublicMfaChallenge | Awaited<ReturnType<DemoCoordinationEmail['start']>>; backupCodes?: string[];
}

function auditMfa(action: string, actor: string, result: 'ok' | 'denied', extra?: object) {
  console.info(JSON.stringify({ event:'staff_mfa', at:new Date().toISOString(), action, actor, result, ...extra }));
}

function credentialRevision(user: AdminUser) {
  return user.mfa?.revision ?? user.credentialRevision ?? 1;
}

function publicAdmin(user: AdminUser): PublicAdmin {
  const { id, email, name, role, storeId, createdAt, lastLoginAt } = user;
  return { id, email, name, role, storeId, createdAt, lastLoginAt, ...(user.rotationRecommended === true && { rotationRecommended: true }) };
}

export function parseAdminAccounts(data: any): Map<string, AdminUser> {
  if (!['1.0.0','2.0.0','3.0.0','3.1.0'].includes(data?.version) || !Array.isArray(data.admins) || !data.admins.length) throw Error('Invalid account list');
  const mfaStore = data.version === '3.0.0' || data.version === '3.1.0';
  if (mfaStore && (data.mfaRequired !== true || !/^[a-f0-9]{64}$/.test(data.mfaKeyId))) throw Error('Invalid MFA storage');
  const accounts = new Map<string, AdminUser>();
  const ids = new Set<string>();
  for (const account of data.admins) {
    if (!account || typeof account.id !== 'string' || !account.id.trim() || ids.has(account.id) ||
        typeof account.email !== 'string' || !account.email.includes('@') || accounts.has(account.email.toLowerCase()) ||
        typeof account.name !== 'string' || !account.name.trim() || !Number.isFinite(Date.parse(account.createdAt)) ||
        typeof account.passwordHash !== 'string' || !/^[a-f0-9]{128}$/i.test(account.passwordHash) ||
        typeof account.salt !== 'string' || !/^[a-f0-9]{32}$/i.test(account.salt) ||
        !(account.role === 'ADMINISTRADOR' || (account.role === 'OPERADOR_SEDE' && typeof account.storeId === 'string' && account.storeId.trim()))) {
      throw Error('Invalid account record');
    }
    if (account.credentialRevision !== undefined && (!Number.isSafeInteger(account.credentialRevision) || account.credentialRevision < 1)) throw Error('Invalid credential revision');
    if (Object.hasOwn(account, 'demoEmailBinding') && (data.version !== '3.1.0' || data.bootstrap ||
        account.email !== DEMO_COORDINATOR || account.role !== 'ADMINISTRADOR' || account.storeId ||
        typeof account.demoEmailBinding !== 'string' || !/^[a-f0-9]{64}$/.test(account.demoEmailBinding) ||
        !account.mfa || Object.keys(account.mfa).some(key => key !== 'revision'))) throw Error('Invalid demo email factor');
    if (Object.hasOwn(account, 'mfa') && !mfaStore) throw Error('Incompatible MFA storage');
    ids.add(account.id);
    accounts.set(account.email.toLowerCase(), account);
  }
  if (!data.admins.some((account: AdminUser) => account.role === 'ADMINISTRADOR')) throw Error('Missing coordinator');
  if (data.version === '3.1.0' && !accounts.get(DEMO_COORDINATOR)?.demoEmailBinding) throw Error('Missing demo email factor');
  return accounts;
}

export class AdminAuthService {
  private admins: Map<string, AdminUser> = new Map();
  private activeSessions: Map<string, AdminSession> = new Map();
  private storageAvailable = true;
  private factor!: StaffMfa;
  private readonly now: () => number;
  private readonly firstParty: boolean;
  private mailService?: DemoCoordinationEmail;
  private readonly mailboxIdentity?: string;

  private control?: AdminBootstrap;
  private binding?: AdminBinding;
  private diskIdentity?: fs.Stats;

  constructor(private authFile = AUTH_FILE_PATH, private access: AuthMode = { mode: 'managed', env: process.env }) {
    this.firstParty = firstPartySessionsEnabled(access.env ?? process.env);
    this.now = access.mode === 'isolated' && access.now ? access.now : Date.now;
    if (access.mode === 'isolated' && access.demoEmail) {
      this.mailboxIdentity = crypto.createHash('sha256').update('bolt-demo-coordinacion\0')
        .update(access.demoEmail.recipient.trim().toLowerCase()).digest('hex');
    }
    try {
      this.factor = new StaffMfa(access.env ?? process.env, this.now,
        email => this.admins.get(email.toLowerCase()), (email, mfa, loginCompleted) => {
          const owner = this.admins.get(email.toLowerCase());
          if (!owner) throw Error(RECOVERY);
          this.saveToDisk(new Map(this.admins).set(owner.email.toLowerCase(), {...owner,mfa,
            ...(loginCompleted && {lastLoginAt:new Date(this.now()).toISOString()})}));
        });
      if (access.mode === 'managed') this.control = AdminBootstrap.fromEnvironment(access.env, authFile);
      this.loadFromDisk();
    } catch {
      this.lockForRecovery();
      if (access.mode === 'isolated') throw Error(RECOVERY);
    }
  }

  private lockForRecovery() {
    this.storageAvailable = false;
    this.activeSessions.clear();
  }

  private loadFromDisk() {
    const stat = fs.lstatSync(this.authFile, { throwIfNoEntry: false });
    if (!stat) {
      if (this.control && this.control.inspect() !== 'open') throw Error(RECOVERY);
      return;
    }
    if (!stat.isFile()) throw Error(RECOVERY);
    const raw = fs.readFileSync(this.authFile, 'utf8');
    const data = JSON.parse(raw);
    const accounts = parseAdminAccounts(data);
    const mfaStore = data.version === '3.0.0' || data.version === '3.1.0';
    if (mfaStore) {
      this.factor.resume(data.mfaKeyId);
      for (const owner of accounts.values()) this.factor.inspect(owner);
    }
    this.diskIdentity = stat;
    if (this.control) {
      if (data.version === '1.0.0') {
        if (this.control.inspect(undefined, raw) !== 'adopt') throw Error(RECOVERY);
        this.binding = this.control.adopt(raw);
      } else {
        if (!data.bootstrap) throw Error(RECOVERY);
        this.binding = data.bootstrap as AdminBinding;
      }
      const binding = this.binding!;
      const owner = [...accounts.values()].find(user =>
        user.role === 'ADMINISTRADOR' && this.control!.matchesAccount(binding, user.email));
      if (!owner) throw Error(RECOVERY);
      if (data.version === '1.0.0') this.saveToDisk(accounts);
      this.control.complete(binding, owner.email);
    } else if (data.version !== '1.0.0' && (!mfaStore || data.bootstrap)) {
      throw Error(RECOVERY);
    }
    this.admins = accounts;
    if (this.factor.required && !mfaStore) this.saveToDisk(accounts);
  }

  private matchesDisk() {
    const current = fs.lstatSync(this.authFile, { throwIfNoEntry: false });
    const saved = this.diskIdentity;
    return saved ? !!current && current.isFile() && current.dev === saved.dev &&
      current.ino === saved.ino && current.ctimeMs === saved.ctimeMs && current.size === saved.size : !current;
  }

  public setupState(): SetupState {
    if (!this.storageAvailable) return 'recovery-required';
    try {
      if (!this.matchesDisk()) throw Error(RECOVERY);
      if (this.control) {
        const state = this.control.inspect(this.binding);
        if (state !== 'open' && state !== 'closed') throw Error(RECOVERY);
        if (state === 'open' && this.access.mode === 'managed' && !this.access.offlineBootstrap && (this.access.env.BOLT_ADMIN_SETUP_TOKEN?.trim().length ?? 0) < 32) return 'recovery-required';
        return state;
      }
      return this.admins.size ? 'closed' : 'open';
    } catch {
      this.lockForRecovery();
      return 'recovery-required';
    }
  }

  private requireStorage(): void {
    if (!this.storageAvailable) throw Error(RECOVERY);
  }

  private saveToDisk(accounts: Map<string, AdminUser>): void {
    this.requireStorage();
    const data = this.binding
      ? { version: '2.0.0', bootstrap: this.binding, admins: [...accounts.values()] }
      : { version: '1.0.0', admins: [...accounts.values()] };
    try {
      if (!this.matchesDisk()) throw Error(RECOVERY);
      atomicJson(this.authFile, this.factor.required
        ? {...data, version:accounts.get(DEMO_COORDINATOR)?.demoEmailBinding ? '3.1.0' : '3.0.0', mfaRequired:true, mfaKeyId:this.factor.keyId} : data);
      this.diskIdentity = fs.lstatSync(this.authFile);
    } catch {
      // A failure after rename can leave a committed file. Reload on restart before granting access.
      this.storageAvailable = false;
      this.activeSessions.clear();
      throw Error('No se pudo confirmar la escritura de cuentas. Revisa el almacenamiento y reinicia.');
    }
    this.admins = accounts;
  }

  public createStoreOperator(email: string, name: string, password: string, storeId: string) {
    const key = email.trim().toLowerCase();
    if (this.admins.has(key)) return undefined;
    const salt = crypto.randomBytes(16).toString('hex');
    const user: AdminUser = {
      id: 'ops-' + crypto.randomUUID(), email: key, name: name.trim(), role: 'OPERADOR_SEDE',
      storeId, salt, passwordHash: this.hashPassword(password.trim(), salt), createdAt: new Date().toISOString(),
    };
    const accounts = new Map(this.admins).set(key, user);
    this.saveToDisk(accounts);
    return { id: user.id, name: user.name, storeId };
  }

  public revokeStoreOperator(id: string): boolean {
    const operator = Array.from(this.admins.values()).find(user => user.id === id && user.role === 'OPERADOR_SEDE');
    if (!operator) return false;
    const accounts = new Map(this.admins);
    accounts.delete(operator.email.toLowerCase());
    this.saveToDisk(accounts);
    for (const [token, session] of this.activeSessions) {
      if (session.userId === id) this.activeSessions.delete(token);
    }
    return true;
  }

  private hashPassword(password: string, salt: string): string {
    return crypto.pbkdf2Sync(password, salt, 100000, 64, 'sha512').toString('hex');
  }

  public isSetupRequired(): boolean {
    this.requireStorage();
    const state = this.setupState();
    if (state === 'recovery-required') throw Error(RECOVERY);
    return state === 'open';
  }

  public getAdminCount(): number {
    this.requireStorage();
    return this.admins.size;
  }

  public setupMasterAdmin(params: { email: string; password: string; name: string }): AdminLoginResult {
    // Solo se permite configurar si no existe ningún administrador
    const state = this.setupState();
    if (state === 'recovery-required') return { success: false, status: 503, error: RECOVERY };
    if (state === 'closed') {
      return { success: false, status: 409, error: 'Ya existe un administrador registrado en el sistema. Inicia sesión con tus credenciales.' };
    }

    const email = params.email.trim().toLowerCase();
    const password = params.password.trim();
    const name = params.name.trim();

    if (!email || !email.includes('@')) {
      return { success: false, error: 'Proporciona un correo electrónico válido.' };
    }
    if (!password || password.length < 8) {
      return { success: false, error: 'La contraseña administrativa debe tener al menos 8 caracteres.' };
    }
    if (!name) {
      return { success: false, error: 'Proporciona el nombre del administrador.' };
    }

    const salt = crypto.randomBytes(16).toString('hex');
    const passwordHash = this.hashPassword(password, salt);

    const newAdmin: AdminUser = {
      id: `adm-master-${Date.now().toString(36)}`,
      email,
      name,
      passwordHash,
      salt,
      role: 'ADMINISTRADOR',
      createdAt: new Date().toISOString(),
      lastLoginAt: new Date().toISOString(),
    };

    if (this.control) {
      try { this.binding = this.control.reserve(email); }
      catch {
        return this.setupState() === 'open'
          ? { success: false, status: 403, error: 'Alta no autorizada para esta cuenta.' }
          : { success: false, status: 503, error: RECOVERY };
      }
    }
    try {
      this.saveToDisk(new Map(this.admins).set(email, newAdmin));
      if (this.control) this.control.complete(this.binding!, email);
    } catch {
      this.lockForRecovery();
      return { success: false, status: 503, error: RECOVERY };
    }

    if (this.access.mode === 'managed' && this.access.offlineBootstrap)
      return { success:true, user:publicAdmin(newAdmin) };
    if (this.factor.required) return {success:true, mfa:this.factor.start(newAdmin)};
    return {success:true, user:publicAdmin(newAdmin), token:this.createSession(newAdmin)};
  }

  private passwordOwner(email: string, password: string): AdminUser | undefined {
    this.requireStorage();

    const normalizedEmail = email.trim().toLowerCase();
    const admin = this.admins.get(normalizedEmail);

    if (!admin) return undefined;

    const computedHash = this.hashPassword(password.trim(), admin.salt);
    const hashBuffer = Buffer.from(computedHash, 'hex');
    const storedBuffer = Buffer.from(admin.passwordHash, 'hex');

    return hashBuffer.length === storedBuffer.length && crypto.timingSafeEqual(hashBuffer, storedBuffer) ? admin : undefined;
  }

  private emailService(): DemoCoordinationEmail {
    if (this.access.mode !== 'isolated' || !this.access.demoEmail)
      throw new AdminMfaError(404, 'MFA_EMAIL_DISABLED', 'El acceso por correo no está habilitado.');
    const source = this.access.demoEmail.service;
    return this.mailService ??= typeof source === 'function' ? source() : source;
  }

  private emailCandidate(owner: AdminUser) {
    return this.mailboxIdentity && this.factor.required && owner.email === DEMO_COORDINATOR &&
      owner.role === 'ADMINISTRADOR' && !owner.storeId;
  }

  private firstEmailEnrollment(owner: AdminUser) {
    return this.emailCandidate(owner) && !owner.mfa?.factor && !!owner.mfa?.enrollment && !owner.mfa.reset && !owner.lastLoginAt;
  }

  private usesEmail(owner: AdminUser) {
    return this.emailCandidate(owner) && !!owner.demoEmailBinding && owner.demoEmailBinding === this.mailboxIdentity;
  }

  private revisionForEmail(owner: AdminUser) {
    // Scope the proof to the account, password version, MFA state and the selected mailbox.
    return crypto.createHash('sha256').update(JSON.stringify([owner.id, owner.salt, owner.passwordHash,
      credentialRevision(owner), owner.demoEmailBinding, this.mailboxIdentity])).digest('hex');
  }

  public async loginForRequest(email: string, password: string, ip: string): Promise<AdminLoginResult> {
    const admin = this.passwordOwner(email, password);
    if (admin && (this.firstEmailEnrollment(admin) || this.usesEmail(admin))) {
      this.mfaOwner(admin.email);
      const mfa = await this.emailService().start({email:admin.email, revision:this.revisionForEmail(admin), purpose:'login'}, ip);
      return { success:true, mfa };
    }
    return this.afterPassword(admin);
  }

  public login(email: string, password: string): AdminLoginResult {
    return this.afterPassword(this.passwordOwner(email, password));
  }

  private afterPassword(admin: AdminUser | undefined): AdminLoginResult {
    if (!admin) return { success:false, error:'Credenciales inválidas. Verifica tu correo y contraseña.' };
    if (admin.demoEmailBinding || this.firstEmailEnrollment(admin))
      throw new AdminMfaError(503,'DEMO_EMAIL_UNAVAILABLE','El acceso por correo de Coordinación requiere atención.');
    if (this.factor.required) return { success:true, mfa:this.factor.start(admin) };
    const updated = { ...admin, lastLoginAt: new Date(this.now()).toISOString() };
    this.saveToDisk(new Map(this.admins).set(admin.email.toLowerCase(), updated));
    return { success: true, token: this.createSession(updated), user: publicAdmin(updated) };
  }

  private createSession(admin: AdminUser, verifiedAt?: number): string {
    if (this.factor.required && verifiedAt === undefined) throw Error(RECOVERY);
    const token = `bolt_sec_${crypto.randomBytes(32).toString('hex')}`;
    const now = this.now();
    const expiresAt = new Date(now + (this.firstParty ? staffLifetimeMs : SESSION_DURATION_HOURS * 3_600_000)).toISOString();
    for (const [digest, session] of this.activeSessions) {
      if (this.sessionExpired(session, now)) this.activeSessions.delete(digest);
    }

    const session: AdminSession = {
      userId: admin.id,
      ...(this.usesEmail(admin) && {mfaMethod:'email' as const}),
      email: admin.email,
      name: admin.name,
      role: admin.role,
      storeId: admin.storeId,
      ...(admin.rotationRecommended && { rotationRecommended: true }),
      createdAt: new Date(now).toISOString(),
      expiresAt,
      ...(this.firstParty && {
        lastActiveAt: now, verificationLevel: verifiedAt === undefined ? 'password' : 'mfa',
      }),
      ...((this.firstParty || verifiedAt !== undefined) && { credentialRevision: credentialRevision(admin) }),
      ...(verifiedAt !== undefined && { mfaVerifiedAt:verifiedAt }),
    };

    const digest = crypto.createHash('sha256').update(token).digest('hex');
    this.activeSessions.set(digest, session);
    return token;
  }

  private sessionExpired(session: AdminSession, now: number) {
    return Date.parse(session.expiresAt) <= now ||
      (session.lastActiveAt !== undefined && now - session.lastActiveAt >= staffIdleMs);
  }

  // Existing administrative routes only accept unrestricted coordination sessions.
  public verifySession(token: string | undefined, activity = false): AdminSession | null {
    const session = this.verifyStaffSession(token, activity);
    return session?.role === 'ADMINISTRADOR' ? session : null;
  }

  public verifyStaffSession(token: string | undefined, activity = false): AdminSession | null {
    if (!token || this.setupState() !== 'closed') return null;
    const digest = crypto.createHash('sha256').update(token).digest('hex');
    const session = this.activeSessions.get(digest);
    if (!session) return null;

    // Comprobar expiración
    const owner = this.admins.get(session.email.toLowerCase());
    if (!owner || this.sessionExpired(session, this.now()) ||
        ((this.firstParty || this.factor.required) && session.credentialRevision !== credentialRevision(owner)) ||
        (this.factor.required && (session.mfaVerifiedAt === undefined || (session.mfaMethod === 'email' ? !this.usesEmail(owner) : !owner.mfa?.factor)))) {
      this.activeSessions.delete(digest);
      return null;
    }

    if (activity && this.firstParty) session.lastActiveAt = this.now();
    return session;
  }

  public demoEmailEnabled() { return this.access.mode === 'isolated' && !!this.access.demoEmail && this.factor.required; }

  public isMfaRequired() { return !this.storageAvailable || this.factor.required; }

  private mfaOwner(email: string) {
    if (this.setupState() !== 'closed' || !this.factor.required) throw Error(RECOVERY);
    const owner = this.admins.get(email.trim().toLowerCase());
    if (!owner) throw new AdminMfaError(400,'MFA_ACCOUNT_UNKNOWN','Cuenta de personal desconocida.');
    return owner;
  }

  /** These three operations are offline-only. The runtime exposes no issuance/reset endpoint. */
  public issueMfaEnrollment(email: string) {
    const owner = this.mfaOwner(email);
    if (owner.demoEmailBinding) throw new AdminMfaError(409,'MFA_ALREADY_LINKED','La cuenta ya tiene un factor vinculado.');
    const ticket = this.factor.issue(owner);
    auditMfa('enrollment-ticket',owner.id,'ok');
    return ticket;
  }

  public requestMfaReset(email: string) {
    const owner = this.mfaOwner(email);
    const request = this.factor.requestReset(owner);
    auditMfa('assisted-reset-request',owner.id,'ok');
    return request;
  }

  public approveMfaReset(email: string, signatures: Record<string,string>) {
    const owner = this.mfaOwner(email);
    try {
      const {ticket, approverFingerprints} = this.factor.approveReset(owner,signatures);
      auditMfa('assisted-reset',owner.id,'ok',{approverFingerprints});
      return ticket;
    } catch (error) { auditMfa('assisted-reset',owner.id,'denied'); throw error; }
  }

  public beginMfaEnrollment(challenge: string, ticket: string) {
    if (this.setupState() !== 'closed') throw Error(RECOVERY);
    return this.factor.begin(challenge,ticket);
  }

  private verifyLegacyFactor(challenge: string, code: string) {
    if (this.setupState() !== 'closed') throw Error(RECOVERY);
    return this.factor.complete(challenge, code, owner => !this.emailCandidate(this.mfaOwner(owner.email)));
  }

  public async verifyForRequest(challenge: string, code: string, ip: string): Promise<AdminLoginResult> {
    const proof = this.verifyLegacyFactor(challenge,code);
    const owner = this.mfaOwner(proof.email);
    if (this.emailCandidate(owner) && owner.mfa?.factor) {
      if (proof.mfa) auditMfa('backup-redeemed',owner.id,'ok');
      // The previous factor remains in place until the mailbox proof is also accepted.
      const mfa = await this.emailService().start({email:owner.email, revision:this.revisionForEmail(owner), purpose:'login'}, ip);
      return {success:true, mfa};
    }
    return this.afterLegacyProof(proof, owner);
  }

  public completeMfa(challenge: string, code: string): AdminLoginResult {
    const proof = this.verifyLegacyFactor(challenge,code);
    const owner = this.mfaOwner(proof.email);
    if (this.emailCandidate(owner))
      throw new AdminMfaError(403,'MFA_EMAIL_REQUIRED','Completa también la verificación por correo.');
    return this.afterLegacyProof(proof, owner);
  }

  private afterLegacyProof(result: ReturnType<StaffMfa['complete']>, owner: AdminUser): AdminLoginResult {
    if (result.mfa) {
      auditMfa('backup-redeemed',owner.id,'ok');
      return {success:true,mfa:result.mfa};
    }
    auditMfa(result.backupCodes ? 'enrolled' : 'verified',owner.id,'ok');
    return { success:true, user:publicAdmin(owner), token:this.createSession(owner,this.now()),
      ...(result.backupCodes && {backupCodes:result.backupCodes}) };
  }

  private boundEmailOwner(challenge: string, token?: string, purpose?: 'login' | 'step-up') {
    const binding = this.emailService().bindingFor(challenge);
    const owner = this.mfaOwner(binding.email);
    if (!this.emailCandidate(owner) || (purpose && binding.purpose !== purpose) ||
        this.revisionForEmail(owner) !== binding.revision)
      throw new AdminMfaError(401,'MFA_EMAIL_INVALID','Vuelve a iniciar la verificación.');
    if (binding.purpose === 'step-up') {
      const session = this.verifyStaffSession(token);
      if (!token || session?.mfaMethod !== 'email' || session.userId !== owner.id ||
          binding.sessionBinding !== crypto.createHash('sha256').update(token).digest('hex'))
        throw new AdminMfaError(401,'MFA_SESSION','Inicia sesión de nuevo.');
    }
    return owner;
  }

  public resendEmail(challenge: string, ip: string, token?: string) {
    this.boundEmailOwner(challenge, token);
    return this.emailService().resend(challenge, ip);
  }

  public verifyEmailLogin(challenge: string, code: string): AdminLoginResult {
    const owner = this.boundEmailOwner(challenge, undefined, 'login');
    this.emailService().verify(challenge, code);
    const enrolling = !owner.demoEmailBinding;
    const updated = { ...owner, demoEmailBinding:this.mailboxIdentity,
      mfa:enrolling ? {revision:credentialRevision(owner)+1} : owner.mfa,
      lastLoginAt:new Date(this.now()).toISOString() };
    this.saveToDisk(new Map(this.admins).set(owner.email, updated));
    auditMfa(enrolling ? 'demo-email-linked' : 'demo-email-verified',owner.id,'ok');
    return {success:true, user:publicAdmin(updated), token:this.createSession(updated,this.now())};
  }

  public startEmailStepUp(token: string, ip: string) {
    const session = this.verifyStaffSession(token);
    if (session?.mfaMethod !== 'email') throw new AdminMfaError(401,'MFA_SESSION','Inicia sesión de nuevo.');
    const owner = this.mfaOwner(session.email);
    return this.emailService().start({email:owner.email, revision:this.revisionForEmail(owner), purpose:'step-up',
      sessionBinding:crypto.createHash('sha256').update(token).digest('hex')}, ip);
  }

  public verifyEmailStepUp(token: string, challenge: string, code: string) {
    const owner = this.boundEmailOwner(challenge, token, 'step-up');
    const session = this.verifyStaffSession(token);
    if (!session) throw new AdminMfaError(401,'MFA_SESSION','Inicia sesión de nuevo.');
    this.emailService().verify(challenge, code);
    session.mfaVerifiedAt = this.now();
    if (this.firstParty) session.lastActiveAt = this.now();
    auditMfa('demo-email-step-up',owner.id,'ok');
  }

  public hasRecentMfa(token: string | undefined) {
    const session = this.verifyStaffSession(token);
    return !!session && (!this.factor.required || (session.mfaVerifiedAt !== undefined &&
      session.mfaVerifiedAt <= this.now() && this.now() - session.mfaVerifiedAt < 5 * 60_000));
  }

  public verifyMfaForSession(token: string, code: string) {
    const session = this.verifyStaffSession(token);
    if (!session) throw new AdminMfaError(401,'MFA_SESSION','Inicia sesión de nuevo.');
    this.factor.verifyCode(this.mfaOwner(session.email),code);
    session.mfaVerifiedAt = this.now();
    if (this.firstParty) session.lastActiveAt = this.now();
    auditMfa('step-up',session.userId,'ok');
  }

  public regenerateMfaBackupCodes(token: string) {
    if (!this.hasRecentMfa(token)) throw new AdminMfaError(403,'MFA_RECENT_REQUIRED','Verifica tu autenticador de nuevo.');
    const session = this.verifyStaffSession(token)!;
    const owner = this.mfaOwner(session.email);
    if (owner.demoEmailBinding) throw new AdminMfaError(409,'MFA_EMAIL_METHOD','Coordinación utiliza verificación por correo.');
    const codes = this.factor.renewBackups(owner);
    session.credentialRevision = this.mfaOwner(owner.email).mfa!.revision;
    auditMfa('replace-backups',owner.id,'ok');
    return codes;
  }

  public logout(token: string): boolean {
    return this.activeSessions.delete(crypto.createHash('sha256').update(token).digest('hex'));
  }

  /** Offline maintenance only. Caller holds the same writer lock as the running service. */
  public maintainCredential(email: string, password?: string) {
    if (this.setupState() !== 'closed' || !this.control) throw Error(RECOVERY);
    const user = this.admins.get(email.trim().toLowerCase());
    if (!user) throw Error('Cuenta administrativa desconocida.');
    const updated = { ...user };
    if (password === undefined) {
      updated.rotationRecommended = true;
    } else {
      if (password !== password.trim() || password.length < 16 || password.length > 256 ||
          this.hashPassword(password, user.salt) === user.passwordHash) throw Error('Se requiere una contraseña distinta de 16 a 256 caracteres, sin espacios exteriores.');
      updated.salt = crypto.randomBytes(16).toString('hex');
      updated.passwordHash = this.hashPassword(password, updated.salt);
      if (this.firstParty) updated.credentialRevision = (updated.credentialRevision ?? 1) + 1;
      delete updated.rotationRecommended;
      if (this.factor.required) {
        const state = updated.mfa;
        updated.mfa = {revision:(state?.revision ?? 1)+1, ...(state?.factor && {factor:state.factor})};
      }
    }
    this.saveToDisk(new Map(this.admins).set(user.email.toLowerCase(), updated));
    for (const [digest, session] of this.activeSessions) {
      if (session.userId === user.id) this.activeSessions.delete(digest);
    }
  }
}
