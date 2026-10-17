/** Push in der nativen App kommt mit dem Gateway (APNs/FCM), nicht in diesem Stand; hier nur der Platzhalter. */
import { msg, MsgError } from '@clubforge/core';

import type { AuthClient } from './auth/types';
import type { PushDevice, PushSupport } from './push-types';

export type { PushDevice, PushSupport };

export const pushSupport = (): PushSupport => 'unsupported';
export const notificationPermission = (): 'default' | 'denied' | 'granted' => 'default';
export const thisBrowserEndpoint = async (): Promise<string | null> => null;
export async function enablePush(_auth: AuthClient): Promise<void> {
  throw new MsgError(msg('profile.devices.nativeUnavailable'));
}
export async function disablePush(_auth: AuthClient, _devices: PushDevice[]): Promise<void> {}
export async function leavePush(_auth: AuthClient): Promise<void> {}
export const listDevices = async (auth: AuthClient): Promise<PushDevice[]> => auth.apiGet<PushDevice[]>('/api/v1/me/push-subscriptions');
export const removeDevice = async (auth: AuthClient, id: string): Promise<void> => {
  await auth.apiSend('DELETE', `/api/v1/me/push-subscriptions/${id}`);
};
export const listenForOpen = (_onUrl: (url: string) => void): (() => void) => () => {};
