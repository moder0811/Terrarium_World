# -*- coding: utf-8 -*-
"""玩具風動物與交通工具樣品（S6，SPEC V2.4 第 12.2、12.2.1 節）：一隻台灣土狗、腳踏車、三輪車、偉士牌。

和 toy_people.py 同一套做法：簡單幾何拼起來、只有顏色沒有貼圖、檔案很小。
  - 狗有自己的小骨架（身體、頭、尾巴、四條腿），動作 walk（對角線的腳一起邁步、尾巴搖）、idle（搖尾巴、轉頭）、sit（後腳收起來坐下）。
    姿勢沿用 human_sample.py 的 apply_pose（用世界軸向的旋轉描述，自動換成每根骨頭的區域旋轉）。
  - 交通工具是靜態模型（輪子先不轉）：戰後的黑色腳踏車（前面有菜籃）、人力三輪車（台灣常見的「車伕在前、乘客座在後、有遮陽篷」）、
    起飛年代的偉士牌（圓弧車身、前擋板、小輪子）。車頭一律朝 −Y。

執行（在 repo 根目錄）：
  blender -b --factory-startup --python art/blender/toy_extras.py -- [--no-render] [--samples 24]
輸出：art/samples/animal.dog.toy1.lod0.glb、vehicle.bicycle.postwar1.lod0.glb、vehicle.pedicab.postwar1.lod0.glb、
      vehicle.vespa.boom1.lod0.glb；預覽 art/previews/extras.toy1.sheet.png
自學關鍵字：quadruped walk cycle（四足步態）、diagonal gait、torus parametric mesh。
"""
import math
import os
import sys
import time

import bmesh
import bpy
from mathutils import Matrix, Vector

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import kit  # noqa: E402
import human_sample as hs  # noqa: E402
from human_sample import pitch, roll, yaw  # noqa: E402
from toy_people import ball, block, rod, _obj  # noqa: E402


def mat(name, rgb, rough=0.6, metal=0.0):
    """純色材質（glTF 相容）。"""
    m = hs.principled(name, rgb=rgb, rough=rough)
    m.node_tree.nodes['Principled BSDF'].inputs['Metallic'].default_value = metal
    return m


def torus(name, c, R, r, m, axis='X', seg=(20, 6)):
    """輪胎：中心 c、主半徑 R、管半徑 r，圓環所在平面垂直於 axis。自學關鍵字：torus parametric surface。"""
    bm = bmesh.new()
    n, k = seg
    rings = []
    for i in range(n):
        a = 2 * math.pi * i / n
        ring = []
        for j in range(k):
            b = 2 * math.pi * j / k
            p = Vector(((R + r * math.cos(b)) * math.cos(a), (R + r * math.cos(b)) * math.sin(a), r * math.sin(b)))
            ring.append(bm.verts.new(p))
        rings.append(ring)
    for i in range(n):
        for j in range(k):
            a, b = rings[i][j], rings[(i + 1) % n][j]
            c2, d = rings[(i + 1) % n][(j + 1) % k], rings[i][(j + 1) % k]
            bm.faces.new((a, b, c2, d))
    rot = {'X': Matrix.Rotation(math.pi / 2, 4, 'Y'), 'Y': Matrix.Rotation(math.pi / 2, 4, 'X'), 'Z': Matrix.Identity(4)}[axis]
    bmesh.ops.transform(bm, matrix=Matrix.Translation(c) @ rot, verts=bm.verts)
    return _obj(name, bm, m)


def join(objs, name):
    """把多個物件合併成一個（同一個物件可以有多個材質）。"""
    for o in bpy.context.scene.objects:
        o.select_set(False)
    for o in objs:
        o.select_set(True)
    bpy.context.view_layer.objects.active = objs[0]
    bpy.ops.object.join()
    objs[0].name = objs[0].data.name = name
    return objs[0]


def export_static(obj, path):
    """匯出單一靜態物件成 .glb。"""
    os.makedirs(os.path.dirname(path), exist_ok=True)
    for o in bpy.context.scene.objects:
        o.select_set(False)
    obj.select_set(True)
    bpy.ops.export_scene.gltf(filepath=path, export_format='GLB', use_selection=True, export_yup=True, export_animations=False)


# ───────────────────────── 狗 ─────────────────────────

DOG_H = 0.30          # 肩高（公尺），台灣土狗中型犬約 45 公分，玩具比例縮一點、頭放大


# 寵物的差異（同一副骨架、同一組動作）：貓比較小、嘴巴短、耳朵寬、尾巴長而往上翹
PETS = {
    'dog': dict(scale=1.0, fur=(0.78, 0.56, 0.30), light=(0.95, 0.86, 0.70), snout=True, ear=(0.03, 0.12), tail=(0.25, 0.16)),
    'cat': dict(scale=0.72, fur=(0.88, 0.58, 0.26), light=(0.97, 0.92, 0.84), snout=False, ear=(0.04, 0.09), tail=(0.36, 0.30)),
}


