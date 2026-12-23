/**
 * Natives Modul für Mitteilungen: Schlüssel je Endpunkt, Entschlüsselung (RFC 8291) und Anzeige ohne JavaScript.
 * iOS entschlüsselt in der Notification Service Extension (ios/Extension), Android in `PushMessagingService`.
 */
import { requireNativeModule, type NativeModule } from 'expo';

export interface OpenRequest {
  host: string;
  url: string;
}

type PushCryptoEvents = {
  /** Android: Mitteilung angetippt, während die App läuft (iOS: expo-notifications). */
  onOpen(e: OpenRequest): void;
  /** Android: neues FCM-Token (iOS: expo-notifications). */
  onToken(e: { token: string }): void;
};

declare class PushCrypto extends NativeModule<PushCryptoEvents> {
  /** Build kann Mitteilungen: iOS mit Extension (nicht `CF_NATIVE_PUSH=0`), Android mit google-services.json. */
  isAvailable(): boolean;
  /** Umgebung bei Apple, zu der das Token gehört; auf Android immer `production`. */
  environment(): 'production' | 'sandbox';
  createKeys(endpointId: string, host: string, club: string): Promise<{ p256dh: string; auth: string }>;
  hasKeys(endpointId: string): Promise<boolean>;
  setClub(host: string, club: string): Promise<void>;
  /** Schlüssel, Zähler und angezeigte Mitteilungen des Vereins entfernen. */
  removeClub(host: string): Promise<void>;
  /** Ungelesenes eines Vereins; am Symbol steht die Summe aller (nur iOS). */
  setBadge(host: string, count: number): Promise<void>;
  /** Android: Ziel der Mitteilung, über die die App gestartet wurde, genau einmal. */
  takeOpen(): OpenRequest | null;
}

export default requireNativeModule<PushCrypto>('PushCrypto');
