"""Bake the themed stage sprites from the original photographic firework master."""
from pathlib import Path

import numpy as np
from PIL import Image, ImageColor, ImageFilter


HERE = Path(__file__).resolve().parent
TARGET = HERE.parents[1] / "www/assets/effects/fireworks-themed-v1"
TILE = 320
BOXES = [(0, 0, 627, 595), (636, 0, 1254, 595), (0, 595, 627, 1254), (627, 595, 1254, 1254)]
PIVOTS = [(0.502, 0.51), (0.52, 0.49), (0.5, 0.245), (0.49, 0.4)]
PALM_PIVOT = (0.5, 0.45)
# Willow, primary crown, second crown, accent, incandescent tip. The parameters
# following the palette control crown lobes, sweep, aspect and ember grain.
PROFILES = {
    "dark":     ("dba579 72ba76 cde3a7 c67c5a f9f3d6", 5, .08, 1.02, .54),
    "light":    ("e4b36e f2c579 ffe3a5 b0a065 fff4dc", 3, -.06, 1.12, .70),
    "medium":   ("df956e d35369 a93559 f2ae93 ffe2cd", 5, -.18, .94, .44),
    "winter":   ("7ac1e5 3899ee 77caff cf8667 fff2df", 2, .24, 1.08, .32),
    "neon":     ("5bf6e0 22f1d5 4adadc e975d8 e6fff9", 8, -.035, 1.00, .95),
    "amethyst": ("dfb075 a97ace c49ed9 ebae99 f6e1ee", 6, -.10, .94, .60),
    "easter":   ("dbc193 a4c789 c6d7a0 c38c69 fff5df", 3, .14, .98, .78),
    "desert":   ("f3b080 e48966 ebac80 83aeb1 ffebd2", 2, -.22, 1.14, .48),
    "moon":     ("bbbdc8 bfc1d0 dedfe6 9396a8 f8f9fb", 7, .025, 1.06, .99),
    "severna":  ("9db5e2 8ae3e4 64bfdb b3a0d4 f1faff", 3, -.30, .96, .28),
}


def blur(arr, radius):
    img = Image.fromarray(np.uint8(np.clip(arr, 0, 1) * 255))
    return np.asarray(img.filter(ImageFilter.GaussianBlur(radius))) / 255


def sample(src, x, y):
    # Keep the optical texture registered to the off-centre ignition points.
    x, y = np.clip(x, 0, TILE-1.001), np.clip(y, 0, TILE-1.001)
    ix, iy = x.astype(int), y.astype(int)
    fx, fy = (x-ix)[:, :, None], (y-iy)[:, :, None]
    return ((src[iy, ix]*(1-fx) + src[iy, ix+1]*fx)*(1-fy)
            + (src[iy+1, ix]*(1-fx) + src[iy+1, ix+1]*fx)*fy)


def rgba(color, alpha):
    out = np.dstack((color, alpha))
    out[alpha < .012] = 0
    return Image.fromarray(np.uint8(np.clip(out, 0, 1)*255))


