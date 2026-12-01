# -*- coding: utf-8 -*-
"""素材驗收（素材規格書第十三節）：逐一檢查 .glb 檔，列出 PASS / FAIL / PENDING，有 FAIL 時退出碼為 1。

執行（在 repo 根目錄）：
  blender -b --factory-startup --python art/blender/check.py -- [--dir art/samples] [--sample]

檢查項目：
  1. 面數在預算內（BUDGET 表，依模型鍵前綴比對）
  2. 貼圖尺寸是 2 的次方；且已壓縮（KTX2）
  3. 原點與比例：最低點貼地（z≈0）、原點落在模型外框的水平範圍內、尺寸合理（以公尺計）
  4. 有對應的預覽圖 art/previews/<模型鍵>.png
  5. 模型鍵登記在 public/models/manifest.json
另外檢查單檔大小上限 15 MB（素材規格書第十二節）。

PENDING 代表「目前流程還做不到、已知待辦」，不算通過也不算失敗，會在報告裡列出原因。
--sample 表示這批是品質樣品：不登記 manifest（第 5 項記為 PENDING 並說明理由）。
"""
import json
import os
import struct
import sys

import bpy

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))

# 面數預算（三角面）。前綴越長越優先。
# 暫定：素材規格書第六節沒有寫街屋整棟的預算，先以 20,000 當上限，量產前要寫回規格書。
BUDGET = {
    'house.': 20000,
    'human.': 12000,          # 素材規格書第三節 6：近景 LOD0 約 12,000 三角面
    'landmark.tower101.': 150000,
    'vehicle.': 20000,
    'prop.': 3000,
    'plant.': 3000,           # 2026-12-01 新增：樹木（SPEC V2.3 模型鐵道風樹木），原本表上沒有這一類，驗收一律判 FAIL
}
MAX_BYTES = 15 * 1024 * 1024


def glb_json(path):
    """讀出 .glb 檔的 JSON 區塊（glTF 的描述資料），不經過 Blender，直接照二進位格式解析。

    GLB 格式：12 位元組標頭（magic、版本、總長度），接著第一個 chunk 一定是 JSON：4 位元組長度 + 4 位元組型別 + 內容。
    """
    with open(path, 'rb') as f:
        magic, _ver, _len = struct.unpack('<4sII', f.read(12))
        if magic != b'glTF':
            raise ValueError('不是 GLB 檔')
        clen, ctype = struct.unpack('<I4s', f.read(8))
        return json.loads(f.read(clen).decode('utf-8'))


def budget_for(key):
    """依模型鍵找面數預算；找不到回傳 None。"""
    best = None
    for pre, b in BUDGET.items():
        if key.startswith(pre) and (best is None or len(pre) > len(best[0])):
            best = (pre, b)
    return best[1] if best else None


