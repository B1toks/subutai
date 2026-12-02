import { initializeApp } from 'firebase/app';
import { getAuth } from 'firebase/auth';
import { getFirestore } from 'firebase/firestore';
import { startAppCheck } from './appCheck';

const firebaseConfig = {
  apiKey: 'AIzaSyAbqverdzFCHOpJeoN8WI3_5CWUNWV6mhk',
  authDomain: 'subutai-chess.firebaseapp.com',
  projectId: 'subutai-chess',
  storageBucket: 'subutai-chess.firebasestorage.app',
  messagingSenderId: '1096425837150',
  appId: '1:1096425837150:web:012368d3b1d7583edc1acf',
};

export const app = initializeApp(firebaseConfig);
// Before Auth and Firestore send anything (see appCheck.ts). A Node script
// (scripts/test-*.ts under tsx) loads this file outside Vite, with no
// import.meta.env: App Check stays off there. In a Vite build the check
// is a literal and folds away.
if (import.meta.env) startAppCheck(app, import.meta.env);
export const auth = getAuth(app);
export const db = getFirestore(app);