def filaments(slot, lobes, sweep, aspect, grain, palm=False):
    # Draw subpixel exposures of individual flying embers. The second plane is
    # a shorter exposure of the same trajectories, not another full explosion.
    rng = np.random.default_rng(317 + slot*89 + lobes*31 + round((1+sweep)*190))
    px, py = np.array(PALM_PIVOT if palm else PIVOTS[slot])*TILE
    body, embers = np.zeros((2, TILE, TILE))
    count = (26 if palm else [43, 32, 38, 34][slot]) + lobes
    for i in range(count):
        a = 2*np.pi*(i+rng.uniform(-.35, .35))/count
        start = rng.uniform(.48, .82) if slot == 1 else rng.uniform(.025, .23)
        t = np.linspace(start, rng.uniform(.82, 1), 128)
        travel = (1-np.exp(-1.55*t))/(1-np.exp(-1.55))
        if palm:
            # An open palm seen from below. Shorter, foreshortened branches
            # share the ignition point without all turning down at the same height.
            reach = rng.uniform(91, 135) * (.62 if i % 4 == 0 else 1)
            direction = a + (sweep*.45 + rng.uniform(-.22, .24))*t
            x = reach*np.cos(direction)*travel
            y = .88*reach*np.sin(direction)*travel + rng.uniform(18, 44)*t*t
        elif slot == 2:
            span = rng.uniform(80, 144)
            x = span*np.cos(a)*travel
            y = -rng.uniform(59, 89)*np.sin(np.pi*t) + rng.uniform(72, 172)*t**1.7 + 24*np.sin(a)*t
        else:
            depth = rng.uniform(.94, 1) if slot == 1 else np.sqrt(1-rng.uniform(-.93, .93)**2)
            reach = rng.uniform(111, 138) if slot == 1 else rng.uniform(99, 139)
            drift = sweep + rng.uniform(-.18, .18)
            angle = a + drift*t + (.68*t*t if slot == 1 else 0)
            x = reach*depth*np.cos(angle)*travel
            y = reach*depth*np.sin(angle)*travel
            if slot == 1:
                # One inclined, imperfect crown with gaps and an empty centre.
                x, y = .92*x+.39*.65*y, -.39*x+.92*.65*y
            y += rng.uniform(28, 48)*t*t
        x = px + aspect*x + sweep*19*t*t
        y = py + y/aspect
        ix, iy = np.floor(x).astype(int), np.floor(y).astype(int)
        fx, fy = x-ix, y-iy
        u = (t-t[0])/(t[-1]-t[0])
        envelope = np.sin(np.pi*u)**.60
        # Intermittent heads, continuous hairline tails; no flashing star stamps.
        grain_mask = (1-grain*.62) + grain*.62*rng.random(t.size)
        head = np.exp(-((u-rng.uniform(.78, .94))/.055)**2)
        intensity = rng.uniform(.65, 1.48)*envelope*grain_mask*(.32+u+1.7*head)
        if slot == 1:
            intensity *= .69 + .31*np.sin(a+.7)
        speed = np.hypot(np.gradient(x), np.gradient(y))
        for ox, oy, w in [(0, 0, (1-fx)*(1-fy)), (1, 0, fx*(1-fy)),
                          (0, 1, (1-fx)*fy), (1, 1, fx*fy)]:
            xx, yy = ix+ox, iy+oy
            keep = (xx >= 0) & (xx < TILE) & (yy >= 0) & (yy < TILE)
            dose = (w*intensity*speed)[keep]
            np.add.at(body, (yy[keep], xx[keep]), dose)
            np.add.at(embers, (yy[keep], xx[keep]), dose*np.clip((u[keep]-.55)*3, 0, 1))
    return (1-np.exp(-3.6*body), 1-np.exp(-3.6*embers))


