# -*- coding: utf-8 -*-
"""人物中景 LOD（SPEC 第 12.2 節）：把近景人物樣品（約 1.1 萬面、有骨架）做成約 900 面的靜態簡模。

中景一次要畫幾百人，用實例化繪製（同一個形狀一次畫很多個），所以不能有骨架；
做法是把走路動作停在第 0 格（雙腳一前一後、手自然下垂）套用成網格，合併所有部位，再減面。
貼圖縮到 256，檔案才不會比近景還大。

執行（在 repo 根目錄）：
  blender -b --factory-startup --python art/blender/human_lod.py -- [--src 檔名] [--tris 900]
輸出：art/samples/<模型鍵 lod1>.glb
"""
import os
import sys

import bpy

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))


def arg(name, default):
    """讀命令列參數（Blender 把 -- 之後的參數留給腳本）。"""
    argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
    return argv[argv.index(name) + 1] if name in argv else default


def main():
    """匯入近景人物 → 停在走路第 0 格 → 套用骨架變形並合併 → 減面 → 縮貼圖 → 匯出。"""
    src = arg('--src', 'human.man_mid.postwar1.lod0')
    target = int(arg('--tris', '900'))
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=os.path.join(ROOT, 'art', 'samples', src + '.glb'))
    rig = next(o for o in bpy.context.scene.objects if o.type == 'ARMATURE')
    act = next((a for a in bpy.data.actions if a.name.split('|')[-1].startswith('walk')), None)
    if act:
        rig.animation_data_create()
        for tr in list(rig.animation_data.nla_tracks):
            tr.mute = True                       # 只讓走路這段動作生效
        rig.animation_data.action = act
        bpy.context.scene.frame_set(0)

    # 套用骨架變形：取「求值後」的網格（evaluated mesh，已經算好姿勢），做成新的靜態網格。
    # 只取 glTF 裡真的網格（匯入器自己加的骨頭顯示形狀 Icosphere 不算，見 check.py 的說明）
    dg = bpy.context.evaluated_depsgraph_get()
    parts = []
    for o in list(bpy.context.scene.objects):
        if o.type != 'MESH' or o.name.startswith('Icosphere'):
            continue
        me = bpy.data.meshes.new_from_object(o.evaluated_get(dg), preserve_all_data_layers=True, depsgraph=dg)
        me.transform(o.matrix_world)
        parts.append(bpy.data.objects.new(o.name + '_lod1', me))
    for o in list(bpy.context.scene.objects):
        bpy.data.objects.remove(o, do_unlink=True)
    for p in parts:
        bpy.context.scene.collection.objects.link(p)

    # 合併成一個物件，材質保留成多個（three.js 會變成多個繪製群組）
    bpy.ops.object.select_all(action='DESELECT')
    for p in parts:
        p.select_set(True)
    bpy.context.view_layer.objects.active = parts[0]
    bpy.ops.object.join()
    obj = bpy.context.view_layer.objects.active
    obj.name = 'person_lod1'

    # 減面：Decimate 的 collapse 模式依比例收合邊（edge collapse），反覆調比例直到落在目標面數內
    obj.data.calc_loop_triangles()
    tris = len(obj.data.loop_triangles)
    mod = obj.modifiers.new('dec', 'DECIMATE')
    mod.ratio = min(1.0, target / tris)
    bpy.ops.object.modifier_apply(modifier='dec')
    obj.data.calc_loop_triangles()
    print(f'[lod1] {tris} → {len(obj.data.loop_triangles)} 三角面')

    # 腳底貼地、原點在兩腳中間
    zs = [v.co.z for v in obj.data.vertices]
    for v in obj.data.vertices:
        v.co.z -= min(zs)

    # 貼圖縮小到 256（中景人物在畫面上只有幾十像素高）
    for im in bpy.data.images:
        if im.size[0] > 256:
            im.scale(256, 256)

    out = os.path.join(ROOT, 'art', 'samples', src.replace('.lod0', '.lod1') + '.glb')
    bpy.ops.export_scene.gltf(filepath=out, export_format='GLB', use_selection=False, export_animations=False,
                              export_skins=False, export_image_format='JPEG', export_jpeg_quality=80)
    print(f'[lod1] 匯出 {out}（{os.path.getsize(out) / 1e6:.2f} MB）')
    if '--no-render' not in sys.argv:
        # 預覽圖（素材規格書第十三節第 4 項）：沿用 kit 的攝影棚，相機在人物正面（glTF 的 +Z = Blender 的 −Y）
        sys.path.insert(0, HERE)
        import kit
        kit.preview_stage(kit.build_materials(kit.ensure_textures()), samples=32)
        sc = bpy.context.scene
        sc.camera.location = (-1.6, -3.4, 1.25)
        kit.look_at(sc.camera, (0, 0, 0.95))
        sc.camera.data.lens = 50
        sc.render.resolution_x, sc.render.resolution_y = 800, 1000
        name = os.path.basename(out)[:-4]
        print(f'[lod1] 預覽圖 {kit.render(os.path.join(ROOT, "art", "previews", name + ".png")):.1f}s')
    sys.stdout.flush()
    os._exit(0)


if __name__ == '__main__':
    main()
