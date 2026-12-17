import { PrismaPg } from '@prisma/adapter-pg';
import { randomUUID } from 'node:crypto';
import { PrismaClient } from '../src/generated/prisma/client.js';

// Requiere la base de datos con los roles de ops/db:  docker compose up -d db db-init migrate db-grants
// Comprueba, con el rol REAL de la aplicación, qué puede y qué NO puede hacer en PostgreSQL.
// Las pruebas destructivas usan tablas desechables o sentencias que no tocan filas (WHERE false).
try {
  process.loadEnvFile('../.env');
} catch {
  // sin .env: las variables ya vienen del entorno
}

describe('Privilegios del rol de la aplicación en PostgreSQL (e2e)', () => {
  const adminUrl = new URL(process.env['DATABASE_URL']!);
  const roleUrl = (user: string, password: string) => {
    const url = new URL(adminUrl);
    url.username = user;
    url.password = password;
    return url.toString();
  };
  const appPassword = process.env['APP_DB_PASSWORD'];

  let admin: PrismaClient; // superusuario: solo para preparar y consultar el catálogo
  let app: PrismaClient; // el rol de la aplicación
  const scratch = `privtest_${randomUUID().replaceAll('-', '')}`;

  beforeAll(async () => {
    if (!appPassword) throw new Error('Falta APP_DB_PASSWORD en .env (ver .env.example y ops/db/init.sql)');
    admin = new PrismaClient({ adapter: new PrismaPg({ connectionString: adminUrl.toString() }) });
    app = new PrismaClient({ adapter: new PrismaPg({ connectionString: roleUrl('loginmfa_app', appPassword) }) });
    await admin.$executeRawUnsafe(`CREATE TABLE "${scratch}" (id int)`); // tabla desechable, del superusuario
  });

  afterAll(async () => {
    await admin.$executeRawUnsafe(`DROP TABLE IF EXISTS "${scratch}"`);
    await app.$disconnect();
    await admin.$disconnect();
  });

  /** El error de PostgreSQL "permiso denegado" (42501) o "debe ser dueño" (42501) o "debe ser superusuario" (42501). */
  const denied = async (sql: string) => {
    await expect(app.$executeRawUnsafe(sql)).rejects.toThrow(/permission denied|must be owner|must be superuser|must have|only roles/i);
  };

  it('no es superusuario ni puede crear roles, bases de datos o replicar', async () => {
    const [role] = await app.$queryRaw<{ rolsuper: boolean; rolcreaterole: boolean; rolcreatedb: boolean; rolreplication: boolean; rolbypassrls: boolean }[]>`
      SELECT rolsuper, rolcreaterole, rolcreatedb, rolreplication, rolbypassrls FROM pg_roles WHERE rolname = current_user`;
    expect(role).toEqual({ rolsuper: false, rolcreaterole: false, rolcreatedb: false, rolreplication: false, rolbypassrls: false });
  });

  it('tiene límites: consultas, transacciones colgadas y esperas por bloqueos', async () => {
    const [s] = await app.$queryRaw<{ statement_timeout: string }[]>`SHOW statement_timeout`;
    const [i] = await app.$queryRaw<{ idle_in_transaction_session_timeout: string }[]>`SHOW idle_in_transaction_session_timeout`;
    expect(s.statement_timeout).toBe('20s');
    expect(i.idle_in_transaction_session_timeout).toBe('30s');
    const [limit] = await admin.$queryRaw<{ rolconnlimit: number }[]>`SELECT rolconnlimit FROM pg_roles WHERE rolname = 'loginmfa_app'`;
    expect(limit.rolconnlimit).toBeGreaterThan(0);
  });

  it('SÍ puede lo que necesita: leer y escribir filas, y añadir auditoría', async () => {
    const hash = `privtest-${randomUUID()}`;
    await app.loginAttempt.create({ data: { emailHash: hash, failures: 1, lastFailureAt: new Date() } });
    await app.loginAttempt.update({ where: { emailHash: hash }, data: { failures: 2 } });
    expect((await app.loginAttempt.findUniqueOrThrow({ where: { emailHash: hash } })).failures).toBe(2);
    await app.loginAttempt.delete({ where: { emailHash: hash } });
    await app.auditEvent.create({ data: { type: 'LOGOUT', outcome: 'SUCCESS', metadata: { privtest: true } } });
    expect(await app.auditEvent.count({ where: { metadata: { path: ['privtest'], equals: true } } })).toBeGreaterThan(0);
    await admin.auditEvent.deleteMany({ where: { metadata: { path: ['privtest'], equals: true } } }); // limpieza (superusuario)
  });

  describe('NO puede cambiar la estructura', () => {
    it('crear tablas', () => denied(`CREATE TABLE "${scratch}_nueva" (id int)`));
    it('borrar tablas (ni las suyas ni las ajenas)', () => denied(`DROP TABLE "${scratch}"`));
    it('alterar tablas', () => denied(`ALTER TABLE "${scratch}" ADD COLUMN x int`));
    it('crear esquemas, extensiones, funciones de lenguaje externo', async () => {
      await denied('CREATE SCHEMA privtest_schema');
      await denied('CREATE EXTENSION IF NOT EXISTS pgcrypto');
    });
    it('vaciar tablas', () => denied(`TRUNCATE "${scratch}"`));
  });

  describe('NO puede esconder su rastro: la auditoría es de solo insertar', () => {
    // WHERE false: si la restricción fallara, estas sentencias tampoco tocarían ninguna fila.
    it('actualizar', () => denied(`UPDATE "AuditEvent" SET outcome = 'SUCCESS' WHERE false`));
    it('borrar', () => denied(`DELETE FROM "AuditEvent" WHERE false`));
    it('vaciar (TRUNCATE), comprobado en el catálogo', async () => {
      const [p] = await admin.$queryRaw<{ t: boolean; u: boolean; d: boolean; i: boolean; s: boolean }[]>`
        SELECT has_table_privilege('loginmfa_app', '"AuditEvent"', 'TRUNCATE') t, has_table_privilege('loginmfa_app', '"AuditEvent"', 'UPDATE') u,
               has_table_privilege('loginmfa_app', '"AuditEvent"', 'DELETE') d, has_table_privilege('loginmfa_app', '"AuditEvent"', 'INSERT') i,
               has_table_privilege('loginmfa_app', '"AuditEvent"', 'SELECT') s`;
      expect(p).toEqual({ t: false, u: false, d: false, i: true, s: true });
    });
  });

  describe('NO puede regalarse un plan ni reescribir lo cobrado', () => {
    it('el catálogo de planes es de solo lectura', async () => {
      await denied(`UPDATE "Plan" SET "priceCentsPerSeat" = 0 WHERE false`);
      await denied(`DELETE FROM "Plan" WHERE false`);
      const [p] = await admin.$queryRaw<{ s: boolean; i: boolean; u: boolean; d: boolean; t: boolean }[]>`
        SELECT has_table_privilege('loginmfa_app', '"Plan"', 'SELECT') s, has_table_privilege('loginmfa_app', '"Plan"', 'INSERT') i,
               has_table_privilege('loginmfa_app', '"Plan"', 'UPDATE') u, has_table_privilege('loginmfa_app', '"Plan"', 'DELETE') d,
               has_table_privilege('loginmfa_app', '"Plan"', 'TRUNCATE') t`;
      expect(p).toEqual({ s: true, i: false, u: false, d: false, t: false });
    });

    it('el historial de suscripciones es de solo insertar', async () => {
      await denied(`UPDATE "SubscriptionEvent" SET action = 'X' WHERE false`);
      await denied(`DELETE FROM "SubscriptionEvent" WHERE false`);
      const [p] = await admin.$queryRaw<{ s: boolean; i: boolean; u: boolean; d: boolean; t: boolean }[]>`
        SELECT has_table_privilege('loginmfa_app', '"SubscriptionEvent"', 'SELECT') s, has_table_privilege('loginmfa_app', '"SubscriptionEvent"', 'INSERT') i,
               has_table_privilege('loginmfa_app', '"SubscriptionEvent"', 'UPDATE') u, has_table_privilege('loginmfa_app', '"SubscriptionEvent"', 'DELETE') d,
               has_table_privilege('loginmfa_app', '"SubscriptionEvent"', 'TRUNCATE') t`;
      expect(p).toEqual({ s: true, i: true, u: false, d: false, t: false });
    });

    it('la suscripción en sí sí se puede cambiar (es lo que el panel edita)', async () => {
      const [p] = await admin.$queryRaw<{ s: boolean; i: boolean; u: boolean }[]>`
        SELECT has_table_privilege('loginmfa_app', '"Subscription"', 'SELECT') s, has_table_privilege('loginmfa_app', '"Subscription"', 'INSERT') i,
               has_table_privilege('loginmfa_app', '"Subscription"', 'UPDATE') u`;
      expect(p).toEqual({ s: true, i: true, u: true });
    });
  });

  describe('NO puede salir de su sitio', () => {
    it('leer el historial de migraciones', () => denied('SELECT * FROM _prisma_migrations'));
    it('leer los hashes de contraseña de los roles de PostgreSQL', () => denied('SELECT * FROM pg_authid'));
    it('crear o modificar roles', async () => {
      await denied('CREATE ROLE privtest_role');
      await denied('ALTER ROLE loginmfa_app SUPERUSER');
    });
    it('convertirse en otro rol (migrador o superusuario)', async () => {
      await denied('SET ROLE loginmfa_migrator');
      await denied(`SET ROLE "${decodeURIComponent(adminUrl.username)}"`);
    });
    it('leer archivos del servidor o ejecutar programas', async () => {
      await expect(app.$queryRawUnsafe(`SELECT pg_read_file('/etc/passwd')`)).rejects.toThrow(/permission denied|must be/i);
      await denied(`COPY (SELECT 1) TO PROGRAM 'id'`);
    });
  });

  it('el rol de copias (loginmfa_backup) solo puede leer; el migrador es el dueño de las tablas', async () => {
    const [b] = await admin.$queryRaw<{ sel: boolean; ins: boolean; upd: boolean; del: boolean }[]>`
      SELECT has_table_privilege('loginmfa_backup', '"User"', 'SELECT') sel, has_table_privilege('loginmfa_backup', '"User"', 'INSERT') ins,
             has_table_privilege('loginmfa_backup', '"User"', 'UPDATE') upd, has_table_privilege('loginmfa_backup', '"User"', 'DELETE') del`;
    expect(b).toEqual({ sel: true, ins: false, upd: false, del: false });
    const owners = await admin.$queryRaw<{ owner: string }[]>`SELECT DISTINCT tableowner AS owner FROM pg_tables WHERE schemaname = 'public' AND tablename NOT LIKE 'privtest_%'`;
    expect(owners).toEqual([{ owner: 'loginmfa_migrator' }]);
  });
});
