# -*- coding: utf-8 -*-
"""寫實人物樣品：戰後年代的中年男性（白汗衫背心、深色寬褲、木屐），含走路與逃跑兩段關鍵影格動作。

執行（在 repo 根目錄）：
  blender -b --factory-startup --python art/blender/human_sample.py -- [--samples 48] [--no-render] [--retex]

流程：
  1. MPFB2 建人體（男性、約 48 歲、亞洲人、偏矮），烘焙體型，套 game_engine 骨架（53 根骨頭，命名類似 Unreal）。
  2. 從 MPFB 的輔助幾何取出眼球、頭髮輪廓；身體只留 body 群組。
  3. 衣服從身體表面「長」出來：複製對應區域的面，往外推、褲管撐寬。因為是複製的，骨架權重直接沿用。
     被衣服完全蓋住的身體面刪掉（省面數、避免皮膚穿出衣服）。
  4. 木屐、眉毛、睫毛、髮套用腳本建，全部綁到 foot 或 head 骨頭。
  5. MPFB 的皮膚是程式節點，glTF 匯不出去，用 Cycles 把它烘焙成 2048 貼圖，再加毛孔法線。
  6. 減面到 LOD0 預算（12,000 三角面），做走路、逃跑兩段循環動作，匯出 .glb，渲染預覽圖。

動作的寫法（不用猜每根骨頭的區域軸向）：
  每根骨頭指定一個「世界軸向的旋轉 D」，總旋轉 W = D @ W_父；
  Blender 姿勢骨頭要的是區域旋轉 L = R_rest⁻¹ @ W_父⁻¹ @ W @ R_rest（R_rest 是骨頭在骨架空間的靜止方向）。
  推導：姿勢方向 O = O_父 @ (R_rest父⁻¹ @ R_rest) @ L，且 O = W @ R_rest，代入即得。
  自學關鍵字：forward kinematics、bone rest matrix、change of basis。
"""
import math
import os
import sys
import time

import addon_utils
import bmesh
import bpy
import numpy as np
from mathutils import Matrix, Quaternion, Vector
from mathutils.bvhtree import BVHTree

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import kit  # noqa: E402

KEY = 'human.man_mid.postwar1.lod0'
MPFB = 'bl_ext.blender_org.mpfb'
FPS = 30
CLOG = 0.03            # 木屐鞋底厚度：整個人要抬高這麼多
BUDGET = 12000         # 素材規格書第三節 6：近景 LOD0 約 12,000 三角面


# ───────────────────────── 貼圖 ─────────────────────────

def tex_cotton(n=512, seed=101):
    """白色棉質汗衫（0.3 公尺見方）：細密平織紋、洗舊的泛黃與汗漬。回傳 (顏色, 法線)。"""
    rng = np.random.default_rng(seed)
    x = np.arange(n)
    weave = (np.sin(x[None, :] * math.pi * 0.9) * np.sin(x[:, None] * math.pi * 0.9)) * 0.5 + 0.5
    stain = kit._fbm(n, rng, 3, octaves=4)
    rgb = np.array([0.88, 0.87, 0.82]) * (0.94 + 0.06 * weave)[..., None]
    rgb = rgb * (1 - 0.12 * np.clip((stain - 0.55) * 3, 0, 1))[..., None] + \
        np.array([0.05, 0.04, -0.02]) * np.clip((stain - 0.55) * 3, 0, 1)[..., None]
    return kit._rgba(rgb), kit._normal_from_height(weave * 0.6 + kit._fbm(n, rng, 32, octaves=2), 0.8)


def tex_twill(n=512, seed=111):
    """深色斜紋布長褲（0.3 公尺見方）：斜向織紋、膝蓋與褲腳磨白。回傳 (顏色, 法線)。"""
    rng = np.random.default_rng(seed)
    y, x = np.mgrid[0:n, 0:n]
    tw = (np.sin((x + y) * math.pi * 0.5) * 0.5 + 0.5)          # 45 度斜紋
    wear = kit._fbm(n, rng, 4, octaves=5)
    rgb = np.array([0.20, 0.21, 0.23]) * (0.85 + 0.2 * tw)[..., None] * (0.85 + 0.35 * wear)[..., None]
    return kit._rgba(rgb), kit._normal_from_height(tw * 0.8, 1.0)


def tex_hair(n=512, seed=121):
    """平頭短髮（10 公分見方）：沒有方向性的細碎髮茬，黑髮夾少量白髮（中年），不透明。回傳 (顏色, 法線)。

    [舊代碼備查 2026-12-01] 第一版是沿 v 方向的髮絲加髮際線透明度：頭頂 UV 繞極點時被拉扯，出現一塊反光的星形，
      髮際線也出現半透明鋸齒三角形。平頭的髮茬沒有明顯方向，改用等向性的雜訊，UV 用世界座標投影。
    """
    rng = np.random.default_rng(seed)
    fine = kit._fbm(n, rng, 128, octaves=2)
    clump = kit._fbm(n, rng, 16, octaves=3)
    grey = (rng.random((n, n)) < 0.05) * rng.uniform(0.3, 0.6, (n, n))
    rgb = np.zeros((n, n, 3)) + np.array([0.04, 0.036, 0.033])
    rgb = rgb * (0.5 + 0.9 * fine * (0.7 + 0.6 * clump))[..., None] + grey[..., None] * np.array([0.5, 0.5, 0.48])
    return kit._rgba(rgb), kit._normal_from_height(fine * 3 + clump, 2.0)


def tex_brow(n=256, seed=131):
    """眉毛、睫毛共用的毛髮貼圖：一根根往同一方向斜的短毛，帶透明度。回傳 RGBA。"""
    rng = np.random.default_rng(seed)
    alpha = np.zeros((n, n))
    for _ in range(900):
        x0, y0 = rng.uniform(0, n), rng.uniform(0, n * 0.75)
        ang = math.radians(rng.uniform(55, 80))
        ln = rng.uniform(n * 0.12, n * 0.3)
        for t in np.linspace(0, 1, 24):
            xi, yi = int(x0 + math.cos(ang) * ln * t) % n, int(y0 + math.sin(ang) * ln * t)
            if 0 <= yi < n:
                alpha[yi, xi] = max(alpha[yi, xi], 1 - 0.5 * t)
    blur = alpha
    for _ in range(2):
        blur = (blur + np.roll(blur, 1, 0) + np.roll(blur, 1, 1)) / 3
    u = np.linspace(0, 1, n)[None, :]
    edge = np.clip(np.minimum(u, 1 - u) * 8, 0, 1)
    a = np.clip(np.maximum(alpha, blur * 1.5) * edge, 0, 1)
    rgb = np.zeros((n, n, 3)) + np.array([0.03, 0.025, 0.02])
    return np.concatenate([rgb, a[..., None]], -1)


