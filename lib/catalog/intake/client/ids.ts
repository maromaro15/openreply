/** Random id of `n` characters from [a-z0-9] (matches the schema's clientId and sendId). */
export function randomId(n = 8, rng: () => number = Math.random): string {
  let out = "";
  while (out.length < n) out += Math.floor(rng() * 36).toString(36);
  return out;
}

/** 53-bit string hash (cyrb53), base 36. Not secret: only for keys and change detection. */
export function hashString(input: string, seed = 0): string {
  let h1 = 0xdeadbeef ^ seed;
  let h2 = 0x41c6ce57 ^ seed;
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}
