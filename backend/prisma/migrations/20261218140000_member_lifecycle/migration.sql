-- Fase 6: ciclo de vida del empleado (baja reversible y traspaso de la administración).
-- Diseño: docs/formacion-phishing.md (sección 8c).
--
-- Una baja NO borra nada: la fila de la pertenencia se queda con la fecha, quién la dio de baja y el
-- motivo. Así la persona pierde el acceso y deja de ocupar puesto, pero su historial de lecciones y
-- simulaciones sigue siendo suyo y los informes de las campañas pasadas no cambian al reorganizar
-- la plantilla. Reactivar es quitar esa fecha.

-- AlterEnum
ALTER TYPE "AuditType" ADD VALUE 'ORG_MEMBER_ARCHIVED';
ALTER TYPE "AuditType" ADD VALUE 'ORG_MEMBER_REACTIVATED';
ALTER TYPE "AuditType" ADD VALUE 'ORG_ADMIN_TRANSFERRED';

-- AlterTable
ALTER TABLE "Membership" ADD COLUMN     "archiveReason" VARCHAR(200),
ADD COLUMN     "archivedAt" TIMESTAMP(3),
ADD COLUMN     "archivedById" UUID;

-- CreateIndex
-- Para contar puestos ocupados y listar las bajas sin recorrer la tabla entera.
CREATE INDEX "Membership_orgId_archivedAt_idx" ON "Membership"("orgId", "archivedAt");
