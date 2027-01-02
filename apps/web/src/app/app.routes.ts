import { inject } from '@angular/core';
import { type CanActivateFn, Router, type Routes } from '@angular/router';
import { CloudStateService } from './core/cloud-state.service';
import type { ComposeComponent } from './features/mail/compose.component';
import type { OfficeComponent } from './features/office/office.component';
import type { ContactsComponent } from './features/contacts/contacts.component';

/** Sends people to the page that fits: set up, sign in, or where they wanted to go. */
const signedIn: CanActivateFn = async (_route, target) => {
  const router = inject(Router);
  const who = await inject(CloudStateService).whoIsThere();
  if (who === 'signed-in') return true;
  if (who === 'restored') return router.createUrlTree(['/setup/restore']);
  return who === 'setup'
    ? router.createUrlTree(['/setup'])
    : router.createUrlTree(['/sign-in'], target.url === '/' ? {} : { queryParams: { next: target.url } });
};
const notSignedIn =
  (page: 'setup' | 'signed-out'): CanActivateFn =>
  async () => {
    const router = inject(Router);
    const who = await inject(CloudStateService).whoIsThere();
    if (who === page) return true;
    if (who === 'restored') return router.createUrlTree(['/setup/restore']);
    return router.createUrlTree([who === 'signed-in' ? '/home' : who === 'setup' ? '/setup' : '/sign-in']);
  };
const adminOnly: CanActivateFn = () => inject(CloudStateService).isAdmin() || inject(Router).createUrlTree(['/home']);

const title = (page: string) => `${page} · 6DAiNAS Cloud`;

