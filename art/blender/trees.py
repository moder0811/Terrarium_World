# -*- coding: utf-8 -*-
"""模型鐵道風樹木（SPEC V2.3 第 12.4 節）：相思樹、榕樹、竹叢、樟樹，各做近景 lod0 與遠景 lod1。

比喻：模型師做樹，是把鐵絲擰成樹幹，再黏上一團團染色海綿（植絨）。這裡照同一個做法：
樹幹用錐台，樹冠用幾團「表面隨機凹凸的球」，每團顏色深淺不同，配上微距的淺景深最有微縮感。
顏色寫在頂點上（color attribute），材質用 Color Attribute 節點讀它，匯出 glTF 時才會帶出 COLOR_0。

執行（在 repo 根目錄）：
  blender -b --factory-startup --python art/blender/trees.py -- [--no-render]
輸出：art/samples/plant.<樹種>.default.lod0.glb / lod1.glb、art/previews/plant.<樹種>.default.lod0.png
"""
import math
import os
import sys

import bmesh
import bpy
import numpy as np
from mathutils import Vector

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import kit  # noqa: E402

RNG = np.random.default_rng(20261201)


def vc_material():
    """讀頂點色的材質（粗糙、不反光，像植絨）。"""
    m = bpy.data.materials.get('plant_vc')
    if m:
        return m
    m = bpy.data.materials.new('plant_vc')
    m.use_nodes = True
    nt = m.node_tree
    bsdf = next(n for n in nt.nodes if n.type == 'BSDF_PRINCIPLED')
    ca = nt.nodes.new('ShaderNodeVertexColor')
    ca.layer_name = 'Col'
    nt.links.new(ca.outputs['Color'], bsdf.inputs['Base Color'])
    bsdf.inputs['Roughness'].default_value = 0.95
    return m


class Builder:
    """累積樹幹與樹冠的網格（bmesh），每個零件帶自己的頂點色。"""

    def __init__(self):
        self.bm = bmesh.new()
        self.col = self.bm.loops.layers.color.new('Col')

    def _paint(self, faces, rgb):
        for f in faces:
            for lp in f.loops:
                lp[self.col] = (*rgb, 1.0)

    def trunk(self, a, b, r0, r1, rgb, seg=6):
        """錐台樹幹：從點 a 到點 b，底半徑 r0、頂半徑 r1。"""
        a, b = Vector(a), Vector(b)
        d = (b - a)
        res = bmesh.ops.create_cone(self.bm, cap_ends=False, segments=seg, radius1=r0, radius2=r1, depth=d.length)
        verts = res['verts']
        rot = Vector((0, 0, 1)).rotation_difference(d.normalized()).to_matrix().to_4x4()
        bmesh.ops.transform(self.bm, matrix=rot, verts=verts)
        bmesh.ops.translate(self.bm, vec=(a + b) / 2, verts=verts)
        self._paint({f for v in verts for f in v.link_faces}, rgb)

    def clump(self, c, r, rgb, squash=0.8, sub=2, rough=0.22):
        """一團植絨海綿：細分的球，每個頂點沿法線隨機推拉（rough 是凹凸幅度占半徑的比例），底部壓扁一點。"""
        res = bmesh.ops.create_icosphere(self.bm, subdivisions=sub, radius=r)
        verts = res['verts']
        for v in verts:
            n = v.co.normalized()
            v.co = n * r * (1 + rough * (RNG.random() * 2 - 1))
            v.co.z *= squash
        bmesh.ops.translate(self.bm, vec=Vector(c), verts=verts)
        shade = 0.82 + 0.3 * RNG.random()               # 每團深淺不同
        self._paint({f for v in verts for f in v.link_faces}, tuple(min(1, x * shade) for x in rgb))

    def to_object(self, name):
        me = bpy.data.meshes.new(name)
        self.bm.to_mesh(me)
        self.bm.free()
        # 只留我們上色的 'Col'：Blender 會另外附一組全白的預設顏色，匯出時它變成 COLOR_0，
        # three.js 只讀 COLOR_0，樹就整棵變白（2026-12-01 第一次匯出就踩到）
        for attr in [c for c in me.color_attributes if c.name != 'Col']:
            me.color_attributes.remove(attr)
        me.color_attributes.active_color = me.color_attributes['Col']
        me.color_attributes.render_color_index = me.color_attributes.active_color_index
        me.materials.append(vc_material())
        for p in me.polygons:
            p.use_smooth = False                         # 平面著色：凹凸的小面更像海綿
        ob = bpy.data.objects.new(name, me)
        bpy.context.scene.collection.objects.link(ob)
        return ob


BARK = (0.27, 0.2, 0.15)


def acacia(lod):
    """相思樹：細樹幹分 3 叉，樹冠是 6 團扁平不規則的團塊，高約 8 公尺。"""
    g, b = (0.24, 0.33, 0.14), Builder()
    b.trunk((0, 0, 0), (0, 0, 3.2), 0.18, 0.12, BARK)
    if lod == 0:
        tips = [(1.6, 0.4, 5.6), (-1.3, 1.0, 5.9), (0.2, -1.5, 6.2)]
        for t in tips:
            b.trunk((0, 0, 3.0), t, 0.1, 0.05, BARK, seg=5)
        for k in range(6):
            a = k / 6 * math.tau + RNG.random()
            b.clump((math.cos(a) * 1.8, math.sin(a) * 1.8, 6.2 + RNG.random() * 1.2), 1.5 + RNG.random() * 0.6, g, squash=0.55)
        b.clump((0, 0, 7.2), 1.8, g, squash=0.55)
    else:
        b.clump((0, 0, 6.4), 3.0, g, squash=0.5, sub=1, rough=0.1)
    return b


