# 10 · 智能体与 MCP

[← 上一章：AI 助手](09-AI助手.md) · [返回目录](README.md) · [下一章：设置与常见问题 →](11-设置与常见问题.md)

---

## 10.1 什么是 MCP 接口

MCP（Model Context Protocol）是一种让智能体发现和调用工具的开放协议。MCL Web CAD 在应用同源地址提供 MCP 端点，外部智能体可以通过标准 Streamable HTTP 连接它，把几何结果直接送入正在运行的 CAD 场景。

端点地址：

```text
http://<应用地址>/mcp
```

例如开发服务器：

```text
http://localhost:5173/mcp
```

![智能体 MCP 工具链](assets/diagrams/agent-mcp.svg)

*图 10-1 智能体 → MCP 服务 → 浏览器 CAD 的命令和回执链路。*

> **前置条件**
>
> CAD 页面必须已经打开并完成加载。场景修改发生在浏览器标签页中；页面关闭、仍在加载、编辑器打开或正在执行求值时，工具会返回明确错误。

![MCP 创建的节点](assets/img/manual-mcp.png)

*图 10-2 通过 MCP 工具创建的节点进入几何树，并被自动选中。*

---

## 10.2 四个工具

| 工具 | 用途 | 输入 |
| --- | --- | --- |
| `run_pm_script` | 创建 PM 节点 | `script`，可选 `highlight` |
| `load_ref_cad_file` | 创建参考模型节点 | `name`、`content` |
| `run_occt_script` | 创建精确几何脚本节点 | `name`、`script` |
| `run_smlib_script` | 创建 SMLib 脚本节点 | `name`、`script` |

所有工具成功时返回：

```json
{
  "nodeId": "node-12",
  "name": "Bracket",
  "bodyCount": 1
}
```

参考模型工具额外返回 `format`：

```json
{
  "nodeId": "node-12",
  "name": "Bracket",
  "bodyCount": 1,
  "format": "step"
}
```

创建成功后，节点会被选中，并正常进入撤销历史和活动日志。

---

## 10.3 `run_pm_script`

### 输入

| 参数 | 类型 | 说明 |
| --- | --- | --- |
| `script` | string | PM JSON 文档内容，不是文件路径 |
| `highlight` | boolean，可选 | 是否只显示新节点 |

### 两种 JSON 格式

**完整脚本**：根对象包含 `"type": "FeatureCollection"`。

**Lite 脚本**：根节点直接包含 `type`、`features`、`group`、`coordinates`、`parameters`，页面会自动转换为完整 FeatureCollection。

Lite 示例：

```json
{
  "type": "Box",
  "group": "creator",
  "features": [],
  "coordinates": [],
  "parameters": {
    "x_size": 10,
    "y_size": 20,
    "z_size": 30
  },
  "name": "Agent Box"
}
```

### highlight

- `true`：创建后只显示新节点，隐藏其它脚本节点。适合阶段性展示或最终模型隔离。
- `false`（默认）：显示新节点，其它节点的可见性保持不变。适合装配多个独立部件。

---

## 10.4 `load_ref_cad_file`

### 输入

| 参数 | 类型 | 说明 |
| --- | --- | --- |
| `name` | string | 模型名称 |
| `content` | string | CAD 文件内容，不是文件路径 |

### 支持格式

- BREP
- STEP / STP
- IGES / IGS
- STL（ASCII 或二进制）

### 内容编码

- BREP / STEP / IGES / ASCII STL：可以直接传文本。
- 二进制内容（尤其是二进制 STL）：使用标准 base64。
- 也接受 `data:...;base64,...` 形式。
- 格式会从内容自动识别。
- 名称包含 `.brep` / `.step` / `.stp` / `.iges` / `.igs` / `.stl` 时作为格式提示，并从节点名称中去掉扩展名。

示例：

```json
{
  "name": "Bracket.step",
  "content": "ISO-10303-21; ..."
}
```

文件内容会原样传到浏览器，保存为参考模型节点；不会写入服务器临时文件，也不会按路径读取。

---

## 10.5 `run_occt_script`

### 输入

| 参数 | 类型 | 说明 |
| --- | --- | --- |
| `name` | string | 几何树节点名称 |
| `script` | string | JavaScript 脚本原文 |

### 运行环境

脚本可以使用：

- `oc`：精确几何内核模块
- `mcl`：常用建模函数

示例：

```js
return [
  { name: 'Agent Bracket', shape: mcl.cut(mcl.box(80, 60, 12), mcl.cylinder(14, 30)) }
];
```

脚本会原样保存在节点中，之后可以在脚本编辑器里继续修改。

---

## 10.6 `run_smlib_script`

### 输入

| 参数 | 类型 | 说明 |
| --- | --- | --- |
| `name` | string | 节点名称 |
| `script` | string | SMLib JavaScript 脚本原文 |

脚本可以使用：

- `smlib`：SMLib NURBS 命名空间
- `oc`
- `mcl`

示例：

```js
return [
  { name: 'Agent Plate', shape: smlib.Box(80, 60, 10) }
];
```

SMLib 内核首次使用时按需加载；结果会转换为精确 B-Rep 后进入普通实体管线。

---

## 10.7 返回值和错误

成功：

- 节点被创建或添加。
- 节点被选中。
- 返回 `nodeId`、`name`、`bodyCount`。
- 活动日志来源为 `mcp`。

错误：

- 页面未连接 → `No CAD application tab is connected`
- 应用仍在加载 → 明确提示稍后重试
- 编辑器打开或求值中 → 明确提示应用忙碌
- JSON 非法、脚本执行失败、CAD 文件无法解码 → `isError`
- 超时或标签页断开 → `isError`

失败不会留下半个节点。

---

## 10.8 接入智能体

在支持 MCP 的智能体客户端中，把 `/mcp` 配置为 Streamable HTTP 服务。例如 DSH：

```yaml
- id: mcp-cad
  name: '@deepseek-ai/dsh-mcp-client'
  config:
    serverName: cad
    transport: streamable-http
    url: http://localhost:5173/mcp
    toolCallTimeoutMs: 60000
```

工具会以类似以下名称出现：

- `mcp__cad__run_pm_script`
- `mcp__cad__load_ref_cad_file`
- `mcp__cad__run_occt_script`
- `mcp__cad__run_smlib_script`

智能体可以先列出工具、读取参数 schema，再按需调用。

---

## 10.9 本地安全

MCP 端点：

- 只接受本机 Host 和同源 Origin。
- 没有内置身份认证。
- 不发送 CORS 头。
- 默认只应在本机开发或受控自动化环境中使用。

不要把它直接暴露到公网。若确需从其他主机名访问，需要显式配置允许的主机名，并在前面增加认证与网络隔离。

---

## 10.10 与 AI 助手的区别

| 能力 | AI 助手 | MCP 智能体 |
| --- | --- | --- |
| 交互对象 | 页面内聊天 | 外部智能体/自动化 |
| 入口 | 右侧助手标签 | `/mcp` 端点 |
| 主要输出 | 对话、文件、PM JSON | 直接创建几何节点 |
| 依赖 | 助手桥接与模型 | 浏览器页面保持打开 |
| 适用 | 人工辅助建模 | 自动化、集成、批量生成 |

两者可以同时使用：助手可以读取工作区并生成 PM JSON；MCP 智能体可以进一步把结果直接放进场景。

---

[← 上一章：AI 助手](09-AI助手.md) · [返回目录](README.md) · [下一章：设置与常见问题 →](11-设置与常见问题.md)