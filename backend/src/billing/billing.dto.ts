import { Transform } from 'class-transformer';
import { IsDateString, IsIn, IsInt, IsOptional, IsString, Matches, Max, MaxLength, Min } from 'class-validator';
import { SUBSCRIPTION_STATUSES } from './entitlements.js';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

/**
 * Lo que la plataforma puede cambiar de una suscripción. Todo es opcional: se cambia solo lo que venga.
 * Las fechas admiten `null` para vaciarlas (por ejemplo, quitar el vencimiento).
 */
export class UpdateSubscriptionDto {
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(24)
  @Matches(/^[A-Z][A-Z0-9_]*$/, { message: 'Código de plan no válido' })
  planCode?: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(100000)
  seatsPurchased?: number;

  @IsOptional()
  @IsIn(SUBSCRIPTION_STATUSES)
  status?: (typeof SUBSCRIPTION_STATUSES)[number];

  @IsOptional()
  @IsDateString()
  trialEndsAt?: string | null;

  @IsOptional()
  @IsDateString()
  currentPeriodEnd?: string | null;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(200)
  @Matches(/^[^\p{C}]*$/u, { message: 'La nota tiene caracteres no válidos' })
  note?: string;
}
