# -*- coding: utf-8 -*-
"""紅磚街屋樣品（戰後到起飛年代）：完好、裂縫、半毀、全毀四個版本，匯出 .glb 並渲染預覽圖。

執行（在 repo 根目錄）：
  blender -b --factory-startup --python art/blender/house_redbrick.py -- [--states intact,cracked,halfruin,ruin]
                                                                       [--samples 48] [--no-render] [--retex]

建築樣式：面寬 4.6 公尺、進深 11 公尺的兩層紅磚街屋。
  一樓：3 公尺深的騎樓（亭仔腳），正面一個弓形大拱、兩側對鄰居開拱（騎樓是連續的公共走廊），
        店面是油漆木板門加上方的玻璃氣窗與招牌。
  二樓：兩扇弓形拱窗（木框、格子玻璃、水泥窗台與拱圈、拱心石），兩側磚造壁柱。
  屋頂：水泥簷口加齒飾、女兒牆嵌綠釉花瓶欄杆，中央水泥山頭與圓形徽飾。
樣品只用腳本參數化建模；正式量產時拆成素材規格書第六節的模組零件。
"""
import math
import os
import random
import sys
import time

import bpy
from mathutils import Matrix, Vector

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import kit  # noqa: E402  （要先把本資料夾加進 sys.path 才能匯入）

# ───────── 尺寸（公尺） ─────────
HW = 2.3          # 半面寬
YF, YB = -5.5, 5.5  # 正面、背面
T = 0.24          # 磚牆厚（一塊磚長加灰縫）
Z1 = 3.6          # 二樓樓板底
ZR = 6.9          # 屋頂板底
ZT = 7.1          # 屋頂板頂
PAR = 8.1         # 女兒牆頂
YS = -2.5         # 店面牆（騎樓深 3 公尺）

KEY = 'house.redbrick.{}.lod0'
STATES = ['intact', 'cracked', 'halfruin', 'ruin']


