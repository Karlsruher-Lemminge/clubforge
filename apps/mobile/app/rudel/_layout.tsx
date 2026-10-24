/** Gruppen ab Tablet-Breite zweispaltig: links die Liste, rechts die Gruppe (SPEC-darstellung § 1.1). */
import { SplitLayout } from '../../src/ui/split';
import { RudelList } from './index';

export default function RudelLayout() {
  return <SplitLayout testID="rudel-split" list={<RudelList />} />;
}
