import { plain } from '../core/identify.ts';

const GENERIC = new Set(('black cyber christmas new all any every select selected orders your the this our first checkout monthly yearly annual premium pro plus december november january monday friday ' +
  'show get use code codes web ios android').split(' '));
/** True when the words after "at", "from" and so on name a different shop. */
export function namesOtherShop(around: string, brand: string): boolean {
  const names = [...around.matchAll(/\b(?:on|at|from|with|to|bij|bei|chez)\s+([A-Z][A-Za-z0-9.&]{2,})/g)].map((m) => m[1]).filter((n) => !GENERIC.has(n.toLowerCase()) && n !== n.toUpperCase());
  const wanted = plain(brand);
  return names.length > 0 && !names.some((n) => plain(n).includes(wanted) || wanted.includes(plain(n)));
}
