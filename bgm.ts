// 背景音乐：0 – 56.161995s 为前奏（intro），56.161995 – 274.103175s 为循环段（loop，长 217.941179s）。
// 用 Web Audio 的 AudioBufferSourceNode.loopStart / loopEnd 做采样级无缝循环：
// 前奏只播一次，播到循环段末尾后自动跳回循环段开头，中间没有间隙。
// 开头有 10 秒淡入（从用户把音量调到非0、真正开始播放的那一刻起算）；
// 左下角是音量滑杆，默认静音（音量 0），只有操作音量控件才会起播，设置记在 localStorage。

const BGM_URL = "bgm.ogg";
const LOOP_START_SECONDS = 56.161995;
const LOOP_END_SECONDS = 274.103175;
const FADE_IN_SECONDS = 10;
/** 首次点喇叭取消静音时使用的音量。 */
const DEFAULT_UNMUTE_VOLUME = 60;
const VOLUME_STORAGE_KEY = "qianning.bgm.volume.v1";
const SESSION_STORAGE_KEY = "qianning.bgm.session.v1";
/** 跨页面续播时最多补偿的间隔，避免离开很久后回来位置跳得离谱。 */
const SESSION_MAX_ADVANCE_SECONDS = 30;
/** 优先用源文件的采样率建 AudioContext，解码后不必重采样，内存也减半。 */
const PREFERRED_SAMPLE_RATE = 22050;

const SPEAKER_ON_SVG =
    '<svg class="bgm-icon bgm-icon-on" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M4 9.5h3l4.5-3.8v12.6L7 14.5H4z"/>' +
    '<path d="M15.2 9a4.2 4.2 0 0 1 0 6"/>' +
    '<path d="M17.8 6.6a7.6 7.6 0 0 1 0 10.8"/>' +
    "</svg>";
const SPEAKER_OFF_SVG =
    '<svg class="bgm-icon bgm-icon-off" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M4 9.5h3l4.5-3.8v12.6L7 14.5H4z"/>' +
    '<path d="M15.5 9.5l5 5M20.5 9.5l-5 5"/>' +
    "</svg>";

interface BgmDom {
    root: HTMLDivElement;
    toggle: HTMLButtonElement;
    range: HTMLInputElement;
    label: HTMLSpanElement;
}

interface SavedSession {
    position: number;
    savedAt: number;
    /** 10 秒淡入开始的墙上时刻；用于跨页续播时接着淡入，而不是重放。 */
    fadeStartWallTime?: number | null;
}

let dom: BgmDom | null = null;
let ctx: AudioContext | null = null;
let buffer: AudioBuffer | null = null;
let source: AudioBufferSourceNode | null = null;
let fadeGain: GainNode | null = null;
let masterGain: GainNode | null = null;
let sourceStarted = false;
let startOffsetSeconds = 0;
let startContextTime = 0;
let loopStartSeconds = LOOP_START_SECONDS;
let loopEndSeconds = LOOP_END_SECONDS;
let volume = 0;
let lastNonZeroVolume = DEFAULT_UNMUTE_VOLUME;
let loadPromise: Promise<void> | null = null;
let pendingSession: SavedSession | null = null;
/** 由用户把音量调成非0触发的首次起播，需要从 0 开始完整淡入 10 秒。 */
let pendingFadeIn = false;
let fadeStartWallTime: number | null = null;
let initialized = false;

function clampVolume(value: number): number {
    if (!Number.isFinite(value)) return 0;
    return Math.min(100, Math.max(0, Math.round(value)));
}

/** 滑杆是 0–100 的线性刻度，增益也按线性映射（源文件峰值只有满幅的 47%，100% 也不会削波）。 */
function gainForVolume(value: number): number {
    return clampVolume(value) / 100;
}

function readStoredVolume(): number {
    try {
        const raw = localStorage.getItem(VOLUME_STORAGE_KEY);
        if (raw === null) return 0;
        return clampVolume(Number(raw));
    } catch {
        return 0;
    }
}

function storeVolume(): void {
    try {
        localStorage.setItem(VOLUME_STORAGE_KEY, String(volume));
    } catch {
        // 无痕模式等禁用存储的环境下，只对当前页面生效
    }
}

