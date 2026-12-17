import { Transform } from 'class-transformer';
import { Equals, IsBoolean, IsEmail, IsIn, IsOptional, IsString, Length, Matches, MaxLength } from 'class-validator';
import { ORG_ROLES } from './org-policy.js';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
const lower = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim().toLowerCase() : value);

// Sin caracteres de control (saltos de línea, etc.): el nombre sale en correos y listas.
const NAME = /^[^\p{C}]+$/u;

export class CreateOrgDto {
  @Transform(trim)
  @IsString()
  @Length(3, 80)
  @Matches(NAME, { message: 'El nombre tiene caracteres no válidos' })
  name: string;

  /** Quien solicita la organización también ve y acepta el aviso: es una persona más del programa. */
  @IsBoolean()
  @Equals(true, { message: 'Debes aceptar el aviso' })
  acceptNotice: boolean;
}

export class UpdateOrgDto {
  @IsOptional()
  @Transform(trim)
  @IsString()
  @Length(3, 80)
  @Matches(NAME, { message: 'El nombre tiene caracteres no válidos' })
  name?: string;

  @IsOptional()
  @IsIn(['AGGREGATE', 'NAMED'])
  resultsVisibility?: 'AGGREGATE' | 'NAMED';
}

export class AddDomainDto {
  @IsString()
  @MaxLength(253)
  domain: string;
}

export class InviteDto {
  @Transform(lower)
  @IsEmail()
  @MaxLength(254)
  email: string;

  @IsIn(ORG_ROLES)
  role: (typeof ORG_ROLES)[number];
}

export class ChangeRoleDto {
  @IsIn(ORG_ROLES)
  role: (typeof ORG_ROLES)[number];
}

/** Dar de baja a alguien: el motivo es opcional y lo ve la empresa en su lista, no la persona. */
export class ArchiveMemberDto {
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(200)
  @Matches(NAME, { message: 'El motivo tiene caracteres no válidos' })
  reason?: string;
}

/**
 * Traspasar la administración: con qué rol se queda quien la entrega. `ORG_ADMIN` no es una opción
 * (para sumar otro administrador sin dejar de serlo está el cambio de rol).
 */
export class TransferAdminDto {
  @IsIn(['CAMPAIGN_MANAGER', 'REPORT_VIEWER', 'EMPLOYEE'])
  myNewRole: 'CAMPAIGN_MANAGER' | 'REPORT_VIEWER' | 'EMPLOYEE';
}

export class AcceptNoticeDto {
  @IsBoolean()
  @Equals(true, { message: 'Debes aceptar el aviso' })
  acceptNotice: boolean;
}

export class ReasonDto {
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(200)
  @Matches(NAME, { message: 'El motivo tiene caracteres no válidos' })
  reason?: string;
}
