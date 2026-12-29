import { createNotification } from './createNotification';
import type { CreateNotificationInput } from './notificationTypes';
import { shouldNotify } from './preferences';

// Bulk inserts and individual writes use the same transactional delivery queue.
export async function notifyUser(input: CreateNotificationInput) {
  if (input.userId) {
    const prefs = await shouldNotify(input.userId, input.type || 'INFO');
    if (!prefs.inApp && !prefs.push) return null;
  }
  return createNotification(input);
}