def build_dog(kind='dog'):
    """建狗（或貓）的骨架與身體，回傳 (骨架, 網格)。面向 −Y。
    [舊代碼備查 2026-12-02] 原本只有狗（build_dog() 寫死顏色與五官），S6 量產加貓，改成依 PETS 的參數建。"""
    pet = PETS[kind]
    h = DOG_H
    arm = bpy.data.armatures.new('dog')
    rig = bpy.data.objects.new('dog', arm)
    bpy.context.scene.collection.objects.link(rig)
    bpy.context.view_layer.objects.active = rig
    bpy.ops.object.mode_set(mode='EDIT')
    eb = arm.edit_bones

    def bone(name, a, b, parent=None):
        e = eb.new(name)
        e.head, e.tail = Vector(a), Vector(b)
        if parent:
            e.parent = eb[parent]
        return e

    bone('body', (0, 0.16, h), (0, -0.16, h))                       # 屁股 → 胸口
    bone('head', (0, -0.16, h + 0.04), (0, -0.26, h + 0.16), 'body')
    bone('tail', (0, 0.17, h + 0.03), (0, 0.24, h + 0.15), 'body')
    for name, x, y in (('leg_fl', 0.06, -0.12), ('leg_fr', -0.06, -0.12), ('leg_bl', 0.06, 0.12), ('leg_br', -0.06, 0.12)):
        bone(name, (x, y, h - 0.03), (x, y, 0.02), 'body')
    bpy.ops.object.mode_set(mode='OBJECT')

    fur, light, dark = mat('fur', pet['fur'], 0.8), mat('fur_light', pet['light'], 0.8), mat('eye', (0.06, 0.05, 0.04), 0.2)
    P = []
    P.append((rod('torso', (0, 0.17, h + 0.01), (0, -0.15, h + 0.02), 0.085, 0.095, fur, seg=12, scale_xy=(0.95, 1.1)), 'body'))
    P.append((ball('chest', (0, -0.14, h + 0.0), 0.09, light, scale=(0.9, 0.9, 1.0)), 'body'))
    P.append((ball('rump', (0, 0.16, h + 0.01), 0.085, fur), 'body'))
    hc = Vector((0, -0.22, h + 0.14))
    P.append((ball('skull', hc, 0.085, fur, scale=(1, 1, 0.92)), 'head'))
    if pet['snout']:   # 狗的長嘴
        P.append((rod('snout', hc + Vector((0, -0.05, -0.025)), hc + Vector((0, -0.12, -0.035)), 0.045, 0.035, light, seg=10), 'head'))
        P.append((ball('nose', hc + Vector((0, -0.125, -0.025)), 0.018, dark, seg=(8, 6)), 'head'))
    else:              # 貓的短嘴：臉前一小團淺色、粉紅鼻頭
        P.append((ball('muzzle', hc + Vector((0, -0.07, -0.03)), 0.04, light, scale=(1.2, 0.8, 0.8)), 'head'))
        P.append((ball('nose', hc + Vector((0, -0.1, -0.015)), 0.012, mat('pink', (0.9, 0.5, 0.55), 0.4), seg=(8, 6)), 'head'))
    for sx in (1, -1):
        P.append((ball('eye', hc + Vector((sx * 0.035, -0.075, 0.02)), 0.013, dark, seg=(8, 6)), 'head'))
        # 立耳（台灣土狗的三角耳）：細長圓錐往上、略往外
        P.append((rod('ear', hc + Vector((sx * 0.045, 0.0, 0.05)), hc + Vector((sx * 0.06, 0.01, pet['ear'][1])), pet['ear'][0], 0.004, fur, seg=6, scale_xy=(1, 0.45)), 'head'))
    P.append((rod('tail', (0, 0.17, h + 0.03), (0, pet['tail'][0], h + pet['tail'][1]), 0.022, 0.012, fur, seg=8), 'tail'))
    for name, x, y in (('leg_fl', 0.06, -0.12), ('leg_fr', -0.06, -0.12), ('leg_bl', 0.06, 0.12), ('leg_br', -0.06, 0.12)):
        P.append((rod('leg', (x, y, h - 0.02), (x, y, 0.03), 0.028, 0.022, fur, seg=8), name))
        P.append((ball('paw', (x, y - 0.012, 0.022), 0.026, light, scale=(1, 1.3, 0.8), seg=(8, 6)), name))
    for o, b in P:
        hs.bind_rigid(o, rig, b)
    body = join([o for o, _ in P], f'{kind}_body')
    rig.scale = (pet['scale'],) * 3   # 貓整隻縮小（匯出時骨架節點帶縮放，動作的位移也一起縮）
    return rig, body


def dog_walk(rig, p):
    """走路：對角線的腳一起邁步（左前＋右後、右前＋左後），尾巴左右搖，頭跟著輕點。"""
    c = math.cos(2 * math.pi * p)
    D = {
        'leg_fl': pitch(24 * c), 'leg_br': pitch(24 * c),
        'leg_fr': pitch(-24 * c), 'leg_bl': pitch(-24 * c),
        'tail': yaw(25 * math.sin(4 * math.pi * p)),
        'head': pitch(4 * math.sin(4 * math.pi * p)),
    }
    return D, {'body': (0, 0, 0.008 * math.cos(4 * math.pi * p))}


def dog_idle(rig, p):
    """站著：尾巴慢慢搖、頭左右張望、呼吸起伏。"""
    s = math.sin(2 * math.pi * p)
    return {'tail': yaw(30 * math.sin(6 * math.pi * p)), 'head': yaw(18 * s)}, {'body': (0, 0, 0.004 * math.sin(4 * math.pi * p))}


def dog_sit(rig, p):
    """坐下：胸口抬高、屁股壓低，後腳往前收在身體下，前腳撐直；尾巴偶爾拍地。
    D 是「相對父骨頭再轉多少」（世界軸向）：身體仰 28 度後，前腳要轉回 −28 度才會垂直，後腳再往前收 47 度（合計約 75 度）。
    [舊代碼備查 2026-12-02] 第一版 body pitch(−28)、後腳 pitch(−62)：方向相反，變成趴下翹屁股、後腳往後踢（像伸懶腰）。"""
    return {
        'body': pitch(28),
        'leg_bl': pitch(47), 'leg_br': pitch(47),
        'leg_fl': pitch(-28), 'leg_fr': pitch(-28),
        'head': pitch(-18) @ yaw(10 * math.sin(2 * math.pi * p)),
        'tail': yaw(20 * math.sin(4 * math.pi * p)),
    }, {'body': (0, 0, -0.07)}