def tex_eye(n=256, seed=141):
    """眼球（正面投影）：灰白鞏膜、深褐虹膜放射紋、黑瞳孔，邊緣微微發紅。回傳 RGBA。

    座標：貼圖中心是瞳孔；半徑 0.5 是眼球輪廓。虹膜直徑約 11.5 公釐、眼球約 24 公釐 → 虹膜半徑約 0.24。
    """
    rng = np.random.default_rng(seed)
    y, x = (np.mgrid[0:n, 0:n] + 0.5) / n - 0.5
    r = np.sqrt(x * x + y * y)
    th = np.arctan2(y, x)
    streak = np.sin(th * 60 + kit._fbm(n, rng, 8, octaves=3) * 12) * 0.5 + 0.5
    sclera = np.array([0.86, 0.83, 0.78]) - np.clip((r - 0.3) * 2, 0, 1)[..., None] * np.array([0.0, 0.12, 0.12])
    iris = np.array([0.20, 0.11, 0.06]) * (0.6 + 0.6 * streak)[..., None] * (0.7 + 0.5 * r[..., None] / 0.24)
    rgb = np.where((r < 0.24)[..., None], iris, sclera)
    rgb = np.where((r < 0.1)[..., None], np.array([0.01, 0.01, 0.01]), rgb)
    ring = np.clip(1 - abs(r - 0.24) * 60, 0, 1)                     # 虹膜外圈較深的環
    rgb = rgb * (1 - 0.5 * ring)[..., None]
    return kit._rgba(rgb)


def save_tex(name, arr, fmt='JPEG'):
    """存貼圖並回傳路徑（已存在就沿用，--retex 時重做）。"""
    ext = '.png' if fmt == 'PNG' else '.jpg'
    p = os.path.join(kit.TEX_DIR, name + ext)
    if not os.path.exists(p) or RETEX:
        kit._save_image(name, arr() if callable(arr) else arr, fmt)
    return p


def principled(name, color_path=None, normal_path=None, rgb=(1, 1, 1), rough=0.6, alpha=False, uv=None,
               double=False):
    """建一個 glTF 相容的 Principled 材質：可選顏色貼圖、法線貼圖、透明度；uv 是世界座標投影的一格公尺數。"""
    m = bpy.data.materials.new(name)
    bsdf = kit._principled(m)
    nt = m.node_tree
    bsdf.inputs['Roughness'].default_value = rough
    bsdf.inputs['Base Color'].default_value = (*kit._srgb_to_linear(rgb), 1)
    if color_path:
        im = nt.nodes.new('ShaderNodeTexImage')
        im.image = bpy.data.images.load(color_path, check_existing=True)
        nt.links.new(im.outputs['Color'], bsdf.inputs['Base Color'])
        if alpha:
            nt.links.new(im.outputs['Alpha'], bsdf.inputs['Alpha'])
            try:
                m.surface_render_method = 'DITHERED'      # 毛髮用 alpha clip 式的混色，不會有排序問題
            except Exception:
                m.blend_method = 'CLIP'
    if normal_path:
        ni = nt.nodes.new('ShaderNodeTexImage')
        ni.image = bpy.data.images.load(normal_path, check_existing=True)
        ni.image.colorspace_settings.name = 'Non-Color'
        nm = nt.nodes.new('ShaderNodeNormalMap')
        nt.links.new(ni.outputs['Color'], nm.inputs['Color'])
        nt.links.new(nm.outputs['Normal'], bsdf.inputs['Normal'])
    m.use_backface_culling = not double            # glTF 的 doubleSided 由這個旗標決定
    if uv:
        m['uv'] = uv
    return m


# ───────────────────────── 網格工具 ─────────────────────────

def vgroup_sets(obj):
    """回傳 {群組名稱: 該群組裡權重 > 0 的頂點索引集合}。"""
    names = {g.index: g.name for g in obj.vertex_groups}
    sets = {n: set() for n in names.values()}
    for v in obj.data.vertices:
        for g in v.groups:
            if g.weight > 0:
                sets[names[g.group]].add(v.index)
    return sets


def dominant_bone(obj, bones):
    """每個頂點權重最大的骨頭名稱（只考慮 bones 裡的群組）。"""
    names = {g.index: g.name for g in obj.vertex_groups}
    out = []
    for v in obj.data.vertices:
        best, bw = None, 0.0
        for g in v.groups:
            n = names[g.group]
            if n in bones and g.weight > bw:
                best, bw = n, g.weight
        out.append(best)
    return out


def keep_verts(obj, keep):
    """只保留 keep 集合裡的頂點（其餘刪掉，連帶的面也刪掉）。用 bmesh 純資料操作，不靠編輯模式。"""
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    bm.verts.ensure_lookup_table()
    bmesh.ops.delete(bm, geom=[v for v in bm.verts if v.index not in keep], context='VERTS')
    bm.to_mesh(obj.data)
    bm.free()


def delete_faces(obj, pred):
    """刪掉 pred(face) 為真的面，以及因此落單的頂點。"""
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    bmesh.ops.delete(bm, geom=[f for f in bm.faces if pred(f)], context='FACES')
    loose = [v for v in bm.verts if not v.link_faces]
    bmesh.ops.delete(bm, geom=loose, context='VERTS')
    bm.to_mesh(obj.data)
    bm.free()


def duplicate(obj, name):
    """複製物件與網格（連同頂點群組、修改器、父物件），放進同一個場景。"""
    o = obj.copy()
    o.data = obj.data.copy()
    o.name = o.data.name = name
    bpy.context.scene.collection.objects.link(o)
    return o


def bind_rigid(obj, rig, bone):
    """把一個配件整塊綁在某根骨頭上：權重 1.0 的頂點群組 + 骨架修改器 + 父物件設為骨架。"""
    vg = obj.vertex_groups.new(name=bone)
    vg.add(list(range(len(obj.data.vertices))), 1.0, 'REPLACE')
    obj.parent = rig
    obj.matrix_parent_inverse = rig.matrix_world.inverted()
    mod = obj.modifiers.new('Armature', 'ARMATURE')
    mod.object = rig


