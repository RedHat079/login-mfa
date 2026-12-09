import { AbstractControl, ValidationErrors } from '@angular/forms';

/** La confirmación debe ser idéntica a la contraseña nueva (comodidad: la validación real es del servidor). */
export function passwordsMatch(group: AbstractControl): ValidationErrors | null {
  return group.get('newPassword')?.value === group.get('confirm')?.value ? null : { mismatch: true };
}
