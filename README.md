<p align="center">
  <img src="MCL_logo.svg" alt="MCL-Web-Client logo" width="360">
</p>

<h1 align="center">MCL-Web-Client</h1>

<p align="center">
  <strong>A script-driven CAD workbench that runs in the browser</strong>
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-Apache%202.0-blue.svg" alt="License: Apache 2.0"></a>
</p>

<p align="center">
  <a href="README.md">English</a> · <a href="README.zh-CN.md">简体中文</a>
</p>

<p align="center">
  <img src="screenshot.png" alt="MCL-Web-Client main workspace">
</p>

## Overview

**MCL-Web-Client** is an open-source CAD workbench that runs in the browser. Precise B-Rep geometry, NURBS surface modeling, parametric models and constraint-based sketching are unified in a single geometry tree, so parts can be modeled, edited and exported without installing desktop software.

## Highlights

- **Browser-native precise CAD** — exact B-Rep modeling, Boolean operations and topology picking, powered by OCCT and SMLib kernels compiled to WebAssembly.
- **One geometry tree, many modeling sources** — geometry scripts, SMLib surface scripts, parametric (PM) models, reference CAD files and sketches share the same display, selection, undo and export pipeline.
- **Parametric design** — models are defined as JSON feature documents and evaluated by PM services; multiple services can be aggregated in one page.
- **Data exchange** — import and export STEP, BREP, IGES and STL.
- **AI assistant and agent automation** — an integrated AI assistant plus a built-in MCP endpoint for agent-driven modeling.

## Quick Start

**Requirements:** a modern browser with WebAssembly support (Chrome / Edge 95+, Firefox 100+, Safari 16.4+), and conda (Miniconda or Anaconda) for the Python environment.

### 1. Create the Python environment

```shell
conda create -n mclcad
conda activate mclcad
conda install python=3.11
conda install conda-forge::nodejs
conda install conda-forge::pythonocc-core==7.9
conda install conda-forge::cadquery
pip install mclpm
pip install ifcopenshell
```

### 2. (Optional) Deploy File Browser

Required only for the file-service mode.

**Windows:**

```shell
mkdir filebrowser
cd filebrowser
set VERSION=2.63.23
set FILE=windows-amd64-filebrowser.zip
curl -L -o %FILE% https://github.com/filebrowser/filebrowser/releases/download/v%VERSION%/%FILE%
tar -xf %FILE%
del %FILE%
```

**Linux:**

```shell
mkdir -p filebrowser && curl -fsSL https://github.com/filebrowser/filebrowser/releases/latest/download/linux-amd64-filebrowser.tar.gz | tar -xzf - -C filebrowser
```

### 3. Build and run

From the project root:

```shell
npm install

# frontend only
npm run dev        # http://localhost:5173

# file-service mode (requires step 2)
npm run services:filebrowser
npm run services:filebrowser -- --host 0.0.0.0   # listen on all interfaces
```

### 4. (Optional) Configure the assistant API key

Add your DeepSeek API key to `.dsh/.credentials.yaml`:

```yaml
refs:
  DEEPSEEK_API_KEY: your_deepseek-api-key
```

The AI assistant is optional — keep the key local and never commit it to the repository.

## Documentation

- **[User Manual](manuals/README.md)** — 12 chapters covering system overview, geometry tree and scripting, parametric models, sketching, views and selection, file exchange, workspaces, AI assistant, MCP agents, settings and shortcuts. (Written in Chinese.)

## Dependencies

| Tool | Role |
| --- | --- |
| [OCCT](https://dev.opencascade.org/) (Open CASCADE Technology) | Precise B-Rep geometry kernel |
| SMLib | NURBS solid modeling kernel (WebAssembly) |
| [VTK](https://vtk.org/) | Scientific data visualization (WebAssembly) |
| [File Browser](https://github.com/filebrowser/filebrowser) | Optional file service: login, user directories and permissions |
| [three.js](https://threejs.org/) | 3D rendering |
| [React](https://react.dev/) · [TypeScript](https://www.typescriptlang.org/) · [Vite](https://vite.dev/) | UI, language and build tooling |
| planegcs | 2D geometric constraint solver |
| assistant-ui · DeepSeek SDK | AI assistant |

## Citation

If you use MCL-Web-Client in your work, please cite it using the metadata in [CITATION.cff](CITATION.cff). 

## License

Copyright © 2026 Li Nan.

Released under the [Apache License 2.0](LICENSE). Third-party licenses and attributions are listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
