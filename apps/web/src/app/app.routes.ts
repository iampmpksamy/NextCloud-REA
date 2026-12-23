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
    title: 'Home — 6DAiNAS Cloud',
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
    title: 'Account — 6DAiNAS Cloud',
    loadComponent: () =>
      import('./features/settings/account-settings.component').then(
        (m) => m.AccountSettingsComponent
      )
  },
  {
    path: 'settings/appearance',
    title: 'Appearance — 6DAiNAS Cloud',
    loadComponent: () =>
      import('./features/settings/appearance-settings.component').then(
        (m) => m.AppearanceSettingsComponent
      )
  },
  {
    path: 'settings/devices',
    title: 'Security and devices — 6DAiNAS Cloud',
    loadComponent: () => import('./features/settings/devices.component').then((m) => m.DevicesComponent)
  },
  {
    path: 'settings/diagnostics',
    title: 'Diagnostics — 6DAiNAS Cloud',
    loadComponent: () =>
      import('./features/diagnostics/diagnostics.component').then((m) => m.DiagnosticsComponent)
  },
  {
    path: 'settings/release',
    title: 'Release status — 6DAiNAS Cloud',
    loadComponent: () =>
      import('./features/roadmap/roadmap.component').then((m) => m.RoadmapComponent)
  },
  { path: 'settings', redirectTo: 'settings/account', pathMatch: 'full' },
  { path: 'diagnostics', redirectTo: 'settings/diagnostics' },
  { path: 'roadmap', redirectTo: 'settings/release' },
  { path: '**', redirectTo: 'welcome' }
];
