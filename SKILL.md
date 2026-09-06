---
name: wechat-silent-signal-video
description: Create 6–12 second 3:4 WeChat Channels BGM-only news clips. Use for selected silent or 10-second signal styles. Includes a fixed-headline standard loop and split-overlay scenes with upper source visuals, a floating headline, matching lower captions, and motion. Narrated daily explainers belong to wechat-video.
---

# 微信静音信号短片

真实素材直接展示，全片只有配乐，没有旁白。用户选择无配音、全背景音乐或已对照的10秒短片时使用；一般“做视频”先选型。

## 选定模板

- standard：原有顶部标题、中央素材、固定短要点和回环。读 [format-contract.md](references/format-contract.md)。创建参数和配乐流程不变。
- split-overlay：上区素材、悬浮标题、下区逐图正文。读 [split-overlay.md](references/split-overlay.md)，通过一份 `--brief` 创建。每屏默认模糊变焦入场并持续轻推；可选现有封面，默认1秒且无下方正文。

standard用生成器的 `--help` 查看参数，创建后运行check、snapshot；要求成片时继续render，按其格式合同完成视听检查。

## split的一次交付流程

1. 从当前对话提取选题、素材、封面、文字、动画和音乐要求，逐字保留在 brief 的 userInstructions，落实到对应字段。沿用已确定的模板和资产，不再询问已经回答的问题。用户明确指定静态或统一正文时，用相应字段覆盖默认值。
2. 逐张查看来源图，为每张写对应正文和 evidence，后者只供内部核对。核实会改变结论的条件、数字和原话；缺必要来源先补齐。不要把“所有的都补上”缩成手头已有几张，再称完成。
3. 用生成器一次建立工程。封面、正文、时长和动画都从 brief 生成；不靠导出后加静态前贴片、全局替换正文或临时修HTML补要求。需调整就改 brief 后生成新目录，保留旧作品。
4. 用户只要预览时，运行check、snapshot后交付预览。要求成片时运行 `npm run render`：先查合同和画面布局，再渲染，最后检查真实成片的每屏入场、持续运动、帧时间戳、黑帧与连续配乐。失败修生成器或输入，并重跑失败检查；不降低门槛、不留给用户发现。
5. 打开每屏成片抽帧，逐项对照来源、文字、安全区和裁切；原速完整播放两遍，再连播两遍。把真实观察填入 `qa/scene-review.json`，运行 `npm run delivery`。机器通过只代表技术检查通过；未完成听审、缺图或未解决的要求不得报“可交付”。用户只要预览时止于预览；已要求成片时不等待第二次渲染确认。

## 固定约定

- 画布1080×1440、3:4、30fps、6–12秒；每张证据图入场后至少清晰展示1.5秒。素材过多就减少次要素材或按用户允许范围延时，不能挤掉阅读时间。
- 来源图大幅直接展示，不塞进装饰卡片、浏览器框或手机壳，不生成新闻证据。X卡优先紧裁 content.png 或原图。不同来源按ID、文件、像素和感知相似度去重。
- 封面复用已确认图片，不擅自加署名或标识。没有封面要求时，不自动插入新封面。
- split配乐从有出处的完整源曲原速连续截取，固定增益；不补静音、重放或变速。已有音乐直接复用。音源不足在创建前报错。准备好的AAC只封装进成片，不能再用渲染器处理后的音轨替换。
- 音乐权限、人声检查和实际听审状态如实记录。找不到音乐时才用 media-use；不因本地已有BGM要求登录其他服务。参考曲只在用户明确选择时使用，详见split合同。
- 本地生成、预览、技术检查、内容复核、上传和发布分别记录。未获明确请求，不上传或公开发布。

维护本Skill时，先把缺陷变成可失败的测试，再修脚本。用新 brief 从零生成验收；不得把手修现有成片算作模板修复。测试命令与输入格式见split合同。
