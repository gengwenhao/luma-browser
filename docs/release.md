# 桌面版发布

面向主仓库维护者。只在本机生成便携包请用 `pnpm package`。

## 开发验收

初次使用先执行 `pnpm install --frozen-lockfile`。测试需要图形会话。运行 `pnpm qa` 可以直接检查类型、单元与集成用例、桌面 E2E 和渲染冒烟，不调用模型。

`pnpm qa:cc` 让已登录的 Claude Code 在临时副本执行相同的测试。依赖从本机缓存安装。测试进程只向 Claude Code 输出各组数量和失败步骤，完整日志保存在 `out/qa/claude/`。加上 `--release` 会同时运行发布工具的离线测试。

## 维护者命令

安装 [uv](https://docs.astral.sh/uv/)、[GitHub CLI](https://cli.github.com/) 和 Claude Code。用仓库所有者的 GitHub 账号登录，配置 Gitee SSH 身份。

上传 Gitee 发行附件另需[仓库级私人令牌](https://gitee.com/profile/personal_access_tokens)。只选择 `gengwenhao/luma-browser`，保留 `projects` 和 Gitee 必选的 `user_info`。发布脚本优先使用进程中的 `GITEE_TOKEN`，未设置时在 macOS 钥匙串查找服务 `io.github.gengwenhao.luma-browser.gitee`、账户 `gengwenhao`。其他平台可由凭据管理器按需注入环境变量。

在 Mac 上首次保存或轮换凭据时，可在本机终端运行以下命令，等系统提示后再输入令牌。请勿将令牌写入命令行或仓库。

```sh
security add-generic-password -U -s io.github.gengwenhao.luma-browser.gitee -a gengwenhao -w
pnpm release check-gitee
```

`check-gitee` 只核对 Gitee 登录账户，不修改发行版。同步源码、回下载验证及仅发布 GitHub 附件时均不读取 Gitee 钥匙串条目。

| 命令 | 作用 |
| --- | --- |
| `pnpm release` | 查看本地提交、版本和三个压缩包的文件名，不修改仓库 |
| `pnpm release test` | 在临时目录模拟发布和失败重试，无需访问远端仓库 |
| `pnpm release version 0.1.2` | 示例版本号。只更新三个工作区清单，待检查和提交 |
| `pnpm release sync` | 验收当前提交，将 `main` 快进同步到 GitHub 和 Gitee，不发版 |
| `pnpm release publish` | 验收、同步代码和标签、构建、发布到两站并回下载校验 |
| `pnpm release verify v0.1.1` | 从两个公开下载地址核验指定版本，不上传、不调用模型 |

发布前审核并提交本版改动，确认 `main` 工作区干净。直接运行 `publish` 即可，无需先运行 `sync`。脚本只复用当前提交在干净目录中取得的 Claude Code 通过记录。缺少记录时自动验收。同步使用 Dulwich 0.24.10，并从两端回读提交。已有标签指向其他提交、分支分叉或存在额外推送检查时会停止。

三个平台都要通过[桌面测试、打包和解压复测](../.github/workflows/desktop.yml)。脚本按 GitHub Actions 提供的摘要校验构建产物，生成 `SHA256SUMS.txt`，核对草稿附件后公开 GitHub 发行版。Gitee 从校验过的 GitHub 下载副本接收同一批文件。两站的下载结果保存在 `out/release/<标签>/`。

网络中断后重跑原命令。已同步的引用、同版本成功构建和已上传的匹配附件会复用。遇到同名但校验不一致的附件时，请先核对版本和源文件。仅发布或验证 GitHub 附件时可加 `--github-only`，两个代码仓库仍使用相同的标签。
