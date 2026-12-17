/**
 * Trivial module worker: proves that a Vite-bundled worker starts under the CSP, and that
 * WebAssembly compiles INSIDE a worker (that is where pdf.js decodes images).
 */
export type WorkerRequest =
  | { readonly id: number; readonly kind: 'ping'; readonly value: number }
  | { readonly id: number; readonly kind: 'wasm'; readonly url: string; readonly a: number; readonly b: number }
  | { readonly id: number; readonly kind: 'eval' };

export interface WorkerReply {
  readonly id: number;
  readonly ok: boolean;
  readonly value?: number;
  readonly error?: string;
}

const ctx = globalThis as unknown as {
  onmessage: ((event: MessageEvent<WorkerRequest>) => void) | null;
  postMessage(message: WorkerReply): void;
};

async function handle(msg: WorkerRequest): Promise<WorkerReply> {
  switch (msg.kind) {
    case 'ping':
      return { id: msg.id, ok: true, value: msg.value * 2 };
    case 'wasm': {
      const { instance } = await WebAssembly.instantiateStreaming(fetch(msg.url));
      const add = instance.exports.add as (a: number, b: number) => number;
      return { id: msg.id, ok: true, value: add(msg.a, msg.b) };
    }
    case 'eval': {
      // Must throw EvalError when the worker is governed by a CSP without 'unsafe-eval'.
      // eslint-disable-next-line @typescript-eslint/no-implied-eval -- deliberate: the CSP must block it
      const fn = new Function('return 6 * 7') as () => number;
      return { id: msg.id, ok: true, value: fn() };
    }
  }
}

ctx.onmessage = (event) => {
  const msg = event.data;
  handle(msg).then(
    (reply) => ctx.postMessage(reply),
    (err: unknown) => ctx.postMessage({ id: msg.id, ok: false, error: String(err) }),
  );
};
