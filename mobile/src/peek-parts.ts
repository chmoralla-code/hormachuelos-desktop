// Joining the Computers page's glances (see peek.ts) from their parts. No
// imports, so its self-check runs on its own: `node mobile/src/peek-parts.check.mjs`.

export type Peek = { url: string; width: number; height: number } | { busy: "control" };

/** A glance is a few parts at most; more is a corrupt or hostile message. */
const MAX_PARTS = 16;
/** Only a picture the PC made: a web address here would be fetched by this phone. */
const JPEG = /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/;

/** Joins a glance's parts; the newest glance wins, older half-arrived ones are dropped. */
export class PeekParts {
  private seq = -1;
  private parts: string[] = [];
  private seen = new Set<number>();

  take(payload: any): Peek | null {
    if (payload?.busy === "control") return { busy: "control" };
    const seq = Number(payload?.seq);
    const part = Number(payload?.part);
    const of = Number(payload?.of);
    const data = payload?.data;
    if (![seq, part, of].every(Number.isInteger) || typeof data !== "string") return null;
    if (of < 1 || of > MAX_PARTS || part < 0 || part >= of || seq < this.seq) return null;
    if (seq !== this.seq) {
      this.seq = seq;
      this.parts = new Array(of).fill("");
      this.seen = new Set();
    }
    if (part >= this.parts.length || this.seen.has(part)) return null;
    this.seen.add(part);
    this.parts[part] = data;
    if (this.seen.size < this.parts.length) return null;
    const url = this.parts.join("");
    this.parts = [];
    this.seen = new Set();
    if (!JPEG.test(url)) return null;
    return { url, width: Number(payload?.width) || 0, height: Number(payload?.height) || 0 };
  }
}

