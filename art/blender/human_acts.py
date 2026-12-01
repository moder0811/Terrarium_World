# -*- coding: utf-8 -*-
"""人物補動作（T1.7）：在近景人物樣品上加 idle（站著）、talk（說話比手勢）、hoe（彎腰揮鋤）、sit（坐著）四段關鍵影格。

做法：匯入現有的 lod0（已有 walk、run），沿用 human_sample.py 的 apply_pose／make_action
（用「世界軸向的旋轉量」描述姿勢，自動換算成每根骨頭的區域旋轉），新動作收進 NLA 軌道後整檔重新匯出。
不重跑 MPFB 建人，幾十秒就完成。

執行（在 repo 根目錄）：
  blender -b --factory-startup --python art/blender/human_acts.py -- [--no-render]
輸出：覆寫 art/samples/human.man_mid.postwar1.lod0.glb；預覽 art/previews/human.man_mid.postwar1.acts.png（四格總表）
"""
import math
import os
import sys

import bpy

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import human_sample as hs  # noqa: E402
import kit  # noqa: E402
from human_sample import pitch, roll, yaw  # noqa: E402

KEY = 'human.man_mid.postwar1.lod0'


def idle_pose(rig, p, base):
    """站著：呼吸起伏、重心左右微移、頭偶爾轉一下。"""
    s, s2 = math.sin(2 * math.pi * p), math.sin(4 * math.pi * p)
    D = {
        'pelvis': roll(1.5 * s),
        'spine_02': pitch(-1.5 + 1.0 * s2),
        'neck_01': yaw(6 * math.sin(2 * math.pi * p + 1)),
        'thigh_l': pitch(2), 'thigh_r': pitch(-2),
        'upperarm_l': pitch(4) @ base['l'], 'upperarm_r': pitch(4) @ base['r'],
        'lowerarm_l': pitch(12), 'lowerarm_r': pitch(12),
    }
    return D, {'pelvis': (0, 0, -0.005 + 0.004 * s2)}


def talk_pose(rig, p, base):
    """說話比手勢：右手抬到胸前畫圈、左手微抬、頭跟著點、身體微微前傾。"""
    s, c, s2 = math.sin(2 * math.pi * p), math.cos(2 * math.pi * p), math.sin(4 * math.pi * p)
    D = {
        'pelvis': roll(1.2 * s),
        'spine_02': pitch(-4) @ yaw(5 * s),
        'neck_01': pitch(5 * s2) @ yaw(-6 * s),
        'upperarm_r': pitch(38 + 12 * s) @ roll(10 * c) @ base['r'],
        'lowerarm_r': pitch(70 + 20 * s2),
        'upperarm_l': pitch(14 + 6 * c) @ base['l'],
        'lowerarm_l': pitch(35 + 10 * s),
    }
    return D, {}


def hoe_pose(rig, p, base):
    """彎腰揮鋤：0–0.45 雙手舉高、0.45–0.6 往下砸、之後收回；膝蓋微彎、上身前傾。"""
    lift = hs.lerp_table([(0, 30), (0.45, 95), (0.6, 15), (1, 30)], p)        # 手臂往前上舉的角度
    bend = hs.lerp_table([(0, 32), (0.45, 18), (0.6, 45), (1, 32)], p)        # 上身前傾
    # 雙手要併在身體正前方握住鋤柄：左臂往右、右臂往左收（roll 的正負和跑步時往外擺相反）。
    # [舊代碼備查 2026-12-01] 原本 roll(−12)／roll(12) 加上舉到 120 度，雙手往外張開，預覽看起來像在歡呼。
    D = {
        'pelvis': pitch(-bend * 0.3),
        'spine_01': pitch(-bend * 0.4), 'spine_02': pitch(-bend * 0.4),
        'neck_01': pitch(bend * 0.5),                                          # 頭抬回來看地面
        'thigh_l': pitch(18), 'thigh_r': pitch(4),
        'calf_l': pitch(-22), 'calf_r': pitch(-12),
        'upperarm_l': pitch(lift) @ roll(22) @ base['l'], 'upperarm_r': pitch(lift) @ roll(-22) @ base['r'],
        'lowerarm_l': pitch(35), 'lowerarm_r': pitch(35),
    }
    return D, {'pelvis': (0, 0, -0.06)}