def bloom(src, slot, colors, lobes, sweep, aspect, grain, palm=False):
    y, x = np.indices((TILE, TILE))
    px, py = np.array(PALM_PIVOT if palm else PIVOTS[slot])*TILE
    dx, dy = (x-px)/aspect, (y-py)*aspect
    theta = np.arctan2(dy, dx)
    radius = np.hypot(dx, dy)
    phase = lobes*theta + slot*.85
    scale = .91 + (.026 if slot == 1 else .055)*np.cos(phase)
    turn = theta + sweep*(radius/TILE)*1.8
    source = sample(src, px + radius*np.cos(turn)/scale, py + radius*np.sin(turn)/scale)
    rgb, mask = source[:, :, :3], source[:, :, 3]
    lum = rgb @ [.25, .58, .17]
    detail = np.clip((lum - blur(lum, 2.4))*3.5, 0, 1)
    edge = np.clip(np.minimum.reduce([x, y, TILE-1-x, TILE-1-y])/10, 0, 1)
    # Group accent colours along branches rather than applying a colour wash.
    main = colors[[1, 2, 0, 1][slot]]
    companion = colors[[2, 3, 1, 3][slot]]
    lobe = (.5 + .5*np.cos(phase + 1.7*np.sin(theta+slot)))**3
    if slot == 1:
        weight = .55*lobe
    elif slot == 3:
        weight = np.maximum(.46*lobe, .85*np.clip((82-radius)/53, 0, 1))
    else:
        weight = lobe*(.58 if slot == 0 else .35)
    tint = main + (companion-main)*weight[:, :, None]
    peaks = np.clip((lum-.80)*4.5, 0, 1)
    # Fine points for lunar silver/cyber; continuous soft filaments for the
    # ocean and northern lights. The ember row has no luminous body underneath.
    for row, trails in enumerate(filaments(slot, lobes, sweep, aspect, grain, palm)):
        # Retain photographic grain behind the branches, never the old double ring.
        dust = 0 if slot == 1 or palm else (.08 if row else .27 if slot == 2 else .19)*mask*(detail+.28*lum**4)
        light = trails + dust
        alpha = np.clip(.93*light + (.28 if row else .53)*blur(light, 1.2), 0, 1)*edge
        heat = (.06 + .16*peaks + .14*trails)[:, :, None]
        yield rgba(tint + (colors[4]-tint)*heat, alpha)


def spark_strip(atlas, colors):
    y, x = np.indices((32, 32)) - 15.5
    dist = np.hypot(x, y)
    glow = np.exp(-(dist/5.9)**1.65)*np.clip((15.5-dist)/2, 0, 1)
    for i, color in enumerate(colors):
        heat = np.exp(-(dist/2.8)**2)[:, :, None]
        optical = color + (colors[4]-color)*heat
        atlas.paste(rgba(optical, glow), (i*32, TILE*2))


def replace_center(indexed, layers):
    # The approved side bursts share an adaptive palette. Remap only the new
    # centre to that palette, comparing emitted light and opacity separately.
    def features(palette):
        rgba = np.asarray(palette, dtype=float).reshape(-1, 4) / 255
        return np.column_stack((rgba[:, :3]*rgba[:, 3:4], rgba[:, 3]))

    existing = features(indexed.getpalette("RGBA"))
    for row, layer in enumerate(layers):
        q = layer.quantize(colors=256, method=Image.Quantize.FASTOCTREE)
        fresh = features(q.getpalette("RGBA"))
        mapping = ((fresh[:, None]-existing)**2).sum(axis=2).argmin(axis=1).astype("uint8")
        indices = Image.frombytes("P", layer.size, mapping[np.asarray(q)].tobytes())
        indices.putpalette(indexed.getpalette("RGBA"), rawmode="RGBA")
        indexed.paste(indices, (2*TILE, row*TILE))


def build():
    master = Image.open(HERE / "blooms-master.png").convert("RGBA")
    originals = [np.asarray(master.crop(box).resize((TILE, TILE), Image.Resampling.LANCZOS))/255 for box in BOXES]
    TARGET.mkdir(parents=True, exist_ok=True)
    for theme, (swatches, *profile) in PROFILES.items():
        colors = np.array([ImageColor.getrgb("#"+c) for c in swatches.split()])/255
        atlas = Image.new("RGBA", (4*TILE, 2*TILE+32))
        for slot, src in enumerate(originals):
            for row, img in enumerate(bloom(src, slot, colors, *profile)):
                atlas.paste(img, (slot*TILE, row*TILE))
        spark_strip(atlas, colors)
        path = TARGET / (theme+".png")
        indexed = atlas.quantize(colors=256, method=Image.Quantize.FASTOCTREE)
        replace_center(indexed, bloom(originals[2], 2, colors, *profile, palm=True))
        indexed.save(path, optimize=True)
        print(theme, path.stat().st_size, "bytes")


if __name__ == "__main__":
    build()
