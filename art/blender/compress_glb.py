# -*- coding: utf-8 -*-
"""把現有的 .glb 壓小（S8，SPEC V2.4 第 12.3.1 節：每棟建築精模 300 KB 以內）。

做法：
  1. 匯入 .glb；所有貼圖縮到最長邊 MAX_TEX 像素以內（顏色貼圖與法線貼圖都縮，近景看不太出差別）。
  2. 用 Draco 壓縮網格（Google 的網格壓縮格式：把頂點座標量化成整數再做預測編碼，通常小到原本的十分之一左右）。
     three.js 用 DRACOLoader 解壓（解碼器在 node_modules/three/examples/jsm/libs/draco/gltf/，遊戲從 public/draco/ 載入）。
  3. 匯出到指定路徑。

執行（在 repo 根目錄）：
  blender -b --factory-startup --python art/blender/compress_glb.py -- 輸入.glb 輸出.glb [--tex 512]
自學關鍵字：Draco mesh compression、vertex quantization、texture downscaling、KHR_draco_mesh_compression。
"""
import os
import sys

import bpy


def main():
    """匯入 → 縮貼圖 → Draco 匯出，印出前後大小。"""
    argv = sys.argv[sys.argv.index('--') + 1:]
    src, dst = argv[0], argv[1]
    max_tex = int(argv[argv.index('--tex') + 1]) if '--tex' in argv else 512
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=src)
    for im in bpy.data.images:
        w, h = im.size
        if max(w, h) > max_tex:
            k = max_tex / max(w, h)
            im.scale(max(1, int(w * k)), max(1, int(h * k)))
            # 縮過的貼圖要「打包」進檔案，匯出時才會用縮過的版本，而不是磁碟上的原圖
            im.pack()
    for o in bpy.context.scene.objects:
        o.select_set(o.type == 'MESH')
    os.makedirs(os.path.dirname(os.path.abspath(dst)), exist_ok=True)
    bpy.ops.export_scene.gltf(filepath=dst, export_format='GLB', use_selection=True, export_yup=True, export_image_format='JPEG',
                              export_draco_mesh_compression_enable=True, export_draco_mesh_compression_level=6,
                              export_draco_position_quantization=14, export_draco_normal_quantization=10, export_draco_texcoord_quantization=12)
    print(f'[compress] {os.path.basename(src)}：{os.path.getsize(src) / 1e3:.0f} KB → {os.path.getsize(dst) / 1e3:.0f} KB')
    sys.stdout.flush()
    os._exit(0)


if __name__ == '__main__':
    main()
