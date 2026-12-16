import re
import time

# 更新版本信息
r = re.compile(r'<span id="version-info">Latest built at: (.*)</span>')
# 替换为当前本地时间
with open('index.html', 'r', encoding='utf-8') as f:
    content = f.read()
    content = r.sub(
        f'<span id="version-info">Latest built at: {time.strftime("%Y-%m-%d %H:%M:%S", time.localtime())}</span>', content)
with open('index.html', 'w', encoding='utf-8') as f:
    f.write(content)

# 给打包脚本一个稳定的版本号：payload 目录名、更新比对都用它
# 不写换行：cmd 的 set /p 会把 CRLF 的 CR 一起吃进变量
with open('build-version.txt', 'w', encoding='utf-8', newline='') as f:
    f.write('v' + time.strftime("%Y.%m.%d.%H%M", time.localtime()))
