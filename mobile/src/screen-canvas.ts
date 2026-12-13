// The phone's half of the tile stream (the format is at the top of the desk's
// src/screen-share.ts): an update's parts are joined, checked, and painted
// onto a canvas in the order they came. The eye view keeps its <img>, fed
// from that canvas, so pinch zoom, pan, "Send to chat" and tap mapping all
// work on the same element as with whole frames.
//
// Self-check: node mobile/src/screen-canvas.ts

export interface Pointer {
  fx: number;
  fy: number;
}

export interface Tile {
  x: number;
  y: number;
  w: number;
  h: number;
  /** Plain base64 JPEG. */
  data: string;
}

export interface TileUpdate {
  seq: number;
  width: number;
  height: number;
  /** One tile covering the whole picture: the canvas starts over from it. */
  full: boolean;
  pointer: Pointer | null;
  tiles: Tile[];
}

const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;
/** Bigger than any picture the desk sends; anything past it is corrupt. */
const MAX_SIDE = 4096;
/** An update is a handful of parts; an absurd count is a corrupt or hostile message. */
const MAX_PARTS = 64;

/** The desk's pointer, as fractions of the picture, or null. */
export function readPointer(value: any): Pointer | null {
  const fx = Number(value?.fx);
  const fy = Number(value?.fy);
  const ok = (n: number) => Number.isFinite(n) && n >= 0 && n <= 1;
  return value && ok(fx) && ok(fy) ? { fx, fy } : null;
}

/**
 * Entries "x,y,w,h,<base64>" joined by ";", in picture pixels. Null when any
 * entry is malformed or reaches off the picture: one bad piece spoils the
 * update, and the phone asks for a whole picture instead.
 */
export function parseTiles(text: string, width: number, height: number): Tile[] | null {
  if (!text) return [];
  const tiles: Tile[] = [];
  for (const entry of text.split(";")) {
    const bits = entry.split(",");
    if (bits.length !== 5) return null;
    const [x, y, w, h] = bits.slice(0, 4).map(Number);
    const data = bits[4];
    const fits =
      [x, y, w, h].every(Number.isInteger) &&
      x >= 0 &&
      y >= 0 &&
      w >= 1 &&
      h >= 1 &&
      x + w <= width &&
      y + h <= height;
    if (!fits || !BASE64.test(data)) return null;
    tiles.push({ x, y, w, h, data });
  }
  return tiles;
}

/** Joins an update's parts and says when to ask for the whole picture. */
export class TileStream {
  private building: {
    seq: number;
    parts: string[];
    got: number;
    seen: Set<number>;
    width: number;
    height: number;
    full: boolean;
    pointer: Pointer | null;
  } | null = null;
  /** The last update handed out. */
  private last = 0;
  /** The size of the whole picture painted since the last reset, if any. */
  private base: { width: number; height: number } | null = null;

  /** A new source or a fresh view: nothing painted counts any more. */
  reset(): void {
    this.building = null;
    this.last = 0;
    this.base = null;
  }

  /**
   * One message off the channel. `update` is a finished update worth
   * painting; `wantFull` means a piece went missing (or there is nothing to
   * paint onto yet) and the desk should send the whole picture.
   */
  take(payload: any): { update: TileUpdate | null; wantFull: boolean } {
    const seq = Math.trunc(Number(payload?.seq));
    if (!(seq > this.last)) return { update: null, wantFull: false };
    const part = Number(payload?.part ?? 0);
    const of = Math.min(MAX_PARTS, Math.max(1, Math.trunc(Number(payload?.of ?? 1)) || 1));
    let wantFull = false;
    if (!this.building || this.building.seq !== seq) {
      // A newer update started before the last one finished: that one is lost.
      if (this.building && this.building.seq < seq) wantFull = true;
      if (this.building && this.building.seq > seq) return { update: null, wantFull: false };
      this.building = {
        seq,
        parts: new Array(of).fill(""),
        got: 0,
        seen: new Set(),
        width: Math.trunc(Number(payload?.width)),
        height: Math.trunc(Number(payload?.height)),
        full: payload?.full === true,
        pointer: readPointer(payload?.pointer)
      };
    }
    const building = this.building;
    if (!Number.isInteger(part) || part < 0 || part >= building.parts.length) return { update: null, wantFull };
    if (!building.seen.has(part)) {
      building.seen.add(part);
      building.parts[part] = typeof payload?.data === "string" ? payload.data : "";
      building.got += 1;
    }
    if (building.got < building.parts.length) return { update: null, wantFull };
    this.building = null;
    const { width, height } = building;
    const gap = seq !== this.last + 1;
    this.last = seq;
    const sized = width >= 1 && height >= 1 && width <= MAX_SIDE && height <= MAX_SIDE;
    const tiles = sized ? parseTiles(building.parts.join(""), width, height) : null;
    if (!tiles) return { update: null, wantFull: true };
    const full =
      building.full &&
      tiles.length === 1 &&
      tiles[0].x === 0 &&
      tiles[0].y === 0 &&
      tiles[0].w === width &&
      tiles[0].h === height;
    if (full) this.base = { width, height };
    else if (!this.base || this.base.width !== width || this.base.height !== height) {
      // Pieces with nothing (or another size) under them: wait for a whole one.
      return { update: null, wantFull: true };
    }
    // A lost update leaves a stale patch: paint this one anyway, and heal.
    return {
      update: { seq, width, height, full, pointer: building.pointer, tiles },
      wantFull: wantFull || (gap && !full)
    };
  }
}

