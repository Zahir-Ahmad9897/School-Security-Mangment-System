// Local development only: creates one test school, its administrator and a few
// teachers so the signed-in screens can be exercised on a developer machine.
//
// The Docker image copies only `src/`, so this file never reaches a deployment.
// It also refuses to run against anything but a database on this machine.
//
// Run from `auth-service/`:  npm run seed:dev
// The administrator's sign-in details are written to `.local/dev-accounts.txt`
// at the repository root, which git ignores. Nothing secret is printed.
import 'dotenv/config';
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

function assertLocalDatabase(name) {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set.`);
  const host = new URL(value).hostname;
  if (!LOCAL_HOSTS.has(host)) throw new Error(`${name} does not point at this machine. The development seed only runs locally.`);
}

if (process.env.NODE_ENV === 'production') throw new Error('The development seed does not run in production.');
assertLocalDatabase('DATABASE_URL');
if (process.env.CONTROL_DATABASE_URL) assertLocalDatabase('CONTROL_DATABASE_URL');

const { auth } = await import('../src/auth.js');
const { controlDb, runtimeDb } = await import('../src/db.js');
const { MODULES } = await import('../src/modules.js');

const ADMIN_EMAIL = 'admin@school.test';
const ADMIN_NAME = 'Test School Admin';
const SCHOOL_NAME = 'Test School';
const SCHOOL_SLUG = 'test-school';
const TEACHERS = [
  ['T-001', 'Ayesha Khan'],
  ['T-002', 'Bilal Ahmed'],
  ['T-003', 'Fatima Noor'],
  ['T-004', 'Hamza Tariq'],
  ['T-005', 'Maryam Iqbal'],
  ['T-006', 'Usman Raza'],
  ['T-007', 'Sana Yousaf'],
  ['T-008', 'Imran Shah'],
];

const accountsFile = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '.local', 'dev-accounts.txt');

try {
  let user = (await controlDb.query(`SELECT id FROM "user" WHERE lower(email)=$1`, [ADMIN_EMAIL])).rows[0];
  if (!user) {
    const password = randomBytes(18).toString('base64url');
    const created = await auth.api.createUser({ body: { email: ADMIN_EMAIL, password, name: ADMIN_NAME, role: 'user' } });
    user = { id: created.user.id };
    mkdirSync(dirname(accountsFile), { recursive: true });
    writeFileSync(
      accountsFile,
      `Local development accounts. Never use these anywhere else.\n\nSchool administrator\n  email:    ${ADMIN_EMAIL}\n  password: ${password}\n`,
      { encoding: 'utf8' },
    );
    console.log('Created the test administrator. Sign-in details are in .local/dev-accounts.txt');
  } else if (!existsSync(accountsFile)) {
    console.log('The test administrator already exists but .local/dev-accounts.txt is missing; its password cannot be shown again.');
  } else {
    console.log('The test administrator already exists.');
  }
  await controlDb.query(`UPDATE "user" SET "emailVerified"=true WHERE id=$1`, [user.id]);

  let organization = (await controlDb.query(`SELECT id FROM organization WHERE slug=$1`, [SCHOOL_SLUG])).rows[0];
  if (!organization) {
    const created = await auth.api.createOrganization({ body: { name: SCHOOL_NAME, slug: SCHOOL_SLUG, userId: user.id } });
    organization = { id: created.id };
    console.log('Created the test school.');
  }
  await controlDb.query(`UPDATE member SET role='org_admin' WHERE "userId"=$1 AND "organizationId"=$2`, [user.id, organization.id]);
  for (const moduleKey of MODULES) {
    await controlDb.query(
      `INSERT INTO organization_entitlements(organization_id,module_key,status,changed_by_user_id) VALUES($1,$2,'active',$3)
       ON CONFLICT(organization_id,module_key) DO UPDATE SET status='active'`,
      [organization.id, moduleKey, user.id],
    );
  }
  await controlDb.query(`INSERT INTO organization_settings(organization_id) VALUES($1) ON CONFLICT DO NOTHING`, [organization.id]);

  // Staff rows still need a parent row in the old `departments` table. A school
  // has exactly one, and no screen shows it.
  let department = (await controlDb.query(`SELECT id FROM departments WHERE organization_id=$1 ORDER BY created_at LIMIT 1`, [organization.id])).rows[0];
  if (!department) {
    department = { id: randomUUID() };
    await controlDb.query(`INSERT INTO departments(id,organization_id,code,name) VALUES($1,$2,'SCHOOL','School')`, [department.id, organization.id]);
  }

  let added = 0;
  for (const [registrationNumber, name] of TEACHERS) {
    const existing = await controlDb.query(`SELECT 1 FROM people WHERE organization_id=$1 AND registration_number=$2`, [organization.id, registrationNumber]);
    if (existing.rowCount > 0) continue;
    const personId = randomUUID();
    await controlDb.query(
      `INSERT INTO people(id,organization_id,department_id,person_type,registration_number,name) VALUES($1,$2,$3,'faculty',$4,$5)`,
      [personId, organization.id, department.id, registrationNumber, name],
    );
    await controlDb.query(
      `INSERT INTO teachers(id,organization_id,department_id,person_id) VALUES($1,$2,$3,$4)`,
      [randomUUID(), organization.id, department.id, personId],
    );
    added += 1;
  }
  console.log(`Teachers added: ${added} (of ${TEACHERS.length}).`);
  console.log('Development seed finished.');
} finally {
  await controlDb.end().catch(() => {});
  if (runtimeDb !== controlDb) await runtimeDb.end().catch(() => {});
}
