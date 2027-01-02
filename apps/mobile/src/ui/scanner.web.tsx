/** Im Browser und in der Desktop-App gibt es keinen Scanner: Dort wird eingegeben oder eingefügt. */
import type { ReactNode } from 'react';

export interface ScanButtonProps<T> {
  testID: string;
  /** Was der Code ist; `wrong` sagt, warum er hier nicht passt, und der Scanner sucht weiter */
  read: (data: string) => { found: T } | { wrong: string };
  onScan: (found: T) => void;
  disabled?: boolean;
  kind?: 'primary' | 'secondary';
}
export const CAN_SCAN: boolean = false;
export function ScanButton<T>(_props: ScanButtonProps<T>): ReactNode {
  return null;
}
