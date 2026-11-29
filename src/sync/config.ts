/**
 * Firebase project used for sync (Realtime Database + anonymous sign-in).
 *
 * These values are not secret: Firebase web config is public by design. Access
 * is controlled by the database rules (see README), and all data is encrypted
 * on the device before it is sent (see crypto.ts).
 *
 * null = sync not set up yet (the 🔗 button explains it).
 */
export const firebaseConfig: Record<string, string> | null = {
  apiKey: 'AIzaSyB9p4XE-FgECe1qc2ySedFnQCfGpm-taIA',
  authDomain: 'massar-voice.firebaseapp.com',
  databaseURL: 'https://massar-voice-default-rtdb.firebaseio.com',
  projectId: 'massar-voice',
  storageBucket: 'massar-voice.firebasestorage.app',
  messagingSenderId: '630804382509',
  appId: '1:630804382509:web:2965b5afd1a75c71e709a4',
};
