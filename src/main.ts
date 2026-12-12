export * from './sim/rng';
export * from './sim/strategic/index';
export * as tactical from './sim/tactical/index';

import { mountGameApp } from './ui/gameApp';

if (typeof document !== 'undefined' && document.getElementById('app-root')) {
  mountGameApp();
}
