// Small deterministic generators for the gameplay contracts. No production RNG shared.
import { inspect } from 'node:util';

export function rng(seed) {
  let x = seed >>> 0;
  return () => {
    x = (Math.imul(1664525, x) + 1013904223) >>> 0;
    return x / 0x100000000;
  };
}

// Try contiguous deletions (including individual events) and shrink integer
// parameters. Callers with interdependent fields should use a domain reducer.
function* reduce(value) {
  if (Array.isArray(value)) {
    for (let k = value.length; k > 0; k = Math.floor(k / 2)) {
      for (let i = 0; i + k <= value.length; i++) yield [...value.slice(0, i), ...value.slice(i + k)];
    }
  } else if (Number.isSafeInteger(value) && value > 0) {
    yield 0;
    if (value > 1) yield Math.floor(value / 2);
  } else if (value && Object.getPrototypeOf(value) === Object.prototype) {
    for (const [key, field] of Object.entries(value)) {
      for (const reduced of reduce(field)) yield { ...value, [key]: reduced };
    }
  }
}

const signature = e => [e?.name, e?.code, e?.operator,
  e?.stack?.split('\n').find(line => line.includes('.mjs:'))?.trim()].join('|');

export async function property({ seed, samples, generate, check, shrink = reduce }) {
  const scale = Number(process.env.MJ_PROP_SCALE ?? 1);
  if (!Number.isSafeInteger(scale) || scale < 1 || !Number.isSafeInteger(samples) || samples < 1)
    throw new Error('MJ_PROP_SCALE and samples must be positive integers');
  // The decision-clock fixtures deliberately mock performance.now().
  const start = process.hrtime.bigint();
  for (let i = 0; i < samples * scale; i++) {
    const caseSeed = (seed + Math.imul(i, 0x9e3779b9)) >>> 0;
    let sample;
    try {
      sample = await generate(rng(caseSeed), i, caseSeed);
      await check(structuredClone(sample), i, caseSeed);
    } catch (error) {
      const seen = new Set([inspect(sample, { depth: null, maxArrayLength: null })]);
      let attempts = 0, cause = error;
      // Never replace the original failure by a different invalid-input error.
      search: while (attempts < 128 && sample !== undefined) {
        for (const next of shrink(structuredClone(sample))) {
          if (attempts >= 128) break search;
          attempts++;
          const id = inspect(next, { depth: null, maxArrayLength: null });
          if (seen.has(id)) continue;
          seen.add(id);
          try { await check(structuredClone(next), i, caseSeed); }
          catch (e) {
            if (signature(e) === signature(error)) {
              cause = e;
              sample = next;
              continue search;
            }
          }
        }
        break;
      }
      throw new Error(`seed=${seed} index=${i} caseSeed=${caseSeed} shrink=${attempts} minimal=${inspect(sample, { depth: null, maxArrayLength: null })}`, { cause });
    }
  }
  console.log(`property seed=${seed} samples=${samples * scale} ms=${(Number(process.hrtime.bigint() - start) / 1e6).toFixed(2)}`);
}
