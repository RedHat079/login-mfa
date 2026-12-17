-- Permisos de la aplicación sobre las tablas. Se ejecuta COMO SUPERUSUARIO, DESPUÉS de las migraciones, en
-- cada arranque (servicio "db-grants"): así una tabla nueva queda cubierta sin depender de permisos por defecto.
-- Idempotente.

-- Declarativo: primero se retira todo y luego se concede exactamente lo necesario (corrige permisos añadidos a mano).
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM loginmfa_app, loginmfa_backup;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM loginmfa_app, loginmfa_backup;

-- La aplicación solo manipula filas.
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO loginmfa_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO loginmfa_app;

-- El catálogo de migraciones es del migrador: la app no lo necesita ni debe poder alterar el historial.
REVOKE ALL ON TABLE public._prisma_migrations FROM loginmfa_app;

-- Registro de auditoría de SOLO INSERTAR: aunque la aplicación (o alguien que la comprometa) quiera borrar
-- o editar su rastro, la base de datos se lo impide.
REVOKE UPDATE, DELETE, TRUNCATE ON TABLE public."AuditEvent" FROM loginmfa_app;

-- Historial de suscripciones: también de SOLO INSERTAR (es el registro de lo cobrado).
REVOKE UPDATE, DELETE, TRUNCATE ON TABLE public."SubscriptionEvent" FROM loginmfa_app;

-- Catálogo de planes: la aplicación solo LEE. Los precios y los límites se cambian con una migración o con SQL,
-- nunca desde la app: una aplicación comprometida no puede regalarse un plan sin límites.
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE public."Plan" FROM loginmfa_app;

-- El rol de copias lee todo (además de pg_read_all_data, por si una tabla nueva aún no lo hereda).
GRANT SELECT ON ALL TABLES IN SCHEMA public TO loginmfa_backup;
