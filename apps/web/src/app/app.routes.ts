import { Routes } from '@angular/router';

export const routes: Routes = [
  { path: '', redirectTo: 'welcome', pathMatch: 'full' },
  {
    path: 'welcome',
    title: 'Welcome — 6DAiNAS Cloud',
    loadComponent: () =>
      import('./features/welcome/welcome.component').then((m) => m.WelcomeComponent)
  },
  {
    path: 'connect',
    title: 'Connect Server — 6DAiNAS Cloud',
    loadComponent: () =>
      import('./features/connect/connect.component').then((m) => m.ConnectComponent)
  },
  {
    path: 'server-status',
    title: 'Server Status — 6DAiNAS Cloud',
    loadComponent: () =>
      import('./features/connect/server-status.component').then((m) => m.ServerStatusComponent)
  },
  {
    path: 'auth',
    title: 'Sign In — 6DAiNAS Cloud',
    loadComponent: () => import('./features/auth/auth.component').then((m) => m.AuthComponent)
  },
  {
    path: 'dashboard',
    title: 'Dashboard — 6DAiNAS Cloud',
    loadComponent: () =>
      import('./features/dashboard/dashboard.component').then((m) => m.DashboardComponent)
  },
  {
    path: 'files',
    title: 'Files Explorer — 6DAiNAS Cloud',
    loadComponent: () => import('./features/files/files.component').then((m) => m.FilesComponent)
  },
  {
    path: 'files/details',
    title: 'File Details — 6DAiNAS Cloud',
    loadComponent: () => import('./features/files/files.component').then((m) => m.FilesComponent)
  },
  {
    path: 'settings/account',
    title: 'Account Settings — 6DAiNAS Cloud',
    loadComponent: () =>
      import('./features/settings/account-settings.component').then(
        (m) => m.AccountSettingsComponent
      )
  },
  {
    path: 'settings/appearance',
    title: 'Theme & Appearance — 6DAiNAS Cloud',
    loadComponent: () =>
      import('./features/settings/appearance-settings.component').then(
        (m) => m.AppearanceSettingsComponent
      )
  },
  {
    path: 'diagnostics',
    title: 'Connection Diagnostics — 6DAiNAS Cloud',
    loadComponent: () =>
      import('./features/diagnostics/diagnostics.component').then((m) => m.DiagnosticsComponent)
  },
  {
    path: 'roadmap',
    title: 'Roadmap — 6DAiNAS Cloud',
    loadComponent: () =>
      import('./features/roadmap/roadmap.component').then((m) => m.RoadmapComponent)
  },
  { path: '**', redirectTo: 'welcome' }
];
