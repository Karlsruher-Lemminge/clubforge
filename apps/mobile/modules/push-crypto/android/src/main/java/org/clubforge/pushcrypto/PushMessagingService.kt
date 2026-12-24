package org.clubforge.pushcrypto

import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage

/** Steht im Manifest der App (Config-Plugin `with-native-push`), an der Stelle des Dienstes von expo-notifications. */
class PushMessagingService : FirebaseMessagingService() {
  override fun onMessageReceived(message: RemoteMessage) = PushNotifier(this).show(message.data)

  override fun onNewToken(token: String) {
    PushCryptoModule.active?.tokenChanged(token) // läuft die App nicht, meldet sie das Token beim nächsten Start
  }
}
