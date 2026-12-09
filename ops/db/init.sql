-- Roles de PostgreSQL con privilegios mínimos. Se ejecuta COMO SUPERUSUARIO, antes de las migraciones,
-- en cada arranque (docker compose, servicio "db-init"). Es idempotente: se puede repetir sin efectos.
--
--   postgres superusuario   Solo para administrar (este script, copias de seguridad por socket, emergencias).
--                           La aplicación NUNCA se conecta con él.
--   loginmfa_migrator       DUEÑO de las tablas. Solo lo usa la tarea "migrate" (crear/alterar tablas).
--                           No es superusuario, no crea roles ni bases de datos.
--   loginmfa_app            Lo usa el backend. Solo lee y escribe filas (SELECT/INSERT/UPDATE/DELETE).
--                           No puede crear, alterar ni borrar tablas, ni leer el catálogo de migraciones.
--                           El registro de auditoría es de SOLO INSERTAR (ver grants.sql).
--   loginmfa_backup         Solo lectura (pg_read_all_data), sin contraseña: entra por el socket local del
--                           contenedor, así que solo quien ya controla el contenedor puede usarlo.
--
-- Variables (psql -v): db, migrator_pw, app_pw

-- Roles (se crean si faltan; la contraseña se vuelve a fijar siempre: así rotarla es cambiar el .env y reiniciar)
SELECT 'CREATE ROLE loginmfa_migrator LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS'
 WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'loginmfa_migrator') \gexec
SELECT 'CREATE ROLE loginmfa_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS'
 WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'loginmfa_app') \gexec
SELECT 'CREATE ROLE loginmfa_backup LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS'
 WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'loginmfa_backup') \gexec

-- Declarativo: en cada ejecución se vuelven a fijar los atributos, por si alguien los cambió a mano ("deriva").
ALTER ROLE loginmfa_migrator LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
ALTER ROLE loginmfa_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
ALTER ROLE loginmfa_backup LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
SELECT format('ALTER ROLE loginmfa_migrator PASSWORD %L', :'migrator_pw') \gexec
SELECT format('ALTER ROLE loginmfa_app PASSWORD %L', :'app_pw') \gexec
ALTER ROLE loginmfa_backup PASSWORD NULL;

-- Límites de la aplicación: aunque alguien lograra ejecutar SQL con ella, no puede dejar consultas eternas,
-- transacciones colgadas ni agotar las conexiones del servidor.
ALTER ROLE loginmfa_migrator CONNECTION LIMIT 5;
ALTER ROLE loginmfa_app CONNECTION LIMIT 25;
ALTER ROLE loginmfa_backup CONNECTION LIMIT 3;
ALTER ROLE loginmfa_app SET statement_timeout = '20s';
ALTER ROLE loginmfa_app SET idle_in_transaction_session_timeout = '30s';
ALTER ROLE loginmfa_app SET lock_timeout = '10s';

-- Pertenencias a otros roles: la app y el rol de copias no heredan nada, salvo la lectura del de copias.
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT pg_get_userbyid(roleid) AS granted, pg_get_userbyid(member) AS member FROM pg_auth_members
           WHERE pg_get_userbyid(member) IN ('loginmfa_app', 'loginmfa_backup', 'loginmfa_migrator') LOOP
    EXECUTE format('REVOKE %I FROM %I', r.granted, r.member);
  END LOOP;
END $$;
GRANT pg_read_all_data TO loginmfa_backup;

-- Base de datos: nadie entra por defecto, solo estos roles.
SELECT format('REVOKE ALL ON DATABASE %I FROM PUBLIC', :'db') \gexec
SELECT format('GRANT CONNECT ON DATABASE %I TO loginmfa_migrator, loginmfa_app, loginmfa_backup', :'db') \gexec

-- Esquema public: nadie crea objetos salvo el migrador.
REVOKE ALL ON SCHEMA public FROM PUBLIC, loginmfa_app, loginmfa_backup;
GRANT USAGE, CREATE ON SCHEMA public TO loginmfa_migrator;
GRANT USAGE ON SCHEMA public TO loginmfa_app, loginmfa_backup;

-- Si las tablas ya existían (creadas por el superusuario en versiones anteriores), pasan al migrador.
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT c.relname, c.relkind FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
           WHERE n.nspname = 'public' AND c.relkind IN ('r', 'S') AND pg_get_userbyid(c.relowner) <> 'loginmfa_migrator' LOOP
    IF r.relkind = 'S' THEN
      EXECUTE format('ALTER SEQUENCE public.%I OWNER TO loginmfa_migrator', r.relname);
    ELSE
      EXECUTE format('ALTER TABLE public.%I OWNER TO loginmfa_migrator', r.relname);
    END IF;
  END LOOP;
  FOR r IN SELECT t.typname FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace
           WHERE n.nspname = 'public' AND t.typtype = 'e' AND pg_get_userbyid(t.typowner) <> 'loginmfa_migrator' LOOP
    EXECUTE format('ALTER TYPE public.%I OWNER TO loginmfa_migrator', r.typname);
  END LOOP;
END $$;
