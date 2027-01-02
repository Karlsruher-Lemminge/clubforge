import { Wipes } from '@clubforge/core';

import { deleteDatabase } from './files';
import { openDatabase } from './powersync';
import { fileLock, wipeMarks } from './wipe-marks';

/** Löschen der lokalen Daten, eine Stelle für alle Vereine: beim Start (`ClubProvider`), beim Abmelden und vor dem Öffnen. */
export const wipes = new Wipes(wipeMarks, openDatabase, fileLock, deleteDatabase);
