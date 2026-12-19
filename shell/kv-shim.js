// 千宁中国象棋 · 本地存储垫片
// play.exe 先注入 window.__QN_KV，再由本文件接管 localStorage：
//   · 读：走内存镜像（首屏内容由服务端内联快照，同步可得，零请求）
//   · 写：内存立即生效，同 key 合并，150 ms 防抖后落到 /api/kv
//   · 任何失败都不抛错 —— 调用方（教程开关等）没有 try/catch，抛错会直接打断按钮
//   · keepalive 只用于关页兜底，且正文受浏览器 64 KiB 上限约束：
//     正常写入不带 keepalive（存档含状态效果时可达 80 KB+，带 keepalive 会被直接拒发）
(function () {
    "use strict";
    var snap = window.__QN_KV;
    if (!snap || !snap.endpoint || typeof window.fetch !== "function") return;

    var mem = new Map();
    var data = snap.data || {};
    for (var k in data) {
        if (Object.prototype.hasOwnProperty.call(data, k)) mem.set(k, data[k]);
    }

    var dirty = new Map();
    var timer = 0;
    var warned = false;

    function warn(why) {
        if (warned) return;
        warned = true;
        try {
            var paint = function () {
                var bar = document.createElement("div");
                bar.setAttribute("id", "qn-kv-warn");
                bar.textContent = "存档没能写进磁盘（" + why + "），重启后会丢。请检查磁盘或权限。";
                bar.style.cssText = "position:fixed;left:0;right:0;top:0;z-index:2147483647;" +
                    "background:#b3261e;color:#fff;font:13px/1.6 system-ui,sans-serif;" +
                    "padding:6px 12px;text-align:center;pointer-events:none";
                if (document.body) document.body.appendChild(bar);
                else document.addEventListener("DOMContentLoaded", function () {
                    if (document.body) document.body.appendChild(bar);
                });
            };
            paint();
        } catch (e) { }
    }

    // 浏览器对带 keepalive 的请求正文有 64 KiB 上限（按字节计，不是字符）；
    // 留一点余量，超过就不带 keepalive，免得 fetch 直接 reject。
    var KEEPALIVE_LIMIT = 60 * 1024;

    function utf8Length(text) {
        var bytes = 0;
        for (var i = 0; i < text.length; i++) {
            var code = text.charCodeAt(i);
            if (code < 0x80) bytes += 1;
            else if (code < 0x800) bytes += 2;
            else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
                bytes += 4;
                i++;
            } else bytes += 3;
        }
        return bytes;
    }

    function send(method, key, body, keepalive) {
        var url = snap.endpoint + "/" + encodeURIComponent(key);
        try {
            var init = {
                method: method,
                body: body === null ? undefined : body,
                headers: {
                    "Content-Type": "text/plain;charset=UTF-8",
                    "X-Qn-Token": snap.token
                }
            };
            if (keepalive && (body === null || utf8Length(body) <= KEEPALIVE_LIMIT)) {
                init.keepalive = true;
            }
            window.fetch(url, init).then(function (r) {
                if (!r || !r.ok) warn("HTTP " + (r ? r.status : "?"));
            }, function () {
                warn("服务没响应");
            });
        } catch (e) {
            warn("请求异常");
        }
    }

    function flush(keepalive) {
        if (timer) { clearTimeout(timer); timer = 0; }
        if (dirty.size === 0) return;
        var batch = Array.from(dirty.entries());
        dirty.clear();
        for (var i = 0; i < batch.length; i++) {
            var key = batch[i][0];
            var val = batch[i][1];
            if (val === null) send("DELETE", key, null, keepalive);
            else send("PUT", key, val, keepalive);
        }
    }

    function schedule() {
        if (timer) clearTimeout(timer);
        timer = setTimeout(function () {
            timer = 0;
            flush(false);
        }, 150);
    }

    var api = {
        getItem: function (key) {
            key = String(key);
            return mem.has(key) ? mem.get(key) : null;
        },
        setItem: function (key, value) {
            key = String(key);
            value = String(value);
            mem.set(key, value);
            dirty.set(key, value);
            schedule();
        },
        removeItem: function (key) {
            key = String(key);
            mem.delete(key);
            dirty.set(key, null);
            schedule();
        },
        clear: function () {
            var keys = Array.from(mem.keys());
            mem.clear();
            for (var i = 0; i < keys.length; i++) dirty.set(keys[i], null);
            schedule();
        },
        key: function (index) {
            var keys = Array.from(mem.keys());
            return index >= 0 && index < keys.length ? keys[index] : null;
        }
    };
    Object.defineProperty(api, "length", {
        get: function () { return mem.size; }
    });

    try {
        Object.defineProperty(window, "localStorage", { value: api, configurable: true });
    } catch (e) {
        // 退路：直接改原型的四个方法（极少数环境不允许覆盖 window.localStorage）
        try {
            Storage.prototype.getItem = function (k) { return api.getItem(k); };
            Storage.prototype.setItem = function (k, v) { api.setItem(k, v); };
            Storage.prototype.removeItem = function (k) { api.removeItem(k); };
            Storage.prototype.clear = function () { api.clear(); };
        } catch (e2) {
            warn("接管失败，仍用浏览器存储");
        }
    }

    // 首帧跑通就告诉外壳"这一版是活的"：更新器靠它区分"玩家关得快"和"新载荷坏了"
    try {
        var health = snap.endpoint.slice(0, snap.endpoint.lastIndexOf("/") + 1) + "boot-ok";
        var ping = window.fetch(health, { method: "POST", keepalive: true, headers: { "X-Qn-Token": snap.token } });
        if (ping && typeof ping.catch === "function") ping.catch(function () { });
    } catch (e) { }

    window.addEventListener("pagehide", function () { flush(true); });
    document.addEventListener("visibilitychange", function () {
        if (document.visibilityState === "hidden") flush(true);
    });
})();
