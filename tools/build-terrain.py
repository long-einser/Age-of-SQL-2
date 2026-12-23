"""Builds the seamless ground textures (16 x 16 tiles, top-down) from CC0 photo textures.

Usage: python tools/build-terrain.py <textures>
"""
import os
import sys

import numpy as np
from PIL import Image

TEX = sys.argv[1]
OUT = os.path.join(os.path.dirname(__file__), '..', 'assets', 'sprites', 'terrain')
N = 1024
WATER_N, WATER_COLS, WATER_ROWS = 512, 4, 3


def load(name, kind, reps):
    im = Image.open(f'{TEX}/{name}_{kind}.jpg').convert('RGB').resize((N // reps, N // reps), Image.LANCZOS)
    return np.tile(np.asarray(im, float) / 255, (reps, reps, 1))


def fbm(seed, size, lo, hi, power=1.6):
    """Periodic noise in 0..1 from random waves with whole numbers of periods."""
    f = np.fft.fftfreq(size, 1 / size)
    r = np.hypot(*np.meshgrid(f, f))
    spec = np.fft.fft2(np.random.default_rng(seed).standard_normal((size, size)))
    band = np.where((r >= lo) & (r <= hi), 1 / np.maximum(r, 1) ** power, 0)
    n = np.real(np.fft.ifft2(spec * band))
    return (np.argsort(np.argsort(n, None)).reshape(n.shape)) / n.size


def step(x, a, b):
    t = np.clip((x - a) / (b - a), 0, 1)
    return (t * t * (3 - 2 * t))[..., None]


def lit(name, reps, strength):
    """Bakes the normal map for light from the upper left of the screen (map -x, +y edge)."""
    n = load(name, 'nor', reps) * 2 - 1
    return np.clip(1 + strength * (-0.75 * n[..., 0] - 0.35 * n[..., 1]), 0.3, 1.8)[..., None]


def recolour(img, target, keep):
    """Moves the mean colour to `target`, keeping `keep` of the original hue variation."""
    lum = img.mean(2, keepdims=True)
    detail = lum / lum.mean()
    hue = img / np.maximum(lum, 1e-3)
    hue = 1 + (hue / hue.mean((0, 1)) - 1) * keep
    return np.array(target) / 255 * detail * hue


def save(name, img, quality=82):
    os.makedirs(OUT, exist_ok=True)
    Image.fromarray((np.clip(img, 0, 1) * 255).astype('uint8')).save(f'{OUT}/{name}.webp', quality=quality, method=6)


big, mid, fine = fbm(1, N, 1, 7), fbm(2, N, 3, 24), fbm(3, N, 20, 160, 1.0)
grass = recolour(load('leafy_grass', 'col', 2), (92, 108, 50), 0.55) * lit('leafy_grass', 2, 0.9)
dark = recolour(load('leafy_grass', 'col', 2), (54, 74, 34), 0.45) * lit('leafy_grass', 2, 1.0)
mud = recolour(load('brown_mud_leaves_01', 'col', 2), (104, 88, 60), 0.6) * lit('brown_mud_leaves_01', 2, 0.9)
g = grass * (1 - step(big + 0.16 * (fine - 0.5), 0.60, 0.72)) + dark * step(big + 0.16 * (fine - 0.5), 0.60, 0.72)
bare = step(mid + 0.3 * (fine - 0.5), 0.90, 1.02) * 0.75
save('grass', g * (1 - bare) + mud * bare)

soil = recolour(load('farm_soil', 'col', 2), (112, 84, 58), 0.8) * lit('farm_soil', 2, 1.1)
stones = recolour(load('brown_mud_leaves_01', 'col', 2), (100, 84, 54), 0.8) * lit('brown_mud_leaves_01', 2, 1.0)
m = step(mid + 0.2 * (fine - 0.5), 0.55, 0.8)
save('dirt', (soil * (1 - m) + stones * m) * (0.9 + 0.2 * big[..., None]))

sand = recolour(load('sand_01', 'col', 2), (176, 158, 116), 0.8) * lit('sand_01', 2, 0.4)
save('sand', sand * (0.88 + 0.24 * mid[..., None]))

# Water: wind waves with whole periods in space and time, so tiles and frames loop. One frame covers 8 x 8 tiles.
rng = np.random.default_rng(11)
y, x = np.mgrid[0:WATER_N, 0:WATER_N] / WATER_N * 2 * np.pi
waves = []
while len(waves) < 220:
    k, turn = 9 * (85 / 9) ** rng.uniform(), rng.normal(0.35, 0.8)
    a, b = round(k * np.cos(turn)), round(k * np.sin(turn))
    k = np.hypot(a, b)
    if k >= 7:
        waves.append((a / k, b / k, a * x + b * y + rng.uniform(0, 6.3), -max(1, round(np.sqrt(k / 14))), k ** -0.2))
norm = np.sqrt(sum(w[4] ** 2 for w in waves) / 2)
frames = []
for i in range(WATER_COLS * WATER_ROWS):
    t = i / (WATER_COLS * WATER_ROWS) * 2 * np.pi
    hx, hy = (sum(w[4] * w[axis] * np.cos(w[2] + w[3] * t) for w in waves) / norm for axis in (0, 1))
    slope = -0.85 * hx + 0.5 * hy
    crest = np.clip(slope, 0, None)[..., None] ** 1.5
    trough = np.clip(-slope, 0, None)[..., None]
    glint = np.clip(slope - 1.75, 0, 1)[..., None] ** 1.4
    base = np.array((27, 60, 72)) / 255
    frames.append(base * (1 - 0.20 * trough) + crest * np.array((0.050, 0.075, 0.080)) + glint * np.array((0.55, 0.60, 0.58)))
rows = [np.hstack(frames[r * WATER_COLS:(r + 1) * WATER_COLS]) for r in range(WATER_ROWS)]
save('water', np.vstack(rows), 74)
print({f: os.path.getsize(f'{OUT}/{f}') // 1024 for f in os.listdir(OUT)}, 'KB')
