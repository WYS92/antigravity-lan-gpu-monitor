# 内网 GPU 监控

在 Google Antigravity App 的侧栏或全屏面板中，通过 SSH 查看多台内网 Linux 机器的 NVIDIA GPU 显存和利用率，以及所有 CPU 核心的平均使用率。

## 安装和升级

需要 Google Antigravity **App 2.34.0 或更高版本**。监控面板通过本地 MCP 服务运行，安装 Antigravity 的电脑需要能访问目标机器的 SSH 端口。[MCP Apps 文档](https://antigravity.google/docs/mcp-apps/)

解压发布包后，用 Antigravity CLI 安装解压后的插件目录。发布包已打包好依赖。升级时，请在原有安装位置更新插件，机器列表来自原来的插件数据目录。

```sh
agy plugin install ./lan-gpu-monitor
```

也可以将解压后的 `lan-gpu-monitor` 目录放到工作区的 `.agents/plugins/`，或放到用户目录的 `~/.gemini/config/plugins/` 供所有工作区使用。更新文件后重启 App，再从左侧「Plugins / 插件」打开「内网 GPU 监控」。也可以在会话中输入「打开内网 GPU 监控面板」。[本地安装文档](https://antigravity.google/docs/plugins/)

## 使用

1. 填写机器备注、内网 IPv4 或 IPv6 地址以及 SSH 端口（默认 `22`），点「添加机器」。卡片上先显示备注，下方显示 `IP:端口`。可以在「设置」里修改备注，备注留空时直接显示 `IP:端口`。
2. 首次连接会显示 SSH 主机指纹。与管理员提供的指纹核对后，点「信任指纹」，然后在面板里填写账号和密码。更换服务器主机密钥后，核对新指纹，再移除并重新添加机器。
3. 登录成功后，面板显示 SSH 状态、每张卡的显存用量和 GPU 利用率。远端需要有可用的 `nvidia-smi` 才能显示 GPU 数据。CPU 使用率从 `/proc/stat` 的相邻两次采样计算，第二次采样开始显示百分比。
4. 点「断开」关闭该机器的 SSH 并停止采集。勾选过「记住密码」后，点「重连」即可用保存的账号密码重新登录。要更换或清除密码，请使用机器卡片的「设置」。

## 记住密码

该选项默认关闭。勾选后，插件会在 SSH 认证成功时把密码写入本机的系统凭据库，包括 Windows 凭据管理器、macOS 钥匙串或 Linux Secret Service。凭据库不可用时，面板会提示密码仅在插件本次运行期间保留。机器配置文件只保存备注、地址、账号、主机指纹和保存状态。

其他能访问本机用户凭据库的程序，或控制了本机用户会话的人，仍可能取得保存的密码。共用电脑或高权限账号建议保持关闭。可在「设置」中清除密码，移除机器也会删除对应凭据。[系统凭据库实现](https://github.com/Brooooooklyn/keyring-node)

## 连接与带宽

每台正在监控的机器复用一条 SSH 连接，大约每 5 秒执行一次只读查询。带宽主要用于传输查询命令和少量文本指标，实际流量随显卡数和网络环境而变。面板持续约 1 分钟没有发出刷新请求时，插件也会主动断开。

## 从 GitHub 获取和构建源码

需要 Node.js 20 或更高版本。在运行 Antigravity 的电脑上构建，可以让 npm 下载对应平台的系统凭据库绑定。

```sh
git clone https://github.com/WYS92/antigravity-lan-gpu-monitor.git
cd antigravity-lan-gpu-monitor
npm ci
npm run build
agy plugin install .
```

也可以将 `plugin.json`、`mcp_config.json`、`README.md` 和 `dist/` 放入同一插件目录后安装。