def dog_action(rig, name, frames, fn, step=2):
    """建一段循環動作並收進 NLA 軌道（human_sample.make_action 需要人的手臂骨頭，狗另外寫一個）。"""
    rig.animation_data_create()
    act = bpy.data.actions.new(name)
    rig.animation_data.action = act
    for f in list(range(0, frames, step)) + [frames]:
        D, T = fn(rig, (f % frames) / frames)
        hs.apply_pose(rig, D, T, f)
    tr = rig.animation_data.nla_tracks.new()
    tr.name = name
    tr.strips.new(name, 0, act)
    rig.animation_data.action = None


# ───────────────────────── 牛 ─────────────────────────
# 2026-12-02 加：山縮小後山腳多了小牧場（黃牛），擎天崗的水牛也從方塊換成模型。
# 骨頭名字和狗一樣（body、head、tail、leg_fl…），走路、站著的動作直接沿用 dog_walk、dog_idle；另外加低頭吃草 graze。
# 牛比狗大很多，這裡直接用公尺寫（肩高約 1.2 公尺，玩具比例頭和角放大一點）。

COWS = {
    # 台灣黃牛：黃褐色、肩上有小肉峰、短角
    'cow': dict(scale=1.0, fur=(0.70, 0.44, 0.22), light=(0.90, 0.78, 0.60), hump=True, horn='short'),
    # 水牛：深灰黑色、沒有肉峰、往後彎的大角，體型大一點
    'buffalo': dict(scale=1.12, fur=(0.20, 0.19, 0.19), light=(0.34, 0.32, 0.31), hump=False, horn='long'),
}


def build_cow(kind='cow'):
    """建牛（黃牛或水牛）的骨架與身體，回傳 (骨架, 網格)。面向 −Y，骨頭名字和狗相同。"""
    c = COWS[kind]
    arm = bpy.data.armatures.new(kind)
    rig = bpy.data.objects.new(kind, arm)
    bpy.context.scene.collection.objects.link(rig)
    bpy.context.view_layer.objects.active = rig
    bpy.ops.object.mode_set(mode='EDIT')
    eb = arm.edit_bones

    def bone(name, a, b, parent=None):
        e = eb.new(name)
        e.head, e.tail = Vector(a), Vector(b)
        if parent:
            e.parent = eb[parent]
        return e

    LEGS = (('leg_fl', 0.22, -0.52), ('leg_fr', -0.22, -0.52), ('leg_bl', 0.22, 0.55), ('leg_br', -0.22, 0.55))
    bone('body', (0, 0.7, 1.0), (0, -0.65, 1.0))
    bone('head', (0, -0.66, 1.12), (0, -1.05, 1.0), 'body')       # 頭骨的轉軸在脖子根部：低頭吃草時整個脖子一起往下
    bone('tail', (0, 0.8, 1.08), (0, 0.86, 0.5), 'body')
    for name, x, y in LEGS:
        bone(name, (x, y, 0.88), (x, y, 0.05), 'body')
    bpy.ops.object.mode_set(mode='OBJECT')

    fur, light = mat('fur', c['fur'], 0.85), mat('fur_light', c['light'], 0.85)
    dark, horn = mat('eye', (0.05, 0.04, 0.04), 0.2), mat('horn', (0.82, 0.76, 0.62), 0.5)
    P = []
    P.append((rod('torso', (0, 0.7, 0.98), (0, -0.58, 1.02), 0.36, 0.38, fur, seg=14, scale_xy=(0.82, 1.0)), 'body'))
    P.append((ball('rump', (0, 0.64, 1.0), 0.34, fur, scale=(0.85, 1, 1)), 'body'))
    P.append((ball('chest', (0, -0.56, 0.98), 0.36, fur, scale=(0.85, 1, 1)), 'body'))
    P.append((ball('belly', (0, 0.0, 0.8), 0.3, light, scale=(0.95, 2.0, 0.6)), 'body'))
    if c['hump']:
        P.append((ball('hump', (0, -0.45, 1.33), 0.17, fur, scale=(1.0, 1.3, 0.8)), 'body'))
    hc = Vector((0, -1.0, 1.06))
    P.append((rod('neck', (0, -0.6, 1.08), (0, -0.92, 1.08), 0.24, 0.19, fur, seg=12), 'head'))
    P.append((ball('skull', hc, 0.2, fur, scale=(0.9, 1.1, 1.0)), 'head'))
    P.append((rod('muzzle', hc + Vector((0, -0.12, -0.08)), hc + Vector((0, -0.3, -0.15)), 0.15, 0.13, light, seg=12), 'head'))
    P.append((ball('nose', hc + Vector((0, -0.31, -0.15)), 0.12, dark, scale=(1.1, 0.45, 0.8), seg=(10, 6)), 'head'))
    for sx in (1, -1):
        P.append((ball('eye', hc + Vector((sx * 0.15, -0.1, 0.05)), 0.035, dark, seg=(8, 6)), 'head'))
        # 耳朵往兩側平伸
        P.append((rod('ear', hc + Vector((sx * 0.14, 0.06, 0.08)), hc + Vector((sx * 0.32, 0.09, 0.05)), 0.07, 0.03, fur, seg=6, scale_xy=(1, 0.45)), 'head'))
        if c['horn'] == 'short':
            P.append((rod('horn', hc + Vector((sx * 0.1, 0.05, 0.17)), hc + Vector((sx * 0.2, 0.08, 0.3)), 0.045, 0.015, horn, seg=8), 'head'))
        else:
            # 水牛角：兩段，先往外伸、再往後往上彎（像括號）
            a, b, e = hc + Vector((sx * 0.12, 0.05, 0.16)), hc + Vector((sx * 0.4, 0.14, 0.22)), hc + Vector((sx * 0.48, 0.38, 0.33))
            P.append((rod('horn', a, b, 0.075, 0.055, horn, seg=8), 'head'))
            P.append((rod('horn2', b, e, 0.055, 0.015, horn, seg=8), 'head'))
    P.append((rod('tail', (0, 0.8, 1.05), (0, 0.86, 0.48), 0.04, 0.025, fur, seg=6), 'tail'))
    P.append((ball('tuft', (0, 0.86, 0.45), 0.06, dark, scale=(1, 1, 1.6), seg=(8, 6)), 'tail'))
    for name, x, y in LEGS:
        P.append((rod('leg', (x, y, 0.9), (x, y, 0.1), 0.1, 0.075, fur, seg=8), name))
        P.append((ball('hoof', (x, y - 0.01, 0.07), 0.085, dark, scale=(1, 1.15, 0.8), seg=(8, 6)), name))
    for o, b in P:
        hs.bind_rigid(o, rig, b)
    body = join([o for o, _ in P], f'{kind}_body')
    rig.scale = (c['scale'],) * 3
    return rig, body


