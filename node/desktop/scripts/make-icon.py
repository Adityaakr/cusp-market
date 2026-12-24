"""Draw the CUSP node app icon (1024 px PNG): a near-black rounded square with a white open ring, the 'C' of CUSP.
Pure standard library, so it runs anywhere. `npx tauri icon` turns it into every size the bundles need.

  python3 node/desktop/scripts/make-icon.py OUT.png [SIZE] [--tray]
"""
import math, struct, sys, zlib

def png(path, w, h, px):
    raw = b"".join(b"\x00" + bytes(px[y * w * 4:(y + 1) * w * 4]) for y in range(h))
    def chunk(t, d):
        return struct.pack(">I", len(d)) + t + d + struct.pack(">I", zlib.crc32(t + d) & 0xffffffff)
    with open(path, "wb") as f:
        f.write(b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 6, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(raw, 9)) + chunk(b"IEND", b""))

def draw(size, tray):
    ss = 4  # supersampling per axis
    px = bytearray(size * size * 4)
    r_corner = 0.225 * size
    inset = 0 if tray else 0.08 * size
    cx = cy = size / 2
    ring_r = 0.27 * size
    ring_w = 0.105 * size
    gap = math.radians(70)  # opening on the right
    for y in range(size):
        for x in range(size):
            bg = ring = 0
            for sy in range(ss):
                for sx in range(ss):
                    fx = x + (sx + 0.5) / ss
                    fy = y + (sy + 0.5) / ss
                    # rounded square
                    lo, hi = inset, size - inset
                    qx = max(lo + r_corner - fx, 0, fx - (hi - r_corner))
                    qy = max(lo + r_corner - fy, 0, fy - (hi - r_corner))
                    inside = lo <= fx <= hi and lo <= fy <= hi and qx * qx + qy * qy <= r_corner * r_corner
                    d = math.hypot(fx - cx, fy - cy)
                    ang = abs(math.atan2(fy - cy, fx - cx))
                    on_ring = abs(d - ring_r) <= ring_w / 2 and ang >= gap / 2
                    # round caps at the ring ends
                    for s in (1, -1):
                        ex = cx + ring_r * math.cos(gap / 2)
                        ey = cy + s * ring_r * math.sin(gap / 2)
                        if math.hypot(fx - ex, fy - ey) <= ring_w / 2:
                            on_ring = True
                    if tray:
                        ring += on_ring
                    else:
                        bg += inside
                        ring += inside and on_ring
            n = ss * ss
            i = (y * size + x) * 4
            if tray:  # template image: black ring on transparent; macOS tints it for light and dark menu bars
                px[i:i + 4] = bytes((0, 0, 0, round(255 * ring / n)))
            else:
                a = bg / n
                w = ring / max(bg, 1)
                c = round(24 + (255 - 24) * w)
                px[i:i + 4] = bytes((c, c, c, round(255 * a)))
    return px

if __name__ == "__main__":
    out = sys.argv[1]
    size = int(sys.argv[2]) if len(sys.argv) > 2 and sys.argv[2].isdigit() else 1024
    tray = "--tray" in sys.argv
    png(out, size, size, draw(size, tray))
    print(f"wrote {out} ({size}px{' tray' if tray else ''})")
