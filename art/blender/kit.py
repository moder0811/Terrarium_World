# -*- coding: utf-8 -*-
"""平行台北素材共用工具（在 Blender 內執行）。

用途：場景重置、用 numpy 程式產生可無縫拼接的貼圖、建立 glTF 相容材質、
幾何零件（方塊、拱形稜柱、車床體、圓柱）、布林切割、世界座標 UV、合併、匯出 .glb、渲染預覽圖。

座標約定（素材規格書第十三節）：1 個 Blender 單位 = 1 公尺，原點在地面中心，正面朝 Blender 的 −Y
（匯出 glTF 時 +Y Up，Blender 的 −Y 會變成 three.js 的 +Z，和 V1 `src/render/models.ts` 的約定一致）。

自學關鍵字：bpy、bmesh、tileable texture、value noise、fBm、normal map from height、boolean modifier。
"""
import math
import os
import time

import bmesh
import bpy
import numpy as np
from mathutils import Matrix, Vector, noise

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))          # art/blender/kit.py → repo 根目錄
TEX_DIR = os.path.join(HERE, 'textures')


# ───────────────────────── 場景 ─────────────────────────

def reset_scene():
    """清空成只有一個空場景（每種損毀狀態都從零開始建，避免上一輪殘留）。"""
    bpy.ops.wm.read_factory_settings(use_empty=True)


# ───────────────────────── 程式貼圖 ─────────────────────────
# 比喻：像用印章蓋磁磚，左邊界和右邊界要接得起來，貼到牆上才看不出接縫。
# 做法是「週期性的數值雜訊」：先在 cx×cy 的格點撒亂數，再用平滑內插放大到 n×n，
# 格點索引取餘數（% cx），所以最右邊會內插回最左邊的格點，天生無縫。

def _tile_noise(n, cx, cy, rng):
    """產生 n×n、可無縫拼接的平滑雜訊（0–1）。cx、cy 是橫、直方向的格點數，不相等時雜訊會被拉長。"""
    g = rng.random((cy, cx))
    xs = np.arange(n) * cx / n
    ys = np.arange(n) * cy / n
    x0 = np.floor(xs).astype(int); fx = xs - x0; x1 = (x0 + 1) % cx
    y0 = np.floor(ys).astype(int); fy = ys - y0; y1 = (y0 + 1) % cy
    fx = fx * fx * (3 - 2 * fx)        # smoothstep：讓格點之間的過渡沒有折角
    fy = fy * fy * (3 - 2 * fy)
    a = g[np.ix_(y0, x0)]; b = g[np.ix_(y0, x1)]
    c = g[np.ix_(y1, x0)]; d = g[np.ix_(y1, x1)]
    FX = fx[None, :]; FY = fy[:, None]
    return (a * (1 - FX) + b * FX) * (1 - FY) + (c * (1 - FX) + d * FX) * FY


def _fbm(n, rng, cx=4, cy=None, octaves=5, gain=0.5):
    """碎形布朗運動（fBm）：把不同尺度的雜訊疊起來，大斑塊上有小細節，像真實的髒汙與石材。"""
    cy = cy or cx
    tot = np.zeros((n, n)); amp = 1.0; s = 0.0
    for o in range(octaves):
        tot += amp * _tile_noise(n, cx * 2 ** o, cy * 2 ** o, rng)
        s += amp; amp *= gain
    return tot / s


def _normal_from_height(h, strength):
    """由高度圖算法線貼圖（OpenGL 慣例，glTF 與 Blender 都用這個）。

    原理：表面在某點的斜率 = 高度的差分；法線 = normalize(−dh/dx, −dh/dy, 1)，再從 −1..1 映射到 0..1 存成顏色。
    np.roll 取左右、上下鄰居時會繞回另一邊，所以法線貼圖一樣無縫。
    """
    dx = (np.roll(h, -1, axis=1) - np.roll(h, 1, axis=1)) * 0.5
    dy = (np.roll(h, -1, axis=0) - np.roll(h, 1, axis=0)) * 0.5
    nx = -dx * strength; ny = -dy * strength; nz = np.ones_like(h)
    ln = np.sqrt(nx * nx + ny * ny + nz * nz)
    return np.stack([nx / ln * 0.5 + 0.5, ny / ln * 0.5 + 0.5, nz / ln * 0.5 + 0.5, np.ones_like(h)], -1)


def _rgba(rgb):
    """把 n×n×3 的顏色補上不透明的 alpha，並限制在 0–1。"""
    rgb = np.clip(rgb, 0, 1)
    return np.concatenate([rgb, np.ones(rgb.shape[:2] + (1,))], -1)


def _stamp_discs(img, rng, count, rmin, rmax, colors, n):
    """在貼圖上隨機蓋小圓點（磨石子的石粒、瓦礫裡的碎磚），座標取餘數讓圓點跨邊界時也無縫。"""
    for _ in range(count):
        cx, cy = rng.integers(0, n, 2)
        r = rng.uniform(rmin, rmax)
        ri = int(math.ceil(r))
        ys = (np.arange(cy - ri, cy + ri + 1)) % n
        xs = (np.arange(cx - ri, cx + ri + 1)) % n
        yy, xx = np.meshgrid(np.arange(-ri, ri + 1), np.arange(-ri, ri + 1), indexing='ij')
        # 用兩個不同半徑的橢圓讓石粒形狀不規則
        mask = (xx / (r * rng.uniform(0.6, 1.0))) ** 2 + (yy / r) ** 2 <= 1.0
        col = np.array(colors[rng.integers(0, len(colors))]) * rng.uniform(0.85, 1.1)
        sub = img[np.ix_(ys, xs)]
        sub[mask] = col
        img[np.ix_(ys, xs)] = sub


