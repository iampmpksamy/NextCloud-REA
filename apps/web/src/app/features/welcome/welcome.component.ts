import { Component, inject } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { DainasBrandMarkComponent, StatusBadgeComponent } from '@dainas/ui';
import { CloudStateService } from '../../core/cloud-state.service';

@Component({
  selector: 'app-welcome',
  standalone: true,
  imports: [RouterLink, DainasBrandMarkComponent, StatusBadgeComponent],
  template: `
    <div class="page-stack">
      <section class="surface-card hero-card">
        <div class="hero-top">
          <dainas-brand-mark />
          <div>
            <dainas-status-badge tone="accent" [dot]="true">Milestone 01 · v0.1.0</dainas-status-badge>
            <h1>6DAiNAS Cloud</h1>
            <p class="hero-tagline">Your Data. Your AI. Your Cloud.</p>
          </div>
        </div>

        <p class="hero-copy">
          Connect securely to any self-hosted Nextcloud instance to validate server capabilities,
          authenticate through Login Flow v2 or an App Password, and browse your files in read-only mode.
        </p>

        <div class="hero-actions">
          <a routerLink="/connect" class="btn btn-primary">Connect Self-Hosted Server</a>
          @if (state.isAuthenticated()) {
            <a routerLink="/files" class="btn btn-secondary">Open Files Explorer</a>
          } @else if (state.suggestedReferenceServerUrl()) {
            <button
              type="button"
              class="btn btn-secondary"
              (click)="useSuggestedReference()"
            >
              Suggest {{ state.suggestedReferenceServerUrl() }}
            </button>
          }
        </div>
      </section>

      <section class="card-grid" aria-label="Milestone 01 capabilities">
        <article class="surface-card">
          <h2>1. Server Discovery & Guard</h2>
          <p class="page-subtitle">
            Validates HTTPS certificates, inspects <code>/status.php</code> and OCS capabilities,
            and enforces SSRF destination controls before outbound calls.
          </p>
        </article>

        <article class="surface-card">
          <h2>2. Genuine Authentication</h2>
          <p class="page-subtitle">
            Supports Nextcloud Login Flow v2 browser approval and App Password sign-in stored
            encrypted behind an HTTP-only API session cookie.
          </p>
        </article>

        <article class="surface-card">
          <h2>3. Read-Only WebDAV Explorer</h2>
          <p class="page-subtitle">
            Lists real folders and files via SabreDAV <code>PROPFIND</code> with metadata
            inspection. Uploads and sharing arrive in Milestone 03.
          </p>
        </article>
      </section>
    </div>
  `,
  styles: [
    `
      .hero-card {
        display: flex;
        flex-direction: column;
        gap: 1rem;
      }
      .hero-top {
        display: flex;
        align-items: flex-start;
        gap: 0.9rem;
      }
      .hero-top h1 {
        margin: 0.35rem 0 0.15rem;
        font-size: clamp(1.5rem, 2.5vw, 2rem);
      }
      .hero-tagline {
        margin: 0;
        font-size: 0.95rem;
        font-weight: 600;
        color: var(--dainas-accent);
      }
      .hero-copy {
        margin: 0;
        max-width: 66ch;
        color: var(--dainas-text-secondary);
      }
      .hero-actions {
        display: flex;
        flex-wrap: wrap;
        gap: 0.65rem;
      }
      article h2 {
        margin: 0 0 0.4rem;
        font-size: 1rem;
      }
    `
  ]
})
export class WelcomeComponent {
  readonly state = inject(CloudStateService);
  private readonly router = inject(Router);

  useSuggestedReference(): void {
    this.state.configuredServerUrl.set(this.state.suggestedReferenceServerUrl());
    void this.router.navigateByUrl('/connect');
  }
}
