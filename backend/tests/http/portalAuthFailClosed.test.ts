import assert from 'node:assert/strict';
import http from 'node:http';
import { describe, it } from 'node:test';
import express from 'express';
import type { Request, Response } from 'express';
import { registerAuthPortalRoutes } from '../../src/modules/domainPortal/domainPortal.auth.routes';
import {
  STAFF_SEED_ACCOUNTS,
  SEEDED_STUDENTS,
  portalState,
  requireAllowedRoles,
  requirePortalAuthenticatedMiddleware,
  resetDomainPortalState,
  shouldEnforceProductionPortalAuth,
} from '../../src/modules/domainPortal/domainPortal.state';
import { defaultPasswordHasher } from '../../src/modules/auth/passwordHasher';
import { SessionService } from '../../src/modules/sessions/session.service';
import { FakeIdentityRepository } from '../fakes/fakeIdentityRepository';
import { FakeSessionRepository } from '../fakes/fakeSessionRepository';

const seededAdmin = STAFF_SEED_ACCOUNTS.find((account) => account.role === 'ADMIN')!;
const seededOfficer = STAFF_SEED_ACCOUNTS.find((account) => account.role === 'SCHOOL_OFFICER')!;
const seededStudent = SEEDED_STUDENTS[0]!;
const adminSeedPassword = ['MatKhau', '@2026'].join('');
const officerSeedPassword = ['0901', '1950'].join('');
const storedPassword = ['StoredOnly', '@Fixture123'].join('');