def check_one(path, sample, manifest):
    """檢查單一 .glb，回傳 [(項目, 狀態, 說明)]。"""
    key = os.path.basename(path)[:-4]
    res = []
    size = os.path.getsize(path)
    res.append(('檔案大小', 'PASS' if size <= MAX_BYTES else 'FAIL', f'{size / 1e6:.2f} MB（上限 15 MB）'))

    js = glb_json(path)
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=path)
    # 只算 glTF 檔裡真的有的網格節點：匯入有骨架的檔案時，Blender 匯入器會自己多建一顆 Icosphere 當骨頭顯示形狀，
    # 它不在檔案裡，卻會讓外框變成半徑 1 公尺（2026-12-01 人物樣品第一次驗收就被它誤判）
    mesh_nodes = {n.get('name') for n in js.get('nodes', []) if 'mesh' in n}
    meshes = [o for o in bpy.context.scene.objects if o.type == 'MESH' and o.name in mesh_nodes]
    tris = 0
    for o in meshes:
        o.data.calc_loop_triangles()
        tris += len(o.data.loop_triangles)
    b = budget_for(key)
    if b is None:
        res.append(('1 面數', 'FAIL', f'{tris} 三角面；模型鍵前綴沒有對應預算'))
    else:
        res.append(('1 面數', 'PASS' if tris <= b else 'FAIL', f'{tris} / {b} 三角面'))

    imgs = [im for im in bpy.data.images if im.size[0] > 0]
    bad = [f'{im.name} {im.size[0]}×{im.size[1]}' for im in imgs
           if any(s & (s - 1) for s in im.size)]                   # s & (s−1) == 0 ⇔ s 是 2 的次方
    res.append(('2a 貼圖尺寸', 'PASS' if not bad else 'FAIL',
                f'{len(imgs)} 張都是 2 的次方' if not bad else '不是 2 的次方：' + '、'.join(bad)))
    compressed = 'KHR_texture_basisu' in js.get('extensionsUsed', [])
    mimes = sorted({im.get('mimeType', '?') for im in js.get('images', [])})
    res.append(('2b 貼圖壓縮', 'PASS' if compressed else 'PENDING',
                'KTX2' if compressed else f'目前是 {"、".join(mimes)}；KTX2 需要 gltf-transform（尚未安裝）'))

    xs, ys, zs = [], [], []
    for o in meshes:
        for v in o.data.vertices:
            w = o.matrix_world @ v.co
            xs.append(w.x); ys.append(w.y); zs.append(w.z)
    zmin, zmax = min(zs), max(zs)
    w, d = max(xs) - min(xs), max(ys) - min(ys)
    origin_in = min(xs) <= 0 <= max(xs) and min(ys) <= 0 <= max(ys)
    sane = 0.1 < zmax - zmin < 600 and 0.1 < max(w, d) < 600
    ok3 = abs(zmin) < 0.03 and origin_in and sane
    res.append(('3 原點與比例', 'PASS' if ok3 else 'FAIL',
                f'最低點 z={zmin:.3f}、原點在外框內={origin_in}、寬 {w:.2f} 深 {d:.2f} 高 {zmax - zmin:.2f} 公尺'))

    # [舊代碼備查 2026-12-02] 原本條件是 key.startswith('human.')，所有人物檔都要有骨架與動作；
    # 但素材規格書第三節 6 的中景、遠景（lod1、lod2）是實例化繪製的靜態簡模，本來就沒有骨架，
    # 所以只檢查近景 lod0（使用者 2026-12-02 同意放寬）。
    if key.startswith('human.') and key.endswith('.lod0'):
        # 人物近景另外檢查：有骨架蒙皮、有 walk 與 run 兩段動作（素材規格書第三節 5）
        anims = sorted(a.get('name', '?') for a in js.get('animations', []))
        skins = len(js.get('skins', []))
        need = {'walk', 'run'}
        ok6 = skins > 0 and need <= set(anims)
        res.append(('6 骨架與動作', 'PASS' if ok6 else 'FAIL', f'蒙皮 {skins} 組；動作 {"、".join(anims) or "無"}'))

    prev = os.path.join(ROOT, 'art', 'previews', key + '.png')
    res.append(('4 預覽圖', 'PASS' if os.path.exists(prev) else 'FAIL', os.path.relpath(prev, ROOT)))

    if key in manifest:
        res.append(('5 manifest', 'PASS', '已登記'))
    elif sample:
        res.append(('5 manifest', 'PENDING', '品質樣品不登記：V1 的載入器只認 V1 模型鍵，登記了也不會用；等 T1 的 V2 載入器'))
    else:
        res.append(('5 manifest', 'FAIL', '沒有登記在 public/models/manifest.json'))
    return key, res


def main():
    """解析參數、逐檔檢查、印出報告，有 FAIL 時以退出碼 1 結束。"""
    argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
    d = 'art/samples'
    if '--dir' in argv:
        d = argv[argv.index('--dir') + 1]
    sample = '--sample' in argv
    d = os.path.join(ROOT, d)
    try:
        with open(os.path.join(ROOT, 'public', 'models', 'manifest.json'), encoding='utf-8') as f:
            manifest = json.load(f).get('models', {})
    except (OSError, ValueError):
        manifest = {}
    files = sorted(os.path.join(d, n) for n in os.listdir(d) if n.endswith('.glb'))
    fails = 0
    for p in files:
        key, res = check_one(p, sample, manifest)
        print(f'\n=== {key}')
        for item, st, msg in res:
            print(f'  [{st:7}] {item}：{msg}')
            fails += st == 'FAIL'
    print(f'\n[check] {len(files)} 個檔案，FAIL {fails} 項')
    sys.stdout.flush()
    os._exit(1 if fails else 0)   # Blender 的 sys.exit 在背景模式不一定反映到退出碼，直接結束行程


if __name__ == '__main__':
    main()