def decimate(obj, ratio, protect=None):
    """減面（collapse，邊塌縮）：會保留 UV 與頂點群組權重。為避免把骨架變形烘進去，先暫時關掉骨架修改器。

    protect：頂點群組名稱。Decimate 的頂點群組權重越高越會被減；設 invert 後反過來，權重高的地方（臉）保留細節。
    """
    if ratio >= 0.999:
        return
    arm = [m for m in obj.modifiers if m.type == 'ARMATURE']
    for m in arm:
        m.show_viewport = False
    d = obj.modifiers.new('dec', 'DECIMATE')
    d.ratio = ratio
    d.use_collapse_triangulate = True
    if protect and protect in obj.vertex_groups:
        d.vertex_group = protect
        d.invert_vertex_group = True
        d.vertex_group_factor = 4.0
    dg = bpy.context.evaluated_depsgraph_get()
    dg.update()
    me = bpy.data.meshes.new_from_object(obj.evaluated_get(dg), preserve_all_data_layers=True, depsgraph=dg)
    obj.modifiers.remove(d)
    old = obj.data
    obj.data = me
    bpy.data.meshes.remove(old)
    for m in arm:
        m.show_viewport = True


# ───────────────────────── 建人體 ─────────────────────────

def create_human():
    """用 MPFB2 建人體並套骨架，回傳 (body, rig)。體型參數見下方註解。"""
    addon_utils.enable(MPFB, default_set=True, handle_error=None)
    from bl_ext.blender_org.mpfb.services.humanservice import HumanService
    from bl_ext.blender_org.mpfb.services.targetservice import TargetService
    macro = TargetService.get_default_macro_info_dict()
    # MakeHuman 的年齡參數：0.5 = 25 歲、1.0 = 90 歲，中間線性 → 48 歲 ≈ 0.5 + (48−25)/65×0.5 ≈ 0.68
    # [舊代碼備查 2026-12-01] height=0.38 → 實測只有 1.556 公尺，太矮；戰後台灣成年男性平均約 1.63–1.65 公尺
    #   age=0.68（約 48 歲）預覽看起來像 25 歲，MakeHuman 的老化效果偏弱；調到 0.75（約 57 歲）
    macro.update(gender=1.0, age=0.75, weight=0.6, muscle=0.55, height=0.5, proportions=0.5)
    macro['race'] = {'asian': 1.0, 'caucasian': 0.0, 'african': 0.0}
    body = HumanService.create_human(macro_detail_dict=macro)
    TargetService.bake_targets(body)               # 把體型形狀鍵烘進網格，之後才能減面、匯出
    rig = HumanService.add_builtin_rig(body, 'game_engine')
    return body, rig


def bone_head(rig, name):
    """骨頭靜止時頭端的世界座標。"""
    return rig.matrix_world @ rig.data.bones[name].head_local


def bone_tail(rig, name):
    """骨頭靜止時尾端的世界座標。"""
    return rig.matrix_world @ rig.data.bones[name].tail_local


def split_helpers(body):
    """從身體拆出眼球，身體本身只留 body 群組。回傳 eyes。

    [舊代碼備查 2026-12-01] 原本也拆出 helper-hair 當髮套：但那是長髮用的輪廓，垂到胸前，
      中年男性看起來像長髮女性。改成 make_hair_cap 從頭皮本身長出平頭。
    """
    sets = vgroup_sets(body)
    eyes = duplicate(body, 'eyes')
    keep_verts(eyes, sets['helper-l-eye'] | sets['helper-r-eye'])
    keep_verts(body, sets['body'])
    for o in (body, eyes):
        for m in list(o.modifiers):
            if m.type == 'MASK':
                o.modifiers.remove(m)
    return eyes


# ───────────────────────── 衣服 ─────────────────────────

TORSO = {'spine_01', 'spine_02', 'spine_03', 'clavicle_l', 'clavicle_r', 'pelvis'}
LEGS = {'pelvis', 'thigh_l', 'thigh_r', 'calf_l', 'calf_r'}


def neighbors(me):
    """每個頂點的相鄰頂點表（由邊建立）。"""
    nb = [set() for _ in me.vertices]
    for e in me.edges:
        a, b = e.vertices
        nb[a].add(b)
        nb[b].add(a)
    return nb


def open_selection(sel, nb, n=1):
    """形態學開運算：先內縮 n 圈（去掉邊界頂點）再外擴 n 圈，磨掉選取區域邊緣的細尖刺與孤島。

    比喻：像把剪紙的毛邊先剪掉一圈再補回一圈，粗的形狀不變，細的毛刺就消失了。
    自學關鍵字：morphological opening、erosion、dilation。
    """
    s = set(sel)
    for _ in range(n):
        s = {i for i in s if nb[i] <= s}            # 所有鄰居都在選取內才保留（集合的 <= 是「子集合」）
    for _ in range(n):
        s = s | {j for i in s for j in nb[i] if j in sel}
    return s


def body_tree(body):
    """身體表面的 BVH 樹（世界座標），用來把衣服推回皮膚外面。要在刪掉被遮住的面之前建。"""
    mw = body.matrix_world
    return BVHTree.FromPolygons([mw @ v.co for v in body.data.vertices], [tuple(p.vertices) for p in body.data.polygons])


def relax_outside(obj, tree, gap, iters=6, lam=0.5):
    """衣服的拉普拉斯平滑：每輪把頂點往鄰居平均位置移 lam 比例，抹掉照抄身體來的細節（乳頭、肋骨、鋸齒邊）；
    每輪結束再檢查，離皮膚不到 gap 的頂點推回皮膚外 gap 公尺，保證不會穿模。

    自學關鍵字：Laplacian smoothing、shrinkwrap、collision offset。
    """
    me = obj.data
    nb = neighbors(me)
    # 邊界頂點（只屬於一個面的邊）不平滑：否則衣服邊緣會往內縮，露出底下已刪掉的身體（第一版汗衫側面的黑洞）
    cnt = {}
    for p in me.polygons:
        for k in p.edge_keys:
            cnt[k] = cnt.get(k, 0) + 1
    border = {i for k, n in cnt.items() if n == 1 for i in k}
    bnb = {i: [j for j in nb[i] if j in border] for i in border}   # 邊界頂點在邊界線上的兩個鄰居
    co = [v.co.copy() for v in me.vertices]
    for _ in range(iters):
        new = []
        for i, c in enumerate(co):
            if nb[i] and i not in border:
                avg = sum((co[j] for j in nb[i]), Vector()) / len(nb[i])
                c = c + (avg - c) * lam
            elif len(bnb.get(i, ())) == 2:
                # 邊界只沿邊界線本身做一維平滑：把領口、袖口的鋸齒拉順，又不會整片往內縮
                avg = (co[bnb[i][0]] + co[bnb[i][1]]) / 2
                c = c + (avg - c) * 0.5
            loc, nrm, _f, _d = tree.find_nearest(c)
            if loc is not None:
                h = (c - loc).dot(nrm)
                if h < gap:
                    c = c + nrm * (gap - h)
            new.append(c)
        co = new
    for v, c in zip(me.vertices, co):
        v.co = c


