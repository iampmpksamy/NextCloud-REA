/** Held while a backup copies. Deleting content for good waits meanwhile. Ends by itself when the process dies. */
export const BACKUP_LOCK = 620_114_005;
/** One backup, or one removal of backups, at a time. */
export const BACKUP_RUNNING = 620_114_007;
