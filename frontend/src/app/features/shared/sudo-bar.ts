import { DatePipe } from '@angular/common';
import { Component, inject, signal } from '@angular/core';
import { NonNullableFormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { AccountService } from '../../core/account.service';
import { errorMessage } from '../../core/auth.service';

/**
 * "Confirmar identidad" (modo sudo): las acciones que modifican algo exigen contraseña y código recientes.
 * Es solo la interfaz; el servidor es quien exige la confirmación en cada acción.
 */
@Component({
  selector: 'app-sudo-bar',
  imports: [ReactiveFormsModule, DatePipe],
  template: `
    <section>
      <h3>Confirmar identidad</h3>
      @if (active()) {
        <p class="ok">✔ Confirmada hasta las {{ until() | date: 'HH:mm' }}</p>
      } @else {
        <p><small>Para cambiar algo hay que confirmar tu contraseña (y el código, si activaste la verificación en dos pasos). Dura 5 minutos.</small></p>
        @if (error()) { <p class="error">{{ error() }}</p> }
        <form [formGroup]="form" (ngSubmit)="confirm()">
          <input formControlName="password" type="password" placeholder="Contraseña" autocomplete="current-password" />
          <input formControlName="code" inputmode="numeric" placeholder="Código de 6 dígitos" autocomplete="one-time-code" maxlength="6" />
          <button type="submit" [disabled]="form.invalid || busy()">Confirmar</button>
        </form>
      }
    </section>
  `,
})
export class SudoBar {
  private readonly account = inject(AccountService);
  private readonly fb = inject(NonNullableFormBuilder);

  protected readonly until = signal<string | null>(null);
  protected readonly busy = signal(false);
  protected readonly error = signal('');
  protected readonly form = this.fb.group({
    password: ['', Validators.required],
    code: ['', Validators.pattern(/^\d{6}$/)], // vacío si la cuenta no tiene MFA
  });

  constructor() {
    void this.refresh();
  }

  protected active() {
    const until = this.until();
    return !!until && new Date(until).getTime() > Date.now();
  }

  /** Vuelve a preguntar al servidor (la página lo llama cuando una acción responde "confirma tu identidad"). */
  async refresh() {
    try {
      this.until.set((await this.account.overview()).sudoUntil);
    } catch {
      this.until.set(null);
    }
  }

  protected async confirm() {
    this.busy.set(true);
    this.error.set('');
    try {
      const { password, code } = this.form.getRawValue();
      this.until.set((await this.account.reauth(password, code)).sudoUntil);
      this.form.reset();
    } catch (e) {
      this.error.set(errorMessage(e));
    } finally {
      this.busy.set(false);
    }
  }
}