def cow_graze(rig, p):
    """低頭吃草：脖子往下壓到嘴巴碰到草，嘴巴一下一下咬（頭小幅上下）、左右挪，尾巴慢慢甩趕蒼蠅。"""
    # [舊代碼備查 2026-12-02] 第一版身體前傾 pitch(−4)、整隻下沉 3 公分、前腳 pitch(4)：前蹄插進地面。改成身體不動、只壓脖子
    s = math.sin(2 * math.pi * p)
    return {
        'head': pitch(-72 + 3 * math.sin(8 * math.pi * p)) @ yaw(8 * s),
        'tail': yaw(25 * s),
    }, {'body': (0, 0, 0)}


# ───────────────────────── 交通工具 ─────────────────────────

def bicycle():
    """戰後的黑色腳踏車：26 吋輪（玩具比例略粗）、菱形車架、前菜籃、皮座墊。"""
    blk, met, rub, sad, bas = mat('frame', (0.08, 0.08, 0.09), 0.35, 0.4), mat('chrome', (0.75, 0.75, 0.78), 0.25, 0.8), mat('tire', (0.05, 0.05, 0.05), 0.7), mat('saddle', (0.35, 0.20, 0.10), 0.5), mat('basket', (0.62, 0.48, 0.28), 0.8)
    R, y0, y1 = 0.33, -0.52, 0.52
    P = [torus('tire_f', (0, y0, R), R, 0.03, rub), torus('tire_b', (0, y1, R), R, 0.03, rub),
         rod('hub_f', (-0.04, y0, R), (0.04, y0, R), 0.03, 0.03, met), rod('hub_b', (-0.04, y1, R), (0.04, y1, R), 0.04, 0.04, met)]
    for k in range(8):   # 輻條：每個輪子 8 根（玩具感，比真的少）
        a = math.pi * k / 8
        for y in (y0, y1):
            d = Vector((0, math.cos(a), math.sin(a))) * (R - 0.02)
            P.append(rod('spoke', Vector((0, y, R)) - d, Vector((0, y, R)) + d, 0.004, 0.004, met, seg=4))
    seat, head, crank = Vector((0, 0.18, 0.78)), Vector((0, -0.35, 0.82)), Vector((0, 0.05, 0.32))
    P += [rod('seat_tube', crank, seat, 0.02, 0.02, blk), rod('top_tube', seat + Vector((0, 0, -0.06)), head, 0.02, 0.02, blk),
          rod('down_tube', crank, head + Vector((0, 0, -0.08)), 0.022, 0.022, blk), rod('chain_stay', crank, (0, y1, R), 0.016, 0.016, blk),
          rod('seat_stay', seat + Vector((0, 0, -0.04)), (0, y1, R), 0.014, 0.014, blk), rod('fork', head, (0, y0, R), 0.018, 0.018, blk),
          rod('stem', head, head + Vector((0, 0.02, 0.16)), 0.016, 0.016, met), rod('bar', head + Vector((-0.24, 0.06, 0.16)), head + Vector((0.24, 0.06, 0.16)), 0.014, 0.014, met),
          ball('saddle', seat + Vector((0, 0, 0.03)), 0.09, sad, scale=(0.8, 1.4, 0.35)), rod('crank', (-0.08, 0.05, 0.32), (0.08, 0.05, 0.32), 0.05, 0.05, met, seg=12, scale_xy=(1, 1)),
          block('basket', (-0.15, -0.72, 0.62), (0.15, -0.46, 0.86), bas), torus('fender_f', (0, y0, R), R + 0.04, 0.012, blk)]
    return join(P, 'bicycle')