export const routes: Routes = [
  {
    path: 'setup',
    title: title('Set up'),
    canActivate: [notSignedIn('setup')],
    loadComponent: () => import('./features/start/setup.component').then((m) => m.SetupComponent)
  },
  {
    path: 'setup/restore',
    title: title('Restore from a backup'),
    canActivate: [
      async () => ['setup', 'restored'].includes(await inject(CloudStateService).whoIsThere()) || inject(Router).createUrlTree(['/home'])
    ],
    loadComponent: () => import('./features/start/restore.component').then((m) => m.RestoreComponent)
  },
  {
    path: 'sign-in',
    title: title('Sign in'),
    canActivate: [notSignedIn('signed-out')],
    loadComponent: () => import('./features/start/sign-in.component').then((m) => m.SignInComponent)
  },
  {
    path: 'sign-in/forgotten',
    title: title('Forgotten password'),
    loadComponent: () => import('./features/start/forgotten.component').then((m) => m.ForgottenComponent)
  },
  {
    // Also while somebody is signed in: the link may be for another account
    path: 'sign-in/new-password',
    title: title('New password'),
    loadComponent: () => import('./features/start/new-password.component').then((m) => m.NewPasswordComponent)
  },
  {
    // For everybody who has the link, also while somebody is signed in
    path: 's/:token',
    title: title('Shared with you'),
    loadComponent: () => import('./features/start/public-link.component').then((m) => m.PublicLinkComponent)
  },
  {
    path: '',
    canActivate: [signedIn],
    children: [
      { path: '', pathMatch: 'full', redirectTo: 'home' },
      { path: 'add-account', title: title('Add account'), data: { adding: true }, loadComponent: () => import('./features/start/sign-in.component').then((m) => m.SignInComponent) },
      { path: 'diagnostics', title: title('Connection check'), loadComponent: () => import('./features/settings/connection-check.component').then((m) => m.ConnectionCheckComponent) },
      { path: 'home', title: title('Home'), loadComponent: () => import('./features/home/home.component').then((m) => m.HomeComponent) },
      { path: 'files', title: title('Files'), loadComponent: () => import('./features/files/files.component').then((m) => m.FilesComponent) },
      { path: 'files/conflicts', title: title('Files with two versions'), loadComponent: () => import('./features/files/conflicts.component').then((m) => m.ConflictsComponent) },
      { path: 'files/conflicts/:id', title: title('Choose a version'), loadComponent: () => import('./features/files/conflict.component').then((m) => m.ConflictComponent) },
      { path: 'files/:folder', title: title('Files'), loadComponent: () => import('./features/files/files.component').then((m) => m.FilesComponent) },
      { path: 'item/:id', title: title('Files'), loadComponent: () => import('./features/files/item.component').then((m) => m.ItemComponent) },
      { path: 'shared', title: title('Shared'), loadComponent: () => import('./features/files/shared.component').then((m) => m.SharedComponent) },
      { path: 'shared/:folder', title: title('Shared'), data: { shared: true }, loadComponent: () => import('./features/files/files.component').then((m) => m.FilesComponent) },
      { path: 'favourites', title: title('Favourites and tags'), loadComponent: () => import('./features/files/favourites.component').then((m) => m.FavouritesComponent) },
      { path: 'search', title: title('Search'), loadComponent: () => import('./features/files/search.component').then((m) => m.SearchComponent) },
      { path: 'trash', title: title('Trash'), loadComponent: () => import('./features/files/trash.component').then((m) => m.TrashComponent) },
      { path: 'activity', title: title('Activity'), loadComponent: () => import('./features/library/activity.component').then((m) => m.ActivityComponent) },
      { path: 'photos', title: title('Photos'), loadComponent: () => import('./features/library/photos.component').then((m) => m.PhotosComponent) },
      { path: 'media', title: title('Media'), loadComponent: () => import('./features/library/media.component').then((m) => m.MediaComponent) },
      { path: 'media/:id', title: title('Player'), loadComponent: () => import('./features/library/player.component').then((m) => m.PlayerComponent) },
      { path: 'calendar', title: title('Calendar'), loadComponent: () => import('./features/calendar/calendar.component').then((m) => m.CalendarComponent) },
      { path: 'contacts', title: title('Contacts'), runGuardsAndResolvers: 'paramsOrQueryParamsChange', canDeactivate: [(page: ContactsComponent) => page.mayLeave()], loadComponent: () => import('./features/contacts/contacts.component').then((m) => m.ContactsComponent) },
      {
        path: 'mail',
        title: title('Mail'),
        loadComponent: () => import('./features/mail/mail.component').then((m) => m.MailComponent),
        // Lies over the list, so the list stays as it is
        children: [{ path: 'new', title: title('New message'), canDeactivate: [(page: ComposeComponent) => page.mayLeave()], loadComponent: () => import('./features/mail/compose.component').then((m) => m.ComposeComponent) }]
      },
      { path: 'office/:id', title: title('Document'), canDeactivate: [(page: OfficeComponent) => page.mayLeave()], loadComponent: () => import('./features/office/office.component').then((m) => m.OfficeComponent) },
      { path: 'notes', title: title('Notes'), loadComponent: () => import('./features/notes/notes.component').then((m) => m.NotesComponent) },
      { path: 'tasks', title: title('Tasks'), loadComponent: () => import('./features/calendar/tasks.component').then((m) => m.TasksComponent) },
      { path: 'talk/:id/call', title: title('Call'), loadComponent: () => import('./features/talk/call.component').then((m) => m.CallComponent) },
      {
        path: 'talk',
        title: title('Talk'),
        loadComponent: () => import('./features/talk/talk.component').then((m) => m.TalkComponent),
        // Beside the list, which stays as it is
        children: [{ path: ':id', title: title('Talk'), loadComponent: () => import('./features/talk/conversation.component').then((m) => m.ConversationComponent) }]
      },
      { path: 'boards', title: title('Boards'), loadComponent: () => import('./features/boards/boards.component').then((m) => m.BoardsComponent) },
      { path: 'boards/:id', title: title('Board'), loadComponent: () => import('./features/boards/board.component').then((m) => m.BoardComponent) },
      { path: 'w/:space/files', title: title('Files'), loadComponent: () => import('./features/files/files.component').then((m) => m.FilesComponent) },
      { path: 'w/:space/files/:folder', title: title('Files'), loadComponent: () => import('./features/files/files.component').then((m) => m.FilesComponent) },
      { path: 'w/:space/trash', title: title('Trash'), loadComponent: () => import('./features/files/trash.component').then((m) => m.TrashComponent) },
      { path: 'link', title: title('Connect a device'), loadComponent: () => import('./features/start/link-device.component').then((m) => m.LinkDeviceComponent) },
      { path: 'settings', pathMatch: 'full', redirectTo: 'settings/account' },
      { path: 'settings/account', title: title('Account'), loadComponent: () => import('./features/settings/account-settings.component').then((m) => m.AccountSettingsComponent) },
      { path: 'settings/account/mail', title: title('Mail address'), loadComponent: () => import('./features/settings/email.component').then((m) => m.EmailComponent) },
      { path: 'settings/security/second-factor', title: title('Second factor'), loadComponent: () => import('./features/settings/second-factor.component').then((m) => m.SecondFactorComponent) },
      { path: 'settings/security/passkeys', title: title('Passkeys'), loadComponent: () => import('./features/settings/passkeys.component').then((m) => m.PasskeysComponent) },
      { path: 'settings/appearance', title: title('Appearance'), loadComponent: () => import('./features/settings/appearance-settings.component').then((m) => m.AppearanceSettingsComponent) },
      { path: 'settings/notifications', title: title('Notifications'), loadComponent: () => import('./features/settings/notification-settings.component').then((m) => m.NotificationSettingsComponent) },
      { path: 'settings/devices', title: title('Security and devices'), loadComponent: () => import('./features/settings/devices.component').then((m) => m.DevicesComponent) },
      { path: 'settings/apps', title: title('Other apps'), loadComponent: () => import('./features/settings/apps.component').then((m) => m.AppsComponent) },
      { path: 'settings/mail', title: title('Mailboxes'), loadComponent: () => import('./features/mail/mailboxes.component').then((m) => m.MailboxesComponent) },
      { path: 'settings/workspaces', title: title('Workspaces'), loadComponent: () => import('./features/workspaces/workspaces.component').then((m) => m.WorkspacesComponent) },
      { path: 'settings/workspaces/:id', title: title('Workspace'), loadComponent: () => import('./features/workspaces/workspace.component').then((m) => m.WorkspaceComponent) },
      { path: 'settings/release', title: title('Release status'), loadComponent: () => import('./features/settings/release.component').then((m) => m.ReleaseComponent) },
      { path: 'admin', pathMatch: 'full', redirectTo: 'admin/people' },
      { path: 'admin/people', title: title('People'), canActivate: [adminOnly], loadComponent: () => import('./features/admin/people.component').then((m) => m.PeopleComponent) },
      { path: 'admin/people/:id', title: title('Person'), canActivate: [adminOnly], loadComponent: () => import('./features/admin/person.component').then((m) => m.PersonComponent) },
      { path: 'admin/setup', title: title('Set up your server'), canActivate: [adminOnly], loadComponent: () => import('./features/admin/setup-steps.component').then((m) => m.SetupStepsComponent) },
      { path: 'admin/workspaces', title: title('Workspaces'), canActivate: [adminOnly], loadComponent: () => import('./features/admin/workspaces.component').then((m) => m.AdminWorkspacesComponent) },
      { path: 'admin/mail', title: title('Outgoing mail'), canActivate: [adminOnly], loadComponent: () => import('./features/admin/mail.component').then((m) => m.MailComponent) },
      { path: 'admin/server', title: title('Server'), canActivate: [adminOnly], loadComponent: () => import('./features/admin/server.component').then((m) => m.ServerComponent) },
      { path: 'admin/backup', title: title('Backup'), canActivate: [adminOnly], loadComponent: () => import('./features/admin/backup.component').then((m) => m.BackupComponent) },
      { path: 'admin/backup/settings', title: title('Backup storage and recovery key'), canActivate: [adminOnly], loadComponent: () => import('./features/admin/backup-settings.component').then((m) => m.BackupSettingsComponent) },
      { path: 'admin/backup/restores/:id', title: title('Restored copy'), canActivate: [adminOnly], loadComponent: () => import('./features/admin/copy.component').then((m) => m.CopyComponent) },
      { path: 'admin/sharing', title: title('Sharing'), canActivate: [adminOnly], loadComponent: () => import('./features/admin/sharing.component').then((m) => m.SharingComponent) },
      { path: 'admin/audit', title: title('Audit log'), canActivate: [adminOnly], loadComponent: () => import('./features/admin/audit.component').then((m) => m.AuditComponent) }
    ]
  },
  { path: '**', redirectTo: 'home' }
];
