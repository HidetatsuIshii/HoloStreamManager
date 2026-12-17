// HoloStreamManager Chat Bridge - 埋め込みプレーヤー内で動く処理
//  1. YouTube の字幕の文字を読み取って親ページ（ホロストリーマー）へ渡す
//  2. ライブ配信など字幕がない場合は、動画の音声を Chrome の音声認識にかけて文字にする
(function () {
    if (window.top === window) return;
    const ALLOWED = [/^https:\/\/hidetatsuishii\.github\.io$/, /^http:\/\/localhost(:\d+)?$/, /^http:\/\/127\.0\.0\.1(:\d+)?$/];
    const anc = location.ancestorOrigins;
    const parentOrigin = anc && anc.length ? anc[0] : '';
    if (!ALLOWED.some(re => re.test(parentOrigin))) return;

    const m = location.pathname.match(/\/embed\/([0-9A-Za-z_-]{11})/);
    const videoId = m ? m[1] : '';
    const post = (msg) => window.parent.postMessage(Object.assign({ videoId }, msg), parentOrigin);

    /* ---------- 1. 字幕の読み取り ---------- */
    let enabled = false;
    let last = null;

    const style = document.createElement('style');
    style.textContent = '.ytp-caption-window-container { opacity: 0 !important; }';

    function readCaption() {
        const lines = document.querySelectorAll('.ytp-caption-window-container .caption-visual-line');
        if (lines.length) {
            return Array.from(lines).map(l => l.textContent.trim()).filter(Boolean).join('\n');
        }
        return Array.from(document.querySelectorAll('.ytp-caption-segment')).map(s => s.textContent.trim()).filter(Boolean).join(' ');
    }

    let scheduled = false;
    function check() {
        scheduled = false;
        if (!enabled) return;
        const text = readCaption();
        if (text === last) return;
        last = text;
        post({ hsm: 'caption', text, source: 'captions' });
    }

    const observer = new MutationObserver(() => {
        if (!enabled || scheduled) return;
        scheduled = true;
        setTimeout(check, 120);
    });

    /* ---------- 2. 音声認識（ライブ用） ---------- */
    let asr = null;

    function stopAsr() {
        if (!asr) return;
        asr.stopped = true;
        clearTimeout(asr.timer);
        clearInterval(asr.watchdog);
        try { if (asr.rec) asr.rec.abort(); } catch (e) { /* 無視 */ }
        asr = null;
    }

    function startAsr(lang) {
        stopAsr();
        const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
        if (!SR) { post({ hsm: 'asr-status', state: 'error', error: 'このブラウザは音声認識に対応していません' }); return; }
        const state = { lang, stopped: false, track: null, rec: null, timer: null, errors: 0, lastActivity: Date.now() };
        asr = state;

        const later = (ms) => { clearTimeout(state.timer); state.timer = setTimeout(run, ms); };

        // 認識が終了イベントなしに止まることがあるので、再生中に結果が一定時間来なければ作り直す
        const WATCHDOG_MS = 12000;
        state.watchdog = setInterval(() => {
            if (state.stopped || !state.rec) return;
            const v = document.querySelector('video');
            if (!v || v.paused) { state.lastActivity = Date.now(); return; }
            if (Date.now() - state.lastActivity < WATCHDOG_MS) return;
            const old = state.rec;
            state.rec = null;
            old.onend = null;
            old.onerror = null;
            old.onresult = null;
            try { old.abort(); } catch (e) { /* 無視 */ }
            state.track = null; // 音声も取り込み直す
            post({ hsm: 'asr-status', state: 'restart' });
            later(200);
        }, 3000);

        function run() {
            if (state.stopped) return;
            const v = document.querySelector('video');
            if (!v || v.readyState < 2 || !v.captureStream) return later(1000);
            if (!state.track || state.track.readyState === 'ended') {
                try { state.track = v.captureStream().getAudioTracks()[0] || null; } catch (e) { state.track = null; }
            }
            if (!state.track) return later(1000);

            const rec = new SR();
            rec.lang = lang;
            rec.continuous = true;
            rec.interimResults = true;
            rec.maxAlternatives = 1;
            rec.onresult = (e) => {
                state.errors = 0;
                state.lastActivity = Date.now();
                const r = e.results[e.results.length - 1];
                if (!r || !r[0]) return;
                post({ hsm: 'caption', text: r[0].transcript.trim(), source: 'asr', final: r.isFinal });
            };
            rec.onerror = (e) => {
                if (e.error === 'no-speech' || e.error === 'aborted') return;
                state.errors++;
                if (e.error === 'not-allowed' || e.error === 'service-not-allowed' || e.error === 'language-not-supported') {
                    state.fatal = e.error;
                }
                post({ hsm: 'asr-status', state: 'error', error: e.error });
            };
            rec.onend = () => {
                post({ hsm: 'asr-status', state: 'ended' });
                // 連続認識は一定時間で切れるので、すぐに再開する（エラーが続くときは間隔を空ける）
                if (state.stopped || state.fatal) return;
                later(Math.min(30000, 300 + state.errors * 2000));
            };
            try {
                rec.start(state.track);
                state.rec = rec;
                state.lastActivity = Date.now();
                post({ hsm: 'asr-status', state: 'running' });
            } catch (err) {
                post({ hsm: 'asr-status', state: 'error', error: err.message });
                later(5000);
            }
        }
        run();
    }

    /* ---------- 親ページからの指示 ---------- */
    window.addEventListener('message', (e) => {
        if (e.origin !== parentOrigin || !e.data || e.data.hsm !== 'caption-control') return;
        const d = e.data;
        enabled = !!d.capture;
        if (d.hideNative) {
            if (!style.isConnected) (document.head || document.documentElement).appendChild(style);
        } else if (style.isConnected) {
            style.remove();
        }
        if (enabled) {
            observer.observe(document.documentElement, { childList: true, subtree: true, characterData: true });
            last = null;
            check();
        } else {
            observer.disconnect();
        }
        // 同じ言語で動いていれば何もしない（指示は定期的に送り直されるため）
        if (d.asr) {
            if (!asr || asr.lang !== d.asr) startAsr(d.asr);
        } else {
            stopAsr();
        }
    });

    /* ---------- 3. スクリーンショット ---------- */
    window.addEventListener('message', (e) => {
        if (e.origin !== parentOrigin || !e.data || e.data.hsm !== 'snapshot') return;
        const req = e.data.req;
        const reply = (o) => window.parent.postMessage(Object.assign({ hsm: 'snapshot-result', req }, o), parentOrigin);
        const v = document.querySelector('video');
        if (!v || !v.videoWidth) { reply({ error: '映像がまだありません' }); return; }
        try {
            const cv = document.createElement('canvas');
            cv.width = v.videoWidth;
            cv.height = v.videoHeight;
            cv.getContext('2d').drawImage(v, 0, 0, cv.width, cv.height);
            reply({ dataUrl: cv.toDataURL('image/png') });
        } catch (err) {
            reply({ error: String(err && err.message || err) });
        }
    });
})();