def pedicab():
    """人力三輪車：前面是車伕騎的單輪腳踏車架，後面兩輪托著乘客座與遮陽篷（車頭朝 −Y）。"""
    blk, rub, seatc, hood, body = mat('frame', (0.10, 0.10, 0.11), 0.4, 0.4), mat('tire', (0.05, 0.05, 0.05), 0.7), mat('seat', (0.55, 0.12, 0.10), 0.6), mat('hood', (0.15, 0.20, 0.17), 0.7), mat('cab', (0.20, 0.32, 0.28), 0.5)
    R = 0.32
    P = [torus('tire_f', (0, -0.75, R), R, 0.03, rub), torus('tire_l', (0.45, 0.45, R), R, 0.03, rub), torus('tire_r', (-0.45, 0.45, R), R, 0.03, rub),
         rod('fork', (0, -0.62, 0.95), (0, -0.75, R), 0.02, 0.02, blk), rod('top', (0, -0.62, 0.9), (0, -0.05, 0.75), 0.022, 0.022, blk),
         rod('down', (0, -0.6, 0.82), (0, -0.05, 0.35), 0.022, 0.022, blk), rod('axle', (-0.5, 0.45, R), (0.5, 0.45, R), 0.025, 0.025, blk),
         rod('bar', (-0.25, -0.58, 1.08), (0.25, -0.58, 1.08), 0.014, 0.014, blk), rod('stem', (0, -0.62, 0.9), (0, -0.6, 1.08), 0.016, 0.016, blk),
         ball('saddle', (0, -0.08, 0.86), 0.09, seatc, scale=(0.8, 1.3, 0.35)), rod('seatpost', (0, -0.05, 0.35), (0, -0.08, 0.84), 0.02, 0.02, blk),
         block('cab', (-0.42, 0.12, 0.45), (0.42, 0.78, 0.62), body), block('cushion', (-0.38, 0.2, 0.62), (0.38, 0.72, 0.72), seatc),
         block('backrest', (-0.38, 0.64, 0.7), (0.38, 0.76, 1.1), seatc), block('footboard', (-0.38, -0.08, 0.38), (0.38, 0.14, 0.44), body)]
    # 遮陽篷：半個圓柱殼蓋在乘客座上（只留上半圈）
    bm = bmesh.new()
    bmesh.ops.create_cone(bm, cap_ends=False, segments=16, radius1=0.44, radius2=0.44, depth=0.5)
    bmesh.ops.delete(bm, geom=[v for v in bm.verts if v.co.x < -0.02], context='VERTS')
    bmesh.ops.transform(bm, matrix=Matrix.Translation((0, 0.52, 1.02)) @ Matrix.Rotation(-math.pi / 2, 4, 'Y') @ Matrix.Rotation(math.pi / 2, 4, 'X'), verts=bm.verts)
    P.append(_obj('hood', bm, hood))
    return join(P, 'pedicab')


def vespa():
    """偉士牌：圓滾滾的後車殼包住引擎、平踏板、前擋板、小輪子、圓頭燈（起飛年代的粉彩色）。"""
    paint, cream, rub, met, light = mat('paint', (0.55, 0.78, 0.72), 0.35), mat('seat', (0.25, 0.18, 0.14), 0.6), mat('tire', (0.05, 0.05, 0.05), 0.7), mat('chrome', (0.8, 0.8, 0.82), 0.25, 0.8), mat('lamp', (1.0, 0.95, 0.75), 0.1)
    R = 0.2
    P = [torus('tire_f', (0, -0.55, R), R, 0.06, rub), torus('tire_b', (0, 0.45, R), R, 0.06, rub),
         rod('hub_f', (-0.05, -0.55, R), (0.05, -0.55, R), 0.09, 0.09, met), rod('hub_b', (-0.05, 0.45, R), (0.05, 0.45, R), 0.09, 0.09, met),
         ball('cowl', (0, 0.32, 0.44), 0.26, paint, scale=(1.0, 1.35, 0.8)),                      # 後車殼
         block('floor', (-0.17, -0.42, 0.18), (0.17, 0.12, 0.26), paint),                            # 踏板
         rod('shield', (0, -0.42, 0.22), (0, -0.48, 0.92), 0.2, 0.15, paint, seg=14, scale_xy=(1, 0.35)),   # 前擋板
         ball('fender', (0, -0.55, R + 0.06), 0.19, paint, scale=(0.65, 1.05, 0.75), keep_above=0.0),
         rod('steer', (0, -0.48, 0.92), (0, -0.46, 1.02), 0.03, 0.03, met),
         rod('bar', (-0.32, -0.45, 1.02), (0.32, -0.45, 1.02), 0.022, 0.022, paint),
         ball('lamp', (0, -0.53, 1.0), 0.07, light, scale=(1, 0.6, 1)),
         ball('seat', (0, 0.22, 0.66), 0.16, cream, scale=(0.75, 1.5, 0.35)), ball('spare', (0, 0.62, 0.5), 0.1, rub, scale=(0.45, 1, 1))]
    return join(P, 'vespa')


def scooter():
    """繁華年代以後的機車（機車潮）：比偉士牌瘦長、前面有車殼與頭燈、座墊下有置物箱；車身用 paint 材質，遊戲可換色。"""
    paint, seat, rub, met, light, dark = mat('paint', (0.85, 0.20, 0.20), 0.35), mat('seat', (0.10, 0.10, 0.11), 0.6), mat('tire', (0.05, 0.05, 0.05), 0.7), mat('chrome', (0.75, 0.75, 0.78), 0.3, 0.7), mat('lamp', (1.0, 0.95, 0.8), 0.1), mat('trim', (0.18, 0.18, 0.2), 0.5)
    R = 0.24
    P = [torus('tire_f', (0, -0.6, R), R, 0.055, rub), torus('tire_b', (0, 0.55, R), R, 0.055, rub),
         rod('hub_f', (-0.05, -0.6, R), (0.05, -0.6, R), 0.1, 0.1, met), rod('hub_b', (-0.05, 0.55, R), (0.05, 0.55, R), 0.1, 0.1, met),
         block('rear', (-0.16, 0.05, 0.3), (0.16, 0.75, 0.62), paint, 0.35), block('floor', (-0.15, -0.38, 0.2), (0.15, 0.1, 0.28), dark, 0.2),
         block('front', (-0.17, -0.62, 0.28), (0.17, -0.36, 0.95), paint, 0.35), block('seat', (-0.15, 0.08, 0.62), (0.15, 0.68, 0.72), seat, 0.4),
         rod('steer', (0, -0.5, 0.95), (0, -0.46, 1.05), 0.03, 0.03, dark), rod('bar', (-0.32, -0.46, 1.05), (0.32, -0.46, 1.05), 0.02, 0.02, dark),
         ball('lamp', (0, -0.63, 0.86), 0.06, light, scale=(1.4, 0.5, 0.8)), block('tail', (-0.08, 0.74, 0.5), (0.08, 0.77, 0.56), mat('brake', (0.8, 0.1, 0.1), 0.3), 0)]
    return join(P, 'scooter')


