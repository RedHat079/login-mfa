import { Component } from '@angular/core';
import { RouterOutlet } from '@angular/router';

// Componente raíz: solo el marco centrado; cada pantalla se carga en <router-outlet>.
@Component({
  selector: 'app-root',
  imports: [RouterOutlet],
  templateUrl: './app.html',
})
export class App {}
