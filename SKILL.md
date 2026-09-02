---
name: wechat-silent-signal-video
description: Create 6–12 second 3:4 WeChat Channels signal/news clips from 2–3 verified source images or screenshots, using fixed strong on-screen copy, instrumental BGM only, rapid source rotation, and a fade-to-loop ending. Use when the user explicitly asks for a Tibo-style, no-voice, BGM-only short; narrated daily videos and explainers belong to wechat-video.
---

# 微信静音信号短片

把一条已经核实的短消息做成极短视频号视频：强标题固定在画面上，2–3 张真实素材直接轮换，全片只有纯音乐，没有旁白。

这个形态是独立实验。除非用户明确要求“无配音 / 全背景音乐 / Tibo 那种短片”，不要用它替换仓库中 45–90 秒口播日更的视频合同。

## 开始前

必须拿到：

- 一条已经核实的核心事实，以及事实边界；
- 2–3 张不同的真实来源图、原帖紧裁图或产品截图，以及每张图可追溯且互不相同的来源 ID；
- 一段来源明确、允许使用、没有人声的纯音乐，并记录曲名、来源页或素材库 ID、许可证；
- 1–2 行标题、最多 3 条短要点，以及账号名。

真实来源素材必须大幅直接展示。禁止把素材塞进手机壳、仿浏览器框或装饰卡片；禁止生成或重画新闻证据、产品界面、原帖、评论、点赞量和播放量。不要复制参考视频里的手机状态栏、视频号按钮或互动数据。

X 素材优先使用紧裁 `content.png` 或原始媒体。每张素材至少完整停留约 1.5 秒，关键原话和数字不需要暂停即可读清。

## 制作流程

1. 阅读 [format-contract.md](references/format-contract.md)，按输入素材数量确定 6–12 秒时间线。默认 8 秒。
2. 若用户没有提供音乐，使用 `media-use` 解析一段短促、纯音乐、第一拍明确的 BGM；不得从参考视频抽取或复用版权不明的音乐。
3. 创建项目：

```bash
node <SKILL_DIR>/scripts/create-project.mjs \
  --out <project-dir> \
  --title-line "第一行标题" \
  --title-line "第二行标题" \
  --bullet "短要点一" \
  --bullet "短要点二" \
  --image <source-01.png> \
  --source-id <source-url-or-media-id-01> \
  --image <source-02.png> \
  --source-id <source-url-or-media-id-02> \
  --image <source-03.png> \
  --source-id <source-url-or-media-id-03> \
  --bgm <instrumental-bgm.mp3> \
  --bgm-title <track-title> \
  --bgm-source <license-page-or-catalog-id> \
  --bgm-license <license-name> \
  --brand <account-name> \
  --duration 8 \
  --aspect 3:4
```

项目已存在且非空时脚本必须停止，不覆盖现有作品。这个 Skill 的视频号成片固定为 `3:4`、`1080×1440`；省略 `--aspect` 时也必须默认 `3:4`。`9:16` 属于错误画布，创建和校验都必须直接失败。

4. 在项目目录运行 `npm run check` 和 `npm run snapshot`。查看开头、每次换图、淡黑段和回到首图后的抽帧；检查标题、原话、数字、安全区和直接展示比例。
5. 用 `npm run preview` 打开最终时间线，等待用户明确选择继续修改或渲染。
6. 得到明确渲染授权后运行 `npm run render`。它生成标准化音量的 `output/video.mp4`、`output/cover.png`、`qa/contact-sheet.jpg` 和 `qa/report.json`。

## 硬卡

- 6–12 秒、30fps、`3:4` 竖屏，画布固定 `1080×1440`；不接受 `9:16`。
- 音频只能是一条纯音乐 BGM；不得生成 TTS、旁白、字幕音轨或保留源视频人声。
- 标题最多两行；要点最多三条。读者必须在实际时长内读完。
- 2–3 张不同来源素材必须都在成片中出现；文件哈希、解码像素、感知相似度和来源 ID 共同去重，同图重编码或裁三次不能冒充三份来源。
- 画面以固定标题、直接素材和极短要点为主，不做复杂镜头、长转场或持续推拉。
- 末段先压暗，再回到第一张素材；封面从首个完整亮帧提取，不能用黑帧。
- 84% 等预测数字必须保留“预测 / 预警”边界，不能改写成已经发生。
- 生成、预览、渲染、视频号上传和公开发布是不同状态。除非用户另行明确要求，不上传、不公开发布。

机器检查不能证明 BGM 一定没人声，也不能代替事实核验。最终必须原速播放两遍，再连续循环两遍，确认音乐接缝、文字可读性和首尾回环。
