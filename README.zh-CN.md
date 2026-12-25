<p align="center">
  <img src="MCL_logo.svg" alt="MCL-Web-Client logo" width="360">
</p>

<h1 align="center">MCL-Web-Client</h1>

<p align="center">
  <strong>运行在浏览器中的脚本驱动 CAD 工作台</strong>
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-Apache%202.0-blue.svg" alt="License: Apache 2.0"></a>
</p>

<p align="center">
  <a href="README.md">English</a> · <a href="README.zh-CN.md">简体中文</a>
</p>

<p align="center">
  <img src="screenshot.png" alt="MCL-Web-Client 主工作区">
</p>

## 项目简介

**MCL-Web-Client** 是一款开源的、运行在浏览器中的 CAD 工作台。精确 B-Rep 几何、NURBS 曲面、参数化模型与约束草图统一在同一棵几何树中，无需安装桌面软件即可完成建模、编辑与导出。

## 核心特性

- **浏览器原生精确 CAD** — 精确 B-Rep 建模、布尔运算与拓扑拾取，由编译为 WebAssembly 的 OCCT 与 SMLib 内核驱动。
- **一棵几何树，多种建模来源** — 几何脚本、SMLib 曲面脚本、参数化（PM）模型、参考 CAD 文件与草图共享同一套显示、选择、撤销与导出流程。
- **参数化设计** — 模型以 JSON 特征文档描述，由 PM 服务求值；同一个页面可聚合多个 PM 服务。
- **数据交换** — 支持 STEP、BREP、IGES、STL 的导入与导出。
- **AI 助手与智能体自动化** — 内置 AI 助手，并提供 MCP 端点，供智能体驱动建模。

## 快速开始

**环境要求：** 支持 WebAssembly 的现代浏览器（Chrome / Edge 95+、Firefox 100+、Safari 16.4+），以及 conda（Miniconda 或 Anaconda）。

### 1. 构建虚拟环境并安装依赖

```shell
conda create -n mclcad
conda activate mclcad
conda install conda-forge::python=3.11
conda install conda-forge::nodejs
conda install conda-forge::pythonocc-core==7.9.3
conda install conda-forge::cadquery
pip install mclpm
pip install ifcopenshell
```

### 2. （可选）下载并部署 File Browser

仅在文件服务模式下需要。

**Windows：**

```shell
mkdir filebrowser
cd filebrowser
set VERSION=2.63.23
set FILE=windows-amd64-filebrowser.zip
curl -L -o %FILE% https://github.com/filebrowser/filebrowser/releases/download/v%VERSION%/%FILE%
tar -xf %FILE%
del %FILE%
```

**Linux：**

```shell
mkdir -p filebrowser && curl -fsSL https://github.com/filebrowser/filebrowser/releases/latest/download/linux-amd64-filebrowser.tar.gz | tar -xzf - -C filebrowser
```

### 3. 构建并运行

在项目根目录执行：

```shell
npm install

# 仅启动前端
npm run dev        # http://localhost:5173

# 文件服务模式（需先完成第 2 步）
npm run services:filebrowser
npm run services:filebrowser -- --host 0.0.0.0   # 监听所有网卡
```

### 4. （可选）配置智能助手 API Key

在 `.dsh/.credentials.yaml` 中添加：

```yaml
refs:
  DEEPSEEK_API_KEY: your_deepseek-api-key
```

或者配置其它LLM服务，修改 `.dsh/.credentials.yaml` 和 `.dsh/profiles/sdk/cordis.patch.yml` 文件. 下面以百炼平台为例:

```yaml
refs:
  BAILIAN_API_KEY: your_bailian-api-key
```
```yaml
- id: llm-pi-ai
  name: "@deepseek-ai/dsh-llm-pi-ai"
  config:
    providers:
      bailian:
        displayName: bailian
        apiKeyEnv: BAILIAN_API_KEY
        api: openai-completions
        baseURL: https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1
        models:
          - id: deepseek-v4.1-flash-1214
            name: deepseek-v4.1-flash-1214
            input:
              - text
              - image
          - id: qwen3.8-flash
            name: qwen3.8-flash
            input:
              - text
              - image
- id: agent-default-model
  name: "@deepseek-ai/dsh-agent-default-model"
  config:
    provider: bailian
    model: deepseek-v4.1-flash-1214
```

AI 助手为可选组件；请勿将密钥提交到仓库。

### 5. (可选) 配置 MCP 服务

在 `.dsh/profiles/sdk/cordis.patch.yml` 中配置 MCP 服务:

```yaml
- insert:
    - id: mcp-smlibpy
      name: '@deepseek-ai/dsh-mcp-client'
      config:
        serverName: smlibpy
        transport: stdio
        command: smlibpy-mcp
        args: []
        env:
          SMLIBPY_VIEWER: "off"
        toolCallTimeoutMs: 60000
        maxInstructionBytes: 65536
        reconnect:
          maxAttempts: 5

- insert:
    - id: mcp-mcl-cad
      name: '@deepseek-ai/dsh-mcp-client'
      config:
        serverName: MCL-CAD
        transport: streamable-http
        url: http://127.0.0.1:5173/mcp
        headers: {}
        toolCallTimeoutMs: 120000
        failOnStartupError: false
        maxInstructionBytes: 65536
        reconnect:
            enabled: true
            maxAttempts: 10
```

## 文档

- **[用户手册](manuals/README.md)** — 共 12 章，涵盖系统概览、几何树与脚本建模、参数化模型、草图设计、视图与选择、文件与数据交换、工作区与技能部署、AI 助手、智能体与 MCP、设置与常见问题、快捷键与术语。

## 主要依赖

| 工具 | 作用 |
| --- | --- |
| [OCCT](https://dev.opencascade.org/)（Open CASCADE Technology） | 精确 B-Rep 几何内核 |
| SMLib | NURBS 实体建模内核（WebAssembly） |
| [VTK](https://vtk.org/) | 科学数据可视化（WebAssembly） |
| [File Browser](https://github.com/filebrowser/filebrowser) | 可选文件服务：登录、用户目录与权限隔离 |
| [three.js](https://threejs.org/) | 3D 渲染 |
| [React](https://react.dev/) · [TypeScript](https://www.typescriptlang.org/) · [Vite](https://vite.dev/) | 界面、类型系统与构建工具 |
| planegcs | 二维几何约束求解器 |
| assistant-ui · DeepSeek SDK | AI 助手 |

## 引用

若您在工作中使用了 MCL-Web-Client，请使用 [CITATION.cff](CITATION.cff) 中的元数据引用本项目。

## 开源协议

Copyright © 2026 Li Nan。

本项目基于 [Apache License 2.0](LICENSE) 协议开源。第三方组件及其许可见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
