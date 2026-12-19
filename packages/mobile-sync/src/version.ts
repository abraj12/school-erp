const parse = (v: string) => {
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(v.trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
};

/** False only when both versions are clear and the app is older than the school allows. */
export function isSupportedVersion(current: string, minimum: string): boolean {
  const a = parse(current);
  const b = parse(minimum);
  if (!a || !b) return true;
  for (let i = 0; i < 3; i++) if (a[i]! !== b[i]!) return a[i]! > b[i]!;
  return true;
}
