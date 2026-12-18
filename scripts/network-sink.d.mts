export interface NetworkSink {
  readonly port: number;
  /** First line of every request that reached the sink, e.g. "CONNECT host:443 HTTP/1.1". */
  readonly attempts: string[];
  close(): Promise<void>;
}
export function startNetworkSink(): Promise<NetworkSink>;