def car_shape(L, W, H, paint, cab=(0.55, 0.0), extra=None, wheel_r=0.32, name='car'):
    """方盒子汽車的共用骨幹：下車身、上車廂、一圈車窗帶、四個輪子、頭燈與尾燈。車頭朝 −Y，長 L、寬 W、高 H（公尺）。
    cab：(車廂長度佔車身的比例, 車廂中心往後偏移的比例)。extra(P, mats) 讓各車種加自己的配件。"""
    glass, rub, met, light, brake, dark = mat('glass', (0.16, 0.22, 0.28), 0.1), mat('tire', (0.05, 0.05, 0.05), 0.7), mat('chrome', (0.8, 0.8, 0.82), 0.3, 0.7), mat('lamp', (1.0, 0.95, 0.8), 0.1), mat('brake', (0.8, 0.1, 0.1), 0.3), mat('trim', (0.15, 0.15, 0.17), 0.5)
    z0, zb = wheel_r * 0.55, wheel_r + H * 0.32                     # 車身下緣、腰線
    cl, co = L * cab[0], L * cab[1]
    P = [block('lower', (-W / 2, -L / 2, z0), (W / 2, L / 2, zb), paint, 0.25),
         block('cabin', (-W / 2 + 0.06, -cl / 2 + co, zb - 0.02), (W / 2 - 0.06, cl / 2 + co, H), paint, 0.2),
         block('windows', (-W / 2 + 0.05, -cl / 2 + co + 0.08, zb + (H - zb) * 0.22), (W / 2 - 0.05, cl / 2 + co - 0.08, H - (H - zb) * 0.14), glass, 0.1),
         block('bumper_f', (-W / 2, -L / 2 - 0.04, z0), (W / 2, -L / 2 + 0.06, z0 + 0.16), dark, 0.3),
         block('bumper_b', (-W / 2, L / 2 - 0.06, z0), (W / 2, L / 2 + 0.04, z0 + 0.16), dark, 0.3)]
    for sx in (1, -1):
        P.append(ball('head', (sx * (W / 2 - 0.22), -L / 2 - 0.01, zb - 0.12), 0.09, light, scale=(1.2, 0.4, 1)))
        P.append(block('tail', (sx * (W / 2 - 0.08) - 0.1, L / 2 - 0.01, zb - 0.2), (sx * (W / 2 - 0.08) + 0.1, L / 2 + 0.02, zb - 0.08), brake, 0))
        for y in (-L / 2 + wheel_r * 1.6, L / 2 - wheel_r * 1.6):
            x = sx * (W / 2 - 0.1)
            P.append(rod('wheel', (x - 0.12, y, wheel_r), (x + 0.12, y, wheel_r), wheel_r, wheel_r, rub, seg=16))
            P.append(rod('hub', (x + sx * 0.12, y, wheel_r), (x + sx * 0.13, y, wheel_r), wheel_r * 0.55, wheel_r * 0.55, met, seg=12))
    if extra:
        extra(P, dict(glass=glass, dark=dark, light=light, z0=z0, zb=zb, H=H, L=L, W=W))
    return join(P, name)


def sedan():
    """轎車（繁華以後）：車身 paint 材質，遊戲換色。"""
    return car_shape(4.2, 1.7, 1.42, mat('paint', (0.35, 0.45, 0.62), 0.3), cab=(0.5, 0.04), name='sedan')


def taxi():
    """計程車：黃色車身、車頂「TAXI」燈箱。"""
    def ex(P, m):
        P.append(block('sign', (-0.22, -0.15, m['H'] - 0.01), (0.22, 0.15, m['H'] + 0.16), mat('sign', (0.98, 0.98, 0.9), 0.3), 0.2))
    return car_shape(4.3, 1.72, 1.42, mat('paint_fixed', (0.96, 0.80, 0.12), 0.3), cab=(0.5, 0.04), extra=ex, name='taxi')


def ambulance():
    """救護車：白色廂型車、側面紅條與紅十字、車頂紅藍警示燈。"""
    def ex(P, m):
        red = mat('red', (0.85, 0.1, 0.12), 0.4)
        for sx in (1, -1):
            P.append(block('stripe', (sx * m['W'] / 2 - 0.02, -m['L'] / 2 + 0.1, m['zb'] - 0.1), (sx * m['W'] / 2 + 0.02, m['L'] / 2 - 0.1, m['zb'] + 0.05), red, 0))
            P.append(block('x1', (sx * m['W'] / 2 - 0.02, 0.6, 1.5), (sx * m['W'] / 2 + 0.03, 1.2, 1.64), red, 0))
            P.append(block('x2', (sx * m['W'] / 2 - 0.02, 0.83, 1.28), (sx * m['W'] / 2 + 0.03, 0.97, 1.86), red, 0))
        P.append(block('bar_r', (-0.55, -1.6, m['H']), (0, -1.4, m['H'] + 0.14), red, 0.2))
        P.append(block('bar_b', (0, -1.6, m['H']), (0.55, -1.4, m['H'] + 0.14), mat('blue', (0.15, 0.3, 0.9), 0.2), 0.2))
    return car_shape(5.0, 1.9, 2.2, mat('paint_fixed', (0.96, 0.96, 0.95), 0.35), cab=(0.9, 0.02), extra=ex, name='ambulance')


