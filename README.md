# FGO 羁绊规划器（FGO Bond Planner） v0.1.1

面向 Fate/Grand Order（国服 / 日服）的本地羁绊规划与自动组队优化工具。采用 **Python (Flask + OR-Tools)** 计算后端 + **React 19 / TypeScript** 前端 + **C# WinForms / WebView2** 独立桌面窗口，数据完全保存在本机，无需依赖外部服务。

---

## 离线文档

[玩家使用指南](docs/羁绊规划器使用指南.html) · [自动组队算法技术报告](docs/最优组队算法技术报告.html)

在 GitHub 文件页选择 Download raw file 下载 HTML，用浏览器打开即可操作示例。将两份文件放在同一目录可互相跳转。以下文档对应 main 分支，旧版 Release 中的副本可能不同。

## 核心功能

- **自动组队最优求解**
  - 支持配置 COST 上限、关卡基础羁绊、职阶范围、必选/排除从者与羁绊加成礼装、锁定/排除助战礼装、锁定编队位置以及**冠位战**，求解单场理论羁绊收益最高的编队方案（最多返回 5 组去重方案）。
  - 内置三层混合求解引擎：**分组多维背包 DP（含多级剪枝）→ 束搜索回退 → OR-Tools CP-SAT 精确整数规划与最优性证明**，并对每张羁绊加成礼装计算精确边际贡献。
  - 详细算法原理与交互式图解见：[docs/最优组队算法技术报告.html](docs/%E6%9C%80%E4%BC%98%E7%BB%84%E9%98%9F%E7%AE%97%E6%B3%95%E6%8A%80%E6%9C%AF%E6%8A%A5%E5%91%8A.html)。
- **羁绊计算器与场次结算**
  - 支持前排/后排 6 槽位自由编队、冠位设定、灵基/灵衣特性匹配、羁绊加成礼装、关卡或活动加成与个人目标羁绊设置。
  - 根据关卡基础羁绊、每场 AP 与目标羁绊，计算首场逐人结算、所需周回场次、总 AP（及参考苹果消耗估算）与逐阶段执行顺序，支持保留对照与本地保存计划；侧边栏同步展示账号体力上限与苹果/梦火库存供参考。
- **账号从者管理与本地多用户**
  - 支持导入抓包文件（同时内置国服/日服全从者测试账号），支持按职阶/星级/羁绊状态筛选排序、查看距下一级羁绊进度条及手动修正单名从者进度。
  - 所有账号数据与计划均保存在本机 `bond-planner.sqlite3` 中。
- **在线资料更新与本地图片缓存**
  - 内置「从者与礼装资料」在线检查更新与独立「图片缓存」下载，带实时阶段与进度反馈；更新失败时自动回退至随附资料。

---

## 终章规划

选择当前开放的关卡，为各关卡设置必选从者，按目标场次生成周回队列，也可手动安排换人。单场自动组队使用理论收益，终章规划根据从者进度、目标及可用梦火推演实际入账。限时搜索结果未必是全局最优。

## 使用方式

### 方式一：下载独立桌面版（推荐普通玩家）
前往本仓库的 **Releases** 页面下载 Windows x64 独立压缩包，解压后直接双击 `启动羁绊规划器.exe` 即可打开桌面窗口（关闭窗口会自动停止本地后端）。
> 需系统已安装 Microsoft Edge WebView2 运行时（Windows 10/11 通常已自带）。若需查看后端运行日志，可运行 `Start-Planner.cmd`。

### 方式二：从源码运行（开发者）

#### 1. 构建前端并启动后端

在仓库根目录运行以下命令。

```powershell
python -m pip install -r backend/planner-requirements.txt
Push-Location planner-ui
npm ci
npm run build
Pop-Location
python -B -X utf8 backend/bond_planner.py --port 8766
```

在浏览器访问 http://127.0.0.1:8766/ 。前端构建产物位于 `planner-ui/dist/`。

#### 2. 运行测试

```powershell
Push-Location backend
python -B -X utf8 -m unittest discover -s ../tests
Pop-Location
```

#### 3. 编译 Windows 桌面启动器（可选）
准备 `Microsoft.Web.WebView2.Core.dll`、`Microsoft.Web.WebView2.WinForms.dll` 与 `WebView2Loader.dll` 后，在仓库根目录使用 .NET Framework `csc.exe` 编译：
```powershell
& "$env:WINDIR\Microsoft.NET\Framework64\v4.0.30319\csc.exe" /nologo /target:winexe /platform:x64 /optimize+ /win32icon:desktop\PlannerIcon.ico /r:Microsoft.Web.WebView2.Core.dll /r:Microsoft.Web.WebView2.WinForms.dll /out:"启动羁绊规划器.exe" desktop\PlannerLauncher.cs
```

可选的 Windows x64 原生加速模块可在安装 Visual Studio C++ 构建工具后运行 `backend/build-native.cmd` 生成。缺少该模块时使用 Python 求解。使用桌面启动器或 `desktop/Start-Planner.cmd` 时，需在仓库根目录准备包含依赖的 `runtime/python.exe`。

#### 4. 命令行羁绊统计脚本（CLI）
如需直接从抓包文件导出每位持有从者的羁绊进度与适用羁绊加成礼装，可单独运行：
```powershell
python -X utf8 backend/bond_calculator.py "path/to/export.json" -o "bond-report.json"
```
脚本会根据好友码自动识别国服/日服，也可通过 `--region CN` 或 `--region JP` 手动指定。

---

## 项目结构

| 目录 | 内容 |
| --- | --- |
| [backend](backend) | Python 后端、自动组队算法、羁绊计算、终章规划及可选 C++ 加速模块 |
| [planner-ui](planner-ui) | React 与 TypeScript 前端 |
| [desktop](desktop) | Windows 启动器、图标和启动脚本 |
| [data](data) | 国服与日服基础数据、礼装资料及名称映射 |
| [tests](tests) | 自动化测试和性能基准脚本 |
| [docs](docs) | 玩家使用指南、算法技术报告 |

## 致谢与声明

- **公开游戏数据来源**：
  - 从者、礼装属性与 COST 数据来自 [Atlas Academy](https://api.atlasacademy.io/docs)。
  - 日服从者、礼装、灵衣与特性简体中文映射参考 [Chaldea](https://github.com/chaldea-center/chaldea)。
- **开发方式说明**：本项目由仓库作者提出产品需求、规则验证与界面验收，并借助 AI 编程助手协作完成代码编写与文档整理。
- **免责声明**：本项目为非官方粉丝自制本地辅助计算工具，仅用于离线数值规划，不修改游戏客户端或通信数据。Fate/Grand Order 相关素材与版权归 TYPE-MOON / FGO PROJECT 所有。