def sit_pose(rig, p, base):
    """坐在矮凳上（約 45 公分高）：大腿往前平、小腿垂直、手肘靠在膝上，呼吸起伏。"""
    s = math.sin(2 * math.pi * p)
    D = {
        'spine_02': pitch(-8 + 1.5 * s),
        'neck_01': pitch(6) @ yaw(8 * math.sin(2 * math.pi * p + 2)),
        'thigh_l': pitch(85) @ roll(-6), 'thigh_r': pitch(85) @ roll(6),
        'calf_l': pitch(-88), 'calf_r': pitch(-88),
        'foot_l': pitch(4), 'foot_r': pitch(4),
        'upperarm_l': pitch(32) @ base['l'], 'upperarm_r': pitch(32) @ base['r'],
        'lowerarm_l': pitch(55), 'lowerarm_r': pitch(55),
    }
    return D, {'pelvis': (0, 0, -0.43)}


ACTS = [('idle', 60, idle_pose), ('talk', 48, talk_pose), ('hoe', 40, hoe_pose), ('sit', 60, sit_pose)]


def main():
    """匯入 → 整理既有動作成 NLA 軌道 → 加四段新動作 → 匯出 → 渲染四格預覽。"""
    argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.context.scene.render.fps = hs.FPS
    path = os.path.join(kit.ROOT, 'art', 'samples', KEY + '.glb')
    bpy.ops.import_scene.gltf(filepath=path)
    rig = next(o for o in bpy.context.scene.objects if o.type == 'ARMATURE')
    meshes = [o for o in bpy.context.scene.objects if o.type == 'MESH' and not o.name.startswith('Icosphere')]
    for o in [o for o in bpy.context.scene.objects if o.name.startswith('Icosphere')]:
        bpy.data.objects.remove(o, do_unlink=True)

    # 既有動作：匯入器會把它們放進動作庫，這裡重新整理成「一段動作一條 NLA 軌道」（匯出時每條軌道變成一段 glTF 動畫）
    rig.animation_data_create()
    for tr in list(rig.animation_data.nla_tracks):
        rig.animation_data.nla_tracks.remove(tr)
    rig.animation_data.action = None
    for name in ('walk', 'run'):
        act = next(a for a in bpy.data.actions if a.name.split('|')[-1].startswith(name))
        act.name = name
        tr = rig.animation_data.nla_tracks.new()
        tr.name = name
        tr.strips.new(name, 0, act)
    # 先把骨架回到靜止姿勢，新動作才從同一個基準算
    for pb in rig.pose.bones:
        pb.rotation_mode = 'QUATERNION'
        pb.rotation_quaternion = (1, 0, 0, 0)
        pb.location = (0, 0, 0)
    for name, frames, fn in ACTS:
        hs.make_action(rig, name, frames, fn)
        print(f'[acts] {name} {frames} 格')

    hs.export(rig, meshes, path)
    print(f'[acts] 匯出 {path}（{os.path.getsize(path) / 1e6:.2f} MB）')
    if '--no-render' in argv:
        sys.stdout.flush(); os._exit(0)

    # 四格預覽：每段動作取中間一格
    kit.preview_stage(kit.build_materials(kit.ensure_textures()), samples=16)
    prev = os.path.join(kit.ROOT, 'art', 'previews')
    tmp = os.path.join(prev, '_frames')
    paths = []
    for name, frames, _ in ACTS:
        hs.set_action(rig, name, frames // 3)
        p = os.path.join(tmp, f'acts_{name}.png')
        hs.shoot((-1.8, -3.6, 1.2), (0, 0, 0.8), 45, (480, 640), p)
        paths.append(p)
    kit.contact_sheet(paths, os.path.join(prev, 'human.man_mid.postwar1.acts.png'))
    print('[acts] 預覽完成')
    sys.stdout.flush()
    os._exit(0)


if __name__ == '__main__':
    main()
