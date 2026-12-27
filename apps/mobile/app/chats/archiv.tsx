/** Archivierte Unterhaltungen: am Handy eine Unterseite der Chats, zweispaltig stehen sie links in der Liste. */
import { useInSplit } from '../../src/ui/split';
import { ChatsList, Resting } from './index';

export default function ArchivedChats() {
  return useInSplit() ? <Resting /> : <ChatsList archive />;
}
