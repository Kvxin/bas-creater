// Canvas exports VP8 keyframes inside WebP. Give them deterministic WebM timestamps instead of relying on
// MediaRecorder timers, which can drop the two-frame flash or shift a cut on a busy CI runner.
export function encodeShotColors() {
  const canvas = document.createElement("canvas");
  canvas.width = 96;
  canvas.height = 54;
  const ctx = canvas.getContext("2d")!;
  return ["#e02020", "#2040d0", "#555555", "#aaaaaa", "#ffffff"].map(color => {
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, 96, 54);
    return canvas.toDataURL("image/webp", 0.9).split(",")[1]!;
  });
}

export function buildShotVideo(
  frames: string[],
  colorAt: (frame: number) => number = frame =>
    frame === 12 || frame === 13 ? 4 : frame < 30 ? 0 : frame < 61 ? 1 : frame < 90 ? 2 : 3
) {
  const vp8 = frames.map(data => {
    const bytes = Buffer.from(data, "base64");
    const start = bytes.indexOf("VP8 ") + 8;
    return bytes.subarray(start, start + bytes.readUInt32LE(start - 4));
  });
  const element = (tag: string, ...parts: Buffer[]) => {
    const size = Buffer.alloc(4);
    const payload = Buffer.concat(parts);
    size.writeUInt32BE(0x10000000 + payload.length);
    return Buffer.concat([Buffer.from(tag, "hex"), size, payload]);
  };
  const number = (tag: string, value: number) => element(tag, Buffer.from([value]));
  const header = element(
    "1a45dfa3",
    number("4286", 1),
    number("42f7", 1),
    number("42f2", 4),
    number("42f3", 8),
    element("4282", Buffer.from("webm")),
    number("4287", 2),
    number("4285", 2)
  );
  const duration = Buffer.alloc(8);
  duration.writeDoubleBE(4000);
  const info = element(
    "1549a966",
    element("2ad7b1", Buffer.from([15, 66, 64])),
    element("4489", duration),
    element("4d80", Buffer.from("test")),
    element("5741", Buffer.from("test"))
  );
  const tracks = element(
    "1654ae6b",
    element(
      "ae",
      number("d7", 1),
      number("73c5", 1),
      number("83", 1),
      element("86", Buffer.from("V_VP8")),
      element("e0", number("b0", 96), number("ba", 54))
    )
  );
  const blocks = Array.from({ length: 120 }, (_, frame) => {
    const ms = Math.round((frame * 1000) / 30);
    const color = colorAt(frame);
    return element("a3", Buffer.from([0x81, ms >> 8, ms & 255, 0x80]), vp8[color]!);
  });
  return Buffer.concat([header, element("18538067", info, tracks, element("1f43b675", number("e7", 0), ...blocks))]);
}