def make_clothes(body, rig, M):
    """從身體長出汗衫背心與寬褲，並刪掉被完全蓋住的身體面。回傳 (shirt, pants)。

    [舊代碼備查 2026-12-01] 第一版背心用「主導骨頭是軀幹」選區：肩膀頂端歸 upperarm，結果沒有肩帶、像平口小可愛，
      邊緣還沿著網格參差。改成用幾何條件定領口、袖口與肩帶（下方 shirt 判斷）。
    """
    me = body.data
    bones = {b.name for b in rig.data.bones}
    dom = dominant_bone(body, bones)
    tree = body_tree(body)
    waist = bone_head(rig, 'spine_01').z + 0.02
    clav_z = bone_head(rig, 'clavicle_l').z
    sh = bone_head(rig, 'upperarm_l')                # 肩關節（左）
    sh_x, sh_z = abs(sh.x), sh.z
    spine_y = bone_head(rig, 'spine_03').y
    ankle = bone_head(rig, 'foot_l').z + 0.06
    shirt_v, pants_v = set(), set()
    for v in me.vertices:
        d, co = dom[v.index], v.co
        ax = abs(co.x)
        front = (co.y - spine_y) * FWD > 0           # 在脊椎前方
        torso = d in TORSO or (d and d.startswith('upperarm') and (co - Vector((math.copysign(sh_x, co.x), sh.y, sh_z))).length < 0.07)
        # [舊代碼備查 2026-12-01] 袖口 sh_x−0.045、領口 |x|<0.09：肩帶只剩 1.5–3 公分，被 open_selection 磨光
        armhole = ax > sh_x - 0.03 and co.z < sh_z + 0.02       # 袖口：肩關節內側 3 公分以外、肩頂以下挖空
        beyond = ax > sh_x + 0.01                                  # 肩膀外側整個不要
        neck_cut = clav_z - 0.035 + 0.9 * ax if front else clav_z + 0.02
        neckline = ax < 0.07 and co.z > neck_cut                   # 前領口挖成 U 字，後領口較高；肩帶約 7 公分寬
        if torso and co.z > waist - 0.12 and not (armhole or beyond or neckline):
            shirt_v.add(v.index)
        if (d in LEGS or (d == 'spine_01' and co.z < waist + 0.03)) and ankle < co.z < waist + 0.03:
            pants_v.add(v.index)                    # 長褲：腰到腳踝上方
    # [舊代碼備查 2026-12-01] 直接用主導骨頭選出的區域：肩膀、腋下邊緣參差，推出去後變成一根根尖刺
    nb = neighbors(me)
    shirt_v = open_selection(shirt_v, nb, 1)
    pants_v = open_selection(pants_v, nb, 1)
    shirt = duplicate(body, 'shirt')
    keep_verts(shirt, shirt_v)
    pants = duplicate(body, 'pants')
    keep_verts(pants, pants_v)

    # 背心：平滑後貼在皮膚外 6 公釐；褲子往外推 1.5 公分，褲管再撐成直筒寬褲，最後也平滑一次
    relax_outside(shirt, tree, 0.006, iters=8)
    segs = {}
    for b in ('thigh_l', 'calf_l', 'thigh_r', 'calf_r'):
        segs[b] = (bone_head(rig, b), bone_tail(rig, b))
    pdom = dominant_bone(pants, bones)
    for v in pants.data.vertices:
        d = pdom[v.index]
        v.co += v.normal * 0.015
        if d in segs:
            a, b = segs[d]
            ab = b - a
            t = max(0.0, min(1.0, (v.co - a).dot(ab) / ab.length_squared))
            c = a + ab * t
            radial = v.co - c
            radial.z = 0                            # 只往水平方向撐，褲管才會垂直
            r = radial.length
            # 大腿根 9.5 公分 → 膝蓋 8 公分 → 小腿 7.5 公分 → 褲腳 7 公分（直筒、略寬鬆）
            rmin = 0.095 - 0.015 * t if d.startswith('thigh') else 0.08 - 0.01 * t
            if 1e-6 < r < rmin:
                v.co += radial / r * (rmin - r) * 0.85
    relax_outside(pants, tree, 0.012, iters=4, lam=0.4)
    for o in (shirt, pants):
        o.data.materials.clear()
    shirt.data.materials.append(M['cotton'])
    pants.data.materials.append(M['twill'])

    # 刪掉被衣服完全蓋住的身體面（留一圈邊界，避免領口、袖口、腰頭露縫）
    covered = shirt_v | pants_v
    edge = set()
    for e in me.edges:
        a, b = e.vertices
        if (a in covered) != (b in covered):
            edge.update((a, b))
    # [舊代碼備查 2026-12-01] 原本往內擴 2 圈：從袖口看得到身體裡面被刪空的洞，加到 4 圈
    for _ in range(4):                              # 邊界往內擴四圈
        grow = set()
        for e in me.edges:
            a, b = e.vertices
            if a in edge or b in edge:
                grow.update((a, b))
        edge |= grow
    inner = covered - edge
    delete_faces(body, lambda f: all(v.index in inner for v in f.verts))
    return shirt, pants


def delete_covered(body, sel, rings=1):
    """刪掉 sel 區域內、離邊界超過 rings 圈的身體面（被髮套蓋住的頭皮），省面數也避免頭皮穿出頭髮。"""
    me = body.data
    edge = set()
    for e in me.edges:
        a, b = e.vertices
        if (a in sel) != (b in sel):
            edge.update((a, b))
    nb = neighbors(me)
    for _ in range(rings):
        edge |= {j for i in edge for j in nb[i]}
    inner = sel - edge
    delete_faces(body, lambda f: all(v.index in inner for v in f.verts))


