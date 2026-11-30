"""Generate the Orbit Agent marketplace icon (512x512 PNG).

Uses numpy + Pillow to draw a crisp, supersampled, vector-style app icon:
a deep-navy rounded tile with two gradient orbital rings, a luminous core,
and a small satellite. No external image service required.
"""
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

SIZE = 512
S = 4                      # supersampling factor
N = SIZE * S
OUT = Path(__file__).resolve().parent.parent / "media" / "icon.png"


def grid():
    y, x = np.mgrid[0:N, 0:N].astype(np.float32)
    return x / N, y / N


def rgba(rgb, alpha):
    arr = np.empty((N, N, 4), dtype=np.float32)
    arr[..., :3] = rgb
    arr[..., 3] = alpha
    return Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8), "RGBA")


def rounded_mask(radius=0.215, feather=0.003):
    x, y = grid()
    cx = cy = 0.5
    dx = np.maximum(np.abs(x - cx) - (0.5 - radius), 0)
    dy = np.maximum(np.abs(y - cy) - (0.5 - radius), 0)
    dist = np.sqrt(dx * dx + dy * dy)
    return np.clip((radius - dist) / feather, 0, 1)


def background():
    x, y = grid()
    top = np.array([9.0, 17.0, 32.0])
    bottom = np.array([18.0, 31.0, 54.0])
    base = top[None, None, :] * (1 - y[..., None]) + bottom[None, None, :] * y[..., None]

    # soft coloured ambient glows
    cyan = (np.exp(-(((x - 0.30) / 0.42) ** 2 + ((y - 0.16) / 0.36) ** 2))[..., None] * np.array([5, 24, 32]))
    violet = (np.exp(-(((x - 0.86) / 0.40) ** 2 + ((y - 0.78) / 0.42) ** 2))[..., None] * np.array([24, 14, 40]))
    base = base + cyan + violet

    # subtle top highlight and bottom shade
    base = base + np.clip(1 - y * 2.4, 0, 1)[..., None] * 5

    mask = rounded_mask()
    edge = np.clip((0.5 - np.maximum(np.abs(x - 0.5), np.abs(y - 0.5))) * 200, 0, 1) * (mask > 0.99)
    base = base + edge[..., None] * 3
    return rgba(base, mask * 255)


def gradient_layer():
    x, _ = grid()
    t = np.clip((x - 0.22) / 0.56, 0, 1)[..., None]
    cyan = np.array([34.0, 211.0, 238.0])
    violet = np.array([167.0, 139.0, 250.0])
    return cyan * (1 - t) + violet * t


def ring_mask(angle, width, major=0.355, minor=0.163):
    mask = Image.new("L", (N, N), 0)
    draw = ImageDraw.Draw(mask)
    cx = cy = N / 2
    a, b = major * N, minor * N
    draw.ellipse(
        (cx - a, cy - b, cx + a, cy + b),
        outline=255,
        width=max(2, int(width * N)),
    )
    return np.asarray(
        mask.rotate(angle, resample=Image.Resampling.BICUBIC, center=(cx, cy)),
        dtype=np.float32,
    ) / 255.0


def paste_layer(canvas, color, alpha):
    layer = rgba(color, alpha * 255)
    canvas.alpha_composite(layer)


def radial_glow(cx, cy, radius, color, strength=1.0, exponent=2.0):
    x, y = grid()
    d = np.sqrt(((x - cx) / radius) ** 2 + ((y - cy) / radius) ** 2)
    falloff = np.exp(-(d ** exponent)) * strength
    return falloff[..., None] * np.array(color, dtype=np.float32)


def main():
    canvas = background()

    colors = gradient_layer()

    # Secondary orbit (soft, behind)
    back = ring_mask(36.0, 0.011, major=0.350, minor=0.150)
    back_blur = np.asarray(
        Image.fromarray((back * 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(10 * S)),
        dtype=np.float32,
    ) / 255.0
    paste_layer(canvas, colors, back_blur * 0.10)
    paste_layer(canvas, colors, back * 0.52)

    # Primary orbit with a soft bloom
    front = ring_mask(-32.0, 0.0155, major=0.360, minor=0.166)
    front_blur = np.asarray(
        Image.fromarray((front * 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(13 * S)),
        dtype=np.float32,
    ) / 255.0
    paste_layer(canvas, colors, front_blur * 0.18)

    # Brighter highlight on the left arc of the primary ring
    x, _ = grid()
    highlight = np.clip((0.62 - x) / 0.42, 0, 1)[..., None]
    paste_layer(canvas, np.array([110, 240, 255], dtype=np.float32), front * highlight[..., 0] * 0.42)
    paste_layer(canvas, colors, front * 0.95)

    # Core bloom + core sphere
    paste_layer(canvas, np.array([70, 220, 250]), radial_glow(0.5, 0.5, 0.082, [70, 220, 250], 0.18, exponent=4.0)[..., 0])
    core_mask = radial_glow(0.5, 0.5, 0.047, [255, 255, 255], 1.0, exponent=8.0)
    core_alpha = np.clip(core_mask[..., 0], 0, 1)
    paste_layer(canvas, np.array([232, 252, 255]), core_alpha)

    # Satellite bloom + dot
    sx, sy = 0.795, 0.255
    paste_layer(canvas, np.array([167, 139, 250]), radial_glow(sx, sy, 0.042, [167, 139, 250], 0.18, exponent=4.0)[..., 0])
    x, y = grid()
    sat = np.clip((0.023 - np.sqrt((x - sx) ** 2 + (y - sy) ** 2)) / 0.002, 0, 1)
    paste_layer(canvas, np.array([244, 240, 255]), sat)

    # Crisp outer rim, barely visible
    rim = rounded_mask(0.215, 0.002) - rounded_mask(0.210, 0.002)
    paste_layer(canvas, np.array([120, 170, 210]), np.clip(rim, 0, 1) * 0.16)

    final = canvas.convert("RGB").resize((SIZE, SIZE), Image.Resampling.LANCZOS)
    OUT.parent.mkdir(parents=True, exist_ok=True)
    final.save(OUT, "PNG", optimize=True)
    print(f"Wrote {OUT} ({OUT.stat().st_size} bytes)")


if __name__ == "__main__":
    main()
