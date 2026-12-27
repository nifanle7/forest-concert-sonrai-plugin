#!/usr/bin/env python3
"""压缩 squirrel-singer.glb：贴图降到 2048 并转 JPEG，显著减小插件包体积。

用法（Blender 后台执行）：
  blender --background --python scripts/optimize-glb.py -- \
      --in squirrel-singer.glb --out assets/squirrel-singer.glb --max-size 2048
"""
import argparse
import os
import sys

import bpy


def parse_args():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    p = argparse.ArgumentParser()
    p.add_argument("--in", dest="src", required=True)
    p.add_argument("--out", dest="dst", required=True)
    p.add_argument("--max-size", dest="max_size", type=int, default=2048)
    p.add_argument("--jpeg-quality", dest="quality", type=int, default=88)
    return p.parse_args(argv)


def shrink_images(max_size: int, quality: int) -> None:
    """把超尺寸贴图等比缩到 max_size，并转成 JPEG 贴图（更小、兼容性更好）。"""
    bpy.context.scene.render.image_settings.quality = quality
    for img in list(bpy.data.images):
        if img.name == "Render Result" or img.size[0] == 0:
            continue
        if img.size[0] <= max_size and img.source != "FILE":
            continue
        img.reload()
        w, h = img.size
        if w <= max_size and h <= max_size:
            continue
        scale = max_size / float(max(w, h))
        nw, nh = max(1, int(w * scale)), max(1, int(h * scale))
        # 转为 JPEG 贴图：体积远小于 PNG/WebP，且 three.js 原生支持
        img.scale(nw, nh)
        img.file_format = "JPEG"
        img.quality = quality
        img.filepath_raw = "//squirrel-singer-texture"
        img.save()


def main() -> None:
    args = parse_args()
    src = os.path.abspath(args.src)
    dst = os.path.abspath(args.dst)
    os.makedirs(os.path.dirname(dst), exist_ok=True)

    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=src)
    shrink_images(args.max_size, args.quality)

    bpy.ops.export_scene.gltf(
        filepath=dst,
        export_format="GLB",
        export_apply=True,
        export_texcoords=True,
        export_normals=True,
        export_materials="EXPORT",
        export_colors=True,
        export_image_format="AUTO",
        export_keep_originals=False,
        export_cameras=False,
        export_lights=False,
        export_extras=True,
    )
    print(f"OPTIMIZED {src} -> {dst} ({os.path.getsize(dst)} bytes)")


main()
