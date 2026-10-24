/** Chats ab Tablet-Breite zweispaltig: links die Liste, rechts die Unterhaltung (SPEC-darstellung § 1.1). */
import { SplitLayout } from '../../src/ui/split';
import { ChatsList } from './index';

export default function ChatsLayout() {
  return <SplitLayout testID="chats-split" list={<ChatsList />} />;
}
