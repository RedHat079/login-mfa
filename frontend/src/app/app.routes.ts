import { Routes } from '@angular/router';
import { Status } from './features/status/status';

export const routes: Routes = [
  { path: '', component: Status },
  { path: '**', redirectTo: '' },
];
