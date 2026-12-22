# 外部组件与许可范围

MIT 许可覆盖本项目原创的安装、路由、调度与测试代码。第三方商标、服务、SDK、模型和上游软件保留各自的许可与使用条件。项目与以下服务商没有官方隶属关系。

- [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 由用户另行安装。运行时使用其 Node.js、YAML、tar、凭据、本地模型和网页工具接口。
- [Exa MCP](https://exa.ai/docs/reference/exa-mcp) 运行时通过公开服务调用。搜索参数结构参考其 MCP 工具接口。
- [WorkBuddy 国际版 CLI](https://www.workbuddy.ai/docs/zh/cli/quickstart) 通过 npm 官方仓库按需获取。仓库只含下载锁定清单，下载后的许可文件留在相应依赖目录中。
- [Sub2API 0.2.29](https://github.com/Wei-Shaw/sub2api/releases/tag/v0.2.29) 支持本机服务或由 Docker 拉取官方版本镜像。请阅读其项目许可与首次使用条款。
- [Cockpit Tools 1.6.5](https://github.com/jlcodes99/cockpit-tools/releases/tag/v1.6.5) 可复用或经确认后下载安装。上游 Windows x64 安装器未签署 Authenticode 签名。工具按 GitHub 项目发布的 SHA-256 校验，积分调度仅使用同用户桌面端随附的 CLI。
- [PostgreSQL Windows 二进制包](https://www.postgresql.org/download/windows/) 使用 EDB 18.6-4 ZIP。SHA-256 来自对官网下载归档的计算，安装器会再次核对。
- [Redis for Windows](https://github.com/redis-windows/redis-windows/releases/tag/8.12.2) 使用社区的 Windows x64 MSYS2 移植版。原生模式连同 Windows amd64 的 Sub2API 一起按需下载。
- [Docker Desktop](https://docs.docker.com/desktop/setup/install/windows-install/)、[PostgreSQL](https://hub.docker.com/_/postgres) 和 [Redis](https://hub.docker.com/_/redis) 仅用于可选的独立部署。

本项目不分发以上第三方可执行程序、容器镜像或用户数据。
