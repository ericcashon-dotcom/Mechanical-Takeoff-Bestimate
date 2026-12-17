/// <reference types="vite/client" />
import type { PtApi } from '../../shared/api';
import type { SpikeApi } from './spike';

declare global {
  interface Window {
    /** Exposed by the preload script. Absent when the page runs in a plain browser. */
    readonly pt: PtApi;
    /** Test and benchmark hooks of this spike. */
    __spike: SpikeApi;
  }
}