/** 把时间轴位置折回循环区间（到达循环段末尾即回绕到循环起点，超出部分按循环长度取模）。 */
function normalizeTrackPosition(position: number): number {
    if (!Number.isFinite(position) || position <= 0) return 0;
    if (position < loopEndSeconds) return position;
    const loopLength = loopEndSeconds - loopStartSeconds;
    if (loopLength <= 0) return 0;
    return loopStartSeconds + ((position - loopStartSeconds) % loopLength);
}

/** 读取上一页留下的播放进度（原始位置 + 保存时刻）；补时留到真正开始出声时再算。 */
function readSession(): SavedSession | null {
    try {
        const raw = sessionStorage.getItem(SESSION_STORAGE_KEY);
        if (!raw) return null;
        const data = JSON.parse(raw) as Partial<SavedSession>;
        if (typeof data.position !== "number" || !Number.isFinite(data.position)) return null;
        if (data.position < 0 || data.position > LOOP_END_SECONDS + 0.001) return null;
        const savedAt = typeof data.savedAt === "number" && Number.isFinite(data.savedAt) ? data.savedAt : Date.now();
        const fadeStartWallTime =
            typeof data.fadeStartWallTime === "number" && Number.isFinite(data.fadeStartWallTime)
                ? data.fadeStartWallTime
                : null;
        return { position: data.position, savedAt, fadeStartWallTime };
    } catch {
        return null;
    }
}

/** 跨页续播的起点：补上从保存时刻到真正开始播放之间的间隔（最多 30 秒），并按循环区间折回。 */
function resolveSessionPosition(session: SavedSession): number {
    const elapsed = Math.min(Math.max(0, (Date.now() - session.savedAt) / 1000), SESSION_MAX_ADVANCE_SECONDS);
    return normalizeTrackPosition(session.position + elapsed);
}

function currentTrackPosition(): number {
    if (!sourceStarted || !ctx) return 0;
    const raw = startOffsetSeconds + Math.max(0, ctx.currentTime - startContextTime);
    return normalizeTrackPosition(raw);
}

function saveSession(): void {
    if (!sourceStarted || !ctx) return;
    try {
        const data: SavedSession = { position: currentTrackPosition(), savedAt: Date.now(), fadeStartWallTime };
        sessionStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(data));
    } catch {
        // 存储不可用就只放弃跨页面续播
    }
}

function updateUi(): void {
    if (!dom) return;
    const percentText = volume === 0 ? "静音" : `${volume}%`;
    dom.range.value = String(volume);
    dom.label.textContent = percentText;
    dom.root.dataset.volume = String(volume);
    dom.root.classList.toggle("is-muted", volume === 0);
    dom.range.setAttribute("aria-valuetext", percentText);
    dom.range.title = `背景音乐音量：${percentText}`;
    dom.toggle.title = volume === 0 ? "背景音乐已静音（点击喇叭恢复）" : `背景音乐音量 ${percentText}（点击喇叭静音）`;
    dom.toggle.setAttribute("aria-label", volume === 0 ? "取消静音" : "静音");
}

function ensureAudioContext(): AudioContext | null {
    if (ctx) return ctx;
    if (typeof window === "undefined") return null;
    const Ctor: typeof AudioContext | undefined =
        window.AudioContext ??
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return null;

    try {
        try {
            ctx = new Ctor({ sampleRate: PREFERRED_SAMPLE_RATE });
        } catch {
            ctx = new Ctor();
        }
    } catch (err) {
        console.warn("[bgm] 无法创建 AudioContext：", err);
        return null;
    }

    fadeGain = ctx.createGain();
    masterGain = ctx.createGain();
    fadeGain.gain.value = 1;
    masterGain.gain.value = gainForVolume(volume);
    fadeGain.connect(masterGain);
    masterGain.connect(ctx.destination);
    return ctx;
}

/**
 * 浏览器自动播放策略可能让 AudioContext 停在 suspended。
 * 只在用户操作左下角音量控件时恢复，不监听页面其他位置的点击，
 * 避免「点棋盘 / 点任意处」意外把音乐放出来。
 */
function resumeContext(): void {
    if (!ctx || ctx.state === "closed" || ctx.state === "running") return;
    void ctx.resume().catch(() => {});
}

