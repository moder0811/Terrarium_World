# -*- coding: utf-8 -*-
"""玩具風近景人物（S6，SPEC V2.4 第 12.2 節）：12 種身分共用同一套骨架與動作。

比喻：像模型店賣的鐵道小人放大版——頭大身體短、圓滾滾、顏色乾淨，沒有寫實皮膚貼圖。

做法：
  1. 用程式建骨架：骨頭名稱沿用寫實人物（pelvis、spine_01–03、neck_01、head、clavicle、upperarm、lowerarm、hand、
     thigh、calf、foot、ball），所以 human_sample.py 的 walk／run 與 human_acts.py 的 idle／talk／hoe／sit 可以直接套用
     （那些姿勢用「世界軸向的旋轉」描述，不依賴骨頭的區域軸向）。
  2. 每個身體部位是一塊簡單幾何（球、圓柱、方塊），整塊綁在一根骨頭上；關節球比肢體粗一點，蓋住接縫（像可動人偶）。
  3. 同材質的部位合併成一個網格。上衣 cotton、褲裙 twill 的顏色由遊戲依年代與居民換（render/people.ts 的 clothesOf）；
     制服類（學生、警察、消防員、救護員、新郎新娘）改用 uniform／uniform2 材質，遊戲不會換色。
  4. 下載量（SPEC V2.4 第 12.3.1 節：手機首次下載模型 ≤ 5 MB）：12 種身分只有「一般男性」帶全部動作，當動作庫；
     其他身分只匯出外型。遊戲載入動作庫後，把同一組動畫套到每個模型（骨頭名稱相同，AnimationMixer 依名稱綁定）。
  5. 長輩駝背：每段動作都在 spine_02 加往前彎、neck_01 往回抬；小孩腿短，坐下、蹲下時骨盆下降量依腿長縮放。

樣品期的修正（2026-12-02）：第一版髮套蓋到眼睛（改成只留頭頂與後腦）、裙子兩側露出大腿（裙子加寬、裙內大腿變細）、
  膝蓋肩膀有一圈波浪邊（關節球加粗），長輩駝背由 16 度改 24 度。舊版見 git 紀錄。

執行（在 repo 根目錄）：
  blender -b --factory-startup --python art/blender/toy_people.py -- [--no-render] [--samples 16] [--only man,woman]
輸出：art/samples/human.<身分>.toy1.lod0.glb；動作庫就是 human.man.toy1.lod0.glb；
      預覽 art/previews/human.toy1.cast.png（全部身分）、human.toy1.acts.png（一般男性的 13 段動作）
自學關鍵字：armature、rigid skinning、NLA track、glTF skinned mesh、animation retargeting by bone name。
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
import human_acts as ha  # noqa: E402
from human_sample import pitch, roll, yaw  # noqa: E402

# 身材：leg 髖關節離地高度、torso 骨盆頂到肩膀、rh 頭半徑、sw 肩寬一半、hip 兩腿間距一半（公尺）。
BODY = {
    'child': dict(leg=0.46, torso=0.30, rh=0.135, sw=0.14, hip=0.07),
    'teen': dict(leg=0.62, torso=0.38, rh=0.128, sw=0.16, hip=0.08),
    'man': dict(leg=0.76, torso=0.46, rh=0.125, sw=0.19, hip=0.095),
    'woman': dict(leg=0.68, torso=0.40, rh=0.125, sw=0.155, hip=0.08),
    'old_m': dict(leg=0.70, torso=0.44, rh=0.125, sw=0.18, hip=0.09),
    'old_f': dict(leg=0.64, torso=0.39, rh=0.122, sw=0.155, hip=0.08),
}
# 身分：身材、衣著與配件。顏色是 sRGB（0–1）。
#   short 短袖短褲／短袖；skirt 'knee' 及膝裙、'long' 長禮服；hair 'short'／'bob'／'bun'／'gray'；
#   hat 'cap' 學生帽、'police' 警帽、'helmet' 消防盔、'nurse' 救護帽、'veil' 頭紗；
#   uniform 制服不換色；apron 圍裙顏色；tie 領帶或領結顏色；cross 胸前紅十字；stripe 反光條顏色；hunch 駝背角度。
CAST = {
    'child':   dict(body='child', short=True, hair='short', hat='cap', shirt=(0.95, 0.85, 0.35), pants=(0.25, 0.38, 0.62), shoe=(0.85, 0.25, 0.20)),
    'student': dict(body='teen', short=True, hair='short', hat='cap', uniform=True, shirt=(0.96, 0.96, 0.94), pants=(0.62, 0.54, 0.36), shoe=(0.12, 0.10, 0.09)),
    'man':     dict(body='man', hair='short', shirt=(0.82, 0.86, 0.90), pants=(0.25, 0.27, 0.32), shoe=(0.20, 0.14, 0.10)),
    'woman':   dict(body='woman', short=True, skirt='knee', hair='bob', shirt=(0.86, 0.42, 0.42), pants=(0.22, 0.30, 0.48), shoe=(0.30, 0.18, 0.14)),
    'elder':   dict(body='old_m', hair='gray', hunch=24, shirt=(0.88, 0.86, 0.78), pants=(0.30, 0.28, 0.26), shoe=(0.22, 0.18, 0.15)),
    'grandma': dict(body='old_f', hair='bun', hair_rgb=(0.80, 0.80, 0.78), hunch=20, shirt=(0.45, 0.35, 0.50), pants=(0.25, 0.22, 0.24), shoe=(0.15, 0.12, 0.10)),
    'vendor':  dict(body='man', short=True, hair='short', apron=(0.92, 0.92, 0.88), shirt=(0.90, 0.90, 0.88), pants=(0.20, 0.22, 0.26), shoe=(0.15, 0.15, 0.15)),
    'police':  dict(body='man', hair='short', hat='police', uniform=True, shirt=(0.20, 0.27, 0.45), pants=(0.16, 0.20, 0.34), shoe=(0.08, 0.08, 0.08), tie=(0.10, 0.10, 0.12)),
    'fire':    dict(body='man', hair='short', hat='helmet', uniform=True, shirt=(0.18, 0.20, 0.28), pants=(0.18, 0.20, 0.28), shoe=(0.08, 0.08, 0.08), stripe=(0.98, 0.85, 0.20)),
    'medic':   dict(body='man', hair='short', hat='nurse', uniform=True, cross=True, shirt=(0.95, 0.96, 0.97), pants=(0.92, 0.93, 0.95), shoe=(0.85, 0.85, 0.85)),
    'groom':   dict(body='man', hair='short', uniform=True, shirt=(0.10, 0.10, 0.12), pants=(0.10, 0.10, 0.12), shoe=(0.05, 0.05, 0.05), tie=(0.80, 0.12, 0.15), bib=True),
    'bride':   dict(body='woman', skirt='long', hair='bun', hat='veil', uniform=True, shirt=(0.98, 0.97, 0.95), pants=(0.98, 0.97, 0.95), shoe=(0.95, 0.95, 0.95)),
}
LIBRARY = 'man'           # 帶全部動作的那一個（動作庫）
SKIN = (0.95, 0.78, 0.65)
HAIR = (0.10, 0.08, 0.06)
EYE = (0.08, 0.06, 0.05)
ADULT_LEG = 0.92          # 寫實人物的髖關節高度：動作裡寫死的骨盆位移（例如坐下 −0.43 公尺）依這個比例縮放
LOW = False               # 中景簡模（lod1）：球與圓柱的分段減半、省略眼睛腮紅鼻子這類小東西（main 依 --lod1 切換）


# ───────────────────────── 骨架 ─────────────────────────

def build_rig(b):
    """依身材 b 建骨架（面向 −Y，左手在 +X）。回傳骨架物件。"""
    leg, tor, rh, sw, hip = b['leg'], b['torso'], b['rh'], b['sw'], b['hip']
    arm = bpy.data.armatures.new('rig')
    rig = bpy.data.objects.new('rig', arm)
    bpy.context.scene.collection.objects.link(rig)
    bpy.context.view_layer.objects.active = rig
    bpy.ops.object.mode_set(mode='EDIT')
    eb = arm.edit_bones
    top = leg + tor                                 # 肩膀高度
    ua, la = tor * 0.62, tor * 0.55                  # 上臂、前臂長
    thigh = (leg - 0.07) * 0.5

    def bone(name, head, tail, parent=None):
        e = eb.new(name)
        e.head, e.tail = Vector(head), Vector(tail)
        if parent:
            e.parent = eb[parent]
            e.use_connect = False
        return e

    bone('pelvis', (0, 0, leg), (0, 0, leg + 0.08))
    bone('spine_01', (0, 0, leg + 0.08), (0, 0, leg + tor * 0.45), 'pelvis')
    bone('spine_02', (0, 0, leg + tor * 0.45), (0, 0, leg + tor * 0.8), 'spine_01')
    bone('spine_03', (0, 0, leg + tor * 0.8), (0, 0, top), 'spine_02')
    bone('neck_01', (0, 0, top), (0, 0, top + 0.05), 'spine_03')
    bone('head', (0, 0, top + 0.05), (0, 0, top + 0.05 + 2 * rh), 'neck_01')
    for s, sx in (('l', 1), ('r', -1)):
        sh = (sx * sw, 0, top - 0.03)
        bone(f'clavicle_{s}', (sx * 0.03, 0, top - 0.03), sh, 'spine_03')
        # A 字姿勢：手臂往外斜約 12 度，arm_down 會在動作裡轉成自然下垂
        el = (sx * (sw + ua * 0.2), 0, top - 0.03 - ua * 0.98)
        wr = (sx * (sw + (ua + la) * 0.2), 0, top - 0.03 - (ua + la) * 0.98)
        bone(f'upperarm_{s}', sh, el, f'clavicle_{s}')
        bone(f'lowerarm_{s}', el, wr, f'upperarm_{s}')
        bone(f'hand_{s}', wr, (wr[0] + sx * 0.01, 0, wr[2] - 0.07), f'lowerarm_{s}')
        hx = sx * hip
        bone(f'thigh_{s}', (hx, 0, leg), (hx, 0, leg - thigh), 'pelvis')
        bone(f'calf_{s}', (hx, 0, leg - thigh), (hx, 0, 0.07), f'thigh_{s}')
        bone(f'foot_{s}', (hx, 0, 0.07), (hx, -0.07, 0.03), f'calf_{s}')
        bone(f'ball_{s}', (hx, -0.07, 0.03), (hx, -0.12, 0.03), f'foot_{s}')
    bpy.ops.object.mode_set(mode='OBJECT')
    return rig


# ───────────────────────── 幾何 ─────────────────────────

def _obj(name, bm, mat):
    """bmesh → 物件（平滑著色），掛上材質。
    建好先重新計算法線朝外：圓柱經過旋轉後有些面會朝內，材質開了背面剔除（glTF 單面），朝內的面會被剔掉，
    預覽裡手臂擋在胸前時看起來半透明，遊戲裡則會直接看不見。自學關鍵字：face winding、backface culling。"""
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    for p in me.polygons:
        p.use_smooth = True
    me.materials.append(mat)
    o = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(o)
    return o


def ball(name, c, r, mat, scale=(1, 1, 1), seg=(14, 9), keep_above=None, keep=None):
    """橢球。keep_above：只留相對球心高度大於這個值的部分（帽子用）；keep(x, y, z)：自訂要留下的頂點（髮型用）。"""
    bm = bmesh.new()
    if LOW:
        seg = (max(6, seg[0] // 2), max(4, seg[1] // 2))
    bmesh.ops.create_uvsphere(bm, u_segments=seg[0], v_segments=seg[1], radius=r)
    bmesh.ops.scale(bm, vec=Vector(scale), verts=bm.verts)
    if keep_above is not None:
        bmesh.ops.delete(bm, geom=[v for v in bm.verts if v.co.z < keep_above], context='VERTS')
    if keep is not None:
        bmesh.ops.delete(bm, geom=[v for v in bm.verts if not keep(v.co.x, v.co.y, v.co.z)], context='VERTS')
    bmesh.ops.translate(bm, vec=Vector(c), verts=bm.verts)
    return _obj(name, bm, mat)


def rod(name, a, b, r0, r1, mat, seg=10, scale_xy=(1, 1)):
    """從 a 到 b 的圓柱（兩端半徑 r0、r1）。scale_xy 讓截面變成橢圓（身體、褲子用）。"""
    a, b = Vector(a), Vector(b)
    d = b - a
    bm = bmesh.new()
    if LOW:
        seg = max(6, seg // 2)
    bmesh.ops.create_cone(bm, cap_ends=True, cap_tris=False, segments=seg, radius1=r0, radius2=r1, depth=d.length)
    bmesh.ops.scale(bm, vec=Vector((scale_xy[0], scale_xy[1], 1)), verts=bm.verts)
    rot = Vector((0, 0, 1)).rotation_difference(d.normalized()).to_matrix().to_4x4()
    bmesh.ops.transform(bm, matrix=Matrix.Translation((a + b) / 2) @ rot, verts=bm.verts)
    return _obj(name, bm, mat)


def block(name, mn, mx, mat, bevel=0.25):
    """軸對齊的方塊，四邊倒角讓它圓一點（bevel 是最短邊的比例）。"""
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1)
    c = [(mn[i] + mx[i]) / 2 for i in range(3)]
    s = [mx[i] - mn[i] for i in range(3)]
    bmesh.ops.scale(bm, vec=Vector(s), verts=bm.verts)
    if bevel:
        bmesh.ops.bevel(bm, geom=bm.edges[:], offset=min(s) * bevel, segments=2, affect='EDGES')
    bmesh.ops.translate(bm, vec=Vector(c), verts=bm.verts)
    return _obj(name, bm, mat)


def build_body(rig, b, c, M):
    """建各部位並綁到骨頭，同材質合併。b 是身材、c 是身分設定。回傳網格清單。"""
    parts = []   # (物件, 骨頭)
    rh, sw = b['rh'], b['sw']
    H = lambda n: rig.data.bones[n].head_local.copy()   # noqa: E731
    T = lambda n: rig.data.bones[n].tail_local.copy()   # noqa: E731
    top_m, bot_m = M['top'], M['bottom']
    short = c.get('short', False)
    skirt = c.get('skirt')
    fore = M['skin'] if short else top_m
    shin = M['skin'] if (short and not skirt and c['body'] == 'child') or skirt else bot_m
    upleg = M['skin'] if skirt == 'knee' else bot_m
    # ── 頭：略寬的橢球、臉朝 −Y；眼睛兩顆黑點、鼻子小圓點、兩頰淡淡的腮紅
    hc = H('head') + Vector((0, 0, rh * 0.95))
    parts.append((ball('head', hc, rh, M['skin'], scale=(1.0, 0.95, 1.0)), 'head'))
    if not LOW:   # 中景看不清楚五官，簡模不做
        for sx in (1, -1):
            parts.append((ball('eye', hc + Vector((sx * rh * 0.34, -rh * 0.86, rh * 0.02)), rh * 0.13, M['eye'], seg=(8, 6)), 'head'))
            parts.append((ball('cheek', hc + Vector((sx * rh * 0.55, -rh * 0.74, -rh * 0.28)), rh * 0.16, M['blush'], scale=(1, 0.35, 0.7), seg=(8, 6)), 'head'))
        parts.append((ball('nose', hc + Vector((0, -rh * 0.97, -rh * 0.12)), rh * 0.1, M['skin'], seg=(8, 6)), 'head'))
    # ── 頭髮：只留頭頂與後腦，臉露出來；短髮（bob）後面蓋到脖子；髮髻（bun）在後腦多一顆球
    hair = c.get('hair', 'short')
    hr = rh * 1.07
    back = -rh * 1.3 if hair == 'bob' else -rh * 0.55
    parts.append((ball('hair', hc + Vector((0, rh * 0.03, rh * 0.04)), hr, M['hair'], seg=(16, 12),
                       keep=lambda x, y, z: z > hr * 0.3 or (y > hr * 0.15 and z > back) or (abs(x) > hr * 0.8 and z > -hr * 0.2)), 'head'))
    if hair == 'bun':
        parts.append((ball('bun', hc + Vector((0, rh * 0.85, rh * 0.45)), rh * 0.42, M['hair']), 'head'))
    # ── 帽子
    hat = c.get('hat')
    if hat == 'cap':      # 學生帽：帽頂蓋在頭髮上，帽簷在額頭前
        parts.append((ball('cap', hc + Vector((0, 0, rh * 0.35)), rh * 1.12, M['hat'], scale=(1, 1, 0.7), keep_above=0.0), 'head'))
        parts.append((rod('brim', hc + Vector((0, -rh * 0.8, rh * 0.42)), hc + Vector((0, -rh * 1.4, rh * 0.36)), rh * 0.45, rh * 0.45, M['hat'], seg=12, scale_xy=(1, 0.15)), 'head'))
    elif hat == 'police':   # 大盤帽：扁圓帽頂 + 黑帽簷 + 金色帽徽
        parts.append((rod('crown', hc + Vector((0, 0, rh * 0.55)), hc + Vector((0, 0, rh * 1.05)), rh * 1.05, rh * 1.25, M['hat'], seg=16), 'head'))
        parts.append((rod('brim', hc + Vector((0, -rh * 0.85, rh * 0.55)), hc + Vector((0, -rh * 1.45, rh * 0.5)), rh * 0.5, rh * 0.5, M['shoe'], seg=12, scale_xy=(1, 0.15)), 'head'))
        parts.append((ball('badge', hc + Vector((0, -rh * 1.15, rh * 0.85)), rh * 0.16, M['gold'], scale=(1, 0.4, 1), seg=(8, 6)), 'head'))
    elif hat == 'helmet':   # 消防盔：圓頂 + 一圈寬帽簷（後面較長）
        parts.append((ball('helmet', hc + Vector((0, 0, rh * 0.2)), rh * 1.18, M['hat'], scale=(1, 1.05, 0.95), keep_above=0.0), 'head'))
        parts.append((rod('brim', hc + Vector((0, rh * 0.12, rh * 0.18)), hc + Vector((0, rh * 0.12, rh * 0.24)), rh * 1.45, rh * 1.4, M['hat'], seg=16, scale_xy=(1, 1.1)), 'head'))
    elif hat == 'nurse':    # 救護帽：白色小帽 + 紅十字
        parts.append((ball('ncap', hc + Vector((0, 0, rh * 0.45)), rh * 1.0, M['hat'], scale=(1, 1, 0.55), keep_above=0.0), 'head'))
        parts.append((block('nc1', hc + Vector((-rh * 0.25, -rh * 0.95, rh * 0.62)), hc + Vector((rh * 0.25, -rh * 0.85, rh * 0.74)), M['red'], 0), 'head'))
        parts.append((block('nc2', hc + Vector((-rh * 0.06, -rh * 0.95, rh * 0.5)), hc + Vector((rh * 0.06, -rh * 0.85, rh * 0.86)), M['red'], 0), 'head'))
    elif hat == 'veil':     # 頭紗：從後腦垂到背後的半透明白紗（用實心白色代替）
        parts.append((rod('veil', hc + Vector((0, rh * 0.6, rh * 0.5)), hc + Vector((0, rh * 1.3, -rh * 3.2)), rh * 0.8, rh * 1.6, M['hat'], seg=12, scale_xy=(1, 0.3)), 'head'))
        parts.append((ball('tiara', hc + Vector((0, -rh * 0.1, rh * 0.95)), rh * 0.25, M['gold'], scale=(2.4, 0.5, 0.6), seg=(10, 6)), 'head'))
    parts.append((rod('neck', H('neck_01') - Vector((0, 0, 0.03)), T('neck_01') + Vector((0, 0, 0.02)), rh * 0.32, rh * 0.32, M['skin']), 'neck_01'))
    # ── 身體：上半身（spine_02）與肚子（spine_01）兩段，中間重疊蓋住接縫
    wt, dt = sw * 0.92, sw * 0.62
    parts.append((rod('chest', H('spine_02') - Vector((0, 0, 0.02)), T('spine_03'), wt, wt * 0.95, top_m, seg=14, scale_xy=(1, dt / wt)), 'spine_02'))
    parts.append((rod('belly', H('spine_01') - Vector((0, 0, 0.04)), H('spine_02') + Vector((0, 0, 0.03)), wt * 0.98, wt, top_m, seg=14, scale_xy=(1, dt / wt * 1.05)), 'spine_01'))
    parts.append((rod('hips', H('pelvis') - Vector((0, 0, 0.07)), H('pelvis') + Vector((0, 0, 0.09)), wt, wt * 0.98, bot_m, seg=14, scale_xy=(1, dt / wt * 1.05)), 'pelvis'))
    front = -dt - 0.004                                   # 胸口正面的 y
    if c.get('bib'):        # 新郎：白襯衫前襟
        parts.append((block('bib', (-wt * 0.25, front - 0.004, H('spine_02').z), (wt * 0.25, front + 0.01, T('spine_03').z - 0.01), M['white'], 0.1), 'spine_02'))
    if c.get('tie'):        # 領帶（警察）或領結（新郎）
        if c.get('bib'):
            parts.append((ball('bow', (0, front - 0.012, T('spine_03').z - 0.03), 0.03, M['tie'], scale=(1.6, 0.5, 0.8), seg=(8, 6)), 'spine_02'))
        else:
            parts.append((block('tie', (-0.02, front - 0.008, H('spine_02').z), (0.02, front + 0.006, T('spine_03').z - 0.01), M['tie'], 0.1), 'spine_02'))
    if c.get('cross'):      # 救護員胸前紅十字
        zc = (H('spine_02').z + T('spine_03').z) / 2
        parts.append((block('x1', (-0.06, front - 0.008, zc - 0.018), (0.06, front + 0.004, zc + 0.018), M['red'], 0), 'spine_02'))
        parts.append((block('x2', (-0.018, front - 0.008, zc - 0.06), (0.018, front + 0.004, zc + 0.06), M['red'], 0), 'spine_02'))
    if c.get('stripe'):     # 消防衣的反光條：胸口一圈、褲管一圈
        parts.append((rod('band', (0, 0, H('spine_02').z + 0.02), (0, 0, H('spine_02').z + 0.06), wt * 1.03, wt * 1.03, M['stripe'], seg=14, scale_xy=(1, dt / wt * 1.06)), 'spine_02'))
    if c.get('apron'):      # 圍裙：胸口到膝蓋的一片，跟著上半身與骨盆分兩段
        parts.append((block('apron1', (-wt * 0.7, front - 0.01, H('spine_01').z), (wt * 0.7, front + 0.01, H('spine_02').z + 0.12), M['apron'], 0.1), 'spine_02'))
        parts.append((block('apron2', (-wt * 0.85, front - 0.02, H('calf_l').z + 0.08), (wt * 0.85, front + 0.0, H('spine_01').z + 0.02), M['apron'], 0.1), 'pelvis'))
    if skirt:   # 及膝裙或長禮服：從腰往下張開的圓錐，整塊跟著骨盆
        hem = H('calf_l').z - 0.04 if skirt == 'knee' else 0.04
        parts.append((rod('skirt', H('pelvis') + Vector((0, 0, 0.05)), (0, 0, hem), wt * 1.08, wt * (1.6 if skirt == 'knee' else 2.1), bot_m, seg=16, scale_xy=(1, 0.85)), 'pelvis'))
    # ── 四肢：關節球比肢體粗一點、肢體兩端伸進關節球裡
    for s in ('l', 'r'):
        ar = sw * 0.27
        parts.append((ball('shoulder', H(f'upperarm_{s}'), ar * 1.2, top_m), f'upperarm_{s}'))
        parts.append((rod('uarm', H(f'upperarm_{s}'), T(f'upperarm_{s}'), ar, ar * 0.92, top_m), f'upperarm_{s}'))
        parts.append((ball('elbow', H(f'lowerarm_{s}'), ar * 1.0, fore), f'lowerarm_{s}'))
        parts.append((rod('farm', H(f'lowerarm_{s}'), T(f'lowerarm_{s}'), ar * 0.9, ar * 0.8, fore), f'lowerarm_{s}'))
        parts.append((ball('hand', H(f'hand_{s}') + Vector((0, 0, -0.03)), ar * 1.05, M['skin'], scale=(0.8, 1, 1.1)), f'hand_{s}'))
        lr = b['hip'] * 0.95
        tk = 0.8 if skirt else 1.0   # 裙子裡的大腿細一點，不會從裙子兩側穿出來
        parts.append((rod('thigh', H(f'thigh_{s}') + Vector((0, 0, 0.03)), T(f'thigh_{s}'), lr * tk, lr * 0.92 * tk, upleg), f'thigh_{s}'))
        parts.append((ball('knee', H(f'calf_{s}'), lr * 1.0, shin), f'calf_{s}'))
        parts.append((rod('shin', H(f'calf_{s}'), T(f'calf_{s}') + Vector((0, 0, 0.01)), lr * 0.85, lr * 0.7, shin), f'calf_{s}'))
        fx = H(f'foot_{s}').x
        parts.append((block('shoe', (fx - lr * 0.8, -0.14, 0.0), (fx + lr * 0.8, 0.05, 0.08), M['shoe']), f'foot_{s}'))
        if c.get('stripe'):
            z = H(f'calf_{s}').z - 0.1
            parts.append((rod('legband', (fx, 0, z), (fx, 0, z + 0.035), lr * 0.9, lr * 0.88, M['stripe']), f'calf_{s}'))
    for o, bone_name in parts:
        hs.bind_rigid(o, rig, bone_name)
    # 同材質合併：每種材質一個網格
    by_mat = {}
    for o, _ in parts:
        by_mat.setdefault(o.data.materials[0].name, []).append(o)
    out = []
    for name, objs in by_mat.items():
        for o in bpy.context.scene.objects:
            o.select_set(False)
        for o in objs:
            o.select_set(True)
        bpy.context.view_layer.objects.active = objs[0]
        bpy.ops.object.join()
        objs[0].name = objs[0].data.name = name
        out.append(objs[0])
    return out


# ───────────────────────── 動作 ─────────────────────────
# 新動作（S6，SPEC V2.4 第 12.2 節：S4 短程活動與騎車）。寫法同 human_sample.py：D 是每根骨頭相對父骨頭的「世界軸向旋轉」。
#   pitch 正值：往下垂的肢體末端往前擺（往上的骨頭則往後仰）；手臂先乘 base（A 字 → 自然下垂）。
#   手臂 roll：左臂正值往身體中線收、負值往外張；右臂相反。

def sweep_pose(rig, p, base):
    """掃地：上身前傾、雙手握掃帚在身體右前方，左右來回掃。"""
    s = math.sin(2 * math.pi * p)
    D = {
        'spine_01': pitch(-6), 'spine_02': pitch(-12) @ yaw(14 * s),
        'neck_01': pitch(8),
        'thigh_l': pitch(10), 'thigh_r': pitch(4), 'calf_l': pitch(-14), 'calf_r': pitch(-8),
        'upperarm_l': pitch(38 + 6 * s) @ roll(30) @ base['l'], 'upperarm_r': pitch(28 - 6 * s) @ roll(-4) @ base['r'],
        'lowerarm_l': pitch(30), 'lowerarm_r': pitch(42),
    }
    return D, {'pelvis': (0, 0, -0.02)}


def laundry_pose(rig, p, base):
    """晾衣服：仰頭、雙手輪流往前上方伸到竹竿上掛衣服。"""
    a = hs.lerp_table([(0, 120), (0.5, 165), (1, 120)], p)
    b = hs.lerp_table([(0, 165), (0.5, 120), (1, 165)], p)
    D = {
        'spine_02': pitch(6), 'neck_01': pitch(18),
        'upperarm_l': pitch(a) @ roll(10) @ base['l'], 'upperarm_r': pitch(b) @ roll(-10) @ base['r'],
        'lowerarm_l': pitch(20), 'lowerarm_r': pitch(20),
    }
    return D, {}


def carry_pose(rig, p, base):
    """挑擔：照走路的腳步，右手扶著右肩上的扁擔（上臂往外抬、前臂彎回肩上），身體微前傾、步伐沉一點。"""
    D, T = hs.walk_pose(rig, p, base)
    # 上臂往外抬 70 度，前臂繞前後軸（roll）往上彎回肩膀；用 pitch 的話前臂是繞自己的長軸轉，看不出彎（第一版的錯誤）
    D['upperarm_r'] = pitch(10) @ roll(70) @ base['r']
    D['lowerarm_r'] = roll(115)
    D['spine_02'] = D.get('spine_02', Matrix.Identity(3)) @ pitch(-6)
    T = {'pelvis': (0, 0, T['pelvis'][2] - 0.015)}
    return D, T


def squat_pose(rig, p, base):
    """蹲著顧攤：大腿往前上、小腿往後折、腳掌平貼地面，手肘靠在膝上，偶爾抬手招呼。"""
    s = math.sin(2 * math.pi * p)
    D = {
        'spine_01': pitch(-10), 'spine_02': pitch(-10), 'neck_01': pitch(14),
        'thigh_l': pitch(108) @ roll(-10), 'thigh_r': pitch(108) @ roll(10),
        'calf_l': pitch(-138), 'calf_r': pitch(-138),
        'foot_l': pitch(30), 'foot_r': pitch(30),
        'upperarm_l': pitch(40) @ base['l'], 'upperarm_r': pitch(40 + 25 * max(0, s)) @ base['r'],
        'lowerarm_l': pitch(30), 'lowerarm_r': pitch(30 + 40 * max(0, s)),
    }
    return D, {'pelvis': (0, 0, -0.56)}


def walk_dog_pose(rig, p, base):
    """牽狗走：照走路的腳步，左手往前下方伸直拉著狗繩。"""
    D, T = hs.walk_pose(rig, p, base)
    D['upperarm_l'] = pitch(28) @ roll(-6) @ base['l']
    D['lowerarm_l'] = pitch(8)
    return D, T


def walk_kid_pose(rig, p, base):
    """牽小孩走：照走路的腳步，右手往外下方伸、手掌朝下牽著小孩，步伐小一點。"""
    D, T = hs.walk_pose(rig, p, base)
    D['upperarm_r'] = pitch(6) @ roll(16) @ base['r']
    D['lowerarm_r'] = pitch(10)
    for k in ('thigh_l', 'thigh_r'):
        D[k] = D[k] @ Matrix.Identity(3)
    return D, T


def ride_pose(rig, p, base):
    """騎腳踏車：坐在座墊上、上身前傾、雙手往前握把手，兩腳輪流踩踏板。骨盆高度由遊戲放到座墊上，這裡不動。"""
    c = math.cos(2 * math.pi * p)
    D = {
        'spine_01': pitch(-10), 'spine_02': pitch(-10), 'neck_01': pitch(16),
        'thigh_l': pitch(62 + 22 * c), 'thigh_r': pitch(62 - 22 * c),
        'calf_l': pitch(-(78 - 28 * c)), 'calf_r': pitch(-(78 + 28 * c)),
        'upperarm_l': pitch(58) @ roll(14) @ base['l'], 'upperarm_r': pitch(58) @ roll(-14) @ base['r'],
        'lowerarm_l': pitch(22), 'lowerarm_r': pitch(22),
    }
    return D, {}


def scooter_pose(rig, p, base):
    """騎機車：坐直、大腿往前、小腿垂直踩在踏板上，雙手握把手，身體隨路面輕輕晃。"""
    s = math.sin(2 * math.pi * p)
    D = {
        'spine_02': pitch(-4) @ roll(1.5 * s), 'neck_01': pitch(4),
        'thigh_l': pitch(78) @ roll(-8), 'thigh_r': pitch(78) @ roll(8),
        'calf_l': pitch(-72), 'calf_r': pitch(-72),
        'upperarm_l': pitch(52) @ roll(16) @ base['l'], 'upperarm_r': pitch(52) @ roll(-16) @ base['r'],
        'lowerarm_l': pitch(28), 'lowerarm_r': pitch(28),
    }
    return D, {}


ACTS = [('walk', 32, hs.walk_pose), ('run', 20, hs.run_pose)] + ha.ACTS + [
    ('sweep', 40, sweep_pose), ('laundry', 60, laundry_pose), ('carry', 32, carry_pose), ('squat', 60, squat_pose),
    ('walk_dog', 32, walk_dog_pose), ('walk_kid', 32, walk_kid_pose), ('ride', 24, ride_pose), ('scooter', 60, scooter_pose),
]


def adapt(fn, b, hunch):
    """把寫實人物比例的動作改給玩具人物用：骨盆位移依腿長縮放；駝背的人每一格都往前彎、頭抬回來看前方。"""
    k = b['leg'] / ADULT_LEG

    def f(rig, p, base):
        D, T = fn(rig, p, base)
        if hunch:
            I = Matrix.Identity(3)
            D['spine_02'] = pitch(-hunch) @ D.get('spine_02', I)
            D['neck_01'] = pitch(hunch * 0.8) @ D.get('neck_01', I)
        return D, {bn: (v[0] * k, v[1] * k, v[2] * k) for bn, v in T.items()}
    return f


def materials(c):
    """這個身分用到的材質。上衣、褲裙在一般居民是 cotton／twill（遊戲換色），制服是 uniform／uniform2（不換色）。"""
    uni = c.get('uniform', False)
    M = {
        'skin': hs.principled('skin', rgb=SKIN, rough=0.55),
        'top': hs.principled('uniform' if uni else 'cotton', rgb=c['shirt'], rough=0.8),
        'bottom': hs.principled('uniform2' if uni else 'twill', rgb=c['pants'], rough=0.8),
        'hair': hs.principled('hair', rgb=c.get('hair_rgb', (0.86, 0.86, 0.84) if c.get('hair') == 'gray' else HAIR), rough=0.7),
        'shoe': hs.principled('shoe', rgb=c['shoe'], rough=0.5),
        'eye': hs.principled('eye', rgb=EYE, rough=0.15),
        'blush': hs.principled('blush', rgb=(0.95, 0.60, 0.58), rough=0.6),
        'red': hs.principled('red', rgb=(0.85, 0.10, 0.12), rough=0.5),
        'gold': hs.principled('gold', rgb=(0.95, 0.78, 0.25), rough=0.3),
        'white': hs.principled('white', rgb=(0.97, 0.97, 0.96), rough=0.6),
        'tie': hs.principled('tie', rgb=c.get('tie', (0.1, 0.1, 0.1)), rough=0.5),
        'stripe': hs.principled('stripe', rgb=c.get('stripe', (1, 1, 0)), rough=0.3),
        'apron': hs.principled('apron', rgb=c.get('apron', (1, 1, 1)), rough=0.8),
    }
    hat = {'cap': c['pants'] if c['body'] != 'child' else (0.85, 0.25, 0.20), 'police': c['shirt'], 'helmet': (0.85, 0.12, 0.10),
           'nurse': (0.97, 0.97, 0.97), 'veil': (0.98, 0.98, 0.98)}.get(c.get('hat'), (0.2, 0.2, 0.2))
    M['hat'] = hs.principled('hat', rgb=hat, rough=0.5)
    return M


def export(rig, meshes, path, anims):
    """匯出骨架與網格成 .glb；anims=False 時不帶動作（遊戲從動作庫套用）。"""
    os.makedirs(os.path.dirname(path), exist_ok=True)
    for o in bpy.context.scene.objects:
        o.select_set(False)
    rig.select_set(True)
    for o in meshes:
        o.select_set(True)
    bpy.context.view_layer.objects.active = rig
    bpy.ops.export_scene.gltf(filepath=path, export_format='GLB', use_selection=True, export_yup=True,
                              export_skins=True, export_animations=anims, export_animation_mode='NLA_TRACKS', export_morph=False)


def build(kind, with_anims):
    """建一個身分的人物（必要時含全部動作），回傳 (骨架, 網格清單)。"""
    c = CAST[kind]
    b = BODY[c['body']]
    rig = build_rig(b)
    meshes = build_body(rig, b, c, materials(c))
    # 預覽也需要動作，所以每個人物都建動作；只有動作庫匯出時帶上
    for name, frames, fn in ACTS:
        hs.make_action(rig, name, frames, adapt(fn, b, c.get('hunch', 0)))
    return rig, meshes


def export_lod1(kinds):
    """中景簡模：分段減半、沒有五官、不帶骨架與動作（遊戲裡用實例化繪製，站著不動）。
    輸出 human.<身分>.toy1.lod1.glb。遊戲的中景每人只畫一次這個外型，面數越少越好。"""
    global LOW
    LOW = True
    for kind in kinds:
        kit.reset_scene()
        c = CAST[kind]
        b = BODY[c['body']]
        rig = build_rig(b)
        meshes = build_body(rig, b, c, materials(c))
        hs.make_action(rig, 'idle', 2, adapt(ha.idle_pose, b, c.get('hunch', 0)))   # 只為了把手臂放下來（A 字 → 自然下垂）
        hs.set_action(rig, 'idle', 0)
        bpy.context.view_layer.update()
        out = []
        for o in meshes:   # 把目前姿勢「烘」進網格，拿掉骨架
            dg = bpy.context.evaluated_depsgraph_get()
            me = bpy.data.meshes.new_from_object(o.evaluated_get(dg))
            no = bpy.data.objects.new(o.name + '_lod1', me)
            bpy.context.scene.collection.objects.link(no)
            out.append(no)
        path = os.path.join(kit.ROOT, 'art', 'samples', f'human.{kind}.toy1.lod1.glb')
        for o in bpy.context.scene.objects:
            o.select_set(False)
        for o in out:
            o.select_set(True)
        bpy.ops.export_scene.gltf(filepath=path, export_format='GLB', use_selection=True, export_yup=True, export_animations=False, export_skins=False)
        print(f'[toy] lod1 {kind}：{sum(kit.tri_count(o) for o in out)} 三角面、{os.path.getsize(path) / 1e3:.0f} KB')
    sys.stdout.flush()
    os._exit(0)


def main():
    """全部身分：建模 → 匯出 → （可選）渲染預覽：全部身分站姿總表、一般男性 13 段動作總表。"""
    argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
    samples = int(argv[argv.index('--samples') + 1]) if '--samples' in argv else 16
    only = argv[argv.index('--only') + 1].split(',') if '--only' in argv else list(CAST)
    if '--lod1' in argv:
        return export_lod1(only)
    hs.FWD = -1                                   # 這套骨架面向 −Y（pitch 的正負依此換算）
    t0 = time.time()
    prev = os.path.join(kit.ROOT, 'art', 'previews')
    tmp = os.path.join(prev, '_frames')
    cast, acts = [], []
    for kind in only:
        kit.reset_scene()
        bpy.context.scene.render.fps = hs.FPS
        lib = kind == LIBRARY
        rig, meshes = build(kind, lib)
        tris = sum(kit.tri_count(o) for o in meshes)
        path = os.path.join(kit.ROOT, 'art', 'samples', f'human.{kind}.toy1.lod0.glb')
        hs.set_action(rig, 'walk', 0)
        export(rig, meshes, path, lib)
        print(f'[toy] {kind}：{tris} 三角面、{len(meshes)} 個網格、{os.path.getsize(path) / 1e3:.0f} KB' + ('（動作庫）' if lib else ''))
        if '--no-render' in argv:
            continue
        kit.preview_stage(kit.build_materials(kit.ensure_textures()), samples=samples)
        b = BODY[CAST[kind]['body']]
        h = b['leg'] + b['torso']
        hs.set_action(rig, 'talk', 12)
        p = os.path.join(tmp, f'cast_{kind}.png')
        hs.shoot((-1.5, -3.0, 1.05), (0, 0, 0.62), 45, (300, 420), p)
        cast.append(p)
        if lib:
            for name, frames, _ in ACTS:
                hs.set_action(rig, name, frames // 3)
                q = os.path.join(tmp, f'acts_{name}.png')
                hs.shoot((-1.3 * h, -2.6 * h, 0.9 * h), (0, 0, h * 0.55), 45, (300, 400), q)
                acts.append(q)
    if cast:
        hs.grid_sheet(cast, 6, os.path.join(prev, 'human.toy1.cast.png'))
    if acts:
        hs.grid_sheet(acts, 7, os.path.join(prev, 'human.toy1.acts.png'))
    print(f'[toy] 總計 {time.time() - t0:.1f}s')
    sys.stdout.flush()
    os._exit(0)


if __name__ == '__main__':
    main()