def tex_brick(n=1024, seed=11):
    """台灣紅磚牆（23×11×6 公分磚加 1 公分灰縫，順砌，每皮錯半塊）。貼圖代表 0.96 公尺寬 × 0.98 公尺高。

    回傳 (顏色, 法線)。每塊磚各自抽顏色（燒製溫度不同造成的紅、橙、深褐），邊緣有倒角與缺角。
    """
    rng = np.random.default_rng(seed)
    courses, per = 14, 4                       # 0.98 公尺 = 14 皮 × 7 公分；0.96 公尺 = 4 塊 × 24 公分
    ys = (np.arange(n) + 0.5) / n * courses
    xs = (np.arange(n) + 0.5) / n * per
    Y, X = np.meshgrid(ys, xs, indexing='ij')
    row = np.floor(Y).astype(int); fy = Y - row
    Xo = X + 0.5 * (row % 2)                   # 每隔一皮錯開半塊磚
    col = np.floor(Xo).astype(int); fx = Xo - col; col %= per
    # 到灰縫的距離（公尺）；負值表示這個像素在灰縫裡
    d = np.minimum(np.minimum(fx - 1 / 24, 1 - fx) * 0.24, np.minimum(fy - 1 / 7, 1 - fy) * 0.07)
    is_m = d < 0
    pal = np.array([(0.62, 0.28, 0.20), (0.55, 0.23, 0.17), (0.68, 0.34, 0.24),
                    (0.50, 0.26, 0.20), (0.42, 0.19, 0.15), (0.60, 0.31, 0.25)])
    idx = rng.integers(0, len(pal), (courses, per))
    tint = rng.uniform(0.86, 1.08, (courses, per))
    base = pal[idx[row, col]] * tint[row, col][..., None]
    n1 = _fbm(n, rng, 8, octaves=5)
    speck = rng.random((n, n))
    base = base * (0.84 + 0.3 * n1)[..., None] * (0.92 + 0.08 * speck)[..., None]
    # 稍微降低飽和度：老紅磚受日曬雨淋會偏灰，太鮮豔看起來像塑膠
    lum = base.mean(-1, keepdims=True)
    base = base * 0.86 + lum * 0.14
    mortar = np.array([0.60, 0.58, 0.53]) * (0.82 + 0.3 * _fbm(n, rng, 16, octaves=3))[..., None]
    rgb = np.where(is_m[..., None], mortar, base)
    grime = _fbm(n, rng, 2, octaves=3)
    rgb = rgb * (0.86 + 0.2 * grime)[..., None]
    chip = _fbm(n, rng, 32, octaves=3)
    h = np.clip(d / 0.004, 0, 1) * (0.9 + 0.1 * n1)          # 4 公釐倒角
    h = h - (chip > 0.7) * 0.6 * np.clip(1 - d / 0.012, 0, 1)  # 邊緣缺角
    h = np.where(is_m, -0.35 + 0.15 * chip, h)
    return _rgba(rgb), _normal_from_height(h, 3.0)


def tex_plaster(n=512, seed=21, color=(0.70, 0.69, 0.65), streaks=0.18):
    """水泥粉刷面（2 公尺見方）：大片色差、細砂紋、雨水往下流的直條水痕。回傳 (顏色, 法線)。"""
    rng = np.random.default_rng(seed)
    n1 = _fbm(n, rng, 4, octaves=6)
    fine = _fbm(n, rng, 64, octaves=2)
    streak = _fbm(n, rng, cx=32, cy=2, octaves=3)   # 橫向格點多、直向少 → 被拉成直條
    rgb = np.array(color) * (0.86 + 0.22 * n1)[..., None] * (0.95 + 0.07 * fine)[..., None]
    rgb = rgb * (1 - streaks * np.clip((streak - 0.5) * 3, 0, 1))[..., None]
    return _rgba(rgb), _normal_from_height(n1 * 2 + fine * 1.5, 1.2)


def tex_wood(n=512, seed=31, paint=(0.19, 0.33, 0.30)):
    """木板（1 公尺見方，木紋直向）。paint 有值時是油漆木門，油漆會斑駁露出木頭；None 是原木。回傳 (顏色, 法線)。"""
    rng = np.random.default_rng(seed)
    grain = _fbm(n, rng, cx=48, cy=3, octaves=4)
    rings = np.sin(grain * 40) * 0.5 + 0.5
    wood = np.array([0.42, 0.29, 0.18]) * (0.72 + 0.38 * rings)[..., None]
    if paint is None:
        return _rgba(wood), _normal_from_height(rings * 1.5, 1.5)
    wear = _fbm(n, rng, 6, octaves=5)
    m = np.clip((wear - 0.6) * 8, 0, 1)                      # 1 = 油漆剝落處
    pc = np.array(paint) * (0.88 + 0.18 * _fbm(n, rng, 16, octaves=3))[..., None]
    rgb = pc * (1 - m)[..., None] + wood * m[..., None]
    return _rgba(rgb), _normal_from_height(rings * 0.8 + (1 - m) * 1.2, 1.5)


def tex_terrazzo(n=512, seed=41):
    """磨石子地坪（1 公尺見方）：灰白底加上黑、白、綠、紅的石粒。回傳 (顏色, 法線)。"""
    rng = np.random.default_rng(seed)
    rgb = np.array([0.68, 0.66, 0.62]) * (0.9 + 0.12 * _fbm(n, rng, 4, octaves=4))[..., None]
    _stamp_discs(rgb, rng, 2600, 1.0, 4.5,
                 [(0.22, 0.22, 0.22), (0.9, 0.9, 0.87), (0.36, 0.45, 0.38), (0.58, 0.36, 0.30), (0.5, 0.5, 0.48)], n)
    return _rgba(rgb), _normal_from_height(_fbm(n, rng, 32, octaves=2), 0.4)


def tex_concrete(n=512, seed=51):
    """混凝土斷面與樓板（1 公尺見方）：灰色加骨材顆粒與氣孔。回傳 (顏色, 法線)。"""
    rng = np.random.default_rng(seed)
    rgb = np.array([0.55, 0.55, 0.53]) * (0.85 + 0.25 * _fbm(n, rng, 6, octaves=5))[..., None]
    _stamp_discs(rgb, rng, 1800, 1.0, 3.5, [(0.42, 0.41, 0.39), (0.66, 0.64, 0.6), (0.3, 0.3, 0.3)], n)
    return _rgba(rgb), _normal_from_height(_fbm(n, rng, 24, octaves=3) * 2, 1.5)


