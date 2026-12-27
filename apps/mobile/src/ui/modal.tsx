/**
 * Einziger Zugang zu `Modal` aus react-native (`app-modal.test.ts` in core prüft es). iOS zeigt ein Modal ohne
 * `supportedOrientations` nur hochkant: Auf dem quer gehaltenen iPhone lag es um 90° gedreht.
 *
 * Dazu merkt es sich, welches Modal oben liegt. Berührungen laufen im React-Baum auch durch ein Modal nach außen; Gesten
 * der Seite dahinter (`edge-back.tsx`) und eines Blatts darunter (`sheet.tsx`) müssen dann ruhen.
 */
import { createContext, useCallback, useContext, useEffect, useId } from 'react';
import { Modal, type ModalProps, Platform } from 'react-native';

const ORIENTATIONS: ModalProps['supportedOrientations'] = ['portrait', 'portrait-upside-down', 'landscape', 'landscape-left', 'landscape-right'];

const open: string[] = [];
const ModalId = createContext<string | null>(null);

export const modalOpen = () => open.length > 0;

/** Liegt das Modal, in dem dieser Baustein steht, zuoberst? */
export function useTopModal(): () => boolean {
  const id = useContext(ModalId);
  return useCallback(() => id !== null && open[open.length - 1] === id, [id]);
}

export function AppModal({ visible = true, children, ...props }: ModalProps) {
  const id = useId();
  useEffect(() => {
    if (!visible) return;
    open.push(id);
    return () => void open.splice(open.indexOf(id), 1);
  }, [visible, id]);
  return (
    <Modal {...props} {...(Platform.OS === 'ios' ? { supportedOrientations: ORIENTATIONS } : null)} visible={visible}>
      <ModalId.Provider value={id}>{children}</ModalId.Provider>
    </Modal>
  );
}