def build_base(M):
    """建出完好的街屋，回傳 parts：所有零件清單 all，加上損毀時要點名的零件。"""
    P = {'all': []}

    def add(o, tag=None):
        P['all'].append(o)
        if tag:
            P.setdefault(tag, []).append(o)
        return o

    # 地坪：騎樓與室內都是磨石子，比路面高 15 公分
    add(kit.box('floor', (-HW, YF, 0), (HW, YB, 0.15), M['terrazzo']))

    # ── 一樓正面：大拱 + 兩根壁柱 ──
    front1 = add(kit.box('front1', (-HW, YF, 0.15), (HW, YF + 0.5, Z1), M['brick']), 'front1')
    ax0, ax1, azs, arise = -1.75, 1.75, 2.55, 0.55
    kit.cut([front1], kit.prism('c', kit.arch_pts(ax0, ax1, 0.0, azs, arise), 'y', YF - 0.1, YF + 0.6, None))
    xc, zc, r = kit.arch_geom(ax0, ax1, azs, arise)
    add(kit.prism('arch_band', kit.ring_pts(xc, zc, r, r + 0.15, azs), 'y', YF - 0.03, YF + 0.02, M['cement']))
    add(kit.box('arch_key', (-0.13, YF - 0.05, azs + arise - 0.06), (0.13, YF + 0.02, azs + arise + 0.26), M['cement']))
    for s in (-1, 1):
        xa, xb = sorted((s * (HW + 0.03), s * 1.72))
        add(kit.box('plinth', (xa, YF - 0.03, 0.15), (xb, YF + 0.53, 0.75), M['cement']), 'pillar')
        add(kit.box('impost', (xa, YF - 0.04, 2.42), (xb, YF + 0.54, 2.58), M['cement']), 'pillar')

    # ── 側牆（共用牆）：騎樓段開拱通往鄰居 ──
    for s, tag in ((-1, 'sideL'), (1, 'sideR')):
        xa, xb = sorted((s * HW, s * (HW - T)))
        w = add(kit.box('side', (xa, YF + 0.24, 0), (xb, YB, 7.6), M['brick']), tag)
        kit.cut([w], kit.prism('c', kit.arch_pts(-5.0, -2.6, 0.0, 2.35, 0.35), 'x', xa - 0.1, xb + 0.1, None))

    # ── 店面牆：米色粉刷、油漆木板門、玻璃氣窗、招牌 ──
    shop = add(kit.box('shopwall', (-HW + T, YS - 0.1, 0.15), (HW - T, YS + 0.1, Z1), M['plaster_cream']))
    kit.cut([shop], kit.box('c', (-1.65, YS - 0.3, 0.1), (1.65, YS + 0.3, 2.95), None))
    bw = 3.3 / 8
    for i in range(8):
        x0 = -1.65 + i * bw
        add(kit.box('door', (x0 + 0.006, YS - 0.03, 0.17), (x0 + bw - 0.006, YS + 0.02, 2.45), M['wood_green']), 'door')
    add(kit.box('threshold', (-1.65, YS - 0.06, 0.15), (1.65, YS + 0.06, 0.18), M['wood_raw']))
    add(kit.box('transom_rail', (-1.65, YS - 0.04, 2.45), (1.65, YS + 0.04, 2.53), M['wood_green']))
    add(kit.box('transom_head', (-1.65, YS - 0.04, 2.9), (1.65, YS + 0.04, 2.95), M['wood_green']))
    add(kit.box('transom_glass', (-1.65, YS - 0.005, 2.53), (1.65, YS + 0.005, 2.9), M['window_glass']))
    for i in range(1, 8):
        x = -1.65 + i * bw
        add(kit.box('transom_bar', (x - 0.018, YS - 0.03, 2.53), (x + 0.018, YS + 0.03, 2.9), M['wood_green']))
    add(kit.box('sign', (-1.45, YS - 0.18, 3.0), (1.45, YS - 0.1, 3.45), M['wood_green']), 'sign')

    # ── 樓板、腰帶飾、屋頂板、簷口 ──
    add(kit.box('slab2', (-HW + T, YF + 0.24, Z1), (HW - T, YB - T, Z1 + 0.2), M['plaster_in']), 'slab2')
    add(kit.box('floor2', (-HW + T, YF + 0.24, Z1 + 0.2), (HW - T, YB - T, Z1 + 0.22), M['wood_raw']), 'slab2')
    add(kit.box('belt', (-HW - 0.05, YF - 0.08, 3.55), (HW + 0.05, YF + 0.1, 3.8), M['cement']), 'belt')
    add(kit.box('belt2', (-HW - 0.03, YF - 0.04, 3.8), (HW + 0.03, YF + 0.1, 3.86), M['cement']), 'belt')
    add(kit.box('roof', (-HW + T, YF + 0.24, ZR), (HW - T, YB - T, ZT), M['concrete']), 'roof')
    add(kit.box('cornice', (-HW - 0.08, YF - 0.14, 6.85), (HW + 0.08, YF + 0.1, 7.0), M['cement']), 'cornice')
    add(kit.box('cornice2', (-HW - 0.12, YF - 0.2, 7.0), (HW + 0.12, YF + 0.1, ZT), M['cement']), 'cornice')
    for i in range(21):
        x = -2.2 + i * 0.22
        add(kit.box('dentil', (x - 0.04, YF - 0.1, 6.77), (x + 0.04, YF, 6.85), M['cement']), 'cornice')

    # ── 二樓正面：磚牆、壁柱、兩扇拱窗 ──
    front2 = add(kit.box('front2', (-HW, YF, Z1), (HW, YF + T, ZT), M['brick']), 'front2')
    for s in (-1, 1):
        xa, xb = sorted((s * HW, s * 1.92))
        add(kit.box('pilaster', (xa, YF - 0.05, 3.86), (xb, YF, 6.77), M['brick']), 'front2')
    for xcw, tag in ((-1.05, 'L'), (1.05, 'R')):
        window_2f(xcw, front2, M, P, tag, add)

    # ── 女兒牆、綠釉花瓶欄杆、山頭、徽飾 ──
    par = add(kit.box('parapet', (-HW, YF, ZT), (HW, YF + T, PAR), M['brick']), 'parapet')
    for x0, x1 in ((-2.0, -0.75), (0.75, 2.0)):
        kit.cut([par], kit.box('c', (x0, YF - 0.1, 7.3), (x1, YF + T + 0.1, 7.85), None))
        prof = [(0, 0.06), (0.06, 0.06), (0.1, 0.045), (0.22, 0.075), (0.36, 0.04), (0.45, 0.055), (0.55, 0.055)]
        for k in range(5):
            x = x0 + (x1 - x0) * (k + 0.5) / 5
            add(kit.lathe('baluster', prof, x, YF + 0.12, 7.3, 10, M['glaze_green']), 'baluster')
    add(kit.box('coping', (-HW - 0.04, YF - 0.05, PAR), (HW + 0.04, YF + T + 0.05, PAR + 0.08), M['cement']), 'parapet')
    for s in (-1, 1):
        xa, xb = sorted((s * HW, s * 1.92))
        add(kit.box('post', (xa, YF - 0.05, ZT), (xb, YF + T, PAR + 0.25), M['brick']), 'parapet')
        add(kit.box('post_cap', (xa - 0.04, YF - 0.09, PAR + 0.25), (xb + 0.04, YF + T + 0.04, PAR + 0.33), M['cement']), 'parapet')
    ped = [(-1.15, PAR + 0.08), (1.15, PAR + 0.08)]
    for i in range(11):
        t = i / 10
        ped.append((1.15 - 0.7 * t, PAR + 0.2 + 0.6 * (1 - math.cos(t * math.pi)) / 2))
    for i in range(11):
        t = i / 10
        ped.append((-0.45 - 0.7 * t, PAR + 0.8 - 0.6 * (1 - math.cos(t * math.pi)) / 2))
    add(kit.prism('pediment', ped, 'y', YF, YF + 0.2, M['cement']), 'pediment')
    add(kit.cyl('medal', (0, YF - 0.03, PAR + 0.45), 0.25, 0.06, 'y', 24, M['cement']), 'pediment')
    add(kit.cyl('medal_in', (0, YF - 0.065, PAR + 0.45), 0.18, 0.02, 'y', 24, M['glaze_green']), 'pediment')

    # ── 背面牆：二樓一扇窗、一樓後門 ──
    rear = add(kit.box('rear', (-HW + T, YB - T, 0), (HW - T, YB, 7.6), M['brick']))
    kit.cut([rear], kit.box('c', (-0.5, YB - 0.4, 4.4), (0.5, YB + 0.1, 5.9), None))
    kit.cut([rear], kit.box('c', (-0.45, YB - 0.4, 0.1), (0.45, YB + 0.1, 2.2), None))
    add(kit.box('rear_glass', (-0.5, YB - 0.13, 4.4), (0.5, YB - 0.12, 5.9), M['window_glass']))
    add(kit.box('rear_door', (-0.45, YB - 0.16, 0.15), (0.45, YB - 0.1, 2.2), M['wood_raw']))

    # ── 二樓室內：牆面粉刷與家具（立面崩落時看得到） ──
    for s in (-1, 1):
        xa, xb = sorted((s * (HW - T), s * (HW - T - 0.015)))
        add(kit.box('liner', (xa, YF + 0.24, Z1 + 0.22), (xb, YB - T, ZR), M['plaster_in']), 'interior')
    add(kit.box('liner_r', (-HW + T, YB - T - 0.015, Z1 + 0.22), (HW - T, YB - T, ZR), M['plaster_in']), 'interior')
    add(kit.box('wardrobe', (-2.03, -3.5, Z1 + 0.22), (-1.45, -2.3, 5.75), M['wood_raw']), 'interior')
    add(kit.box('table', (0.6, -3.1, 4.55), (1.6, -2.3, 4.6), M['wood_raw']), 'interior')
    for lx in (0.65, 1.55):
        for ly in (-3.05, -2.35):
            add(kit.box('leg', (lx - 0.025, ly - 0.025, Z1 + 0.22), (lx + 0.025, ly + 0.025, 4.55), M['wood_raw']), 'interior')
    return P


