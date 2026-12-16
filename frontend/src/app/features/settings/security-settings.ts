import { DatePipe } from '@angular/common';
import { HttpErrorResponse } from '@angular/common/http';
import { Component, computed, inject, signal } from '@angular/core';
import { NonNullableFormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { AccountService, SecurityOverview, describeDevice } from '../../core/account.service';
import { AuthService, errorMessage } from '../../core/auth.service';
import { downloadJson, downloadRecoveryCodes } from '../../core/download';
import { passwordsMatch } from '../../core/validators';

@Component({
  selector: 'app-security-settings',
  imports: [ReactiveFormsModule, RouterLink, DatePipe],
  template: `
    <h2>Seguridad de la cuenta</h2>
    @if (message()) { <p class="ok">{{ message() }}</p> }
    @if (error()) { <p class="error">{{ error() }}</p> }

    <!-- 1. Modo sudo -->
    <section>
      <h3>Confirmar identidad</h3>
      @if (sudoActive()) {
        <p class="ok">✔ Identidad confirmada hasta las {{ data()?.sudoUntil | date: 'HH:mm' }}</p>
      } @else {
        <p><small>Para hacer cambios, confirma tu contraseña@if (data()?.mfaEnabled) { y un código de tu app}.</small></p>
        <form [formGroup]="reauthForm" (ngSubmit)="reauth()">
          <input formControlName="password" type="password" placeholder="Contraseña" autocomplete="current-password" />
          @if (data()?.mfaEnabled) {
            <input formControlName="code" inputmode="numeric" placeholder="Código de 6 dígitos" autocomplete="one-time-code" maxlength="6" />
          }
          <button type="submit" [disabled]="reauthForm.invalid || busy()">Confirmar</button>
        </form>
      }
    </section>

    @if (data() && !data()!.mfaEnabled) {
      <section>
        <h3>Verificación en dos pasos</h3>
        <p class="error">No está activada: tu cuenta solo está protegida con la contraseña.</p>
        <button type="button" [disabled]="!sudoActive() || busy()" (click)="enableMfa()">Activar verificación en dos pasos</button>
        @if (!sudoActive()) { <p><small>Primero confirma tu identidad (arriba).</small></p> }
      </section>
    }

    <!-- 2. Contraseña -->
    <section>
      <h3>Contraseña</h3>
      <form [formGroup]="passwordForm" (ngSubmit)="changePassword()">
        <input formControlName="currentPassword" type="password" placeholder="Contraseña actual" autocomplete="current-password" />
        <input formControlName="newPassword" type="password" placeholder="Contraseña nueva (mínimo 12 caracteres)" autocomplete="new-password" />
        <input formControlName="confirm" type="password" placeholder="Repite la contraseña nueva" autocomplete="new-password" />
        @if (passwordForm.hasError('mismatch') && passwordForm.controls.confirm.dirty) {
          <p class="error">Las contraseñas no coinciden.</p>
        }
        <button type="submit" [disabled]="passwordForm.invalid || !sudoActive() || busy()">Cambiar contraseña</button>
      </form>
      @if (!sudoActive()) { <p><small>Primero confirma tu identidad (arriba).</small></p> }
      <p><small>Por seguridad, se cerrarán tus otras sesiones y tendrás que confirmar tu identidad otra vez.</small></p>
    </section>

    @if (data()?.mfaEnabled) {
    <!-- 3. Códigos de recuperación -->
    <section>
      <h3>Códigos de recuperación</h3>
      <p>Te quedan <strong>{{ data()?.remainingRecoveryCodes }}</strong> de 10.</p>
      @if (newCodes().length) {
        <pre class="codes">{{ newCodes().join('\\n') }}</pre>
        <button type="button" class="secondary" (click)="download()">Descargar .txt</button>
      } @else {
        <button type="button" [disabled]="!sudoActive() || busy()" (click)="regenerateCodes()">Generar códigos nuevos</button>
        <p><small>Los códigos anteriores dejarán de servir.</small></p>
      }
    </section>

    <!-- 4. App autenticadora -->
    <section>
      <h3>App autenticadora</h3>
      @if (replace(); as r) {
        <img [src]="r.qrDataUrl" alt="Código QR de la nueva app" width="180" height="180" />
        <code class="key">{{ r.manualKey }}</code>
        <form [formGroup]="replaceForm" (ngSubmit)="confirmReplace()">
          <input formControlName="code" inputmode="numeric" placeholder="Código de la app NUEVA" autocomplete="one-time-code" maxlength="6" />
          <button type="submit" [disabled]="replaceForm.invalid || busy()">Confirmar cambio</button>
        </form>
      } @else {
        <button type="button" [disabled]="!sudoActive() || busy()" (click)="startReplace()">Cambiar de app (celular nuevo)</button>
        <p><small>Por seguridad, se cerrarán tus otras sesiones.</small></p>
      }
    </section>

    }

    <!-- 5. Sesiones -->
    <section>
      <h3>Sesiones activas</h3>
      <ul class="sessions">
        @for (s of data()?.sessions; track s.id) {
          <li>
            <div>
              <strong>{{ device(s.userAgent) }}</strong>
              <small>{{ s.ip ?? 'IP desconocida' }} · activa {{ s.lastSeenAt | date: 'dd/MM HH:mm' }}</small>
            </div>
            @if (s.current) {
              <span class="badge">Este dispositivo</span>
            } @else {
              <button type="button" class="small" [disabled]="busy()" (click)="revoke(s.id)">Cerrar</button>
            }
          </li>
        }
      </ul>
      @if (otherSessions() > 0) {
        <button type="button" class="secondary" [disabled]="busy()" (click)="revokeOthers()">Cerrar todas las demás ({{ otherSessions() }})</button>
      }
    </section>

    <!-- 6. Dispositivos conocidos -->
    <section>
      <h3>Dispositivos conocidos</h3>
      <p><small>Si alguien inicia sesión desde un navegador que no está en esta lista, te avisamos por correo. Olvidar uno no cierra su sesión: solo hará que su próximo inicio de sesión vuelva a avisarte.</small></p>
      <ul class="sessions">
        @for (d of data()?.devices; track d.id) {
          <li>
            <div>
              <strong>{{ device(d.userAgent) }}</strong>
              <small>{{ d.ip ?? 'IP desconocida' }} · último acceso {{ d.lastSeenAt | date: 'dd/MM/yyyy HH:mm' }} · desde {{ d.createdAt | date: 'dd/MM/yyyy' }}</small>
            </div>
            @if (d.current) {
              <span class="badge">Este dispositivo</span>
            } @else {
              <button type="button" class="small" [disabled]="busy()" (click)="forgetDevice(d.id)">Olvidar</button>
            }
          </li>
        } @empty {
          <li><small>Ninguno todavía.</small></li>
        }
      </ul>
      @if (otherDevices() > 0) {
        <button type="button" class="secondary" [disabled]="busy()" (click)="forgetOtherDevices()">Olvidar todos los demás ({{ otherDevices() }})</button>
      }
    </section>

    <!-- 7. Mis datos -->
    <section>
      <h3>Tus datos</h3>
      <p><small>Descarga una copia de todo lo que guardamos de tu cuenta: perfil, sesiones, dispositivos, organización, lecciones y actividad. Nunca incluye tu contraseña ni tu secreto de verificación.</small></p>
      <button type="button" class="secondary" [disabled]="!sudoActive() || busy()" (click)="exportData()">Descargar mis datos (.json)</button>
      @if (!sudoActive()) { <p><small>Primero confirma tu identidad (arriba).</small></p> }
    </section>

    <!-- 8. Eliminar la cuenta -->
    <section>
      <h3>Eliminar mi cuenta</h3>
      @if (!confirmDelete()) {
        <p><small>Borra tu cuenta y tus datos personales <strong>para siempre</strong>. No se puede deshacer. Si quieres conservar algo, descarga antes tus datos.</small></p>
        <button type="button" class="danger" [disabled]="!sudoActive() || busy()" (click)="confirmDelete.set(true)">Eliminar mi cuenta…</button>
      } @else {
        <p class="error">Se borrarán tu cuenta, tus sesiones, tus dispositivos, tu progreso y tu pertenencia a una organización. Te enviaremos un último correo de aviso.</p>
        <label>Escribe <strong>ELIMINAR</strong> para confirmar
          <input [value]="deleteWord()" (input)="deleteWord.set($any($event.target).value)" autocomplete="off" />
        </label>
        <button type="button" class="danger" [disabled]="deleteWord() !== 'ELIMINAR' || !sudoActive() || busy()" (click)="deleteAccount()">Eliminar definitivamente</button>
        <button type="button" class="secondary" (click)="confirmDelete.set(false); deleteWord.set('')">Cancelar</button>
      }
    </section>

    <p><a routerLink="/welcome">← Volver</a></p>
  `,
})
export class SecuritySettings {
  private readonly account = inject(AccountService);
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  private readonly fb = inject(NonNullableFormBuilder);

  protected readonly data = signal<SecurityOverview | null>(null);
  protected readonly newCodes = signal<string[]>([]);
  protected readonly replace = signal<{ qrDataUrl: string; manualKey: string } | null>(null);
  protected readonly busy = signal(false);
  protected readonly message = signal('');
  protected readonly error = signal('');

  protected readonly sudoActive = computed(() => {
    const until = this.data()?.sudoUntil;
    return !!until && new Date(until).getTime() > Date.now();
  });
  protected readonly otherSessions = computed(() => this.data()?.sessions.filter((s) => !s.current).length ?? 0);
  protected readonly otherDevices = computed(() => this.data()?.devices.filter((d) => !d.current).length ?? 0);
  protected readonly device = describeDevice;

  protected readonly reauthForm = this.fb.group({
    password: ['', Validators.required],
    code: ['', Validators.pattern(/^\d{6}$/)],
  });
  protected readonly passwordForm = this.fb.group(
    {
      currentPassword: ['', [Validators.required, Validators.maxLength(128)]],
      newPassword: ['', [Validators.required, Validators.minLength(12), Validators.maxLength(128)]],
      confirm: ['', Validators.required],
    },
    { validators: passwordsMatch },
  );
  protected readonly replaceForm = this.fb.group({ code: ['', [Validators.required, Validators.pattern(/^\d{6}$/)]] });

  constructor() {
    void this.reload();
  }

  async reauth() {
    const { password, code } = this.reauthForm.getRawValue();
    await this.run(async () => {
      await this.account.reauth(password, code);
      this.reauthForm.reset();
    });
  }

  async enableMfa() {
    await this.router.navigateByUrl('/mfa/setup');
  }

  async changePassword() {
    const { currentPassword, newPassword } = this.passwordForm.getRawValue();
    await this.run(async () => {
      const { closedSessions } = await this.account.changePassword(currentPassword, newPassword);
      this.passwordForm.reset();
      this.message.set(`Contraseña cambiada. Se cerraron ${closedSessions} sesiones.`);
    });
  }

  async regenerateCodes() {
    await this.run(async () => {
      this.newCodes.set((await this.account.regenerateRecoveryCodes()).recoveryCodes);
      this.message.set('Códigos nuevos generados. Guárdalos: no se volverán a mostrar.');
    });
  }

  download() {
    downloadRecoveryCodes(this.newCodes());
  }

  async startReplace() {
    await this.run(async () => {
      const res = await this.account.startReplaceMfa();
      this.replace.set({ ...res, manualKey: res.manualKey.match(/.{1,4}/g)!.join(' ') });
    });
  }

  async confirmReplace() {
    await this.run(async () => {
      const { closedSessions } = await this.account.confirmReplaceMfa(this.replaceForm.getRawValue().code);
      this.replace.set(null);
      this.replaceForm.reset();
      this.message.set(`App autenticadora cambiada. Se cerraron ${closedSessions} sesiones.`);
    });
  }

  async revoke(id: string) {
    await this.run(async () => {
      await this.account.revokeSession(id);
      this.message.set('Sesión cerrada.');
    });
  }

  async forgetDevice(id: string) {
    await this.run(async () => {
      await this.account.forgetDevice(id);
      this.message.set('Dispositivo olvidado: su próximo inicio de sesión te avisará.');
    });
  }

  async forgetOtherDevices() {
    await this.run(async () => {
      const { forgotten } = await this.account.forgetOtherDevices();
      this.message.set(`Se olvidaron ${forgotten} dispositivos.`);
    });
  }

  async revokeOthers() {
    await this.run(async () => {
      const { closedSessions } = await this.account.revokeOtherSessions();
      this.message.set(`Se cerraron ${closedSessions} sesiones.`);
    });
  }

  protected readonly confirmDelete = signal(false);
  protected readonly deleteWord = signal('');

  async exportData() {
    await this.run(async () => {
      const data = await this.account.exportData();
      downloadJson(data, `mis-datos-${data.generatedAt.slice(0, 10)}.json`);
      this.message.set('Listo: se descargó la copia de tus datos.');
    });
  }

  async deleteAccount() {
    this.busy.set(true);
    this.error.set('');
    try {
      await this.account.deleteAccount(this.deleteWord());
      this.auth.stage.set(null);
      await this.router.navigateByUrl('/login', { state: { message: 'Tu cuenta se eliminó. Te enviamos un último correo de confirmación.' } });
    } catch (e) {
      this.error.set(errorMessage(e));
      this.busy.set(false);
    }
  }

  /** Ejecuta una acción, muestra el error si falla y recarga el resumen. */
  private async run(action: () => Promise<void>) {
    this.busy.set(true);
    this.message.set('');
    this.error.set('');
    try {
      await action();
    } catch (e) {
      this.error.set(errorMessage(e));
      if (e instanceof HttpErrorResponse && e.status === 401) {
        // La sesión se cerró (por ejemplo, 5 confirmaciones fallidas): volver al login.
        this.auth.stage.set(null);
        await this.router.navigateByUrl('/login', { state: { message: this.error() } });
        return;
      }
    } finally {
      this.busy.set(false);
    }
    await this.reload();
  }

  private async reload() {
    try {
      this.data.set(await this.account.overview());
    } catch {
      await this.router.navigateByUrl('/login');
    }
  }
}
