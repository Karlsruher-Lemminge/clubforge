/** `Modal` aus react-native nur in `ui/modal.tsx`: Ohne `supportedOrientations` liegt der Dialog auf dem quer gehaltenen iPhone gedreht. */
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import { expect, it } from 'vitest';

const APP = fileURLToPath(new URL('../../../apps/mobile/', import.meta.url));
const ALLOWED = join('src', 'ui', 'modal.tsx');
const importsModal = (source: string) => [...source.matchAll(/import\s*\{([^}]*)\}\s*from\s*'react-native'/g)].some((m) => /(^|[\s,])Modal\b/.test(m[1]));

it('erkennt den Import auch mehrzeilig', () => {
  expect(importsModal("import {\n  Animated,\n  Modal,\n} from 'react-native';")).toBe(true);
  expect(importsModal("import { type ModalProps, View } from 'react-native';")).toBe(false);
});

it('Dialoge und Blätter gehen über AppModal', () => {
  const files = ['app', 'src'].flatMap((dir) =>
    readdirSync(join(APP, dir), { recursive: true, encoding: 'utf8' })
      .filter((f) => /\.tsx?$/.test(f))
      .map((f) => join(APP, dir, f)),
  );
  expect(files.length).toBeGreaterThan(100);
  const direct = files.filter((f) => importsModal(readFileSync(f, 'utf8'))).map((f) => relative(APP, f));
  expect(direct).toEqual([ALLOWED]);
});