def window_2f(xc, wall, M, P, tag, add):
    """二樓弓形拱窗：在牆上挖洞，裝木框、格子、玻璃，外面加水泥窗台、拱圈與拱心石。"""
    x0, x1, zb, zs, rise = xc - 0.5, xc + 0.5, 4.35, 5.95, 0.22
    kit.cut([wall], kit.prism('c', kit.arch_pts(x0, x1, zb, zs, rise), 'y', YF - 0.1, YF + T + 0.1, None))
    cx, cz, r = kit.arch_geom(x0, x1, zs, rise)
    f0, f1 = YF + 0.08, YF + 0.16
    w = M['wood_green']
    g = 'win' + tag
    add(kit.box('jamb', (x0, f0, zb), (x0 + 0.06, f1, zs), w), g)
    add(kit.box('jamb', (x1 - 0.06, f0, zb), (x1, f1, zs), w), g)
    add(kit.box('wsill', (x0, f0, zb), (x1, f1, zb + 0.06), w), g)
    add(kit.prism('whead', kit.ring_pts(cx, cz, r - 0.06, r, zs), 'y', f0, f1, w), g)
    add(kit.box('wtransom', (x0, f0 + 0.01, zs - 0.03), (x1, f1 - 0.01, zs + 0.03), w), g)
    add(kit.box('wmull', (xc - 0.025, f0 + 0.01, zb), (xc + 0.025, f1 - 0.01, zs + rise), w), g)
    for k in (1, 2):
        z = zb + (zs - zb) * k / 3
        add(kit.box('wmuntin', (x0, f0 + 0.02, z - 0.015), (x1, f1 - 0.02, z + 0.015), w), g)
    add(kit.prism('glass', kit.arch_pts(x0, x1, zb, zs, rise), 'y', YF + 0.115, YF + 0.125, M['window_glass']), 'glass' + tag)
    add(kit.box('sill', (x0 - 0.08, YF - 0.07, zb - 0.08), (x1 + 0.08, YF + 0.1, zb), M['cement']), g)
    add(kit.prism('wband', kit.ring_pts(cx, cz, r, r + 0.12, zs), 'y', YF - 0.03, YF + 0.01, M['cement']), g)
    add(kit.box('wkey', (xc - 0.08, YF - 0.05, zs + rise - 0.04), (xc + 0.08, YF + 0.01, zs + rise + 0.17), M['cement']), g)