def make_clogs(body, rig, M):
    """木屐：每隻腳一塊木頭鞋底（厚 3 公分）加一條紅褐色橡膠鞋帶，整塊綁在 foot 骨頭上。回傳物件清單。"""
    bones = {b.name for b in rig.data.bones}
    dom = dominant_bone(body, bones)
    out = []
    for side in ('l', 'r'):
        pts = [body.data.vertices[i].co for i, d in enumerate(dom) if d in (f'foot_{side}', f'ball_{side}')]
        x0, x1 = min(p.x for p in pts) - 0.008, max(p.x for p in pts) + 0.008
        y0, y1 = min(p.y for p in pts) - 0.01, max(p.y for p in pts) + 0.01
        sole = kit.box('clog_' + side, (x0, y0, -CLOG), (x1, y1, 0.0), M['wood'])
        kit.box_uv(sole)
        bind_rigid(sole, rig, f'foot_{side}')
        out.append(sole)
        # 鞋帶：橫跨腳背的拱形帶子，位置在前腳掌（從腳尖往後約 30%）
        fwd = -1 if FWD < 0 else 1
        ys = y0 + 0.3 * (y1 - y0) if fwd < 0 else y1 - 0.3 * (y1 - y0)
        near = [p for p in pts if abs(p.y - ys) < 0.02]
        top = max(p.z for p in near) + 0.006
        bm = bmesh.new()
        seg = 10
        rows = []
        for k in range(seg + 1):
            t = k / seg
            x = x0 + 0.004 + (x1 - x0 - 0.008) * t
            z = 0.002 + (top - 0.002) * math.sin(math.pi * t) ** 0.6
            rows.append([bm.verts.new((x, ys - 0.018, z)), bm.verts.new((x, ys + 0.018, z))])
        for a, b in zip(rows, rows[1:]):
            bm.faces.new((a[0], b[0], b[1], a[1]))
        strap = kit.mesh_obj('strap_' + side, bm, M['strap'])
        bind_rigid(strap, rig, f'foot_{side}')
        out.append(strap)
    return out


# ───────────────────────── 頭部配件 ─────────────────────────

def eye_info(eyes):
    """回傳左右眼的 (中心, 半徑)，用眼球網格的外框估算。"""
    out = []
    xs = [v.co.x for v in eyes.data.vertices]
    mid = (min(xs) + max(xs)) / 2
    for sign in (1, -1):
        pts = [v.co for v in eyes.data.vertices if (v.co.x - mid) * sign > 0]
        c = sum(pts, Vector()) / len(pts)
        r = max((p - c).length for p in pts)
        out.append((c, r))
    return out


def setup_eyes(eyes, rig, M):
    """眼球：用正面投影給 UV（瞳孔在正前方），換上眼睛材質，綁在 head 骨頭。"""
    me = eyes.data
    info = eye_info(eyes)
    bm = bmesh.new()
    bm.from_mesh(me)
    uvl = bm.loops.layers.uv.verify()
    for f in bm.faces:
        for lp in f.loops:
            co = lp.vert.co
            c, r = min(info, key=lambda e: (e[0] - co).length)
            lp[uvl].uv = (0.5 + (co.x - c.x) / (2 * r), 0.5 + (co.z - c.z) / (2 * r))
    bm.to_mesh(me)
    bm.free()
    me.materials.clear()
    me.materials.append(M['eye'])
    for p in me.polygons:
        p.use_smooth = True
    for g in list(eyes.vertex_groups):
        eyes.vertex_groups.remove(g)
    for m in list(eyes.modifiers):
        eyes.modifiers.remove(m)
    bind_rigid(eyes, rig, 'head')
    return info


def make_hair_cap(body, rig, info):
    """從頭皮長出平頭髮套：選出髮際線以上的頭部頂點，複製出來往外推 4 公釐（平頭的髮長）。回傳髮套物件。

    髮際線：額頭在眼睛中心上方 4.5 公分，往後腦逐漸降低（耳朵上方約與眼睛同高，後頸再低 7 公分），並避開耳朵。
    """
    bones = {b.name for b in rig.data.bones}
    dom = dominant_bone(body, bones)
    ze = (info[0][0].z + info[1][0].z) / 2
    ye = (info[0][0].y + info[1][0].y) / 2
    sel = set()
    for v in body.data.vertices:
        if dom[v.index] not in ('head', 'neck_01'):
            continue
        co = v.co
        back = (co.y - ye) * -FWD                 # 從眼睛往後腦的距離（公尺）
        zb = ze + 0.045 - 0.9 * max(0.0, back - 0.035)
        ear = abs(co.x) > 0.062 and 0.03 < back < 0.13 and co.z < ze + 0.035
        if co.z > zb and not ear:
            sel.add(v.index)
    sel = open_selection(sel, neighbors(body.data), 1)
    hair = duplicate(body, 'hair')
    keep_verts(hair, sel)
    # 髮套底下的頭皮刪掉：減面後頭皮會往外鼓、從髮套穿出來（第一版頭頂出現星形禿斑就是這個原因）
    delete_covered(body, sel, rings=1)
    return hair


def setup_hair(hair, rig, M):
    """平頭髮套：往外推的距離從髮際線 0.8 公釐漸增到 5 公釐，頭髮自然收進皮膚；
    UV 的 u 繞頭一圈、v 是離髮際線的距離（圖上距離），髮際線處透明。"""
    me = hair.data
    bm = bmesh.new()
    bm.from_mesh(me)
    bm.verts.ensure_lookup_table()
    # 從邊界頂點開始做廣度優先搜尋（BFS），每個頂點的「跳數」就是離髮際線多遠
    dist = {v.index: 0 for v in bm.verts if v.is_boundary}
    frontier = list(dist)
    while frontier:
        nxt = []
        for i in frontier:
            for e in bm.verts[i].link_edges:
                j = e.other_vert(bm.verts[i]).index
                if j not in dist:
                    dist[j] = dist[i] + 1
                    nxt.append(j)
        frontier = nxt
    mx = max(dist.values()) or 1
    bm.normal_update()
    for v in bm.verts:
        v.co += v.normal * (0.0008 + 0.0042 * min(1.0, dist.get(v.index, mx) / 3))
    bm.to_mesh(me)
    bm.free()
    me.materials.clear()
    me.materials.append(M['hair'])
    hair['auto_uv'] = True
    kit.box_uv(hair)                       # 世界座標投影（材質 uv=0.1 公尺一格），頭頂不會有極點拉扯
    for p in me.polygons:
        p.use_smooth = True
    for g in list(hair.vertex_groups):
        hair.vertex_groups.remove(g)
    for m in list(hair.modifiers):
        hair.modifiers.remove(m)
    bind_rigid(hair, rig, 'head')


