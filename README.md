# 后台终端

在 Windows 上运行 Python 脚本和其他终端命令。关闭浏览器、启动窗口或 VS Code 后，会话继续留在后台。想看输出或继续输入时，再打开同一个会话。

## 使用

需要 Windows 11 或 Windows 10 1809 及以上，以及 [Node.js 22 或更新版本](https://nodejs.org/)。

1. 双击 **start.cmd**。第一次会联网安装依赖，随后使用默认浏览器打开。
2. 填写工作目录，例如 D:\work\demo，选择 PowerShell 或 CMD，再点 **新建会话**。工作目录留空时使用当前用户的主目录。
3. 直接在终端输入命令，例如以下内容，回车运行。

   ~~~powershell
   python -u .\train.py --epochs 10
   ~~~

4. 可以随时关掉浏览器。再次双击 **start.cmd**，在左侧选中原来的会话即可继续查看和操作。

普通 Ctrl+C 会发给终端，可以尝试中断前台命令。用 Ctrl+Shift+C 和 Ctrl+Shift+V 复制、粘贴。运行完成后可以继续在同一会话输入命令，用 exit 退出 shell，或用 **结束会话** 终止整个终端会话。会话结束后可在界面里移除。

要停止所有会话并退出后台，打开侧栏的 **更多 → 完全退出后台**，然后确认。已打开的页面会提示后台已退出。下一次双击 **start.cmd** 会启动新的后台。

## 工作原理

启动器先查找已经运行的本机后台进程。找不到时，启动一个脱离启动窗口的 Node.js 进程。它使用 [node-pty](https://github.com/microsoft/node-pty) 连接 Windows 的 ConPTY 伪终端，为每个会话运行真正的 PowerShell 或 CMD。Python 的输入提示、输出、颜色、方向键、管道和重定向由终端及 shell 正常处理。

浏览器里的 [xterm.js](https://xtermjs.org/) 通过本机 WebSocket 接收终端输出，并把键盘输入传回会话。后台持续更新终端画面和回滚记录。新会话会读取 Windows Terminal 中同一终端类型的历史记录行数，或继承其通用设置。没有可用设置时使用 Windows Terminal 的默认值 9,001 行。重新打开时，后台先恢复画面，然后继续推送新输出。同一个会话以最近打开它的窗口为当前操作窗口。连接临时断开时，页面会短暂尝试恢复。后台重启后，旧页面会提示重新打开。

连接仅监听本机 127.0.0.1，浏览器通过启动器生成的随机凭证连接。后台数据目录是 %LOCALAPPDATA%\BackgroundTerminal，里面只有连接信息和后台诊断日志。终端历史保存在后台进程的内存里。要长期留档，可用 shell 的输出重定向或让 Python 脚本写日志。Windows 休眠时任务会暂停。系统注销、关机或后台进程退出时，会话结束。

## 开发

在项目目录执行以下命令。测试会启动独立的后台进程和临时 Windows 终端会话。

~~~powershell
npm ci
npm test
~~~
