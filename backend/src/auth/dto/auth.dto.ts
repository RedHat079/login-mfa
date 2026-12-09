import { Transform } from 'class-transformer';
import { IsEmail, IsOptional, IsString, Length, MaxLength } from 'class-validator';

// Los DTO definen exactamente qué acepta la API. El ValidationPipe global rechaza (400)
// cualquier campo que no esté aquí o que no cumpla las reglas.

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
const normalizeEmail = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim().toLowerCase() : value;

export class RegisterDto {
  @Transform(trim)
  @IsString()
  @Length(1, 100, { message: 'El nombre debe tener entre 1 y 100 caracteres' })
  name: string;

  @Transform(normalizeEmail)
  @IsEmail({}, { message: 'Correo inválido' })
  @MaxLength(254)
  email: string;

  // NIST 800-63B: largo mínimo en vez de reglas de "mayúscula + símbolo".
  // El máximo evita que alguien mande textos enormes para saturar argon2 (DoS).
  @IsString()
  @Length(12, 128, { message: 'La contraseña debe tener entre 12 y 128 caracteres' })
  password: string;
}

export class VerifyEmailDto {
  @IsString()
  @Length(20, 200)
  token: string;
}

export class EmailDto {
  @Transform(normalizeEmail)
  @IsEmail({}, { message: 'Correo inválido' })
  @MaxLength(254)
  email: string;
}

export class ResetPasswordDto {
  @IsString()
  @Length(20, 200)
  token: string;

  @IsString()
  @Length(12, 128, { message: 'La contraseña debe tener entre 12 y 128 caracteres' })
  newPassword: string;

  // Obligatorio si la cuenta tiene MFA (el servicio lo comprueba): código de la app o de recuperación.
  @IsOptional()
  @IsString()
  @Length(1, 64)
  code?: string;
}

export class ChangePasswordDto {
  // Se pide la contraseña actual aunque ya se haya confirmado la identidad (modo sudo):
  // así, quien use una sesión ajena dentro de esos 5 minutos tampoco puede cambiarla.
  @IsString()
  @Length(1, 128)
  currentPassword: string;

  @IsString()
  @Length(12, 128, { message: 'La contraseña debe tener entre 12 y 128 caracteres' })
  newPassword: string;
}

export class LoginDto {
  @Transform(normalizeEmail)
  @IsEmail({}, { message: 'Correo inválido' })
  @MaxLength(254)
  email: string;

  @IsString()
  @Length(1, 128)
  password: string;
}
