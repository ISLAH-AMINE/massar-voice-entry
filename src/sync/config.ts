/**
 * Firebase project used for sync (Realtime Database + anonymous sign-in).
 *
 * These values are not secret: Firebase web config is public by design. Access
 * is controlled by the database rules (see README), and all data is encrypted
 * on the device before it is sent (see crypto.ts).
 *
 * null = sync not set up yet (the 🔗 button explains it).
 */
export const firebaseConfig: Record<string, string> | null = null;