def tex_rubble(n=1024, seed=61):
    """瓦礫堆表面（4 公尺見方）：灰土上散著碎磚與水泥塊，縫隙偏暗。回傳 (顏色, 法線)。"""
    rng = np.random.default_rng(seed)
    base = _fbm(n, rng, 6, octaves=5)
    rgb = np.array([0.50, 0.46, 0.41]) * (0.75 + 0.4 * base)[..., None]
    _stamp_discs(rgb, rng, 1400, 3, 13, [(0.58, 0.26, 0.19), (0.48, 0.22, 0.16), (0.62, 0.33, 0.24)], n)
    _stamp_discs(rgb, rng, 900, 3, 11, [(0.6, 0.6, 0.57), (0.5, 0.5, 0.48), (0.7, 0.68, 0.64)], n)
    gaps = _fbm(n, rng, 48, octaves=2)
    rgb = rgb * (1 - 0.35 * np.clip((gaps - 0.55) * 4, 0, 1))[..., None]
    return _rgba(rgb), _normal_from_height(base * 6 + gaps * 3, 1.5)


def tex_asphalt(n=512, seed=71):
    """柏油路面（2 公尺見方，只用在預覽圖的地面，不匯出）。回傳 (顏色, 法線)。"""
    rng = np.random.default_rng(seed)
    rgb = np.array([0.17, 0.17, 0.17]) * (0.8 + 0.35 * _fbm(n, rng, 6, octaves=5))[..., None]
    _stamp_discs(rgb, rng, 3000, 0.8, 2.0, [(0.32, 0.31, 0.3), (0.1, 0.1, 0.1)], n)
    return _rgba(rgb), _normal_from_height(_fbm(n, rng, 64, octaves=2), 0.6)