/** Paints updates onto a canvas, in order, and shows the result as a JPEG URL. */
export class ScreenCanvas {
  readonly stream = new TileStream();
  private canvas: HTMLCanvasElement | null = null;
  private chain: Promise<void> = Promise.resolve();
  private queued = false;
  /** Bumped by reset, so a decode still in flight never paints over a new source. */
  private generation = 0;
  private readonly show: (url: string) => void;

  constructor(show: (url: string) => void) {
    this.show = show;
  }

  reset(): void {
    this.stream.reset();
    this.generation += 1;
  }

  paint(update: TileUpdate): void {
    if (!update.tiles.length) return;
    const generation = this.generation;
    // Decoded side by side, drawn strictly in arrival order: a later tile
    // for the same spot must never be painted under an older one.
    const decoded = Promise.all(
      update.tiles.map(async (tile) => {
        const image = new Image();
        image.src = `data:image/jpeg;base64,${tile.data}`;
        await image.decode();
        return image;
      })
    );
    this.chain = this.chain.then(async () => {
      const images = await decoded.catch(() => null);
      if (!images || generation !== this.generation) return;
      const canvas = (this.canvas ??= document.createElement("canvas"));
      if (update.full && (canvas.width !== update.width || canvas.height !== update.height)) {
        canvas.width = update.width;
        canvas.height = update.height;
      }
      if (canvas.width !== update.width || canvas.height !== update.height) return;
      const context = canvas.getContext("2d");
      if (!context) return;
      update.tiles.forEach((tile, index) => context.drawImage(images[index], tile.x, tile.y, tile.w, tile.h));
      this.publish(generation);
    });
  }

  /** At most one picture per screen refresh, however many updates landed. */
  private publish(generation: number): void {
    if (this.queued) return;
    this.queued = true;
    requestAnimationFrame(() => {
      this.queued = false;
      if (generation === this.generation && this.canvas) this.show(this.canvas.toDataURL("image/jpeg", 0.9));
    });
  }
}

// ── self-check: node mobile/src/screen-canvas.ts ───────────────────────────

if ((globalThis as any).process?.argv?.[1]?.endsWith("screen-canvas.ts")) {
  const check = (ok: boolean, what: string): void => {
    if (!ok) throw new Error(`screen-canvas self-check failed: ${what}`);
  };
  const msg = (seq: number, data: string, extra: Record<string, unknown> = {}) => ({
    seq,
    part: 0,
    of: 1,
    width: 300,
    height: 200,
    full: false,
    data,
    ...extra
  });

  check(readPointer({ fx: 0.5, fy: 1 })?.fx === 0.5, "pointer reads");
  check(readPointer({ fx: 1.5, fy: 0 }) === null && readPointer(null) === null, "bad pointer refused");
  check(parseTiles("", 300, 200)?.length === 0, "empty update");
  check(parseTiles("0,0,128,128,QUJD;256,128,44,72,QQ==", 300, 200)?.[1].w === 44, "two tiles");
  check(parseTiles("256,128,45,72,QQ==", 300, 200) === null, "tile off the right edge");
  check(parseTiles("0,0,1,1,http://x", 300, 200) === null, "not base64");
  check(parseTiles("0,0,1,QQ==", 300, 200) === null, "missing field");
  check(parseTiles("-1,0,1,1,QQ==", 300, 200) === null, "negative x");

  const stream = new TileStream();
  // Pieces before any whole picture: nothing to paint onto.
  let out = stream.take(msg(1, "0,0,128,128,QQ=="));
  check(out.update === null && out.wantFull, "no base yet");
  // A whole picture, split in two parts.
  const whole = "0,0,300,200,QUJDRA==";
  stream.take(msg(2, whole.slice(0, 7), { of: 2, full: true }));
  out = stream.take(msg(2, whole.slice(7), { of: 2, part: 1, full: true, pointer: { fx: 0.25, fy: 0.75 } }));
  check(!!out.update?.full && out.update.tiles[0].w === 300 && !out.wantFull, "whole picture joins");
  check(out.update?.pointer === null, "pointer comes from the first part");
  // A contiguous piece paints; a repeat or older one is ignored.
  out = stream.take(msg(3, "128,0,128,128,QQ==", { pointer: { fx: 0.1, fy: 0.2 } }));
  check(out.update?.tiles[0].x === 128 && out.update.pointer?.fy === 0.2 && !out.wantFull, "piece paints");
  check(stream.take(msg(3, "128,0,128,128,QQ==")).update === null, "repeat ignored");
  // A lost update (5 after 3): paint, and ask to heal.
  out = stream.take(msg(5, "0,0,128,128,QQ=="));
  check(!!out.update && out.wantFull, "gap heals");
  // An update cut short by a newer one is lost; the newer one still counts.
  stream.take(msg(6, "0,0,1", { of: 2 }));
  out = stream.take(msg(7, ""));
  check(out.wantFull === true && out.update?.tiles.length === 0, "unfinished update asks for whole");
  // Another size with no whole picture under it: wait.
  out = stream.take(msg(8, "0,0,64,64,QQ==", { width: 640, height: 400 }));
  check(out.update === null && out.wantFull, "new size waits for whole");
  // A malformed update asks for the whole picture.
  out = stream.take(msg(9, "0,0,999,1,QQ=="));
  check(out.update === null && out.wantFull, "bad update");
  // After reset the count starts over.
  stream.reset();
  out = stream.take(msg(1, "0,0,300,200,QQ==", { full: true }));
  check(!!out.update?.full, "after reset");
  console.log("screen-canvas self-check passed");
}
