/** Mitglieder ab Tablet-Breite zweispaltig: links das Verzeichnis, rechts das Profil (SPEC-darstellung § 1.1). */
import { SplitLayout } from '../../src/ui/split';
import { Directory } from './index';

export default function DirectoryLayout() {
  return <SplitLayout testID="directory-split" list={<Directory />} />;
}