def card_strip(name, pts, up, width, M, mat, body_tree):
    """沿一串點做一條帶透明度的毛髮面片（眉毛、睫毛），每個點先吸附到皮膚表面再往外浮 1 公釐。"""
    bm = bmesh.new()
    uvl = bm.loops.layers.uv.verify()
    rows = []
    for p in pts:
        loc, nrm, _i, _d = body_tree.find_nearest(p)
        base = loc + nrm * 0.001
        rows.append([bm.verts.new(base), bm.verts.new(base + up * width + nrm * 0.002)])
    faces = []
    for a, b in zip(rows, rows[1:]):
        faces.append(bm.faces.new((a[0], b[0], b[1], a[1])))
    k = len(rows) - 1
    for i, f in enumerate(faces):
        for lp, (du, dv) in zip(f.loops, ((0, 0), (1, 0), (1, 1), (0, 1))):
            lp[uvl].uv = ((i + du) / k, dv)
    return kit.mesh_obj(name, bm, M[mat], auto_uv=False)


def make_brows_lashes(body, rig, info, M):
    """眉毛（眼睛上方 2.2 公分、往外上弧）與上睫毛（上眼皮邊緣、往前上翹），都是貼著皮膚的毛髮面片。"""
    mw = body.matrix_world
    tree = BVHTree.FromPolygons([mw @ v.co for v in body.data.vertices], [tuple(p.vertices) for p in body.data.polygons])
    out = []
    fwd = Vector((0, FWD, 0))
    for (c, r), side in zip(info, ('l', 'r')):
        out_dir = 1 if c.x > 0 else -1
        brow = []
        for t in np.linspace(-0.9, 1.35, 9):
            x = c.x + out_dir * t * r * 1.15
            z = c.z + r * 1.55 + r * 0.35 * (1 - (t - 0.3) ** 2)
            brow.append(Vector((x, c.y + FWD * r * 2.0, z)))
        out.append(card_strip('brow_' + side, brow, Vector((0, 0, 1)), r * 0.42, M, 'brow', tree))
        # [舊代碼備查 2026-12-01] 上睫毛面片：吸附到皮膚後落在眼皮上方、像第二道眉毛；
        #   這個尺度看不到睫毛，直接拿掉，省得出錯
    _ = fwd
    for o in out:
        bind_rigid(o, rig, 'head')
    return out


# ───────────────────────── 皮膚烘焙 ─────────────────────────

def bake_skin(body, size=2048):
    """把 MPFB 的程式皮膚材質用 Cycles 烘焙成顏色貼圖（只烘 DIFFUSE 的 COLOR，不含光照），回傳存檔路徑。"""
    from bl_ext.blender_org.mpfb.services.materialservice import MaterialService
    body.data.materials.clear()
    mat = MaterialService.create_v2_skin_material('mpfb_skin', body)
    path = os.path.join(kit.TEX_DIR, 'human_skin.jpg')
    if os.path.exists(path) and not RETEX:
        return path
    img = bpy.data.images.new('skin_bake', size, size)
    nt = mat.node_tree
    node = nt.nodes.new('ShaderNodeTexImage')
    node.image = img
    nt.nodes.active = node                       # 烘焙會寫進「作用中」的影像節點
    sc = bpy.context.scene
    sc.render.engine = 'CYCLES'
    sc.cycles.device = 'CPU'
    sc.cycles.samples = 4
    for o in sc.objects:
        o.select_set(False)
    body.select_set(True)
    bpy.context.view_layer.objects.active = body
    t0 = time.time()
    bpy.ops.object.bake(type='DIFFUSE', pass_filter={'COLOR'}, margin=8, use_clear=True)
    print(f'[bake] skin {time.time() - t0:.1f}s')
    # MPFB 預設膚色偏白偏粉；戰後做粗活的人曬得黑，乘上暖褐色調（R 0.86、G 0.76、B 0.64）
    a = np.empty(size * size * 4, dtype=np.float32)
    img.pixels.foreach_get(a)
    a = a.reshape(-1, 4)
    a[:, :3] *= np.array([0.86, 0.76, 0.64], dtype=np.float32)
    img.pixels.foreach_set(a.ravel())
    img.filepath_raw = path
    img.file_format = 'JPEG'
    img.save()
    return path


def tex_pores(n=2048, seed=151):
    """皮膚毛孔與細紋的法線貼圖（在身體 UV 上平鋪的細小起伏）。回傳 RGBA。"""
    rng = np.random.default_rng(seed)
    h = kit._fbm(n, rng, 256, octaves=2) * 0.7 + kit._fbm(n, rng, 32, octaves=3) * 0.3
    return kit._normal_from_height(h, 1.2)


# ───────────────────────── 動作 ─────────────────────────

FWD = -1   # 人物面向（Blender 的 −Y 或 +Y），建好人體後由腳尖方向決定


def pitch(deg):
    """繞左右軸（世界 X）的旋轉。正值：往下垂的肢體末端往前擺、往前伸的腳掌腳尖往上翹。"""
    return Matrix.Rotation(math.radians(deg) * FWD, 3, 'X')


def yaw(deg):
    """繞垂直軸（世界 Z）的旋轉。"""
    return Matrix.Rotation(math.radians(deg), 3, 'Z')


def roll(deg):
    """繞前後軸（世界 Y）的旋轉。"""
    return Matrix.Rotation(math.radians(deg), 3, 'Y')


def lerp_table(tab, p):
    """分段線性內插：tab 是 [(相位, 值)]，p 在 0–1 循環。"""
    p %= 1.0
    for (a, va), (b, vb) in zip(tab, tab[1:]):
        if a <= p <= b:
            return va + (vb - va) * (p - a) / (b - a)
    return tab[-1][1]


def arm_down(rig, side):
    """把 A 字姿勢的上臂轉到自然下垂（略往外 10 度）的世界旋轉。"""
    d = (bone_tail(rig, f'upperarm_{side}') - bone_head(rig, f'upperarm_{side}')).normalized()
    sx = 1 if d.x > 0 else -1
    target = Vector((sx * 0.17, 0, -1)).normalized()
    return d.rotation_difference(target).to_matrix()