def firetruck():
    """消防車：紅色長車身、白色腰線、車頂橫放的雲梯、車頭警示燈。"""
    def ex(P, m):
        wht, met = mat('white', (0.95, 0.95, 0.95), 0.4), mat('chrome', (0.8, 0.8, 0.82), 0.3, 0.7)
        for sx in (1, -1):
            P.append(block('band', (sx * m['W'] / 2 - 0.02, -m['L'] / 2 + 0.1, m['zb']), (sx * m['W'] / 2 + 0.02, m['L'] / 2 - 0.1, m['zb'] + 0.12), wht, 0))
            P.append(rod('rail', (sx * 0.35, -1.8, m['H'] + 0.25), (sx * 0.35, 3.2, m['H'] + 0.25), 0.04, 0.04, met, seg=6))
        for k in range(10):   # 雲梯的橫檔
            y = -1.7 + k * 0.5
            P.append(rod('rung', (-0.35, y, m['H'] + 0.25), (0.35, y, m['H'] + 0.25), 0.025, 0.025, met, seg=6))
        P.append(block('base', (-0.5, 2.6, m['H']), (0.5, 3.4, m['H'] + 0.2), met, 0.2))
        P.append(block('bar', (-0.6, -3.15, 2.0), (0.6, -2.95, 2.16), mat('red_light', (1.0, 0.2, 0.15), 0.2), 0.2))
    return car_shape(7.2, 2.3, 2.6, mat('paint_fixed', (0.82, 0.10, 0.08), 0.35), cab=(0.95, 0.0), extra=ex, wheel_r=0.48, name='firetruck')