function computeLoopPoints(buf: AudioBuffer): void {
    const rate = buf.sampleRate;
    const startSample = Math.round(LOOP_START_SECONDS * rate);
    const endSample = Math.round(LOOP_END_SECONDS * rate);
    loopStartSeconds = Math.min(buf.duration, Math.max(0, startSample / rate));
    // 循环末尾不能超过解码后的缓冲区长度（编码/解码末端有极小误差时按实际长度截断）
    loopEndSeconds = Math.min(buf.duration, Math.max(loopStartSeconds, endSample / rate));
}

function applyMasterGain(immediate = false): void {
    if (!ctx || !masterGain) return;
    const now = ctx.currentTime;
    const target = gainForVolume(volume);
    const param = masterGain.gain;
    param.cancelScheduledValues(now);
    if (immediate) {
        param.setValueAtTime(target, now);
    } else {
        // 拖动滑杆时做极短的平滑，避免增益突变产生爆音
        param.setTargetAtTime(target, now, 0.04);
    }
}

function startSource(offsetSeconds: number, fadeElapsedSeconds: number): void {
    if (!ctx || !buffer || !fadeGain || sourceStarted) return;
    if (loopEndSeconds <= loopStartSeconds) return;

    const now = ctx.currentTime;
    const startAt = normalizeTrackPosition(offsetSeconds);

    const node = ctx.createBufferSource();
    node.buffer = buffer;
    node.loop = true;
    node.loopStart = loopStartSeconds;
    node.loopEnd = loopEndSeconds;
    node.connect(fadeGain);
    node.start(now, startAt);

    source = node;
    sourceStarted = true;
    startOffsetSeconds = startAt;
    startContextTime = now;

    // 10 秒淡入绑定「开始播放后经过的时间」，与曲目位置无关：
    // 用户把音量调到非0起播时从 0 淡入；跨页续播时只补上剩余部分，不重放。
    const gain = fadeGain.gain;
    gain.cancelScheduledValues(now);
    const remaining = FADE_IN_SECONDS - Math.max(0, fadeElapsedSeconds);
    if (remaining > 0) {
        gain.setValueAtTime(Math.max(0, 1 - remaining / FADE_IN_SECONDS), now);
        gain.linearRampToValueAtTime(1, now + remaining);
    } else {
        gain.setValueAtTime(1, now);
    }
    applyMasterGain(true);
}

function loadBuffer(audioContext: AudioContext): Promise<AudioBuffer> {
    return fetch(BGM_URL)
        .then((response) => {
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            return response.arrayBuffer();
        })
        .then((raw) => audioContext.decodeAudioData(raw));
}

/**
 * 开始（或继续）播放。
 * - fromUserGesture=true 时只允许来自左下角音量控件的操作，会顺便解除自动播放限制；
 * - 默认静音时不会加载音频，直到用户把音量调到非0，或同一次会话里上一页已在播放（靠 sessionStorage 接着放）。
 */
function ensurePlayback(fromUserGesture = false): void {
    if (sourceStarted || loadPromise) {
        if (fromUserGesture) resumeContext();
        return;
    }
    const audioContext = ensureAudioContext();
    if (!audioContext) return;
    if (fromUserGesture) resumeContext();

    if (dom) dom.root.classList.remove("bgm-error");
    const session = pendingSession;
    const freshFade = pendingFadeIn;
    pendingFadeIn = false;
    loadPromise = loadBuffer(audioContext)
        .then((decoded) => {
            buffer = decoded;
            computeLoopPoints(decoded);
            const startAt = session ? resolveSessionPosition(session) : 0;
            const fadeElapsed =
                session?.fadeStartWallTime != null
                    ? (Date.now() - session.fadeStartWallTime) / 1000
                    : freshFade
                      ? 0
                      : FADE_IN_SECONDS;
            fadeStartWallTime = freshFade ? Date.now() : session?.fadeStartWallTime ?? null;
            startSource(startAt, fadeElapsed);
        })
        .catch((err) => {
            console.warn("[bgm] 背景音乐加载失败：", err);
            if (dom) dom.root.classList.add("bgm-error");
            pendingFadeIn = freshFade;
        })
        .finally(() => {
            loadPromise = null;
        });
}

