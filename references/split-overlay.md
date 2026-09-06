# 上下分区 · 悬浮标题

1080×1440，30fps，默认10秒。上区65%展示真实素材，标题1–3行悬浮于上区底部；下区15%显示对应正文，底部20%为空。延续用户参考片的版式，使用已验收的全画面动画与逐图文字。

## 单一输入

创建前写 brief；相对素材路径以 brief 所在目录解析。userInstructions 收录本次相关原话，执行者逐项落实；它不是能自动理解自然语言的机器门禁。

```json
{
  "version": 1,
  "template": "split-overlay",
  "userInstructions": ["所有画面都有动画，下面的文字与画面对得上，封面除外"],
  "titleLines": ["本条消息的标题"],
  "duration": 10,
  "brand": "Codexx",
  "cover": {"image": "./approved-cover.png", "duration": 1},
  "sources": [
    {"image": "./source-a.png", "sourceId": "source-a", "caption": "第一张图对应的短说明", "evidence": "第一张原图或原始来源支持这句话的具体内容"},
    {"image": "./source-b.png", "sourceId": "source-b", "caption": "第二张图对应的短说明", "evidence": "第二张原图或原始来源支持这句话的具体内容"}
  ],
  "bgm": {"file": "./full-track.m4a", "title": "曲名", "source": "音乐来源地址或曲库ID", "license": "实际权限状态", "start": 0}
}
```

```bash
node <SKILL_DIR>/scripts/create-project.mjs --out <new-project-dir> --brief <brief.json>
cd <new-project-dir>
npm run render
# 检查成片抽帧并完成真实播放后，由执行者填写 qa/scene-review.json
npm run delivery
```

只支持 --brief 与 --out 搭配。新split工程不再接受旧的全局 --body 命令；已有工程保留自己的脚本。standard参数不变。

## 场景规则

- 2–5张不同来源；每张必须有独立sourceId、正文和evidence。正文最多两行、60字符；机器只查绑定和长度，事实关系、读得完与否由执行者看图和原速播放确认。
- 图片、标题、正文在同一个定时section内生成，切图和换字同帧发生。封面是独立场景，不叠加标题或下区正文。无封面要求时删掉cover字段。
- 默认每屏0.3秒模糊变焦入场，之后轻推至末帧，包括封面和首张素材；标题保持稳定，正文0.16秒轻移显现，不逐字打字。末尾留在最后一张图，不另插黑屏或强制回首图。
- 可在全片、单张来源或封面设置 `motion: "static"`，仅用于用户明确的静态要求。需要全片统一正文时显式填 `captionMode: "global"` 和body（最多110字符），同时去掉每张caption；默认是per-scene。
- 所有时长按30fps整帧计算，封面默认1秒；总时长含封面。源图每张至少1.5秒清晰展示，入场占0.3秒。不足在生成前失败。

## 配乐

仓库只分发代码、模板和曲库元数据，不附带下面提到的完整曲、参考音频或用户录屏。使用brief传入自己有权使用的本地音源；参考曲路径和preset仅在自行补齐相应本地文件后可用。

完整源曲原速连续截取 [start, start + duration]，全片固定增益，源曲不足则停止。不为播放器首尾无缝重写原曲。来源、权限、源区间、原曲与准备音轨哈希均写入manifest；最终AAC编码包必须与准备音轨相同。

用户已指定的参考曲是DNSL本人发布的《Gesaffelstein - OPR (DNSL Remix)》。完整曲位于 <SKILL_DIR>/assets/bgm/opr-dnsl-original.m4a，192.046秒；参考段起点171.55秒，若前加1秒并保留原配乐对齐则用170.55。来源 https://soundcloud.com/dnslmusic/gesaffelstein-opr-dnsl-remix ，权限 all-rights-reserved; public-use-unverified。仅明确选用时写进brief，不能默认替代其他音乐。

romanticism-reference.m4a只是8秒参考录屏音轨，不能撑满10秒作品；“Romanticism”是录屏入口标签。原参考片和曲库哈希记录保留在 assets/references/ 与 assets/bgm/catalog.json。

## 交付门禁与回归

check校验来源哈希、brief→场景→HTML一致、逐图文字、封面及清晰停留。直接篡改HTML后不能复用旧合同。render默认串联check；finalize再次校验合同，输出每屏入场、清晰、结束三帧及真实上区运动报告，运动区域不含文字。静帧、只动字幕、入场后静止都不能冒充全屏动画。

技术通过后，qa/scene-review.template.json保持待审。执行者检查真实成片帧与来源后另存qa/scene-review.json，填status=passed、reviewer、reviewedAt；逐屏填captionMatches、readable、visualMotionMatches和note。实际原速播放两遍再连播两遍后，填写playback.completed、normalSpeedPlays（至少4）和note；listening填写status=passed、continuityAndVolume=passed、voiceContent=instrumental及notes。delivery核对最终视频、配置及来源哈希、完整逐屏审阅及播放记录，旧版或缺项报告不能通过。浏览/音频受阻时报告待审，不伪造确认。

维护测试：

```bash
node --test <SKILL_DIR>/scripts/scene-contract.test.mjs <SKILL_DIR>/scripts/scene-output-qa.test.mjs <SKILL_DIR>/scripts/continuous-audio.test.mjs
SILENT_SIGNAL_BASELINE_SKILL=<pre-edit-backup> node --test <SKILL_DIR>/scripts/continuous-bgm.test.mjs
```

回归至少覆盖缺正文/来源/封面、错配、静止画面、音乐不足、未知参数、旧QA以及standard输出不变。另用新目录完整生成一次并查看实际帧，不能只测试手工修好的旧工程。
