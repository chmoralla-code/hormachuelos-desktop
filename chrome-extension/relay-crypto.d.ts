// Types for relay-crypto.js, which the app imports too (src/chrome-relay.ts).
export const MAX_AGE_MS: number;
export interface RelayIdentity {
  pub: string;
  privateKey: CryptoKey;
}
export interface StoredPair {
  privateKey: JsonWebKey;
  publicKey: JsonWebKey;
}
export function loadIdentity(stored: StoredPair | null | undefined, save: (pair: StoredPair) => unknown): Promise<RelayIdentity>;
export function pairCode(a: string, b: string): Promise<string>;
export interface Sealer {
  seal(peer: string, to: string, message: unknown): Promise<string>;
  open(peer: string, to: string, text: unknown, now?: number): Promise<unknown | null>;
}
export function makeSealer(identity: RelayIdentity): Sealer;
export interface Piece {
  key: string;
  n: number;
  of: number;
  data: string;
}
export function cut(text: string, size: number): Piece[];
export function makeJoiner(ttlMs?: number): { add(piece: Piece, now?: number): string | null; clear(): void };
