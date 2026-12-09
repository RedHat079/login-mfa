import { Type } from 'class-transformer';
import { IsEnum, IsIn, IsInt, IsOptional, IsString, IsUUID, Length, Max, MaxLength, Min } from 'class-validator';
import { AuditType } from '../generated/prisma/enums.js';
import { ROLES, type Role } from '../authz/policy.js';

export class PageQuery {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;

  /** Id de la última fila de la página anterior. */
  @IsOptional()
  @IsUUID()
  cursor?: string;
}

export class ListUsersQuery extends PageQuery {
  /** Fragmento del correo o del nombre. */
  @IsOptional()
  @IsString()
  @Length(1, 100)
  query?: string;
}

export class AuditQuery extends PageQuery {
  @IsOptional()
  @IsUUID()
  userId?: string;

  @IsOptional()
  @IsEnum(AuditType)
  type?: AuditType;
}

export class DisableUserDto {
  @IsOptional()
  @IsString()
  @MaxLength(200)
  reason?: string;
}

export class AssignRoleDto {
  @IsIn(ROLES)
  role: Role;
}

export class MfaResetRequestDto {
  /** Cómo se comprobó la identidad del dueño fuera de la app (videollamada, documento...). */
  @IsString()
  @Length(10, 200)
  note: string;
}