function setVolume(value: number, persist: boolean): void {
    const next = clampVolume(value);
    const hadSource = sourceStarted;
    volume = next;
    if (volume > 0) lastNonZeroVolume = volume;
    if (persist) storeVolume();
    updateUi();
    if (volume > 0) {
        // 首次由用户把音量调到非0而起的播放：从这一刻开始 10 秒淡入
        if (!hadSource && !pendingSession && !loadPromise) pendingFadeIn = true;
        ensurePlayback(true);
    }
    applyMasterGain();
}

function init(): void {
    if (initialized || typeof document === "undefined" || !document.body) return;
    initialized = true;

    volume = readStoredVolume();
    if (volume > 0) lastNonZeroVolume = volume;
    pendingSession = readSession();

    const root = document.createElement("div");
    root.id = "bgm-control";
    root.className = "bgm-control";
    // 对局页左下角已有回合进度条和教程入口，整体往上让一让
    if (document.getElementById("left-column")) root.classList.add("bgm-with-panel");
    root.setAttribute("role", "group");
    root.setAttribute("aria-label", "背景音乐");

    const toggle = document.createElement("button");
    toggle.id = "bgm-toggle";
    toggle.type = "button";
    toggle.className = "bgm-toggle";
    toggle.innerHTML = SPEAKER_ON_SVG + SPEAKER_OFF_SVG;

    const range = document.createElement("input");
    range.id = "bgm-volume";
    range.type = "range";
    range.min = "0";
    range.max = "100";
    range.step = "1";
    range.setAttribute("aria-label", "背景音乐音量");

    const label = document.createElement("span");
    label.id = "bgm-volume-label";

    root.appendChild(toggle);
    root.appendChild(range);
    root.appendChild(label);
    document.body.appendChild(root);
    dom = { root, toggle, range, label };

    range.addEventListener("input", () => setVolume(Number(range.value), true));
    toggle.addEventListener("click", () => {
        if (volume > 0) {
            lastNonZeroVolume = volume;
            setVolume(0, true);
        } else {
            setVolume(lastNonZeroVolume || DEFAULT_UNMUTE_VOLUME, true);
        }
    });
    // 调音量不应触发棋盘/选牌等页面上的点击或键盘逻辑
    for (const type of ["pointerdown", "mousedown", "click", "keydown"] as const) {
        root.addEventListener(type, (event) => event.stopPropagation());
    }

    updateUi();
    window.addEventListener("pagehide", saveSession);
    document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "hidden") saveSession();
    });

    // 只在同一次会话里上一页已经在播时才自动续播；
    // 单纯存过音量不会在页面加载或点击屏幕任意处时起播，必须由用户调音量控件开始。
    if (pendingSession !== null) ensurePlayback();
}

export interface BgmState {
    supported: boolean;
    bufferLoaded: boolean;
    sourceStarted: boolean;
    contextState: string | null;
    sampleRate: number | null;
    bufferLength: number | null;
    bufferDuration: number | null;
    loopEnabled: boolean;
    loopStart: number;
    loopEnd: number;
    volume: number;
    masterGain: number;
    fadeGain: number;
    position: number;
}

/** 供自测读取当前播放器状态（不参与游戏逻辑）。 */
export function getBgmState(): BgmState {
    const audioCtor =
        typeof window !== "undefined"
            ? window.AudioContext ??
              (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
            : undefined;
    return {
        supported: !!audioCtor && typeof fetch === "function",
        bufferLoaded: buffer !== null,
        sourceStarted,
        contextState: ctx ? ctx.state : null,
        sampleRate: buffer ? buffer.sampleRate : ctx ? ctx.sampleRate : null,
        bufferLength: buffer ? buffer.length : null,
        bufferDuration: buffer ? buffer.duration : null,
        loopEnabled: source ? source.loop : false,
        loopStart: loopStartSeconds,
        loopEnd: loopEndSeconds,
        volume,
        masterGain: masterGain ? masterGain.gain.value : 0,
        fadeGain: fadeGain ? fadeGain.gain.value : 0,
        position: currentTrackPosition(),
    };
}

if (typeof document !== "undefined") {
    if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", init, { once: true });
    } else {
        init();
    }
}
