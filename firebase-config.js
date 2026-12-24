// ============================================================
//  SYNC SETUP — paste your Firebase web app config here.
//  Firebase console → Project settings → General → Your apps → </> Web app
//  → "SDK setup and configuration" → Config. Copy the values in.
//  These values are not secret; your Firestore rules protect the data.
//  Leave apiKey as 'PASTE_HERE' to keep sync turned off.
// ============================================================
window.PFS_FIREBASE_CONFIG = {
  apiKey: 'AIzaSyA-tDI6hNQcl6uGlvXoiq8HF5dWC0_R2i4',
  authDomain: 'pathfinder-c72d2.firebaseapp.com',
  projectId: 'pathfinder-c72d2',
  storageBucket: 'pathfinder-c72d2.firebasestorage.app',
  messagingSenderId: '933285052882',
  appId: '1:933285052882:web:5f26dd5c9fe56857e4c80b',
  measurementId: 'G-BEHFZMGGSY',

  // Chronicle-sheet scanning (Gemini via Firebase AI Logic) — optional extras:
  // reCAPTCHA v3 *site* key for App Check. Leave as PASTE_HERE if App Check isn't enforced for AI Logic.
  recaptchaSiteKey: 'PASTE_HERE',
  geminiModel: 'gemini-3.6-flash'
};
