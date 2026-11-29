import argparse
import os
import subprocess
import sys
from mclpm import pm_server

def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", default=os.getenv("MCL_PM_HOST", "127.0.0.1"))
    parser.add_argument("--port", type=int, default=int(os.getenv("MCL_PM_PORT", "8000")))
    parser.add_argument("--log-level", default="info")
    parser.add_argument("--plugins-dir", default="./plugins")
    parser.add_argument("--plugins-def-file", default="plugins.json")
    args = parser.parse_args()

    host = args.host
    port = args.port
    log_level = args.log_level
    plugins_dir = args.plugins_dir
    plugins_def_file = args.plugins_def_file

    # 注意，必须将工作空间设置为pm_server所在的位置启动服务才有效,否则会失败，这时因为mcl包内部都是独立的包，不是mcl的子包
    cwd = os.path.dirname(pm_server.__file__)
    # os.chdir(cwd)
    # print(os.getcwd())  # 确认已切换
    result = subprocess.run(
        [sys.executable, "pm_server.py",
         '--host', host,
         '--port', str(port),
         '--log-level', log_level,
         '--plugins-dir', plugins_dir,
         '--plugins-def-file', plugins_def_file
         ],
        cwd=cwd,  # 当前工作目录
        text=True,  # 以文本返回
    )

if __name__ == "__main__":
    main()