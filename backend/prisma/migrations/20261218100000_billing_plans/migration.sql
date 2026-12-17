-- Planes y suscripciones (fase 5). Crea tablas nuevas: NINGÚN dato existente se toca.
-- Los cinco planes se insertan aquí mismo (el proyecto no tiene mecanismo de "seed"): así quedan en la base
-- de datos, donde se pueden cambiar con SQL sin tocar el código, y el contenedor "migrate" los pone solo.

-- CreateEnum
CREATE TYPE "SubscriptionStatus" AS ENUM ('TRIALING', 'ACTIVE', 'GRACE', 'SUSPENDED', 'CANCELLED');

-- AlterEnum
ALTER TYPE "AuditType" ADD VALUE 'ORG_SUBSCRIPTION_CHANGED';

-- CreateTable
CREATE TABLE "Plan" (
    "id" UUID NOT NULL,
    "code" VARCHAR(24) NOT NULL,
    "name" VARCHAR(40) NOT NULL,
    "priceCentsPerSeat" INTEGER NOT NULL DEFAULT 0,
    "minSeats" INTEGER NOT NULL DEFAULT 1,
    "minChargeCents" INTEGER NOT NULL DEFAULT 0,
    "maxSeats" INTEGER,
    "seatOveragePercent" INTEGER NOT NULL DEFAULT 10,
    "campaignsPerMonth" INTEGER,
    "trialDays" INTEGER,
    "features" JSONB NOT NULL DEFAULT '{}',
    "sellable" BOOLEAN NOT NULL DEFAULT false,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Plan_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Subscription" (
    "id" UUID NOT NULL,
    "orgId" UUID NOT NULL,
    "planId" UUID NOT NULL,
    "status" "SubscriptionStatus" NOT NULL DEFAULT 'TRIALING',
    "seatsPurchased" INTEGER NOT NULL,
    "priceCentsPerSeat" INTEGER NOT NULL,
    "minChargeCents" INTEGER NOT NULL,
    "currency" VARCHAR(3) NOT NULL DEFAULT 'USD',
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "trialEndsAt" TIMESTAMP(3),
    "currentPeriodEnd" TIMESTAMP(3),
    "cancelledAt" TIMESTAMP(3),
    "note" VARCHAR(200),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Subscription_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SubscriptionEvent" (
    "id" UUID NOT NULL,
    "orgId" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actorId" UUID,
    "action" VARCHAR(32) NOT NULL,
    "before" JSONB,
    "after" JSONB,

    CONSTRAINT "SubscriptionEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Plan_code_key" ON "Plan"("code");

-- CreateIndex
CREATE UNIQUE INDEX "Subscription_orgId_key" ON "Subscription"("orgId");

-- CreateIndex
CREATE INDEX "SubscriptionEvent_orgId_createdAt_idx" ON "SubscriptionEvent"("orgId", "createdAt");

-- AddForeignKey
ALTER TABLE "Subscription" ADD CONSTRAINT "Subscription_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Subscription" ADD CONSTRAINT "Subscription_planId_fkey" FOREIGN KEY ("planId") REFERENCES "Plan"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ───────────── Los cinco planes iniciales ─────────────
-- Importes en CENTAVOS de dólar, por persona al mes (pago anual, sin ITBMS: los impuestos son de otra fase).
-- "features" = derechos por nombre; lo que no figure se niega. Profesional y Empresa van con sellable=false:
-- figuran en el catálogo pero NO se ofrecen a la venta hasta que sus funciones existan de verdad.
-- Repetible: si el plan ya existe, no se duplica ni se pisa (ON CONFLICT DO NOTHING).
INSERT INTO "Plan" ("id", "code", "name", "priceCentsPerSeat", "minSeats", "minChargeCents", "maxSeats", "seatOveragePercent", "campaignsPerMonth", "trialDays", "features", "sellable", "sortOrder", "updatedAt")
VALUES
  (gen_random_uuid(), 'PERSONAL',    'Personal',      0, 1,    0,    1,  0,    0, NULL, '{}', true, 10, CURRENT_TIMESTAMP),
  (gen_random_uuid(), 'PRUEBA',      'Prueba',        0, 1,    0,   10,  0,    1,   14, '{}', true, 20, CURRENT_TIMESTAMP),
  (gen_random_uuid(), 'BASICO',      'Básico',      100, 10, 2500, NULL, 10,    1, NULL, '{}', true, 30, CURRENT_TIMESTAMP),
  (gen_random_uuid(), 'PROFESIONAL', 'Profesional', 175, 10,    0, NULL, 10, NULL, NULL,
    '{"groups": true, "csvImport": true, "trends": true, "autoRetraining": true}', false, 40, CURRENT_TIMESTAMP),
  (gen_random_uuid(), 'EMPRESA',     'Empresa',     275, 100,   0, NULL, 10, NULL, NULL,
    '{"groups": true, "csvImport": true, "trends": true, "autoRetraining": true, "sso": true, "scim": true, "api": true, "auditExport": true, "prioritySupport": true}', false, 50, CURRENT_TIMESTAMP)
ON CONFLICT ("code") DO NOTHING;

-- ───────────── Empresas que ya existían ─────────────
-- Decisión del dueño del producto: las empresas que ya estaban reciben una PRUEBA de 14 días desde hoy
-- (es lo realista y, en esta fase, vencer todavía no apaga nada: se amplía desde el panel).
-- Los puestos se fijan en el máximo del plan de prueba (10). Queda constancia en el historial.
INSERT INTO "Subscription" ("id", "orgId", "planId", "status", "seatsPurchased", "priceCentsPerSeat", "minChargeCents", "startedAt", "trialEndsAt", "note", "updatedAt")
SELECT gen_random_uuid(), o."id", p."id", 'TRIALING', COALESCE(p."maxSeats", p."minSeats"), p."priceCentsPerSeat", p."minChargeCents",
       CURRENT_TIMESTAMP, CURRENT_TIMESTAMP + (p."trialDays" || ' days')::interval, 'Prueba inicial al estrenar los planes', CURRENT_TIMESTAMP
FROM "Organization" o
CROSS JOIN "Plan" p
WHERE p."code" = 'PRUEBA' AND NOT EXISTS (SELECT 1 FROM "Subscription" s WHERE s."orgId" = o."id");

INSERT INTO "SubscriptionEvent" ("id", "orgId", "action", "after")
SELECT gen_random_uuid(), s."orgId", 'TRIAL_STARTED',
       jsonb_build_object('planCode', 'PRUEBA', 'status', 'TRIALING', 'seatsPurchased', s."seatsPurchased", 'trialEndsAt', s."trialEndsAt", 'by', 'migration')
FROM "Subscription" s
WHERE s."note" = 'Prueba inicial al estrenar los planes';
