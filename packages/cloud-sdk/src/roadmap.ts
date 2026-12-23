import type { RoadmapItem } from '@dainas/shared-types';

/** What the release page shows. Only finished work is called done. */
export const ROADMAP: readonly RoadmapItem[] = [
  { id: 'S1', title: 'Own server', status: 'done', summary: 'Files, people, workspaces and protected accounts, without any other server. For test files only.' },
  { id: 'S2', title: 'Safe files', status: 'planned', summary: 'Older versions, sharing with people and by link, backup and tested restore.' },
  { id: 'S3', title: 'Desktop sync', status: 'planned', summary: 'Windows and Linux apps that keep folders in step with this server.' },
  { id: 'S4', title: 'Phones and tablets', status: 'planned', summary: 'Android and iOS apps with camera backup and offline files.' },
  { id: 'S5', title: 'Work modules', status: 'planned', summary: 'Calendar, contacts, notes, tasks, documents, photos and mail.' },
  { id: 'S6', title: 'Talk', status: 'planned', summary: 'Messages, calls and meetings.' },
  { id: 'S7', title: 'Assistant', status: 'planned', summary: 'Answers from your files with sources, and actions only after you approve.' },
  { id: 'S8', title: 'Version 1.0', status: 'planned', summary: 'Security and accessibility review, signed packages, documentation.' }
];