def works_truck():
    """工程車：黃色車頭、後面開放式貨斗裝著三角錐、車頂橘色警示燈。"""
    def ex(P, m):
        orange, wht = mat('cone', (0.98, 0.45, 0.1), 0.5), mat('white', (0.95, 0.95, 0.95), 0.4)
        P.append(block('bed', (-m['W'] / 2, 0.0, m['zb'] - 0.05), (m['W'] / 2, m['L'] / 2, m['zb'] + 0.45), mat('bed', (0.35, 0.36, 0.38), 0.6), 0.1))
        for k in range(4):
            x, y = -0.5 + (k % 2) * 1.0, 0.8 + (k // 2) * 1.0
            P.append(rod('cone', (x, y, m['zb'] + 0.4), (x, y, m['zb'] + 1.0), 0.16, 0.02, orange, seg=8))
            P.append(rod('cband', (x, y, m['zb'] + 0.62), (x, y, m['zb'] + 0.72), 0.12, 0.1, wht, seg=8))
        P.append(ball('beacon', (0, -1.0, m['H'] + 0.08), 0.1, mat('amber', (1.0, 0.6, 0.1), 0.2)))
    return car_shape(5.4, 1.9, 2.1, mat('paint_fixed', (0.96, 0.76, 0.12), 0.4), cab=(0.4, -0.27), extra=ex, wheel_r=0.4, name='works')


def bus():
    """公車（起飛年代以後）：長方車身、兩色塗裝（上白下藍）、一整排車窗、車頭路線牌。"""
    def ex(P, m):
        P.append(block('top', (-m['W'] / 2 + 0.03, -m['L'] / 2 + 0.05, m['H'] - 0.35), (m['W'] / 2 - 0.03, m['L'] / 2 - 0.05, m['H']), mat('white', (0.95, 0.95, 0.92), 0.4), 0.15))
        P.append(block('route', (-0.5, -m['L'] / 2 - 0.03, m['H'] - 0.42), (0.5, -m['L'] / 2 + 0.02, m['H'] - 0.22), mat('sign', (0.1, 0.1, 0.1), 0.3), 0))
        P.append(block('door', (m['W'] / 2 - 0.02, -m['L'] / 2 + 0.6, m['zb'] - 0.3), (m['W'] / 2 + 0.02, -m['L'] / 2 + 1.5, m['H'] - 0.5), m['glass'], 0))
    return car_shape(9.0, 2.4, 3.0, mat('paint_fixed', (0.20, 0.42, 0.70), 0.35), cab=(0.97, 0.0), extra=ex, wheel_r=0.5, name='bus')


def mrt_car():
    """捷運木柵線的一節車廂（1996）：白色方盒子、腰部棕色帶、一整排車窗，底下是膠輪轉向架（不畫輪子，只畫底座）。"""
    paint, glass, brown, dark = mat('paint_fixed', (0.95, 0.95, 0.93), 0.35), mat('glass', (0.16, 0.22, 0.28), 0.1), mat('band', (0.55, 0.32, 0.18), 0.4), mat('trim', (0.15, 0.15, 0.17), 0.5)
    L, W, H = 12.5, 2.5, 3.2
    P = [block('body', (-W / 2, -L / 2, 0.5), (W / 2, L / 2, H), paint, 0.12),
         block('windows', (-W / 2 - 0.02, -L / 2 + 0.4, 1.5), (W / 2 + 0.02, L / 2 - 0.4, 2.5), glass, 0.05),
         block('band', (-W / 2 - 0.03, -L / 2 + 0.05, 1.15), (W / 2 + 0.03, L / 2 - 0.05, 1.35), brown, 0)]
    for y in (-L / 2 + 2.0, L / 2 - 2.0):
        P.append(block('bogie', (-W / 2 + 0.2, y - 1.0, 0.0), (W / 2 - 0.2, y + 1.0, 0.55), dark, 0.2))
    for y in (-L / 2 - 0.02, L / 2 + 0.02):
        P.append(block('end', (-W / 2 + 0.25, y - 0.03, 1.4), (W / 2 - 0.25, y + 0.03, 2.6), glass, 0))
    return join(P, 'mrt')


# ───────────────────────── 主流程 ─────────────────────────
# [舊代碼備查 2026-12-02] 樣品期只有狗、腳踏車、三輪車、偉士牌；S6 量產加貓與七種車
# [舊代碼備查 2026-12-02] 原本只有狗、貓兩種動物；山腳小牧場加黃牛、擎天崗加水牛（cow、buffalo）
ITEMS = [('animal.dog.toy1.lod0', 'dog'), ('animal.cat.toy1.lod0', 'cat'), ('animal.cow.toy1.lod0', 'cow'), ('animal.buffalo.toy1.lod0', 'buffalo'),
         ('vehicle.bicycle.postwar1.lod0', bicycle), ('vehicle.pedicab.postwar1.lod0', pedicab), ('vehicle.vespa.boom1.lod0', vespa),
         ('vehicle.scooter.boom2.lod0', scooter), ('vehicle.sedan.boom2.lod0', sedan), ('vehicle.taxi.boom2.lod0', taxi),
         ('vehicle.bus.boom1.lod0', bus), ('vehicle.ambulance.default.lod0', ambulance), ('vehicle.firetruck.default.lod0', firetruck),
         ('vehicle.works.default.lod0', works_truck), ('vehicle.mrt.mrt1.lod0', mrt_car)]


def main():
    """逐一建模、匯出，最後渲染總表（狗三個動作 + 三台車）。"""
    argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
    samples = int(argv[argv.index('--samples') + 1]) if '--samples' in argv else 24
    hs.FWD = -1
    t0 = time.time()
    prev = os.path.join(kit.ROOT, 'art', 'previews')
    tmp = os.path.join(prev, '_frames')
    shots = []
    # --only cow,buffalo：只重做檔名含這些字的項目，其他維持上次的輸出
    only = argv[argv.index('--only') + 1].split(',') if '--only' in argv else None
    for key, make in ITEMS:
        if only and not any(f'.{k}.' in key for k in only):
            continue
        kit.reset_scene()
        bpy.context.scene.render.fps = hs.FPS
        path = os.path.join(kit.ROOT, 'art', 'samples', key + '.glb')
        if make in ('dog', 'cat'):
            rig, body = build_dog(make)
            for name, frames, fn in (('walk', 16, dog_walk), ('idle', 48, dog_idle), ('sit', 48, dog_sit)):
                dog_action(rig, name, frames, fn)
            hs.set_action(rig, 'walk', 0)
            hs.export(rig, [body], path)
            tris = kit.tri_count(body)
        elif make in COWS:
            rig, body = build_cow(make)
            for name, frames, fn in (('walk', 24, dog_walk), ('idle', 48, dog_idle), ('graze', 48, cow_graze)):
                dog_action(rig, name, frames, fn)
            hs.set_action(rig, 'walk', 0)
            hs.export(rig, [body], path)
            tris = kit.tri_count(body)
        else:
            obj = make()
            export_static(obj, path)
            tris = kit.tri_count(obj)
        print(f'[extras] {key}：{tris} 三角面、{os.path.getsize(path) / 1e3:.0f} KB')
        if '--no-render' in argv:
            continue
        kit.preview_stage(kit.build_materials(kit.ensure_textures()), samples=samples)
        if make in ('dog', 'cat'):
            for name, frame in (('idle', 12), ('walk', 4), ('sit', 12)):
                hs.set_action(rig, name, frame)
                p = os.path.join(tmp, f'{make}_{name}.png')
                hs.shoot((-0.9, -1.1, 0.55), (0, 0, 0.2), 45, (480, 360), p)
                shots.append(p)
        elif make in COWS:
            for name, frame in (('idle', 12), ('walk', 6), ('graze', 12)):
                hs.set_action(rig, name, frame)
                p = os.path.join(tmp, f'{make}_{name}.png')
                hs.shoot((-3.0, -3.4, 1.7), (0, 0, 0.7), 45, (480, 360), p)
                shots.append(p)
        else:
            # 鏡頭距離依車子大小（包圍盒對角線）調整：腳踏車到捷運車廂差十倍
            # [舊代碼備查 2026-12-02] 原本一律 hs.shoot((-2.2, -2.4, 1.3), (0, 0, 0.5), ...)，只適合腳踏車大小
            size = max(obj.dimensions)
            p = os.path.join(tmp, f'{key}.png')
            hs.shoot((-1.0 * size, -1.1 * size, 0.6 * size), (0, 0, obj.dimensions.z * 0.4), 45, (480, 360), p)
            shots.append(p)
    if shots:
        # 只重做部分項目時另存一張，不覆蓋完整的總表
        name = 'extras.toy1.' + '_'.join(only) + '.png' if only else 'extras.toy1.sheet.png'
        hs.grid_sheet(shots, 3 if only else 5, os.path.join(prev, name))
    print(f'[extras] 總計 {time.time() - t0:.1f}s')
    sys.stdout.flush()
    os._exit(0)


if __name__ == '__main__':
    main()
