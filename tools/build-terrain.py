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
WATER_N, WATER_FRAMES = 512, 8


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

# Water: waves with whole periods in space and time, so tiles and frames loop.
rng = np.random.default_rng(7)
y, x = np.mgrid[0:WATER_N, 0:WATER_N] / WATER_N * 2 * np.pi
waves = [(int(a), int(b), rng.uniform(0, 6.3), int(rng.choice([1, 1, 2]))) for a, b in rng.integers(-46, 47, (70, 2)) if 14 < np.hypot(a, b) < 50]
depth = np.asarray(Image.fromarray(big.astype('float32')).resize((WATER_N, WATER_N)))[..., None]
frames = []
for i in range(WATER_FRAMES):
    t = i / WATER_FRAMES * 2 * np.pi
    hx = sum(np.cos(a * x + b * y + p + s * t) * a / np.hypot(a, b) for a, b, p, s in waves)
    hy = sum(np.cos(a * x + b * y + p + s * t) * b / np.hypot(a, b) for a, b, p, s in waves)
    k = np.sqrt(len(waves) / 2)
    slope = (-0.8 * hx + 0.6 * hy) / k
    glint = np.clip(slope - 1.9, 0, 1)[..., None]
    base = np.array((30, 58, 66)) / 255 * (0.82 + 0.36 * depth) * (1 + 0.16 * slope[..., None])
    frames.append(base + glint * np.array((0.55, 0.62, 0.62)))
save('water', np.vstack([np.hstack(frames[0:4]), np.hstack(frames[4:8])]), 76)
print({f: os.path.getsize(f'{OUT}/{f}') // 1024 for f in os.listdir(OUT)}, 'KB')