# ───────── 損毀 ─────────

def decal(name, plane, coord, c1, c2, size, quad, ang, M, mat='crack_decal', h=None):
    """貼花：一片帶透明度的面片，貼在牆面前幾公釐。plane='y' 貼正面（c1=x, c2=z），'x' 貼側面（c1=y）。

    size 是寬、h 是高（省略時是正方形）；quad 是裂縫拼圖的第幾格（0–3），None 表示用整張貼圖（流痕）。
    """
    import bmesh
    h = h or size
    bm = bmesh.new()
    uvl = bm.loops.layers.uv.verify()
    ca, sa = math.cos(ang), math.sin(ang)
    corners = [(-1, -1), (1, -1), (1, 1), (-1, 1)]
    vs = []
    for a, b in corners:
        p = (a * size / 2) * ca - (b * h / 2) * sa, (a * size / 2) * sa + (b * h / 2) * ca
        if plane == 'y':
            vs.append(bm.verts.new((c1 + p[0], coord, c2 + p[1])))
        else:
            vs.append(bm.verts.new((coord, c1 + p[0], c2 + p[1])))
    f = bm.faces.new(vs)
    for lp, (a, b) in zip(f.loops, corners):
        if quad is None:
            lp[uvl].uv = ((a + 1) * 0.5, (b + 1) * 0.5)
        else:
            lp[uvl].uv = ((quad % 2) * 0.5 + (a + 1) * 0.25, (quad // 2) * 0.5 + (b + 1) * 0.25)
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    me.materials.append(M[mat])
    o = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(o)
    o['auto_uv'] = False
    return o


def add_stains(P, M, region='all'):
    """雨水流痕與柱腳泥水痕。region='left' 只貼左半（右半已崩落的半毀版），避免貼花浮在空中。"""
    S = []
    yf = YF - 0.002                     # 比裂縫貼花（−4 公釐）更貼牆，兩者重疊時裂縫在上層
    for xc in (-1.05, 1.05):            # 二樓窗台下
        S.append(('y', yf, xc, 4.07, 1.15, 0.42, 0))
    S.append(('y', yf, -1.2, 6.55, 2.3, 0.42, 0))     # 簷口下（左右各半張，流痕比較不重複）
    S.append(('y', yf, 1.2, 6.55, 2.3, 0.42, 0))
    S.append(('y', yf, -1.2, 3.42, 2.3, 0.26, 0))     # 腰帶下、大拱上
    S.append(('y', yf, 1.2, 3.42, 2.3, 0.26, 0))
    for xc in (-2.02, 2.02):            # 柱腳泥水濺痕：貼圖倒過來，下緣最深
        S.append(('y', yf, xc, 1.0, 0.52, 0.5, math.pi))
    for yc in (-3.2, 0.4, 3.6):         # 左側牆從頂往下的大片水痕
        S.append(('x', -HW - 0.002, yc, 6.2, 1.8, 2.6, 0))
    S.append(('x', -HW - 0.002, 1.45, 0.55, 7.9, 0.8, math.pi))   # 側牆牆腳（避開騎樓側拱）
    for plane, coord, c1, c2, w, h, ang in S:
        if region == 'left' and plane == 'y' and c1 > 0:
            continue
        P['all'].append(decal('stain', plane, coord, c1, c2, w, None, ang, M, 'stain_decal', h))


def spall(P, center, r, seed):
    """磚面剝落：在牆面淺淺挖一個不規則凹洞（深約 4 公分），露出底下的磚層。"""
    c = kit.jagged_blob('c', center, (r, 0.05, r * 0.8), seed=seed, rough=0.45, subdiv=2)
    P['all'] = kit.cut(P['all'], c)


def scatter_bricks(P, M, rng, n, xr, yr, zfunc, broken=0.5):
    """在範圍內撒散落的磚塊（部分斷成半塊），z 由 zfunc(x, y) 給（地面或瓦礫堆表面）。"""
    for i in range(n):
        x, y = rng.uniform(*xr), rng.uniform(*yr)
        L = 0.23 * (rng.uniform(0.4, 0.7) if rng.random() < broken else 1.0)
        o = kit.box('brick_loose', (-L / 2, -0.055, -0.03), (L / 2, 0.055, 0.03), M['brick'])
        kit.place(o, (x, y, zfunc(x, y) + 0.02),
                  (rng.uniform(-0.6, 0.6), rng.uniform(-0.6, 0.6), rng.uniform(0, math.pi)))
        P['all'].append(o)


def scatter_chunks(P, M, rng, n, xr, yr, zfunc, smin, smax, mats):
    """撒不規則的水泥塊、磚團。"""
    for i in range(n):
        x, y = rng.uniform(*xr), rng.uniform(*yr)
        s = rng.uniform(smin, smax)
        o = kit.chunk('chunk', (s, s * rng.uniform(0.6, 1.0), s * rng.uniform(0.4, 0.7)), rng.randint(0, 999),
                      M[rng.choice(mats)])
        kit.place(o, (x, y, zfunc(x, y) + s * 0.2), (rng.uniform(0, 1), rng.uniform(0, 1), rng.uniform(0, 6.28)))
        P['all'].append(o)


def fallen_baluster(P, M, loc, rot):
    """一支倒在地上的綠釉欄杆（建在原點再擺放）。"""
    prof = [(0, 0.06), (0.06, 0.06), (0.1, 0.045), (0.22, 0.075), (0.36, 0.04), (0.45, 0.055), (0.55, 0.055)]
    o = kit.lathe('baluster_fallen', prof, 0, 0, -0.275, 10, M['glaze_green'])
    kit.place(o, loc, rot)
    P['all'].append(o)


def rebar_bundle(P, M, mtx, pts, length):
    """一排鋼筋：pts 是物件區域座標中的起點，沿區域 −Y 方向伸出 length，最後套用 mtx 擺到世界座標。"""
    for (x, z) in pts:
        o = kit.cyl('rebar', (x, -length / 2, z), 0.008, length, 'y', 5, M['iron'])
        o.matrix_world = mtx
        P['all'].append(o)


def ground_z(x, y):
    """預覽用地面高度：騎樓地坪 0.15、外面路面 0。"""
    return 0.15 if (abs(x) < HW and YF < y < YB) else 0.0


def dmg_cracked(P, M, rng):
    """裂縫：牆面裂縫貼花、簷口角落崩一塊、右窗玻璃破洞、招牌歪掉、少一支欄杆、地上幾塊碎片。"""
    blob = kit.jagged_blob('c', (2.25, YF - 0.1, 6.95), (0.55, 0.45, 0.42), seed=3)
    P['all'] = kit.cut(P['all'], blob)
    for k, (x, z, r) in enumerate(((-1.75, 5.3, 0.16), (0.3, 4.4, 0.13), (-2.1, 2.1, 0.12), (1.85, 7.6, 0.15))):
        spall(P, (x, YF - 0.02, z), r, 20 + k)
    # 貼花在切割之後才加：貼花是開放面片，不適合參與布林運算
    # [舊代碼備查 2026-12-01] 原本 5 片裂縫 0.5–1.4 公尺；預覽圖上看不出來，改成更大、更多片，並加左側牆的斜向剪力裂縫
    P['all'] += [decal('crack', 'y', YF - 0.004, 0.0, 5.15, 1.1, 0, math.radians(15), M),
                 decal('crack', 'y', YF - 0.004, 0.0, 7.6, 0.9, 1, math.radians(-70), M),
                 decal('crack', 'y', YF - 0.004, 1.6, 3.15, 0.55, 2, math.radians(10), M),
                 decal('crack', 'y', YF - 0.004, -1.6, 3.15, 0.55, 1, math.radians(170), M),
                 decal('crack', 'y', YF - 0.004, 2.0, 1.55, 0.5, 3, math.radians(80), M),
                 decal('crack', 'y', YF - 0.004, -2.0, 1.9, 0.5, 0, math.radians(100), M),
                 decal('crack', 'x', -HW - 0.004, -1.0, 5.0, 2.2, 1, math.radians(5), M),
                 decal('crack', 'x', -HW - 0.004, 2.5, 3.2, 2.0, 2, math.radians(-30), M)]
    gl = [o for o in P.get('glassR', []) if kit.alive(o)]
    kit.cut(gl, kit.jagged_blob('c', (1.2, YF + 0.12, 5.2), (0.32, 0.3, 0.42), seed=5, rough=0.5))
    for s in P['sign']:
        piv = Vector((-1.45, YS - 0.14, 3.45))
        s.matrix_world = Matrix.Translation(piv) @ Matrix.Rotation(math.radians(-7), 4, 'Y') @ Matrix.Translation(-piv)
    bal = [o for o in P['baluster'] if kit.alive(o)]
    victim = max(bal, key=lambda o: kit._world_bbox(o)[0].x)
    P['all'].remove(victim)
    bpy.data.objects.remove(victim)
    fallen_baluster(P, M, (1.6, YF - 0.6, 0.06), (math.pi / 2, 0, 0.4))
    scatter_bricks(P, M, rng, 14, (1.2, 2.6), (YF - 1.0, YF - 0.1), ground_z, broken=0.8)
    scatter_chunks(P, M, rng, 5, (1.4, 2.5), (YF - 0.9, YF - 0.1), ground_z, 0.08, 0.18, ['cement', 'concrete'])


def dmg_halfruin(P, M, rng):
    """半毀：二樓右半立面、女兒牆、山頭、屋頂前緣崩落，露出室內；一塊屋頂板斷掉垂下；騎樓前堆瓦礫。"""
    # [舊代碼備查 2026-12-01] blob 中心 (1.9, YF+0.9, 7.3)、半徑 (2.2, 1.9, 2.6)
    #   原因：只咬掉右上角，看起來像「缺一塊」而不是半毀；放大並往下、往內移，讓二樓右半整片崩掉、露出室內
    #   第二版 (1.75, YF+1.6, 7.0)、(2.3, 2.9, 3.0)、rough 0.35 仍不夠：雜訊讓實際半徑最低縮到 0.48 倍，改成往下壓、降低起伏
    #   第三版斷口太圓滑（像湯匙挖的），加高頻鋸齒 hi=0.1 與更細的切割體 subdiv=4
    blob = kit.jagged_blob('c', (1.6, YF + 1.3, 6.5), (2.4, 2.6, 2.7), seed=11, rough=0.22, subdiv=4, hi=0.1)
    P['all'] = kit.cut(P['all'], blob)
    # 山頭下面的女兒牆已經崩掉，切剩的半截山頭會懸空伸出去，不合理；整個山頭移除（徽飾已擺在瓦礫堆上）
    for o in P['pediment']:
        if kit.alive(o):
            P['all'].remove(o)
            bpy.data.objects.remove(o)
    # 二樓斷口附近地板上的落磚：用射線找切完之後還在的樓板，只放在 3.7–3.95 公尺高的表面上（避免浮空）
    for i in range(40):
        x, y = rng.uniform(0.0, 2.0), rng.uniform(-5.0, -1.5)
        z = kit.drop_z(x, y, 6.8)
        if z is None or not (3.7 < z < 3.95):
            continue
        L = 0.23 * (rng.uniform(0.4, 0.7) if rng.random() < 0.6 else 1.0)
        o = kit.box('brick_loose', (-L / 2, -0.055, -0.03), (L / 2, 0.055, 0.03), M['brick'])
        kit.place(o, (x, y, z + 0.03), (rng.uniform(-0.3, 0.3), rng.uniform(-0.3, 0.3), rng.uniform(0, math.pi)))
        P['all'].append(o)
    P['all'] += [decal('crack', 'y', YF - 0.004, -1.75, 4.6, 0.36, 0, math.radians(30), M),
                 decal('crack', 'y', YF - 0.004, 0.0, 5.0, 0.6, 2, math.radians(-10), M),
                 decal('crack', 'y', YF - 0.004, -2.0, 1.6, 0.5, 3, math.radians(85), M),
                 decal('crack', 'y', YF - 0.004, -1.6, 3.15, 0.5, 1, math.radians(0), M),
                 decal('crack', 'x', -HW - 0.004, -0.5, 4.6, 1.6, 1, math.radians(-15), M)]
    gl = [o for o in P.get('glassL', []) if kit.alive(o)]
    kit.cut(gl, kit.jagged_blob('c', (-1.2, YF + 0.12, 5.0), (0.25, 0.3, 0.3), seed=7, rough=0.5))
    # 垂下的屋頂板：鉸點放在屋頂板實際的斷口（從剩下的屋頂頂點找 x≈1.15 一帶最前面的 y），往前下方掉 50 度
    ys = [(r.matrix_world @ v.co).y for r in P['roof'] if kit.alive(r) for v in r.data.vertices
          if abs((r.matrix_world @ v.co).x - 1.15) < 0.5]
    brk = min(ys) if ys else -3.0
    # 鉸點往屋頂內縮 0.2 公尺，讓斷板的上緣插進殘存屋頂，看起來是「還連著」而不是浮在空中
    piv = Matrix.Translation((0, brk + 0.2, 7.0)) @ Matrix.Rotation(math.radians(50), 4, 'X')
    slab = kit.box('slab_hang', (0.4, -1.5, -0.1), (1.9, 0.0, 0.1), M['concrete'])
    slab.matrix_world = piv
    P['all'].append(slab)
    rebar_bundle(P, M, piv @ Matrix.Translation((0, -1.5, 0)), [(0.5 + 0.15 * k, 0.03) for k in range(9)], 0.45)
    # 瓦礫堆
    def mh(x, y):
        """右前方瓦礫堆的高度函式。"""
        d = ((x - 1.3) / 2.0) ** 2 + ((y - (YF - 0.3)) / 1.6) ** 2
        base = max(0.0, 1 - d) ** 0.8 * 1.05
        return max(ground_z(x, y), base * (1 + 0.25 * kit.noise.noise(Vector((x, y, 0.3))))) + 0.0
    P['all'].append(kit.heightfield('mound', (-0.8, 3.4), (YF - 2.0, YF + 1.4), mh, M['rubble']))
    scatter_bricks(P, M, rng, 140, (-0.6, 3.2), (YF - 1.9, YF + 1.2), mh)
    scatter_chunks(P, M, rng, 18, (-0.4, 3.0), (YF - 1.6, YF + 1.0), mh, 0.12, 0.35, ['cement', 'concrete', 'brick'])
    for i in range(3):
        o = kit.box('beam', (-0.9, -0.05, -0.07), (0.9, 0.05, 0.07), M['wood_raw'])
        x, y = rng.uniform(0.3, 2.4), rng.uniform(YF - 1.2, YF + 0.6)
        kit.place(o, (x, y, mh(x, y) + 0.05), (rng.uniform(-0.3, 0.3), rng.uniform(-0.4, 0.4), rng.uniform(0, 3.14)))
        P['all'].append(o)
    for i in range(3):
        x, y = rng.uniform(0.5, 2.5), rng.uniform(YF - 1.5, YF + 0.5)
        fallen_baluster(P, M, (x, y, mh(x, y) + 0.06), (math.pi / 2, 0, rng.uniform(0, 3)))
    o = kit.cyl('medal_fallen', (0, 0, 0), 0.25, 0.06, 'y', 24, M['cement'])
    kit.place(o, (2.0, YF - 1.2, mh(2.0, YF - 1.2) + 0.1), (1.2, 0.3, 0.5))
    P['all'].append(o)


def dmg_ruin(P, M, rng):
    """全毀：沿起伏曲面把大部分建築切掉，只剩斷牆殘柱，整個基地蓋滿瓦礫，上面散著樓板、樑、門板、欄杆。"""
    def cut_h(x, y):
        """殘牆高度：基本 1.2 公尺上下起伏；左側牆、左前柱、後牆留得比較高。"""
        h = 1.1 + 0.9 * kit.noise.noise(Vector((x * 0.7, y * 0.5, 1.7)))
        h += 3.0 * min(1, max(0, (-x - 1.6) / 0.6)) * min(1, max(0, (y + 4.0) / 3.0)) * (0.7 + 0.3 * kit.noise.noise(Vector((y, 0, 2))))
        h += 1.5 * math.exp(-((x + 2.0) ** 2 + (y + 5.2) ** 2) / 0.4)
        h += 2.0 * min(1, max(0, (y - 4.6) / 0.8)) * (0.6 + 0.4 * kit.noise.noise(Vector((x, 3, 0))))
        return max(0.35, h)
    P['all'] = kit.cut(P['all'], kit.height_cutter('c', (-3.0, 3.0), (-6.5, 6.5), cut_h))
    P['all'].append(decal('crack', 'x', -HW - 0.004, -1.0, 2.6, 1.3, 2, math.radians(20), M))

    def mh(x, y):
        """全毀瓦礫堆：中央最高約 2 公尺，往前溢到人行道。"""
        d = (x / 3.0) ** 2 + ((y + 0.8) / 6.6) ** 2
        base = max(0.0, 1 - d) ** 0.6 * 2.0
        return max(ground_z(x, y), base * (1 + 0.2 * kit.noise.noise(Vector((x * 0.8, y * 0.8, 5.0)))))
    P['all'].append(kit.heightfield('mound', (-3.2, 3.2), (YF - 2.3, YB + 0.6), mh, M['rubble'], res=0.25))
    scatter_bricks(P, M, rng, 260, (-2.9, 2.9), (YF - 2.0, YB), mh)
    scatter_chunks(P, M, rng, 32, (-2.6, 2.6), (YF - 1.5, YB - 0.5), mh, 0.15, 0.45, ['cement', 'concrete', 'brick'])
    for i in range(6):
        x, y = rng.uniform(-1.8, 1.8), rng.uniform(-4.5, 4.0)
        o = kit.box('slab_piece', (-0.9, -0.7, -0.1), (0.9, 0.7, 0.1), M['concrete'])
        ang = (rng.uniform(0.25, 0.7) * rng.choice([-1, 1]), rng.uniform(-0.3, 0.3), rng.uniform(0, 3.14))
        kit.place(o, (x, y, mh(x, y) - 0.05), ang)
        P['all'].append(o)
        if i < 3:
            rebar_bundle(P, M, o.matrix_world @ Matrix.Translation((0, -0.7, 0)),
                         [(-0.6 + 0.2 * k, 0.03) for k in range(7)], 0.35)
    for i in range(7):
        o = kit.box('beam', (-1.1, -0.05, -0.07), (1.1, 0.05, 0.07), M['wood_raw'])
        x, y = rng.uniform(-2.2, 2.2), rng.uniform(YF - 1.0, 4.5)
        kit.place(o, (x, y, mh(x, y) + 0.05), (rng.uniform(-0.3, 0.3), rng.uniform(-0.5, 0.5), rng.uniform(0, 3.14)))
        P['all'].append(o)
    for i in range(5):
        o = kit.box('door_board', (-0.2, -1.1, -0.02), (0.2, 1.1, 0.02), M['wood_green'])
        x, y = rng.uniform(-1.6, 1.6), rng.uniform(YF - 1.4, -2.0)
        kit.place(o, (x, y, mh(x, y) + 0.04), (rng.uniform(-0.4, 0.4), rng.uniform(-0.4, 0.4), rng.uniform(0, 3.14)))
        P['all'].append(o)
    for i in range(4):
        x, y = rng.uniform(-1.8, 2.2), rng.uniform(YF - 1.6, -3.0)
        fallen_baluster(P, M, (x, y, mh(x, y) + 0.06), (math.pi / 2, 0, rng.uniform(0, 3)))
    o = kit.cyl('medal_fallen', (0, 0, 0), 0.25, 0.06, 'y', 24, M['cement'])
    kit.place(o, (-0.6, YF - 1.0, mh(-0.6, YF - 1.0) + 0.1), (1.3, 0.2, 0.9))
    P['all'].append(o)


DAMAGE = {'intact': None, 'cracked': dmg_cracked, 'halfruin': dmg_halfruin, 'ruin': dmg_ruin}


def build_state(state, retex):
    """從空場景建出某個損毀狀態，回傳合併後的單一物件。"""
    kit.reset_scene()
    kit.noise.seed_set(7)
    tex = kit.ensure_textures(force=retex)
    M = kit.build_materials(tex)
    P = build_base(M)
    fn = DAMAGE[state]
    if fn:
        fn(P, M, random.Random(STATES.index(state) * 101 + 7))   # 固定種子：每次重跑結果相同
        # 散落的碎塊、斜插的樓板會有邊角戳進地底（check.py 第 3 項：最低點要貼地）；把 z<0 的部分全部切掉
        P['all'] = kit.cut(P['all'], kit.box('c', (-20, -20, -5), (20, 20, 0), None))
        P['all'] = kit.remove_floating(P['all'])
    stains = {'intact': 'all', 'cracked': 'all', 'halfruin': 'left'}.get(state)
    if stains:
        add_stains(P, M, stains)
    objs = [o for o in P['all'] if kit.alive(o)]
    for o in objs:
        kit.box_uv(o)
    return kit.join_all(KEY.format(state), objs), M


def main():
    """解析參數，逐一建出各狀態、匯出 .glb、渲染預覽圖，最後拼出 2×2 總表。"""
    argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
    opt = {'states': ','.join(STATES), 'samples': '48', 'view': 'front-left', 'out': ''}
    flags = set()
    i = 0
    while i < len(argv):
        if argv[i] in ('--states', '--samples', '--view', '--out'):
            opt[argv[i][2:]] = argv[i + 1]; i += 2
        else:
            flags.add(argv[i]); i += 1
    states = opt['states'].split(',')
    samples = int(opt['samples'])
    # --out 指定時（自查用的其他視角）輸出到別的資料夾，不覆蓋正式預覽圖
    prev_dir = opt['out'] or os.path.join(kit.ROOT, 'art', 'previews')
    out_dir = os.path.join(kit.ROOT, 'art', 'samples')
    shots = []
    for k, st in enumerate(states):
        t0 = time.time()
        obj, M = build_state(st, retex=('--retex' in flags and k == 0))
        tris = kit.tri_count(obj)
        glb = os.path.join(out_dir, KEY.format(st) + '.glb')
        kit.export_glb(obj, glb)
        print(f'[build] {st}: {tris} 三角面, {os.path.getsize(glb) / 1e6:.2f} MB, 建模 {time.time() - t0:.1f}s')
        if '--no-render' not in flags:
            kit.preview_stage(M, samples=samples, view=opt['view'])
            png = os.path.join(prev_dir, KEY.format(st) + '.png')
            sec = kit.render(png)
            shots.append(png)
            print(f'[render] {st}: {sec:.1f}s → {png}')
    if len(shots) == 4 and not opt['out']:
        kit.contact_sheet(shots, os.path.join(prev_dir, 'house.redbrick.sheet.png'))
        print('[sheet] done')


if __name__ == '__main__':   # 用 blender --python 執行時才跑；被其他腳本 import 時（例如除錯）不自動執行
    main()
