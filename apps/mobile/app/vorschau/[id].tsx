/** Terminvorschau einer anderen Gruppe (Migration 0032): Titel, Zeit, Gruppe und Beitreten, ohne Ort und Details. */
import { useLocalSearchParams } from 'expo-router';

import { PreviewScreen } from '../../src/ui/event-preview';

export default function PreviewRoute() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return <PreviewScreen id={id} />;
}
