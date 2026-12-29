import { afficherCommun } from './popup-commun.js';

afficherCommun().catch((e) => console.warn('[NoteVault] fenêtre :', e?.message));