def tex_cracks(n=1024, seed=81):
    """裂縫貼花（2×2 拼圖，每格 512 像素一條不同的裂縫，含分岔），回傳帶透明度的 RGBA。

    做法：隨機漫步（random walk）——從一點出發，每步方向小幅亂轉，沿路蓋越來越細的圓點；偶爾分岔出一條較短的支線。
    """
    rng = np.random.default_rng(seed)
    core = np.zeros((n, n))
    q = n // 2

    def walk(ox, oy, x, y, ang, width, length, depth):
        # [舊代碼備查 2026-12-01] ang += rng.normal(0, 0.32)：誤差一路累加，路徑會捲成線球，不像裂縫。
        # 改成「均值回歸」：每步先加小亂數，再把角度往主方向拉回 30%，整體維持直線、局部仍是鋸齒。
        # 自學關鍵字：mean reversion、Ornstein–Uhlenbeck process。
        base = ang
        for i in range(length):
            ang += rng.normal(0, 0.45)
            ang = base + 0.7 * (ang - base)
            x += math.cos(ang) * 2.0; y += math.sin(ang) * 2.0
            if not (6 < x < q - 6 and 6 < y < q - 6):
                return
            r = width * (0.35 + 0.65 * math.sin(math.pi * min(1.0, (i + 8) / length))) + 0.6   # 中段最寬、兩端收細
            ri = int(math.ceil(r)) + 1
            cx, cy = int(ox + x), int(oy + y)
            yy, xx = np.mgrid[-ri:ri + 1, -ri:ri + 1]
            dist = np.sqrt((xx + (ox + x - cx)) ** 2 + (yy + (oy + y - cy)) ** 2)
            a = np.clip(r + 0.5 - dist, 0, 1)
            sl = core[cy - ri:cy + ri + 1, cx - ri:cx + ri + 1]
            np.maximum(sl, a, out=sl)
            if depth < 2 and rng.random() < 0.02:
                walk(ox, oy, x, y, base + rng.choice([-1, 1]) * rng.uniform(0.5, 0.9), r * 0.6, int(length * 0.35), depth + 1)

    for k in range(4):
        ox, oy = (k % 2) * q, (k // 2) * q
        # [舊代碼備查 2026-12-01] walk(..., rng.uniform(2.2, 3.2), 260, 0)
        #   原因：貼花約 1 公尺大時 3 像素只有 6 公釐寬，預覽圖上幾乎看不見；加粗到 4.5–6.5 像素、拉長路徑。
        walk(ox, oy, q * 0.1, q * 0.12, math.radians(rng.uniform(38, 52)), rng.uniform(3.0, 4.5), 300, 0)
    # 裂縫旁邊淡淡的髒污暈開：用簡單的方框模糊
    halo = core.copy()
    for _ in range(6):
        halo = (halo + np.roll(halo, 2, 0) + np.roll(halo, -2, 0) + np.roll(halo, 2, 1) + np.roll(halo, -2, 1)) / 5
    alpha = np.clip(np.maximum(core, halo * 0.9), 0, 1)
    rgb = np.zeros((n, n, 3)) + np.array([0.06, 0.05, 0.045])
    return np.concatenate([rgb, alpha[..., None]], -1)


def tex_stain(n=512, seed=91):
    """雨水流痕貼花：上緣最深、往下淡出的直條髒污（窗台、簷口下方），回傳帶透明度的 RGBA。

    直條感來自「橫向格點多、直向格點少」的雜訊；再乘上由上往下的衰減與左右兩側的淡出，貼上牆時才不會看到方框邊。
    """
    rng = np.random.default_rng(seed)
    streak = _fbm(n, rng, cx=24, cy=1, octaves=4)
    blot = _fbm(n, rng, 4, octaves=4)
    v = np.linspace(0, 1, n)[:, None]           # 第 0 列在最下面，所以 v=1 是上緣
    u = np.linspace(0, 1, n)[None, :]
    fall = v ** 1.6
    edge = np.clip(np.minimum(u, 1 - u) * 6, 0, 1)
    alpha = np.clip((streak - 0.35) * 1.8, 0, 1) * fall * edge * (0.6 + 0.6 * blot)
    alpha = np.clip(alpha * 0.75, 0, 0.7)
    rgb = np.zeros((n, n, 3)) + np.array([0.13, 0.12, 0.10])
    return np.concatenate([rgb, alpha[..., None]], -1)


def _save_image(name, rgba, fmt, noncolor=False):
    """把 numpy 影像存成貼圖檔（JPEG 省空間；有透明度的用 PNG），再以檔案方式載回，讓 glTF 匯出時沿用原格式。"""
    os.makedirs(TEX_DIR, exist_ok=True)
    h, w = rgba.shape[:2]
    ext = '.png' if fmt == 'PNG' else '.jpg'
    path = os.path.join(TEX_DIR, name + ext)
    img = bpy.data.images.new(name + '_gen', w, h, alpha=True)
    img.pixels.foreach_set(np.clip(rgba, 0, 1).astype(np.float32).ravel())
    img.filepath_raw = path
    img.file_format = fmt
    try:
        img.save(filepath=path, quality=92)
    except TypeError:
        img.save()
    bpy.data.images.remove(img)
    return path


# 每個貼圖的產生函式與存檔格式。法線貼圖用 JPEG 95% 也夠，換來檔案小很多。
TEXTURES = {
    'brick': (tex_brick, 'JPEG'),
    'cement': (lambda: tex_plaster(512, 22, (0.68, 0.67, 0.63)), 'JPEG'),
    'plaster_cream': (lambda: tex_plaster(512, 23, (0.80, 0.77, 0.68), 0.25), 'JPEG'),
    'plaster_in': (lambda: tex_plaster(512, 24, (0.74, 0.80, 0.74), 0.05), 'JPEG'),
    'wood_green': (lambda: tex_wood(512, 31, (0.19, 0.33, 0.30)), 'JPEG'),
    'wood_raw': (lambda: tex_wood(512, 32, None), 'JPEG'),
    'terrazzo': (tex_terrazzo, 'JPEG'),
    'concrete': (tex_concrete, 'JPEG'),
    'rubble': (tex_rubble, 'JPEG'),
    'asphalt': (tex_asphalt, 'JPEG'),
}


def ensure_textures(force=False):
    """產生（或沿用已存在的）所有貼圖檔，回傳 {名稱: (顏色路徑, 法線路徑)}；裂縫貼花另外回傳單一路徑。"""
    out = {}
    for name, (fn, fmt) in TEXTURES.items():
        cp = os.path.join(TEX_DIR, name + '.jpg')
        npth = os.path.join(TEX_DIR, name + '_n.jpg')
        if force or not (os.path.exists(cp) and os.path.exists(npth)):
            t0 = time.time()
            col, nrm = fn()
            _save_image(name, col, fmt)
            _save_image(name + '_n', nrm, 'JPEG', noncolor=True)
            print(f'[tex] {name} {time.time() - t0:.1f}s')
        out[name] = (cp, npth)
    for name, fn in (('cracks', tex_cracks), ('stain', tex_stain)):
        cp = os.path.join(TEX_DIR, name + '.png')
        if force or not os.path.exists(cp):
            _save_image(name, fn(), 'PNG')
            print(f'[tex] {name}')
        out[name] = (cp, None)
    return out


# ───────────────────────── 材質 ─────────────────────────

def _srgb_to_linear(c):
    """sRGB 顏色轉線性（Principled BSDF 的顏色欄位與 glTF 的 baseColorFactor 都是線性值）。"""
    return tuple(((x + 0.055) / 1.055) ** 2.4 if x > 0.04045 else x / 12.92 for x in c)


# 名稱 → (貼圖名稱, UV 一格代表幾公尺 (寬, 高), 粗糙度, 金屬度, 純色 sRGB)
MATERIALS = {
    'brick': ('brick', (0.96, 0.98), 0.85, 0.0, None),
    'cement': ('cement', (2.0, 2.0), 0.9, 0.0, None),
    'plaster_cream': ('plaster_cream', (2.0, 2.0), 0.9, 0.0, None),
    'plaster_in': ('plaster_in', (2.0, 2.0), 0.9, 0.0, None),
    'wood_green': ('wood_green', (1.0, 1.0), 0.7, 0.0, None),
    'wood_raw': ('wood_raw', (1.0, 1.0), 0.8, 0.0, None),
    'terrazzo': ('terrazzo', (1.0, 1.0), 0.4, 0.0, None),
    'concrete': ('concrete', (1.0, 1.0), 0.92, 0.0, None),
    'rubble': ('rubble', (4.0, 4.0), 0.95, 0.0, None),
    'asphalt': ('asphalt', (2.0, 2.0), 0.9, 0.0, None),
    # 名稱含 window：V1 的 ModelLibrary 會把它換成晚上會亮的共用窗戶材質
    'window_glass': (None, None, 0.06, 0.0, (0.07, 0.09, 0.10)),
    'iron': (None, None, 0.55, 0.9, (0.30, 0.22, 0.17)),
    'glaze_green': (None, None, 0.25, 0.0, (0.20, 0.47, 0.38)),
    'crack_decal': ('cracks', None, 0.9, 0.0, None),
    'stain_decal': ('stain', None, 0.9, 0.0, None),
}


def _principled(mat):
    """取出材質裡的 Principled BSDF 節點（Blender 5 新材質預設就有節點樹）。"""
    try:
        mat.use_nodes = True       # Blender 5 起這個屬性已棄用（永遠有節點），舊版仍需要
    except Exception:
        pass
    return next(nd for nd in mat.node_tree.nodes if nd.type == 'BSDF_PRINCIPLED')


def build_materials(tex):
    """依 MATERIALS 表建出全部材質，回傳 {名稱: 材質}。UV 比例記在材質的自訂屬性 uv，給 box_uv 用。"""
    mats = {}
    for name, (tname, uv, rough, metal, color) in MATERIALS.items():
        m = bpy.data.materials.new(name)
        bsdf = _principled(m)
        nt = m.node_tree
        bsdf.inputs['Roughness'].default_value = rough
        bsdf.inputs['Metallic'].default_value = metal
        if color is not None:
            bsdf.inputs['Base Color'].default_value = (*_srgb_to_linear(color), 1.0)
        if tname:
            cpath, npath = tex[tname]
            im = nt.nodes.new('ShaderNodeTexImage')
            im.image = bpy.data.images.load(cpath, check_existing=True)
            nt.links.new(im.outputs['Color'], bsdf.inputs['Base Color'])
            if name.endswith('_decal'):
                nt.links.new(im.outputs['Alpha'], bsdf.inputs['Alpha'])
                try:
                    m.surface_render_method = 'BLENDED'
                except Exception:
                    m.blend_method = 'BLEND'
            if npath:
                ni = nt.nodes.new('ShaderNodeTexImage')
                ni.image = bpy.data.images.load(npath, check_existing=True)
                ni.image.colorspace_settings.name = 'Non-Color'   # 法線是向量資料，不能做 sRGB 轉換
                nm = nt.nodes.new('ShaderNodeNormalMap')
                nt.links.new(ni.outputs['Color'], nm.inputs['Color'])
                nt.links.new(nm.outputs['Normal'], bsdf.inputs['Normal'])
        if uv:
            m['uv'] = uv
        mats[name] = m
    return mats


# ───────────────────────── 幾何零件 ─────────────────────────

def mesh_obj(name, bm, mat, smooth=False, auto_uv=True):
    """把 bmesh 轉成物件並放進場景。auto_uv=False 的物件（貼花）保留自己的 UV，不做世界座標投影。"""
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    for p in me.polygons:
        p.use_smooth = smooth
    if mat is not None:
        me.materials.append(mat)
    obj = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(obj)
    obj['auto_uv'] = auto_uv
    return obj


def box(name, mn, mx, mat):
    """用最小角與最大角建一個方塊（世界座標）。"""
    bm = bmesh.new()
    c = (Vector(mn) + Vector(mx)) / 2
    s = Vector(mx) - Vector(mn)
    bmesh.ops.create_cube(bm, size=1.0, matrix=Matrix.Translation(c) @ Matrix.Diagonal((s.x, s.y, s.z, 1)))
    return mesh_obj(name, bm, mat)


def prism(name, pts, axis, lo, hi, mat):
    """把 2D 輪廓擠出成柱體：axis='y' 時輪廓是 (x, z)、沿 y 擠出；axis='x' 時輪廓是 (y, z)、沿 x 擠出。

    用途：拱形門窗的切割體、拱圈飾帶、山頭。輪廓要是不自交的多邊形（可以凹）。
    """
    bm = bmesh.new()
    if axis == 'y':
        a = [bm.verts.new((p, lo, q)) for p, q in pts]
        b = [bm.verts.new((p, hi, q)) for p, q in pts]
    else:
        a = [bm.verts.new((lo, p, q)) for p, q in pts]
        b = [bm.verts.new((hi, p, q)) for p, q in pts]
    bm.faces.new(a)
    bm.faces.new(list(reversed(b)))
    k = len(pts)
    for i in range(k):
        j = (i + 1) % k
        bm.faces.new((a[i], a[j], b[j], b[i]))
    return mesh_obj(name, bm, mat)


def arch_geom(x0, x1, zs, rise):
    """弓形拱（segmental arch）的幾何：給拱腳寬度與拱高，回傳圓心 (xc, zc) 與半徑 r。

    公式：弦長 c、矢高 h 的圓弧半徑 r = (c²/4 + h²) / (2h)，圓心在拱頂往下 r 的位置。
    """
    c = x1 - x0
    r = (c * c / 4 + rise * rise) / (2 * rise)
    return (x0 + x1) / 2, zs + rise - r, r


def arch_pts(x0, x1, zb, zs, rise, seg=14):
    """拱形開口輪廓：下緣 zb、拱腳高度 zs、拱高 rise（0 就是長方形）。弧線只取中間點，避免和拱腳重複頂點。"""
    pts = [(x0, zb), (x1, zb), (x1, zs)]
    if rise > 0:
        xc, zc, r = arch_geom(x0, x1, zs, rise)
        a1 = math.atan2(zs - zc, x1 - xc)
        a0 = math.pi - a1
        for i in range(1, seg):
            a = a1 + (a0 - a1) * i / seg
            pts.append((xc + r * math.cos(a), zc + r * math.sin(a)))
    pts.append((x0, zs))
    return pts


def ring_pts(xc, zc, r_in, r_out, zs, seg=14):
    """拱圈飾帶輪廓：外弧（右到左）接內弧（左到右），兩端都切齊拱腳高度 zs。"""
    ai = math.asin(max(-1, min(1, (zs - zc) / r_in)))
    ao = math.asin(max(-1, min(1, (zs - zc) / r_out)))
    outer = [(xc + r_out * math.cos(a), zc + r_out * math.sin(a))
             for a in np.linspace(ao, math.pi - ao, seg + 1)]
    inner = [(xc + r_in * math.cos(a), zc + r_in * math.sin(a))
             for a in np.linspace(math.pi - ai, ai, seg + 1)]
    return outer + inner


def lathe(name, prof, cx, cy, z0, seg, mat):
    """車床體：把 (高度, 半徑) 輪廓繞 z 軸轉一圈，用來做綠釉花瓶欄杆。"""
    bm = bmesh.new()
    rings = []
    for z, r in prof:
        rings.append([bm.verts.new((cx + r * math.cos(2 * math.pi * i / seg),
                                    cy + r * math.sin(2 * math.pi * i / seg), z0 + z)) for i in range(seg)])
    for a, b in zip(rings, rings[1:]):
        for i in range(seg):
            j = (i + 1) % seg
            bm.faces.new((a[i], a[j], b[j], b[i]))
    bm.faces.new(list(reversed(rings[0])))
    bm.faces.new(rings[-1])
    return mesh_obj(name, bm, mat, smooth=True)


def cyl(name, center, r, depth, axis, seg, mat):
    """圓柱：axis 是 'x'、'y' 或 'z'，用在徽飾圓盤、鋼筋。"""
    bm = bmesh.new()
    rot = {'x': Matrix.Rotation(math.pi / 2, 4, 'Y'), 'y': Matrix.Rotation(math.pi / 2, 4, 'X'), 'z': Matrix()}[axis]
    bmesh.ops.create_cone(bm, cap_ends=True, cap_tris=False, segments=seg, radius1=r, radius2=r,
                          depth=depth, matrix=Matrix.Translation(center) @ rot)
    return mesh_obj(name, bm, mat)


def jagged_blob(name, center, radii, seed, rough=0.35, subdiv=3, hi=0.0):
    """不規則的破壞體：細分的球，每個頂點依 3D 雜訊往內外推，用來在牆上「咬」出崩落缺口。

    rough 控制大起伏；hi 控制高頻鋸齒（磚牆斷口的參差感），hi>0 時建議 subdiv=4 才有足夠頂點表現細節。
    """
    bm = bmesh.new()
    bmesh.ops.create_icosphere(bm, subdivisions=subdiv, radius=1.0)
    off = Vector((seed * 13.1, seed * 7.7, seed * 3.3))
    for v in bm.verts:
        nrm = v.co.normalized()
        d = 1 + rough * noise.noise(nrm * 1.8 + off) + 0.5 * rough * noise.noise(nrm * 4.5 + off * 2)
        if hi:
            d += hi * noise.noise(nrm * 11.0 + off * 3) + 0.5 * hi * noise.noise(nrm * 23.0 + off * 4)
        v.co = Vector((nrm.x * radii[0] * d, nrm.y * radii[1] * d, nrm.z * radii[2] * d)) + Vector(center)
    return mesh_obj(name, bm, None)


def height_cutter(name, xr, yr, hfunc, top=30.0, res=0.25):
    """切掉某個起伏曲面以上全部東西的切割體：網格頂點高度由 hfunc(x, y) 決定，再往上擠出成封閉實體。"""
    bm = bmesh.new()
    nx = int((xr[1] - xr[0]) / res) + 1
    ny = int((yr[1] - yr[0]) / res) + 1
    vs = [[bm.verts.new((xr[0] + i * res, yr[0] + j * res, hfunc(xr[0] + i * res, yr[0] + j * res)))
           for i in range(nx)] for j in range(ny)]
    faces = [bm.faces.new((vs[j][i], vs[j][i + 1], vs[j + 1][i + 1], vs[j + 1][i]))
             for j in range(ny - 1) for i in range(nx - 1)]
    ext = bmesh.ops.extrude_face_region(bm, geom=faces)
    for v in [e for e in ext['geom'] if isinstance(e, bmesh.types.BMVert)]:
        v.co.z = top
    return mesh_obj(name, bm, None)


def heightfield(name, xr, yr, hfunc, mat, res=0.2):
    """地面起伏網格（瓦礫堆）：只有上表面，底部貼地看不到所以不封口。"""
    bm = bmesh.new()
    nx = int((xr[1] - xr[0]) / res) + 1
    ny = int((yr[1] - yr[0]) / res) + 1
    vs = [[bm.verts.new((xr[0] + i * res, yr[0] + j * res, hfunc(xr[0] + i * res, yr[0] + j * res)))
           for i in range(nx)] for j in range(ny)]
    for j in range(ny - 1):
        for i in range(nx - 1):
            bm.faces.new((vs[j][i], vs[j][i + 1], vs[j + 1][i + 1], vs[j + 1][i]))
    return mesh_obj(name, bm, mat, smooth=True)


def chunk(name, size, seed, mat):
    """一塊不規則碎塊（水泥塊、斷磚團），建在原點，之後用 matrix_world 擺放。"""
    bm = bmesh.new()
    bmesh.ops.create_icosphere(bm, subdivisions=1, radius=1.0)
    off = Vector((seed * 1.7, seed * 2.9, seed * 0.3))
    for v in bm.verts:
        d = 1 + 0.35 * noise.noise(v.co * 1.5 + off)
        v.co = Vector((v.co.x * size[0], v.co.y * size[1], v.co.z * size[2])) * d
    return mesh_obj(name, bm, mat)


def drop_z(x, y, z0=12.0):
    """從 (x, y, z0) 往下打一條射線，回傳碰到的第一個表面高度；沒碰到回傳 None。用來把碎磚放在切過之後真正還在的樓板上。"""
    bpy.context.view_layer.update()
    dg = bpy.context.evaluated_depsgraph_get()
    hit, loc, *_ = bpy.context.scene.ray_cast(dg, Vector((x, y, z0)), Vector((0, 0, -1)))
    return loc.z if hit else None


def place(obj, loc, rot=(0, 0, 0)):
    """設定物件位置與旋轉（XYZ 尤拉角，弧度）。"""
    from mathutils import Euler
    obj.matrix_world = Matrix.Translation(loc) @ Euler(rot, 'XYZ').to_matrix().to_4x4()
    return obj


# ───────────────────────── 布林、UV、合併 ─────────────────────────

def alive(o):
    """物件是否還存在。已被 bpy.data.objects.remove 刪掉的物件，讀 .name 會丟 ReferenceError，所以要包起來判斷。"""
    try:
        return o.name in bpy.data.objects
    except ReferenceError:
        return False


def _world_bbox(o):
    """物件在世界座標的外框 (最小角, 最大角)。"""
    pts = [o.matrix_world @ Vector(c) for c in o.bound_box]
    return (Vector((min(p.x for p in pts), min(p.y for p in pts), min(p.z for p in pts))),
            Vector((max(p.x for p in pts), max(p.y for p in pts), max(p.z for p in pts))))


def _overlap(a, b):
    """兩個物件的外框是否相交（先用外框粗篩，省掉不必要的布林運算）。"""
    (a0, a1), (b0, b1) = _world_bbox(a), _world_bbox(b)
    return all(a0[i] <= b1[i] and b0[i] <= a1[i] for i in range(3))


def cut(objs, cutter, remove_cutter=True):
    """用切割體從一組物件挖掉重疊部分（布林差集，EXACT 解算器），挖空的物件直接刪掉。

    為什麼不用 bpy.ops.object.modifier_apply：背景模式沒有視窗，運算子常因 context 不對而失敗；
    改成「加修改器 → 取評估後的網格 → 換掉原網格」，純資料操作，不依賴視窗。
    回傳仍存在的物件清單。
    """
    keep = []
    dg = bpy.context.evaluated_depsgraph_get()
    for o in objs:
        if not alive(o):
            continue
        if not _overlap(o, cutter):
            keep.append(o)
            continue
        mats = list(o.data.materials)
        mod = o.modifiers.new('cut', 'BOOLEAN')
        mod.operation = 'DIFFERENCE'
        mod.object = cutter
        mod.solver = 'EXACT'
        dg.update()
        me = bpy.data.meshes.new_from_object(o.evaluated_get(dg))
        o.modifiers.remove(mod)
        old = o.data
        o.data = me
        bpy.data.meshes.remove(old)
        if not me.materials:
            for m in mats:
                me.materials.append(m)
        if len(me.polygons) == 0:
            bpy.data.objects.remove(o)
        else:
            o['was_cut'] = True     # 給 remove_floating 判斷：只有被切過的零件才可能變成浮空殘片
            keep.append(o)
    if remove_cutter:
        bpy.data.objects.remove(cutter)
    return keep


def _bvh(o):
    """把物件的網格（套上世界變換）建成 BVH 樹，用來快速查「某點到這個物件表面的最近距離」。"""
    from mathutils.bvhtree import BVHTree
    mw = o.matrix_world
    return BVHTree.FromPolygons([mw @ v.co for v in o.data.vertices], [tuple(p.vertices) for p in o.data.polygons])


def remove_floating(objs, tol=0.01, passes=3):
    """刪掉切割後懸空的殘片：被切過、底部離地超過 0.2 公尺的零件，如果沒有任何一個頂點在 tol 公尺內碰到其他零件，
    就視為沒有支撐（例如底下壁柱已經崩掉、只剩一小片的柱帽）。

    [舊代碼備查 2026-12-01] 第一版從底面往下打射線、8 公分內碰不到就刪：
      但屋頂板、樓板是靠兩側牆撐住的，正下方本來就是室內空間，結果整片被誤刪。改成「有沒有碰到任何其他零件」。
    為什麼只檢查被切過的零件：原本就懸挑的構件（簷口、招牌）在完好版是合理的，不能誤刪。
    刪掉一塊可能讓另一塊失去支撐，所以最多重複 passes 輪。回傳保留下來的物件清單。
    """
    # 「有接觸」的三種情況（任一成立就算有支撐）：
    #   1. 兩者的三角面互相穿插（BVHTree.overlap）：嵌進牆裡的腰帶飾、窗台
    #   2. 這塊的頂點貼在對方表面上：放在樓板上的家具
    #   3. 對方的頂點貼在這塊表面上：桌腳撐著桌面，但桌面的角不在桌腳正上方
    # [舊代碼備查 2026-12-01] 第二版只查情況 2，嵌入式與疊放的零件被誤刪（腰帶飾、窗台、桌面）。
    objs = [o for o in objs if alive(o)]
    for _ in range(passes):
        solid = [o for o in objs if o.get('auto_uv', True)]          # 貼花不算支撐
        trees = {o.name: (_bvh(o), _world_bbox(o), [o.matrix_world @ v.co for v in o.data.vertices]) for o in solid}
        removed = []
        for o in solid:
            mn, mx = _world_bbox(o)
            if not o.get('was_cut') or mn.z < 0.2:
                continue
            my_tree, _, pts = trees[o.name]
            ok = False
            for other in solid:
                if other is o or other.name in removed:
                    continue
                tree, (b0, b1), opts = trees[other.name]
                if not all(b0[i] - tol <= mx[i] and mn[i] <= b1[i] + tol for i in range(3)):
                    continue                                            # 外框都碰不到，免查
                if (my_tree.overlap(tree)
                        or any(tree.find_nearest(p, tol)[0] is not None for p in pts)
                        or any(my_tree.find_nearest(q, tol)[0] is not None for q in opts)):
                    ok = True
                    break
            if not ok:
                print(f'[floating] 刪除懸空殘片 {o.name}（底部 z={mn.z:.2f}）')
                removed.append(o.name)
        if not removed:
            break
        for name in removed:
            bpy.data.objects.remove(bpy.data.objects[name])
        objs = [o for o in objs if alive(o)]
    return objs


def box_uv(obj):
    """世界座標方塊投影 UV：依面的朝向選 XY、YZ 或 XZ 平面，再除以材質的「一格幾公尺」。

    好處：不管零件多大、被切成什麼形狀，同一種材質的磚塊大小都一致，相鄰零件的磚縫也對得上。
    """
    if not obj.get('auto_uv', True) or not obj.data.materials:
        return
    sc = obj.data.materials[0].get('uv')
    if not sc:
        return
    su, sv = sc[0], sc[1]
    mw = obj.matrix_world
    nmat = mw.to_3x3().inverted().transposed()
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    uv = bm.loops.layers.uv.verify()
    for f in bm.faces:
        n = nmat @ f.normal
        ax, ay, az = abs(n.x), abs(n.y), abs(n.z)
        for lp in f.loops:
            co = mw @ lp.vert.co
            if az >= ax and az >= ay:
                u, v = co.x, co.y
            elif ax >= ay:
                u, v = co.y, co.z
            else:
                u, v = co.x, co.z
            lp[uv].uv = (u / su, v / sv)
    bm.to_mesh(obj.data)
    bm.free()


def join_all(name, objs):
    """把多個物件合併成一個網格（材質槽依名稱重新對應），變換都烘進頂點，最後的物件原點就是世界原點。"""
    bm = bmesh.new()
    mats = []
    for o in objs:
        me = o.data.copy()
        me.transform(o.matrix_world)
        slot_map = []
        for m in me.materials:
            if m not in mats:
                mats.append(m)
            slot_map.append(mats.index(m))
        for p in me.polygons:
            p.material_index = slot_map[p.material_index] if slot_map else 0
        if not me.uv_layers:
            me.uv_layers.new(name='UVMap')
        else:
            me.uv_layers[0].name = 'UVMap'   # 名稱一致，from_mesh 合併時 UV 才會落在同一層
        bm.from_mesh(me)
        bpy.data.meshes.remove(me)
    out = bpy.data.meshes.new(name)
    bm.to_mesh(out)
    bm.free()
    for m in mats:
        out.materials.append(m)
    for o in objs:
        bpy.data.objects.remove(o)
    obj = bpy.data.objects.new(name, out)
    bpy.context.scene.collection.objects.link(obj)
    return obj


def tri_count(obj):
    """物件的三角面數（四邊形算 2 個，n 邊形算 n−2 個）。"""
    obj.data.calc_loop_triangles()
    return len(obj.data.loop_triangles)


def export_glb(obj, path):
    """只匯出指定物件成 .glb（貼圖內嵌、+Y Up）。"""
    os.makedirs(os.path.dirname(path), exist_ok=True)
    for o in bpy.context.scene.objects:
        o.select_set(False)
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj
    bpy.ops.export_scene.gltf(filepath=path, export_format='GLB', use_selection=True,
                              export_yup=True, export_apply=True, export_image_format='AUTO')


# ───────────────────────── 預覽渲染 ─────────────────────────

def look_at(obj, target):
    """讓相機或燈光朝向目標點（物件的 −Z 軸對準目標，Y 軸朝上）。"""
    d = Vector(target) - obj.location
    obj.rotation_euler = d.to_track_quat('-Z', 'Y').to_euler()


VIEWS = {
    # 名稱: (相機位置, 注視點)。front-left 是正式預覽圖；其他視角給自查用
    'front-left': ((-8.5, -15.5, 3.0), (0.3, -3.5, 4.3)),
    'front-right': ((8.5, -15.5, 3.0), (-0.3, -3.5, 4.3)),
    'top-right': ((9.0, -12.0, 12.0), (0.0, -2.0, 4.0)),
}


def preview_stage(mats, samples=48, res=(1280, 800), view='front-left'):
    """搭預覽用的攝影棚：柏油地面、太陽、天空色、相機，Cycles CPU 低取樣加降噪。這些東西不匯出。"""
    sc = bpy.context.scene
    sc.render.engine = 'CYCLES'
    sc.cycles.device = 'CPU'
    sc.cycles.samples = samples
    sc.cycles.use_denoising = True
    sc.render.resolution_x, sc.render.resolution_y = res
    sc.render.resolution_percentage = 100
    sc.render.image_settings.file_format = 'PNG'
    try:
        sc.view_settings.view_transform = 'AgX'
    except Exception:
        pass
    w = bpy.data.worlds.new('sky')
    sc.world = w
    try:
        w.use_nodes = True
    except Exception:
        pass
    bg = next(nd for nd in w.node_tree.nodes if nd.type == 'BACKGROUND')
    bg.inputs['Color'].default_value = (0.42, 0.55, 0.78, 1)
    bg.inputs['Strength'].default_value = 0.9
    ground = box('ground', (-25, -25, -0.02), (25, 25, -0.005), mats['asphalt'])
    box_uv(ground)
    sun_d = bpy.data.lights.new('sun', 'SUN')
    sun_d.energy = 4.0
    sun_d.angle = math.radians(1.5)
    sun_d.color = (1.0, 0.95, 0.88)
    sun = bpy.data.objects.new('sun', sun_d)
    sc.collection.objects.link(sun)
    sun.location = (-6, -10, 12)
    look_at(sun, (0, 0, 0))
    cam_d = bpy.data.cameras.new('cam')
    cam_d.lens = 32
    cam = bpy.data.objects.new('cam', cam_d)
    sc.collection.objects.link(cam)
    cam.location, target = VIEWS[view]
    look_at(cam, target)
    sc.camera = cam


def render(path):
    """渲染目前場景到 PNG，回傳花費秒數。"""
    os.makedirs(os.path.dirname(path), exist_ok=True)
    bpy.context.scene.render.filepath = path
    t0 = time.time()
    bpy.ops.render.render(write_still=True)
    return time.time() - t0


def contact_sheet(paths, out):
    """把 4 張預覽圖縮一半拼成 2×2 總表（左上、右上、左下、右下依 paths 順序）。"""
    imgs = [bpy.data.images.load(p) for p in paths]
    w, h = imgs[0].size
    arrs = []
    for im in imgs:
        a = np.empty(w * h * 4, dtype=np.float32)
        im.pixels.foreach_get(a)
        a = a.reshape(h, w, 4)
        arrs.append((a[0::2, 0::2] + a[1::2, 0::2] + a[0::2, 1::2] + a[1::2, 1::2]) / 4)
    hh, hw = h // 2, w // 2
    sheet = np.zeros((h, w, 4), dtype=np.float32)
    # Blender 影像的第 0 列在最下面，所以「上排」是後半段的列
    sheet[hh:, :hw] = arrs[0]; sheet[hh:, hw:] = arrs[1]
    sheet[:hh, :hw] = arrs[2]; sheet[:hh, hw:] = arrs[3]
    sheet[hh - 2:hh + 2, :, :3] = 1.0          # 白色分隔線
    sheet[:, hw - 2:hw + 2, :3] = 1.0
    img = bpy.data.images.new('sheet', w, h, alpha=True)
    img.pixels.foreach_set(sheet.ravel())
    img.filepath_raw = out
    img.file_format = 'PNG'
    img.save()
