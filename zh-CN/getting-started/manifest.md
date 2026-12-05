# pack.json（清单）

> 目标API: 5 · 状态: Verified

`pack.json` 是包的 manifest — zip 根部恰好一个 JSON 对象。

```json
{
  "apiVersion": 5,
  "name": "My Pack",
  "author": "your name",
  "description": "A warm, calm look.",
  "keepCircleShadows": false
}
```

## 字段

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `apiVersion` | number | 必填 | 必须**精确等于 `5`** (严格 `===`)。字符串 `"5"` 或任何其他类型都会失败，错误消息会显示其 JSON 表示形式 |
| `name` | string | 必填 | 去除首尾空白后非空。显示在设置界面 |
| `author` | string | 可选 | 可省略；若存在则必须是字符串 |
| `description` | string | 可选 | 可省略；存在时必须是字符串，且去除首尾空白后非空 |
| `keepCircleShadows` | boolean | 可选 | 设为 `true` 时，即使包使用了阴影 API 也保留传统圆形阴影（见[阴影](../guides/shadows.md)） |

其余字段一律被加载器忽略。

## 能通过加载的最小清单

验证要求的只有 `apiVersion` 加 `name`——可选字段不仅在 schema 里可选，在实际中也是。参考包 "Ultra" 交付的清单恰好三个字段、64 字节：

```json
{ "apiVersion": 5, "name": "Ultra Preset", "author": "Bloxd" }
```

没有 `description` (设置界面只是不多显示什么)，也没有 `keepCircleShadows`——于是在会投射实体日影的游戏里，该包对 `bloxdShadow()` 的使用让引擎丢掉了玩家和生物脚下的圆形斑影，而这正是这个包想要的观感 ([阴影](../guides/shadows.md))。你省略的每一个字段，都是一项你接受了默认值的行为；最小清单是一种表态，不是偷懒。

## 版本不符时会发生什么

加载器以严格比较 `manifest.apiVersion !== 5`，**在加载瞬间即告失败**。消息逐字取自现行 i18n 字典：

- `pack.json needs "apiVersion": {{version}}.` — 键完全缺失
- `This pack is shader pack API version {{packVersion}}. Bloxd supports version {{version}}.` — 键存在但不是 5

此前保存的旧版本包不会抛异常；它们解析为 `{kind: "none", reason: "otherApiVersion"}` 并**静默失效**。着色器包设置页会解释原因：

> `This shader pack is for API version {{packVersion}}, so it won't run. Load a version {{version}} pack to replace it.`

从 v1–v4 迁移请见[版本历史](../history/)。
