/**
 * Notification categories. Everything always lands in the in-app inbox; each person chooses per
 * category whether they also get an email (users.notification_prefs, null = these defaults).
 */
export const NOTIFICATION_CATEGORIES = ['approvals', 'sharing', 'permissions', 'documents'] as const;
export type NotificationCategory = (typeof NOTIFICATION_CATEGORIES)[number];

export const EMAIL_DEFAULTS: Record<NotificationCategory, boolean> = {
  approvals: true,
  sharing: true,
  permissions: true,
  // Uploads, edits and deletions in places you follow can be frequent: in-app only unless asked.
  documents: false,
};

/** Type prefixes per category, e.g. `approval.requested` → approvals. */
const PREFIX: Record<NotificationCategory, string> = {
  approvals: 'approval.',
  sharing: 'share.',
  permissions: 'permission.',
  documents: 'document.',
};

export function categoryOf(type: string): NotificationCategory {
  for (const c of NOTIFICATION_CATEGORIES) if (type.startsWith(PREFIX[c])) return c;
  return 'documents';
}

export const typePrefix = (c: NotificationCategory) => PREFIX[c];

export type EmailPrefs = Record<NotificationCategory, boolean>;

export function emailPrefs(stored: unknown): EmailPrefs {
  const raw = (typeof stored === 'string' ? safeParse(stored) : stored) as {
    email?: Partial<EmailPrefs>;
  } | null;
  const out = { ...EMAIL_DEFAULTS };
  for (const c of NOTIFICATION_CATEGORIES) {
    const v = raw?.email?.[c];
    if (typeof v === 'boolean') out[c] = v;
  }
  return out;
}

function safeParse(s: string): unknown {
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
}