def banyan(lod):
    """榕樹：粗矮樹幹、寬大圓冠（9 團）、從枝下垂的氣根，高約 9 公尺、寬約 12 公尺。"""
    g, b = (0.16, 0.27, 0.11), Builder()
    b.trunk((0, 0, 0), (0, 0, 3.6), 0.75, 0.5, BARK, seg=8 if lod == 0 else 5)
    if lod == 0:
        for k in range(10):                               # 氣根
            a = k / 10 * math.tau
            r = 2.2 + RNG.random() * 2.5
            b.trunk((math.cos(a) * r, math.sin(a) * r, 0), (math.cos(a) * r, math.sin(a) * r, 4.8), 0.04, 0.03, (0.33, 0.27, 0.2), seg=4)
        for k in range(8):
            a = k / 8 * math.tau
            b.clump((math.cos(a) * 3.6, math.sin(a) * 3.6, 5.6 + RNG.random()), 2.4 + RNG.random() * 0.5, g, squash=0.7)
        b.clump((0, 0, 7.2), 3.2, g, squash=0.7)
    else:
        b.clump((0, 0, 6.2), 5.6, g, squash=0.55, sub=1, rough=0.1)
    return b


def bamboo(lod):
    """竹叢：14 根細長竹竿從同一處往外微散，頂端一串串細長葉團，高約 10 公尺。"""
    stem, leaf, b = (0.55, 0.6, 0.28), (0.36, 0.48, 0.16), Builder()
    n = 14 if lod == 0 else 5
    for k in range(n):
        a = k / n * math.tau + RNG.random() * 0.4
        r0, lean = 0.15 + RNG.random() * 0.45, 1.2 + RNG.random() * 1.6
        top = (math.cos(a) * (r0 + lean), math.sin(a) * (r0 + lean), 8.5 + RNG.random() * 2)
        b.trunk((math.cos(a) * r0, math.sin(a) * r0, 0), top, 0.06, 0.035, stem, seg=5 if lod == 0 else 3)
        if lod == 0:
            for j in range(3):                           # 竹梢的葉團：沿竹竿上段排 3 團細長的
                t = 0.6 + j * 0.15
                c = Vector(top) * t + Vector((math.cos(a) * r0, math.sin(a) * r0, 0)) * (1 - t)
                b.clump(c, 0.7, leaf, squash=1.6, sub=1, rough=0.3)
    if lod == 1:
        b.clump((0, 0, 7.5), 2.6, leaf, squash=1.4, sub=1, rough=0.15)
    return b


def camphor(lod):
    """樟樹：直挺的樹幹，三層由大到小的圓冠，高約 11 公尺。"""
    g, b = (0.3, 0.43, 0.17), Builder()
    b.trunk((0, 0, 0), (0, 0, 5.0), 0.32, 0.2, BARK, seg=7 if lod == 0 else 5)
    if lod == 0:
        for z, r, n in [(5.2, 3.2, 6), (7.4, 2.5, 5), (9.4, 1.6, 3)]:
            for k in range(n):
                a = k / n * math.tau + z
                b.clump((math.cos(a) * r * 0.6, math.sin(a) * r * 0.6, z), r * 0.6 + RNG.random() * 0.3, g, squash=0.75)
    else:
        b.clump((0, 0, 7.4), 3.6, g, squash=0.85, sub=1, rough=0.1)
    return b


SPECIES = [('acacia', acacia), ('banyan', banyan), ('bamboo', bamboo), ('camphor', camphor)]


def main():
    """每個樹種建兩級 LOD、匯出、渲染預覽，最後列出面數。"""
    argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
    out = os.path.join(kit.ROOT, 'art', 'samples')
    prev = os.path.join(kit.ROOT, 'art', 'previews')
    for name, fn in SPECIES:
        for lod in (0, 1):
            bpy.ops.wm.read_factory_settings(use_empty=True)
            ob = fn(lod).to_object(f'plant.{name}.default.lod{lod}')
            ob.data.calc_loop_triangles()
            key = ob.name
            path = os.path.join(out, key + '.glb')
            for o in bpy.context.scene.objects:
                o.select_set(o == ob)
            bpy.ops.export_scene.gltf(filepath=path, export_format='GLB', use_selection=True, export_yup=True,
                                      export_vertex_color='ACTIVE', export_animations=False)
            print(f'[tree] {key}：{len(ob.data.loop_triangles)} 三角面，{os.path.getsize(path) / 1e3:.0f} KB')
            if '--no-render' in argv:
                continue
            # 每個 LOD 都要有預覽圖（素材規格書第十三節第 4 項）
            kit.preview_stage(kit.build_materials(kit.ensure_textures()), samples=16)
            sc = bpy.context.scene
            sc.camera.location = (9, -17, 6.5)
            kit.look_at(sc.camera, (0, 0, 5))
            sc.camera.data.lens = 40
            sc.render.resolution_x, sc.render.resolution_y = 640, 640
            kit.render(os.path.join(prev, key + '.png'))
    sys.stdout.flush()
    os._exit(0)


if __name__ == '__main__':
    main()