async function withAuthServer(
  identityRepo: FakeIdentityRepository,
  run: (baseUrl: string) => Promise<void>
): Promise<void> {
  resetDomainPortalState();
  const app = express();
  const router = express.Router();
  app.use(express.json());
  registerAuthPortalRoutes(router, {
    identityRepo,
    sessionService: new SessionService(new FakeSessionRepository(), identityRepo),
  });
  app.use('/api/v2/portal', router);
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const { port } = server.address() as { port: number };
    await run(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
}

async function login(
  baseUrl: string,
  email: string,
  password?: string,
  enforce = '1',
  preferredTrack: 'STAFF' | 'INDIVIDUAL' = 'STAFF'
) {
  return fetch(`${baseUrl}/api/v2/portal/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-enforce-production-auth': enforce },
    body: JSON.stringify({ email, password, preferredTrack }),
  });
}

describe('Portal authentication fails closed', () => {
  for (const environment of ['production', 'staging']) {
    it(`ignores client auth opt-out for authentication and role guards in ${environment}`, () => {
      const previousEnvironment = process.env.NODE_ENV;
      process.env.NODE_ENV = environment;
      try {
        const req = {
          headers: { 'x-enforce-production-auth': '0' }, method: 'GET', path: '/audit-logs',
        } as unknown as Request;
        const statuses: number[] = [];
        const res = {
          status(code: number) { statuses.push(code); return this; },
          json() { return this; },
        } as unknown as Response;
        let nextCalls = 0;
        assert.equal(shouldEnforceProductionPortalAuth(req), true);
        requirePortalAuthenticatedMiddleware(req, res, () => { nextCalls += 1; });
        requireAllowedRoles('ADMIN')(req, res, () => { nextCalls += 1; });
        assert.deepEqual(statuses, [401, 401]);
        assert.equal(nextCalls, 0);
      } finally {
        if (previousEnvironment === undefined) delete process.env.NODE_ENV;
        else process.env.NODE_ENV = previousEnvironment;
      }
    });
  }

  for (const [account, password] of [[seededAdmin, adminSeedPassword], [seededOfficer, officerSeedPassword]] as const) {
    it(`rejects the seeded ${account.role} credential when the database user is missing`, async () => {
      const identityRepo = new FakeIdentityRepository();
      await withAuthServer(identityRepo, async (baseUrl) => {
        const response = await login(baseUrl, account.email, password);
        assert.equal(response.status, 401);
        const body = await response.json() as { errorCode: string; data?: { token?: string } };
        assert.equal(body.errorCode, 'INVALID_CREDENTIALS');
        assert.equal(body.data?.token, undefined);
        assert.equal(identityRepo.users.size, 0);
      });
    });
  }

  it('rejects a seeded credential when the existing database user has no password hash', async () => {
    const identityRepo = new FakeIdentityRepository();
    const user = await identityRepo.createStaffUser({
      email: seededAdmin.email, fullName: 'Auth fixture', roleCode: 'ADMIN',
      passwordHash: await defaultPasswordHasher.hash(storedPassword), grantedByUserId: 'test',
    });
    identityRepo.users.set(user.id, { ...user, passwordHash: null });
    await withAuthServer(identityRepo, async (baseUrl) => {
      assert.equal((await login(baseUrl, seededAdmin.email, adminSeedPassword)).status, 401);
    });
  });

  it('rejects seeded credentials when database identity lookups fail', async () => {
    class UnavailableIdentityRepository extends FakeIdentityRepository {
      override async findByEmail(): Promise<never> { throw new Error('Identity lookup unavailable'); }
      override async findByStudentCode(): Promise<never> { throw new Error('Identity lookup unavailable'); }
    }
    await withAuthServer(new UnavailableIdentityRepository(), async (baseUrl) => {
      const response = await login(baseUrl, seededAdmin.email, adminSeedPassword);
      assert.equal(response.status, 401);
      const body = await response.json() as { data?: { token?: string } };
      assert.equal(body.data?.token, undefined);
    });
  });

  it('accepts a legitimate stored hash and rejects the seed fallback for that user', async () => {
    const identityRepo = new FakeIdentityRepository();
    await identityRepo.createStaffUser({
      email: seededAdmin.email, fullName: 'Auth fixture', roleCode: 'ADMIN',
      passwordHash: await defaultPasswordHasher.hash(storedPassword), grantedByUserId: 'test',
    });
    await withAuthServer(identityRepo, async (baseUrl) => {
      assert.equal((await login(baseUrl, seededAdmin.email, adminSeedPassword)).status, 401);
      const response = await login(baseUrl, seededAdmin.email, storedPassword);
      assert.equal(response.status, 200);
      const body = await response.json() as { data: { token: string; user: { role: string } } };
      assert.ok(body.data.token);
      assert.equal(body.data.user.role, 'ADMIN');
    });
  });

  it('preserves an explicit demo login within the test runtime', async () => {
    await withAuthServer(new FakeIdentityRepository(), async (baseUrl) => {
      assert.equal((await login(baseUrl, seededAdmin.email, undefined, '0')).status, 200);
    });
  });

  it('rejects a seeded student login by email or student code when the database user is missing', async () => {
    const identityRepo = new FakeIdentityRepository();
    await withAuthServer(identityRepo, async (baseUrl) => {
      for (const identifier of [seededStudent.email, seededStudent.studentCode]) {
        const response = await login(baseUrl, identifier, adminSeedPassword, '1', 'INDIVIDUAL');
        assert.equal(response.status, 401);
        const body = await response.json() as { errorCode: string; data?: { token?: string } };
        assert.equal(body.errorCode, 'INVALID_CREDENTIALS');
        assert.equal(body.data?.token, undefined);
      }
      assert.equal(identityRepo.users.size, 0);
      assert.equal(portalState.sessions.size, 0);
    });
  });

  it('rejects a seeded student credential when the database user has no password hash', async () => {
    const identityRepo = new FakeIdentityRepository();
    const user = await identityRepo.createStudent({
      email: seededStudent.email, studentCode: seededStudent.studentCode,
      fullName: 'Student auth fixture', institutionId: seededStudent.institutionId,
      passwordHash: await defaultPasswordHasher.hash(storedPassword),
    });
    identityRepo.users.set(user.id, { ...user, passwordHash: null });
    await withAuthServer(identityRepo, async (baseUrl) => {
      assert.equal((await login(baseUrl, seededStudent.email, adminSeedPassword, '1', 'INDIVIDUAL')).status, 401);
      assert.equal(portalState.sessions.size, 0);
    });
  });

  it('rejects seeded student credentials when database identity lookups fail', async () => {
    class UnavailableIdentityRepository extends FakeIdentityRepository {
      override async findByEmail(): Promise<never> { throw new Error('Identity lookup unavailable'); }
      override async findByStudentCode(): Promise<never> { throw new Error('Identity lookup unavailable'); }
    }
    await withAuthServer(new UnavailableIdentityRepository(), async (baseUrl) => {
      const response = await login(baseUrl, seededStudent.email, adminSeedPassword, '1', 'INDIVIDUAL');
      assert.equal(response.status, 401);
      assert.equal(portalState.sessions.size, 0);
    });
  });

  it('does not restore a deleted student account from a cached registered-student hash', async () => {
    await withAuthServer(new FakeIdentityRepository(), async (baseUrl) => {
      portalState.registeredStudents.set(seededStudent.email, {
        ...seededStudent, passwordHash: await defaultPasswordHasher.hash(storedPassword),
      });
      assert.equal((await login(baseUrl, seededStudent.email, storedPassword, '1', 'INDIVIDUAL')).status, 401);
      assert.equal(portalState.sessions.size, 0);
    });
  });

  it('accepts a student stored hash and rejects the seed fallback for that student', async () => {
    const identityRepo = new FakeIdentityRepository();
    await identityRepo.createStudent({
      email: seededStudent.email, studentCode: seededStudent.studentCode,
      fullName: 'Student auth fixture', institutionId: seededStudent.institutionId,
      passwordHash: await defaultPasswordHasher.hash(storedPassword),
    });
    await withAuthServer(identityRepo, async (baseUrl) => {
      assert.equal((await login(baseUrl, seededStudent.email, adminSeedPassword, '1', 'INDIVIDUAL')).status, 401);
      const response = await login(baseUrl, seededStudent.email, storedPassword, '1', 'INDIVIDUAL');
      assert.equal(response.status, 200);
      const body = await response.json() as { data: { token: string; user: { role: string } } };
      assert.ok(body.data.token);
      assert.equal(body.data.user.role, 'STUDENT');
    });
  });

  it('preserves an explicit seeded student demo login within the test runtime', async () => {
    await withAuthServer(new FakeIdentityRepository(), async (baseUrl) => {
      assert.equal((await login(baseUrl, seededStudent.email, undefined, '0', 'INDIVIDUAL')).status, 200);
    });
  });
});
