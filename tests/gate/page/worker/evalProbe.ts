/**
 * Tries `eval` and `new Function` where it runs and says what happened. Under the program's
 * policy both must throw an EvalError (docs/ARCHITECTURE.md section 15). Used on the page,
 * in the raster worker and in the nested parse worker.
 */
export interface EvalProbe {
  /** "EvalError" when blocked; "ran" when the code was evaluated. */
  readonly eval: string;
  readonly newFunction: string;
}

export function probeEval(): EvalProbe {
  const attempt = (run: () => unknown): string => {
    try {
      return run() === 42 ? 'ran' : 'ran with a wrong result';
    } catch (err) {
      return err instanceof Error ? err.name : String(err);
    }
  };
  return {
    // Indirect eval, so that no bundler can fold it away.
    eval: attempt(() => (0, eval)('40 + 2') as unknown),
    // eslint-disable-next-line @typescript-eslint/no-implied-eval, @typescript-eslint/no-unsafe-call -- the probe itself
    newFunction: attempt(() => new Function('return 40 + 2')() as unknown),
  };
}
