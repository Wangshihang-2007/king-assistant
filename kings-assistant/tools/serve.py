"""个人工作台 - 本地静态服务启动脚本

用 pythonw 无窗口运行；pythonw 下 sys.stdout / sys.stderr 均为 None，
http.server 默认的日志写入会抛异常并断开连接，所以这里做兜底：
把日志重定向到 tools/server.log，写失败时静默忽略。

由计划任务 MyWorkbenchStaticServer 在登录后调用。
"""

import functools
import os
import socketserver
import sys
import http.server

HOST = "127.0.0.1"
PORT = 4173
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
LOG_PATH = os.path.join(ROOT, "tools", "server.log")


def _ensure_streams() -> None:
    if sys.stdout is not None and sys.stderr is not None:
        return
    stream = open(LOG_PATH, "a", buffering=1, encoding="utf-8", errors="replace")
    if sys.stdout is None:
        sys.stdout = stream
    if sys.stderr is None:
        sys.stderr = stream


class QuietHandler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, fmt, *args):  # noqa: N802 - 保持父类命名
        try:
            sys.stderr.write("%s - %s\n" % (self.address_string(), fmt % args))
        except Exception:
            pass


class Server(socketserver.ThreadingTCPServer):
    allow_reuse_address = True
    daemon_threads = True


def main() -> None:
    _ensure_streams()
    handler = functools.partial(QuietHandler, directory=ROOT)
    try:
        httpd = Server((HOST, PORT), handler)
    except OSError as exc:
        try:
            sys.stderr.write("端口 %d 启动失败：%s\n" % (PORT, exc))
        except Exception:
            pass
        return
    try:
        sys.stderr.write("工作台静态服务已启动 http://%s:%d/\n" % (HOST, PORT))
    except Exception:
        pass
    with httpd:
        httpd.serve_forever()


if __name__ == "__main__":
    main()