def apply_pose(rig, D, T, frame):
    """依每根骨頭的世界軸向旋轉 D（3×3）與骨盆位移 T，算出區域旋轉並在 frame 打關鍵影格。"""
    W = {}

    def world(b):
        """骨頭 b 的總世界旋轉 W = D_b @ W_父（遞迴，父骨頭先算）。"""
        if b.name in W:
            return W[b.name]
        wp = world(b.parent) if b.parent else Matrix.Identity(3)
        W[b.name] = D.get(b.name, Matrix.Identity(3)) @ wp
        return W[b.name]

    for b in rig.data.bones:
        world(b)
    for pb in rig.pose.bones:
        b = pb.bone
        rr = b.matrix_local.to_3x3()
        wp = W[b.parent.name] if b.parent else Matrix.Identity(3)
        L = rr.inverted() @ wp.inverted() @ W[b.name] @ rr
        pb.rotation_mode = 'QUATERNION'
        pb.rotation_quaternion = L.to_quaternion()
        pb.keyframe_insert('rotation_quaternion', frame=frame)
        if b.name in T:
            pb.location = rr.inverted() @ Vector(T[b.name])
            pb.keyframe_insert('location', frame=frame)


def walk_pose(rig, p, base):
    """走路循環在相位 p（0–1）的姿勢。p=0：左腳跟著地、左腳在前。"""
    c = math.cos(2 * math.pi * p)
    knee = [(0, 4), (0.1, 16), (0.25, 7), (0.42, 10), (0.5, 32), (0.62, 58), (0.76, 48), (0.9, 12), (1, 4)]
    ank = [(0, 12), (0.1, -4), (0.3, 2), (0.45, -12), (0.55, -18), (0.68, 4), (0.9, 6), (1, 12)]
    D = {
        'pelvis': yaw(4 * c) @ roll(2.5 * math.sin(2 * math.pi * p)),
        'spine_02': yaw(-6 * c) @ pitch(-2),
        'neck_01': yaw(2 * c),
        'thigh_l': pitch(22 * c - 1), 'thigh_r': pitch(-22 * c - 1),
        'calf_l': pitch(-lerp_table(knee, p)), 'calf_r': pitch(-lerp_table(knee, p + 0.5)),
        'foot_l': pitch(lerp_table(ank, p)), 'foot_r': pitch(lerp_table(ank, p + 0.5)),
        'upperarm_l': pitch(-15 * c) @ base['l'], 'upperarm_r': pitch(15 * c) @ base['r'],
        'lowerarm_l': pitch(14 + 8 * max(0, -c)), 'lowerarm_r': pitch(14 + 8 * max(0, c)),
    }
    T = {'pelvis': (0, 0, -0.012 + 0.012 * math.cos(4 * math.pi * (p - 0.3)))}
    return D, T


def run_pose(rig, p, base):
    """逃跑循環在相位 p 的姿勢：身體前傾、大步、手臂彎曲大幅擺動、頭微微回頭看。"""
    c = math.cos(2 * math.pi * p)
    knee = [(0, 22), (0.15, 38), (0.35, 14), (0.5, 55), (0.65, 105), (0.8, 85), (0.95, 30), (1, 22)]
    ank = [(0, 8), (0.15, -2), (0.35, -28), (0.5, -10), (0.7, 10), (1, 8)]
    D = {
        'pelvis': yaw(7 * c) @ pitch(-6),
        'spine_01': pitch(-8),
        'spine_02': yaw(-10 * c) @ pitch(-6),
        'neck_01': yaw(14 + 4 * c) @ pitch(4),          # 邊跑邊回頭看
        'thigh_l': pitch(42 * c + 8), 'thigh_r': pitch(-42 * c + 8),
        'calf_l': pitch(-lerp_table(knee, p)), 'calf_r': pitch(-lerp_table(knee, p + 0.5)),
        'foot_l': pitch(lerp_table(ank, p)), 'foot_r': pitch(lerp_table(ank, p + 0.5)),
        'upperarm_l': pitch(-48 * c + 5) @ roll(-8) @ base['l'], 'upperarm_r': pitch(48 * c + 5) @ roll(8) @ base['r'],
        'lowerarm_l': pitch(80 + 10 * c), 'lowerarm_r': pitch(80 - 10 * c),
    }
    T = {'pelvis': (0, 0, -0.03 + 0.035 * math.cos(4 * math.pi * (p - 0.25)))}
    return D, T


def make_action(rig, name, frames, pose_fn, step=2):
    """建一段循環動作：每 step 格打一次關鍵影格，最後一格等於第一格以便無縫循環；完成後收進 NLA 軌道。"""
    base = {'l': arm_down(rig, 'l'), 'r': arm_down(rig, 'r')}
    rig.animation_data_create()
    act = bpy.data.actions.new(name)
    rig.animation_data.action = act
    for f in list(range(0, frames, step)) + [frames]:
        D, T = pose_fn(rig, (f % frames) / frames, base)
        apply_pose(rig, D, T, f)
    tr = rig.animation_data.nla_tracks.new()
    tr.name = name
    tr.strips.new(name, 0, act)
    rig.animation_data.action = None
    return act


# ───────────────────────── 主流程 ─────────────────────────

RETEX = False


def build():
    """建出完整人物，回傳 (rig, 網格清單, 材質表)。"""
    global FWD
    kit.reset_scene()
    tex = kit.ensure_textures()
    body, rig = create_human()
    toe = bone_tail(rig, 'ball_l').y
    heel = bone_head(rig, 'foot_l').y
    FWD = -1 if toe < heel else 1
    print(f'[human] 面向 {"−Y" if FWD < 0 else "+Y"}，身高 {max((body.matrix_world @ v.co).z for v in body.data.vertices):.3f} m')

    M = {
        'cotton': principled('cotton', save_tex('cotton', lambda: tex_cotton()[0]),
                             save_tex('cotton_n', lambda: tex_cotton()[1]), rough=0.85, uv=(0.3, 0.3), double=True),
        'twill': principled('twill', save_tex('twill', lambda: tex_twill()[0]),
                            save_tex('twill_n', lambda: tex_twill()[1]), rough=0.8, uv=(0.3, 0.3), double=True),
        'wood': principled('wood', tex['wood_raw'][0], tex['wood_raw'][1], rough=0.7, uv=(0.5, 0.5)),
        'strap': principled('strap', rgb=(0.32, 0.08, 0.06), rough=0.5, double=True),
        'hair': principled('hair', save_tex('hair', lambda: tex_hair()[0]), save_tex('hair_n', lambda: tex_hair()[1]),
                           rough=0.65, uv=(0.1, 0.1)),
        'brow': principled('brow_hair', save_tex('brow', tex_brow, 'PNG'), rough=0.6, alpha=True, double=True),
        'eye': principled('eye', save_tex('eye', tex_eye), rough=0.08),
    }
    eyes = split_helpers(body)
    shirt, pants = make_clothes(body, rig, M)
    info = setup_eyes(eyes, rig, M)
    hair = make_hair_cap(body, rig, info)
    setup_hair(hair, rig, M)
    extras = make_clogs(body, rig, M) + make_brows_lashes(body, rig, info, M)
    for o in (shirt, pants):
        kit.box_uv(o)

    skin = bake_skin(body)
    pores = save_tex('human_pores', tex_pores)
    body.data.materials.clear()
    M['skin'] = principled('skin', skin, pores, rough=0.55)
    body.data.materials.append(M['skin'])

    meshes = [body, shirt, pants, eyes, hair] + extras
    counts = {o.name: kit.tri_count(o) for o in meshes}
    print('[tris before]', counts, 'total', sum(counts.values()))
    # 減面：只減身體與衣服（眼睛、毛髮面片、木屐本來就很少）
    fixed = sum(v for k, v in counts.items() if k not in ('Human', body.name, 'shirt', 'pants'))
    heavy = counts[body.name] + counts['shirt'] + counts['pants']
    target = BUDGET * 0.95 - fixed
    ratio = min(1.0, target / heavy)
    for o in (shirt, pants):
        decimate(o, ratio)
    # 身體保護頭部：先照比例減，再看實際面數補減，直到總數落在預算內（最多 4 輪）
    for _ in range(4):
        left = target - kit.tri_count(shirt) - kit.tri_count(pants)
        cur = kit.tri_count(body)
        if cur <= left:
            break
        decimate(body, left / cur, protect='head')
    total = sum(kit.tri_count(o) for o in meshes)
    print(f'[tris after] 衣服減面比例 {ratio:.2f}，身體 {kit.tri_count(body)}，合計 {total}')

    rig.location.z += CLOG                         # 穿上木屐，整個人抬高鞋底厚度
    make_action(rig, 'walk', 32, walk_pose)
    make_action(rig, 'run', 20, run_pose)
    return rig, meshes, M


def export(rig, meshes, path):
    """匯出骨架、所有網格與 NLA 裡的動作成 .glb。"""
    os.makedirs(os.path.dirname(path), exist_ok=True)
    for o in bpy.context.scene.objects:
        o.select_set(False)
    rig.select_set(True)
    for o in meshes:
        o.select_set(True)
    bpy.context.view_layer.objects.active = rig
    bpy.ops.export_scene.gltf(filepath=path, export_format='GLB', use_selection=True, export_yup=True,
                              export_image_format='AUTO', export_skins=True, export_animations=True,
                              export_animation_mode='NLA_TRACKS', export_morph=False)


def set_action(rig, name, frame):
    """預覽用：讓骨架播放某段動作的某一格。"""
    for tr in rig.animation_data.nla_tracks:
        tr.mute = tr.name != name
    bpy.context.scene.frame_set(frame)


def shoot(cam_loc, target, lens, res, path):
    """用指定相機位置、焦距、解析度渲染一張圖，回傳秒數。"""
    sc = bpy.context.scene
    cam = sc.camera
    cam.location = cam_loc
    kit.look_at(cam, target)
    cam.data.lens = lens
    sc.render.resolution_x, sc.render.resolution_y = res
    return kit.render(path)


def grid_sheet(paths, cols, out):
    """把同尺寸的多張圖拼成 cols 欄的總表（由左而右、由上而下），中間留白線。"""
    imgs = [bpy.data.images.load(p) for p in paths]
    w, h = imgs[0].size
    rows = (len(imgs) + cols - 1) // cols
    sheet = np.ones((rows * h, cols * w, 4), dtype=np.float32)
    for k, im in enumerate(imgs):
        a = np.empty(w * h * 4, dtype=np.float32)
        im.pixels.foreach_get(a)
        r, c = k // cols, k % cols
        y0 = (rows - 1 - r) * h                 # Blender 影像第 0 列在最下面
        sheet[y0:y0 + h, c * w:(c + 1) * w] = a.reshape(h, w, 4)
        sheet[y0:y0 + h, c * w:c * w + 2, :3] = 1
        sheet[y0:y0 + 2, c * w:(c + 1) * w, :3] = 1
    img = bpy.data.images.new('grid', cols * w, rows * h, alpha=True)
    img.pixels.foreach_set(sheet.ravel())
    img.filepath_raw = out
    img.file_format = 'PNG'
    img.save()


def main():
    """建模、匯出、渲染預覽圖（主圖、臉部特寫、走路與逃跑各 4 格分解）。"""
    global RETEX
    argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
    RETEX = '--retex' in argv
    samples = int(argv[argv.index('--samples') + 1]) if '--samples' in argv else 48
    t0 = time.time()
    rig, meshes, M = build()
    glb = os.path.join(kit.ROOT, 'art', 'samples', KEY + '.glb')
    set_action(rig, 'walk', 0)
    export(rig, meshes, glb)
    print(f'[export] {os.path.getsize(glb) / 1e6:.2f} MB，總計 {time.time() - t0:.1f}s')
    if '--no-render' in argv:
        return
    prev = os.path.join(kit.ROOT, 'art', 'previews')
    tmp = os.path.join(prev, '_frames')
    kit.preview_stage(kit.build_materials(kit.ensure_textures()), samples=samples)   # 攝影棚要用 kit 的柏油材質
    s = FWD                                       # 相機放在人物前方
    set_action(rig, 'walk', 8)
    print('[render] main', shoot((-1.6, 3.4 * s, 1.25), (0, 0, 0.95), 50, (800, 1000), os.path.join(prev, KEY + '.png')))
    print('[render] face', shoot((-0.25, 0.75 * s, 1.62), (0, 0, 1.55), 85, (800, 1000), os.path.join(prev, KEY + '.face.png')))
    shots = []
    for name, frames in (('walk', 32), ('run', 20)):
        for k in range(4):
            set_action(rig, name, round(frames * k / 4))
            p = os.path.join(tmp, f'{name}{k}.png')
            shoot((-4.2, 0.3 * s, 1.0), (0, 0, 0.9), 50, (480, 640), p)
            shots.append(p)
    grid_sheet(shots, 4, os.path.join(prev, KEY + '.motion.png'))
    print('[render] motion sheet done')


if __name__ == '__main__':
    main()
